import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { IAgentWindowService, type IAgentWindowEntryOpenOptions } from '../../../services/agentWindow/common/agentWindowService.js';
import { readArtifactState } from './artifactStorage.js';
import { getArtifactWorkspace } from './artifactWorkspaceRegistry.js';

export const activeModeKey = 'sessions.artifacts.activeMode';

export function openArtifacts(accessor: ServicesAccessor, options?: IAgentWindowEntryOpenOptions): Promise<void> {
	const storage = accessor.get(IStorageService);
	return accessor.get(IAgentWindowService).openEntry({
		id: 'artifacts.home', agentWindowMode: 'chat', activityContext: 'sessions.activity.artifactsSelected', content: 'editor',
		showEditorTabs: false, restoreCommand: 'sessions.show.artifacts', focus: 'editor',
		editorInput: {
			resource: URI.from({ scheme: 'ash-artifacts', path: '/page' }), label: localize('sessions.artifacts.title', 'Artifacts'),
			showBreadcrumbs: false, readOnly: true, capabilities: EditorInputCapabilities.CannotClose,
		},
		onDidActivateEditor: () => storage.remove(activeModeKey, StorageScope.WORKSPACE),
	}, undefined, options);
}

export function restoreArtifactMode(accessor: ServicesAccessor): Promise<void> {
	const mode = readArtifactState(accessor.get(IStorageService), activeModeKey);
	const contribution = mode && getArtifactWorkspace(mode);
	return contribution ? contribution.open(accessor, { source: 'restore' })
		: openArtifacts(accessor, { source: 'restore' });
}
