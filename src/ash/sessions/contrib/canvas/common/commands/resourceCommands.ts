import { structuralEquals } from '../../../../../base/common/equals.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { CanvasAsset, CanvasShape } from '../model/canvasDocument.js';
import { flattenCanvasShapes, mapCanvasShapes } from '../model/canvasShapes.js';
import type { CanvasModel } from '../model/canvasModel.js';
import { withDesignSystems } from '../model/canvasDesignTokens.js';
import { affectedCanvasVariables, createCanvasVariableResolver, canvasPropertyTypes, canvasStyleFields, emptyCanvasResources, getCanvasResourceCatalog, normalizeCanvasProperty, supportsCanvasProperty, validateCanvasResources, type CanvasBindableProperty, type CanvasLibrary, type CanvasResources, type CanvasStyle, type CanvasStyleKind, type CanvasVariableType, type CanvasVariableValue } from '../model/canvasResources.js';

/** Resource edits, reference updates and library acceptance cross one document history boundary. */
export class ResourceCommands {
	constructor(private readonly model: CanvasModel) { }
	public get value(): CanvasResources { return this.model.value.resources ?? emptyCanvasResources; }
	private commit(resources: CanvasResources, edit?: (shape: CanvasShape) => CanvasShape, assets = this.model.value.assets): void {
		if (resources !== this.value) validateCanvasResources(resources);
		const { shapes } = this.model.value;
		this.model.applyEdit(edit ? mapCanvasShapes(shapes, edit) : shapes, assets, resources);
	}
	public addCollection(name: string): string {
		const id = generateUuid(); const mode = generateUuid();
		this.commit({ ...this.value, collections: [...this.value.collections, { id, name, modes: [{ id: mode, name: localize('sessions.design.defaultMode', 'Default') }], defaultMode: mode }] });
		return id;
	}
	public renameCollection(id: string, name: string): void { this.commit({ ...this.value, collections: this.value.collections.map(collection => collection.id === id ? { ...collection, name } : collection) }); }
	public deleteCollection(id: string): void {
		const removed = new Set(this.value.variables.filter(variable => variable.collectionId === id).map(variable => variable.id));
		this.removeVariables(removed, { ...this.value, collections: this.value.collections.filter(collection => collection.id !== id), modes: omit(this.value.modes, id) }, shape => shape.variableModes?.[id] ? { ...shape, variableModes: omit(shape.variableModes, id) } : shape);
	}
	public addMode(collectionId: string, name: string): string {
		const collection = this.value.collections.find(collection => collection.id === collectionId); if (!collection) { return ''; }
		const id = generateUuid();
		this.commit({ ...this.value, collections: this.value.collections.map(current => current.id === collectionId ? { ...current, modes: [...current.modes, { id, name }] } : current), variables: this.value.variables.map(variable => variable.collectionId === collectionId ? { ...variable, values: { ...variable.values, [id]: variable.values[collection.defaultMode] } } : variable) });
		return id;
	}
	public renameMode(collectionId: string, id: string, name: string): void { this.commit({ ...this.value, collections: this.value.collections.map(collection => collection.id === collectionId ? { ...collection, modes: collection.modes.map(mode => mode.id === id ? { ...mode, name } : mode) } : collection) }); }
	public setDefaultMode(collectionId: string, id: string): void { this.commit({ ...this.value, collections: this.value.collections.map(collection => collection.id === collectionId && collection.modes.some(mode => mode.id === id) ? { ...collection, defaultMode: id } : collection) }); }
	public deleteMode(collectionId: string, id: string): void {
		const collection = this.value.collections.find(collection => collection.id === collectionId); if (!collection || collection.modes.length < 2 || !collection.modes.some(mode => mode.id === id)) { return; }
		const modes = collection.modes.filter(mode => mode.id !== id);
		this.commit({ ...this.value, modes: this.value.modes?.[collectionId] === id ? omit(this.value.modes, collectionId) : this.value.modes, collections: this.value.collections.map(current => current.id === collectionId ? { ...current, modes, defaultMode: current.defaultMode === id ? modes[0].id : current.defaultMode } : current), variables: this.value.variables.map(variable => variable.collectionId === collectionId ? { ...variable, values: omit(variable.values, id) } : variable) }, shape => shape.variableModes?.[collectionId] === id ? { ...shape, variableModes: omit(shape.variableModes, collectionId) } : shape);
	}
	public setMode(ids: ReadonlySet<string>, collectionId: string, modeId: string): void {
		this.model.changeMode(ids, collectionId, modeId);
	}
	public addVariable(collectionId: string, name: string, type: CanvasVariableType): string {
		const collection = this.value.collections.find(collection => collection.id === collectionId); if (!collection) { return ''; }
		const id = generateUuid(); const value = type === 'color' ? '#808080' : type === 'number' ? 16 : type === 'boolean' ? true : '';
		this.commit({ ...this.value, variables: [...this.value.variables, { id, name, collectionId, type, values: Object.fromEntries(collection.modes.map(mode => [mode.id, value])) }] });
		return id;
	}
	public renameVariable(id: string, name: string): void { this.commit({ ...this.value, variables: this.value.variables.map(variable => variable.id === id ? { ...variable, name } : variable) }); }
	public setVariableValue(id: string, mode: string, value: CanvasVariableValue): void {
		this.commit({ ...this.value, variables: this.value.variables.map(variable => variable.id === id && Object.hasOwn(variable.values, mode) ? { ...variable, values: { ...variable.values, [mode]: value } } : variable) });
	}
	public deleteVariable(id: string): void { if (this.value.variables.some(variable => variable.id === id)) this.removeVariables(new Set([id]), this.value); }
	private removeVariables(ids: ReadonlySet<string>, resources: CanvasResources, edit: (shape: CanvasShape) => CanvasShape = shape => shape): void {
		// Deleting a dependency also breaks aliases at applied properties. Preserve
		// each layer's materialized value, including layers using different modes.
		if (!ids.size) { this.commit(resources, edit); return; }
		const catalog = getCanvasResourceCatalog(this.value);
		const affected = affectedCanvasVariables(catalog, ids);
		const resolve = createCanvasVariableResolver(catalog);
		const selections = new Map<string, Record<string, string>>();
		const variables = resources.variables.filter(variable => !ids.has(variable.id)).map(variable => {
			if (!affected.has(variable.id)) return variable;
			let values: Record<string, CanvasVariableValue> | undefined;
			for (const [mode, value] of Object.entries(variable.values)) {
				if (typeof value !== 'object' || !ids.has(value.alias)) continue;
				const key = variable.collectionId + ':' + mode;
				let modes = selections.get(key);
				if (!modes) {
					modes = { ...this.value.modes, [variable.collectionId]: mode };
					selections.set(key, modes);
				}
				values ??= { ...variable.values };
				values[mode] = resolve(variable.id, modes) ?? (variable.type === 'number' ? 0 : variable.type === 'boolean' ? false : variable.type === 'color' ? '#000000' : '');
			}
			return values ? { ...variable, values } : variable;
		});
		const affectedStyles = new Set<string>();
		const styles = resources.styles.map(style => {
			const bindings = withoutReferences(style.bindings, affected);
			if (bindings === style.bindings) return style;
			affectedStyles.add(style.id);
			const values = { ...style.values };
			for (const [property, id] of Object.entries(style.bindings!)) {
				if (!affected.has(id)) continue;
				const value = resolve(id, this.value.modes);
				if (value !== undefined) Reflect.set(values, property, normalizeCanvasProperty(property as CanvasBindableProperty, value));
			}
			return { ...style, values, bindings };
		});
		this.commit({ ...resources, variables, styles }, shape => {
			const bindings = withoutReferences(shape.bindings, affected);
			const styleBindings = withoutReferences(shape.styleBindings, affectedStyles);
			return edit(bindings === shape.bindings && styleBindings === shape.styleBindings ? shape : { ...shape, ...(bindings && { bindings }), ...(styleBindings && { styleBindings }) });
		});
	}

