import { initialData } from './dataEdits.js';
import { DataModel } from '../common/dataModel.js';
import { isDataContent, newData } from '../common/dataDocument.js';
import { registerArtifactDraftProvider } from '../../artifact/browser/newArtifactAction.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { IArtifactDraftService, registerDraftCodec } from '../../artifact/common/artifactDraftService.js';

declare module '../../artifact/common/artifactDraftService.js' {
	interface ArtifactDraftModels { readonly data: DataModel; }
}

export const dataEditorId = 'sessions.editor.data';

registerDraftCodec('data', {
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
	open: (commands, resource) => commands.executeCommand(openArtifactCommands.data, resource.toString()),
});
