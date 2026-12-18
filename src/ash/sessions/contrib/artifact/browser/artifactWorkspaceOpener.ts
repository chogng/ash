import { Event } from '../../../../base/common/event.js';
import { derived, observableFromEvent } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { IAgentWindowService, type IAgentWindowEntry, type IAgentWindowEntryOpenOptions } from '../../../services/agentWindow/common/agentWindowService.js';
import { artifactDetailEntry, artifactPropertiesContainerId, registerArtifactEditorRestorer, type ArtifactWorkspaceId } from '../common/artifactWorkspace.js';
import type { ArtifactCanvasDocumentController } from './artifactCanvasDocumentController.js';
import { IArtifactCanvasEditorService } from './artifactCanvasEditorService.js';
import { creationIcons } from './artifactKindPresentation.js';
import { boundArtifactSessionEntry } from './artifactSessionEntry.js';
import { readArtifactState } from './artifactStorage.js';
import { getArtifactWorkspace } from './artifactWorkspaceRegistry.js';

const activeModeKey = 'sessions.artifacts.activeMode';
export const activeCanvasKey = 'sessions.artifacts.activeCanvas';
export const restoreCanvasCommand = 'sessions.restore.artifactsCanvas';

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
	return mode && getArtifactWorkspace(mode) ? openArtifactCanvas(accessor, mode as ArtifactWorkspaceId, { source: 'restore' })
		: openArtifacts(accessor, { source: 'restore' });
}

export function openArtifactCanvas(accessor: ServicesAccessor, source: ArtifactWorkspaceId | ArtifactCanvasDocumentController, options?: IAgentWindowEntryOpenOptions): Promise<void> {
	const document = typeof source === 'string' ? accessor.get(IArtifactCanvasEditorService).getDocument(source) : source;
	return accessor.get(IAgentWindowService).openEntry(canvasEntry(accessor, document), undefined, options);
}

registerArtifactEditorRestorer('sessions.editor.artifacts', async (services, input) => {
	const document = await resolveCanvasDocument(services.get(IArtifactCanvasEditorService), input.resource);
	return document && services.invokeFunction(canvasEntry, document);
});

export async function resolveCanvasDocument(canvases: IArtifactCanvasEditorService, resource: URI): Promise<ArtifactCanvasDocumentController | undefined> {
	const [, kind, id] = resource.path.split('/');
	const mode = getArtifactWorkspace(kind);
	if (id) await canvases.loadArtifactDocuments();
	const document = id ? canvases.artifactDocuments.get().get(id) : mode && canvases.getDocument(mode.id);
	return document?.resource.toString() === resource.toString() ? document : undefined;
}

function canvasEntry(accessor: ServicesAccessor, document: ArtifactCanvasDocumentController): IAgentWindowEntry {
	const storage = accessor.get(IStorageService);
	const id = document.artifactKind ? document.model.value.documentId : undefined;
	const labels = observableFromEvent(document, Event.any(document.onDidChangeLabel, document.onDidChangeContent), () => document.name);
	const title = derived(reader => labels.read(reader));
	return {
		...artifactDetailEntry, ...boundArtifactSessionEntry(accessor, document.resource),
		id: `artifacts.workspace.${id ?? document.mode}`,
		restoreCommand: id ? restoreCanvasCommand : 'sessions.restore.artifacts',
		detailsContainerId: artifactPropertiesContainerId(document.propertiesKind),
		editorInput: {
			resource: document.resource, editorId: 'sessions.editor.artifacts', showBreadcrumbs: false,
			get label() { return document.name; },
			getIcon: () => document.artifactKind ? creationIcons[document.artifactKind] : getArtifactWorkspace(document.mode)?.icon,
			onDidChangeLabel: Event.map(title.onDidChange, () => undefined),
		},
		onDidActivateEditor: () => storage.store(id ? activeCanvasKey : activeModeKey, id ?? document.mode, StorageScope.WORKSPACE, StorageTarget.MACHINE),
	};
}
