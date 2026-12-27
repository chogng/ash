import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { URI } from '../../../../base/common/uri.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { restoreArtifactEntry } from '../../../common/artifactEditors.js';
import { ArtifactEditor } from './artifactEditor.js';
import { IAgentWindowService, type IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { activeChatDraft } from '../../chat/browser/chatDraftContext.js';
import { LibraryEditor } from '../../library/browser/libraryEditor.js';
import { showLibraryCommand } from '../../library/common/library.js';
import { ArtifactsWidget } from './artifactsWidget.js';
import { readArtifactState } from './artifactStorage.js';

export const activeModeKey = 'sessions.artifacts.activeMode';

function catalog(editor: LibraryEditor): ArtifactsWidget | undefined {
	const section = editor.getSection(ArtifactsWidget.id);
	return section instanceof ArtifactsWidget ? section : undefined;
}

export function libraryDraftTarget(accessor: ServicesAccessor) {
	const editor = accessor.getOptional(IEditorService)?.activeEditorPane;
	if (editor instanceof LibraryEditor && editor.isVisible() && editor.domNode.checkVisibility()) return catalog(editor)?.draftTarget;
	return undefined;
}

export function prepareArtifactCatalog(accessor: ServicesAccessor, options?: IAgentWindowEntryOpenOptions): () => void {
	const storage = accessor.get(IStorageService);
	const editors = accessor.get(IEditorService);
	const current = editors.activeEditorPane;
	const origin = options?.source ? undefined : current instanceof LibraryEditor && current.isVisible()
		? catalog(current)?.draftTarget : activeChatDraft(accessor);
	return () => {
		storage.remove(activeModeKey, StorageScope.WORKSPACE);
		const editor = editors.activeEditorPane;
		const page = editor instanceof LibraryEditor && catalog(editor);
		if (page) page.draftTarget = origin;
	};
}

export async function restoreArtifactMode(accessor: ServicesAccessor): Promise<void> {
	const mode = readArtifactState(accessor.get(IStorageService), activeModeKey);
	const commands = accessor.get(ICommandService);
	if (mode && !mode.includes('/')) {
		// A retired resource can share an editor with a current mode but retain its own autosave.
		const window = accessor.get(IAgentWindowService);
		const entry = await restoreArtifactEntry(accessor.get(IInstantiationService), {
			editorId: ArtifactEditor.ID, resource: URI.from({ scheme: 'ash-artifacts', path: '/' + mode }),
		});
		if (entry) return window.openEntry(entry, undefined, { source: 'restore' });
	}
	return commands.executeCommand(showLibraryCommand, 'restore');
}
