import { Event } from '../../../../base/common/event.js';
import { observableFromEvent } from '../../../../base/common/observable.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { canvasModes, type CanvasKind } from '../common/canvasKinds.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { registerArtifactCatalogSource } from '../../artifact/browser/artifactWorkspaceRegistry.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { ICanvasEditorService } from './canvasEditorService.js';
import { ICanvasWorkingCopyService } from './canvasWorkingCopyService.js';
import { exportCanvasSvg } from './rendering/canvasSvgRenderer.js';

function canvasDuplicate(canvases: ICanvasWorkingCopyService, kind: CanvasKind, document: CanvasWorkingCopy) {
	return async (title: string) => {
		const copy = canvases.createArtifactDocument(kind, [], title);
		try { await copy.copyFrom(document); }
		catch (error) {
			await canvases.deleteArtifactDocument(copy);
			throw error;
		}
	};
}

function canvasPreview(document: CanvasWorkingCopy) {
	const previewVersion = observableFromEvent(document, document.onDidChangeContent, () => document.model.version);
	async function createPreview(owner: Document, signal: AbortSignal) {
		const model = document.model.value;
		const frame = model.shapes.find(shape => shape.kind === 'frame' && shape.visible !== false);
		const scene = frame ? { ...model, shapes: [frame] } : model;
		if (!scene.shapes.length) return undefined;
		const svg = exportCanvasSvg(scene, document.getEmbeddedImageSources(scene));
		const image = owner.createElement('img');
		image.alt = '';
		image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
		await image.decode();
		signal.throwIfAborted();
		// Keep only a thumbnail, never the full SVG and embedded media in the cache.
		const thumbnail = owner.createElement('canvas');
		const scale = Math.min(640 / image.naturalWidth, 360 / image.naturalHeight);
		thumbnail.width = Math.max(1, Math.round(image.naturalWidth * scale));
		thumbnail.height = Math.max(1, Math.round(image.naturalHeight * scale));
		const context = thumbnail.getContext('2d');
		if (!context) return undefined;
		context.drawImage(image, 0, 0, thumbnail.width, thumbnail.height);
		const preview = owner.createElement('img');
		preview.alt = '';
		preview.src = thumbnail.toDataURL();
		return preview;
	}
	return { previewVersion, createPreview };
}

/** Lists a mode's retained working copy alongside individually saved canvas artifacts. */
export function registerCanvasDocument(kind: CanvasKind, detail: (document: CanvasWorkingCopy) => string): void {
	registerArtifactCatalogSource(accessor => {
		const mode = canvasModes[kind];
		const canvases = accessor.get(ICanvasWorkingCopyService);
		const document = canvases.getDocument(mode);
		const preview = canvasPreview(document);
		const changed = Event.any(document.onDidChangeContent, document.onDidChangeLabel, document.onDidChange);
		return {
			cards: observableFromEvent(document, changed, () => document.model.value.shapes.length === 0 ? [] : [{
				title: document.name, kind, detail: detail(document), owner: 'you' as const, resource: document.savedResource, createdAt: document.model.value.createdAt,
				...preview,
				duplicate: canvasDuplicate(canvases, kind, document),
				command: { id: 'sessions.artifacts.openMode', args: [mode] },
			}]),
			isRestoring: observableFromEvent(document, document.onDidChange, () => document.isRestoring),
		};
	});
}

registerArtifactCatalogSource(accessor => {
	const canvases = accessor.get(ICanvasWorkingCopyService);
	void canvases.loadArtifactDocuments();
	return {
		activeWorkspaceKey: accessor.get(ICanvasEditorService).activeEditor.map(editor => editor?.workingCopy.workspaceKey),
		cards: canvases.artifactDocuments.map(artifacts => [...artifacts].flatMap(([id, document]) => {
			const kind = document.artifactKind;
			return kind === undefined || !document.savedRevision ? [] : [{
				title: document.name, kind, detail: getArtifactTitle(kind), owner: 'you' as const, resource: document.savedResource, createdAt: document.model.value.createdAt,
				workspaceKey: document.workspaceKey,
				editorResource: document.resource,
				rename: (title: string) => document.rename(title),
				duplicate: canvasDuplicate(canvases, kind, document),
				delete: () => canvases.deleteArtifactDocument(document),
				...canvasPreview(document),
				command: { id: openArtifactCommands.canvas, args: [id] },
			}];
		})),
	};
});
