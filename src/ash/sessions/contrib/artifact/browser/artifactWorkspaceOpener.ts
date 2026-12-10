import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../services/agentWindow/common/agentWindowService.js';
import { artifactDetailEntry, artifactNavigationContainerId } from '../common/artifactWorkspace.js';
import { ArtifactEditorPane, type ArtifactEditorView } from './artifactEditor.js';
import type { ArtifactWorkspaceRequest } from './artifactWorkspaceRegistry.js';

export async function openArtifacts(accessor: ServicesAccessor, select?: (page: ArtifactEditorView) => void, options: { source?: 'restore'; restoreCommand?: string; reveal?: boolean; } = {}): Promise<void> {
	const editor = accessor.get(IEditorPart);
	const entry: IAgentWindowEntry = {
		id: 'artifacts.home', agentWindowMode: 'chat', activityContext: 'sessions.activity.artifactsSelected', content: 'editor',
		sidebarContainerId: artifactNavigationContainerId,
		showEditorTabs: false,
		restoreCommand: options.restoreCommand ?? 'sessions.show.artifacts',
		focus: 'editor',
		editorInput: {
			resource: URI.from({ scheme: 'ash-artifacts', path: '/page' }), label: localize('sessions.artifacts.title', 'Artifacts'),
			showBreadcrumbs: false, readOnly: true, capabilities: EditorInputCapabilities.CannotClose,
		},
	};
	let page: ArtifactEditorView | undefined;
	let destination: ArtifactWorkspaceRequest | undefined;
	let initialized = false;
	await accessor.get(IAgentWindowService).openEntry(entry, () => {
		page = (editor.activePane as ArtifactEditorPane).page;
		if (initialized) {
			if (destination) page.openWorkspace(destination);
			else page.showHome();
		} else {
			select?.(page);
			destination = page.activeWorkspaceRequest;
			initialized = true;
		}
		const workspaceId = destination?.entryId;
		if (workspaceId === undefined) return entry;
		return {
			...entry,
			...artifactDetailEntry,
			id: `artifacts.workspace.${workspaceId}`,
			detailsContainerId: page.detailsContainerId,
		};
	}, { source: options.source });
	if (options.reveal) {
		// Wait for the entry's editor geometry before framing the content.
		page?.revealInitialContent();
	}
}

export function openArtifactWorkspace(accessor: ServicesAccessor, request: ArtifactWorkspaceRequest): Promise<void> {
	return openArtifacts(accessor, page => page.openWorkspace(request), { reveal: true });
}
