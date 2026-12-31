// Only reuse values copied here. A frozen caller-owned object can still contain mutable children.
export const snapshots = new WeakSet<object>();

/** Canvas documents and published design systems contain only plain data. */
export function snapshotCanvasValue<T>(value: T): T {
	if (!value || typeof value !== 'object' || snapshots.has(value)) return value;
	const copy = Array.isArray(value) ? value.map(snapshotCanvasValue) : { ...value };
	if (!Array.isArray(copy)) {
		for (const key of Object.keys(copy)) {
			const child = Reflect.get(copy, key);
			if (child && typeof child === 'object') Reflect.set(copy, key, snapshotCanvasValue(child));
		}
	}
	snapshots.add(copy);
	return Object.freeze(copy) as T;
}
