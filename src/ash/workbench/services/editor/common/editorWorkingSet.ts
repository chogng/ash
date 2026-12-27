import { isNonEmptyArray } from '../../../../base/common/arrays.js';
import type { EditorGroupId } from './editorState.js';
import { isSerializedEditorInput, migrateLegacyEditorId, type SerializedEditorInput } from './editorInputSerializer.js';
import { validateJsonValue, type JsonValue } from '../../../../base/common/jsonValue.js';
import type { IEditorPane, IResourceEditorInput } from '../../../common/editor.js';

/** Pane-owned, JSON-safe state scoped to one concrete editor instance. */
export interface SerializedEditorViewState {
	readonly typeId: string;
	readonly value: JsonValue;
}

export interface EditorWorkingSetEntry {
	readonly input: SerializedEditorInput;
	/** Reopening a source with another view does not change its resource input identity. */
	readonly paneId?: string;
	readonly preview: boolean;
	readonly sticky?: boolean;
	readonly viewState?: SerializedEditorViewState;
}

export interface EditorGroupWorkingSet {
	/** Stable identity used by the serialized two-dimensional layout tree. */
	readonly id?: number;
	readonly locked?: boolean;
	readonly editors: readonly EditorWorkingSetEntry[];
	readonly activeEditorIndex: number;
	/** Legacy horizontal-layout ratio retained for backward compatibility. */
	readonly size: number;
}

export type EditorLayoutNode =
	| { type: 'leaf'; data: { groupId: number; }; size: number; visible?: boolean; maximized?: boolean; }
	| { type: 'branch'; data: EditorLayoutNode[]; size: number; visible?: boolean; };

export interface EditorWorkingSetLayout {
	orientation: 0 | 1;
	width: number;
	height: number;
	root: Extract<EditorLayoutNode, { type: 'branch'; }>;
}

/** Read legacy trees only at the storage boundary, before creating any live groups. */
export function parseEditorWorkingSetLayout(value: unknown, groupIds: ReadonlySet<number>, legacyIds?: Map<string, number>): EditorWorkingSetLayout {
	const seen = new Set<number>();
	const record = (candidate: unknown) => {
		if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new TypeError('Invalid Editor Grid layout node');
		return candidate as Record<string, unknown>;
	};
	const sizeOf = (size: unknown) => {
		if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) throw new TypeError('Invalid Editor Grid layout geometry');
		return size;
	};
	const source = record(value);
	const legacy = !('root' in source);
	const axis = (v: unknown) => legacy && v === 'vertical' ? 0 : legacy && v === 'horizontal' ? 1 : v;
	const orientation = legacy && source.type === 'leaf' ? 1 : axis(source.orientation);
	if (orientation !== 0 && orientation !== 1) throw new TypeError('Invalid Editor Grid orientation');
	let maximized = false;
	const visit = (candidate: unknown, direction: number, depth: number): EditorLayoutNode => {
		const node = record(candidate);
		const size = sizeOf(node.size);
		if (depth > 64 || (legacy && ![0, 1, 2, 'normal', 'low', 'high'].includes(node.priority as number)) ||
			(node.visible !== undefined && typeof node.visible !== 'boolean')) throw new TypeError('Invalid Editor Grid layout geometry');
		const visible = node.visible === false ? { visible: false } : {};
		if (node.type === 'leaf') {
			const id = record(node.data).groupId;
			const groupId = typeof id === 'string' ? legacyIds?.get(id) : id;
			if ((legacy && typeof node.visible !== 'boolean') || !isEditorGroupId(groupId) || !groupIds.has(groupId) || seen.has(groupId)) {
				throw new TypeError('Invalid Editor Grid group reference');
			}
			if ((node.maximized !== undefined && typeof node.maximized !== 'boolean') || (node.maximized && (maximized || node.visible === false))) throw new TypeError('Invalid maximized Editor Grid group');
			seen.add(groupId);
			if (node.maximized) maximized = true;
			return { type: 'leaf', data: { groupId }, size, ...visible, ...(node.maximized && { maximized: true }) };
		}
		const children = legacy ? node.children : node.data;
		if (node.type !== 'branch' || (legacy && axis(node.orientation) !== direction) || !Array.isArray(children) || !children.length) throw new TypeError('Invalid Editor Grid branch');
		return { type: 'branch', size, ...visible, data: children.map(child => visit(child, 1 - direction, depth + 1)) };
	};
	const tree = visit(legacy ? source : source.root, orientation, 0);
	if (!seen.size || seen.size !== groupIds.size) throw new TypeError('Editor Grid layout does not contain every group');
	if (!legacy) {
		if (tree.type !== 'branch') throw new TypeError('Invalid Editor Grid root');
		return { root: tree, orientation, width: sizeOf(source.width), height: sizeOf(source.height) };
	}
	// The old root stored the primary extent. A nested split can supply the missing cross extent.
	const data = tree.type === 'branch' ? tree.data : [tree];
	const cross = Math.max(1, ...data.map(child => child.type === 'branch' ? child.data.reduce((sum, item) => sum + item.size, 0) : 0));
	return { root: { type: 'branch', data, size: cross }, orientation, width: orientation ? tree.size : cross, height: orientation ? cross : tree.size };
}

