// Install via page.evaluate after the active TextModel has been captured as window.m.
// Only instrument diagnostic runs. The callback sources here come from synthetic fixtures.
export function installListenerProbe() {
	const prototype = Object.getPrototypeOf(window.m.changeEmitter);
	const original = prototype.deliver;
	const ids = new WeakMap();
	const stack = [];
	let next = 0;
	window.listenerSources = {};
	prototype.deliver = function (registration, event) {
		if (!registration.isActive || !window.edit || (!stack.length && this !== window.m?.changeEmitter)) {
			return original.call(this, registration, event);
		}
		let id = ids.get(registration);
		if (!id) {
			ids.set(registration, id = ++next);
			window.listenerSources[id] = String(registration.listener).slice(0, 300);
		}
		const parent = stack.at(-1);
		const row = { id, parent: parent?.id, depth: stack.length + 1, children: 0 };
		(window.sample.calls ??= []).push(row);
		stack.push(row);
		const start = performance.now();
		try {
			return original.call(this, registration, event);
		} finally {
			row.ms = performance.now() - start;
			stack.pop();
			if (parent) parent.children += row.ms;
		}
	};
}

export function summarizeListeners({ edits, sources }) {
	const stats = new Map();
	for (const { calls } of edits) {
		if (!calls?.length) throw new Error('Missing changeEmitter deliveries');
		const seen = new Set();
		for (const { id, parent, depth, ms, children } of calls) {
			let item = stats.get(id);
			if (!item) {
				item = { id, source: sources[id], count: 0, repeated: 0, inclusiveMs: 0, selfMs: 0, maxDepth: 0, parents: {} };
				stats.set(id, item);
			}
			item.count++;
			if (seen.has(id)) item.repeated++;
			seen.add(id);
			item.inclusiveMs += ms;
			item.selfMs += ms - children;
			item.maxDepth = Math.max(item.maxDepth, depth);
			item.parents[parent ?? 'root'] = (item.parents[parent ?? 'root'] ?? 0) + 1;
		}
	}
	return [...stats.values()].sort((a, b) => b.selfMs - a.selfMs);
}

if (import.meta.main) {
	const { readFileSync } = await import('node:fs');
	const files = JSON.parse(readFileSync(process.argv[2], 'utf8'));
	console.log(JSON.stringify(files.map(file => ({ n: file.n, keys: file.edits.length, listeners: summarizeListeners(file) })), null, 2));
}
