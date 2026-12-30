import { type CanvasWorkspaceId, parseCanvasResource } from '../common/canvasKinds.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { entryOpenOptions, IAgentWindowService, type IAgentWindowEntry, type IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { activeCanvasKey, activeModeKey, readArtifactState } from '../../artifact/common/artifactStorage.js';
import { ICanvasWorkingCopyService, type CanvasArtifact } from './canvasWorkingCopyService.js';
import { ICanvasEditorService } from './canvasEditorService.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { openArtifactCommands, artifactDetailEntry, artifactPropertiesContainerId } from '../../artifact/common/artifactWorkspace.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { showLibraryCommand } from '../../library/common/library.js';
import { restoreArtifactEntry, registerArtifactEditorRestorer } from '../../../common/artifactEditors.js';
import { CanvasEditor } from './canvasEditor.js';
import { isCanvasWorkspace } from './canvasWorkspace.js';
import { rememberArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { Event } from '../../../../base/common/event.js';
import { observableFromEvent } from '../../../../base/common/observable.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { creationIcons } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { artifactChatEntry, draftArtifactSessionEntry } from '../../artifact/browser/artifactSessionEntry.js';

const restoreCanvasCommand = 'sessions.restore.artifactsCanvas';

export function openCanvasDraft(accessor: ServicesAccessor, document: CanvasWorkingCopy): Promise<void> {
	return accessor.get(IAgentWindowService).openEntry({
		...canvasEntry(accessor, document), ...draftArtifactSessionEntry(accessor),
		sessionsVisibility: 'visible', openDocumentConversation: undefined,
	}, undefined, { preserveFocus: true });
}

export function openCanvasDocument(accessor: ServicesAccessor, source: CanvasWorkspaceId | CanvasWorkingCopy, options?: IAgentWindowEntryOpenOptions, fromChat = false): Promise<void> {
	const document = typeof source === 'string' ? accessor.get(ICanvasWorkingCopyService).getDocument(source) : source;
	return accessor.get(IAgentWindowService).openEntry(canvasEntry(accessor, document, fromChat), undefined, options);
}

function standaloneTitle(document: CanvasWorkingCopy) {
	return observableFromEvent(document, Event.any(document.onDidChangeLabel, document.onDidChangeContent), () => document.name);
}

function canvasEntry(accessor: ServicesAccessor, document: CanvasWorkingCopy | CanvasArtifact, fromChat = false): IAgentWindowEntry {
	const storage = accessor.get(IStorageService);
	const { resource, kind, name } = document;
	const id = 'id' in document ? document.id : document.artifactKind ? document.model.value.documentId : undefined;
	const entryId = id ?? resource.path.slice(1);
	// Restored tabs keep a label and a URI. Only a mounted pane owns a model reference.
	const title = 'model' in document && !id
		? standaloneTitle(document)
		: accessor.get(ICanvasWorkingCopyService).artifacts.map(entries => entries.get(entryId)?.name ?? name);
	return {
		...artifactDetailEntry, ...artifactChatEntry(accessor, id ? { kind, resource, documentId: id } : { resource }, fromChat),
		id: `artifacts.workspace.${entryId}`,
		restoreCommand: id ? restoreCanvasCommand : 'sessions.restore.artifacts',
		detailsContainerId: artifactPropertiesContainerId(kind),
		editorInput: {
			resource, editorId: CanvasEditor.ID, showBreadcrumbs: false,
			get label() { return title.get(); },
			getIcon: () => creationIcons[kind],
			onDidChangeLabel: Event.map(title.onDidChange, () => undefined),
		},
		onDidActivateEditor: () => rememberArtifact(storage, id ? activeCanvasKey : activeModeKey, resource, entryId),
	};
}

export async function restoreArtifactMode(accessor: ServicesAccessor): Promise<void> {
	const mode = readArtifactState(accessor.get(IStorageService), activeModeKey);
	const commands = accessor.get(ICommandService);
	if (mode && !mode.includes('/')) {
		// A retired resource can share an editor with a current mode but retain its own autosave.
		const window = accessor.get(IAgentWindowService);
		const entry = await restoreArtifactEntry(accessor.get(IInstantiationService), {
			editorId: CanvasEditor.ID, resource: URI.from({ scheme: 'ash-artifacts', path: '/' + mode }),
		});
		if (entry) return window.openEntry(entry, undefined, { source: 'restore' });
	}
	return commands.executeCommand(showLibraryCommand, 'restore');
}

export function registerCanvasEditorCommands(): void {
	registerArtifactEditorRestorer(CanvasEditor.ID, async (services, input) => {
		const copies = services.get(ICanvasWorkingCopyService);
		const target = parseCanvasResource(input.resource);
		if (!target) return undefined;
		const document = 'mode' in target ? copies.getDocument(target.mode) : await copies.resolveArtifact(input.resource);
		return document && services.invokeFunction(canvasEntry, document);
	});

	CommandsRegistry.register('sessions.restore.artifacts', restoreArtifactMode);
	CommandsRegistry.register('sessions.artifacts.openMode', (accessor, value) => {
		if (!isCanvasWorkspace(value)) { throw new TypeError(localize('sessions.artifacts.invalidMode', 'Invalid Artifacts document mode.')); }
		return openCanvasDocument(accessor, value);
	});

	CommandsRegistry.register(openArtifactCommands.canvas, async (accessor, id, source, slide) => {
		if (typeof id !== 'string' || !isUUID(id)) return false;
		const canvases = accessor.get(ICanvasWorkingCopyService);
		const editors = accessor.get(ICanvasEditorService);
		const instantiation = accessor.get(IInstantiationService);
		using reference = await canvases.acquire(id);
		const document = reference?.object ?? (slide ? canvases.managedDocuments.find(copy => copy.model.value.documentId === id) : undefined);
		if (!document) return false;
		if (slide !== undefined && (document.kind !== 'slides' || typeof slide !== 'string' || !document.model.value.shapes.some(shape => shape.kind === 'frame' && shape.id === slide))) return false;
		await instantiation.invokeFunction(openCanvasDocument, document, entryOpenOptions(source), source === 'chat');
		if (typeof slide === 'string') {
			const editor = editors.activeEditor.get();
			if (editor?.workingCopy === document) editor.revealPage(slide);
		}
		return true;
	});

	CommandsRegistry.register(restoreCanvasCommand, async accessor => {
		const id = accessor.get(IStorageService).get(activeCanvasKey, StorageScope.WORKSPACE);
		const canvases = accessor.get(ICanvasWorkingCopyService);
		const instantiation = accessor.get(IInstantiationService);
		const commands = accessor.get(ICommandService);
		using reference = id ? await canvases.acquire(id) : undefined;
		const document = reference?.object;
		if (document) await instantiation.invokeFunction(openCanvasDocument, document, { source: 'restore' });
		else await commands.executeCommand('sessions.show.artifacts', 'restore');
	});
}
