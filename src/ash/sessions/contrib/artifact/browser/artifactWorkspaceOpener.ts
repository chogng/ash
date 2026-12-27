import { ICommandService } from '../../../../platform/commands/common/commands.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import type { IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { activeChatDraft } from '../../chat/browser/chatDraftContext.js';
import { LibraryView } from '../../library/browser/libraryView.js';
import { showLibraryCommand } from '../../library/common/library.js';
import { ArtifactsPage } from './artifactsPage.js';
import { readArtifactState } from './artifactStorage.js';
import { getArtifactWorkspace } from './artifactWorkspaceRegistry.js';

export const activeModeKey = 'sessions.artifacts.activeMode';

function catalog(view: LibraryView): ArtifactsPage | undefined {
	const page = view.getPage(ArtifactsPage.id);
	return page instanceof ArtifactsPage ? page : undefined;
}

export function libraryDraftTarget(accessor: ServicesAccessor) {
	const view = accessor.getOptional(IEditorService)?.activeEditorPane;
	if (view instanceof LibraryView && view.isVisible() && view.domNode.checkVisibility()) return catalog(view)?.draftTarget;
	return undefined;
}

export function prepareArtifactCatalog(accessor: ServicesAccessor, options?: IAgentWindowEntryOpenOptions): () => void {
	const storage = accessor.get(IStorageService);
	const editors = accessor.get(IEditorService);
	const current = editors.activeEditorPane;
	const origin = options?.source ? undefined : current instanceof LibraryView && current.isVisible()
		? catalog(current)?.draftTarget : activeChatDraft(accessor);
	return () => {
		storage.remove(activeModeKey, StorageScope.WORKSPACE);
		const view = editors.activeEditorPane;
		const page = view instanceof LibraryView && catalog(view);
		if (page) page.draftTarget = origin;
	};
}

export function restoreArtifactMode(accessor: ServicesAccessor): Promise<void> {
	const mode = readArtifactState(accessor.get(IStorageService), activeModeKey);
	const contribution = mode && getArtifactWorkspace(mode);
	return contribution ? contribution.open(accessor, { source: 'restore' })
		: accessor.get(ICommandService).executeCommand(showLibraryCommand, 'restore');
}
