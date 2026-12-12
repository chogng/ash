import { IDocsService } from '../common/docsService.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import type { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { IFileTextModelService } from '../../../../workbench/services/textmodelResolver/common/textModelResourceService.js';
import { WorkingCopyBackupTracker } from '../../../../workbench/services/workingCopy/browser/workingCopyBackupTracker.js';
import { IWorkingCopyBackupService, type WorkingCopyBackup } from '../../../../workbench/services/workingCopy/common/workingCopyBackupService.js';
import { IWorkingCopyEditorService } from '../../../../workbench/services/workingCopy/common/workingCopyEditorService.js';
import { IWorkingCopyBackupRestorer } from '../../../../workbench/services/workingCopy/common/workingCopyBackupTracker.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';
import type { IWorkingCopy } from '../../../../workbench/services/workingCopy/common/workingCopy.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import { IArtifactCatalogService } from '../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { createArkdownDocsInput, createDocxInput } from './docsEditorInput.js';
import { DOCX_EDITOR_ID, isLocalDocx } from '../common/docs.js';

/** Profile-owned Docs recovery remains independent of the selected conversation workspace. */
export function createDocsBackupContribution(accessor: ServicesAccessor): IWorkbenchContribution {
	const lifetime = new DisposableStore();
	const instantiation = accessor.get(IInstantiationService);
	const backups = accessor.get(IWorkingCopyBackupService);
	const copies = accessor.get(IWorkingCopyService);
	const workingCopyEditors = accessor.get(IWorkingCopyEditorService);
	const restorer = accessor.get(IWorkingCopyBackupRestorer);
	const models = accessor.get(IFileTextModelService);
	const editors = accessor.get(IEditorPart) as EditorParts;
	const lifecycle = accessor.get(ILifecycleService);
	const log = accessor.get(ILogService);
	const notifications = accessor.get(INotificationService);
	const generated = accessor.get(IArtifactCatalogService);
	const docs = accessor.get(IDocsService);
	// Source and Docs facades share a Markdown model, including after either view closes.
	const isDocsCopy = (copy: IWorkingCopy) => copy.typeId === DOCX_EDITOR_ID || copy.backupContentType === 'text/markdown' || /\.md$/iu.test(copy.resource.path);
	const docsEvent = (event: Event<IWorkingCopy>): Event<IWorkingCopy> => (listener, thisArgs, disposables) =>
		event(copy => { if (isDocsCopy(copy)) listener.call(thisArgs, copy); }, undefined, disposables);
	const tracker = lifetime.add(new WorkingCopyBackupTracker({
		getAll: () => copies.getAll().filter(isDocsCopy),
		get: resource => copies.get(resource).filter(isDocsCopy),
		onDidRegister: docsEvent(copies.onDidRegister),
		onDidUnregister: docsEvent(copies.onDidUnregister),
	}, backups, editors.domNode.ownerDocument.defaultView!, error => {
		log.error('Docs backup failed', error);
		notifications.error(error instanceof Error ? error : String(error));
	}, resource => models.hasPendingSaveRecovery(resource)));
	lifetime.add(models.addSaveCompletionParticipant({ prepare: (model, signal, recovery) => tracker.prepareSave(model, signal, recovery) }));
	lifetime.add(lifecycle.onWillShutdown(event => event.join(() => tracker.shutdown(), 'Docs backup drain', () => tracker.isShutdownCurrent)));
	lifetime.add(lifecycle.onDidShutdown(() => tracker.completeShutdown()));
	lifetime.add(lifecycle.onDidShutdownError(reason => { if (reason !== 'pageHide') tracker.cancelShutdown(); }));
	lifetime.add(lifecycle.onBeforeShutdownError(event => { if (event.reason === 'pageHide') tracker.completeShutdown(); }));

	const isDocsBackup = (backup: WorkingCopyBackup) =>
		backup.kind === 'structuredDocument' && backup.typeId === DOCX_EDITOR_ID && isLocalDocx(backup.resource)
		|| backup.kind === 'text' && (backup.contentType === 'text/markdown' || /\.md$/iu.test(backup.resource.path));
	lifetime.add(workingCopyEditors.registerHandler({
		handles: isDocsBackup,
		createEditor: backup => {
			if (backup.typeId === DOCX_EDITOR_ID) return createDocxInput({ resource: backup.resource });
			const source = { resource: backup.resource, label: backup.label, initialText: backup.resource.scheme === 'untitled' ? backup.content : undefined };
			return backup.contentType === 'text/markdown' ? createArkdownDocsInput(source) : { ...source, languageId: 'markdown' };
		},
	}));

	return Object.assign(lifetime, {
		async onWorkspaceRestored(): Promise<void> {
			const pending = await backups.list();
			const generatedResources = new Set(pending
				.filter(backup => docs.isProfileDocumentPath(backup.resource) || generated.hasResource(backup.resource))
				.map(backup => backup.resource.toString()));
			let generatedReady = false;
			if (generatedResources.size) {
				try { await docs.recoverImports(); generatedReady = true; }
				catch (error) { log.error('Docs generated-file recovery catalog failed', error); }
			}
			for (const backup of pending) {
				if (lifetime.isDisposed) return;
				if (generatedResources.has(backup.resource.toString()) && (!generatedReady || !generated.files.some(file => file.resource.toString() === backup.resource.toString()))) continue;
				if (!isDocsBackup(backup)) continue;
				try {
					const recovery = await backups.resolve(backup.resource, backup.typeId);
					if (recovery && isDocsBackup(recovery)) {
						await restorer.restoreBackup(recovery, {
							canRestore: () => !lifetime.isDisposed,
							openEditor: async input => {
								// Restore Artifacts without replacing the selected conversation.
								const groupId = recovery.typeId === DOCX_EDITOR_ID || recovery.contentType === 'text/markdown' ? editors.pageGroupId : editors.groups.find(group => group.id !== editors.pageGroupId)!.id;
								return (await editors.openEditor(input, { pinned: true, inactive: true, preserveFocus: true }, { groupId })).workingCopy;
							},
						});
					}
				} catch (error) {
					log.error('Docs recovery failed', error);
					notifications.error(error instanceof Error ? error : String(error));
				}
			}
		},
	});
}
