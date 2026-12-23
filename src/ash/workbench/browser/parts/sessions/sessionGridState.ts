import type { SerializedGridDescriptor } from '../../../../base/browser/ui/grid/grid.js';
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
	| Omit<Extract<SerializedGridDescriptor, { type: 'leaf'; }>, 'data'> & { readonly data: { readonly id: string; }; }
	| Omit<Extract<SerializedGridDescriptor, { type: 'branch'; }>, 'children'> & { readonly children: readonly SessionGridNode[]; };

export interface ISessionGridRestoreState {
	readonly layout?: SessionGridNode;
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
	readonly onDidChangeLayout: Event<SessionGridNode>;
	serialize(): SessionGridNode | undefined;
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

function saveSessionGridLayout(storage: IStorageService, layout: SessionGridNode): void {
	storage.store(layoutStorageKey, JSON.stringify({ version: 3, layout }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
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
function parseStoredLayout(value: unknown): SessionGridNode {
	if (!isRecord(value) || (value.version !== 2 && value.version !== 3)) throw new TypeError('Invalid stored Sessions grid state');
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
	const visit = (node: unknown, parentOrientation?: Orientation, depth = 0): SessionGridNode => {
		if (!isRecord(node)) throw new TypeError('Invalid stored Sessions grid node');
		const priority = node.priority === 'normal' ? LayoutPriority.Normal : node.priority === 'low' ? LayoutPriority.Low : node.priority === 'high' ? LayoutPriority.High : node.priority;
		const orientation = node.orientation === 'vertical' ? Orientation.VERTICAL : node.orientation === 'horizontal' ? Orientation.HORIZONTAL : node.orientation;
		if (depth > 64 || typeof node.size !== 'number' || !Number.isFinite(node.size) || node.size < 0
			|| (priority !== LayoutPriority.Low && priority !== LayoutPriority.Normal && priority !== LayoutPriority.High)) throw new TypeError('Invalid stored Sessions grid geometry');
		if (node.type === 'leaf') {
			const reference = isRecord(node.data) ? value.version === 2 ? node.data.groupId : node.data.id : undefined;
			const id = typeof reference === 'string' && value.version === 2 ? groups.get(reference) : reference;
			if (typeof id !== 'string' || !id.length || seen.has(id) || typeof node.visible !== 'boolean') throw new TypeError('Invalid stored Sessions grid reference');
			seen.add(id);
			return { type: 'leaf', data: { id }, size: node.size, priority, visible: node.visible };
		}
		if (node.type !== 'branch' || (orientation !== Orientation.HORIZONTAL && orientation !== Orientation.VERTICAL) || orientation === parentOrientation
			|| !Array.isArray(node.children) || !node.children.length) throw new TypeError('Invalid stored Sessions grid branch');
		return { type: 'branch', orientation, size: node.size, priority, children: node.children.map(child => visit(child, orientation, depth + 1)) };
	};
	const layout = visit(value.layout);
	if (value.version === 2 && seen.size !== groups.size) throw new TypeError('Incomplete stored Sessions grid bindings');
	return layout;
}
