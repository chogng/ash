import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { ContextKeyExpr, RawContextKey, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { creationIcons } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { ArtifactWorkspaceId, getArtifactWorkspaceTitle } from '../../artifact/common/artifactWorkspace.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorExtensions.js';
import { registerCanvasProperties } from '../../canvasEditor/browser/canvasProperties.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit, CanvasWorkspace, registerCanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasEditorMode, CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import { connectionSelection, connectShapes } from './whiteboardConnections.js';
import { WhiteboardPropertiesViewPane } from './whiteboardPropertiesView.js';
import { WhiteboardTools } from './whiteboardTools.js';

const CanConnectSelection = new RawContextKey<boolean>('sessions.artifacts.whiteboard.canConnectSelection', false);

class WhiteboardWorkspace extends CanvasWorkspace {
	public static registerToolbarActions(): void {
		const when = ActiveArtifactWorkspace.isEqualTo(ArtifactWorkspaceId.Whiteboard);
		const menu = { id: Menus.ArtifactFloatingToolbar, group: 'navigation', when };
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
				run: (workspace: WhiteboardWorkspace) => workspace.editor.fitContent(),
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
					if (workspace instanceof WhiteboardWorkspace && workspace.canRun(desc.precondition)) return run(workspace);
				}
			});
		}
	}

	protected override createModeContent(): void {
		this.exportActions = [
			this.exportAction('sessions.artifacts.whiteboard.exportPng', localize2('sessions.design.exportPng', 'Export PNG'), () => this.document.exportDocument('png')),
			...this.exportActions,
		];
		this.editor.setMode(CanvasEditorMode.Draw);
		this.editor.setTool(CanvasTool.Select);
	}

	protected override revealInitialShape(): void { this.editor.fitContent(); }

	private addNote(): void {
		this.editor.setTool(CanvasTool.Select);
		const center = this.editor.viewportCenter();
		let x = center.x - 100, y = center.y - 100;
		while (this.document.model.value.shapes.some(shape => Math.abs(shape.x - x) < 16 && Math.abs(shape.y - y) < 16)) {
			x += 24;
			y += 24;
		}
		const note = {
			id: generateUuid(), kind: 'group' as const, x, y, width: 200, height: 200, contentWidth: 200, contentHeight: 200, rotation: 0, fill: '#fff0a6', children: [
				{ id: generateUuid(), kind: 'rectangle' as const, x: 0, y: 0, width: 200, height: 200, rotation: 0, fill: '#fff0a6' },
				{ id: generateUuid(), kind: 'text' as const, x: 16, y: 16, width: 168, height: 168, rotation: 0, fill: '#242424', text: localize('sessions.artifacts.whiteboard.noteText', 'Your idea'), fontSize: 20 },
			]
		};
		this.commands.insertShape(note);
		this.editor.selectShape(note.id);
		this.editor.focus();
	}

	private connect(): void {
		const pair = connectionSelection(this.document.model, this.editor.selection.ids);
		if (pair) {
			connectShapes(this.document.model, ...pair);
			this.editor.selectShape(pair[1].id);
			this.editor.focus();
		}
	}

	protected override bindToolbarContext(contextKeys: IContextKeyService): () => void {
		const canConnect = CanConnectSelection.bindTo(contextKeys);
		return () => canConnect.set(!!connectionSelection(this.document.model, this.editor.selection.ids));
	}
}

WhiteboardWorkspace.registerToolbarActions();
registerCanvasProperties(WhiteboardPropertiesViewPane);
registerCanvasEditorContribution('whiteboard', {
	create: (context, services) => context.workingCopy.mode === ArtifactWorkspaceId.Whiteboard ? services.createInstance(WhiteboardTools, context) : undefined,
});

registerCanvasWorkspace({
	id: ArtifactWorkspaceId.Whiteboard,
	title: getArtifactWorkspaceTitle(ArtifactWorkspaceId.Whiteboard),
	description: localize('sessions.artifacts.whiteboard.description', 'Sketch ideas, arrange notes and connect your thinking.'),
	icon: creationIcons.whiteboard,
	help: localize('sessions.artifacts.whiteboard.help', 'Choose a shape, then click or drag on the board. Double-click a shape or note, or press Enter, to edit its text. Click a side handle or press Alt and an arrow key to add a connected shape. Drag a handle to another object, or Shift-click two objects and choose Connect selection. Arrows follow objects as they move. Double-click a table cell to edit it. Insert media adds an image or video. Export PNG includes the first frame of each video.'),
}, WhiteboardWorkspace);
