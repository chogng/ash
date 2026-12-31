import { Event } from '../../../../base/common/event.js';
import { observableFromEvent } from '../../../../base/common/observable.js';
import { openArtifactCommands, artifactDetailEntry, artifactPropertiesContainerId } from '../../artifact/common/artifactWorkspace.js';
import { registerArtifactImporter } from '../../artifact/browser/artifactSource.js';
import { decodeCanvasSource } from './canvasSource.js';
import { type CanvasKind, type CanvasWorkspaceId, parseCanvasResource } from '../common/canvasKinds.js';
import { getArtifactTitle, creationIcons } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { exportArtifact } from '../../artifact/browser/artifactExport.js';
import { createCanvasPreview, createCanvasShareSource } from './canvasShare.js';
import { canvasExportSource } from './controller/canvasFileActions.js';
import { getCanvasDocumentOptions, registerCanvasDocumentOptions, type CanvasDocumentOptions, type CanvasWorkspaceDescriptor } from './canvasDocumentOptions.js';
import { artifactUnavailable } from '../../artifact/common/artifactDraftService.js';
import { catalogEntries, registerArtifactCatalogSource, type ArtifactCard } from '../../artifact/browser/artifactCatalog.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { ICanvasEditorService } from './canvasEditorService.js';
import { ICanvasWorkingCopyService, type CanvasArtifact } from './canvasWorkingCopyService.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { entryOpenOptions, IAgentWindowService, type IAgentWindowEntry, type IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { activeCanvasKey, activeModeKey, readArtifactState } from '../../artifact/common/artifactStorage.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { showLibraryCommand } from '../../library/common/library.js';
import { restoreArtifactEntry, registerArtifactEditorRestorer } from '../../../common/artifactEditors.js';
import { CanvasEditor } from './canvasEditor.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { rememberArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { artifactChatEntry, draftArtifactSessionEntry } from '../../artifact/browser/artifactSessionEntry.js';

const restoreCanvasCommand = 'sessions.restore.artifactsCanvas';

export function openCanvasDraft(accessor: ServicesAccessor, document: CanvasWorkingCopy): Promise<void> {
	return accessor.get(IAgentWindowService).openEntry({
		...canvasEntry(accessor, document), ...draftArtifactSessionEntry(accessor),
		sessionsVisibility: 'visible', openDocumentConversation: undefined,
	}, undefined, { preserveFocus: true });
}

export function registerCanvasSource(kind: CanvasKind): void {
	registerArtifactImporter(kind, async (services, entries, signal) => {
		const source = await decodeCanvasSource(kind, entries);
		signal.throwIfAborted();
		const document = await services.get(ICanvasWorkingCopyService).importArtifactDocument(kind, source, signal);
		if (!signal.aborted) await services.invokeFunction(openCanvasDocument, document);
	});
}

export function openCanvasDocument(accessor: ServicesAccessor, source: CanvasWorkspaceId | CanvasWorkingCopy, options?: IAgentWindowEntryOpenOptions, fromChat = false): Promise<void> {
	const document = typeof source === 'string' ? accessor.get(ICanvasWorkingCopyService).getDocument(source) : source;
	return accessor.get(IAgentWindowService).openEntry(canvasEntry(accessor, document, fromChat), undefined, options);
}

function standaloneTitle(document: CanvasWorkingCopy) {
	return observableFromEvent(document, Event.any(document.onDidChangeLabel, document.onDidChangeContent), () => document.editorLabel);
}