/** Prune absent groups and remap retained identities without changing the axis of nested splits. */
export function projectLayout(layout: EditorWorkingSetLayout, ids: ReadonlySet<number>, mapping?: ReadonlyMap<number, number>): EditorWorkingSetLayout | undefined {
	const visit = (node: EditorLayoutNode): EditorLayoutNode[] => {
		if (node.type === 'leaf') {
			const id = node.data.groupId;
			return ids.has(id) ? [{ ...node, data: { groupId: mapping?.get(id) ?? id } }] : [];
		}
		const data = node.data.flatMap(visit);
		if (!data.length) return [];
		if (data.length === 1) {
			const child = data[0]!;
			if (child.type === 'leaf') return [{ ...child, size: node.size }];
			const sum = child.data.reduce((total, item) => total + item.size, 0);
			return child.data.map(item => ({ ...item, size: sum ? item.size * node.size / sum : node.size / child.data.length }));
		}
		return [{ ...node, data }];
	};
	const data = layout.root.data.flatMap(visit);
	if (!data.length) return undefined;
	if (data.length === 1 && data[0]!.type === 'branch') return { ...layout, orientation: layout.orientation ? 0 : 1, root: data[0]! };
	return { ...layout, root: { ...layout.root, data } };
}

/** Serializable editor groups, tabs, preview state, selection, and layout. */
export interface EditorWorkingSet {
	readonly id: string;
	readonly activeGroupIndex: number;
	readonly groups: readonly EditorGroupWorkingSet[];
	/** Exact nested editor-group geometry. Absent in legacy linear working sets. */
	readonly layout?: EditorWorkingSetLayout;
}

export type EditorWorkingSetTarget = EditorWorkingSet | 'empty';

/** Coordinates saved-tab loading with explicit opens during Workbench startup. */
export interface StartupEditorRestoration {
	readonly beforeEditors: (restoreTargetState?: StartupEditorViewState) => Promise<void>;
	readonly waitForOpen: () => Promise<void>;
	readonly hasOpened: () => boolean;
	readonly ownsResource: (resource: string) => boolean;
}

export type StartupEditorViewState = (pane: IEditorPane, input: IResourceEditorInput) => void;

export interface ApplyEditorWorkingSetOptions {
	/** Allocate fresh IDs when a snapshot can overlap live groups in another Part. */
	readonly allocateNewGroupIds?: boolean;
	readonly preserveFocus?: boolean;
	/** Session restoration omits empty groups before creating their Grid views. */
	readonly excludeEmptyGroups?: boolean;
	/** Retained groups stay alive while the remaining groups restore their document working set. */
	readonly preserveGroups?: readonly number[];
	readonly startup?: StartupEditorRestoration;
}

