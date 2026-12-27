import { Event } from '../../../../base/common/event.js';
import { observableFromEvent } from '../../../../base/common/observable.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { canvasModes, type CanvasKind } from '../common/canvasKinds.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { createCanvasPreview, createCanvasShareSource } from './canvasShare.js';
import { registerArtifactCatalogSource } from '../../artifact/browser/artifactWorkspaceRegistry.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { ICanvasEditorService } from './canvasEditorService.js';
import { ICanvasWorkingCopyService } from './canvasWorkingCopyService.js';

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
	const createPreview = (owner: Document, signal: AbortSignal) => createCanvasPreview(document, owner, signal);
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
				shareSource: createCanvasShareSource(document),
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
				shareSource: createCanvasShareSource(document),
				rename: (title: string) => document.rename(title),
				duplicate: canvasDuplicate(canvases, kind, document),
				delete: () => canvases.deleteArtifactDocument(document),
				...canvasPreview(document),
				command: { id: openArtifactCommands.canvas, args: [id] },
			}];
		})),
	};
});
