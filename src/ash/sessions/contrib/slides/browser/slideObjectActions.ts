import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { canvasBounds } from '../../canvas/common/canvasGeometry.js';
import type { CanvasFrameNavigator } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { canvasTextStyleAt, canvasTextStyleKeys, styleCanvasTextLayer } from '../../canvasEditor/common/model/canvasText.js';
import { getCanvasShapeEntries, type ShapeEntry } from '../../canvasEditor/common/model/hitTest.js';
import type { SlidesTools } from './slidesTools.js';

export const SlideObjectContext = {
	Selected: new RawContextKey<boolean>('sessions.artifacts.slides.objectSelected', false),
	Locked: new RawContextKey<boolean>('sessions.artifacts.slides.objectLocked', false),
	Copied: new RawContextKey<boolean>('sessions.artifacts.slides.objectCopied', false),
	Properties: new RawContextKey<boolean>('sessions.artifacts.slides.propertiesCopied', false),
};

function transferProperties(source: CanvasShape, target: CanvasShape): CanvasShape {
	const { fill, fills, opacity, effects, blendMode } = source;
	const result = { ...target, fill, fills, opacity, effects, blendMode };
	if (source.kind === 'text' && result.kind === 'text') {
		const style = canvasTextStyleAt(source, 0);
		// Links belong to the destination text, including its rich runs.
		const fields = canvasTextStyleKeys.filter(key => key !== 'textLink').map(key => [key, style[key]]);
		return styleCanvasTextLayer(result, Object.fromEntries(fields));
	}
	if (source.kind === 'path' && result.kind === 'path') {
		const { strokeWidth, stroke, strokeCap, strokeJoin, strokeAlignment, dashArray } = source;
		return { ...result, strokeWidth, stroke, strokeCap, strokeJoin, strokeAlignment, dashArray };
	}
	return result;
}

/** The clipboard keeps immutable objects in the editor that owns their asset references. */
export class SlideObjectActions {
	private readonly selected;
	private readonly locked;
	private readonly copied;
	private readonly properties;
	private snapshot?: { readonly shapes: readonly CanvasShape[]; readonly text: string; page: string; offset: number; };
	private style?: CanvasShape;

	constructor(
		private readonly editor: CanvasEditorWidget,
		private readonly tools: SlidesTools,
		private readonly pages: CanvasFrameNavigator,
		@IContextKeyService contexts: IContextKeyService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IQuickInputService private readonly input: IQuickInputService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
	) {
		this.selected = SlideObjectContext.Selected.bindTo(contexts);
		this.locked = SlideObjectContext.Locked.bindTo(contexts);
		this.copied = SlideObjectContext.Copied.bindTo(contexts);
		this.properties = SlideObjectContext.Properties.bindTo(contexts);
	}

	updateSelection(entries: readonly ShapeEntry[]): void {
		const ids = this.editor.selection.ids;
		this.selected.set(ids.size > 0);
		this.locked.set(ids.size > 0 && entries.some(entry => entry.shape.locked && ids.has(entry.shape.id)));
	}

	private get commands() { return this.tools.context.commands; }

	private captureSelection() {
		const page = this.pages.selectedFrame;
		const ids = new Set(this.editor.selection.ids);
		return () => this.tools.enabled && !!page && this.pages.selectedFrame === page &&
			this.editor.selection.ids.size === ids.size && [...ids].every(id => this.editor.selection.ids.has(id));
	}

	async copy(cut: boolean): Promise<void> {
		const frame = this.pages.selectedFrame;
		if (!frame) return;
		const shapes = this.editor.selectedShapes;
		const text = shapes.map(shape => shape.kind === 'text' ? shape.text : shape.name || shape.kind).join('\n');
		const current = this.captureSelection();
		await this.clipboard.writeText(text);
		if (!current()) return;
		this.snapshot = { shapes, text, page: frame.id, offset: cut ? 0 : 20 };
		this.copied.set(true);
		if (cut) this.editor.deleteSelected();
	}

	async copyLink(): Promise<void> {
		const page = this.pages.selectedId;
		if (!page) return;
		const query = new URLSearchParams({ workspace: this.workspace.getWorkspace().id, slide: page });
		await this.clipboard.writeText('ash://artifact/open/canvas/' + this.editor.workingCopy.model.value.documentId + '?' + query);
		this.snapshot = undefined;
		this.copied.set(false);
	}

	async paste(replace: boolean): Promise<void> {
		const frame = this.pages.selectedFrame;
		if (!frame) return;
		const current = this.captureSelection();
		const text = await this.clipboard.readText();
		if (!current()) return;
		const snapshot = this.snapshot?.text === text ? this.snapshot : undefined;
		if (!snapshot && !text) return;
		const targets = replace ? this.editor.selectedShapes : [];
		const parent = targets.length ? getCanvasShapeEntries([frame]).find(entry => entry.shape.id === targets[0].id)?.parent : frame;
		if (!parent || targets.some(target => !parent.children.includes(target))) return;
		const sources = snapshot?.shapes ?? [this.tools.createText({
			id: generateUuid(), kind: 'text', text, x: frame.x + frame.width / 2, y: frame.height / 2, width: 1, height: 36,
			rotation: 0, fontSize: 30, fill: '#5e5d59', textAutoResize: 'width',
		})];
		const origin = canvasBounds(sources);
		const destination = targets.length ? canvasBounds(targets) : undefined;
		const distance = snapshot?.page === frame.id ? snapshot.offset : 0;
		const offset = destination
			? { x: destination.x - origin.x + (destination.width - origin.width) / 2, y: destination.y - origin.y + (destination.height - origin.height) / 2 }
			: { x: snapshot ? distance : -frame.x, y: distance };
		const ids = this.commands.pasteObjects(parent.id, sources, offset, targets);
		if (!ids.length) return;
		if (snapshot && !replace) {
			snapshot.page = frame.id;
			snapshot.offset = distance + 20;
		}
		this.editor.selectShapes(ids);
		this.editor.focus();
	}

	toggleLock(): void {
		const shapes = this.editor.selectedShapes;
		const locked = shapes.some(shape => shape.locked) ? undefined : true;
		this.editor.selectShapes(shapes.map(shape => shape.id));
		this.commands.updateShapes(shapes.map(shape => ({ ...shape, locked })));
	}

	copyProperties(): void {
		this.style = this.editor.selectedShapes[0];
		this.properties.set(!!this.style);
	}

	pasteProperties(): void {
		const source = this.style;
		if (source) this.commands.updateShapes(this.editor.selectedShapes.map(shape => transferProperties(source, shape)));
	}

	async scale(): Promise<void> {
		const current = this.captureSelection();
		const percent = (value: string) => Number(value.trim().replace(/%$/, ''));
		const valid = (value: string) => percent(value) > 0 && percent(value) <= 10000;
		const value = await this.input.input({
			title: localize('sessions.artifacts.slides.scaleTitle', 'Scale selection (%)'), placeHolder: '100',
			validateInput: async input => valid(input) ? undefined : localize('sessions.artifacts.slides.scaleError', 'Enter a percentage above 0 and up to 10,000.'),
		});
		if (value && valid(value) && current()) this.commands.scaleObjects(this.editor.selectedShapes, percent(value) / 100);
	}
}
