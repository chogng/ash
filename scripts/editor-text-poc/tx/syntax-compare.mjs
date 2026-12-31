// Read matching Desktop runs from the report directory. Fail on partial or mismatched runs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const [directory = '.build/editor-perf/syntax-crate', factsDirectory] = args.filter(arg => !arg.startsWith('--'));
const pair = args.includes('--textmate-pair');
const selected = args.filter(arg => arg.startsWith('--') && arg !== '--textmate-pair').map(arg => arg.slice(2));
assert.ok(selected.every(s => ['function', 'prefix', 'expression', 'divide', 'shift', 'nullish', 'optional', 'call', 'literal', 'comment', 'commentCode', 'commentBody', 'commentFar', 'commentLong', 'toggle', 'identifier', 'append'].includes(s)));
const scenarios = selected.length ? selected : ['toggle', 'identifier'];
function rows(product, scenario, source = directory) {
	const file = join(source, product + '-' + scenario + '.jsonl');
	const data = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
	assert.ok(data.every(row => row.scenario === scenario), file);
	return data;
}

function p95(samples, value) {
	const times = samples.map(value).sort((a, b) => a - b);
	assert.ok(times.every(t => Number.isFinite(t) && t >= 0));
	return times[Math.ceil(times.length * .95) - 1].toFixed(1);
}

console.log('## Interactive Recovery · model tokens only · P95 (ms)\n');
console.log('Keydown to current-version token accuracy. Brackets, input response and paint are not observed.\n');
const headers = pair ? ['VS Code JS + Oniguruma WASM', 'VS Code TextMate WASM'] : ['VS Code 24 microtask'];
console.log('| Scenario | Lines | Buffer | ' + headers.join(' | ') + ' | Ash 24 microtask | Ash 24 event | Ash visible | Reused | Local | WASM parse | RPC | Queue | Native parse | Query | Apply |');
console.log('|---|---:|---|' + '---:|'.repeat(headers.length + 11));
let build;
for (const scenario of scenarios) {
	const vs = (pair ? ['js', 'wasm'] : ['']).map(engine => {
		const data = rows('vscode', scenario, join(directory, engine));
		build ??= data[0].build;
		assert.ok(build && data.every(r => r.build === build), 'Mismatched VS Code builds');
		assert.ok(data.every(r => r.textMate === (engine || data[0].textMate)), 'Mismatched TextMate implementations');
		return data;
	});
	const ash = rows('ash', scenario);
	for (const n of [6343, 201040]) {
		const references = vs.map(data => data.filter(r => r.n === n));
		const { rounds, keys } = references[0].at(-1);
		assert.ok(rounds >= 20 && keys > 0);
		const times = references.map(reference => {
			assert.equal(reference.at(-1).rounds, rounds);
			assert.equal(reference.at(-1).keys, keys);
			assert.equal(reference.length, rounds + 1);
			const samples = reference.slice(0, rounds);
			for (const [i, r] of samples.entries()) {
				assert.equal(r.round, i);
				assert.equal(r.version, 3 + (i + 1) * keys);
				assert.ok(r.tokens > 1);
			}
			return p95(samples, r => r.recoveryMs);
		});
		for (const backend of ['typescript', 'rust']) {
			const run = ash.filter(r => r.n === n && r.backend === backend);
			assert.equal(run.at(-1).rounds, rounds);
			assert.equal(run.at(-1).keys, keys);
			assert.equal(run.length, rounds + 1);
			const samples = run.slice(0, rounds);
			for (const [i, r] of samples.entries()) {
				assert.equal(r.round, i);
				assert.equal(r.version, 3 + (i + 1) * keys);
				if (pair) assert.ok(Number.isFinite(r.microtaskMs), 'Paired runs require Ash --microtask');
				assert.equal([r.local, r.reuse, r.query].filter(Boolean).length, 1);
				const source = r.local ?? r.reuse ?? r.query;
				assert.equal(source.version, r.version);
				assert.ok(source.completed && source.execution === (r.local ? 'wasm' : 'rust'));
				if (r.local) assert.equal(r.local.operation, 'local');
				if (r.reuse) assert.equal(r.reuse.operation, 'reuse');
			}
			const rpc = samples.filter(r => r.query);
			const local = samples.filter(r => r.local);
			const microtask = samples.some(r => r.microtaskMs !== undefined) ? p95(samples, r => r.microtaskMs) : '—';
			const metrics = [microtask, p95(samples, r => r.commonMs), p95(samples, r => r.recoveryMs), samples.filter(r => r.reuse).length,
				local.length, local.length ? p95(local, r => r.local.duration) : '—', rpc.length,
				...[r => r.query.queueMs, r => r.parseMs, r => r.query.duration, r => r.query.applyMs]
					.map(value => rpc.length ? p95(rpc, value) : '—')];
			console.log('| ' + [scenario, n, backend, ...times, ...metrics].join(' | ') + ' |');
		}
	}
}

console.log('\n## Background Completion\n');
console.log('VS Code document completion is unmeasured. The optional Ash run requests facts after visible recovery. Both clocks start at the final keydown.');
if (factsDirectory) {
	const scenario = scenarios.at(-1);
	const data = rows('ash', scenario, factsDirectory);
	console.log('\n| Lines | Buffer | Visible P95 (ms) | Structure P95 (ms) |');
	console.log('|---:|---|---:|---:|');
	for (const n of [6343, 201040]) {
		for (const backend of ['typescript', 'rust']) {
			const samples = data.filter(row => row.n === n && row.backend === backend);
			const { rounds, keys } = samples.pop();
			assert.ok(rounds >= 20 && keys > 0);
			assert.equal(samples.length, rounds);
			for (const [i, row] of samples.entries()) {
				assert.equal(row.round, i);
				assert.equal(row.version, 3 + (i + 1) * keys);
				assert.equal(row.facts.version, row.version);
				assert.equal(row.facts.model, (row.local ?? row.reuse ?? row.query).model);
				assert.ok(row.facts.completed && row.facts.execution === 'rust');
				assert.ok(row.structureMs >= row.recoveryMs);
				if (['function', 'append', 'expression', 'divide', 'shift', 'nullish', 'optional', 'call'].includes(scenario)) {
					assert.equal(row.symbols, 1);
					assert.equal(row.folds, 1);
					assert.equal(row.diagnostics, 0);
				}
			}
			console.log('| ' + [n, backend, p95(samples, r => r.recoveryMs), p95(samples, r => r.structureMs)].join(' | ') + ' |');
		}
	}
}
