import { isFiniteNumber } from '../../../../../base/common/numbers.js';
import { Color, RGBA } from '../../../../../base/common/color.js';
import { StringSHA1 } from '../../../../../base/common/hash.js';
import { isRecord } from '../../../../../base/common/types.js';
import { localize } from '../../../../../nls.js';
import { documentFromShapes, type CanvasDocument } from './canvasDocument.js';
import { type CanvasEffect, canvasEffects, type CanvasEffects } from './canvasEffects.js';
import { emptyCanvasResources, maxTokenUsageLength, parseCanvasResources, validateCanvasResources, type CanvasLibrary, type CanvasResources, type CanvasStyle, type CanvasVariable, type CanvasVariableValue, createCanvasVariableResolver } from './canvasResources.js';

/** Installing a global system never refreshes a snapshot already accepted by this document. */
export function withDesignSystems(resources: CanvasResources = emptyCanvasResources, systems: readonly CanvasLibrary[]): CanvasResources {
	const libraries = new Map(resources.libraries.map(library => [library.id, library]));
	for (const system of systems) {
		if (system.document.shapes.length || system.document.assets.length || system.document.resources?.libraries.length) invalid(system.name);
		const current = libraries.get(system.id);
		if (current && current.uri !== system.uri) invalid(system.name);
		const snapshot = current ?? system;
		libraries.set(system.id, snapshot.enabled ? snapshot : { ...snapshot, enabled: true });
	}
	const result = { ...resources, libraries: [...libraries.values()] };
	validateCanvasResources(result);
	return result;
}

function invalid(field: string): never {
	throw new TypeError(localize('sessions.design.invalidTokens', 'Invalid or unsupported design token in {0}. Check the token name, values and references.', field));
}

function entries(value: unknown, limit: number, field: string): Record<string, unknown>[] {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.length > limit || !value.every(isRecord)) invalid(field);
	return value;
}

function tokenName(value: unknown, field: string): string {
	if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,63}$/iu.test(value)) invalid(field);
	return value;
}

function tokenUsage(token: Record<string, unknown>, field: string): { usage?: string; } {
	if (token.usage === undefined || token.usage === '') return {};
	if (typeof token.usage !== 'string' || token.usage.length > maxTokenUsageLength) invalid(field);
	return { usage: token.usage };
}

