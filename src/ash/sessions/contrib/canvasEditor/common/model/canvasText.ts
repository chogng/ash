import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { canvasInput, canvasRuntime } from '../engine/canvasRuntime.js';
import { canvasLinkAction } from './canvasInteractions.js';
import { localize } from '../../../../../nls.js';
import { isRecord } from '../../../../../base/common/types.js';
import type { CanvasShape } from './canvasDocument.js';

/** Offsets use UTF-16, matching DOM Selection and JavaScript strings. Ranges never overlap. */
export interface CanvasTextRun {
	readonly start: number;
	readonly end: number;
	readonly style: CanvasTextStyle;
	readonly styleId?: string;
	readonly overrides?: readonly (keyof CanvasTextStyle)[];
}
export interface CanvasTextStyle {
	readonly fontFamily?: string;
	readonly fontSize?: number;
	readonly fontWeight?: number;
	readonly fontStyle?: 'normal' | 'italic';
	readonly fill?: string;
	readonly lineHeight?: number;
	readonly lineHeightUnit?: 'px' | 'percent';
	readonly letterSpacing?: number;
	readonly letterSpacingUnit?: 'px' | 'percent';
	readonly textDecoration?: 'none' | 'underline' | 'line-through' | 'underline line-through';
	readonly textLink?: string;
	readonly textCase?: 'original' | 'upper' | 'lower' | 'title' | 'small-caps';
	readonly textAlign?: 'left' | 'center' | 'right' | 'justify';
	readonly textWrap?: 'auto' | 'balance' | 'pretty';
	readonly textTrim?: 'none' | 'cap-height';
	readonly textDirection?: 'auto' | 'ltr' | 'rtl';
	readonly paragraphSpacing?: number;
	readonly paragraphIndent?: number;
	readonly listType?: 'none' | 'bullet' | 'number';
	readonly fontFeatures?: Readonly<Record<string, number>>;
	readonly fontVariations?: Readonly<Record<string, number>>;
}
export interface CanvasTextProperties extends CanvasTextStyle {
	readonly textRuns?: readonly CanvasTextRun[];
	/** Missing in older files: preserve their fixed box. */
	readonly textAutoResize?: 'width' | 'height' | 'none';
	readonly textVerticalAlign?: 'top' | 'center' | 'bottom';
	readonly textTruncate?: boolean;
	readonly maxLines?: number;
}
export type CanvasTextShape = Extract<CanvasShape, { kind: 'text'; }>;
export interface CanvasTextMeasurer {
	(shape: CanvasTextShape, width: number | undefined): { width: number; height: number; };
	/** Measure the initial unconstrained requests together when the host supports batching. */
	batch?(shapes: readonly CanvasTextShape[]): ReadonlyMap<CanvasTextShape, { width: number; height: number; }>;
}
export const canvasTextStyleKeys = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fill', 'lineHeight', 'lineHeightUnit', 'letterSpacing', 'letterSpacingUnit', 'textDecoration', 'textLink', 'textCase', 'textAlign', 'textDirection', 'textWrap', 'textTrim', 'paragraphSpacing', 'paragraphIndent', 'listType', 'fontFeatures', 'fontVariations'] as const;
export const canvasTextKeys = [...canvasTextStyleKeys, 'textRuns', 'textAutoResize', 'textVerticalAlign', 'textTruncate', 'maxLines'] as const;
function invalid(): never { throw new TypeError(localize('sessions.design.invalidText', 'Invalid design text')); }

function checkLink(style: CanvasTextStyle): void {
	if (style.textLink !== undefined && !canvasLinkAction(style.textLink)) invalid();
}

export function parseCanvasTextStyle(value: unknown): CanvasTextStyle {
	if (!isRecord(value) || !canvasRuntime().validCanvasRecord('style', JSON.stringify(value))) invalid();
	const style = { ...value } as CanvasTextStyle;
	checkLink(style);
	return style;
}

const checkedText = new Set<string>();
export function parseCanvasTextProperties(value: Record<string, unknown>): CanvasTextProperties {
	const properties: Record<string, unknown> = {};
	for (const key of Object.keys(value)) {
		if ((canvasTextKeys as readonly string[]).includes(key)) properties[key] = value[key];
	}
	const result = properties as CanvasTextProperties;
	const runs = result.textRuns;
	const runsText = runs === undefined ? undefined : value.text;
	if (runs !== undefined && typeof runsText !== 'string') invalid();
	const text = typeof runsText === 'string' && !/[\u{10000}-\u{10ffff}]/u.test(runsText) ? runsText.length : runsText;
	const input = JSON.stringify({ properties, text });
	if (!checkedText.has(input)) {
		const schema = runs === undefined ? input : JSON.stringify({ properties, text, fields: canvasTextStyleKeys });
		if (!canvasRuntime().validCanvasRecord('text', schema)) invalid();
		if (runs) for (const run of runs) checkLink(run.style);
		if (typeof text !== 'string' && input.length <= 1024) {
			if (checkedText.size >= 32) checkedText.clear();
			checkedText.add(input);
		}
	}
	return result;
}

const runOffsets = new WeakCachedFunction((runs: readonly CanvasTextRun[]) => {
	const rows = new Uint32Array(runs.length * 2);
	for (let i = 0; i < runs.length; i++) {
		rows[i * 2] = runs[i].start;
		rows[i * 2 + 1] = runs[i].end;
	}
	return rows;
});

