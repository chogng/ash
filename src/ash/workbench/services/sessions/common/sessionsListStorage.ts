import { type IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

// Keep manual positions. A newly discovered section follows its predecessor
// in the default order, so new groups still appear first after a manual sort.
export function resolveSectionOrder(persisted: readonly string[], defaultOrderedIds: readonly string[]): string[] {
	const visible = new Set(defaultOrderedIds);
	const placed = new Set(persisted.filter(id => visible.has(id)));
	const leading: string[] = [];
	const following = new Map<string, string[]>();
	let tail = leading;
	for (const id of visible) {
		if (placed.has(id)) {
			tail = [];
			following.set(id, tail);
		} else {
			tail.push(id);
		}
	}
	return [...leading, ...Array.from(placed).flatMap(id => [id, ...following.get(id)!])];
}

export function resolveSessionOrder(persisted: readonly string[], defaultOrderedIds: readonly string[]): string[] {
	const visible = new Set(defaultOrderedIds);
	return [...new Set([...persisted, ...defaultOrderedIds])].filter(id => visible.has(id));
}

export function readStoredOrder(storage: IStorageService, key: string): string[] {
	try {
		const value: unknown = JSON.parse(storage.get(key, StorageScope.PROFILE) ?? '[]');
		return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0))] : [];
	} catch {
		return [];
	}
}

export function storeReorderedIds(storage: IStorageService, key: string, visibleIds: readonly string[], id: string, targetId: string, position?: 'before' | 'after'): void {
	const persisted = readStoredOrder(storage, key);
	// The caller supplies the rendered order, already resolved for sections or rows.
	const order = [...visibleIds];
	const from = order.indexOf(id);
	const to = order.indexOf(targetId);
	if (from < 0 || to < 0 || from === to) {
		return;
	}
	order.splice(from, 1);
	const index = position ? order.indexOf(targetId) + (position === 'after' ? 1 : 0) : to;
	order.splice(index, 0, id);

	// Replace only the visible slots so a disconnected provider retains its ordering.
	const visible = new Set(visibleIds);
	const merged = [...new Set([...persisted, ...visibleIds])];
	let next = 0;
	const result = merged.map(entry => visible.has(entry) ? order[next++]! : entry);
	storage.store(key, JSON.stringify(result), StorageScope.PROFILE, StorageTarget.USER);
}
