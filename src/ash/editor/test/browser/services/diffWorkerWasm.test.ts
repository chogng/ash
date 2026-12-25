import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { suite, test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { createDiffWorkerHandler, diffWorkerHandler, type LineMatcher, readDiffResult } from '../../../common/diff/diffWorker.js';
import type { DiffComputationRequest } from '../../../common/diff/diffComputationService.js';

function request(before: string, after: string, options: Partial<DiffComputationRequest['options']> = {}): DiffComputationRequest {
	return {
		original: { text: before, version: 1 },
		modified: { text: after, version: 2 },
		options: { ignoreTrimWhitespace: false, computeMoves: false, maxComputationTimeMs: 0, ...options },
	};
}

suite('Editor diff Wasm', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('native snapshot spans skip Wasm loading and reject malformed coordinates', async () => {
		let loads = 0;
		const worker = createDiffWorkerHandler(async () => { loads++; return () => undefined; });
		const signal = new AbortController().signal;
		const message = { request: request('left', 'right'), compactSnapshot: true };
		await worker.handleRequest({ ...message, spans: [[0, 1, 0, 1]] }, signal);
		assert.equal(loads, 0);
		await assert.rejects(async () => worker.handleRequest({ ...message, spans: [[0, 1, 2, 3]] }, signal), /alignment/);
		await assert.rejects(async () => worker.handleRequest({ ...message, spans: [[0, 2, 0, 2]], fullLengths: [4, 4] }, signal), /alignment/);
	});

	test('prepared Rust bindings preserve exact editor hunks, moves and UTF-16 inner ranges', async () => {
		const url = pathToFileURL('.build/diff/web/ash_diff.js');
		const core = await import(url.href);
		core.initSync({ module: await readFile(new URL('ash_diff_bg.wasm', url)) });
		const match: LineMatcher = core.editorLineSpans;
		let accelerated = 0;
		const handler = createDiffWorkerHandler(async () => (...args) => {
			const spans = match(...args);
			if (spans) accelerated++;
			return spans;
		});
		const cases = [
			request('a\nb\na\nc', 'b\na\nb\na'),
			request('', 'x\ny\n'), request('x\ny\n', ''),
			request('\ufeffa \n  b\n\u0085', 'a\nb \n', { ignoreTrimWhitespace: true }),
			request(' | 会话入口 👩‍💻 e\u0301 |', ' | 会话编辑器 👨‍💻 é |', { languageId: 'markdown' }),
			request('.old-name { --a-b: 5 }', '.new-type { --x-y: 6 }', { languageId: 'css' }),
			request('return a-b;', 'return x-y;', { languageId: 'typescript', computeRawChanges: true }),
			request('first\nsecond\nthird\nfourth\nfifth\nsixth', 'fourth\nfifth\nsixth\nfirst\nsecond\nthird', { computeMoves: true }),
		];
		let seed = 42;
		const next = (limit: number) => (seed = seed * 16807 % 2147483647) % limit;
		const lines = ['', 'a', 'b', '  a', '}', '/* 👍 */', '  ', 'return foo();', 'return bar();'];
		const sample = () => Array.from({ length: next(14) + 1 }, () => lines[next(lines.length)]!).join('\n');
		for (let i = 0; i < 200; i++) {
			const before = sample();
			const after = sample();
			if (before !== after) cases.push(request(before, after, { computeMoves: i % 3 === 0, ignoreTrimWhitespace: i % 2 === 0 }));
		}
		const signal = new AbortController().signal;
		for (const input of cases) {
			const reference = await diffWorkerHandler.handleRequest({ request: input }, signal);
			const result = await handler.handleRequest({ request: input }, signal);
			assert.deepEqual(readDiffResult(result, input), reference, JSON.stringify(input));
		}
		// Pure insertions/deletions and whitespace-only edits need no matcher.
		assert.ok(accelerated > 100, `only ${accelerated} requests reached the Wasm matcher`);
	});

	test('only the unmatched window crosses the boundary, with original offsets restored', async () => {
		const prefix = 'unchanged\n'.repeat(10000);
		const suffix = '\nlast\n'.repeat(2000);
		const input = request(prefix + '  context\nold' + suffix, prefix + 'context\nnew' + suffix, { ignoreTrimWhitespace: true });
		const calls: string[][] = [];
		const handler = createDiffWorkerHandler(async () => (before, after) => {
			calls.push([before, after]);
			return Uint32Array.of(0, 1, 0, 1);
		});
		const signal = new AbortController().signal;
		const result = await handler.handleRequest({ request: input }, signal);
		assert.deepEqual(result, await diffWorkerHandler.handleRequest({ request: input }, signal));
		assert.equal(readDiffResult(result, input).changes[0]?.original.startLineNumber, 10002);
		assert.deepEqual(await handler.handleRequest({ request: input, statisticsOnly: true }, signal), { additions: 1, deletions: 1 });
		assert.deepEqual(calls, [['old', 'new'], ['old', 'new']]);
	});

	test('isolated replacements transfer exact UTF-16 ranges without loading Wasm', async () => {
		const lines = Array.from({ length: 700 }, (_, i) => 'const a' + i + ' = 5;');
		const input = request(lines.join('\n'), lines.map((s, i) => i % 5 ? s : 'const b' + i + ' = 41;').join('\n'), { computeRawChanges: true });
		const signal = new AbortController().signal;
		let loaded = false;
		const handler = createDiffWorkerHandler(async () => {
			loaded = true;
			return () => undefined;
		});
		const packet = await handler.handleRequest({ request: input, compactSnapshot: true }, signal);
		assert.ok(packet instanceof ArrayBuffer);
		assert.equal(loaded, false);
		const cloned = structuredClone(packet, { transfer: [packet] });
		assert.equal(packet.byteLength, 0);
		const result = readDiffResult(cloned, input);
		assert.deepEqual(result, await diffWorkerHandler.handleRequest({ request: input }, signal));
		assert.equal(result.changes.length, 140);
		assert.equal(result.changes[0]!.innerChanges!.length, 2);
		assert.deepEqual(await handler.handleRequest({ request: input, statisticsOnly: true }, signal), { additions: 140, deletions: 140 });
	});

	test('trimmed comparison keeps the original indents in compact highlight coordinates', async () => {
		const rows = Array.from({ length: 500 }, (_, i) => '  value_' + i);
		const before = rows.join('\n');
		const after = rows.map((s, i) => i % 5 ? s.trim() + ' ' : s + ' changed').join('\n');
		const input = request(before, after, { ignoreTrimWhitespace: true });
		const signal = new AbortController().signal;
		let loaded = false;
		const accelerated = createDiffWorkerHandler(async () => {
			loaded = true;
			return () => undefined;
		});
		const result = await accelerated.handleRequest({ request: input, compactSnapshot: true }, signal);
		assert.deepEqual(readDiffResult(result, input), await diffWorkerHandler.handleRequest({ request: input }, signal));
		assert.equal(loaded, false);
	});

	test('unique sparse edits skip Wasm in both directions, even when distant rows repeat', async () => {
		const rows = Array.from({ length: 600 }, (_, i) => i % 7 ? 'line ' + i : '  }');
		const replacements = rows.map((line, i) => i % 70 ? line : 'new ' + i);
		const insertions = rows.flatMap((line, i) => i % 70 ? [line] : ['extra', 'more', line]);
		for (const changed of [replacements, insertions]) {
			for (const [a, b] of [[rows, changed], [changed, rows]] as const) {
				const input = request(a.join('\n'), b.map(line => line.trim()).join('\n'), { ignoreTrimWhitespace: true });
				const signal = new AbortController().signal;
				let loaded = false;
				const handler = createDiffWorkerHandler(async () => { loaded = true; return () => undefined; });
				const result = await handler.handleRequest({ request: input }, signal);
				assert.deepEqual(result, await diffWorkerHandler.handleRequest({ request: input }, signal));
				assert.equal(loaded, false);
			}
		}
	});

	test('ambiguous insertions and mixed edits retain the general matching order', async () => {
		const rows = Array.from({ length: 400 }, (_, i) => 'line ' + i);
		for (const middle of ['line 100', 'replacement']) {
			const changed = ['start', ...rows, 'end'];
			changed.splice(102, middle === 'replacement' ? 1 : 0, middle);
			const input = request(rows.join('\n'), changed.join('\n'));
			const signal = new AbortController().signal;
			let loaded = false;
			const handler = createDiffWorkerHandler(async () => { loaded = true; return () => undefined; });
			assert.deepEqual(await handler.handleRequest({ request: input }, signal), await diffWorkerHandler.handleRequest({ request: input }, signal));
			assert.equal(loaded, true);
		}
	});

	test('ambiguous replacements with repeated lines go through the general matcher', async () => {
		for (const variant of ['shared', 'shifted']) {
			const before = Array.from({ length: 350 }, (_, i) => 'line' + i);
			const after = before.slice();
			after[0] = variant === 'shared' ? before[1]! : before[349]!;
			after[349] = 'new';
			const input = request(before.join('\n'), after.join('\n'));
			const signal = new AbortController().signal;
			let loaded = false;
			const handler = createDiffWorkerHandler(async () => {
				loaded = true;
				return () => undefined;
			});
			assert.deepEqual(await handler.handleRequest({ request: input }, signal), await diffWorkerHandler.handleRequest({ request: input }, signal));
			assert.equal(loaded, true);
		}
	});

	test('transferred snapshots reject truncated records and out-of-bounds ranges', () => {
		const input = request('a', 'b');
		for (const words of [[], [1, 2], [1, 2, 1, 2, 0xffffffff], [1, 3, 1, 3, 0], [1, 2, 1, 2, 1, 1, 1, 3, 1, 1, 2]]) {
			assert.throws(() => readDiffResult(Uint32Array.from(words).buffer, input), RangeError);
		}
	});

	test('load failures, traps, budget exhaustion and invalid coordinates fall back to TS', async () => {
		const message = { request: request('a\nsame', 'b\nsame') };
		const signal = new AbortController().signal;
		const expected = await diffWorkerHandler.handleRequest(message, signal);
		for (const loader of [
			async () => { throw new Error('unavailable'); },
			async () => () => { throw new Error('trap'); },
			async () => () => undefined,
			async () => () => Uint32Array.of(0, 3, 0, 1),
			async () => () => Uint32Array.of(0, 1, 0),
			async () => () => new Uint32Array(),
		]) {
			const handler = createDiffWorkerHandler(loader);
			assert.deepEqual(await handler.handleRequest(message, signal), expected);
		}
	});

	test('lone UTF-16 surrogates are never converted to replacement characters', async () => {
		let loaded = false;
		const handler = createDiffWorkerHandler(async () => {
			loaded = true;
			return () => new Uint32Array();
		});
		const input = request('\ud800', '\ufffd');
		const result = await handler.handleRequest({ request: input }, new AbortController().signal);
		assert.equal(readDiffResult(result, input).changes.length, 1);
		assert.equal(loaded, false);
	});

	test('cancellation wins during module loading and after synchronous matching', async () => {
		const message = { request: request('a', 'b') };
		const pending = createDiffWorkerHandler(() => new Promise<LineMatcher>(() => { }));
		const first = new AbortController();
		const result = pending.handleRequest(message, first.signal);
		first.abort();
		await assert.rejects(result);
		const second = new AbortController();
		const active = createDiffWorkerHandler(async () => () => {
			second.abort();
			return Uint32Array.of(0, 1, 0, 1);
		});
		await assert.rejects(active.handleRequest(message, second.signal), { name: 'AbortError' });
	});

	test('the computation budget includes module loading', async () => {
		const handler = createDiffWorkerHandler(() => new Promise<LineMatcher>(() => { }));
		const input = request('a', 'b', { maxComputationTimeMs: 1 });
		const result = await handler.handleRequest({ request: input }, new AbortController().signal);
		assert.equal(readDiffResult(result, input).hitTimeout, true);
	});
});