/** Normalize persisted group identities and validate every document before a host mutates live groups. */
export function parseEditorWorkingSet(value: EditorWorkingSet, lastGroupId: number): EditorWorkingSet {
	if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !value.id.trim()) {
		throw new TypeError('Invalid editor working set');
	}
	if (!isNonEmptyArray(value.groups) || !Number.isInteger(value.activeGroupIndex) || value.activeGroupIndex < 0 || value.activeGroupIndex >= value.groups.length) {
		throw new TypeError('Invalid editor working set groups');
	}
	value = migrateWorkingSetGroupIds(value, lastGroupId);
	let sizeTotal = 0;
	const groupIds = new Set<EditorGroupId>();
	for (const group of value.groups) {
		if (!group || typeof group !== 'object' || !Array.isArray(group.editors) || !Number.isInteger(group.activeEditorIndex) || group.activeEditorIndex < -1 || group.activeEditorIndex >= group.editors.length || (group.locked !== undefined && typeof group.locked !== 'boolean') || !Number.isFinite(group.size) || group.size < 0) {
			throw new TypeError('Invalid editor group working set');
		}
		if (group.id !== undefined) {
			if (!isEditorGroupId(group.id) || groupIds.has(group.id)) throw new TypeError('Invalid editor working set group ID');
			groupIds.add(group.id);
		}
		for (const editor of group.editors) {
			if (!editor || typeof editor !== 'object' || typeof editor.preview !== 'boolean' || (editor.sticky !== undefined && typeof editor.sticky !== 'boolean') || (editor.sticky === true && editor.preview) || !isSerializedEditorInput(editor.input)) {
				throw new TypeError('Invalid editor working set entry');
			}
			if (editor.paneId !== undefined && (typeof editor.paneId !== 'string' || !editor.paneId.trim() || editor.paneId.length > 256)) {
				throw new TypeError('Invalid editor working set pane ID');
			}
			if (editor.viewState !== undefined) {
				if (!editor.viewState || typeof editor.viewState !== 'object' || typeof editor.viewState.typeId !== 'string' || !/^[A-Za-z][A-Za-z0-9._-]{0,127}$/u.test(editor.viewState.typeId) || !('value' in editor.viewState)) {
					throw new TypeError('Invalid editor working set view state');
				}
				validateJsonValue(editor.viewState.value, { path: 'editor working set view state' });
			}
		}
		sizeTotal += group.size;
	}
	// Pane selection is stored separately from the resource input. Migrate both
	// persistence fields before resolving a retired editor during restoration.
	value = {
		...value, groups: value.groups.map(group => ({
			...group,
			editors: group.editors.map(editor => {
				const paneId = migrateLegacyEditorId(editor.paneId);
				return paneId === editor.paneId ? editor : { ...editor, paneId };
			}),
		}))
	};
	if (value.layout !== undefined) {
		if (groupIds.size !== value.groups.length) throw new TypeError('Editor Grid layout requires an ID for every group');
		return { ...value, layout: parseEditorWorkingSetLayout(value.layout, groupIds) };
	}
	if (sizeTotal === 0) {
		// A snapshot of hidden groups can have no measurable area for the legacy split.
		const size = 1 / value.groups.length;
		return { ...value, groups: value.groups.map(group => ({ ...group, size })) };
	}
	return value;
}

/** Old snapshots name groups with strings. Resolve those names once before restoring live groups. */
function migrateWorkingSetGroupIds(value: EditorWorkingSet, lastGroupId: number): EditorWorkingSet {
	if (!value.groups.some(group => group && typeof group.id === 'string')) return value;
	const ids = new Map<string, number>();
	let nextId = Math.max(lastGroupId, ...value.groups.map(group => isEditorGroupId(group?.id) ? group.id : 0));
	const groups = value.groups.map(group => {
		const id: unknown = group?.id;
		if (typeof id !== 'string') return group;
		if (!id.length || id.length > 128 || ids.has(id) || !Number.isSafeInteger(nextId + 1)) throw new TypeError('Invalid legacy editor group ID');
		ids.set(id, ++nextId);
		return { ...group, id: nextId };
	});
	const layout = value.layout && parseEditorWorkingSetLayout(value.layout, new Set(groups.map(group => group.id!)), ids);
	return { ...value, groups, layout };
}

export function isEditorGroupId(value: unknown): value is EditorGroupId {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
