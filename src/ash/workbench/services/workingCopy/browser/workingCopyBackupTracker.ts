import { SequencerByKey } from '../../../../base/common/async.js';
import { disposableWindowTimeout } from '../../../../base/browser/scheduler.js';
import { DisposableMap, Disposable, MutableDisposable, DisposableStore, type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { type URI } from '../../../../base/common/uri.js';
import { type IWorkingCopyService } from '../common/workingCopyService.js';
import { TEXT_FILE_WORKING_COPY_TYPE_ID, type IWorkingCopy, type IWorkingCopyIdentifier } from '../common/workingCopy.js';
import { type IWorkingCopyBackupService } from '../common/workingCopyBackupService.js';
import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import type { TextModel } from '../../../../editor/common/model/textModel.js';
import type { TextModelSaveCompletion, TextModelSaveRecoveryContext } from '../../textmodelResolver/common/textModelResourceService.js';
import { workingCopyBackupKey, type WorkingCopyBackup } from '../common/workingCopyBackupService.js';

const BACKUP_DELAY_MS = 250;

/** Tracks dirty working copies and maintains their durable crash backups. */
export class WorkingCopyBackupTracker extends Disposable {
	private readonly registrations = this._register(new DisposableStore());
	private readonly tracked = this._register(new DisposableMap<IWorkingCopy, DisposableStore>());
	private readonly timers = new Map<IWorkingCopy, MutableDisposable<IDisposable>>();
	private readonly queues = new SequencerByKey<string>();
	private readonly edited = new Set<IWorkingCopy>();
	private readonly pendingResources = new Map<string, IWorkingCopyIdentifier>();
	private readonly resourceGenerations = new Map<string, number>();
	private generation = 0;
	private paused = false;
	private stopped = false;
	private shutdownSettled = false;
	private shutdownFailed = false;
	private drainedGeneration = -1;
	private shutdownPromise: Promise<void> | undefined;

	constructor(private readonly workingCopies: Pick<IWorkingCopyService, 'getAll' | 'onDidRegister' | 'onDidUnregister'> & { get(resource: URI): readonly IWorkingCopy[]; }, private readonly backups: IWorkingCopyBackupService, private readonly ownerWindow: Window, private readonly onError: (error: unknown) => void = error => console.error('Failed to update working-copy backup', error), private readonly retainRecovery?: (resource: URI) => boolean) {
		super();
		this.registrations.add(workingCopies.onDidRegister(copy => this.track(copy)));
		this.registrations.add(workingCopies.onDidUnregister(copy => this.untrack(copy)));
		for (const copy of workingCopies.getAll()) this.track(copy);
		this._register(toDisposable(() => {
			this.timers.clear();
			this.edited.clear();
			this.pendingResources.clear();
			this.resourceGenerations.clear();
		}));
	}

	/** A reopen must observe any final write or discard queued by the previous owner. */
	async resolveBackup(resource: URI, typeId: string): Promise<WorkingCopyBackup | undefined> {
		await this.queues.getPending(workingCopyBackupKey(resource, typeId));
		return this.backups.resolve(resource, typeId);
	}

	/** Retires a draft after a confirmed file operation and after all dirty owners have closed. */
	discardClosedBackup(identifier: IWorkingCopyIdentifier, canDiscard: () => boolean): Promise<void> {
		const { resource, typeId } = identifier;
		return this.queues.queue(workingCopyBackupKey(resource, typeId), async () => {
			if (!canDiscard() || this.workingCopies.get(resource).some(copy => copy.typeId === typeId && copy.isDirty)) return;
			await this.backups.delete(resource, typeId);
		});
	}

	checkpoint(copy: IWorkingCopy): Promise<void> {
		return this.persist(copy, copy);
	}

	flush(): Promise<void> {
		if (this.shutdownPromise) return this.shutdownPromise;
		const copies = this.workingCopies.getAll().filter(copy => copy.isDirty || this.timers.get(copy)?.value);
		const captured = new Set(copies.map(copy => workingCopyBackupKey(copy.resource, copy.typeId)));
		const remaining = [...this.pendingResources.values()].filter(copy => !captured.has(workingCopyBackupKey(copy.resource, copy.typeId)));
		return Promise.all([...copies.map(copy => this.persist(copy, copy)), ...remaining.map(copy => this.persist(copy))]).then(() => Promise.all(this.queues.getAllPending())).then(() => undefined);
	}

	/** A failed post-save discard must leave current recovery content, never an older draft. */
	public async prepareSave(model: TextModel, signal: AbortSignal, recovery?: TextModelSaveRecoveryContext): Promise<TextModelSaveCompletion | undefined> {
		throwIfCancelled(signal);
		if (this.paused || this.stopped || this.isDisposed) throw new CancellationError();
		const copy = this.workingCopies.get(model.uri).find(candidate => candidate.typeId === TEXT_FILE_WORKING_COPY_TYPE_ID && (candidate.isDirty || this.edited.has(candidate) || recovery?.retry));
		if (!copy) return undefined;
		const metadata = { typeId: copy.typeId, contentType: copy.backupContentType, label: copy.backupLabel };
		const identifier = { resource: model.uri, typeId: copy.typeId };
		const key = workingCopyBackupKey(identifier.resource, identifier.typeId);
		let generation: number;
		let content: string;
		do {
			generation = this.resourceGenerations.get(key) ?? 0;
			content = model.getText();
			await this.persist(identifier, undefined, () => textBackup(model, metadata));
			if (generation === (this.resourceGenerations.get(key) ?? 0) && content === model.getText()) recovery?.acknowledge(model.version);
			throwIfCancelled(signal);
			if (this.paused || this.stopped || this.isDisposed) throw new CancellationError();
		} while (generation !== (this.resourceGenerations.get(key) ?? 0) || content !== model.getText());
		return async savedText => {
			const reconcile = async () => {
				do {
					generation = this.resourceGenerations.get(key) ?? 0;
					content = model.getText();
					// File writes are asynchronous: even an undo can invalidate the prepared checkpoint.
					await this.persist(identifier, undefined, () => textBackup(model, metadata));
				} while (generation !== (this.resourceGenerations.get(key) ?? 0) || content !== model.getText());
				recovery?.acknowledge(model.version);
			};
			do {
				await reconcile();
				try {
					await this.persist(identifier, undefined, () => {
						if (model.getText() !== savedText) return textBackup(model, metadata);
						const dirty = this.workingCopies.get(model.uri).find(candidate => candidate.typeId === identifier.typeId && candidate.isDirty && candidate.backup() !== savedText);
						return dirty ? snapshotBackup(dirty) : undefined;
					});
				} catch (error) {
					// A failed discard can outlive new edits; retain their acknowledged content before reporting it.
					try { await reconcile(); }
					catch (checkpointError) { throw new AggregateError([error, checkpointError], 'Recovery discard and current checkpoint failed'); }
					throw error;
				}
			} while (generation !== (this.resourceGenerations.get(key) ?? 0) || content !== model.getText());
		};
	}

	/** Whether final content still matches the current registry and working-copy generation. */
	get isShutdownCurrent(): boolean { return this.paused && this.shutdownSettled && !this.shutdownFailed && this.drainedGeneration === this.generation; }

	/** Pauses timers, retaining change listeners until the lifecycle reports its overall result. */
	shutdown(): Promise<void> {
		if (this.shutdownPromise && (!this.shutdownSettled || this.shutdownFailed || this.isShutdownCurrent)) return this.shutdownPromise;
		this.assertNotDisposed();
		this.paused = true;
		this.shutdownSettled = false;
		this.shutdownFailed = false;
		for (const copy of this.workingCopies.getAll()) {
			if (copy.isDirty || this.timers.get(copy)?.value) this.pendingResources.set(workingCopyBackupKey(copy.resource, copy.typeId), { resource: copy.resource, typeId: copy.typeId });
			this.cancel(copy);
		}
		// Publish before capture: backup serialization can reenter content or registry listeners.
		this.shutdownPromise = Promise.resolve().then(() => this.drain()).catch(error => { this.shutdownFailed = true; throw error; }).finally(() => { this.shutdownSettled = true; });
		return this.shutdownPromise;
	}

	/** Resumes a cancelled attempt only after every lifecycle join has settled. */
	cancelShutdown(): void {
		if (!this.paused || this.stopped || this.isDisposed) return;
		if (!this.shutdownSettled) throw new Error('Backup shutdown must settle before cancellation');
		this.paused = false;
		this.shutdownPromise = undefined;
		for (const copy of this.workingCopies.getAll()) {
			this.track(copy);
			if (copy.isDirty) this.schedule(copy);
		}
		// Include changes, failed cleanup and registrations that arrived during the paused attempt.
		void this.flush().catch(this.onError);
	}

	/** Stops producers after committed shutdown or forced pagehide teardown, before editor and database disposal. */
	completeShutdown(): void {
		if (this.stopped || this.isDisposed) return;
		this.stopped = true;
		this.registrations.clear();
		this.tracked.clearAndDisposeAll();
		this.timers.clear();
		this.edited.clear();
		this.pendingResources.clear();
		this.resourceGenerations.clear();
	}

	private async drain(): Promise<void> {
		let inFlight = this.queues.getAllPending();
		const failures = new Set<unknown>();
		let capturedGeneration: number;
		do {
			capturedGeneration = this.generation;
			const pending = [...this.pendingResources.values()];
			this.pendingResources.clear();
			const writes = pending.flatMap(identifier => {
				const dirty = this.workingCopies.get(identifier.resource).filter(copy => copy.typeId === identifier.typeId && copy.isDirty);
				return dirty.length > 0 ? dirty.map(copy => this.persist(identifier, copy)) : [this.persist(identifier)];
			});
			const results = await Promise.allSettled([...inFlight, ...writes]);
			for (const result of results) {
				if (result.status === 'rejected') failures.add(result.reason);
			}
			inFlight = [];
			// Content, dirty state and registry changes invalidate both capture and async writes.
		} while (capturedGeneration !== this.generation);
		if (failures.size > 0) throw new AggregateError(failures, 'Failed to drain working-copy backups');
		this.drainedGeneration = capturedGeneration;
	}

	private track(copy: IWorkingCopy): void {
		if (this.stopped || this.isDisposed) return;
		if (this.tracked.has(copy)) return;
		this.changed(copy);
		const listeners = new DisposableStore();
		this.timers.set(copy, listeners.add(new MutableDisposable<IDisposable>()));
		listeners.add(copy.onDidChangeContent(() => this.schedule(copy)));
		listeners.add(copy.onDidChangeDirty(() => { if (copy.isDirty) this.edited.add(copy); this.schedule(copy); }));
		this.tracked.set(copy, listeners);
		// A clean editor may be opening for crash restoration; its saved backup remains until restoration finishes.
		if (copy.isDirty) { this.edited.add(copy); this.schedule(copy); }
	}

	private untrack(copy: IWorkingCopy): void {
		if (this.stopped || this.isDisposed) return;
		this.cancel(copy);
		this.tracked.deleteAndDispose(copy);
		this.timers.delete(copy);
		this.changed(copy);
		// A failed recovery can unregister a clean copy. Its durable content still needs recovery.
		if (!this.edited.delete(copy)) return;
		if (this.paused) { this.pendingResources.set(workingCopyBackupKey(copy.resource, copy.typeId), { resource: copy.resource, typeId: copy.typeId }); return; }
		const remaining = this.workingCopies.get(copy.resource).filter(candidate => candidate.typeId === copy.typeId);
		// Unregistration is a lifetime event, not an instruction to discard edits.
		// Capture the last dirty owner before its model is disposed.
		void this.persist(copy, remaining.find(candidate => candidate.isDirty) ?? copy).catch(this.onError);
	}

	private schedule(copy: IWorkingCopy): void {
		if (this.stopped || this.isDisposed) return;
		this.changed(copy);
		this.pendingResources.set(workingCopyBackupKey(copy.resource, copy.typeId), { resource: copy.resource, typeId: copy.typeId });
		this.cancel(copy);
		if (this.paused) return;
		const timer = this.timers.get(copy);
		if (!timer) return;
		timer.value = disposableWindowTimeout(this.ownerWindow, () => {
			timer.clear();
			if (this.paused || this.stopped || this.isDisposed) return;
			void this.persist(copy, copy).catch(this.onError);
		}, BACKUP_DELAY_MS);
	}

	private cancel(copy: IWorkingCopy): void {
		this.timers.get(copy)?.clear();
	}

	private changed(copy: IWorkingCopyIdentifier): void {
		this.generation++;
		const key = workingCopyBackupKey(copy.resource, copy.typeId);
		this.resourceGenerations.set(key, (this.resourceGenerations.get(key) ?? 0) + 1);
	}

	private persist(identifier: IWorkingCopyIdentifier, copy?: IWorkingCopy, capture?: () => WorkingCopyBackup | undefined): Promise<void> {
		const { resource, typeId } = identifier;
		const copies = this.workingCopies.get(resource).filter(candidate => candidate.typeId === typeId);
		for (const candidate of copies) this.cancel(candidate);
		const key = workingCopyBackupKey(resource, typeId);
		this.pendingResources.delete(key);
		const dirtyCopy = copy?.isDirty ? copy : copies.find(candidate => candidate.isDirty);
		let operation: () => Promise<void>;
		try {
			if (capture) {
				// Checkpoints sample only when their existing resource queue reaches this operation.
				operation = () => {
					const backup = capture();
					return backup ? this.backups.store(backup) : this.backups.delete(resource, typeId);
				};
			} else if (dirtyCopy) {
				const backup = snapshotBackup(dirtyCopy);
				operation = () => this.backups.store(backup);
			} else {
				operation = () => {
					// With no live owner there is no evidence of a save or explicit revert.
					if (!copy && copies.length === 0) return Promise.resolve();
					// Ordinary clean/unregister timers must not discard fault data owned by a pending save.
					if (typeId === TEXT_FILE_WORKING_COPY_TYPE_ID && this.retainRecovery?.(resource)) {
						this.pendingResources.set(key, { resource, typeId });
						return Promise.resolve();
					}
					return this.backups.delete(resource, typeId);
				};
			}
		} catch (error) {
			this.pendingResources.set(key, { resource, typeId });
			return Promise.reject(error);
		}
		return this.queues.queue(key, operation).catch(error => {
			if (!this.stopped && !this.isDisposed) this.pendingResources.set(key, { resource, typeId });
			throw error;
		});
	}
}

function textBackup(model: TextModel, metadata: Pick<WorkingCopyBackup, 'typeId' | 'contentType' | 'label'>): WorkingCopyBackup {
	return { resource: model.uri, kind: 'text', content: model.getText(), updatedAt: Date.now(), ...(metadata.typeId ? { typeId: metadata.typeId } : {}), languageId: model.getLanguageId(), ...(metadata.contentType ? { contentType: metadata.contentType } : {}), ...(metadata.label ? { label: metadata.label } : {}) };
}

function snapshotBackup(copy: IWorkingCopy): WorkingCopyBackup {
	return {
		resource: copy.resource,
		kind: copy.backupKind,
		content: copy.backup(),
		updatedAt: Date.now(),
		...(copy.typeId ? { typeId: copy.typeId } : {}),
		...(copy.backupLanguageId ? { languageId: copy.backupLanguageId } : {}),
		...(copy.backupContentType ? { contentType: copy.backupContentType } : {}),
		...(copy.backupLabel ? { label: copy.backupLabel } : {}),
	};
}
