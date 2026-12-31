import type { ArtifactExportFormat } from '../../artifact/browser/artifactExport.js';
import { canvasSvgExport } from '../../canvasEditor/browser/controller/canvasFileActions.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import { physicalKey } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { artifactPresentationAction } from '../../artifact/browser/artifactPresentationActions.js';
import { CanvasWorkspaceId, CanvasTool } from '../../canvasEditor/common/canvasKinds.js';
import { canEditCanvas, canSelectTool, canvasBoardShortcut, canvasModeMenu, canvasToolCommands, currentTool } from '../../canvasEditor/browser/canvasEditorActions.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit, registerCanvasWorkspaceAction } from '../../canvasEditor/browser/canvasWorkspace.js';
import { registerCanvasObjectAction } from '../../canvasEditor/browser/controller/canvasObjectActions.js';
import { canvasObjectSelection, canvasObjectType, canvasObjectWorkspace } from '../../canvasEditor/browser/widget/canvasObjectContext.js';
import { whiteboardLabel } from './whiteboardShapes.js';
import { registerCanvasTextTool } from '../../canvasEditor/browser/controller/canvasActions.js';
import { canvasLabelEditing } from '../../canvasEditor/browser/widget/canvasTextToolbar.js';
import { pickerId } from './whiteboardTools.js';
import { CanConnectSelection, CanPreviewBoard, whiteboardPresentationId, WhiteboardWorkspace } from './whiteboardWorkspace.js';

registerCanvasObjectAction({
	id: 'sessions.artifacts.whiteboard.editLabel', title: localize2('sessions.artifacts.whiteboard.editLabel', 'Edit label'), icon: Lxicon.text,
	group: 'navigation_1', order: 0, contextMenu: { group: 'navigation', order: 0 }, when: ContextKeyExpr.and(canvasObjectWorkspace.isEqualTo(CanvasWorkspaceId.Whiteboard), canvasObjectType.isEqualTo('label')),
}, (editor, [shape]) => {
	const label = whiteboardLabel(shape);
	if (label && !label.locked) editor.text.edit(label.id, shape.id);
});

registerCanvasTextTool(CanvasWorkspaceId.Whiteboard, {
	id: 'sessions.artifacts.whiteboard.finishText', title: localize2('sessions.shortcuts.finishText', 'Finish editing text'), icon: Lxicon.check,
}, bar => bar.context.text.complete(), canvasLabelEditing.isEqualTo(true));

const toolbar = Menus.ArtifactFloatingToolbar;
const whiteboard = ActiveArtifactWorkspace.isEqualTo(CanvasWorkspaceId.Whiteboard);
const media = Menus.WhiteboardMedia;

registerCanvasWorkspaceAction(WhiteboardWorkspace, artifactPresentationAction({
	id: whiteboardPresentationId, title: localize2('sessions.artifacts.whiteboard.preview', 'Preview'),
	when: whiteboard, precondition: CanPreviewBoard.isEqualTo(true),
	keybinding: canvasBoardShortcut(physicalKey('Enter', { primaryKey: true })),
}), workspace => workspace.preview('board'));

