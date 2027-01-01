import { currentCanvasRenderer } from '../canvasRenderer.js';
import { canvasTypography } from '../canvasScene.js';
import { LRUCache } from '../../../../../../base/common/map.js';
import { canvasTextSegments, canvasTextStyleAt, type CanvasTextShape, type CanvasTextStyle, canvasTextKeys, type CanvasTextMeasurer } from '../../../common/model/canvasText.js';
import { mainWindow } from '../../../../../../base/browser/window.js';

function spacing(value: number | undefined, unit: 'px' | 'percent' | undefined, fallback: string): string {
	return value === undefined ? fallback : unit === 'percent' ? `${value / 100}em` : `${value}px`;
}
// Use the bundled faces while the browser owns the caret. Preserve the
// authored stack for glyphs outside the renderer's coverage and for exports.
function editingFontFamily(family = 'sans-serif'): string {
	for (const name of family.split(',')) {
		switch (name.trim().replace(/^["']|["']$/gu, '').toLowerCase()) {
			case 'serif': case 'ash serif': return '"Ash Serif", "Ash Sans SC", ' + family;
			case 'monospace': case 'ash mono': return '"Ash Mono", "Ash Sans SC", ' + family;
			case 'ash sans sc': return '"Ash Sans SC", "Ash Sans", ' + family;
			case 'sans-serif': case 'ash sans': return '"Ash Sans", "Ash Sans SC", ' + family;
		}
	}
	return '"Ash Sans", "Ash Sans SC", ' + family;
}

/** Authored typography is shared by canvas, inline editing, measurement and exported HTML. */
function applyCanvasTextStyle(element: HTMLElement, style: CanvasTextStyle): void {
	Object.assign(element.style, {
		fontFamily: style.fontFamily ?? 'sans-serif', fontSize: `${style.fontSize ?? 24}px`, fontWeight: String(style.fontWeight ?? 400), fontStyle: style.fontStyle ?? 'normal',
		color: style.fill ?? '#808080', lineHeight: spacing(style.lineHeight, style.lineHeightUnit, 'normal'), letterSpacing: spacing(style.letterSpacing, style.letterSpacingUnit, 'normal'),
		textDecoration: style.textDecoration ?? 'none', textTransform: ({ upper: 'uppercase', lower: 'lowercase', title: 'capitalize', original: 'none', 'small-caps': 'none' } as const)[style.textCase ?? 'original'],
		fontVariantCaps: style.textCase === 'small-caps' ? 'small-caps' : 'normal',
		fontFeatureSettings: Object.entries(style.fontFeatures ?? {}).map(([tag, value]) => `"${tag}" ${value}`).join(', ') || 'normal',
		fontVariationSettings: Object.entries(style.fontVariations ?? {}).map(([tag, value]) => `"${tag}" ${value}`).join(', ') || 'normal',
	});
}
// All spans in a measurement batch share a document. Clone only pristine
// style nodes so links, run text and paragraph-specific styles stay local.
function styledSpan(document: Document, style: CanvasTextStyle, cache?: Map<string, HTMLSpanElement>): HTMLSpanElement {
	const key = cache && JSON.stringify([style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle, style.fill,
	style.lineHeight, style.lineHeightUnit, style.letterSpacing, style.letterSpacingUnit, style.textDecoration,
	style.textCase, style.fontFeatures, style.fontVariations]);
	const template = key && cache?.get(key);
	if (template) return template.cloneNode(false) as HTMLSpanElement;
	const span = document.createElement('span');
	applyCanvasTextStyle(span, style);
	if (key) cache?.set(key, span.cloneNode(false) as HTMLSpanElement);
	return span;
}

export function renderCanvasText(document: Document, shape: CanvasTextShape, editing = false, styles?: Map<string, HTMLSpanElement>, fixed = editing): HTMLDivElement {
	const root = document.createElement('div');
	root.dataset.artifactCanvasText = '';
	root.style.counterReset = 'list-item';
	applyCanvasTextStyle(root, shape);
	// Decorations propagate to descendants even when a run explicitly clears them.
	root.style.textDecoration = 'none';
	Object.assign(root.style, { margin: '0', padding: '0', border: '0', boxSizing: 'border-box', width: '100%', minHeight: '1em', whiteSpace: 'normal', overflowWrap: 'anywhere', textAlign: shape.textAlign ?? 'left' });
	// Soft breaks leave textContent and DOM Range offsets unchanged.
	// Responsive HTML keeps browser wrapping when its container is resized.
	const layout = fixed && (editing || !shape.textTruncate) ? textLayout(shape, wrapWidth(shape), editing) : undefined;
	if (layout && editing) root.style.fontFamily = editingFontFamily(shape.fontFamily);
	let start = 0, listNumber = 0, line = 0;
	for (const [index, text] of shape.text.split('\n').entries()) {
		if (index) { root.append(document.createTextNode('\n')); }
		const paragraph = document.createElement('div');
		paragraph.dataset.textParagraph = '';
		const paragraphStyle = canvasTextStyleAt(shape, start);
		applyCanvasTextStyle(paragraph, paragraphStyle);
		paragraph.style.textDecoration = 'none';
		paragraph.dir = paragraphStyle.textDirection ?? 'auto';
		Object.assign(paragraph.style, {
			margin: '0', padding: '0', whiteSpace: shape.textAutoResize === 'width' && shape.sizing?.width !== 'fill' && !shape.sizeLimits?.maxWidth ? 'pre' : 'pre-wrap',
			textAlign: paragraphStyle.textAlign ?? 'left', textIndent: `${paragraphStyle.paragraphIndent ?? 0}px`, marginTop: index ? `${paragraphStyle.paragraphSpacing ?? 0}px` : '0',
			minHeight: '1lh', textWrapStyle: paragraphStyle.textWrap ?? 'auto', textBoxTrim: paragraphStyle.textTrim === 'cap-height' ? 'trim-both' : 'none', textBoxEdge: 'cap alphabetic',
		});
		listNumber = paragraphStyle.listType === 'number' ? listNumber + 1 : 0;
		if (paragraphStyle.listType && paragraphStyle.listType !== 'none') {
			paragraph.style.display = 'list-item';
			paragraph.style.listStyleType = paragraphStyle.listType === 'number' ? 'decimal' : 'disc';
			paragraph.style.listStylePosition = 'inside';
			// The hidden canvas layer and its editable copy must not share a list counter.
			if (listNumber) paragraph.style.counterSet = 'list-item ' + listNumber;
		}
		if (layout) {
			if (editing) paragraph.style.fontFamily = editingFontFamily(paragraphStyle.fontFamily);
			paragraph.style.whiteSpace = 'pre';
			paragraph.style.minHeight = '0';
			paragraph.style.lineHeight = (layout.lines[line]?.height ?? shape.fontSize) + 'px';
		}
		const end = start + text.length;
		let from = start;
		do {
			const metrics = layout?.lines[line++];
			const to = Math.min(end, layout?.lines[line]?.start ?? end);
			if (from > start) paragraph.append(document.createElement('br'));
			for (const run of canvasTextSegments(shape, from, to)) {
				const style = { ...shape, ...run.style };
				const span = styledSpan(document, style, styles);
				if (style.textLink) {
					span.dataset.canvasTextLink = style.textLink;
					if (!style.textDecoration) span.style.textDecoration = 'underline';
				}
				if (metrics) {
					if (editing) span.style.fontFamily = editingFontFamily(style.fontFamily);
					span.style.lineHeight = metrics.height + 'px';
				}
				span.textContent = shape.text.slice(run.start, run.end);
				paragraph.append(span);
			}
			from = to;
		} while (from < end);
		if (!text) { paragraph.append(document.createElement('br')); }
		root.append(paragraph);
		start += text.length + 1;
	}
	if (!editing && shape.textTruncate) {
		const lineHeight = shape.lineHeight === undefined ? shape.fontSize * 1.2 : shape.lineHeightUnit === 'percent' ? shape.fontSize * shape.lineHeight / 100 : shape.lineHeight;
		Object.assign(root.style, { overflow: 'hidden', display: '-webkit-box', webkitBoxOrient: 'vertical', webkitLineClamp: String(shape.maxLines ?? Math.max(1, Math.floor(shape.height / Math.max(0.001, lineHeight)))) });
	}
	return root;
}

/** Fixed-height text aligns within its box; content can still extend beyond an unclipped layer. */
export function renderCanvasTextFrame(document: Document, shape: CanvasTextShape, editing = false, fixed = editing): HTMLDivElement {
	const frame = document.createElement('div');
	Object.assign(frame.style, { display: 'flex', flexDirection: 'column', width: '100%', height: '100%', justifyContent: shape.textVerticalAlign === 'center' ? 'center' : shape.textVerticalAlign === 'bottom' ? 'flex-end' : 'flex-start', overflow: shape.textTruncate && !editing ? 'hidden' : 'visible' });
	const text = renderCanvasText(document, shape, editing, undefined, fixed); text.style.flexShrink = '0'; frame.append(text);
	return frame;
}

interface TextLayout {
	readonly width: number;
	readonly height: number;
	readonly lines: readonly { start: number; height: number; }[];
}

const layouts = new LRUCache<string, TextLayout>(512);

function wrapWidth(shape: CanvasTextShape): number | undefined {
	return shape.textAutoResize === 'width' && shape.sizing?.width !== 'fill' && !shape.sizeLimits?.maxWidth ? undefined : shape.width;
}

function textLayout(shape: CanvasTextShape, width: number | undefined, editing = false): TextLayout | undefined {
	const engine = currentCanvasRenderer();
	if (!engine) return undefined;
	const truncate = !editing && !!shape.textTruncate && !!shape.maxLines;
	const key = measurementKey(shape, width) + (truncate ? 'clamp' : '');
	const cached = layouts.get(key);
	if (cached) return cached;
	const measured: TextLayout = JSON.parse(engine.bindings.measureCanvasText(JSON.stringify({
		kind: 'text', id: '', x: 0, y: 0, rotation: 0, width: width ?? 1, height: 1,
		...canvasTypography(shape), textAutoResize: width === undefined ? 'width' : 'height', textTruncate: truncate,
	})));
	const layout = { ...measured, width: width ?? Math.max(shape.fontSize * 0.1, measured.width), height: Math.max(0.001, measured.height) };
	layouts.set(key, layout);
	return layout;
}

// The DOM fallback remains usable if the renderer fails to load.
const measurements = new LRUCache<string, { width: number; height: number; }>(256);
export function clearCanvasTextMeasurements(): void { measurements.clear(); layouts.clear(); }
function measurementKey(shape: CanvasTextShape, width: number | undefined) {
	return JSON.stringify([shape.text, width, shape.sizing?.width, shape.sizeLimits?.maxWidth, ...canvasTextKeys.map(key => shape[key])]);
}

function measurementElement(shape: CanvasTextShape, width: number | undefined, styles?: Map<string, HTMLSpanElement>) {
	const element = renderCanvasText(mainWindow.document, { ...shape, textTruncate: !!shape.textTruncate && !!shape.maxLines }, false, styles);
	Object.assign(element.style, { position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden', pointerEvents: 'none', width: width === undefined ? 'max-content' : `${width}px` });
	element.setAttribute('aria-hidden', 'true');
	return element;
}

function readMeasurement(element: HTMLElement, shape: CanvasTextShape, width: number | undefined, key: string) {
	const bounds = element.getBoundingClientRect();
	if (!bounds.height) return fallbackMeasurement(shape, width);
	const result = { width: Math.max(0.001, bounds.width), height: Math.max(0.001, bounds.height) };
	if (mainWindow.document.fonts?.status !== 'loading') measurements.set(key, result);
	return result;
}

/** Rust owns the line metrics used by auto-layout, the input overlay and export bounds. */
export const measureCanvasText: CanvasTextMeasurer = (shape, width) => {
	const layout = textLayout(shape, width);
	if (layout) return { width: layout.width, height: layout.height };
	const key = measurementKey(shape, width);
	const cached = measurements.get(key);
	if (cached) return cached;
	const element = measurementElement(shape, width);
	mainWindow.document.body.append(element);
	try {
		return readMeasurement(element, shape, width, key);
	} finally { element.remove(); }
};

// Auto-width layers first request their intrinsic width. Constraints
// and fill allocation can then request a second pass at a fixed width.
function intrinsicWidth(shape: CanvasTextShape): number | undefined {
	return shape.textAutoResize === 'width' ? undefined : shape.width;
}

// Attach a bounded group before reading any bounds. Alternating DOM writes
// and reads otherwise forces one synchronous layout per uncached text layer.
measureCanvasText.batch = shapes => {
	const sizes = new Map<CanvasTextShape, { width: number; height: number; }>();
	if (currentCanvasRenderer()) {
		for (const shape of shapes) sizes.set(shape, measureCanvasText(shape, intrinsicWidth(shape)));
		return sizes;
	}
	const batchSize = 128;
	for (let i = 0; i < shapes.length; i += batchSize) {
		const styles = new Map<string, HTMLSpanElement>();
		const pending = new Map<string, { element: HTMLElement; width: number | undefined; items: CanvasTextShape[]; }>();
		for (const shape of shapes.slice(i, i + batchSize)) {
			const width = intrinsicWidth(shape);
			const key = measurementKey(shape, width);
			const cached = measurements.get(key);
			if (cached) { sizes.set(shape, cached); continue; }
			const existing = pending.get(key);
			if (existing) existing.items.push(shape);
			else pending.set(key, { element: measurementElement(shape, width, styles), width, items: [shape] });
		}
		if (!pending.size) continue;
		const elements = Array.from(pending.values(), item => item.element);
		try {
			mainWindow.document.body.append(...elements);
			for (const [key, { element, width, items }] of pending) {
				const size = readMeasurement(element, items[0], width, key);
				for (const shape of items) sizes.set(shape, size);
			}
		} finally {
			for (const element of elements) element.remove();
		}
	}
	return sizes;
};

function fallbackMeasurement(shape: CanvasTextShape, width: number | undefined): { width: number; height: number; } {
	const lines = shape.text.split('\n');
	const lineHeight = shape.lineHeight === undefined ? shape.fontSize * 1.2 : shape.lineHeightUnit === 'percent' ? shape.fontSize * shape.lineHeight / 100 : shape.lineHeight;
	const widths = lines.map(line => [...line].length * (shape.fontSize * 0.6 + (shape.letterSpacing ?? 0)));
	return { width: width ?? Math.max(shape.fontSize * 0.1, ...widths), height: widths.reduce((sum, value) => sum + Math.max(1, width ? Math.ceil(value / width) : 1) * lineHeight, 0) + (lines.length - 1) * (shape.paragraphSpacing ?? 0) };
}