export function canvasTextSegments(shape: CanvasTextShape, start = 0, end = shape.text.length): CanvasTextRun[] {
	if (!shape.textRuns?.length) return start < end ? [{ start, end, style: {} }] : [];
	const rows = canvasRuntime().textSegments(runOffsets.get(shape.textRuns), start, end);
	const result: CanvasTextRun[] = [];
	for (let i = 0; i < rows.length; i += 3) {
		const run = shape.textRuns[rows[i + 2] - 1];
		result.push({ ...(run ?? { style: {} }), start: rows[i], end: rows[i + 1] });
	}
	return result;
}

export function canvasTextStyleAt(shape: CanvasTextShape, offset: number): CanvasTextStyle {
	return { ...Object.fromEntries(canvasTextStyleKeys.filter(key => shape[key] !== undefined).map(key => [key, shape[key]])), ...shape.textRuns?.find(run => run.start <= offset && offset < run.end)?.style };
}

/** The inspector and floating toolbar read the same selection, even while a popup has focus. */
export function canvasSelectionStyles(shape: CanvasTextShape, range?: { start: number; end: number; }, typingStyle?: CanvasTextStyle): (CanvasTextStyle & { styleId?: string; })[] {
	const segments = range && range.start === range.end ? [] : canvasTextSegments(shape, range?.start, range?.end);
	return segments.length ? segments.map(run => ({ ...shape, ...run.style, styleId: run.styleId })) : [{ ...canvasTextStyleAt(shape, Math.max(0, (range?.start ?? 0) - 1)), ...typingStyle }];
}

export type CanvasTextToggle = 'bold' | 'italic' | 'underline' | 'strikethrough';

export function hasCanvasTextFormat(style: CanvasTextStyle, format: CanvasTextToggle): boolean {
	return canvasRuntime().textActive(format, style.fontWeight ?? 400, style.fontStyle ?? '', style.textDecoration, !!style.textLink);
}

// Never send layer strings or unrelated document data with a style operation.
function metrics({ fontSize, fontWeight, fontStyle, lineHeight, lineHeightUnit, letterSpacing, letterSpacingUnit, paragraphSpacing, paragraphIndent, textDecoration, textLink }: CanvasTextStyle) {
	return { fontSize, fontWeight, fontStyle, lineHeight, lineHeightUnit, letterSpacing, letterSpacingUnit, paragraphSpacing, paragraphIndent, textDecoration, textLink };
}

export function canvasTextFormatPatch(style: CanvasTextStyle, format: CanvasTextToggle, enable: boolean): CanvasTextStyle {
	return JSON.parse(canvasRuntime().textToggle(canvasInput(metrics(style)), format, enable));
}

export function styleCanvasTextLayer(shape: CanvasTextShape, style: CanvasTextStyle): CanvasTextShape {
	const input = canvasInput({ base: metrics(shape), runs: shape.textRuns, patch: textPatch(style) });
	return { ...shape, ...style, ...JSON.parse(canvasRuntime().textLayer(input)) };
}
// Undefined fields in a formatting patch remove an explicit style.
function textPatch(style: CanvasTextStyle) {
	return Object.fromEntries(Object.entries(style).map(([name, value]) => [name, value ?? null]));
}

export function formatCanvasText(shape: CanvasTextShape, start: number, end: number, style: CanvasTextStyle | CanvasTextToggle, styleId?: string): CanvasTextShape {
	if (start === end) return shape;
	const action = typeof style === 'string' ? { toggle: style } : { patch: textPatch(style), styleId };
	const input = canvasInput({ base: metrics(shape), runs: shape.textRuns, ...action });
	return { ...shape, textRuns: JSON.parse(canvasRuntime().editTextRuns(shape.text.length, start, end, end, input)) };
}

export function replaceCanvasText(shape: CanvasTextShape, start: number, end: number, text: string, style?: CanvasTextStyle, inserted?: readonly CanvasTextRun[]): CanvasTextShape {
	const input = canvasInput({ runs: shape.textRuns, style: style && textPatch(style), inserted });
	const textRuns = JSON.parse(canvasRuntime().editTextRuns(shape.text.length, start, end, start + text.length, input));
	return { ...shape, text: shape.text.slice(0, start) + text + shape.text.slice(end), textRuns };
}

export function canvasTextReplacement(previous: string, text: string): { start: number; end: number; text: string; } {
	const [start, end, nextEnd] = canvasRuntime().textReplacement(previous, text);
	return { start, end, text: text.slice(start, nextEnd) };
}

/** External full-string edits (properties and variables) preserve styles outside the changed span. */
export function updateCanvasText(shape: CanvasTextShape, text: string): CanvasTextShape {
	const textRuns: CanvasTextRun[] = shape.textRuns?.length ? JSON.parse(canvasRuntime().replaceTextRuns(shape.text, text, canvasInput(shape.textRuns))) : [];
	return { ...shape, text, textRuns };
}

/** Ungrouping bakes the group's uniform scale into all authored text distances. */
export function scaleCanvasText(shape: CanvasTextShape, scale: number): CanvasTextShape {
	const input = canvasInput({ base: metrics(shape), runs: shape.textRuns, scale });
	return { ...shape, ...JSON.parse(canvasRuntime().textLayer(input)) };
}
