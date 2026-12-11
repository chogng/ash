import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import type { WorkingCopyBackup } from './workingCopyBackupService.js';

interface IWorkingCopyEditorHandler {
	handles(backup: WorkingCopyBackup): boolean;
	createEditor(backup: WorkingCopyBackup): IResourceEditorInput | Promise<IResourceEditorInput>;
}

export const IWorkingCopyEditorService = createDecorator<IWorkingCopyEditorService>('workingCopyEditorService');

export interface IWorkingCopyEditorService {
	registerHandler(handler: IWorkingCopyEditorHandler): IDisposable;
	getHandler(backup: WorkingCopyBackup): IWorkingCopyEditorHandler | undefined;
}

/** Maps a backup's domain to an editor input. The restoring host chooses its destination. */
export class WorkingCopyEditorService extends Disposable implements IWorkingCopyEditorService {
	private readonly handlers = new Set<IWorkingCopyEditorHandler>();

	constructor() {
		super();
		this._register(toDisposable(() => this.handlers.clear()));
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
