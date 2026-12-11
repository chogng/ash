import { isCancellationError } from '../../../../base/common/errors.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { extname } from '../../../../base/common/path.js';
import { basename } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { isResourceDiffEditorInput } from '../../../../workbench/common/editor.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { IWorkingCopyBackupRestorer } from '../../../../workbench/services/workingCopy/common/workingCopyBackupTracker.js';
import { IWorkingCopyEditorService } from '../../../../workbench/services/workingCopy/common/workingCopyEditorService.js';
import type { WorkingCopyBackup } from '../../../../workbench/services/workingCopy/common/workingCopyBackupService.js';
import { PdfDocumentModel } from './pdfDocumentModel.js';
import { IPdfWorkingCopyService, PdfWorkingCopyService } from './pdfWorkingCopyService.js';
import './pdfConfiguration.js';

registerSingleton(IPdfWorkingCopyService, PdfWorkingCopyService, InstantiationType.Delayed);

const id = 'sessions.editor.pdfPreview';

registerWorkbenchContribution('sessions.pdfPreview.backup', WorkbenchPhase.BlockRestore, accessor => {
	const editors = accessor.get(IEditorPart);
	const restorer = accessor.get(IWorkingCopyBackupRestorer);
	const editorResolver = accessor.get(IWorkingCopyEditorService);
	const pdfWorkingCopies = accessor.get(IPdfWorkingCopyService);
	const { backups } = pdfWorkingCopies;
	const lifecycle = accessor.get(ILifecycleService);
	const log = accessor.get(ILogService);
	const notifications = accessor.get(INotificationService);
	const lifetime = new DisposableStore();
	const reportFailure = (error: unknown, logMessage: string, message: string): void => {
		if (lifetime.isDisposed || isCancellationError(error)) return;
		log.error('pdf', logMessage, error);
		notifications.error(message);
	};
	const reportBackupFailure = (error: unknown): void => reportFailure(error, 'PDF backup failed',
		localize('sessions.pdfPreview.backupFailed', 'Could not back up PDF changes.'));
	const handles = (backup: WorkingCopyBackup) => backup.kind === 'structuredDocument' && backup.contentType === 'application/pdf' &&
		(backup.typeId === undefined || backup.typeId === PdfDocumentModel.WORKING_COPY_TYPE_ID);
	lifetime.add(editorResolver.registerHandler({
		handles,
		createEditor: backup => ({ resource: backup.resource, contentType: backup.contentType, editorId: id }),
	}));
	const tracker = lifetime.add(pdfWorkingCopies.trackBackups(editors.domNode.ownerDocument.defaultView!, reportBackupFailure));
	lifetime.add(lifecycle.onWillShutdown(event => event.join(async () => {
		try { await tracker.shutdown(); }
		catch (error) {
			if (event.reason !== 'pageHide') reportBackupFailure(error);
			throw error;
		}
	}, 'PDF backup drain', () => tracker.isShutdownCurrent)));
	lifetime.add(lifecycle.onDidShutdown(() => tracker.completeShutdown()));
	lifetime.add(lifecycle.onDidShutdownError(reason => { if (reason !== 'pageHide') tracker.cancelShutdown(); }));
	lifetime.add(lifecycle.onBeforeShutdownError(event => { if (event.reason === 'pageHide') tracker.completeShutdown(); }));

	return Object.assign(lifetime, {
		async onWorkspaceRestored(): Promise<void> {
			const pending = await backups.list().catch(error => {
				reportFailure(error, 'PDF backups could not be read', localize('sessions.pdfPreview.backupReadFailed', 'Could not read PDF recovery backups.'));
				return [];
			});
			for (const backup of pending) {
				if (lifetime.isDisposed) return;
				if (!handles(backup)) continue;
				try {
					await restorer.restoreBackup(backup, {
						canRestore: () => !lifetime.isDisposed,
						openEditor: async input => {
							const copy = (await editors.openEditor(input, { pinned: true, preserveFocus: true })).workingCopy;
							return copy instanceof PdfDocumentModel ? copy : undefined;
						},
					});
				} catch (error) {
					reportFailure(error, `PDF recovery failed for '${backup.resource.toString()}'`,
						localize('sessions.pdfPreview.recoveryFailed', 'Could not recover PDF changes for {0}.', basename(backup.resource)));
				}
			}
		},
	});
});

registerEditorPane({
	id,
	get name() { return localize('sessions.pdfPreview.title', 'PDF'); },
	resourceEditor: true,
	canOpen: input => !isResourceDiffEditorInput(input) &&
		(input.contentType === 'application/pdf' || extname(input.resource.path).toLowerCase() === '.pdf')
		? EditorPaneMatch.Default : EditorPaneMatch.None,
	createInput: input => input.readOnly && !input.initialBytes ? { ...input, readOnly: undefined } : input,
	async create({ instantiationService }) {
		if (!instantiationService) throw new Error('PDF Preview requires Workbench instantiation services');
		const { PdfEditor } = await import('./editor/pdfEditor.js');
		return instantiationService.createInstance(PdfEditor, id);
	},
});
