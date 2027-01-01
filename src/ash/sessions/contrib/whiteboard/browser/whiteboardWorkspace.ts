import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ArtifactPresentationToolbar } from '../../artifact/browser/artifactPresentationToolbar.js';
import { CanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasEditorMode, CanvasTool } from '../../canvasEditor/common/canvasEditorModes.js';
import { isCanvasLinkFrame } from '../../canvas/common/model/canvasInteractions.js';
import { WhiteboardPresentation } from './whiteboardPresentation.js';
import { WhiteboardTools } from './whiteboardTools.js';
import { connectionSelection, connectShapes } from './whiteboardConnections.js';

export const CanConnectSelection = new RawContextKey<boolean>('sessions.artifacts.whiteboard.canConnectSelection', false);
export const CanPreviewBoard = new RawContextKey<boolean>('sessions.artifacts.whiteboard.canPreview', false);
export const whiteboardPresentationId = 'sessions.artifacts.whiteboard.preview';

export class WhiteboardWorkspace extends CanvasWorkspace {
	private boardPresentation?: WhiteboardPresentation;
	private frameToolbar?: ArtifactPresentationToolbar;
	get tools(): WhiteboardTools { return this.editor.getContribution(WhiteboardTools)!; }

	protected override createModeContent(instantiation: IInstantiationService): void {
		this.mountBottomToolbar(instantiation);
		this.editor.setMode(CanvasEditorMode.Draw);
		this.editor.setTool(CanvasTool.Select);
	}

	protected override revealInitialShape(): void { this.editor.fitContent(); }

	public async preview(mode: 'board' | 'frames'): Promise<void> {
		const canOpen = () => this.canRun(CanPreviewBoard.isEqualTo(true)) && !this.editor.isGesturing;
		if (!canOpen()) return;
		this.editor.finishEditing();
		if (this.document.hasPendingTiles) {
			const { documentId } = this.document.model.value;
			await this.document.loadBoard();
			if (!canOpen() || this.document.model.value.documentId !== documentId) return;
		}
		if (mode === 'board') {
			if (!this.boardPresentation) {
				this.boardPresentation = this._register(this.instantiation.createInstance(WhiteboardPresentation, this.editor));
				this.bindPresentation(this.boardPresentation);
				this.contentDomNode.append(this.boardPresentation.domNode);
			}
			this.boardPresentation.open();
			return;
		}
		const first = this.document.model.value.shapes.find(isCanvasLinkFrame);
		if (!first) return;
		const pages = this.getOrCreateFrameNavigator();
		this.frameToolbar ??= this._register(this.instantiation.createInstance(ArtifactPresentationToolbar, pages.presentation, pages.presentationControls, []));
		pages.select(first.id);
		pages.present();
	}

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
		this.editor.commands.insertShape(note);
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
		const canPreview = CanPreviewBoard.bindTo(contextKeys);
		this.editorToolbarOptions = {
			contextKeyService: contextKeys,
			presentationMenu: {
				commandId: whiteboardPresentationId, id: whiteboardPresentationId + '.modes',
				label: localize('sessions.artifacts.whiteboard.previewMode', 'Choose preview mode'),
				getActions: () => [
					{
						id: whiteboardPresentationId + '.board', label: localize('sessions.artifacts.whiteboard.freePreview', 'Free preview'),
						tooltip: '', enabled: true, run: () => this.preview('board'),
					},
					{
						id: whiteboardPresentationId + '.frames', label: localize('sessions.artifacts.whiteboard.presentFrames', 'Present frames'),
						tooltip: '', enabled: this.document.model.value.shapes.some(isCanvasLinkFrame), run: () => this.preview('frames'),
					},
				],
			},
		};
		return () => {
			canConnect.set(!!connectionSelection(this.document.model, this.editor.selection.ids));
			canPreview.set(!this.document.isFileBusy && (this.document.hasPendingTiles ||
				this.document.model.value.shapes.some(shape => shape.visible !== false && shape.opacity !== 0)));
		};
	}
}
