import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { structuralEquals } from '../../../../../base/common/equals.js';
import { snapshots } from './canvasSnapshot.js';
import { canvasTreeSome, mapCanvasShapes } from './canvasShapes.js';
import { canvasRuntime } from '../engine/canvasRuntime.js';
import { canvasPaints, withCanvasPaintColor, type CanvasPaint } from './canvasPaint.js';
import type { CanvasEffects } from './canvasEffects.js';
import { canvasTextStyleKeys, updateCanvasText, type CanvasTextRun, type CanvasTextStyle } from './canvasText.js';
import { localize } from '../../../../../nls.js';
import { isRecord } from '../../../../../base/common/types.js';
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

export function invalidDesignToken(field: string): never {
	throw new TypeError(localize('sessions.design.invalidTokens', 'Invalid or unsupported design token in {0}. Check the token name, values and references.', field));
}

/** Installing a global system never refreshes a snapshot already accepted by this document. */
export function withDesignSystems(resources: CanvasResources = emptyCanvasResources, systems: readonly CanvasLibrary[]): CanvasResources {
	const libraries = new Map(resources.libraries.map(library => [library.id, library]));
	for (const system of systems) {
		if (system.document.shapes.length || system.document.assets.length || system.document.resources?.libraries.length) invalidDesignToken(system.name);
		const current = libraries.get(system.id);
		if (current && current.uri !== system.uri) invalidDesignToken(system.name);
		const snapshot = current ?? system;
		libraries.set(system.id, snapshot.enabled ? snapshot : { ...snapshot, enabled: true });
	}
	const result = { ...resources, libraries: [...libraries.values()] };
	validateCanvasResources(result);
	return result;
}

function fail(): never { throw new TypeError(localize('sessions.design.invalidResources', 'Invalid design resource, binding, or circular variable alias.')); }
function catalog(resources: CanvasResources, libraries: readonly CanvasLibrary[]): Pick<CanvasResources, 'collections' | 'variables' | 'styles'> {
	if (!libraries.length) return { collections: resources.collections, variables: resources.variables, styles: resources.styles };
	return {
		collections: [...resources.collections, ...libraries.flatMap(library => library.document.resources?.collections ?? [])],
		variables: [...resources.variables, ...libraries.flatMap(library => library.document.resources?.variables ?? [])],
		styles: [...resources.styles, ...libraries.flatMap(library => library.document.resources?.styles ?? [])],
	};
}
// Disabled libraries still supply existing references, but are excluded from pickers.
function resourceIndex(enabledOnly: boolean) {
	return new WeakCachedFunction((resources: CanvasResources) => {
		const libraries = enabledOnly ? resources.libraries.filter(library => library.enabled) : resources.libraries;
		let entries: ReturnType<typeof catalog> | undefined;
		let shapes: readonly CanvasShape[] | undefined;
		return {
			get catalog() { return entries ??= catalog(resources, libraries); },
			get shapes() { return shapes ??= libraries.flatMap(library => library.document.shapes); },
		};
	});
}
const allResources = resourceIndex(false);
const enabledResources = resourceIndex(true);

export function getCanvasResourceCatalog(resources: CanvasResources = emptyCanvasResources, enabledOnly = false) {
	return (enabledOnly ? enabledResources : allResources).get(resources).catalog;
}

export function getCanvasLibraryShapes(resources: CanvasResources = emptyCanvasResources, enabledOnly = false): readonly CanvasShape[] {
	return (enabledOnly ? enabledResources : allResources).get(resources).shapes;
}

export function supportsCanvasProperty(shape: { readonly kind: CanvasShape['kind']; readonly autoLayout?: CanvasAutoLayout; }, property: CanvasBindableProperty): boolean {
	return canvasRuntime().supportsBinding(shape.kind, !!shape.autoLayout, property);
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
	return typeof value === 'number' ? canvasRuntime().bindingNumber(property, value) : value;
}

