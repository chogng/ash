import { type Event } from '../../../../base/common/event.js';
import { type IDisposable } from '../../../../base/common/lifecycle.js';
import { type URI } from '../../../../base/common/uri.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IWorkingCopy, IWorkingCopyIdentifier } from './workingCopy.js';

/**
 * Registry for active editor-domain working copies.
 *
 * Registration does not transfer ownership: the editor pane still disposes the
 * working copy, while the service only indexes it for Workbench coordination.
 */
export interface IWorkingCopyService extends IDisposable {
	readonly _serviceBrand: undefined;
	readonly onDidRegister: Event<IWorkingCopy>;
	readonly onDidUnregister: Event<IWorkingCopy>;
	readonly onDidChangeDirty: Event<IWorkingCopy>;
	readonly onDidChangeContent: Event<IWorkingCopy>;
	readonly onDidChangeAutoSave: Event<void>;
	/** Domain save policies lease scheduling so the configured saver does not race them. */
	registerAutoSave(workingCopy: IWorkingCopy): IDisposable;
	isAutoSaveManaged(workingCopy: IWorkingCopy): boolean;
	readonly hasDirty: boolean;
	readonly dirtyCount: number;
	readonly dirtyWorkingCopies: readonly IWorkingCopy[];
	isDirty(resource: URI, typeId?: string): boolean;
	register(workingCopy: IWorkingCopy): IDisposable;
	get(identifier: IWorkingCopyIdentifier): IWorkingCopy | undefined;
	get(resource: URI): readonly IWorkingCopy[];
	getAll(): readonly IWorkingCopy[];
}

export const IWorkingCopyService = createServiceIdentifier<IWorkingCopyService>('workingCopyService');