	public bind(ids: ReadonlySet<string>, property: CanvasBindableProperty, variableId: string, inheritStyle = false): void {
		const variable = getCanvasResourceCatalog(this.value, true).variables.find(variable => variable.id === variableId);
		if (variableId && (!variable || variable.type !== canvasPropertyTypes[property])) { return; }
		this.commit(this.value, shape => {
			if (!ids.has(shape.id) || !supportsCanvasProperty(shape, property)) { return shape; }
			const styles = { ...shape.styleBindings };
			if (!variableId && !inheritStyle) { for (const [kind, fields] of Object.entries(canvasStyleFields)) { if ((fields as readonly string[]).includes(property)) { Reflect.deleteProperty(styles, kind); } } }
			return { ...shape, styleBindings: styles, bindings: variableId ? { ...shape.bindings, [property]: variableId } : omit(shape.bindings, property) };
		});
	}
	public createStyle(shape: CanvasShape, kind: CanvasStyleKind, name: string): string {
		const id = generateUuid(); const style = this.captureStyle(shape, { id, kind, name, values: {} });
		this.commit({ ...this.value, styles: [...this.value.styles, style] }, current => current.id === shape.id ? { ...current, styleBindings: { ...current.styleBindings, [kind]: id }, bindings: Object.fromEntries(Object.entries(current.bindings ?? {}).filter(([key]) => !(canvasStyleFields[kind] as readonly string[]).includes(key))) } : current);
		return id;
	}
	private captureStyle(shape: CanvasShape, style: CanvasStyle): CanvasStyle {
		const fields: readonly string[] = canvasStyleFields[style.kind];
		const defaults = style.kind === 'text' ? { fontFamily: 'sans-serif', fontSize: shape.kind === 'text' ? shape.fontSize : 16, fontWeight: 400, letterSpacing: 0 } : {};
		return { ...style, values: { ...defaults, ...Object.fromEntries(fields.filter(key => Reflect.has(shape, key)).map(key => [key, Reflect.get(shape, key)])) }, bindings: Object.fromEntries(Object.entries(shape.bindings ?? {}).filter(([key]) => fields.includes(key))) };
	}
	public updateStyle(id: string, shape: CanvasShape): void { this.commit({ ...this.value, styles: this.value.styles.map(style => style.id === id ? this.captureStyle(shape, style) : style) }); }
	public renameStyle(id: string, name: string): void { this.commit({ ...this.value, styles: this.value.styles.map(style => style.id === id ? { ...style, name } : style) }); }
	public deleteStyle(id: string): void {
		const removed = new Set([id]);
		this.commit({ ...this.value, styles: this.value.styles.filter(style => style.id !== id) }, shape => {
			const styleBindings = withoutReferences(shape.styleBindings, removed);
			return styleBindings === shape.styleBindings ? shape : { ...shape, styleBindings };
		});
	}
	public applyStyle(ids: ReadonlySet<string>, kind: CanvasStyleKind, id: string): void {
		const style = getCanvasResourceCatalog(this.value, true).styles.find(style => style.id === id && style.kind === kind); if (id && !style) { return; }
		this.commit(this.value, shape => ids.has(shape.id) && (kind !== 'text' || shape.kind === 'text') && (kind !== 'grid' || shape.kind === 'frame') ? { ...shape, styleBindings: id ? { ...shape.styleBindings, [kind]: id } : omit(shape.styleBindings, kind), ...(id ? { bindings: Object.fromEntries(Object.entries(shape.bindings ?? {}).filter(([property]) => !(canvasStyleFields[kind] as readonly string[]).includes(property))) } : {}) } : shape);
	}
	public setLibraryEnabled(id: string, enabled: boolean): void { this.commit({ ...this.value, libraries: this.value.libraries.map(library => library.id === id ? { ...library, enabled } : library) }); }
	public installDesignSystems(systems: readonly CanvasLibrary[], firstFrame?: CanvasShape): void {
		const current = this.model.value;
		if (systems.some(system => system.id === current.documentId) || firstFrame && current.shapes.length) {
			throw libraryConflict();
		}
		this.model.applyEdit(firstFrame ? [firstFrame] : current.shapes, current.assets, withDesignSystems(current.resources, systems));
	}
	public acceptLibrary(library: CanvasLibrary): void {
		if (library.id === this.model.value.documentId || library.document.resources?.libraries.length) { throw libraryConflict(); }
		const libraries = [...this.value.libraries.filter(current => current.id !== library.id), library];
		const ids = new Set<string>();
		for (const current of libraries) {
			for (const shape of flattenCanvasShapes(current.document.shapes)) {
				if (ids.has(shape.id) || this.model.getShapeSlot(shape.id) !== undefined) throw libraryConflict();
				ids.add(shape.id);
			}
		}
		this.commit({ ...this.value, libraries }, undefined, mergeCanvasAssets(this.model.value.assets, library.document.assets));
	}
}

