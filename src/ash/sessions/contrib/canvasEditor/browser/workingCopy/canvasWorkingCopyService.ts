import { loadCanvasRuntime } from '../../../canvas/common/engine/canvasRuntime.js';
import type { CanvasSource } from '../../../canvas/browser/storage/canvasSource.js';
import { artifactFilesRoot } from '../../../../../platform/artifactCatalog/common/artifactFiles.js';
import { extUri } from '../../../../../base/common/resources.js';
import { FileWorkingCopyManager } from '../../../../../workbench/services/workingCopy/common/fileWorkingCopyManager.js';
import { canvasDocumentName } from '../canvasDocumentOptions.js';
import { canvasDirectory } from '../../../canvas/common/storage/canvasPackage.js';
import { CanvasDocumentCache } from '../../../canvas/browser/storage/canvasDocumentCache.js';
import type { CanvasShape } from '../../../canvas/common/model/canvasDocument.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { registerUntitledArtifact, resolveUntitledArtifact } from '../../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { managedArtifactResource } from '../../../artifact/common/artifactStorage.js';
import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { throwIfCancelled } from '../../../../../base/common/cancellation.js';
import { raceCancellationError, SequencerByKey } from '../../../../../base/common/async.js';
import { observableValue, type IObservable } from '../../../../../base/common/observable.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable, type IReference } from '../../../../../base/common/lifecycle.js';
import { generateUuid, isUUID } from '../../../../../base/common/uuid.js';
import type { URI } from '../../../../../base/common/uri.js';
import { FileKind, FileNotFoundError, IFileService } from '../../../../../platform/files/common/files.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IUserDataProfileService } from '../../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { IWorkingCopyService } from '../../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { ILifecycleService } from '../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { canvasActiveDocumentKey, CanvasWorkingCopy, readActiveCanvasDocument, type CanvasInput } from './canvasWorkingCopy.js';
import { CanvasWorkspaceId, canvasKinds, canvasModes, legacySitesResource, parseCanvasResource, type CanvasKind } from '../../../canvas/common/canvasKinds.js';

/** The Library and tab labels only need this projection. It must never retain a model or its media. */
type CanvasCreationOptions = Pick<CanvasInput, 'assets' | 'media' | 'resources'> & { readonly id?: string; };

export interface CanvasArtifact {
	readonly id: string;
	readonly kind: CanvasKind;
	readonly resource: URI;
	readonly savedResource?: URI;
	readonly name: string;
	readonly editorLabel?: string;
	readonly createdAt?: number;
	readonly hasContent: boolean;
	readonly previewVersion?: IObservable<string>;
}

export interface ICanvasWorkingCopyService {
	readonly _serviceBrand: undefined;
	readonly managedDocuments: readonly CanvasWorkingCopy[];
	readonly artifacts: IObservable<ReadonlyMap<string, CanvasArtifact>>;
	readonly isRestoring: IObservable<boolean>;
	listArtifacts(): Promise<readonly CanvasArtifact[]>;
	resolveArtifact(target: URI | string): Promise<CanvasArtifact | undefined>;
	/** Editors and operations hold a reference for as long as they need the model. */
	acquire(target: URI | string, signal?: AbortSignal): Promise<IReference<CanvasWorkingCopy> | undefined>;
	observeDocument(mode: CanvasWorkspaceId): { document: IObservable<CanvasWorkingCopy | undefined>; ready?: Promise<void>; };
	getDocument(mode: CanvasWorkspaceId | typeof legacySitesResource): CanvasWorkingCopy;
	createArtifactDocument(kind: CanvasKind, shapes: readonly CanvasShape[], title?: string, options?: CanvasCreationOptions): CanvasWorkingCopy;
	importArtifactDocument(kind: CanvasKind, source: CanvasSource, signal?: AbortSignal): Promise<CanvasWorkingCopy>;
	deleteArtifactDocument(document: CanvasWorkingCopy): Promise<void>;
}

export const ICanvasWorkingCopyService = createServiceIdentifier<ICanvasWorkingCopyService>('artifactCanvasWorkingCopyService');

