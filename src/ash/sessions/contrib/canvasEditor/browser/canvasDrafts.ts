import { registerArtifactDraftProvider } from '../../artifact/browser/newArtifactAction.js';
import { basename } from '../../../../base/common/resources.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { canvasModes, type CanvasKind } from '../common/canvasKinds.js';
import { ICanvasEditorService } from './canvasEditorService.js';

for (const kind of Object.keys(canvasModes) as CanvasKind[]) {
	registerArtifactDraftProvider(kind, {
		async create(accessor) {
			const document = accessor.get(ICanvasEditorService).createArtifactDocument(kind, []);
			if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
			return document.resource;
		},
		open: (commands, resource) => commands.executeCommand(openArtifactCommands.canvas, basename(resource)),
	});
}
