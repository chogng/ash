import { loadCanvasRenderer, type RenderEngine } from '../canvasRenderer.js';
import { getCanvasVectorContours, loadCanvasVectorGeometry } from '../canvasVectorGeometry.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { flattenCanvasVector } from '../../../common/commands/vectorCommands.js';
import type { CanvasShape } from '../../../common/model/canvasDocument.js';
import type { CanvasPathContour } from '../../../common/model/canvasVector.js';
import type { CanvasTextShape, CanvasTextStyle } from '../../../common/model/canvasText.js';
import { renderCanvasTextFrame } from './canvasTextRendering.js';

interface LocalFontData {
	readonly family: string;
	readonly postscriptName: string;
	blob(): Promise<Blob>;
}
type FontSource = InstanceType<RenderEngine['bindings']['CanvasOutlineFont']>;
interface Face {
	readonly index: number;
	readonly familyName: string;
	readonly postscriptName: string;
	readonly italicAngle: number;
	readonly weight: number;
	readonly unitsPerEm: number;
	readonly underlinePosition: number;
	readonly underlineThickness: number;
	readonly xHeight: number;
	readonly variationAxes: Readonly<Record<string, { min: number; max: number; }>>;
}
interface Font extends Face {
	readonly bytes: ArrayBuffer;
	readonly variations?: Readonly<Record<string, number>>;
}
interface GlyphRun {
	readonly glyphs: readonly { id: number; ink: number; cluster: number; xAdvance: number; xOffset: number; yOffset: number; }[];
	readonly outlines: readonly {
		bounds: readonly [number, number, number, number];
		contours: readonly (readonly (readonly [number, number, number, number, number, number])[])[];
	}[];
}
interface OutlineFont { readonly font: Font; readonly family: string; readonly face: FontFace; }
const importedFonts: OutlineFont[] = [];

function readFonts(bytes: ArrayBuffer, source: FontSource): readonly Font[] {
	try {
		const faces: Face[] = JSON.parse(source.faces());
		return faces.map(font => ({ ...font, bytes }));
	} catch {
		throw new Error(localize('sessions.design.outlineFontFormat', 'Load a TrueType (.ttf) or OpenType (.otf) font for outlines.'));
	}
}

/** Font bytes stay in the renderer; the saved result contains only editable cubic paths. */
export async function importCanvasOutlineFont(file: File): Promise<void> {
	if (file.size > 64 * 1024 * 1024) { throw new Error(localize('sessions.design.outlineFontSize', 'Choose a font file smaller than 64 MB.')); }
	const bytes = await file.arrayBuffer();
	const { bindings } = await loadCanvasRenderer();
	using source = new bindings.CanvasOutlineFont(new Uint8Array(bytes));
	const fonts = readFonts(bytes, source);
	if (importedFonts.length + fonts.length > 32) { throw new Error(localize('sessions.design.outlineFontLimit', 'Too many outline fonts are loaded. Reopen the app to clear the font cache.')); }
	const fontFaces: FontFace[] = [];
	for (const font of fonts) {
		const weight = font.variationAxes.wght;
		const face = new FontFace(font.familyName, bytes, { style: font.italicAngle ? 'italic' : 'normal', weight: weight ? `${weight.min} ${weight.max}` : String(font.weight) });
		await face.load(); fontFaces.push(face);
	}
	for (const face of fontFaces) { mainWindow.document.fonts.add(face); }
	for (const [i, font] of fonts.entries()) { const old = importedFonts.findIndex(item => item.font.postscriptName === font.postscriptName); if (old >= 0) { mainWindow.document.fonts.delete(importedFonts[old].face); importedFonts.splice(old, 1); } importedFonts.push({ font, family: font.familyName, face: fontFaces[i] }); }
}
class OutlineFonts {
	private readonly loaded = new Map<string, Promise<readonly Font[]>>();
	private readonly resolved = new Map<string, Font>();
	private readonly variations = new Map<string, Font>();
	private readonly sources = new Map<ArrayBuffer, FontSource>();
	constructor(private readonly available: readonly LocalFontData[], private readonly document: Document, private readonly engine: RenderEngine) { }

