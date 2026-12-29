import { rememberArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { Event } from '../../../../base/common/event.js';
import { derived, observableFromEvent } from '../../../../base/common/observable.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IAgentWindowService, type IAgentWindowEntry, type IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { registerArtifactEditorRestorer } from '../../../common/artifactEditors.js';
import { artifactDetailEntry, artifactPropertiesContainerId, type ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { ICanvasWorkingCopyService } from './canvasWorkingCopyService.js';
import { creationIcons } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { artifactChatEntry, boundArtifactSessionEntry, draftArtifactSessionEntry } from '../../artifact/browser/artifactSessionEntry.js';
import { getArtifactWorkspace } from '../../artifact/browser/artifactWorkspaceRegistry.js';
import { ArtifactEditor } from '../../artifact/browser/artifactEditor.js';
import { activeCanvasKey } from '../../artifact/browser/artifactStorage.js';
import { activeModeKey } from '../../artifact/browser/artifactWorkspaceOpener.js';

export const restoreCanvasCommand = 'sessions.restore.artifactsCanvas';

export function openCanvasDraft(accessor: ServicesAccessor, document: CanvasWorkingCopy): Promise<void> {
	return accessor.get(IAgentWindowService).openEntry({
		...canvasEntry(accessor, document), ...draftArtifactSessionEntry(accessor),
		sessionsVisibility: 'visible', openDocumentConversation: undefined,
	}, undefined, { preserveFocus: true });
}

export function openCanvasDocument(accessor: ServicesAccessor, source: ArtifactWorkspaceId | CanvasWorkingCopy, options?: IAgentWindowEntryOpenOptions): Promise<void> {
	const document = typeof source === 'string' ? accessor.get(ICanvasWorkingCopyService).getDocument(source) : source;
	return accessor.get(IAgentWindowService).openEntry(canvasEntry(accessor, document), undefined, options);
}

registerArtifactEditorRestorer(ArtifactEditor.ID, async (services, input) => {
	const document = await services.get(ICanvasWorkingCopyService).resolve(input.resource);
	return document && services.invokeFunction(canvasEntry, document);
});

function canvasEntry(accessor: ServicesAccessor, document: CanvasWorkingCopy): IAgentWindowEntry {
	const storage = accessor.get(IStorageService);
	const id = document.artifactKind ? document.model.value.documentId : undefined;
	const entryId = id ?? document.resource.path.slice(1);
	const labels = observableFromEvent(document, Event.any(document.onDidChangeLabel, document.onDidChangeContent), () => document.name);
	const title = derived(reader => labels.read(reader));
	return {
		...artifactDetailEntry, ...(id && document.artifactKind
			? artifactChatEntry(accessor, { kind: document.artifactKind, resource: document.resource, documentId: id })
			: boundArtifactSessionEntry(accessor, document.resource)),
		id: `artifacts.workspace.${entryId}`,
		restoreCommand: id ? restoreCanvasCommand : 'sessions.restore.artifacts',
		detailsContainerId: artifactPropertiesContainerId(document.kind),
		editorInput: {
			resource: document.resource, editorId: ArtifactEditor.ID, showBreadcrumbs: false,
			get label() { return document.name; },
			getIcon: () => document.artifactKind ? creationIcons[document.artifactKind] : getArtifactWorkspace(document.mode)?.icon,
			onDidChangeLabel: Event.map(title.onDidChange, () => undefined),
		},
		onDidActivateEditor: () => rememberArtifact(storage, id ? activeCanvasKey : activeModeKey, document.resource, entryId),
	};
}
