import { ICommandService } from '../../../../platform/commands/common/commands.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import type { IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { activeChatDraft } from '../../chat/browser/chatDraftContext.js';
import { LibraryEditor } from '../../library/browser/libraryEditor.js';
import { showLibraryCommand } from '../../library/common/library.js';
import { ArtifactsWidget } from './artifactsWidget.js';
import { readArtifactState } from './artifactStorage.js';
import { getArtifactWorkspace } from './artifactWorkspaceRegistry.js';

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

export function restoreArtifactMode(accessor: ServicesAccessor): Promise<void> {
	const mode = readArtifactState(accessor.get(IStorageService), activeModeKey);
	const contribution = mode && getArtifactWorkspace(mode);
	return contribution ? contribution.open(accessor, { source: 'restore' })
		: accessor.get(ICommandService).executeCommand(showLibraryCommand, 'restore');
}
