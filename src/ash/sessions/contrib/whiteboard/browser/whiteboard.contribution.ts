import { localize } from '../../../../nls.js';
import { creationIcons } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { ArtifactWorkspaceId, getArtifactWorkspaceTitle } from '../../artifact/common/artifactWorkspace.js';
import { registerCanvasDocument } from '../../canvasEditor/browser/canvasCatalog.js';
import { registerCanvasDocumentOptions } from '../../canvasEditor/browser/canvasDocumentOptions.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorExtensions.js';
import { registerCanvasProperties } from '../../canvasEditor/browser/canvasProperties.js';
import { registerCanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { WhiteboardTools } from './whiteboardTools.js';
import { WhiteboardWorkspace } from './whiteboardWorkspace.js';
import './whiteboardActions.js';

registerCanvasDocument('whiteboard', () => getArtifactWorkspaceTitle(ArtifactWorkspaceId.Whiteboard));
registerCanvasDocumentOptions('whiteboard', {
	share: 'board',
	exportActions: (document, defaults) => [{
		id: 'sessions.artifacts.whiteboard.exportPng', label: localize('sessions.design.exportPng', 'Export PNG'), tooltip: '',
		get enabled() { return !document.isBusy; }, run: () => document.exportDocument('png'),
	}, ...defaults],
});

registerCanvasProperties({
	kind: ArtifactWorkspaceId.Whiteboard,
	title: 'Whiteboard properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.whiteboard.properties' },
	preset: 'basic',
});
registerCanvasEditorContribution(WhiteboardTools.ID, {
	create: (context, services) => context.workingCopy.mode === ArtifactWorkspaceId.Whiteboard ? services.createInstance(WhiteboardTools, context) : undefined,
});

registerCanvasWorkspace({
	id: ArtifactWorkspaceId.Whiteboard,
	title: getArtifactWorkspaceTitle(ArtifactWorkspaceId.Whiteboard),
	description: localize('sessions.artifacts.whiteboard.description', 'Sketch ideas, arrange notes and connect your thinking.'),
	icon: creationIcons.whiteboard,
	help: localize('sessions.artifacts.whiteboard.help', 'Choose a shape, then click or drag on the board. Double-click a shape or note, or press Enter, to edit its text. Click a side handle or press Alt and an arrow key to add a connected shape. Drag a handle to another object, or Shift-click two objects and choose Connect selection. Arrows follow objects as they move. Double-click a table cell to edit it. Insert media adds an image or video. Export PNG includes the first frame of each video.'),
}, WhiteboardWorkspace);
