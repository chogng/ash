import { csvExport } from '../../../common/delimitedText.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { refreshData } from './dataRefresh.js';
import { dataShareSource } from './dataShare.js';
import { shareDraft } from '../../artifact/browser/artifactDraftCatalog.js';
import { resolveDraftForEdit } from '../../artifact/browser/artifactDraftService.js';
import { dataEdits, dataPage, initialData } from './dataEdits.js';
import { DataModel } from '../common/dataModel.js';
import { isDataContent, newData } from '../common/dataDocument.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { IArtifactDraftService, mismatchedEdit, registerArtifactDraftProvider, registerDraftCodec } from '../../artifact/common/artifactDraftService.js';

declare module '../../artifact/common/artifactDraftService.js' {
	interface ArtifactDraftModels { readonly data: DataModel; }
}

export const dataEditorId = 'sessions.editor.data';

registerDraftCodec('data', {
	exportFormat: csvExport,
	directory: 'data', restoreCommand: 'sessions.restore.artifactsData',
	editorId: dataEditorId, entryId: 'artifacts.data', paneClass: 'ash-data-editor-pane',
	read: file => file.data,
	create(id, content = newData(), revision, save, title, createdAt) {
		if (!isDataContent(content)) throw new TypeError('Invalid dashboard');
		return new DataModel(id, content, revision, save, title, createdAt);
	},
});

registerArtifactDraftProvider('data', {
	async create(accessor, content, title) {
		const store = accessor.get(IArtifactDraftService);
		if (content.type !== 'data' && content.type !== 'blank') throw new Error('Expected dashboard data.');
		const data = await store.create('data', content.type === 'blank' ? undefined : initialData(content, title ?? 'Data'), title);
		return { resource: store.resource(data), discard: () => store.delete(data) };
	},
	async withContent(accessor, context, run) {
		const instantiation = accessor.get(IInstantiationService);
		const { book, check, save } = await resolveDraftForEdit(accessor.get(IArtifactDraftService), 'data', context);
		const snapshot = () => ({ content: JSON.stringify(book.content), version: String(book.version.get()) });
		return run({
			...snapshot(), format: 'data-dashboard-json',
			page: offset => { check(); return dataPage(book, offset); },
			commit: async edit => {
				check();
				if (edit.type !== 'editBoundData') throw mismatchedEdit();
				const next = edit.edits.length === 1 && edit.edits[0].type === 'refresh'
					? await refreshData(book, instantiation.get(IFileService), instantiation.get(IDialogService), true, context.signal)
					: dataEdits(book, edit.edits);
				if (!next) throw new Error('Data refresh cancelled.');
				return save(() => book.restore(next), snapshot);
			},
		});
	},
	open: (commands, resource) => commands.executeCommand(openArtifactCommands.data, resource.toString()),
	share: shareDraft('data', dataShareSource),
});
