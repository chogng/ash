import type { ISerializedGrid, ISerializedLeafNode, ISerializedBranchNode } from '../../../../base/browser/ui/grid/grid.js';
import { Orientation } from '../../../../base/browser/ui/sash/sash.js';
import { LayoutPriority } from '../../../../base/browser/ui/splitview/splitview.js';
import type { Event } from '../../../../base/common/event.js';
import { combinedDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { isRecord } from '../../../../base/common/types.js';
import { StorageScope, StorageTarget, WillSaveStateReason, type IStorageService } from '../../../../platform/storage/common/storage.js';
import type { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';

const layoutStorageKey = 'sessions.gridState';
const legacyLayoutStorageKeys = ['sessions.gridState.code', 'sessions.gridState.chat'] as const;

export type SessionGridNode =
	| (ISerializedLeafNode & { data: { id: string; }; })
	| (Omit<ISerializedBranchNode, 'data'> & { data: SessionGridNode[]; });

export interface SessionGridSnapshot extends ISerializedGrid {
	root: Extract<SessionGridNode, { type: 'branch'; }>;
}

export interface ISessionGridRestoreState {
	readonly layout?: SessionGridSnapshot;
	readonly widths?: ReadonlyMap<string, number>;
}

export function loadSessionGridLayout(storage: IStorageService): ISessionGridRestoreState {
	try {
		return readSessionGridLayout(storage);
	} catch (error) {
		console.warn('Failed to restore Sessions grid state', error);
		return {};
	}
}

function readSessionGridLayout(storage: IStorageService): ISessionGridRestoreState {
	const raw = storage.get(layoutStorageKey, StorageScope.WORKSPACE);
	if (raw !== undefined) {
		const value: unknown = JSON.parse(raw);
		return isRecord(value) && value.version === 1
			? { widths: parseStoredWidths(value) }
			: { layout: parseStoredLayout(value) };
	}

	const widths = new Map<string, number>();
	for (const key of legacyLayoutStorageKeys) {
		const legacy = storage.get(key, StorageScope.WORKSPACE);
		if (legacy !== undefined) {
			for (const [id, width] of parseStoredWidths(JSON.parse(legacy))) {
				widths.set(id, width);
			}
		}
	}
	return widths.size ? { widths } : {};
}

/** Writes settled geometry immediately and includes it in the workspace's final save. */
export function bindSessionGridLayoutStorage(storage: IStorageService, layout: {
	readonly onDidChangeLayout: Event<SessionGridSnapshot>;
	serialize(): SessionGridSnapshot | undefined;
}, lifecycle: Pick<ILifecycleService, 'willShutdown'>): IDisposable {
	return combinedDisposable(
		layout.onDidChangeLayout(state => {
			if (!lifecycle.willShutdown) saveSessionGridLayout(storage, state);
		}),
		storage.onWillSaveState(({ reason }) => {
			// Page hide and teardown can resize the grid after the final storage flush.
			if (lifecycle.willShutdown && reason !== WillSaveStateReason.SHUTDOWN) return;
			const state = layout.serialize();
			if (state) saveSessionGridLayout(storage, state);
		}),
	);
}

function saveSessionGridLayout(storage: IStorageService, layout: SessionGridSnapshot): void {
	storage.store(layoutStorageKey, JSON.stringify({ version: 4, layout }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	for (const key of legacyLayoutStorageKeys) {
		storage.remove(key, StorageScope.WORKSPACE);
	}
}

function parseStoredWidths(value: unknown): ReadonlyMap<string, number> {
	if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.widths) || !value.widths.length) throw new TypeError('Invalid stored Sessions grid state');
	const widths = new Map<string, number>();
	for (const entry of value.widths) {
		if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id.length || widths.has(entry.id)
			|| typeof entry.width !== 'number' || !Number.isFinite(entry.width) || entry.width <= 0) throw new TypeError('Invalid stored Sessions pane width');
		widths.set(entry.id, entry.width);
	}
	return widths;
}

/** Version 2 encoded editor groups. Migration resolves them once into Session identities. */
function parseStoredLayout(value: unknown): SessionGridSnapshot {
	if (!isRecord(value) || (value.version !== 2 && value.version !== 3 && value.version !== 4)) throw new TypeError('Invalid stored Sessions grid state');
	const groups = new Map<string, string>();
	if (value.version === 2) {
		if (!Array.isArray(value.groups) || !value.groups.length) throw new TypeError('Invalid stored Sessions grid bindings');
		const ids = new Set<string>();
		for (const binding of value.groups) {
			if (!isRecord(binding) || typeof binding.groupId !== 'string' || !binding.groupId.length || binding.groupId.length > 128 || groups.has(binding.groupId)
				|| typeof binding.id !== 'string' || !binding.id.length || ids.has(binding.id)) throw new TypeError('Invalid stored Sessions grid binding');
			groups.set(binding.groupId, binding.id);
			ids.add(binding.id);
		}
	}
	const seen = new Set<string>();
	const legacy = value.version !== 4;
	const visit = (node: unknown, parentOrientation?: Orientation, depth = 0): SessionGridNode => {
		if (!isRecord(node)) throw new TypeError('Invalid stored Sessions grid node');
		const priority = node.priority === 'normal' ? LayoutPriority.Normal : node.priority === 'low' ? LayoutPriority.Low : node.priority === 'high' ? LayoutPriority.High : node.priority;
		const orientation = node.orientation === 'vertical' ? Orientation.VERTICAL : node.orientation === 'horizontal' ? Orientation.HORIZONTAL : node.orientation;
		if (depth > 64 || typeof node.size !== 'number' || !Number.isFinite(node.size) || node.size < 0
			|| (legacy && priority !== LayoutPriority.Low && priority !== LayoutPriority.Normal && priority !== LayoutPriority.High)) throw new TypeError('Invalid stored Sessions grid geometry');
		if (node.type === 'leaf') {
			const reference = isRecord(node.data) ? value.version === 2 ? node.data.groupId : node.data.id : undefined;
			const id = typeof reference === 'string' && value.version === 2 ? groups.get(reference) : reference;
			if (typeof id !== 'string' || !id.length || seen.has(id) || ((legacy || node.visible !== undefined) && typeof node.visible !== 'boolean')) throw new TypeError('Invalid stored Sessions grid reference');
			seen.add(id);
			return { type: 'leaf', data: { id }, size: node.size, ...(node.visible === false && { visible: false }) };
		}
		const children = legacy ? node.children : node.data;
		if (node.type !== 'branch' || (legacy && ((orientation !== Orientation.HORIZONTAL && orientation !== Orientation.VERTICAL) || orientation === parentOrientation))
			|| !Array.isArray(children) || !children.length) throw new TypeError('Invalid stored Sessions grid branch');
		return { type: 'branch', size: node.size, data: children.map(child => visit(child, orientation as Orientation, depth + 1)) };
	};
	if (!isRecord(value.layout)) throw new TypeError('Invalid stored Sessions layout');
	const { width, height, orientation } = value.layout;
	const root = visit(legacy ? value.layout : value.layout.root);
	if (value.version === 2 && seen.size !== groups.size) throw new TypeError('Incomplete stored Sessions grid bindings');
	if (legacy) {
		const vertical = orientation === 0 || orientation === 'vertical';
		// Old roots measured the split axis and a single session could be stored as a bare leaf.
		const data = root.type === 'branch' ? root.data : [root];
		const cross = Math.max(1, ...data.map(child => child.type === 'branch' ? child.data.reduce((total, item) => total + item.size, 0) : 0));
		return {
			root: { type: 'branch', data, size: cross },
			orientation: vertical ? Orientation.VERTICAL : Orientation.HORIZONTAL,
			width: vertical ? cross : root.size,
			height: vertical ? root.size : cross,
		};
	}
	if (root.type !== 'branch' || (orientation !== 0 && orientation !== 1) || typeof width !== 'number' || typeof height !== 'number'
		|| !Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) throw new TypeError('Invalid stored Sessions grid geometry');
	return { root, width, height, orientation };
}