// A source has no native layer IDs. Keep bindings stable across reordering, relabeling
// a theme, removing and later restoring a token, and reviewing a fresh file version.
function resourceId(source: string, key: string): string {
	const hash = new StringSHA1();
	hash.update(JSON.stringify(['ash-design-tokens', source, key]));
	const hex = hash.digest();
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function lengthInPixels(value: unknown, field: string, em = 16): number {
	if (isFiniteNumber(value)) return value;
	const match = typeof value === 'string' && /^(-?(?:\d+\.?\d*|\.\d+))(px|rem|em|%)?$/u.exec(value);
	if (!match) invalid(field);
	const result = Number(match[1]) * (match[2] === 'rem' ? 16 : match[2] === 'em' ? em : match[2] === '%' ? em / 100 : 1);
	if (!Number.isFinite(result)) invalid(field);
	return result;
}

function textStyles(type: unknown, source: string): CanvasStyle[] {
	if (type === undefined) return [];
	if (!isRecord(type)) invalid('type');
	const families = type.families;
	const styles: CanvasStyle[] = [];
	const names = new Set<string>();
	for (const group of entries(type.groups, 12, 'type.groups')) {
		for (const style of entries(group.styles, 80, 'type.styles')) {
			const name = tokenName(style.name, 'type.styles');
			if (styles.length >= 80 || names.has(name)) invalid(name);
			names.add(name);
			const family = style.family ?? group.family;
			let fontFamily: string | undefined;
			if (family !== undefined) {
				if (typeof family !== 'string' || !isRecord(families) || !Object.hasOwn(families, family)) invalid(name);
				const stack = families[family];
				if (typeof stack !== 'string' || /[;{}()<>]/u.test(stack)) invalid(name);
				fontFamily = stack;
			}
			const fontSize = lengthInPixels(style.fontSize, name);
			const lineHeight = style.lineHeight;
			const weight = style.fontWeight;
			if (weight !== undefined && typeof weight !== 'number' && !(typeof weight === 'string' && /^\d{1,4}$/u.test(weight))) invalid(name);
			const relative = typeof lineHeight === 'number' || (typeof lineHeight === 'string' && /^(?:\d+\.?\d*|\.\d+)$/u.test(lineHeight));
			styles.push({
				id: resourceId(source, 'text/' + name), name, kind: 'text', ...tokenUsage(style, name), values: {
					fontSize,
					...(fontFamily !== undefined && { fontFamily }),
					...(weight !== undefined && { fontWeight: Number(weight) }),
					...(lineHeight !== undefined && { lineHeight: relative ? Number(lineHeight) * fontSize : lengthInPixels(lineHeight, name, fontSize) }),
					...(style.letterSpacing !== undefined && { letterSpacing: lengthInPixels(style.letterSpacing, name, fontSize) }),
				}
			});
		}
	}
	return styles;
}

function colorValue(value: unknown, name: string, colors: ReadonlyMap<string, string>): CanvasVariableValue {
	if (typeof value !== 'string') invalid(name);
	const alias = /^\{([^{}]+)\}$/u.exec(value);
	if (alias) {
		const id = colors.get(alias[1]);
		if (!id) invalid(name);
		return { alias: id };
	}
	return literalColor(value, name);
}

function literalColor(value: string, name: string): string {
	const rgb = /^(rgba?)\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(\d*\.\d+|\d+))?\s*\)$/iu.exec(value);
	if (rgb) {
		const [, format, red, green, blue, alpha] = rgb;
		if ((format.length === 4) !== (alpha !== undefined) || Math.max(+red, +green, +blue) > 255 || Number(alpha) > 1) invalid(name);
		return Color.Format.CSS.formatHexA(new Color(new RGBA(+red, +green, +blue, Number(alpha ?? 1))), true);
	}
	if (!/^#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/iu.test(value) && value !== 'transparent') invalid(name);
	const color = Color.Format.CSS.parse(value);
	if (!color) invalid(name);
	return Color.Format.CSS.formatHexA(color, true);
}

