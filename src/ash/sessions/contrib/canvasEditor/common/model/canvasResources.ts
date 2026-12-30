import { isFiniteNumber } from '../../../../../base/common/numbers.js';
import { isCanvasColor, parseCanvasPaints, canvasPaints, withCanvasPaintColor, type CanvasPaint } from './canvasPaint.js';
import { structuralEquals } from '../../../../../base/common/equals.js';
import { parseCanvasEffects, type CanvasEffects } from './canvasEffects.js';
import { canvasTextStyleKeys, parseCanvasTextStyle, updateCanvasText, type CanvasTextStyle } from './canvasText.js';
import { localize } from '../../../../../nls.js';
import { isRecord } from '../../../../../base/common/types.js';
import { isUUID } from '../../../../../base/common/uuid.js';
import type { CanvasAutoLayout, CanvasDocument, CanvasShape } from './canvasDocument.js';

export type CanvasVariableType = 'color' | 'number' | 'string' | 'boolean';
export type CanvasVariableValue = string | number | boolean | { readonly alias: string; };
interface CanvasVariableCollection { readonly id: string; readonly name: string; readonly modes: readonly { readonly id: string; readonly name: string; }[]; readonly defaultMode: string; }
export interface CanvasVariable {
	readonly id: string;
	readonly name: string;
	readonly collectionId: string;
	readonly type: CanvasVariableType;
	readonly values: Readonly<Record<string, CanvasVariableValue>>;
	readonly tokenFamily?: 'spacing' | 'radius' | 'size';
	readonly usage?: string;
}
export const canvasPropertyTypes = {
	fill: 'color',
	width: 'number',
	height: 'number',
	opacity: 'number',
	visible: 'boolean',
	text: 'string',
	fontFamily: 'string',
	fontSize: 'number',
	fontWeight: 'number',
	lineHeight: 'number',
	letterSpacing: 'number',
	strokeWidth: 'number',
	minWidth: 'number',
	maxWidth: 'number',
	minHeight: 'number',
	maxHeight: 'number',
	gap: 'number',
	crossGap: 'number',
	paddingTop: 'number',
	paddingRight: 'number',
	paddingBottom: 'number',
	paddingLeft: 'number',
} as const;
export type CanvasBindableProperty = keyof typeof canvasPropertyTypes;
export type CanvasBindings = Partial<Readonly<Record<CanvasBindableProperty, string>>>;
export type CanvasStyleKind = 'fill' | 'text' | 'effect' | 'grid';