function canvasEntry(accessor: ServicesAccessor, document: CanvasWorkingCopy | CanvasArtifact, fromChat = false): IAgentWindowEntry {
	const storage = accessor.get(IStorageService);
	const { resource, kind, name } = document;
	const id = 'id' in document ? document.id : document.artifactKind ? document.model.value.documentId : undefined;
	const entryId = id ?? resource.path.slice(1);
	// Restored tabs keep a label and a URI. Only a mounted pane owns a model reference.
	const title = 'model' in document && !id
		? standaloneTitle(document)
		: accessor.get(ICanvasWorkingCopyService).artifacts.map(entries => {
			const entry = entries.get(entryId);
			return entry?.editorLabel ?? entry?.name ?? name;
		});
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

async function duplicateCanvas(canvases: ICanvasWorkingCopyService, document: CanvasWorkingCopy, title: string): Promise<void> {
	const copy = canvases.createArtifactDocument(document.kind, [], title);
	try { await copy.copyFrom(document); }
	catch (error) {
		await canvases.deleteArtifactDocument(copy);
		throw error;
	}
}

function workspaceCards(services: IInstantiationService, mode: CanvasWorkspaceId, document: CanvasWorkingCopy, detail: (document: CanvasWorkingCopy) => string) {
	const canvases = services.get(ICanvasWorkingCopyService);
	const previewVersion = observableFromEvent(document, document.onDidChangeContent, () => document.model.version);
	const changed = Event.any(document.onDidChangeContent, document.onDidChangeLabel, document.onDidChange);
	return {
		cards: observableFromEvent(document, changed, (): ArtifactCard[] => {
			const { documentId, shapes } = document.model.value;
			if (!shapes.length) return [];
			return [{
				title: document.name, kind: mode, detail: detail(document), owner: 'you', resource: document.savedResource, createdAt: document.model.value.createdAt,
				previewVersion, createPreview: (owner, signal) => createCanvasPreview(document, owner, signal),
				shareSource: createCanvasShareSource(document),
				export: () => exportArtifact(services, canvasExportSource(document, { isCurrent: () => document.model.value.documentId === documentId })),
				duplicate: title => duplicateCanvas(canvases, document, title),
				command: { id: 'sessions.artifacts.openMode', args: [mode] },
			}];
		}),
		isRestoring: observableFromEvent(document, document.onDidChange, () => document.isRestoring),
	};
}

export function registerCanvasWorkspace(id: CanvasWorkspaceId, options: CanvasDocumentOptions & { readonly workspace: CanvasWorkspaceDescriptor; }): void {
	registerCanvasDocumentOptions(id, options);
	const detail = options.workspace.detail ?? (() => getArtifactTitle(id));
	registerArtifactCatalogSource(accessor => {
		const canvases = accessor.get(ICanvasWorkingCopyService);
		const services = accessor.get(IInstantiationService);
		const source = canvases.observeDocument(id).map(document => document && workspaceCards(services, id, document, detail));
		return {
			cards: source.map((value, reader) => value?.cards.read(reader) ?? []),
			isRestoring: source.map((value, reader) => value?.isRestoring.read(reader) ?? false),
		};
	});
	registerAction2(class OpenWorkspace extends Action2 {
		constructor() {
			super({
				id: `sessions.artifacts.open.${id}`, title: localize2('sessions.artifacts.openMode', 'Open {0}', getArtifactTitle(id)),
				f1: true, precondition: AgentWindowModeContext.isEqualTo('chat'),
			});
		}
		public override async run(accessor: ServicesAccessor): Promise<void> {
			if (accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat') return;
			await openCanvasDocument(accessor, id);
		}
	});
}

function isCanvasWorkspace(value: unknown): value is CanvasWorkspaceId {
	return typeof value === 'string' && !!getCanvasDocumentOptions(value as CanvasWorkspaceId)?.workspace;
}

function canvasCard(services: IInstantiationService, entry: CanvasArtifact): ArtifactCard {
	const canvases = services.get(ICanvasWorkingCopyService);
	const { id, kind, resource } = entry;
	async function withDocument<T>(run: (document: CanvasWorkingCopy) => Promise<T>, signal?: AbortSignal): Promise<T> {
		using reference = await canvases.acquire(resource, signal);
		if (!reference) throw artifactUnavailable();
		return await run(reference.object);
	}
	return {
		title: entry.name, kind, detail: getArtifactTitle(kind), owner: 'you', resource: entry.savedResource, createdAt: entry.createdAt,
		workspaceKey: `canvas:${id}`, editorResource: resource,
		shareSource: getCanvasDocumentOptions(kind)?.share ? {
			resource: resource.with({ fragment: id }),
			withSource: run => withDocument(document => {
				const source = createCanvasShareSource(document);
				if (!source) throw artifactUnavailable();
				return run(source);
			}),
		} : undefined,
		export: () => withDocument(document => exportArtifact(services, canvasExportSource(document))),
		rename: title => withDocument(document => document.rename(title)),
		duplicate: title => withDocument(document => duplicateCanvas(canvases, document, title)),
		delete: () => withDocument(document => canvases.deleteArtifactDocument(document)),
		previewVersion: entry.previewVersion, watchPreviewResource: !entry.previewVersion,
		createPreview: (owner, signal) => withDocument(document => createCanvasPreview(document, owner, signal), signal),
		command: { id: openArtifactCommands.canvas, args: [id] },
	};
}

export function registerCanvasEditorCommands(): void {
	registerArtifactCatalogSource((accessor, ids) => {
		const services = accessor.get(IInstantiationService);
		const canvases = accessor.get(ICanvasWorkingCopyService);
		return {
			ready: ids ? Promise.all(ids.map(id => canvases.resolveArtifact(id))) : canvases.listArtifacts(),
			activeWorkspaceKey: ids ? undefined : accessor.get(ICanvasEditorService).activeEditor.map(editor => editor?.workingCopy.workspaceKey),
			isRestoring: canvases.isRestoring,
			cards: canvases.artifacts.map(entries => catalogEntries(entries, ids).filter(entry => entry.savedResource).map(entry => canvasCard(services, entry))),
		};
	}, 'canvas');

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

	CommandsRegistry.register(openArtifactCommands.canvas, async (accessor, id, source, pageId) => {
		if (typeof id !== 'string' || !isUUID(id)) return false;
		const canvases = accessor.get(ICanvasWorkingCopyService);
		const editors = accessor.get(ICanvasEditorService);
		const instantiation = accessor.get(IInstantiationService);
		using reference = await canvases.acquire(id);
		const document = reference?.object ?? (pageId ? canvases.managedDocuments.find(copy => copy.model.value.documentId === id) : undefined);
		if (!document) return false;
		if (pageId !== undefined && (!document.isPageBased || typeof pageId !== 'string' || !document.model.value.shapes.some(shape => shape.kind === 'frame' && shape.id === pageId))) return false;
		await instantiation.invokeFunction(openCanvasDocument, document, entryOpenOptions(source), source === 'chat');
		if (typeof pageId === 'string') {
			const editor = editors.activeEditor.get();
			if (editor?.workingCopy === document) editor.revealPage(pageId);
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
