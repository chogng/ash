import { canvasInput, canvasRuntime } from '../engine/canvasRuntime.js';
import { isFiniteNumber } from '../../../../../base/common/numbers.js';
import { structuralEquals } from '../../../../../base/common/equals.js';
import { isCanvasColor } from './canvasPaint.js';
import { canvasLinkAction } from './canvasInteractions.js';
import { localize } from '../../../../../nls.js';
import { isRecord } from '../../../../../base/common/types.js';
import { isUUID } from '../../../../../base/common/uuid.js';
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
const choices: Partial<Record<keyof CanvasTextProperties, readonly string[]>> = {
	textWrap: ['auto', 'balance', 'pretty'], textTrim: ['none', 'cap-height'],
	fontStyle: ['normal', 'italic'], lineHeightUnit: ['px', 'percent'], letterSpacingUnit: ['px', 'percent'],
	textDecoration: ['none', 'underline', 'line-through', 'underline line-through'], textCase: ['original', 'upper', 'lower', 'title', 'small-caps'],
	textAlign: ['left', 'center', 'right', 'justify'], textDirection: ['auto', 'ltr', 'rtl'], listType: ['none', 'bullet', 'number'],
	textAutoResize: ['width', 'height', 'none'], textVerticalAlign: ['top', 'center', 'bottom'],
};
function invalid(): never { throw new TypeError(localize('sessions.design.invalidText', 'Invalid design text')); }
function boundary(text: string, index: number): boolean { return !(index > 0 && index < text.length && /[\uD800-\uDBFF]/u.test(text[index - 1]) && /[\uDC00-\uDFFF]/u.test(text[index])); }

function isCanvasTextLink(value: unknown): value is string {
	return typeof value === 'string' && !!canvasLinkAction(value);
}

/** Used at file, clipboard and typed-property input boundaries. No arbitrary CSS is accepted. */
export function parseCanvasTextStyle(value: unknown): CanvasTextStyle {
	if (!isRecord(value) || Object.keys(value).some(key => !(canvasTextStyleKeys as readonly string[]).includes(key))) { invalid(); }
	for (const [key, item] of Object.entries(value)) {
		if (item === undefined) { continue; }
		if (choices[key as keyof CanvasTextProperties]) { if (!choices[key as keyof CanvasTextProperties]!.includes(item as string)) { invalid(); } }
		else if (key === 'fontFamily') { if (typeof item !== 'string' || !item.trim() || item.length > 256 || /[\u0000-\u001f]/u.test(item)) { invalid(); } }
		else if (key === 'fill') { if (!isCanvasColor(item)) { invalid(); } }
		else if (key === 'textLink') { if (!isCanvasTextLink(item)) { invalid(); } }
		else if (key === 'fontFeatures' || key === 'fontVariations') {
			if (!isRecord(item) || Object.keys(item).length > 64 || Object.entries(item).some(([tag, number]) => !/^[a-z\d]{4}$/iu.test(tag) || !isFiniteNumber(number) || (key === 'fontFeatures' && (!Number.isInteger(number) || number < 0)))) { invalid(); }
		} else if (!isFiniteNumber(item) || (['fontSize', 'fontWeight'].includes(key) && item <= 0) || (key === 'fontWeight' && item > 1000) || (['lineHeight', 'paragraphSpacing'].includes(key) && item < 0)) { invalid(); }
	}
	return { ...value } as CanvasTextStyle;
}
export function parseCanvasTextProperties(value: Record<string, unknown>): CanvasTextProperties {
	// Links belong to character runs. A layer default would make removing part of a link impossible.
	if (value.textLink !== undefined) invalid();
	const style = parseCanvasTextStyle(Object.fromEntries(Object.entries(value).filter(([key]) => (canvasTextStyleKeys as readonly string[]).includes(key))));
	for (const key of ['textAutoResize', 'textVerticalAlign'] as const) { if (value[key] !== undefined && !choices[key]!.includes(value[key] as string)) { invalid(); } }
	if (value.textTruncate !== undefined && typeof value.textTruncate !== 'boolean') { invalid(); }
	if (value.maxLines !== undefined && (typeof value.maxLines !== 'number' || !Number.isInteger(value.maxLines) || value.maxLines < 1 || value.maxLines > 10000)) { invalid(); }
	let end = 0;
	if (value.textRuns !== undefined) {
		if (!Array.isArray(value.textRuns) || value.textRuns.length > 10000 || typeof value.text !== 'string') { invalid(); }
		for (const run of value.textRuns) {
			if (!isRecord(run) || Object.keys(run).some(key => !['start', 'end', 'style', 'styleId', 'overrides'].includes(key)) || !Number.isInteger(run.start) || !Number.isInteger(run.end) || (run.start as number) < end || (run.end as number) <= (run.start as number) || (run.end as number) > value.text.length || !boundary(value.text, run.start as number) || !boundary(value.text, run.end as number)) { invalid(); }
			parseCanvasTextStyle(run.style);
			if (run.styleId !== undefined && (typeof run.styleId !== 'string' || !isUUID(run.styleId))) { invalid(); }
			if (run.overrides !== undefined && (!run.styleId || !Array.isArray(run.overrides) || run.overrides.some(key => !(canvasTextStyleKeys as readonly unknown[]).includes(key)))) { invalid(); }
			end = run.end as number;
		}
	}
	return { ...style, ...Object.fromEntries(Object.entries(value).filter(([key]) => (canvasTextKeys as readonly string[]).includes(key))) } as CanvasTextProperties;
}

