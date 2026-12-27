import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import { canEditCanvas, canSelectTool, canvasModeMenu, canvasToolCommands, currentTool } from '../../canvasEditor/browser/canvasEditorActions.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit, CanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import { pickerId } from './whiteboardTools.js';
import { CanConnectSelection, WhiteboardWorkspace } from './whiteboardWorkspace.js';

const toolbar = Menus.ArtifactFloatingToolbar;
const whiteboard = ActiveArtifactWorkspace.isEqualTo(ArtifactWorkspaceId.Whiteboard);
const media = Menus.WhiteboardMedia;

const menu = { id: Menus.ArtifactFloatingToolbar, group: 'navigation', when: whiteboard };
const editable = ArtifactWorkspaceCanEdit.isEqualTo(true);
for (const { run, ...desc } of [
	{
		id: 'sessions.artifacts.whiteboard.note', title: localize2('sessions.artifacts.whiteboard.addNote', 'Add note'), icon: Lxicon.note,
		precondition: editable, menu: { ...menu, order: 0 },
		run: (workspace: WhiteboardWorkspace) => workspace.addNote(),
	},
	{
		id: 'sessions.artifacts.whiteboard.fit', title: localize2('sessions.artifacts.whiteboard.fit', 'Fit board to view'), icon: Lxicon.screenFull,
		precondition: editable, menu: { ...menu, order: 1 },
		run: (workspace: WhiteboardWorkspace) => workspace.canvasEditor.fitContent(),
	},
	{
		id: 'sessions.artifacts.whiteboard.connect', title: localize2('sessions.artifacts.whiteboard.connect', 'Connect selection'), icon: Lxicon.arrowRight,
		precondition: ContextKeyExpr.and(editable, CanConnectSelection.isEqualTo(true)), menu: { ...menu, order: 2 },
		run: (workspace: WhiteboardWorkspace) => workspace.connect(),
	},
]) {
	registerAction2(class extends Action2 {
		constructor() { super(desc); }
		override run(_accessor: ServicesAccessor, workspace: unknown) {
			const target = CanvasWorkspace.resolveActionTarget(WhiteboardWorkspace, workspace, desc.precondition);
			if (target) return run(target);
		}
	});
}

for (const [order, tool] of [CanvasTool.Select, CanvasTool.Hand, CanvasTool.Text, CanvasTool.Pen].entries()) {
	MenusRegistry.appendMenuItem(toolbar, { command: canvasToolCommands.get(tool)!, group: 'navigation_1', order, when: whiteboard });
}

registerAction2(class PickWhiteboardShape extends Action2 {
	constructor() {
		super({
			id: pickerId, title: localize2('sessions.design.shapeTools', 'Shape tools'), icon: Lxicon.shape,
			menu: { id: toolbar, group: 'navigation_1', order: 4, when: whiteboard },
			precondition: canSelectTool.isEqualTo(true), toggled: currentTool.isEqualTo(CanvasTool.Rectangle),
		});
	}
	override run(_accessor: ServicesAccessor, target: unknown) {
		CanvasWorkspace.resolveActionTarget(WhiteboardWorkspace, target, this.desc.precondition)?.tools.showPicker();
	}
});

MenusRegistry.appendMenuItems([
	{ id: toolbar, item: { submenu: media, title: localize2('sessions.artifacts.whiteboard.insertMedia', 'Insert media'), icon: Lxicon.image, group: 'navigation_1', order: 5, when: whiteboard } },
	{ id: toolbar, item: { submenu: canvasModeMenu, title: localize2('sessions.artifacts.canvasEditorModes', 'Editor modes'), icon: Lxicon.layers, group: 'navigation_1', order: 6, when: whiteboard } },
	{ id: media, item: { command: { id: 'sessions.design.importImage', title: localize2('sessions.artifacts.whiteboard.image', 'Image'), icon: Lxicon.image, precondition: canEditCanvas.isEqualTo(true) }, order: 0 } },
]);

registerAction2(class ImportWhiteboardVideo extends Action2 {
	constructor() {
		super({
			id: 'sessions.artifacts.whiteboard.video', title: localize2('sessions.artifacts.whiteboard.video', 'Video'), icon: Lxicon.play,
			menu: { id: media, order: 1 }, precondition: canEditCanvas.isEqualTo(true),
		});
	}
	override run(_accessor: ServicesAccessor, target: unknown) {
		return CanvasWorkspace.resolveActionTarget(WhiteboardWorkspace, target, this.desc.precondition)?.tools.importVideo();
	}
});
