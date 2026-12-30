import { generateUuid } from '../../../../../base/common/uuid.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { canvasBounds } from '../../common/canvasGeometry.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { type CanvasTextShape, canvasTextStyleAt, canvasTextStyleKeys, styleCanvasTextLayer, parseCanvasTextStyle, type CanvasTextRun, type CanvasTextStyle } from '../../common/model/canvasText.js';
import { getCanvasShapeEntries } from '../../common/model/hitTest.js';
import { canvasCopied, canvasPropertiesCopied } from './canvasObjectContext.js';
import type { CanvasEditorWidget } from './canvasEditorWidget.js';
import { Color } from '../../../../../base/common/color.js';
import type { Mutable } from '../../../../../base/common/types.js';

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

/** Structured objects stay with their editor and its assets. Only plain text crosses documents. */
export class CanvasClipboard {
	private snapshot?: { shapes: readonly CanvasShape[]; text: string; page?: string; offset: number; };
	private style?: CanvasShape;

	constructor(
		private readonly editor: CanvasEditorWidget,
		private readonly services: IInstantiationService,
	) { }

	reset(): void {
		this.clear();
		this.style = undefined;
		this.editor.contextKeys.setContext(canvasPropertiesCopied.key, false);
	}

	clear(): void {
		this.snapshot = undefined;
		this.editor.contextKeys.setContext(canvasCopied.key, false);
	}

	async copy(cut: boolean): Promise<void> {
		const shapes = this.editor.selectedShapes;
		if (!shapes.length) return;
		const current = this.editor.captureSelection();
		const page = this.editor.currentPage;
		const text = shapes.map(shape => shape.kind === 'text' ? shape.text : shape.name || shape.kind).join('\n');
		await this.services.get(IClipboardService).writeText(text);
		if (!current()) return;
		// A pasted object belongs to the page or the root canvas, even when copied from a nested frame.
		const entries = getCanvasShapeEntries(page?.children ?? this.editor.workingCopy.model.value.shapes);
		const placed = entries.filter(entry => this.editor.selection.ids.has(entry.shape.id)).map(entry => entry.world);
		this.snapshot = { shapes: placed, text, page: page?.id, offset: cut ? 0 : 20 };
		this.editor.contextKeys.setContext(canvasCopied.key, true);
		if (cut) this.editor.deleteSelected();
	}

	async paste(replace: boolean): Promise<void> {
		const current = this.editor.captureSelection();
		const text = await this.services.get(IClipboardService).readText();
		if (!current()) return;
		const snapshot = this.snapshot?.text === text ? this.snapshot : undefined;
		if (!snapshot) this.clear();
		if (!snapshot && !text) return;
		const frame = this.editor.currentPage;
		const roots = this.editor.workingCopy.model.value.shapes;
		const targets = replace ? this.editor.selectedShapes : [];
		const parent = targets.length ? getCanvasShapeEntries(roots).find(entry => entry.shape.id === targets[0].id)?.parent : frame;
		if ((replace && !targets.length) || targets.some(target => !(parent?.children ?? roots).includes(target))) return;
		const point = frame ? { x: frame.x + frame.width / 2, y: frame.height / 2 } : this.editor.viewportCenter();
		const draft: CanvasTextShape = {
			id: generateUuid(), kind: 'text', text, ...point, width: 1, height: 36, rotation: 0,
			fontSize: 30, fill: '#5e5d59', textAutoResize: 'width',
		};
		const sources = snapshot?.shapes ?? [this.editor.prepareText(draft)];
		const origin = canvasBounds(sources);
		const destination = targets.length ? canvasBounds(targets) : undefined;
		const distance = snapshot && snapshot.page === frame?.id ? snapshot.offset : 0;
		const offset = destination
			? { x: destination.x - origin.x + (destination.width - origin.width) / 2, y: destination.y - origin.y + (destination.height - origin.height) / 2 }
			: { x: snapshot ? distance : -(frame?.x ?? 0), y: distance };
		const ids = this.editor.commands.pasteObjects(parent?.id, sources, offset, targets);
		if (!ids.length) return;
		if (snapshot && !replace) {
			snapshot.page = frame?.id;
			snapshot.offset = distance + 20;
		}
		this.editor.selectShapes(ids);
		this.editor.focus();
	}