function setCanvasProperty(shape: CanvasShape, property: CanvasBindableProperty, value: string | number | boolean): CanvasShape {
	if (property === 'fill' && shape.fills && typeof value === 'string') { return withCanvasPaintColor(shape, undefined, undefined, value); }
	if (['minWidth', 'maxWidth', 'minHeight', 'maxHeight'].includes(property)) { return getCanvasProperty(shape, property) === value ? shape : { ...shape, sizeLimits: { ...shape.sizeLimits, [property]: value } }; }
	if (shape.kind === 'frame' && shape.autoLayout) {
		if (property === 'gap' || property === 'crossGap') { return shape.autoLayout[property] === value ? shape : { ...shape, autoLayout: { ...shape.autoLayout, [property]: value } }; }
		if (property.startsWith('padding')) { return getCanvasProperty(shape, property) === value ? shape : { ...shape, autoLayout: { ...shape.autoLayout, padding: { ...shape.autoLayout.padding, [property.slice(7).toLowerCase()]: value } } }; }
	}
	if (shape.kind === 'text' && property === 'text' && typeof value === 'string') { return updateCanvasText(shape, value); }
	return Reflect.get(shape, property) === value ? shape : { ...shape, [property]: value } as CanvasShape;
}

type ModeSelection = Readonly<Record<string, string>>;
type ResolvedValue = string | number | boolean;

type VariableCatalog = Pick<CanvasResources, 'variables' | 'collections'>;

// Keep literal strings, colors and booleans in the editor. Each row identifies
// the collection, default mode and one signed literal/alias reference per mode.
function variableGraph(catalog: VariableCatalog) {
	const ids = new Map(catalog.variables.map(({ id }, i) => [id, i]));
	const collections = new Map(catalog.collections.map(({ id, modes, defaultMode }, index) =>
		[id, { index, modes, fallback: modes.findIndex(mode => mode.id === defaultMode) }]));
	const literals: ResolvedValue[] = [];
	const rows: number[] = [];
	for (const variable of catalog.variables) {
		const owner = collections.get(variable.collectionId);
		if (!owner) fail();
		rows.push(owner.index, owner.fallback, owner.modes.length);
		for (const { id } of owner.modes) {
			const value = variable.values[id];
			if (typeof value === 'object') {
				const target = ids.get(value.alias);
				rows.push(target === undefined ? 0 : -1 - target);
			}
			else rows.push(value === undefined ? 0 : literals.push(value));
		}
	}
	return { ids, literals, rows: new Int32Array(rows) };
}

const graphs = new WeakCachedFunction(variableGraph);

export function affectedCanvasVariables(catalog: VariableCatalog, removed: ReadonlySet<string>): ReadonlySet<string> {
	const graph = graphs.get(catalog);
	const slots = Uint32Array.from(removed, id => graph.ids.get(id)!);
	const affected = canvasRuntime().affectedVariables(graph.rows, slots);
	return new Set(Array.from(affected, i => catalog.variables[i].id));
}

/** Resolve once per inherited mode selection. Referencing a deleted variable
 * leaves the property's last published appearance intact. */
export function createCanvasVariableResolver(catalog: VariableCatalog, overrides?: Readonly<Record<string, ResolvedValue>>) {
	const defaults: ModeSelection = {};
	const cache = new WeakMap<ModeSelection, Int32Array>();
	const prepare = () => {
		const graph = graphs.get(catalog);
		const literals = overrides ? graph.literals.slice() : graph.literals;
		const fixed = new Int32Array(catalog.variables.length);
		for (const [id, value] of Object.entries(overrides ?? {})) {
			const index = graph.ids.get(id);
			if (index !== undefined) fixed[index] = literals.push(value);
		}
		return { ...graph, literals, fixed };
	};
	let graph: ReturnType<typeof prepare> | undefined;
	return (id: string, modes: ModeSelection = defaults): ResolvedValue | undefined => {
		graph ??= prepare();
		const index = graph.ids.get(id);
		if (index === undefined) return undefined;
		let values = cache.get(modes);
		if (!values) {
			const selection = Int32Array.from(catalog.collections, collection => collection.modes.findIndex(mode => mode.id === modes[collection.id]));
			values = canvasRuntime().resolveVariables(graph.rows, selection, graph.fixed);
			cache.set(modes, values);
		}
		const ref = values[index];
		if (ref < 0) fail();
		return ref ? graph.literals[ref - 1] : undefined;
	};
}

