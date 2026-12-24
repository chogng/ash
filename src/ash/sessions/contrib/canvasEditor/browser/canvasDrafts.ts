import { canvasEdits } from './tools/canvasEdits.js';
import { documentFromShapes, serializeCanvasDocument } from '../common/model/canvasDocument.js';
import { registerArtifactDraftProvider } from '../../artifact/browser/newArtifactAction.js';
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
		open: (commands, resource) => commands.executeCommand(openArtifactCommands.canvas, basename(resource)),
	});
}