export class CanvasWorkingCopyService extends Disposable implements ICanvasWorkingCopyService {
	declare readonly _serviceBrand: undefined;
	private readonly draftHome: URI;
	private readonly cache = this._register(new CanvasDocumentCache());
	private readonly references = new WeakMap<CanvasWorkingCopy, number>();
	private readonly pending = new SequencerByKey<string>();
	private readonly documents = observableValue<ReadonlyMap<CanvasWorkspaceId | typeof legacySitesResource, CanvasWorkingCopy>>(this, new Map());
	private readonly lifetimes = this._register(new DisposableMap<CanvasWorkingCopy, DisposableStore>());
	private readonly copies = this._register(new FileWorkingCopyManager<CanvasWorkingCopy>(
		(left, right) => extUri.isEqual(left, right),
		document => this.lifetimes.deleteAndDispose(document),
	));
	readonly artifacts = observableValue<ReadonlyMap<string, CanvasArtifact>>(this, new Map());
	readonly isRestoring = observableValue(this, false);
	private readonly staged = new Map<string, CanvasArtifact>();
	private enumeration: Promise<void> | undefined;

	public get managedDocuments(): readonly CanvasWorkingCopy[] {
		return [...this.documents.get().values(), ...this.lifetimes.keys()];
	}

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IWorkingCopyService private readonly workingCopies: IWorkingCopyService,
		@ILifecycleService lifecycle: ILifecycleService,
		@IFileService private readonly files: IFileService,
		@ILogService private readonly log: ILogService,
		@IStorageService private readonly storage: IStorageService,
		@IUserDataProfileService profiles: IUserDataProfileService,
	) {
		super();
		this.draftHome = artifactFilesRoot(profiles.currentProfile.location);
		// Browser reload cannot wait for the final asynchronous write.
		this._register(addDisposableListener(mainWindow, 'beforeunload', (event: BeforeUnloadEvent) => {
			if (!lifecycle.willShutdown && this.managedDocuments.some(document =>
				document.artifactKind ? document.isDirty || document.needsSaveRetry : !document.automaticallySaves && document.isDirty
			)) {
				event.preventDefault();
				event.returnValue = '';
			}
		}));
		this._register(addDisposableListener(mainWindow, 'pagehide', () => {
			for (const document of this.managedDocuments) {
				if (document.automaticallySaves) { void document.flushAutoSave(); }
			}
		}));
		if (lifecycle.registerWindowReuseBlocker) {
			this._register(lifecycle.registerWindowReuseBlocker(() => this.managedDocuments.some(document =>
				document.isDirty || document.needsSaveRetry || document.isFileBusy)));
		}
		this._register(lifecycle.onBeforeShutdown(event => event.veto(this.confirmDiscard(), 'unsavedArtifacts')));
		this._register(lifecycle.onWillShutdown(event => event.join(async () => {
			for (const document of this.managedDocuments) {
				if (document.automaticallySaves && !(await document.flushAutoSave())) { throw new Error(document.saveStatus); }
			}
		}, 'Artifacts automatic save', () => this.managedDocuments.every(document => !document.automaticallySaves || (!document.isDirty && !document.needsSaveRetry && !document.isRestoring)))));
	}

	private packageResource(kind: CanvasKind, id: string): URI {
		return this.draftHome.joinPathSegment(kind).joinPathSegment(id);
	}

	/** Legacy commands and pins carry only an ID. Probe its possible locations without listing a directory. */
	private async findKind(id: string): Promise<CanvasKind | undefined> {
		const known = this.artifacts.get().get(id) ?? this.staged.get(id);
		if (known) return known.kind;
		const matches = await Promise.all(canvasKinds.map(async kind => {
			try {
				if ((await this.files.stat(this.packageResource(kind, id))).kind === FileKind.Directory) return kind;
			} catch (error) {
				if (!(error instanceof FileNotFoundError)) this.log.warn('artifacts', 'Could not locate canvas artifact', kind, error);
			}
			return undefined;
		}));
		const candidates = matches.filter(kind => kind !== undefined);
		return candidates.length === 1 ? candidates[0] : undefined;
	}

	private async lookup(target: URI | string) {
		if (typeof target !== 'string') return parseCanvasResource(target);
		if (!isUUID(target)) return undefined;
		const kind = await this.findKind(target);
		return kind && { kind, id: target };
	}

	public async acquire(target: URI | string, signal?: AbortSignal): Promise<IReference<CanvasWorkingCopy> | undefined> {
		if (signal) throwIfCancelled(signal);
		const input = await this.lookup(target);
		if (signal) throwIfCancelled(signal);
		if (!input || this.isDisposed) return undefined;
		await loadCanvasRuntime();
		if (signal) throwIfCancelled(signal);
		if ('mode' in input) {
			return this.pending.queue(input.mode, async () => {
				if (signal) throwIfCancelled(signal);
				if (this.isDisposed) return undefined;
				const document = this.getDocument(input.mode);
				if (document.isReadOnly) await document.retryWriteAccess();
				if (document.isDisposed) return undefined;
				return this.retain(input.mode, document, signal);
			});
		}
		const { kind, id } = input;
		return this.pending.queue(id, async () => {
			if (signal) throwIfCancelled(signal);
			const known = this.artifacts.get().get(id);
			if (this.isDisposed || known && known.kind !== kind) return undefined;
			let document = this.copies.get(managedArtifactResource(kind, id));
			if (!document) {
				using pending = new DisposableStore();
				document = pending.add(this.instantiation.createInstance(CanvasWorkingCopy, { cache: this.cache, kind, id, resource: this.packageResource(kind, id) }));
				if (signal) {
					await raceCancellationError(document.ready, signal);
					throwIfCancelled(signal);
				} else {
					await document.ready;
				}
				if (this.isDisposed || document.needsSaveRetry || !document.savedRevision) return undefined;
				pending.delete(document);
				this.addArtifactDocument(id, document, false);
			} else if (document.isReadOnly) await document.retryWriteAccess();
			if (document.isDisposed) return undefined;
			return this.retain(id, document, signal);
		});
	}

	private async retain(key: string, document: CanvasWorkingCopy, signal?: AbortSignal): Promise<IReference<CanvasWorkingCopy>> {
		// Cancellation may arrive while a retained copy reads the revision after a handoff.
		// Release any idle lease inside the same queue before another window tries to write.
		if (signal?.aborted) {
			if (!this.references.get(document)) await document.releaseWriteAccess();
			throwIfCancelled(signal);
		}
		const reference = document.artifactKind ? this.copies.acquire(document) : undefined;
		this.references.set(document, (this.references.get(document) ?? 0) + 1);
		return Object.assign(toDisposable(() => {
			reference?.dispose();
			const count = this.references.get(document)! - 1;
			this.references.set(document, count);
			if (!count) this.releaseIdleWriter(key, document);
		}), { object: document });
	}

	// A library preview or retained undo stack must not hold a package open for editing.
	private releaseIdleWriter(key: string, document: CanvasWorkingCopy): void {
		if (document.isDisposed) return;
		void this.pending.queue(key, async () => {
			if (!this.references.get(document)) await document.releaseWriteAccess();
		}).catch(error => this.log.warn('artifacts', 'Failed to release canvas writer', error));
	}

	public async resolveArtifact(target: URI | string): Promise<CanvasArtifact | undefined> {
		const input = await this.lookup(target);
		if (!input || 'mode' in input) return undefined;
		return this.pending.queue(input.id, async () => {
			const entry = await this.readArtifact(input.kind, input.id);
			if (entry) this.publish(entry);
			return entry;
		});
	}

	private async readArtifact(kind: CanvasKind, id: string): Promise<CanvasArtifact | undefined> {
		if (this.isDisposed) return undefined;
		const existing = this.artifacts.get().get(id) ?? this.staged.get(id);
		if (existing) return existing.kind === kind ? existing : undefined;
		const savedResource = this.packageResource(kind, id).joinPathSegment('manifest.json');
		try {
			const read = await this.files.readFile(savedResource);
			if (this.isDisposed) return undefined;
			const index = canvasDirectory(read.content);
			if (index) {
				if (index.documentId !== id || index.mode !== canvasModes[kind]) return undefined;
				return { id, kind, resource: managedArtifactResource(kind, id), savedResource, name: index.name, createdAt: index.createdAt, hasContent: index.hasContent };
			}
			const document = await this.cache.read(read);
			if (this.isDisposed) return undefined;
			if (document.documentId !== id || document.mode !== canvasModes[kind]) return undefined;
			return {
				id, kind, name: canvasDocumentName(document, kind), resource: managedArtifactResource(kind, id), savedResource,
				createdAt: document.createdAt, hasContent: !!document.shapes.length,
			};
		} catch (error) {
			if (!(error instanceof FileNotFoundError)) this.log.warn('artifacts', 'Failed to read canvas manifest', savedResource.toString(), error);
			return undefined;
		}
	}

	public async listArtifacts(): Promise<readonly CanvasArtifact[]> {
		await (this.enumeration ??= this.enumerate());
		return [...this.artifacts.get().values()];
	}

	private async enumerate(): Promise<void> {
		this.isRestoring.set(true, undefined);
		try {
			const results = await Promise.allSettled(canvasKinds.map(async kind => {
				const entries = await this.files.readDirectory(this.draftHome.joinPathSegment(kind)).catch(error => {
					if (error instanceof FileNotFoundError) return [];
					throw error;
				});
				for (const entry of entries) {
					if (this.isDisposed) return;
					const id = entry.name;
					if (entry.kind !== FileKind.Directory || !isUUID(id)) continue;
					await this.pending.queue(id, async () => {
						const artifact = await this.readArtifact(kind, id);
						if (artifact && !this.artifacts.get().has(id)) this.staged.set(id, artifact);
					});
				}
			}));
			if (this.isDisposed) return;
			for (const result of results) {
				if (result.status === 'rejected') {
					this.enumeration = undefined;
					this.log.error('artifacts', 'Failed to list canvas artifacts', result.reason);
				}
			}
			if (this.staged.size) this.artifacts.set(new Map([...this.artifacts.get(), ...this.staged]), undefined);
		} finally {
			this.staged.clear();
			this.isRestoring.set(false, undefined);
		}
	}

	private publish(entry: CanvasArtifact): void {
		this.staged.delete(entry.id);
		const existing = this.artifacts.get().get(entry.id);
		if (existing && existing.name === entry.name && existing.editorLabel === entry.editorLabel && existing.hasContent === entry.hasContent
			&& !!existing.savedResource === !!entry.savedResource && existing.createdAt === entry.createdAt && existing.previewVersion === entry.previewVersion) return;
		this.artifacts.set(new Map(this.artifacts.get()).set(entry.id, entry), undefined);
	}

	public createArtifactDocument(kind: CanvasKind, shapes: readonly CanvasShape[], title?: string, options: CanvasCreationOptions = {}): CanvasWorkingCopy {
		const { id = generateUuid(), assets, media, resources } = options;
		if (!isUUID(id) || this.artifacts.get().has(id) || this.staged.has(id)) throw new Error('Invalid or duplicate canvas document ID');
		const resource = this.packageResource(kind, id);
		const document = this.instantiation.createInstance(CanvasWorkingCopy, { cache: this.cache, kind, id, resource, shapes, title, assets, media, resources });
		this.addArtifactDocument(id, document, true);
		if (!shapes.length && !resources) {
			const canDiscard = () => !document.isDirty && !document.isBusy && !document.needsSaveRetry && !document.savedRevision;
			registerUntitledArtifact(this.storage, document.resource, () => {
				if (!canDiscard()) return false;
				this.forget(id, document);
				return true;
			}, () => canDiscard() && !document.model.canUndo && !document.model.canRedo && !document.model.value.title);
		}
		return document;
	}

	/** Publish only after the new ID has its own durable manifest and media. */
	public async importArtifactDocument(kind: CanvasKind, source: CanvasSource, signal?: AbortSignal): Promise<CanvasWorkingCopy> {
		const id = generateUuid();
		return this.pending.queue(id, async () => {
			using pending = new DisposableStore();
			const resource = this.packageResource(kind, id);
			try {
				await this.files.stat(resource);
				throw new Error('Canvas directory already exists');
			} catch (error) {
				if (!(error instanceof FileNotFoundError)) throw error;
			}
			signal?.throwIfAborted();
			let document: CanvasWorkingCopy;
			try {
				document = pending.add(this.instantiation.createInstance(CanvasWorkingCopy, {
					cache: this.cache, kind, id, resource, source,
				}));
				if (!await document.flushAutoSave() || !document.savedRevision) throw new Error('Could not save imported artifact');
				signal?.throwIfAborted();
				if (this.isDisposed) throw new Error('Artifact workspace closed');
			} catch (error) {
				pending.dispose();
				await this.files.delete(resource, 'ignore', 'recursive');
				throw error;
			}
			this.addArtifactDocument(id, document, true);
			pending.delete(document);
			return document;
		});
	}

	private addArtifactDocument(id: string, document: CanvasWorkingCopy, created: boolean): void {
		const lifetime = this.lifetimes.set(document, new DisposableStore());
		lifetime.add(document);
		lifetime.add(this.workingCopies.register(document));
		lifetime.add(this.workingCopies.registerAutoSave(document));
		this.copies.add(document);
		// Untitled work and the first edit retain a window reference for undo, autosave and retries.
		// Merely opening a saved file, reading it for a tool or rendering its cover does not.
		const version = observableValue<string>(id, document.model.version);
		let retained = created;
		if (created) lifetime.add(this.copies.acquire(document));
		const update = () => {
			if (!retained && (document.isDirty || document.model.canUndo || document.model.canRedo)) {
				retained = true;
				lifetime.add(this.copies.acquire(document));
			}
			if (retained) version.set(document.model.version, undefined);
			const savedResource = document.savedRevision ? document.savedResource : undefined;
			if (created && savedResource && !this.artifacts.get().get(id)?.savedResource) resolveUntitledArtifact(this.storage, document.resource, true);
			this.publish({
				id, kind: document.kind, name: document.name, editorLabel: document.editorLabel, resource: document.resource, savedResource,
				createdAt: document.model.value.createdAt, hasContent: !!document.model.value.shapes.length,
				previewVersion: retained ? version : undefined,
			});
		};
		lifetime.add(document.onDidChangeLabel(update));
		lifetime.add(document.onDidChangeContent(update));
		update();
	}

	private forget(id: string, document: CanvasWorkingCopy): void {
		this.staged.delete(id);
		const remaining = new Map(this.artifacts.get());
		remaining.delete(id);
		this.artifacts.set(remaining, undefined);
		this.lifetimes.deleteAndDispose(document);
	}

	public async deleteArtifactDocument(document: CanvasWorkingCopy): Promise<void> {
		const id = document.model.value.documentId;
		await this.pending.queue(id, async () => {
			if (!this.lifetimes.has(document)) return;
			const saved = document.savedResource;
			await document.deleteManagedArtifact(() => {
				this.forget(id, document);
				resolveUntitledArtifact(this.storage, document.resource, false);
			});
			if (saved) this.cache.forget(saved.toString());
		});
	}

	/** A Library visit may restore an existing standalone file, but cannot create a blank workspace. */
	public observeDocument(mode: CanvasWorkspaceId) {
		const document = this.documents.map(documents => documents.get(mode));
		if (document.get() || !readActiveCanvasDocument(this.storage, canvasActiveDocumentKey(mode), this.draftHome)) return { document };
		const ready = loadCanvasRuntime().then(() => {
			if (!this.isDisposed && !document.get()) this.releaseIdleWriter(mode, this.getDocument(mode));
		});
		return { document, ready };
	}

	public getDocument(mode: CanvasWorkspaceId | typeof legacySitesResource): CanvasWorkingCopy {
		let document = this.documents.get().get(mode);
		if (!document) {
			document = this._register(this.instantiation.createInstance(CanvasWorkingCopy, mode));
			this._register(this.workingCopies.register(document));
			this._register(this.workingCopies.registerAutoSave(document));
			this.documents.set(new Map(this.documents.get()).set(mode, document), undefined);
		}
		return document;
	}

	private async confirmDiscard(): Promise<boolean> {
		for (const document of this.managedDocuments) {
			if (await document.confirmDiscard()) { return true; }
		}
		return false;
	}
}