type VariableResolver = ReturnType<typeof createCanvasVariableResolver>;
const hasLimits = canvasTreeSome(shape => !!shape.sizeLimits);

export function resolveCanvasResources(shapes: readonly CanvasShape[], resources: CanvasResources = emptyCanvasResources, scope?: { modes: ModeSelection; resolve: VariableResolver; }): readonly CanvasShape[] {
	const catalog = getCanvasResourceCatalog(resources);
	if (!catalog.styles.length && !catalog.variables.length && !hasLimits(shapes)) return shapes;
	const batch = canvasBindingResolver(resources, catalog, scope?.resolve);
	const visit = (shapes: readonly CanvasShape[], inherited: ModeSelection) => {
		for (const shape of shapes) {
			const modes = shape.variableModes ? { ...inherited, ...shape.variableModes } : inherited;
			batch.add(shape, modes);
			if ('children' in shape) visit(shape.children, modes);
		}
	};
	visit(shapes, scope?.modes ?? resources.modes ?? {});
	const updates = new Map<CanvasShape, CanvasShape>();
	batch.apply((shape, next) => updates.set(shape, next));
	return updates.size ? mapCanvasShapes(shapes, shape => updates.get(shape) ?? shape) : shapes;
}

// A mode changes the selection, never the catalog. Hold one compiled graph
// per immutable snapshot and isolate callers supplying temporary overrides.
type Catalog = ReturnType<typeof getCanvasResourceCatalog>;
const bindingIndex = new WeakCachedFunction((catalog: Catalog) => ({
	styles: new Map(catalog.styles.map(style => [style.id, style])),
	defaults: new Map(catalog.collections.map(collection => [collection.id, collection.defaultMode])),
	resolve: createCanvasVariableResolver(catalog),
}));

/** A mode change reuses the checked catalog. Compare resolved values, since an
 * alias can select a different collection and a local mode can mask the edit. */