export interface CanvasLayoutGuide { readonly size: number; readonly color: string; }
interface CanvasStyleValues extends CanvasTextStyle { readonly fills?: readonly CanvasPaint[]; readonly effects?: CanvasEffects; readonly layoutGuide?: CanvasLayoutGuide; }
export interface CanvasStyle {
	readonly id: string;
	readonly name: string;
	readonly kind: CanvasStyleKind;
	readonly values: CanvasStyleValues;
	readonly bindings?: CanvasBindings;
	readonly usage?: string;
	/** Effect stacks can vary in length between modes, including no shadows at all. */
	readonly modeEffects?: { readonly collectionId: string; readonly values: Readonly<Record<string, CanvasEffects>>; };
}
/** Accepted library versions are immutable document snapshots, separate from the publisher's working file. */
export interface CanvasLibrary {
	readonly id: string;
	readonly name: string;
	readonly uri: string;
	readonly version: string;
	readonly enabled: boolean;
	readonly document: CanvasDocument;
	/** Plain text retained alongside a design system's accepted tokens. */
	readonly guidance?: string;
}
export const maxDesignGuidanceLength = 16_384;
export const maxTokenUsageLength = 1_024;
export interface CanvasResources {
	readonly collections: readonly CanvasVariableCollection[];
	readonly variables: readonly CanvasVariable[];
	readonly styles: readonly CanvasStyle[];
	readonly libraries: readonly CanvasLibrary[];
	readonly modes?: Readonly<Record<string, string>>;
}
export const emptyCanvasResources: CanvasResources = Object.freeze({ collections: Object.freeze([]), variables: Object.freeze([]), styles: Object.freeze([]), libraries: Object.freeze([]) });
export const canvasStyleFields = { fill: ['fill', 'fills'], text: canvasTextStyleKeys.filter(key => key !== 'fill' && key !== 'textAlign' && key !== 'textDirection' && key !== 'textLink'), effect: ['effects'], grid: ['layoutGuide'] } as const;
const name = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
const keys = (value: Record<string, unknown>, allowed: readonly string[]): boolean => Object.keys(value).every(key => allowed.includes(key));
function fail(): never { throw new TypeError(localize('sessions.design.invalidResources', 'Invalid design resource, binding, or circular variable alias.')); }
export function getCanvasResourceCatalog(resources: CanvasResources = emptyCanvasResources, enabledOnly = false): Pick<CanvasResources, 'collections' | 'variables' | 'styles'> {
	if (!resources.libraries.length) return { collections: resources.collections, variables: resources.variables, styles: resources.styles };
	const libraries = resources.libraries.filter(library => !enabledOnly || library.enabled);
	return {
		collections: [...resources.collections, ...libraries.flatMap(library => library.document.resources?.collections ?? [])],
		variables: [...resources.variables, ...libraries.flatMap(library => library.document.resources?.variables ?? [])],
		styles: [...resources.styles, ...libraries.flatMap(library => library.document.resources?.styles ?? [])],
	};
}
export function getCanvasLibraryShapes(resources: CanvasResources = emptyCanvasResources, enabledOnly = false): readonly CanvasShape[] { return resources.libraries.filter(library => !enabledOnly || library.enabled).flatMap(library => library.document.shapes); }

