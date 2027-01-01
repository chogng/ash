import { localize } from '../../../../nls.js';
import { CanvasWorkspaceId } from '../../canvas/common/canvasKinds.js';
import { registerCanvasAskActions } from '../../canvasEditor/browser/controller/canvasAskActions.js';
import { canvasContextMenuHelp } from '../../canvasEditor/browser/canvasEditorActions.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { CanvasPropertiesViewPane, registerCanvasProperties } from '../../canvasEditor/browser/canvasPropertiesView.js';
import { registerCanvasSource, registerCanvasWorkspace } from '../../canvasEditor/browser/canvasEditorCommands.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { canvasObjectLink } from '../../canvas/common/model/canvasInteractions.js';
import { whiteboardLabel } from './whiteboardShapes.js';
import { whiteboardShapes, WhiteboardTools } from './whiteboardTools.js';
import { WhiteboardWorkspace } from './whiteboardWorkspace.js';
import { whiteboardExports } from './whiteboardActions.js';

function whiteboardObjectLink(shape: CanvasShape) {
	return shape.kind === 'image' ? canvasObjectLink(shape) : undefined;
}

registerCanvasAskActions('whiteboard', { label: shape => whiteboardLabel(shape)?.text });
registerCanvasSource(CanvasWorkspaceId.Whiteboard);
registerCanvasWorkspace(CanvasWorkspaceId.Whiteboard, {
	shapes: whiteboardShapes,
	workspace: {
		ctor: WhiteboardWorkspace,
		help: localize('sessions.artifacts.whiteboard.help', 'Choose a shape, then click or drag on the board. Double-click a shape or note, or press Enter, to edit its text. Click a side handle or press Alt and an arrow key to add a connected shape. Drag a handle to another object, or Shift-click two objects and choose Connect selection. Arrows follow objects as they move. Double-click a table cell to edit it. Insert media adds an image or video. Export PNG includes the first frame of each video. Preview shows the whole board. Choose Present frames from the preview menu to step through visible sections with Left and Right. Escape closes the preview.'),
	},
	editableObjectLink: whiteboardObjectLink,
	publicHtmlLayout: {
		animate: false,
		objectLink: shape => whiteboardObjectLink(shape)?.href,
	},
	labeledShapeBody: shape => shape.kind === 'group' && whiteboardLabel(shape) ? shape.children[0] : undefined,
	provideExports: whiteboardExports,
	toolsHelp: canvasContextMenuHelp,
});

export class WhiteboardPropertiesViewPane extends CanvasPropertiesViewPane {
	public static readonly properties = {
		kind: CanvasWorkspaceId.Whiteboard,
		title: 'Whiteboard properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.whiteboard.properties' },
	} as const;
}

registerCanvasProperties(WhiteboardPropertiesViewPane);
registerCanvasEditorContribution(WhiteboardTools, { kind: 'whiteboard' });
