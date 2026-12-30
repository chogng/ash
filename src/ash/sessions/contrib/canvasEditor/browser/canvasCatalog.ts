import { Event } from '../../../../base/common/event.js';
import { observableFromEvent } from '../../../../base/common/observable.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import type { CanvasWorkspaceId } from '../common/canvasKinds.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { createCanvasPreview, createCanvasShareSource } from './canvasShare.js';
import { getCanvasDocumentOptions } from './canvasDocumentOptions.js';
import { artifactUnavailable } from '../../artifact/common/artifactDraftService.js';
import { catalogEntries, registerArtifactCatalogSource, type ArtifactCard } from '../../artifact/browser/artifactCatalog.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { ICanvasEditorService } from './canvasEditorService.js';
import { ICanvasWorkingCopyService, type CanvasArtifact } from './canvasWorkingCopyService.js';

async function duplicateCanvas(canvases: ICanvasWorkingCopyService, document: CanvasWorkingCopy, title: string): Promise<void> {
	const copy = canvases.createArtifactDocument(document.kind, [], title);
	try { await copy.copyFrom(document); }
	catch (error) {
		await canvases.deleteArtifactDocument(copy);
		throw error;
	}
}

function workspaceCards(canvases: ICanvasWorkingCopyService, mode: CanvasWorkspaceId, document: CanvasWorkingCopy, detail: (document: CanvasWorkingCopy) => string) {
	const previewVersion = observableFromEvent(document, document.onDidChangeContent, () => document.model.version);
	const changed = Event.any(document.onDidChangeContent, document.onDidChangeLabel, document.onDidChange);
	return {
		cards: observableFromEvent(document, changed, (): ArtifactCard[] => document.model.value.shapes.length === 0 ? [] : [{
			title: document.name, kind: mode, detail: detail(document), owner: 'you', resource: document.savedResource, createdAt: document.model.value.createdAt,
			previewVersion, createPreview: (owner, signal) => createCanvasPreview(document, owner, signal),
			shareSource: createCanvasShareSource(document),
			duplicate: title => duplicateCanvas(canvases, document, title),
			command: { id: 'sessions.artifacts.openMode', args: [mode] },
		}]),
		isRestoring: observableFromEvent(document, document.onDidChange, () => document.isRestoring),
	};
}

export function registerStandaloneCanvas(mode: CanvasWorkspaceId, detail: (document: CanvasWorkingCopy) => string = () => getArtifactTitle(mode)): void {
	registerArtifactCatalogSource(accessor => {
		const canvases = accessor.get(ICanvasWorkingCopyService);
		const source = canvases.observeDocument(mode).map(document => document && workspaceCards(canvases, mode, document, detail));
		return {
			cards: source.map((value, reader) => value?.cards.read(reader) ?? []),
			isRestoring: source.map((value, reader) => value?.isRestoring.read(reader) ?? false),
		};
	});
}

function canvasCard(canvases: ICanvasWorkingCopyService, entry: CanvasArtifact): ArtifactCard {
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
		rename: title => withDocument(document => document.rename(title)),
		duplicate: title => withDocument(document => duplicateCanvas(canvases, document, title)),
		delete: () => withDocument(document => canvases.deleteArtifactDocument(document)),
		previewVersion: entry.previewVersion, watchPreviewResource: !entry.previewVersion,
		createPreview: (owner, signal) => withDocument(document => createCanvasPreview(document, owner, signal), signal),
		command: { id: openArtifactCommands.canvas, args: [id] },
	};
}

export function registerCanvasCatalog(): void {
	registerArtifactCatalogSource((accessor, ids) => {
		const canvases = accessor.get(ICanvasWorkingCopyService);
		if (ids) {
			for (const id of ids) void canvases.resolveArtifact(id);
		} else {
			void canvases.listArtifacts();
		}
		return {
			activeWorkspaceKey: ids ? undefined : accessor.get(ICanvasEditorService).activeEditor.map(editor => editor?.workingCopy.workspaceKey),
			isRestoring: canvases.isRestoring,
			cards: canvases.artifacts.map(entries => catalogEntries(entries, ids).filter(entry => entry.savedResource).map(entry => canvasCard(canvases, entry))),
		};
	}, 'canvas');
}