	[Symbol.dispose](): void {
		for (const source of this.sources.values()) source.free();
		this.sources.clear();
	}

	private source(bytes: ArrayBuffer): FontSource {
		let source = this.sources.get(bytes);
		if (!source) {
			source = new this.engine.bindings.CanvasOutlineFont(new Uint8Array(bytes));
			this.sources.set(bytes, source);
		}
		return source;
	}

	public async resolve(style: CanvasTextStyle, text: string): Promise<Font> {
		const family = style.fontFamily ?? 'sans-serif', weight = style.fontWeight ?? 400, italic = style.fontStyle === 'italic';
		const key = JSON.stringify([family, weight, italic, style.fontVariations, text]);
		const cached = this.resolved.get(key); if (cached) { return cached; }
		const names = family.split(',').map(name => name.trim().replace(/^["']|["']$/gu, '').toLowerCase());
		const candidates = [...new Set([...importedFonts.map(item => item.family), ...this.available.map(item => item.family)])];
		candidates.sort((a, b) => {
			const rank = (name: string) => names.includes(name.toLowerCase()) ? names.indexOf(name.toLowerCase()) : /^(Arial|Helvetica|Times New Roman|Courier New|Liberation Sans|Noto Sans)$/u.test(name) ? 50 : 100;
			return rank(a) - rank(b);
		});
		for (const candidate of candidates) {
			if (names[0] !== candidate.toLowerCase() && !this.matches(family, candidate, style, text)) { continue; }
			const local = this.available.filter(item => item.family === candidate);
			const fonts = [...importedFonts.filter(item => item.family === candidate).map(item => item.font)];
			for (const source of local) {
				let loading = this.loaded.get(source.postscriptName);
				if (!loading) { loading = source.blob().then(blob => blob.arrayBuffer()).then(bytes => readFonts(bytes, this.source(bytes))); this.loaded.set(source.postscriptName, loading); }
				try { fonts.push(...(await loading).filter(font => font.postscriptName === source.postscriptName || font.familyName === source.family)); } catch { /* Another installed face can supply the requested style. */ }
			}
			for (let font of fonts) {
				if (!!font.italicAngle !== italic && !(font.variationAxes.ital || font.variationAxes.slnt)) { continue; }
				if (!font.variationAxes.wght && font.weight !== weight) { continue; }
				if (!this.source(font.bytes).covers(font.index, text)) { continue; }
				const axes: Record<string, number> = { ...(font.variationAxes.wght ? { wght: weight } : {}), ...(font.variationAxes.ital ? { ital: italic ? 1 : 0 } : {}), ...(font.variationAxes.slnt && italic ? { slnt: -12 } : {}), ...(font.variationAxes.opsz ? { opsz: style.fontSize ?? 24 } : {}), ...style.fontVariations };
				for (const tag of Object.keys(axes)) { const axis = font.variationAxes[tag]; if (axis) { axes[tag] = Math.max(axis.min, Math.min(axis.max, axes[tag])); } }
				if (Object.keys(axes).length) {
					const variationKey = JSON.stringify([font.postscriptName, axes]);
					let variation = this.variations.get(variationKey);
					if (!variation) {
						variation = { ...font, variations: axes };
						this.variations.set(variationKey, variation);
					}
					font = variation;
				}
				this.resolved.set(key, font); return font;
			}
		}
		throw new Error(localize('sessions.design.outlineMissingFont', 'The exact font for “{0}” ({1}, {2}) is unavailable. Allow local font access or load the matching font file, then try again.', text.slice(0, 20), family, weight));
	}
	public shape(font: Font, text: string, features: Readonly<Record<string, number>>, direction: 'ltr' | 'rtl'): GlyphRun {
		const options = JSON.stringify({ features, variations: font.variations });
		return JSON.parse(this.source(font.bytes).shape(font.index, text, direction === 'rtl', options));
	}

	private matches(requested: string, candidate: string, style: CanvasTextStyle, text: string): boolean {
		const canvas = this.document.createElement('canvas'); canvas.width = 512; canvas.height = 80;
		const context = canvas.getContext('2d', { willReadFrequently: true })!;
		const sample = text.trim() || 'Ag';
		const raster = (family: string) => { context.clearRect(0, 0, 512, 80); context.font = `${style.fontStyle ?? 'normal'} ${style.fontWeight ?? 400} 32px ${family}`; context.fillText(sample, 4, 50); return context.getImageData(0, 0, 512, 80).data; };
		const a = raster(requested), width = context.measureText(sample).width, b = raster(`"${candidate.replaceAll('"', '\\"')}"`);
		if (Math.abs(width - context.measureText(sample).width) > .001) { return false; }
		return a.every((value, i) => value === b[i]);
	}
}

interface TextPiece { readonly text: string; readonly start: number; readonly end: number; readonly rect: DOMRect; readonly font: Font; readonly direction: 'ltr' | 'rtl'; }

/** DOM ranges supply line placement. The renderer returns positioned glyphs and normalized cubic contours. */
export async function outlineCanvasText(shape: CanvasTextShape, splitGlyphs: boolean): Promise<CanvasShape> {
	const document = mainWindow.document;
	const query = (mainWindow as Window & { queryLocalFonts?: () => Promise<readonly LocalFontData[]>; }).queryLocalFonts;
	let available: readonly LocalFontData[] = [];
	if (query && !importedFonts.length) { try { available = await query.call(mainWindow); } catch { /* Imported fonts still work when permission is denied. */ } }
	using fonts = new OutlineFonts(available, document, await loadCanvasRenderer());
	// Match the fixed line breaks and metrics of the visible SVG text.
	const frame = renderCanvasTextFrame(document, shape, false, true);
	Object.assign(frame.style, { position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden', pointerEvents: 'none', width: `${shape.width}px`, height: `${shape.height}px` });
	frame.setAttribute('aria-hidden', 'true'); document.body.append(frame);
	try {
		await document.fonts.ready;
		materializeOutlineText(frame, shape);
		const origin = frame.getBoundingClientRect(), paths: CanvasShape[] = [];
		let runStart = 0;
		for (const paragraph of frame.querySelectorAll<HTMLElement>('[data-text-paragraph]')) {
			for (const span of paragraph.querySelectorAll('span')) {
				const node = span.firstChild; if (!node || !node.textContent) { continue; }
				const style = getComputedStyle(span), text = node.textContent;
				const authored: CanvasTextStyle = { fontFamily: style.fontFamily, fontSize: parseFloat(style.fontSize), fontWeight: Number(style.fontWeight), fontStyle: style.fontStyle === 'italic' ? 'italic' : 'normal', fontVariations: { ...shape.fontVariations }, fontFeatures: { ...shape.fontFeatures } };
				for (const run of span.hasAttribute('data-outline-marker') ? [] : shape.textRuns ?? []) { if (runStart >= run.start && runStart < run.end) { Object.assign(authored, run.style); } }
				const pieces: TextPiece[] = [];
				const wordStarts = new Set([...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)].filter(segment => segment.isWordLike).map(segment => segment.index));
				for (const segment of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
					const range = document.createRange(); range.setStart(node, segment.index); range.setEnd(node, segment.index + segment.segment.length);
					const rect = range.getBoundingClientRect();
					if (shape.textTruncate && (rect.top >= origin.bottom || rect.bottom <= origin.top)) { continue; }
					const transformed = style.textTransform === 'uppercase' ? segment.segment.toLocaleUpperCase() : style.textTransform === 'lowercase' ? segment.segment.toLocaleLowerCase() : style.textTransform === 'capitalize' && wordStarts.has(segment.index) ? segment.segment.toLocaleUpperCase() : segment.segment;
					const font = await fonts.resolve(authored, transformed);
					pieces.push({ text: transformed, start: segment.index, end: segment.index + segment.segment.length, rect, font, direction: /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(transformed) ? 'rtl' : 'ltr' });
				}
				// Neutral punctuation and digits follow their browser bidi run, including mirrored brackets.
				for (let i = 0; i < pieces.length; i++) {
					if (/\p{Letter}/u.test(pieces[i].text)) { continue; }
					const next = pieces[i + 1], previous = pieces[i - 1];
					const direction = next && Math.abs(next.rect.top - pieces[i].rect.top) < .5 ? next.rect.left < pieces[i].rect.left ? 'rtl' : 'ltr' : previous && Math.abs(previous.rect.top - pieces[i].rect.top) < .5 ? previous.rect.left > pieces[i].rect.left ? 'rtl' : 'ltr' : pieces[i].direction;
					pieces[i] = { ...pieces[i], direction };
				}
				for (let i = 0; i < pieces.length;) {
					const first = pieces[i], group = [first]; i++;
					while (i < pieces.length && pieces[i].font === first.font && pieces[i].direction === first.direction && Math.abs(pieces[i].rect.top - first.rect.top) < .5 && pieces[i].start === group.at(-1)!.end && !/\s/u.test(pieces[i].text) && !/\s/u.test(group.at(-1)!.text)) { group.push(pieces[i++]); }
					const value = group.map(piece => piece.text).join(''), font = first.font, size = authored.fontSize!, scale = size / font.unitsPerEm;
					const spacing = style.letterSpacing === 'normal' ? 0 : parseFloat(style.letterSpacing);
					const features = { ...(spacing ? { liga: 0, clig: 0 } : {}), ...authored.fontFeatures, ...(style.fontVariantCaps === 'small-caps' ? { smcp: 1 } : {}) };
					const run = fonts.shape(font, value, features, first.direction);
					const canvas = document.createElement('canvas'), context = canvas.getContext('2d')!; context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
					const metrics = context.measureText(value), baseline = first.rect.top - origin.top + metrics.fontBoundingBoxAscent;
					let x = Math.min(...group.map(piece => piece.rect.left)) - origin.left;
					const offsets = [...new Set([...run.glyphs.map(glyph => glyph.cluster), value.length])].sort((a, b) => a - b);
					const ends = new Map(offsets.map((offset, i) => [offset, offsets[i + 1]]));
					for (const [index, glyph] of run.glyphs.entries()) {
						const tracking = glyph.cluster !== run.glyphs[index + 1]?.cluster ? spacing : 0;
						const name = value.slice(glyph.cluster, ends.get(glyph.cluster));
						const left = x + glyph.xOffset * scale;
						x += glyph.xAdvance * scale + tracking;
						if (/^\s+$/u.test(name)) continue;
						if (!glyph.id) throw new Error(localize('sessions.design.outlineMissingGlyph', 'This font cannot outline one or more characters.'));
						const ink = run.outlines[glyph.ink];
						if (!ink.contours.length) {
							if (/^[\s\u200c\u200d\ufe00-\ufe0f]*$/u.test(name)) continue;
							throw new Error(localize('sessions.design.outlineBitmapGlyph', 'This glyph has no vector outline. Bitmap-only color fonts cannot be converted to paths.'));
						}
						const [minX, maxY, w, h] = ink.bounds;
						const contours: CanvasPathContour[] = ink.contours.map(nodes => ({
							closed: true,
							nodes: nodes.map(([x, y, ax, ay, bx, by]) => ({ x, y, incoming: { x: ax, y: ay }, outgoing: { x: bx, y: by } })),
						}));
						paths.push({
							...flattenCanvasVector(shape, contours), id: generateUuid(), name, fill: cssColor(style.color),
							x: left + minX * scale, y: baseline - glyph.yOffset * scale - maxY * scale,
							width: Math.max(.001, w * scale), height: Math.max(.001, h * scale), rotation: 0,
							opacity: undefined, effects: undefined, motion: undefined, interactions: undefined,
							constraints: undefined, sizing: undefined, sizeLimits: undefined, gridCell: undefined,
							layoutPositioning: undefined, bindings: undefined, styleBindings: undefined,
						});
					}
					const width = Math.max(...group.map(piece => piece.rect.right)) - Math.min(...group.map(piece => piece.rect.left));
					const left = Math.min(...group.map(piece => piece.rect.left)) - origin.left;
					for (const decoration of ['underline', 'line-through']) {
						if (!style.textDecorationLine.includes(decoration)) { continue; }
						const y = baseline - (decoration === 'underline' ? font.underlinePosition : font.xHeight / 2) * scale, height = Math.max(.5, font.underlineThickness * scale);
						const nodes = [[left, y], [left + width, y], [left + width, y + height], [left, y + height]].map(([x, y]) => { const point = { x: x / shape.width, y: y / shape.height }; return { ...point, incoming: point, outgoing: point }; });
						paths.push({ ...flattenCanvasVector(shape, [{ closed: true, nodes }]), id: generateUuid(), x: 0, y: 0, rotation: 0, fill: cssColor(style.color), opacity: undefined, effects: undefined, motion: undefined, interactions: undefined, bindings: undefined, styleBindings: undefined });
					}
				}
				if (!span.hasAttribute('data-outline-marker')) { runStart += text.length; }
			}
			runStart++;
		}
		if (shape.textTruncate) {
			await loadCanvasVectorGeometry();
			for (let i = paths.length - 1; i >= 0; i--) {
				const path = paths[i];
				const contours = getCanvasVectorContours(path, false, { x: -path.x, y: -path.y, width: shape.width, height: shape.height });
				if (contours.length) { paths[i] = flattenCanvasVector(path, contours); } else { paths.splice(i, 1); }
			}
		}
		if (!paths.length) { throw new Error(localize('sessions.design.outlineEmptyText', 'This text has no visible glyph outlines.')); }
		if (!splitGlyphs) {
			const fill = paths[0].fill;
			const contours = paths.flatMap(path => path.kind === 'path' ? [{ nodes: path.nodes, closed: path.closed }, ...(path.subpaths ?? [])].map(contour => {
				const point = (point: { x: number; y: number; }) => ({ x: (path.x + point.x * path.width) / shape.width, y: (path.y + point.y * path.height) / shape.height });
				return { ...contour, nodes: contour.nodes.map(node => ({ ...point(node), incoming: point(node.incoming), outgoing: point(node.outgoing) })), ...(path.fill !== fill ? { fill: path.fill } : {}) };
			}) : []);
			if (contours.length > 1001 || contours.reduce((sum, contour) => sum + contour.nodes.length, 0) > 10000) { throw new Error(localize('sessions.design.outlineTooComplex', 'This text exceeds the single-path point limit. Use Outline stroke to keep separate glyph layers.')); }
			return stripTextBindings({ ...flattenCanvasVector(shape, contours), fill });
		}
		const geometry = stripTextBindings(flattenCanvasVector(shape, [{ nodes: [], closed: false }]));
		const { nodes: _nodes, closed: _closed, subpaths: _subpaths, strokeWidth: _strokeWidth, fillRule: _fillRule, kind: _kind, ...common } = geometry;
		return { ...common, kind: 'group', contentWidth: shape.width, contentHeight: shape.height, children: paths };
	} finally { frame.remove(); }
}
/** CSS markers and ellipsis are painted content, not text nodes. Materialize them only in the off-screen clone. */
function materializeOutlineText(frame: HTMLElement, shape: CanvasTextShape): void {
	const document = frame.ownerDocument, root = frame.querySelector<HTMLElement>('[data-artifact-canvas-text]')!;
	for (const [index, paragraph] of [...frame.querySelectorAll<HTMLElement>('[data-text-paragraph]')].entries()) {
		const style = getComputedStyle(paragraph);
		if (style.display !== 'list-item') { continue; }
		const first = paragraph.querySelector('span')?.firstChild;
		const range = document.createRange(); if (first) { range.setStart(first, 0); range.setEnd(first, Math.min(1, first.textContent?.length ?? 0)); }
		const before = first ? range.getBoundingClientRect().left : 0;
		const marker = document.createElement('span'); marker.dataset.outlineMarker = '';
		marker.textContent = style.listStyleType === 'decimal' ? `${index + 1}. ` : '• ';
		paragraph.style.display = 'block'; paragraph.prepend(marker);
		if (first) { marker.style.marginInlineEnd = `${before - range.getBoundingClientRect().left}px`; }
	}
	if (!shape.textTruncate) { return; }
	const align = frame.style.justifyContent; frame.style.justifyContent = 'flex-start';
	root.style.display = 'block'; root.style.webkitLineClamp = ''; root.style.overflow = 'visible';
	const lineHeight = shape.lineHeight === undefined ? shape.fontSize * 1.2 : shape.lineHeightUnit === 'percent' ? shape.fontSize * shape.lineHeight / 100 : shape.lineHeight;
	const maxLines = shape.maxLines ?? Math.max(1, Math.floor(shape.height / Math.max(.001, lineHeight)));
	const characters: { node: Text; start: number; end: number; top: number; }[] = [];
	for (const span of root.querySelectorAll('span')) {
		const node = span.firstChild as Text | null; if (!node) { continue; }
		const style = getComputedStyle(span), context = document.createElement('canvas').getContext('2d')!; context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
		for (const segment of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(node.data)) {
			const range = document.createRange(); range.setStart(node, segment.index); range.setEnd(node, segment.index + segment.segment.length);
			characters.push({ node, start: segment.index, end: segment.index + segment.segment.length, top: range.getBoundingClientRect().top + context.measureText(segment.segment).fontBoundingBoxAscent });
		}
	}
	const lines = [...new Set(characters.map(char => Math.round(char.top)))].sort((a, b) => a - b);
	if (lines.length > maxLines) {
		const lastTop = lines[maxLines - 1], visible = characters.filter(char => Math.round(char.top) <= lastTop);
		const last = visible.at(-1);
		if (last) {
			last.node.data = last.node.data.slice(0, last.end);
			const spans = [...root.querySelectorAll('span')], lastSpan = last.node.parentElement!, lastIndex = spans.indexOf(lastSpan);
			for (const span of spans.slice(lastIndex + 1)) { span.remove(); }
			const paragraphs = [...root.querySelectorAll('[data-text-paragraph]')], paragraph = lastSpan.closest('[data-text-paragraph]')!;
			for (const item of paragraphs.slice(paragraphs.indexOf(paragraph) + 1)) { item.remove(); }
			// Remove whole graphemes until the ellipsis stays on the last visible line.
			let content = last.node.data;
			while (true) {
				last.node.data = content + '…';
				const range = document.createRange(); range.setStart(last.node, content.length); range.setEnd(last.node, last.node.length);
				const style = getComputedStyle(lastSpan), context = document.createElement('canvas').getContext('2d')!; context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
				if (Math.round(range.getBoundingClientRect().top + context.measureText('…').fontBoundingBoxAscent) <= lastTop || !content) { break; }
				const segments = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(content)]; content = content.slice(0, segments.at(-1)!.index);
			}
		}
	}
	frame.style.justifyContent = align;
}
function stripTextBindings(path: Extract<CanvasShape, { kind: 'path'; }>): typeof path {
	return { ...path, bindings: path.bindings ? Object.fromEntries(Object.entries(path.bindings).filter(([key]) => ['fill', 'opacity', 'visible', 'width', 'height'].includes(key))) : undefined, styleBindings: path.styleBindings ? Object.fromEntries(Object.entries(path.styleBindings).filter(([key]) => key !== 'text')) : undefined };
}
function cssColor(color: string): string {
	const values = color.match(/[\d.]+/gu)?.map(Number) ?? [128, 128, 128];
	return '#' + values.slice(0, 3).map(value => Math.round(value).toString(16).padStart(2, '0')).join('') + (values[3] !== undefined && values[3] < 1 ? Math.round(values[3] * 255).toString(16).padStart(2, '0') : '');
}
