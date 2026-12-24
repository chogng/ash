import { canvasEdits } from './tools/canvasEdits.js';
import { documentFromShapes, serializeCanvasDocument } from '../common/model/canvasDocument.js';
import { artifactUnavailable, mismatchedEdit, registerArtifactDraftProvider, revisionConflict } from '../../artifact/common/artifactDraftService.js';
import { basename } from '../../../../base/common/resources.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { canvasModes, type CanvasKind } from '../common/canvasKinds.js';
import { ICanvasWorkingCopyService } from './canvasWorkingCopyService.js';

for (const kind of Object.keys(canvasModes) as CanvasKind[]) {
	registerArtifactDraftProvider(kind, {
		async create(accessor, content, title) {
			const canvases = accessor.get(ICanvasWorkingCopyService);
			if (content.type !== 'blank' && content.type !== 'canvas') throw new Error('Expected canvas edits.');
			const shapes = content.type === 'blank' ? [] : canvasEdits(serializeCanvasDocument(documentFromShapes([])), content.edits).shapes;
			if (!shapes.length && content.type !== 'blank') throw new Error('Expected a nonempty canvas.');
			const document = canvases.createArtifactDocument(kind, shapes, title);
			const discard = () => canvases.deleteArtifactDocument(document);
			try {
				if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
			} catch (error) {
				await discard();
				throw error;
			}
			return { resource: document.resource, discard };
		},
		async withContent(accessor, { resource, signal, recordBefore, recordSaved }, run) {
			const document = await accessor.get(ICanvasWorkingCopyService).resolve(resource);
			if (!document || document.artifactKind !== kind) throw artifactUnavailable();
			await document.ready;
			const current = document.model.value;
			const content = serializeCanvasDocument(current);
			return run({
				content, format: 'ash-canvas-json',
				commit: async edit => {
					if (edit.type !== 'editBoundCanvas') throw mismatchedEdit();
					if (document.isDisposed || document.isBusy || document.hasExternalChange || document.model.value !== current) throw revisionConflict();
					const next = canvasEdits(content, edit.edits);
					if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
					await recordBefore(content);
					signal.throwIfAborted();
					if (document.isDisposed || document.isBusy || document.hasExternalChange || document.model.value !== current) throw revisionConflict();
					document.model.applyEdit(next.shapes, current.assets, current.resources);
					const saved = serializeCanvasDocument(document.model.value);
					if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
					await recordSaved(saved);
					return { content: saved };
				},
			});
		},
		open: (commands, resource) => commands.executeCommand(openArtifactCommands.canvas, basename(resource)),
	});
}