/** An asset version is immutable across publication, import and reopening. */
export function mergeCanvasAssets(existing: readonly CanvasAsset[], incoming: readonly CanvasAsset[]): readonly CanvasAsset[] {
	if (!incoming.length) return existing;
	const assets = new Map(existing.map(asset => [asset.id, asset]));
	for (const asset of incoming) {
		const old = assets.get(asset.id);
		const versions = new Map(old?.versions.map(version => [version.id, version]));
		for (const version of asset.versions) {
			const previous = versions.get(version.id);
			if (previous && !structuralEquals(previous, version)) throw libraryConflict();
			if (!previous) versions.set(version.id, version);
		}
		assets.set(asset.id, { ...asset, versions: [...versions.values()] });
	}

	return [...assets.values()];
}

function libraryConflict(): TypeError {
	return new TypeError(localize('sessions.design.libraryConflict', 'This library contains conflicting resource identities.'));
}

function withoutReferences<T extends Readonly<Record<string, string>>>(bindings: T | undefined, removed: ReadonlySet<string>): T | undefined {
	if (!bindings || !removed.size) return bindings;
	let next: T | undefined;
	for (const [key, id] of Object.entries(bindings)) {
		if (!removed.has(id)) continue;
		next ??= { ...bindings };
		Reflect.deleteProperty(next, key);
	}
	return next ?? bindings;
}

function omit<T>(value: Readonly<Record<string, T>> | undefined, key: string): Record<string, T> { return Object.fromEntries(Object.entries(value ?? {}).filter(([id]) => id !== key)); }