	copyProperties(): void {
		this.style = this.editor.selectedShapes[0];
		this.editor.contextKeys.setContext(canvasPropertiesCopied.key, !!this.style);
	}

	pasteProperties(): void {
		const source = this.style;
		if (source) this.editor.commands.updateShapes(this.editor.selectedShapes.map(shape => transferProperties(source, shape)));
	}
}

/** Read only text and supported typography from an inert fragment; never insert clipboard markup. */
export function readCanvasTextHtml(document: Document, html: string): { text: string; runs: readonly CanvasTextRun[]; } {
	const template = document.createElement('template'); template.innerHTML = html;
	let text = '';
	const runs: CanvasTextRun[] = [];
	const append = (value: string, style: CanvasTextStyle): void => { if (value) { const start = text.length; text += value; runs.push({ start, end: text.length, style }); } };
	const walk = (node: Node, inherited: CanvasTextStyle): void => {
		if (node.nodeType === 3) {
			const value = node.textContent ?? '';
			const betweenBlocks = /^\s*$/u.test(value) && [...(node.parentElement?.children ?? [])].some(child => ['DIV', 'P', 'LI', 'UL', 'OL'].includes(child.tagName));
			if (!betweenBlocks) { append(value, inherited); } return;
		}
		if (node.nodeType !== 1) { return; }
		const element = node as HTMLElement;
		const tag = element.tagName.toLowerCase();
		if (['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'link', 'meta', 'head'].includes(tag)) { return; }
		if (tag === 'br') { append('\n', inherited); return; }
		const block = ['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote'].includes(tag);
		if (block && text && !text.endsWith('\n')) { append('\n', inherited); }
		const css = element.style;
		const style: Mutable<CanvasTextStyle> = { ...inherited };
		if (tag === 'b' || tag === 'strong') style.fontWeight = 700;
		if (tag === 'i' || tag === 'em') style.fontStyle = 'italic';
		if (tag === 'u') style.textDecoration = 'underline';
		if (tag === 's' || tag === 'strike' || tag === 'del') style.textDecoration = 'line-through';
		if (css.fontFamily) style.fontFamily = css.fontFamily;
		if (css.fontWeight) style.fontWeight = css.fontWeight === 'bold' ? 700 : css.fontWeight === 'normal' ? 400 : Number(css.fontWeight);
		if (css.fontStyle === 'normal' || css.fontStyle === 'italic') style.fontStyle = css.fontStyle;
		if (/^\d+(?:\.\d+)?px$/u.test(css.fontSize)) style.fontSize = parseFloat(css.fontSize);
		for (const key of ['lineHeight', 'letterSpacing'] as const) {
			const value = css[key];
			if (!/^-?\d+(?:\.\d+)?(?:px|em|%)$/u.test(value)) continue;
			style[key] = parseFloat(value) * (value.endsWith('em') ? 100 : 1);
			style[`${key}Unit`] = value.endsWith('px') ? 'px' : 'percent';
		}
		const decoration = css.textDecorationLine || css.textDecoration;
		if (decoration.includes('underline')) style.textDecoration = decoration.includes('line-through') ? 'underline line-through' : 'underline';
		else if (decoration.includes('line-through')) style.textDecoration = 'line-through';
		if (css.textAlign === 'left' || css.textAlign === 'center' || css.textAlign === 'right' || css.textAlign === 'justify') style.textAlign = css.textAlign;
		if (element.dir === 'ltr' || element.dir === 'rtl') style.textDirection = element.dir;
		if (tag === 'li') style.listType = element.parentElement?.tagName === 'OL' ? 'number' : 'bullet';
		if (css.color) {
			try {
				const color = Color.Format.CSS.parse(css.color);
				if (color) style.fill = Color.Format.CSS.formatHexA(color, true);
			} catch { /* Ignore colors unsupported by the canvas. */ }
		}
		let validated = inherited;
		try { validated = parseCanvasTextStyle(style); } catch { /* Invalid formatting does not discard clipboard text. */ }
		for (const child of element.childNodes) { walk(child, validated); }
		if (block && !text.endsWith('\n')) { append('\n', validated); }
	};
	for (const node of template.content.childNodes) { walk(node, {}); }
	if (text.endsWith('\n')) { text = text.slice(0, -1); }
	return { text, runs: runs.filter(run => run.start < text.length).map(run => ({ ...run, end: Math.min(run.end, text.length) })) };
}
