import { DisposableStore, basename, extname, isCancellationError } from '../../../sdk/builtin-editor/base.js';
import { localize } from '../../../sdk/builtin-editor/nls.js';
import { IInstantiationService, ILogService, INotificationService, InstantiationType, type ServicesAccessor, registerSingleton } from '../../../sdk/builtin-editor/services.js';
import { EditorPanes, IEditorPart, ILifecycleService, WorkbenchPhase, registerBuiltinEditorPane, registerWorkbenchContribution } from '../../../sdk/builtin-editor/workbench.js';
import { IWorkingCopyBackupRestorer, IWorkingCopyEditorService, type WorkingCopyBackup } from '../../../sdk/builtin-editor/workingCopies.js';
import { PdfDocumentModel } from './pdfDocumentModel.js';
import { IPdfWorkingCopyService, PdfWorkingCopyService } from './pdfWorkingCopyService.js';
import './pdfConfiguration.js';

registerSingleton(IPdfWorkingCopyService, PdfWorkingCopyService, InstantiationType.Delayed);

const extensionId = 'ash.pdf-preview';
const id = 'sessions.editor.pdfPreview';

registerBuiltinEditorPane(extensionId, id, async options => {
	if (!options.instantiationService) throw new Error('PDF Preview requires Workbench instantiation services');
	const { PdfEditor } = await import('./editor/pdfEditor.js');
	return options.instantiationService.createInstance(PdfEditor, id);
}, {
	resourceEditor: true,
	createInput: input => input.readOnly && !input.initialBytes ? { ...input, readOnly: undefined } : input,
});

export const contributionIds = ['sessions.pdfPreview.backup'] as const;
registerWorkbenchContribution(contributionIds[0], WorkbenchPhase.BlockRestore, accessor => {
	const services = accessor.get(IInstantiationService);
	const lifetime = new DisposableStore();
	lifetime.add(accessor.get(IWorkingCopyEditorService).registerDraftProvider({
		handles: resource => extname(resource.path).toLowerCase() === '.pdf',
		hasDraft: async resource => !!await services.get(IPdfWorkingCopyService).backups.resolve(resource),
		discardDraft: resource => services.get(IPdfWorkingCopyService).discardBackup(resource),
	}));
	let enabled = false;
	let restorePending = false;
	let backups: ReturnType<typeof trackPdfBackups> | undefined;
	const restore = () => {
		restorePending = !enabled;
		if (enabled) return backups?.onWorkspaceRestored();
	};
	const update = () => {
		enabled = EditorPanes.getEditorPanes().some(pane => pane.id === id && pane.builtinExtensionId === extensionId);
		if (!enabled) return;
		// Keep tracking existing drafts if the package stops accepting new opens.
		backups ??= lifetime.add(services.invokeFunction(trackPdfBackups, () => enabled && !lifetime.isDisposed));
		if (restorePending) void restore();
	};
	lifetime.add(EditorPanes.onDidChange(update));
	update();
	return Object.assign(lifetime, { onWorkspaceRestored: restore });
});

function trackPdfBackups(accessor: ServicesAccessor, canRestore: () => boolean) {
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
		handles: backup => canRestore() && handles(backup),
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
				if (!canRestore()) return;
				if (!handles(backup)) continue;
				try {
					await restorer.restoreBackup(backup, {
						canRestore,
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
}