const menu = { id: Menus.ArtifactFloatingToolbar, group: 'navigation', when: whiteboard };
const editable = ArtifactWorkspaceCanEdit.isEqualTo(true);
for (const { run, ...desc } of [
	{
		id: 'sessions.artifacts.whiteboard.note', title: localize2('sessions.artifacts.whiteboard.addNote', 'Add note'), icon: Lxicon.note,
		precondition: editable, menu: [{ ...menu, order: 0 }, { id: Menus.CanvasContext, group: 'navigation', order: 0, when: whiteboard }],
		run: (workspace: WhiteboardWorkspace) => workspace.addNote(),
	},
	{
		id: 'sessions.artifacts.whiteboard.fit', title: localize2('sessions.artifacts.whiteboard.fit', 'Fit board to view'), icon: Lxicon.screenFull,
		precondition: editable, menu: [{ ...menu, order: 1 }, { id: Menus.CanvasContext, group: 'navigation', order: 1, when: whiteboard }],
		run: (workspace: WhiteboardWorkspace) => workspace.canvasEditor.fitContent(),
	},
	{
		id: 'sessions.artifacts.whiteboard.connect', title: localize2('sessions.artifacts.whiteboard.connect', 'Connect selection'), icon: Lxicon.arrowRight,
		precondition: ContextKeyExpr.and(editable, CanConnectSelection.isEqualTo(true)), menu: [
			{ ...menu, order: 2 },
			{ id: Menus.CanvasObjectContext, group: 'navigation', order: 0, when: ContextKeyExpr.and(whiteboard, CanConnectSelection.isEqualTo(true)) },
			{ id: Menus.CanvasObjectToolbar, group: 'navigation_1', order: 4, when: ContextKeyExpr.and(whiteboard, canvasObjectSelection.isEqualTo(true), CanConnectSelection.isEqualTo(true)) },
		],
		run: (workspace: WhiteboardWorkspace) => workspace.connect(),
	},
]) {
	registerCanvasWorkspaceAction(WhiteboardWorkspace, desc, run);
}

for (const [order, tool] of [CanvasTool.Select, CanvasTool.Hand, CanvasTool.Text, CanvasTool.Pen].entries()) {
	MenusRegistry.appendMenuItem(toolbar, { command: canvasToolCommands.get(tool)!, group: 'navigation_1', order, when: whiteboard });
}

registerCanvasWorkspaceAction(WhiteboardWorkspace, {
	id: pickerId, title: localize2('sessions.design.shapeTools', 'Shape tools'), icon: Lxicon.shape,
	menu: { id: toolbar, group: 'navigation_1', order: 4, when: whiteboard },
	precondition: canSelectTool.isEqualTo(true), toggled: currentTool.isEqualTo(CanvasTool.Rectangle),
}, workspace => workspace.tools.showPicker());

MenusRegistry.appendMenuItems([
	{ id: Menus.CanvasContext, item: { command: { id: 'sessions.artifacts.whiteboard.video', title: localize2('sessions.design.importVideo', 'Import video'), precondition: editable }, group: 'navigation', order: 11, when: whiteboard } },
	{ id: toolbar, item: { submenu: media, title: localize2('sessions.artifacts.whiteboard.insertMedia', 'Insert media'), icon: Lxicon.image, group: 'navigation_1', order: 5, when: whiteboard } },
	{ id: toolbar, item: { submenu: canvasModeMenu, title: localize2('sessions.artifacts.canvasEditorModes', 'Editor modes'), icon: Lxicon.layers, group: 'navigation_1', order: 6, when: whiteboard } },
	{ id: media, item: { command: { id: 'sessions.design.importImage', title: localize2('sessions.artifacts.whiteboard.image', 'Image'), icon: Lxicon.image, precondition: canEditCanvas.isEqualTo(true) }, order: 0 } },
]);

registerCanvasWorkspaceAction(WhiteboardWorkspace, {
	id: 'sessions.artifacts.whiteboard.video', title: localize2('sessions.artifacts.whiteboard.video', 'Video'), icon: Lxicon.play,
	menu: { id: media, order: 1 }, precondition: canEditCanvas.isEqualTo(true),
}, workspace => workspace.tools.importVideo());

export function whiteboardExports(document: CanvasWorkingCopy): readonly ArtifactExportFormat[] {
	return [{
		id: 'sessions.artifacts.whiteboard.exportPng', label: localize('sessions.design.exportPng', 'Export PNG'),
		property: { value: 'png', label: 'PNG' },
		get enabled() { return !document.isDisposed && !document.isBusy; },
		run: () => document.exportImage('png'),
	}, canvasSvgExport(document)];
}
