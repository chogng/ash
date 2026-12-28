import { canvasTextSegments, canvasTextStyleAt, type CanvasTextShape, type CanvasTextStyle } from '../../common/model/canvasText.js';

function spacing(value: number | undefined, unit: 'px' | 'percent' | undefined, fallback: string): string {
	return value === undefined ? fallback : unit === 'percent' ? `${value / 100}em` : `${value}px`;
}
/** Authored typography is shared by canvas, inline editing, measurement and exported HTML. */
export function applyCanvasTextStyle(element: HTMLElement, style: CanvasTextStyle): void {
	Object.assign(element.style, {
		fontFamily: style.fontFamily ?? 'sans-serif', fontSize: `${style.fontSize ?? 24}px`, fontWeight: String(style.fontWeight ?? 400), fontStyle: style.fontStyle ?? 'normal',
		color: style.fill ?? '#808080', lineHeight: spacing(style.lineHeight, style.lineHeightUnit, 'normal'), letterSpacing: spacing(style.letterSpacing, style.letterSpacingUnit, 'normal'),
		textDecoration: style.textDecoration ?? 'none', textTransform: ({ upper: 'uppercase', lower: 'lowercase', title: 'capitalize', original: 'none', 'small-caps': 'none' } as const)[style.textCase ?? 'original'],
		fontVariantCaps: style.textCase === 'small-caps' ? 'small-caps' : 'normal',
		fontFeatureSettings: Object.entries(style.fontFeatures ?? {}).map(([tag, value]) => `"${tag}" ${value}`).join(', ') || 'normal',
		fontVariationSettings: Object.entries(style.fontVariations ?? {}).map(([tag, value]) => `"${tag}" ${value}`).join(', ') || 'normal',
	});
}
export function renderCanvasText(document: Document, shape: CanvasTextShape, editing = false): HTMLDivElement {
	const root = document.createElement('div');
	root.dataset.artifactCanvasText = '';
	root.style.counterReset = 'list-item';
	applyCanvasTextStyle(root, shape);
	// Decorations propagate to descendants even when a run explicitly clears them.
	root.style.textDecoration = 'none';
	Object.assign(root.style, { margin: '0', padding: '0', border: '0', boxSizing: 'border-box', width: '100%', minHeight: '1em', whiteSpace: 'normal', overflowWrap: 'anywhere', textAlign: shape.textAlign ?? 'left' });
	let start = 0, listNumber = 0;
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
		for (const run of canvasTextSegments(shape, start, start + text.length)) {
			const span = document.createElement('span');
			const style = { ...shape, ...run.style };
			applyCanvasTextStyle(span, style);
			if (style.textLink) {
				span.dataset.canvasTextLink = style.textLink;
				if (!style.textDecoration) span.style.textDecoration = 'underline';
			}
			span.textContent = shape.text.slice(run.start, run.end);
			paragraph.append(span);
		}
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
export function renderCanvasTextFrame(document: Document, shape: CanvasTextShape, editing = false): HTMLDivElement {
	const frame = document.createElement('div');
	Object.assign(frame.style, { display: 'flex', flexDirection: 'column', width: '100%', height: '100%', justifyContent: shape.textVerticalAlign === 'center' ? 'center' : shape.textVerticalAlign === 'bottom' ? 'flex-end' : 'flex-start', overflow: shape.textTruncate && !editing ? 'hidden' : 'visible' });
	const text = renderCanvasText(document, shape, editing); text.style.flexShrink = '0'; frame.append(text);
	return frame;
}