export function supportsCanvasProperty(shape: { readonly kind: CanvasShape['kind']; readonly autoLayout?: CanvasAutoLayout; }, property: CanvasBindableProperty): boolean {
	if (['text', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing'].includes(property)) { return shape.kind === 'text'; }
	if (property === 'strokeWidth') { return shape.kind === 'path'; }
	if (['gap', 'crossGap', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'].includes(property)) { return shape.kind === 'frame' && !!shape.autoLayout; }
	if (['width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight'].includes(property)) { return shape.kind !== 'group'; }
	return true;
}
export function getCanvasProperty(shape: CanvasShape, property: CanvasBindableProperty): unknown {
	if (property === 'fill' && shape.fills) { const paint = canvasPaints(shape)[0]; return paint?.type === 'solid' ? paint.color : paint?.stops[0].color; }
	if (['minWidth', 'maxWidth', 'minHeight', 'maxHeight'].includes(property)) { return Reflect.get(shape.sizeLimits ?? {}, property); }
	if (shape.kind === 'frame' && shape.autoLayout) {
		if (property === 'gap' || property === 'crossGap') { return shape.autoLayout[property] ?? shape.autoLayout.gap; }
		if (property.startsWith('padding')) { return Reflect.get(shape.autoLayout.padding, property.slice(7).toLowerCase()); }
	}
	return Reflect.get(shape, property);
}
export function normalizeCanvasProperty(property: CanvasBindableProperty, value: string | number | boolean): string | number | boolean {
	if (typeof value === 'number') {
		if (property === 'opacity') { value = Math.max(0, Math.min(1, value)); }
		else if (property === 'fontWeight') { value = Math.max(1, Math.min(1000, value)); }
		else if (property !== 'letterSpacing') { value = Math.max(['width', 'height', 'fontSize', 'lineHeight', 'strokeWidth', 'maxWidth', 'maxHeight'].includes(property) ? 0.001 : 0, value); }
	}
	return value;
}

function setCanvasProperty(shape: CanvasShape, property: CanvasBindableProperty, value: string | number | boolean): CanvasShape {
	if (!supportsCanvasProperty(shape, property)) { return shape; }
	value = normalizeCanvasProperty(property, value);
	if (property === 'fill' && shape.fills && typeof value === 'string') { return withCanvasPaintColor(shape, undefined, undefined, value); }
	if (['minWidth', 'maxWidth', 'minHeight', 'maxHeight'].includes(property)) { return { ...shape, sizeLimits: { ...shape.sizeLimits, [property]: value } }; }
	if (shape.kind === 'frame' && shape.autoLayout) {
		if (property === 'gap' || property === 'crossGap') { return { ...shape, autoLayout: { ...shape.autoLayout, [property]: value } }; }
		if (property.startsWith('padding')) { return { ...shape, autoLayout: { ...shape.autoLayout, padding: { ...shape.autoLayout.padding, [property.slice(7).toLowerCase()]: value } } }; }
	}
	if (shape.kind === 'text' && property === 'text' && typeof value === 'string') { return updateCanvasText(shape, value); }
	return { ...shape, [property]: value } as CanvasShape;
}

type ModeSelection = Readonly<Record<string, string>>;
type ResolvedValue = string | number | boolean;

/** One resolver per render or inspection. A child that changes modes gets a separate set of resolved aliases. */
export function createCanvasVariableResolver(catalog: Pick<CanvasResources, 'variables' | 'collections'>, overrides: Readonly<Record<string, ResolvedValue>> = {}, active = new Set<string>()) {
	const defaults: ModeSelection = {};
	const cache = new WeakMap<ModeSelection, Map<string, ResolvedValue | undefined>>();
	let variables: Map<string, CanvasVariable> | undefined;
	let collections: Map<string, CanvasVariableCollection> | undefined;
	const resolve = (id: string, modes: ModeSelection = defaults): ResolvedValue | undefined => {
		let values = cache.get(modes);
		if (!values) cache.set(modes, values = new Map());
		if (values.has(id)) return values.get(id);
		variables ??= new Map(catalog.variables.map(variable => [variable.id, variable]));
		const variable = variables.get(id);
		if (!variable) return undefined; // Deleted published resources retain their last appearance.
		if (active.has(id)) fail();
		if (Object.hasOwn(overrides, id)) return overrides[id];
		collections ??= new Map(catalog.collections.map(collection => [collection.id, collection]));
		const collection = collections.get(variable.collectionId)!;
		const mode = modes[collection.id];
		const value = variable.values[collection.modes.some(candidate => candidate.id === mode) ? mode : collection.defaultMode];
		let result: ResolvedValue | undefined;
		if (typeof value === 'object') {
			active.add(id);
			try { result = resolve(value.alias, modes); }
			finally { active.delete(id); }
		} else result = value;
		values.set(id, result);
		return result;
	};
	return resolve;
}

export function resolveCanvasVariable(resources: CanvasResources, id: string, modes?: ModeSelection, active?: Set<string>, overrides?: Readonly<Record<string, ResolvedValue>>): ResolvedValue | undefined {
	return createCanvasVariableResolver(getCanvasResourceCatalog(resources), overrides, active)(id, modes);
}
export function resolveCanvasResources(shapes: readonly CanvasShape[], resources: CanvasResources = emptyCanvasResources, overrides: Readonly<Record<string, string | number | boolean>> = {}): readonly CanvasShape[] {
	const catalog = getCanvasResourceCatalog(resources);
	if (!catalog.styles.length && !catalog.variables.length) {
		const hasLimits = (shape: CanvasShape): boolean => !!shape.sizeLimits || ((shape.kind === 'frame' || shape.kind === 'group') && shape.children.some(hasLimits));
		if (!shapes.some(hasLimits)) return shapes;
	}
	const resolve = createCanvasVariableResolver(catalog, overrides);
	const defaults = resources.modes ?? {};
	const visit = (shape: CanvasShape, inherited: Readonly<Record<string, string>>): CanvasShape => {
		const modes = shape.variableModes ? { ...inherited, ...shape.variableModes } : inherited;
		let next = shape;
		for (const [kind, id] of Object.entries(shape.styleBindings ?? {})) {
			const style = catalog.styles.find(style => style.id === id && style.kind === kind);
			if (!style) { continue; }
			next = { ...next };
			for (const field of canvasStyleFields[style.kind]) { if (Reflect.has(style.values, field)) { Reflect.set(next, field, Reflect.get(style.values, field)); } else { Reflect.deleteProperty(next, field); } }
			if (style.modeEffects) {
				const { collectionId, values } = style.modeEffects;
				const mode = modes[collectionId] ?? catalog.collections.find(item => item.id === collectionId)?.defaultMode;
				if (mode && Object.hasOwn(values, mode)) next = { ...next, effects: values[mode] };
			}
			for (const [property, variable] of Object.entries(style.bindings ?? {})) {
				const value = resolve(variable, modes);
				if (value !== undefined) { next = setCanvasProperty(next, property as CanvasBindableProperty, value); }
			}
		}
		for (const [property, id] of Object.entries(shape.bindings ?? {})) {
			const value = resolve(id, modes);
			if (value !== undefined) { next = setCanvasProperty(next, property as CanvasBindableProperty, value); }
		}
		if (next.kind === 'text' && next.textRuns?.some(run => run.styleId)) {
			next = {
				...next, textRuns: next.textRuns.map(run => {
					const source = catalog.styles.find(style => style.id === run.styleId && style.kind === 'text');
					if (!source) { return run; }
					const style = { ...run.style };
					for (const key of canvasStyleFields.text) {
						if (run.overrides?.includes(key)) { continue; }
						if (source.values[key] === undefined) { Reflect.deleteProperty(style, key); } else { Reflect.set(style, key, source.values[key]); }
					}
					for (const [key, id] of Object.entries(source.bindings ?? {})) {
						if (run.overrides?.includes(key as keyof CanvasTextStyle)) { continue; }
						const value = resolve(id, modes);
						if (value !== undefined) { Reflect.set(style, key, normalizeCanvasProperty(key as CanvasBindableProperty, value)); }
					}
					return { ...run, style };
				})
			};
		}
		// A mode can independently resolve minimum and maximum to crossing values.
		// Keep the declared bindings; the effective maximum cannot be below the minimum.
		if (next.sizeLimits) {
			const limits = { ...next.sizeLimits };
			if (limits.minWidth !== undefined && limits.maxWidth !== undefined) { limits.maxWidth = Math.max(limits.minWidth, limits.maxWidth); }
			if (limits.minHeight !== undefined && limits.maxHeight !== undefined) { limits.maxHeight = Math.max(limits.minHeight, limits.maxHeight); }
			next = { ...next, sizeLimits: limits };
		}
		return next.kind === 'frame' || next.kind === 'group' ? { ...next, children: next.children.map(child => visit(child, modes)) } : next;
	};
	return shapes.map(shape => visit(shape, defaults));
}

// Explicitly changed bindings belong to the command. Detach inherited bindings only for literal edits.
export function detachEditedBindings(shape: CanvasShape, old: CanvasShape): CanvasShape {
	let next = shape;
	if (shape.bindings && shape.bindings === old.bindings) {
		const entries = Object.entries(shape.bindings).filter(([key]) => {
			const property = key as CanvasBindableProperty;
			return structuralEquals(getCanvasProperty(shape, property), getCanvasProperty(old, property));
		});
		if (entries.length !== Object.keys(shape.bindings).length) next = { ...next, bindings: Object.fromEntries(entries) };
	}
	if (shape.styleBindings && shape.styleBindings === old.styleBindings) {
		const entries = Object.entries(shape.styleBindings).filter(([kind]) =>
			canvasStyleFields[kind as CanvasStyleKind].every(field => structuralEquals(Reflect.get(shape, field), Reflect.get(old, field))));
		if (entries.length !== Object.keys(shape.styleBindings).length) next = { ...next, styleBindings: Object.fromEntries(entries) };
	}
	return next;
}

/** Validate only at the persistence boundary, then keep typed commands inside the owner. */
export function parseCanvasResourceProperties(value: Record<string, unknown>): Partial<CanvasShape> {
	if (value.opacity !== undefined && (!isFiniteNumber(value.opacity) || value.opacity < 0 || value.opacity > 1)) { fail(); }
	if (value.visible !== undefined && typeof value.visible !== 'boolean') { fail(); }
	if (value.locked !== undefined && typeof value.locked !== 'boolean') { fail(); }
	if (value.fontFamily !== undefined && (value.kind !== 'text' || typeof value.fontFamily !== 'string')) { fail(); }
	for (const key of ['fontWeight', 'lineHeight', 'letterSpacing']) { if (value[key] !== undefined && (value.kind !== 'text' || !isFiniteNumber(value[key]) || (key === 'fontWeight' && value[key] <= 0) || (key === 'lineHeight' && (value[key] as number) < 0) || (key === 'fontWeight' && value[key] > 1000))) { fail(); } }
	if (value.effects !== undefined) { parseCanvasEffects(value.effects); }
	if (value.layoutGuide !== undefined && (value.kind !== 'frame' || !isRecord(value.layoutGuide) || !keys(value.layoutGuide, ['size', 'color']) || !isFiniteNumber(value.layoutGuide.size) || value.layoutGuide.size <= 0 || !isCanvasColor(value.layoutGuide.color))) { fail(); }
	if (value.bindings !== undefined && (!isRecord(value.bindings) || Object.entries(value.bindings).some(([property, id]) => !Object.hasOwn(canvasPropertyTypes, property) || typeof id !== 'string' || !isUUID(id) || !supportsCanvasProperty(value as unknown as CanvasShape, property as CanvasBindableProperty)))) { fail(); }
	if (value.styleBindings !== undefined && (!isRecord(value.styleBindings) || Object.entries(value.styleBindings).some(([kind, id]) => !Object.hasOwn(canvasStyleFields, kind) || typeof id !== 'string' || !isUUID(id) || (kind === 'text' && value.kind !== 'text') || (kind === 'grid' && value.kind !== 'frame')))) { fail(); }
	if (value.variableModes !== undefined && (!isRecord(value.variableModes) || Object.entries(value.variableModes).some(([id, mode]) => !isUUID(id) || typeof mode !== 'string' || !isUUID(mode)))) { fail(); }
	// Preserve the source order without allocating entries for geometry and text.
	const result: Record<string, unknown> = {};
	for (const key of Object.keys(value)) {
		if (resourceShapeKeys.includes(key)) result[key] = value[key];
	}
	return result as Partial<CanvasShape>;
}
export const resourceShapeKeys = ['opacity', 'visible', 'locked', 'fontFamily', 'fontWeight', 'lineHeight', 'letterSpacing', 'effects', 'layoutGuide', 'bindings', 'styleBindings', 'variableModes'];

export function parseCanvasResources(value: unknown, readLibraryDocument: (value: unknown) => CanvasDocument): CanvasResources {
	if (!isRecord(value) || !keys(value, ['collections', 'variables', 'styles', 'libraries', 'modes']) || !Array.isArray(value.collections) || !Array.isArray(value.variables) || !Array.isArray(value.styles) || !Array.isArray(value.libraries)) { fail(); }
	const collections = value.collections.map((entry: unknown): CanvasVariableCollection => {
		if (!isRecord(entry) || !keys(entry, ['id', 'name', 'modes', 'defaultMode']) || typeof entry.id !== 'string' || !isUUID(entry.id) || !name(entry.name) || !Array.isArray(entry.modes) || !entry.modes.length || typeof entry.defaultMode !== 'string' || !isUUID(entry.defaultMode)) { fail(); }
		const modes = entry.modes.map((mode: unknown) => { if (!isRecord(mode) || !keys(mode, ['id', 'name']) || typeof mode.id !== 'string' || !isUUID(mode.id) || !name(mode.name)) { fail(); } return { id: mode.id, name: mode.name }; });
		if (new Set(modes.map(mode => mode.id)).size !== modes.length || new Set(modes.map(mode => mode.name)).size !== modes.length || !modes.some(mode => mode.id === entry.defaultMode)) { fail(); }
		return { id: entry.id, name: entry.name, modes, defaultMode: entry.defaultMode };
	});
	const variables = value.variables.map((entry: unknown): CanvasVariable => {
		if (!isRecord(entry) || !keys(entry, ['id', 'name', 'collectionId', 'type', 'values', 'tokenFamily', 'usage']) || typeof entry.id !== 'string' || !isUUID(entry.id) || !name(entry.name) || typeof entry.collectionId !== 'string' || !isUUID(entry.collectionId) || !['color', 'number', 'string', 'boolean'].includes(entry.type as string) || !isRecord(entry.values)) { fail(); }
		if (entry.tokenFamily !== undefined && (entry.type !== 'number' || !['spacing', 'radius', 'size'].includes(entry.tokenFamily as string))) fail();
		if (entry.usage !== undefined && (typeof entry.usage !== 'string' || entry.usage.length > maxTokenUsageLength)) fail();
		for (const [id, val] of Object.entries(entry.values)) { if (!isUUID(id) || !(isRecord(val) ? keys(val, ['alias']) && typeof val.alias === 'string' && isUUID(val.alias) : entry.type === 'color' ? isCanvasColor(val) : entry.type === 'number' ? isFiniteNumber(val) : entry.type === 'string' ? typeof val === 'string' : typeof val === 'boolean')) { fail(); } }
		return entry as unknown as CanvasVariable;
	});
	const styles = value.styles.map((entry: unknown): CanvasStyle => {
		if (!isRecord(entry) || !keys(entry, ['id', 'name', 'kind', 'values', 'bindings', 'usage', 'modeEffects']) || typeof entry.id !== 'string' || !isUUID(entry.id) || !name(entry.name) || !Object.hasOwn(canvasStyleFields, entry.kind as string) || !isRecord(entry.values) || !keys(entry.values, canvasStyleFields[entry.kind as CanvasStyleKind])) { fail(); }
		if (entry.usage !== undefined && (typeof entry.usage !== 'string' || entry.usage.length > maxTokenUsageLength)) fail();
		if (entry.modeEffects !== undefined) {
			const themed = entry.modeEffects;
			if (entry.kind !== 'effect' || !isRecord(themed) || !keys(themed, ['collectionId', 'values']) || !isRecord(themed.values)) fail();
			const collection = collections.find(item => item.id === themed.collectionId);
			if (!collection || Object.keys(themed.values).length !== collection.modes.length) fail();
			for (const mode of collection.modes) parseCanvasEffects(themed.values[mode.id]);
		}
		const values = entry.values;
		if (entry.kind === 'text') { parseCanvasTextStyle(values); }
		parseCanvasResourceProperties({ ...values, kind: entry.kind === 'text' ? 'text' : 'frame', bindings: entry.bindings });
		if (values.fill !== undefined && !isCanvasColor(values.fill)) { fail(); }
		if (values.fills !== undefined) { parseCanvasPaints(values.fills); }
		if (values.fontSize !== undefined && (!isFiniteNumber(values.fontSize) || values.fontSize <= 0)) { fail(); }
		if (entry.bindings && Object.keys(entry.bindings).some(key => !(canvasStyleFields[entry.kind as CanvasStyleKind] as readonly string[]).includes(key))) { fail(); }
		return entry as unknown as CanvasStyle;
	});
	const libraries = value.libraries.map((entry: unknown): CanvasLibrary => {
		if (!isRecord(entry) || !keys(entry, ['id', 'name', 'uri', 'version', 'enabled', 'document', 'guidance']) || typeof entry.id !== 'string' || !isUUID(entry.id) || !name(entry.name) || typeof entry.uri !== 'string' || !entry.uri || typeof entry.version !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.version) || typeof entry.enabled !== 'boolean') { fail(); }
		if (entry.guidance !== undefined && (typeof entry.guidance !== 'string' || entry.guidance.length > maxDesignGuidanceLength)) fail();
		const document = readLibraryDocument(entry.document);
		if (document.documentId !== entry.id || document.resources?.libraries.length) { fail(); }
		return { id: entry.id, name: entry.name, uri: entry.uri, version: entry.version, enabled: entry.enabled, document, ...(entry.guidance !== undefined && { guidance: entry.guidance }) };
	});
	if (value.modes !== undefined && (!isRecord(value.modes) || Object.entries(value.modes).some(([id, mode]) => !isUUID(id) || typeof mode !== 'string' || !isUUID(mode)))) { fail(); }
	const resources: CanvasResources = { collections, variables, styles, libraries, ...(value.modes ? { modes: value.modes as Record<string, string> } : {}) };
	validateCanvasResources(resources);
	return resources;
}
export function validateCanvasResources(resources: CanvasResources): void {
	const catalog = getCanvasResourceCatalog(resources);
	const ids = [...catalog.collections, ...catalog.variables, ...catalog.styles, ...resources.libraries].map(value => value.id);
	if (new Set(ids).size !== ids.length) { fail(); }
	const variables = new Map(catalog.variables.map(variable => [variable.id, variable]));
	const collections = new Map(catalog.collections.map(collection => [collection.id, { collection, names: new Set<string>() }]));
	for (const variable of catalog.variables) {
		const parent = collections.get(variable.collectionId);
		if (!parent || parent.names.has(variable.name)) fail();
		parent.names.add(variable.name);
		const { modes } = parent.collection;
		if (modes.length !== Object.keys(variable.values).length || modes.some(mode => !Object.hasOwn(variable.values, mode.id))) fail();
		for (const value of Object.values(variable.values)) {
			if (typeof value === 'object') {
				const target = variables.get(value.alias);
				if (target && target.type !== variable.type) fail();
			}
		}
	}
	// Checking all alias edges prevents cycles across collections and mode combinations.
	const active = new Set<string>();
	const visited = new Set<string>();
	const visit = (id: string): void => {
		if (active.has(id)) fail();
		if (visited.has(id)) return;
		active.add(id);
		for (const value of Object.values(variables.get(id)?.values ?? {})) {
			if (typeof value === 'object') visit(value.alias);
		}
		active.delete(id);
		visited.add(id);
	};
	catalog.variables.forEach(variable => visit(variable.id));
	for (const style of catalog.styles) {
		for (const [key, id] of Object.entries(style.bindings ?? {})) {
			const variable = variables.get(id);
			if (variable && variable.type !== canvasPropertyTypes[key as CanvasBindableProperty]) fail();
		}
	}
}
export function validateCanvasShapeResources(shapes: readonly CanvasShape[], resources: CanvasResources = emptyCanvasResources): void {
	const catalog = getCanvasResourceCatalog(resources);
	const visit = (shape: CanvasShape): void => {
		for (const [key, id] of Object.entries(shape.bindings ?? {})) { const variable = catalog.variables.find(variable => variable.id === id); if (variable && variable.type !== canvasPropertyTypes[key as CanvasBindableProperty]) { fail(); } }
		for (const [kind, id] of Object.entries(shape.styleBindings ?? {})) { const style = catalog.styles.find(style => style.id === id); if (style && style.kind !== kind) { fail(); } }
		if (shape.kind === 'frame' || shape.kind === 'group') { shape.children.forEach(visit); }
	}; shapes.forEach(visit);
}
