import { URI } from '../../../../base/common/uri.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { localize } from '../../../../nls.js';
import { IFileTextModelService } from '../../../services/textmodelResolver/common/textModelResourceService.js';
import type { WorkingCopyBackupTracker } from '../../../services/workingCopy/browser/workingCopyBackupTracker.js';
import type { IWorkingCopyIdentifier } from '../../../services/workingCopy/common/workingCopy.js';
import { workingCopyBackupKey } from '../../../services/workingCopy/common/workingCopyBackupService.js';
import { IWorkingCopyFileService, type WorkingCopyFileEvent } from '../../../services/workingCopy/common/workingCopyFileService.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import { getEditorWorkingCopies, isResourceDiffEditorInput, type IEditorPane } from '../../../common/editor.js';
import { IEditorPartsService } from './editorParts.js';

export class EditorWorkingCopyFileOperations extends Disposable {
	constructor(
		private readonly backups: WorkingCopyBackupTracker,
		@IWorkingCopyFileService files: IWorkingCopyFileService,
		@IWorkingCopyService private readonly workingCopies: IWorkingCopyService,
		@IFileTextModelService private readonly textModels: IFileTextModelService,
		@IUriIdentityService private readonly identity: IUriIdentityService,
		@IEditorPartsService private readonly editors: IEditorPartsService,
		@IWorkspaceContextService workspaceContext: IWorkspaceContextService,
	) {
		super();
		this._register(files.addFileOperationParticipant({
			participate: async event => {
				const workspace = workspaceContext.getWorkspace();
				const isCurrent = () => !this.isDisposed && workspaceContext.getWorkspace() === workspace;
				const resources = event.operation === 'move' ? [event.source, event.target] : [event.resource];
				const openModels = textModels.getModels().filter(model => resources.some(resource => this.identity.extUri.isEqualOrParent(model.uri, resource)));
				await Promise.all(openModels.map(model => textModels.waitForSaveRecovery(model.uri)));
				if (!isCurrent()) throw new CancellationError();
				if (event.operation === 'move') {
					// Do not put an incompatible disk baseline under a dirty target editor.
					if (files.getDirty(event.target).some(copy => !event.preserveTargetCopies?.includes(copy) && !this.identity.extUri.isEqualOrParent(copy.resource, event.source))) {
						throw new Error(localize('files.moveDirtyTarget', 'Save or revert unsaved changes in {0} before moving files there.', event.target.toString()));
					}
				}
				if (event.operation !== 'create') {
					const source = event.operation === 'move' ? event.source : event.resource;
					await Promise.all(files.getDirty(source).map(copy => this.backups.checkpoint(copy)));
				}
				if (!isCurrent()) throw new CancellationError();
				return async committed => {
					if (!isCurrent()) return;
					if (event.operation === 'create') {
						await this.reconcile(event.resource);
					} else {
						if (event.operation === 'move') await this.reconcile(event.target);
						await this.updateEditors(event, committed.slice(committed.indexOf(event)), isCurrent);
					}
				};
			},
			onDidFail: event => event.operation === 'move' ? this.reconcile(event.source, event.target) : this.reconcile(event.resource),
		}));
	}

	private async reconcile(...resources: URI[]): Promise<void> {
		if (this.isDisposed) return;
		const models = this.textModels.getModels().filter(model => resources.some(resource => this.identity.extUri.isEqualOrParent(model.uri, resource)));
		await Promise.all(models.map(model => this.textModels.refresh(model.uri, true)));
	}