export function canvasBindingResolver(resources: CanvasResources, catalog: Catalog, resolver?: VariableResolver) {
	const { styles, defaults, resolve: shared } = bindingIndex.get(catalog);
	const resolve = resolver ?? (snapshots.has(resources) ? shared : createCanvasVariableResolver(catalog));
	type Values = Record<string, ResolvedValue>;
	interface Plan { styles: { index: number; copy: string[]; mode?: string; set: Values; }[]; set: Values; }
	const assign = (shape: CanvasShape, set: Values) => {
		for (const [property, value] of Object.entries(set)) shape = setCanvasProperty(shape, property as CanvasBindableProperty, value);
		return shape;
	};
	interface Source { style: CanvasStyle; expected: string; run?: number; }
	const pending: { shape: CanvasShape; original: CanvasShape; sources: Source[]; }[] = [];
	const inputs: object[] = [];
	const add = (shape: CanvasShape, modes: ModeSelection, before?: ModeSelection, original = shape): void => {
		const runs = shape.kind === 'text' ? shape.textRuns : undefined;
		if (!shape.bindings && !shape.styleBindings && !shape.sizeLimits && !runs?.some(run => run.styleId)) return;
		const pairs = (bindings?: CanvasBindings) => bindings && Object.fromEntries(Object.entries(bindings).map(([key, id]) =>
			[key, before ? [resolve(id, modes), resolve(id, before)] : [resolve(id, modes)]]));
		const sources: Source[] = [];
		for (const [expected, id] of Object.entries(shape.styleBindings ?? {})) {
			const style = styles.get(id);
			if (style) sources.push({ style, expected });
		}
		runs?.forEach(({ styleId }, run) => {
			const style = styleId && styles.get(styleId);
			if (style) sources.push({ style, expected: 'text', run });
		});
		pending.push({ shape, original, sources });
		inputs.push({
			kind: shape.kind, layout: shape.kind === 'frame' && !!shape.autoLayout, compare: !!before, limits: shape.sizeLimits, bindings: pairs(shape.bindings),
			styles: sources.map(({ style, expected, run }) => {
				const collection = style.modeEffects?.collectionId;
				return {
					kind: style.kind, expected, run, overrides: run === undefined ? undefined : runs![run].overrides,
					fields: canvasStyleFields[style.kind], bindings: pairs(style.bindings),
					...(collection && { modes: Object.keys(style.modeEffects!.values), mode: modes[collection], previous: before?.[collection], fallback: defaults.get(collection) }),
				};
			})
		});
	};
	const project = (shape: CanvasShape, sources: Source[], plan: Plan): CanvasShape => {
		const runs = shape.kind === 'text' ? shape.textRuns : undefined;
		let next = shape;
		let updated: CanvasTextRun[] | undefined;
		for (const { index, copy, mode, set } of plan.styles) {
			const { style, run } = sources[index];
			const fields = run === undefined ? { ...next } : { ...runs![run].style };
			for (const key of copy) {
				if (Object.hasOwn(style.values, key)) Reflect.set(fields, key, Reflect.get(style.values, key));
				else Reflect.deleteProperty(fields, key);
			}
			if (run === undefined) {
				if (mode) Reflect.set(fields, 'effects', style.modeEffects!.values[mode]);
				next = assign(fields as CanvasShape, set);
			} else {
				const target = updated ??= runs!.slice();
				target[run] = { ...runs![run], style: { ...fields, ...set } as CanvasTextStyle };
			}
		}
		next = assign(next, plan.set);
		return updated && next.kind === 'text' ? { ...next, textRuns: updated } : next;
	};
	const apply = (accept: (shape: CanvasShape, next: CanvasShape) => void) => {
		if (!inputs.length) return;
		const plans: (Plan | null)[] = JSON.parse(canvasRuntime().projectBindingBatch(JSON.stringify(inputs)));
		plans.forEach((plan, i) => {
			if (!plan) return;
			const { shape, original, sources } = pending[i];
			const next = project(shape, sources, plan);
			if (next !== shape && !structuralEquals(shape, next)) accept(original, next);
		});
	};
	return { add, apply };
}

export function parseCanvasResources(value: unknown, readLibraryDocument: (value: unknown) => CanvasDocument, shapes: readonly CanvasShape[] = []): CanvasResources {
	if (!isRecord(value) || !Array.isArray(value.libraries)) fail();
	const libraries = value.libraries.map((entry: unknown) => {
		if (!isRecord(entry)) fail();
		const document = readLibraryDocument(entry.document);
		if (document.resources?.libraries.length) fail();
		return { ...entry, document };
	});
	const resources = { ...value, libraries } as unknown as CanvasResources;
	validateCanvasResources(resources, shapes);
	return resources;
}

export function validateCanvasResources(resources: CanvasResources, shapes: readonly CanvasShape[] = []): void {
	// Keep documents and geometry in the host. Only subscribed fields cross the boundary.
	const subscribers: Pick<CanvasShape, 'bindings' | 'styleBindings'>[] = [];
	const visit = (shape: CanvasShape): void => {
		if (shape.bindings || shape.styleBindings) subscribers.push({ bindings: shape.bindings, styleBindings: shape.styleBindings });
		if (shape.kind === 'frame' || shape.kind === 'group') shape.children.forEach(visit);
	};
	shapes.forEach(visit);
	const libraries = resources.libraries.map(({ document, ...metadata }) => {
		document.shapes.forEach(visit);
		return { ...metadata, document: document.documentId };
	});
	const catalog = { ...resources, ...getCanvasResourceCatalog(resources), libraries };
	const input = { catalog, subscribers, fields: canvasStyleFields, types: canvasPropertyTypes, guidanceLimit: maxDesignGuidanceLength, usageLimit: maxTokenUsageLength };
	if (!canvasRuntime().validCanvasRecord('catalog', JSON.stringify(input))) fail();
}
