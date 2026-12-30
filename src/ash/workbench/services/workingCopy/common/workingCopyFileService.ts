import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import type { IWorkingCopy } from './workingCopy.js';
import { IWorkingCopyService } from './workingCopyService.js';

export const IWorkingCopyFileService = createDecorator<IWorkingCopyFileService>('workingCopyFileService');

export type WorkingCopyFileOperation =
	{ readonly operation: 'move'; readonly source: URI; readonly target: URI; readonly preserveTargetCopies?: readonly IWorkingCopy[]; }
	| { readonly operation: 'delete'; readonly resource: URI; readonly discard?: ReadonlyMap<IWorkingCopy, string>; }
	| { readonly operation: 'create'; readonly resource: URI; };

export type WorkingCopyFileEvent = WorkingCopyFileOperation & { readonly correlationId: number; };
type WorkingCopyFileOperationCompletion = (committed: readonly WorkingCopyFileEvent[]) => Promise<void>;
export type WorkingCopyFileOperationRunner = (operation: WorkingCopyFileOperation, apply: () => Promise<boolean>) => Promise<boolean>;

export interface IWorkingCopyFileOperationParticipant {
	/** Prepare before the write. Completion receives the ordered committed operations after the transaction settles. */
	participate(event: WorkingCopyFileEvent): Promise<WorkingCopyFileOperationCompletion | void>;
	/** Reconcile state after the caller has finished compensating failed writes. */
	onDidFail?(event: WorkingCopyFileEvent): Promise<void>;
}

export interface IWorkingCopyFileService {
	readonly _serviceBrand: undefined;
	readonly onWillRunWorkingCopyFileOperation: Event<WorkingCopyFileEvent>;
	readonly onDidRunWorkingCopyFileOperation: Event<WorkingCopyFileEvent>;
	readonly onDidFailWorkingCopyFileOperation: Event<WorkingCopyFileEvent>;
	addFileOperationParticipant(participant: IWorkingCopyFileOperationParticipant): IDisposable;
	/** Returns dirty working copies for the file or directory addressed by the operation. */
	getDirty(resource: URI): readonly IWorkingCopy[];
	/** A caller can supply copy-and-remove for a move across providers. False means the transfer was cancelled. */
	move(source: URI, target: URI, transfer?: () => Promise<boolean>): Promise<boolean>;
	delete(resource: URI, discard?: ReadonlyMap<IWorkingCopy, string>): Promise<void>;
	/** Participants prepare per write. The caller settles any compensation before rejecting the transaction. */
	runFileOperations<T>(apply: (execute: WorkingCopyFileOperationRunner) => Promise<T>): Promise<{ readonly result: T; readonly completionErrors: readonly unknown[]; }>;
}

export class WorkingCopyFileService extends Disposable implements IWorkingCopyFileService {
	declare readonly _serviceBrand: undefined;
	private correlationId = 0;
	private readonly participants = new Set<IWorkingCopyFileOperationParticipant>();
	private readonly willRun = this._register(new Emitter<WorkingCopyFileEvent>());
	private readonly didRun = this._register(new Emitter<WorkingCopyFileEvent>());
	private readonly didFail = this._register(new Emitter<WorkingCopyFileEvent>());
	readonly onWillRunWorkingCopyFileOperation = this.willRun.event;
	readonly onDidRunWorkingCopyFileOperation = this.didRun.event;
	readonly onDidFailWorkingCopyFileOperation = this.didFail.event;

	constructor(
		@IWorkingCopyService private readonly copies: IWorkingCopyService,
		@IUriIdentityService private readonly identity: IUriIdentityService,
		@IFileService private readonly files: IFileService,
	) { super(); }

	addFileOperationParticipant(participant: IWorkingCopyFileOperationParticipant): IDisposable {
		this.assertNotDisposed();
		this.participants.add(participant);
		return toDisposable(() => this.participants.delete(participant));
	}

	getDirty(resource: URI): readonly IWorkingCopy[] {
		return this.copies.dirtyWorkingCopies.filter(copy => this.identity.extUri.isEqualOrParent(copy.resource, resource));
	}

	move(source: URI, target: URI, transfer?: () => Promise<boolean>): Promise<boolean> {
		return this.run({ operation: 'move', source, target }, transfer ?? (async () => {
			await this.files.rename(source, target, 'error');
			return true;
		}));
	}

	async delete(resource: URI, discard?: ReadonlyMap<IWorkingCopy, string>): Promise<void> {
		await this.run({ operation: 'delete', resource, discard }, async () => {
			await this.files.delete(resource, 'error', 'recursive');
			return true;
		});
	}

	private async run(operation: WorkingCopyFileOperation, apply: () => Promise<boolean>): Promise<boolean> {
		const { result, completionErrors } = await this.runFileOperations(execute => execute(operation, apply));
		if (completionErrors.length) throw new AggregateError(completionErrors, completionErrors.map(String).join('\n'));
		return result;
	}

	async runFileOperations<T>(apply: (execute: WorkingCopyFileOperationRunner) => Promise<T>): Promise<{ readonly result: T; readonly completionErrors: readonly unknown[]; }> {
		this.assertNotDisposed();
		const pending: { event: WorkingCopyFileEvent; complete: WorkingCopyFileOperationCompletion[]; }[] = [];
		const failed: WorkingCopyFileEvent[] = [];
		const execute: WorkingCopyFileOperationRunner = async (operation, write) => {
			const event = { ...operation, correlationId: ++this.correlationId };
			const complete: WorkingCopyFileOperationCompletion[] = [];
			try {
				for (const participant of [...this.participants]) {
					const finish = await participant.participate(event);
					if (finish) complete.push(finish);
				}
				this.willRun.fire(event);
				const applied = await write();
				if (applied) pending.push({ event, complete });
				else failed.push(event);
				return applied;
			} catch (error) {
				failed.push(event);
				throw error;
			}
		};
		let result: T;
		try {
			result = await apply(execute);
		} catch (error) {
			const reconciliationErrors: unknown[] = [];
			for (const event of [...pending.map(item => item.event), ...failed]) {
				this.didFail.fire(event);
				for (const participant of this.participants) {
					try { await participant.onDidFail?.(event); }
					catch (failure) { reconciliationErrors.push(failure); }
				}
			}
			if (reconciliationErrors.length) throw new AggregateError([error, ...reconciliationErrors], String(error));
			throw error;
		}
		const completionErrors: unknown[] = [];
		for (const event of failed) this.didFail.fire(event);
		const committed = pending.map(({ event }) => event);
		for (const { event, complete } of pending) {
			for (const finish of complete) {
				try { await finish(committed); }
				catch (error) { completionErrors.push(error); }
			}
			this.didRun.fire(event);
		}
		return { result, completionErrors };
	}

	protected override disposeCore(): void {
		this.participants.clear();
		super.disposeCore();
	}
}

registerSingleton(IWorkingCopyFileService, WorkingCopyFileService, InstantiationType.Delayed);
