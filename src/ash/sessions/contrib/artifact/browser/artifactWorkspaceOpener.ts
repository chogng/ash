import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { activeChatDraft } from '../../chat/browser/chatDraftContext.js';
import { ArtifactsView } from './artifactsView.js';
import { IAgentWindowService, type IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { readArtifactState } from './artifactStorage.js';
import { getArtifactWorkspace } from './artifactWorkspaceRegistry.js';

export const activeModeKey = 'sessions.artifacts.activeMode';

export function openArtifacts(accessor: ServicesAccessor, options?: IAgentWindowEntryOpenOptions): Promise<void> {
	const storage = accessor.get(IStorageService);
	const editors = accessor.get(IEditorService);
	const current = editors.activeEditorPane;
	const origin = options?.source ? undefined : current instanceof ArtifactsView && current.isVisible()
		? current.draftTarget : activeChatDraft(accessor);
	return accessor.get(IAgentWindowService).openEntry({
		id: 'artifacts.home', agentWindowMode: 'chat', activityContext: 'sessions.activity.artifactsSelected', content: 'editor',
		showEditorTabs: false, restoreCommand: 'sessions.show.artifacts', focus: 'editor',
		editorInput: {
			resource: URI.from({ scheme: 'ash-artifacts', path: '/page' }), label: localize('sessions.library.title', 'Your library'),
			showBreadcrumbs: false, readOnly: true, capabilities: EditorInputCapabilities.CannotClose,
		},
		onDidActivateEditor: () => {
			storage.remove(activeModeKey, StorageScope.WORKSPACE);
			const gallery = editors.activeEditorPane;
			if (gallery instanceof ArtifactsView) gallery.draftTarget = origin;
		},
	}, undefined, options);
}

export function restoreArtifactMode(accessor: ServicesAccessor): Promise<void> {
	const mode = readArtifactState(accessor.get(IStorageService), activeModeKey);
	const contribution = mode && getArtifactWorkspace(mode);
	return contribution ? contribution.open(accessor, { source: 'restore' })
		: openArtifacts(accessor, { source: 'restore' });
}