// Parse a bounded shadow stack as data. No source text is inserted into a live stylesheet.
function shadowStack(raw: unknown, source: string, key: string): readonly CanvasEffect[] {
	if (typeof raw !== 'string' || raw.length > 4096) invalid(key);
	if (raw.trim() === 'none') return [];
	// Normalize rgb() before splitting so its commas never delimit layers.
	const parts = raw.replace(/rgba?\([\d.,\s]+\)/giu, value => literalColor(value, key)).split(',');
	if (parts.length > 8) invalid(key);
	return parts.map((part, index) => {
		const match = /^(inset\s+)?(.+?)\s+(#[a-f\d]+|transparent)$/iu.exec(part.trim());
		if (!match) invalid(key);
		const lengths = match[2].trim().split(/\s+/u);
		if (lengths.length < 2 || lengths.length > 4) invalid(key);
		const [x, y, blur = 0, spread = 0] = lengths.map(value => lengthInPixels(value, key));
		const color = literalColor(match[3], key);
		if (blur < 0) invalid(key);
		return { id: resourceId(source, 'shadow/' + key + '/' + index), type: match[1] ? 'inner-shadow' : 'drop-shadow', x, y, blur, spread, color };
	});
}

function themedValue(value: unknown, key: string, fallback: string): unknown {
	if (!isRecord(value)) return value;
	return Object.hasOwn(value, key) ? value[key] : Object.hasOwn(value, fallback) ? value[fallback] : undefined;
}

/** Read the data-only subset of a version 1 tokens.json as a portable canvas library. */
export function parseCanvasDesignTokens(value: unknown, source: string, name: string, documentId = resourceId(source, 'document')): CanvasDocument {
	if (!isRecord(value) || value.version !== 1 || !name.trim() || name.length > 256) invalid('tokens.json');
	const color = value.color;
	if (color !== undefined && !isRecord(color)) invalid('color');
	const themes = entries(color?.themes, 8, 'color.themes').map(theme => {
		const key = tokenName(theme.id, 'color.themes');
		return { key, id: resourceId(source, 'theme/' + key), name: theme.name ?? key };
	});
	if (!themes.length) themes.push({ key: 'light', name: 'Light', id: resourceId(source, 'theme/light') });
	const collectionId = resourceId(source, 'collection');
	const colors = new Map<string, string>();
	const tokens = entries(color?.tokens, 600, 'color.tokens');
	for (const token of tokens) {
		const key = tokenName(token.name, 'color.tokens');
		if (colors.has(key)) invalid(key);
		colors.set(key, resourceId(source, 'color/' + key));
	}
	const variables: CanvasVariable[] = [];
	for (const family of ['color', 'spacing', 'radius', 'size'] as const) {
		const group = value[family];
		if (group === undefined) continue;
		if (!isRecord(group) || family !== 'color' && !Array.isArray(group.tokens)) invalid(family);
		for (const token of family === 'color' ? tokens : entries(group.tokens, 60, family)) {
			const key = tokenName(token.name, family);
			const raw = token.value;
			const values = Object.fromEntries(themes.map(theme => {
				const item = themedValue(raw, theme.key, themes[0].key);
				return [theme.id, family === 'color' ? colorValue(item, key, colors) : lengthInPixels(item, key)];
			}));
			variables.push({
				id: colors.get(key) ?? resourceId(source, family + '/' + key), name: key, collectionId, values, ...tokenUsage(token, key),
				...(family === 'color' ? { type: 'color' } : { type: 'number', tokenFamily: family }),
			});
		}
	}
	const styles = textStyles(value.type, source);
	if (value.shadow !== undefined) {
		if (!isRecord(value.shadow) || !Array.isArray(value.shadow.tokens)) invalid('shadow');
		const names = new Set(variables.map(item => item.name));
		for (const token of entries(value.shadow.tokens, 60, 'shadow')) {
			const key = tokenName(token.name, 'shadow');
			if (names.has(key)) invalid(key);
			names.add(key);
			const values = Object.fromEntries(themes.map(theme => [
				theme.id, shadowStack(themedValue(token.value, theme.key, themes[0].key), source, key),
			]));
			styles.push({
				id: resourceId(source, 'shadow/' + key), kind: 'effect', name: key, ...tokenUsage(token, key),
				values: { effects: values[themes[0].id] }, modeEffects: { collectionId, values },
			});
		}
	}
	if (!variables.length && !styles.length) invalid('tokens.json');
	const modes = themes.map(({ id, name }) => ({ id, name }));
	const resources = parseCanvasResources({
		collections: variables.length || styles.some(style => style.modeEffects) ? [{ id: collectionId, name, modes, defaultMode: modes[0].id }] : [],
		variables, styles, libraries: [],
	}, () => invalid('libraries'));
	return documentFromShapes([], { documentId, artifactId: resourceId(source, 'artifact'), resources });
}

/** The review and the agent use the same ordered names and resolved values. */
export function designVariableReader(resources: CanvasResources) {
	const resolve = createCanvasVariableResolver(resources);
	const themes = new Map(resources.collections.map(collection => [collection.id,
	collection.modes.map(mode => ({ name: mode.name, selection: { [collection.id]: mode.id } }))]));
	return (variable: CanvasVariable) => Object.fromEntries(themes.get(variable.collectionId)!.map(mode =>
		[mode.name, resolve(variable.id, mode.selection)]));
}

export function designShadowValues(resources: CanvasResources, style: CanvasStyle) {
	const format = (effects: CanvasEffects | undefined) => canvasEffects({ id: style.id, effects }).map(effect =>
		'x' in effect ? [effect.type === 'inner-shadow' ? 'inset' : '', ...[effect.x, effect.y, effect.blur, effect.spread ?? 0].map(n => n + 'px'), effect.color].filter(Boolean).join(' ')
			: effect.type + ' ' + effect.blur + 'px').join(', ') || 'none';
	const themed = style.modeEffects;
	const collection = themed && resources.collections.find(item => item.id === themed.collectionId);
	return themed && collection
		? Object.fromEntries(collection.modes.map(mode => [mode.name, format(themed.values[mode.id])]))
		: { default: format(style.values.effects) };
}
