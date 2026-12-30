import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import type { WorkingCopyBackup } from './workingCopyBackupService.js';

interface IWorkingCopyEditorHandler {
	handles(backup: WorkingCopyBackup): boolean;
	createEditor(backup: WorkingCopyBackup): IResourceEditorInput | Promise<IResourceEditorInput>;
}

interface IResourceDraftProvider {
	handles(resource: URI): boolean;
	hasDraft(resource: URI): Promise<boolean>;
	discardDraft(resource: URI): Promise<void>;
}

export const IWorkingCopyEditorService = createDecorator<IWorkingCopyEditorService>('workingCopyEditorService');

export interface IWorkingCopyEditorService {
	readonly _serviceBrand: undefined;
	/** File operations must account for closed drafts even when their editor is disabled. */
	registerDraftProvider(provider: IResourceDraftProvider): IDisposable;
	hasDraft(resource: URI): Promise<boolean>;
	discardDraft(resource: URI): Promise<void>;
	registerHandler(handler: IWorkingCopyEditorHandler): IDisposable;
	getHandler(backup: WorkingCopyBackup): IWorkingCopyEditorHandler | undefined;
}

/** Maps a backup's domain to an editor input. The restoring host chooses its destination. */
export class WorkingCopyEditorService extends Disposable implements IWorkingCopyEditorService {
	declare readonly _serviceBrand: undefined;
	private readonly draftProviders = new Set<IResourceDraftProvider>();
	private readonly handlers = new Set<IWorkingCopyEditorHandler>();

	constructor() {
		super();
		this._register(toDisposable(() => this.handlers.clear()));
		this._register(toDisposable(() => this.draftProviders.clear()));
	}

	registerDraftProvider(provider: IResourceDraftProvider): IDisposable {
		this.assertNotDisposed();
		this.draftProviders.add(provider);
		return toDisposable(() => this.draftProviders.delete(provider));
	}

	async hasDraft(resource: URI): Promise<boolean> {
		for (const provider of this.draftProviders) {
			if (provider.handles(resource) && await provider.hasDraft(resource)) return true;
		}
		return false;
	}

	async discardDraft(resource: URI): Promise<void> {
		for (const provider of this.draftProviders) {
			if (provider.handles(resource)) await provider.discardDraft(resource);
		}
	}

	registerHandler(handler: IWorkingCopyEditorHandler): IDisposable {
		this.assertNotDisposed();
		this.handlers.add(handler);
		return toDisposable(() => this.handlers.delete(handler));
	}

	getHandler(backup: WorkingCopyBackup): IWorkingCopyEditorHandler | undefined {
		for (const handler of this.handlers) {
			if (handler.handles(backup)) return handler;
		}
		return undefined;
	}
}

registerSingleton(IWorkingCopyEditorService, WorkingCopyEditorService, InstantiationType.Delayed);