export function canvasTextSegments(shape: CanvasTextShape, start = 0, end = shape.text.length): CanvasTextRun[] {
	const result: CanvasTextRun[] = [];
	let cursor = start;
	for (const run of shape.textRuns ?? []) {
		if (run.end <= start || run.start >= end) { continue; }
		if (run.start > cursor) { result.push({ start: cursor, end: Math.min(end, run.start), style: {} }); }
		result.push({ ...run, start: Math.max(start, run.start), end: Math.min(end, run.end) });
		cursor = Math.min(end, run.end);
	}
	if (cursor < end) { result.push({ start: cursor, end, style: {} }); }
	return result;
}
function mergeRuns(runs: readonly CanvasTextRun[]): CanvasTextRun[] {
	const result: CanvasTextRun[] = [];
	for (const input of runs) {
		const run = { ...input, style: Object.fromEntries(Object.entries(input.style).filter(([, value]) => value !== undefined)) };
		if (run.end <= run.start || (!run.styleId && !Object.keys(run.style).length)) { continue; }
		const previous = result.at(-1);
		if (previous?.end === run.start && previous.styleId === run.styleId && canvasTextStyleKeys.every(key => structuralEquals(previous.style[key], run.style[key])) && canvasTextStyleKeys.every(key => !!previous.overrides?.includes(key) === !!run.overrides?.includes(key))) { result[result.length - 1] = { ...previous, end: run.end }; }
		else { result.push(run); }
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
	switch (format) {
		case 'bold': return (style.fontWeight ?? 400) >= 600;
		case 'italic': return style.fontStyle === 'italic';
		case 'underline': return style.textDecoration?.includes('underline') ?? !!style.textLink;
		case 'strikethrough': return !!style.textDecoration?.includes('line-through');
	}
}

export function canvasTextFormatPatch(style: CanvasTextStyle, format: CanvasTextToggle, enable: boolean): CanvasTextStyle {
	if (format === 'bold') return { fontWeight: enable ? 700 : 400 };
	if (format === 'italic') return { fontStyle: enable ? 'italic' : 'normal' };
	const underline = format === 'underline' ? enable : hasCanvasTextFormat(style, 'underline');
	const strike = format === 'strikethrough' ? enable : hasCanvasTextFormat(style, 'strikethrough');
	return { textDecoration: underline ? strike ? 'underline line-through' : 'underline' : strike ? 'line-through' : 'none' };
}

export function styleCanvasTextLayer(shape: CanvasTextShape, style: CanvasTextStyle): CanvasTextShape {
	return {
		...shape, ...convertCanvasTextUnits(shape, style),
		textRuns: shape.textRuns?.map(run => ({
			...run, style: { ...run.style, ...convertCanvasTextUnits({ ...shape, ...run.style }, style) },
			...(run.styleId ? { overrides: [...new Set([...(run.overrides ?? []), ...Object.keys(style) as (keyof CanvasTextStyle)[]])] } : {}),
		})),
	};
}
/** Switching px/% keeps the rendered distance, including differently sized rich runs. */
function convertCanvasTextUnits(current: CanvasTextStyle, patch: CanvasTextStyle): CanvasTextStyle {
	const result = { ...patch };
	for (const key of ['lineHeight', 'letterSpacing'] as const) {
		const unit = `${key}Unit` as const;
		if (patch[unit] && patch[key] === undefined && current[key] !== undefined && (current[unit] ?? 'px') !== patch[unit]) {
			Reflect.set(result, key, patch[unit] === 'percent' ? current[key]! * 100 / (current.fontSize ?? 24) : current[key]! * (current.fontSize ?? 24) / 100);
		}
	}
	return result;
}
/** Split only at edit boundaries. Other characters keep both their appearance and linked style. */
export function formatCanvasText(shape: CanvasTextShape, start: number, end: number, style: CanvasTextStyle | ((current: CanvasTextStyle) => CanvasTextStyle), styleId?: string): CanvasTextShape {
	if (start === end) { return shape; }
	const formatted = canvasTextSegments(shape, start, end).map(run => {
		const current = { ...shape, ...run.style };
		const patch = convertCanvasTextUnits(current, typeof style === 'function' ? style(current) : style);
		return { ...run, style: { ...run.style, ...patch }, ...(styleId ? { styleId, overrides: [] } : run.styleId ? { overrides: [...new Set([...(run.overrides ?? []), ...Object.keys(patch) as (keyof CanvasTextStyle)[]])] } : {}) };
	});
	const runs = [...canvasTextSegments(shape, 0, start), ...formatted, ...canvasTextSegments(shape, end)];
	return { ...shape, textRuns: mergeRuns(runs) };
}
export function replaceCanvasText(shape: CanvasTextShape, start: number, end: number, text: string, style?: CanvasTextStyle, insertedRuns?: readonly CanvasTextRun[]): CanvasTextShape {
	const delta = text.length - (end - start);
	const offset = Math.max(0, start - 1);
	const index = shape.textRuns?.findIndex(run => run.start <= offset && offset < run.end) ?? -1;
	const inherited = shape.textRuns?.[index];
	const next = shape.textRuns?.[index + 1];
	const inheritedStyle = { ...inherited?.style };
	// Typing after a link should resume plain text, including at a rich-run boundary.
	if (inheritedStyle.textLink && start === end && inherited?.end === start && (next?.start !== start || next.style.textLink !== inheritedStyle.textLink)) {
		delete inheritedStyle.textLink;
	}
	const inserted = insertedRuns ? insertedRuns.map(run => ({ ...run, start: start + run.start, end: start + run.end })) : text ? [{
		...inherited, start, end: start + text.length, style: { ...inheritedStyle, ...style },
		...(inherited?.styleId && style ? { overrides: [...new Set([...(inherited.overrides ?? []), ...Object.keys(style) as (keyof CanvasTextStyle)[]])] } : {}),
	}] : [];
	return { ...shape, text: shape.text.slice(0, start) + text + shape.text.slice(end), textRuns: mergeRuns([...canvasTextSegments(shape, 0, start), ...inserted, ...canvasTextSegments(shape, end).map(run => ({ ...run, start: run.start + delta, end: run.end + delta }))]) };
}
/** A text replacement must keep surrogate pairs intact, including when two emoji share a high surrogate. */
export function canvasTextReplacement(previous: string, text: string): { start: number; end: number; text: string; } {
	let start = 0;
	while (start < previous.length && start < text.length && previous[start] === text[start]) { start++; }
	if (!boundary(previous, start) || !boundary(text, start)) { start--; }
	let end = previous.length;
	let nextEnd = text.length;
	while (end > start && nextEnd > start && previous[end - 1] === text[nextEnd - 1]) { end--; nextEnd--; }
	if (!boundary(previous, end) || !boundary(text, nextEnd)) { end++; nextEnd++; }
	return { start, end, text: text.slice(start, nextEnd) };
}
/** External full-string edits (properties and variables) preserve styles outside the changed span. */
export function updateCanvasText(shape: CanvasTextShape, text: string): CanvasTextShape {
	const textRuns: CanvasTextRun[] = shape.textRuns?.length ? JSON.parse(canvasRuntime().replaceTextRuns(shape.text, text, canvasInput(shape.textRuns))) : [];
	return { ...shape, text, textRuns };
}

/** Ungrouping bakes the group's uniform scale into all authored text distances. */
export function scaleCanvasText(shape: CanvasTextShape, scale: number): CanvasTextShape {
	const scaled = (style: CanvasTextStyle): CanvasTextStyle => ({
		...style,
		...(style.fontSize === undefined ? {} : { fontSize: style.fontSize * scale }),
		...(style.lineHeight === undefined || style.lineHeightUnit === 'percent' ? {} : { lineHeight: style.lineHeight * scale }),
		...(style.letterSpacing === undefined || style.letterSpacingUnit === 'percent' ? {} : { letterSpacing: style.letterSpacing * scale }),
		...(style.paragraphSpacing === undefined ? {} : { paragraphSpacing: style.paragraphSpacing * scale }),
		...(style.paragraphIndent === undefined ? {} : { paragraphIndent: style.paragraphIndent * scale }),
	});
	return { ...shape, ...scaled(shape), fontSize: shape.fontSize * scale, ...(shape.textRuns ? { textRuns: shape.textRuns.map(run => { const style = scaled(run.style); return { ...run, style, ...(run.styleId ? { overrides: [...new Set([...(run.overrides ?? []), ...canvasTextStyleKeys.filter(key => !structuralEquals(style[key], run.style[key]))])] } : {}) }; }) } : {}) };
}
