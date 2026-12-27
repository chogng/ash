import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { RawContextKey, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { CanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasEditorMode, CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import { WhiteboardTools } from './whiteboardTools.js';
import { connectionSelection, connectShapes } from './whiteboardConnections.js';

export const CanConnectSelection = new RawContextKey<boolean>('sessions.artifacts.whiteboard.canConnectSelection', false);

export class WhiteboardWorkspace extends CanvasWorkspace {
	get tools(): WhiteboardTools { return this.editor.getContribution<WhiteboardTools>(WhiteboardTools.ID)!; }

	protected override createModeContent(): void {
		this.editor.setMode(CanvasEditorMode.Draw);
		this.editor.setTool(CanvasTool.Select);
	}

	protected override revealInitialShape(): void { this.editor.fitContent(); }

	public addNote(): void {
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

	public connect(): void {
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