	private async updateEditors(event: Exclude<WorkingCopyFileEvent, { operation: 'create'; }>, committed: readonly WorkingCopyFileEvent[], isCurrent: () => boolean): Promise<void> {
		const source = event.operation === 'move' ? event.source : event.resource;
		const retired = new Map<string, IWorkingCopyIdentifier & { readonly content: string; }>();
		const errors: unknown[] = [];
		// Opening or closing an editor mutates its group. Capture the inputs before awaiting.
		const editors = this.editors.groups.flatMap(group => group.inputs.map(input => ({ group, input })));
		try {
			for (const { group, input } of editors) {
				if (!isCurrent()) return;
				if (isResourceDiffEditorInput(input) || !group.inputs.includes(input)
					|| !this.identity.extUri.isEqualOrParent(input.resource, source)) continue;
				const pane = group.getEditorPane(input);
				const copy = pane?.workingCopy;
				const destination = this.resolveDestination(input.resource, committed);
				if ('deleted' in destination) {
					const dirty = pane ? getEditorWorkingCopies(pane).filter(candidate => candidate.isDirty).map(candidate => ({
						resource: candidate.resource, typeId: candidate.typeId, content: candidate.backup(), candidate,
					})) : [];
					// Consent covers the draft version present when Explorer asked for confirmation.
					if (!destination.deleted.discard || dirty.some(draft => destination.deleted.discard?.get(draft.candidate) !== draft.content)) {
						await this.reconcile(input.resource);
						continue;
					}
					if (await group.closeEditor(input, { skipConfirmation: true })) {
						for (const { resource, typeId, content } of dirty) {
							retired.set(workingCopyBackupKey(resource, typeId), { resource, typeId, content });
						}
					}
					continue;
				}
				const target = destination.resource;
				if (target.toString() === input.resource.toString()) continue;
				const replacement = copy?.isDirty
					? { resource: target, editorId: input.editorId ?? pane?.id, languageId: copy.backupLanguageId, contentType: copy.backupContentType }
					: input.rename?.(target) ?? { resource: target };
				const checkpoint = async (targetPane: IEditorPane): Promise<void> => {
					const targetCopy = targetPane.workingCopy;
					if (!copy?.isDirty || copy === targetCopy) return;
					const transferError = () => new Error(localize('files.moveDraftConflict', 'Could not transfer unsaved changes from {0} to {1}. The original changes are still available.', copy.resource.toString(), target.toString()));
					if (!targetCopy || targetCopy.typeId !== copy.typeId) throw transferError();
					// A previous split may have transferred this same source model already.
					const key = workingCopyBackupKey(copy.resource, copy.typeId);
					let transferred = retired.get(key)?.content;
					while (copy.isDirty) {
						const content = copy.backup();
						const existing = targetCopy.backup();
						if (targetCopy.isDirty && existing !== content && existing !== transferred) throw transferError();
						if (existing !== content) await targetCopy.restoreBackup(content);
						transferred = content;
						await this.backups.checkpoint(targetCopy);
						if (!isCurrent()) throw new CancellationError();
						if (copy.backup() === content) break;
					}
					if (transferred !== undefined) retired.set(key, { resource: copy.resource, typeId: copy.typeId, content: transferred });
				};
				try {
					await this.reconcile(target);
					if (isCurrent()) await group.replaceEditor(input, replacement, copy ? checkpoint : undefined);
				} catch (error) {
					if (isCurrent() && group.inputs.includes(input)) errors.push(error);
				}
			}
		} finally {
			for (const copy of retired.values()) {
				if (isCurrent() && !this.workingCopies.get(copy.resource).some(candidate => candidate.typeId === copy.typeId)) {
					await this.backups.discardClosedBackup(copy, isCurrent);
				}
			}
		}
		if (errors.length) throw new AggregateError(errors, errors.map(error => String(error)).join('\n'));
	}

	private resolveDestination(resource: URI, committed: readonly WorkingCopyFileEvent[]): { resource: URI; } | { deleted: Extract<WorkingCopyFileEvent, { operation: 'delete'; }>; } {
		for (const event of committed) {
			if (event.operation === 'delete') {
				if (this.identity.extUri.isEqualOrParent(resource, event.resource)) return { deleted: event };
			} else if (event.operation === 'move' && this.identity.extUri.isEqualOrParent(resource, event.source)) {
				const relative = resource.path.slice(event.source.path.length).replace(/^\//u, '');
				resource = relative ? URI.joinPath(event.target, relative) : event.target;
			}
		}
		return { resource };
	}
}
