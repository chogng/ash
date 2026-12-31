import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { suite, test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { LineMatcher } from '../../../common/diff/externalLinesDiffComputer.js';
import { readDiffResult } from '../../../common/diff/diffResultTransfer.js';
import { createDiffWorkerHandler } from '../../../common/diff/diffWorker.js';
import { LinesDiff } from '../../../common/diff/linesDiffComputer.js';
import type { DiffComputationRequest } from '../../../common/diff/diffComputationService.js';

const diffWorkerHandler = createDiffWorkerHandler();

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

	test('sparse mixed changes match the full algorithm, falling back for ambiguous insertions', async () => {
		const rows = Array.from({ length: 400 }, (_, i) => 'line ' + i);
		for (const middle of ['line 100', 'replacement']) {
			const changed = ['start', ...rows, 'end'];
			changed.splice(102, middle === 'replacement' ? 1 : 0, middle);
			const input = request(rows.join('\n'), changed.join('\n'));
			const signal = new AbortController().signal;
			let loaded = false;
			const handler = createDiffWorkerHandler(async () => { loaded = true; return () => undefined; });
			assert.deepEqual(await handler.handleRequest({ request: input }, signal), await diffWorkerHandler.handleRequest({ request: input }, signal));
			assert.equal(loaded, middle === 'line 100');
		}
	});

	test('balanced insertions and deletions reuse the live isolation check in both directions', async () => {
		const rows = Array.from({ length: 2000 }, (_, i) => i % 9 ? 'line ' + i : '}');
		const changed = rows.slice();
		changed.splice(1900, 1);
		changed.splice(1100, 1, 'different');
		changed.splice(100, 0, 'inserted');
		for (const [a, b] of [[rows, changed], [changed, rows]] as const) {
			const input = request(a.join('\n'), b.map(line => ' ' + line).join('\n'), { ignoreTrimWhitespace: true });
			const signal = new AbortController().signal;
			let loaded = false;
			const handler = createDiffWorkerHandler(async () => { loaded = true; return () => undefined; });
			assert.deepEqual(await handler.handleRequest({ request: input }, signal), await diffWorkerHandler.handleRequest({ request: input }, signal));
			assert.deepEqual(await handler.handleRequest({ request: input, statisticsOnly: true }, signal), { additions: 2, deletions: 2 });
			assert.equal(loaded, false);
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

	test('live edits reuse untouched character ranges and recompute merged or split replacements', async () => {
		const signal = new AbortController().signal;
		const original = ['const a = 1;', 'const b = 2;', 'const c = 3;', 'tail', 'const e = 5;'];
		const modified = ['const a = 4;', original[1]!, 'const c = 6;', 'tail', 'const e = 7;'];
		const input = () => request(original.join('\n'), modified.join('\n'));
		let calls = 0;
		const worker = createDiffWorkerHandler(async () => () => { calls++; return undefined; });
		let id = 1;
		const seed = await worker.handleRequest({ requestId: id, remember: true, request: input() }, signal);
		assert.ok(seed instanceof LinesDiff);
		const replace = async (side: 'original' | 'modified', line: number, text: string) => {
			const rows = side === 'original' ? original : modified;
			const edit = [line, 0, line, rows[line]!.length, text];
			rows[line] = text;
			const delta = { base: id, original: [], modified: [], [side]: [edit] };
			const result = await worker.handleRequest({ requestId: ++id, delta, options: input().options }, signal);
			assert.deepEqual(result, await diffWorkerHandler.handleRequest({ request: input() }, signal));
			assert.ok(result instanceof LinesDiff);
			return result.changes;
		};
		const updated = await replace('modified', 2, 'const c = "👩‍💻";');
		assert.equal(updated[0], seed.changes[0]);
		assert.notEqual(updated[1], seed.changes[1]);
		assert.equal(updated[2], seed.changes[2]);
		const merged = await replace('original', 1, 'const b = 8;');
		assert.equal(merged.length, 2);
		assert.equal(merged[1], seed.changes[2]);
		const split = await replace('original', 1, modified[1]!);
		assert.equal(split.length, 3);
		assert.equal(split[2], seed.changes[2]);
		await replace('modified', 0, original[0]!);
		assert.equal(calls, 1, 'only the initial comparison needs general line matching');
	});

	test('local matching tracks insertions and deletions on either side and translates later character ranges', async () => {
		const signal = new AbortController().signal;
		const a = ['ax', 'gap', 'bx', 'one', 'two', 'three', 'cx', 'end'];
		const b = ['ay', 'gap', 'by', 'one', 'two', 'three', 'cy', 'end'];
		let calls = 0;
		const worker = createDiffWorkerHandler(async () => () => { calls++; return undefined; });
		const input = () => request(a.join('\n'), b.join('\n'), { ignoreTrimWhitespace: true });
		let id = 1;
		const seed = await worker.handleRequest({ requestId: id, remember: true, request: input() }, signal);
		assert.ok(seed instanceof LinesDiff);
		for (const side of ['modified', 'original'] as const) {
			const rows = side === 'modified' ? b : a;
			for (const row of [2, 4]) {
				for (const insert of [true, false]) {
					const change = [row, 0, insert ? row : row + 1, 0, insert ? 'new 👩‍💻\n' : ''];
					if (insert) rows.splice(row, 0, 'new 👩‍💻');
					else rows.splice(row, 1);
					const delta = { base: id, original: [], modified: [], [side]: [change] };
					const result = await worker.handleRequest({ requestId: ++id, delta, options: input().options }, signal);
					assert.deepEqual(result, await diffWorkerHandler.handleRequest({ request: input() }, signal));
					assert.ok(result instanceof LinesDiff);
					assert.equal(result.changes[0], seed.changes[0]);
				}
			}
		}
		assert.equal(calls, 1);
	});

	test('a newly competing row invalidates an earlier unique alignment even after repeated edits', async () => {
		const signal = new AbortController().signal;
		let calls = 0;
		const worker = createDiffWorkerHandler(async () => () => { calls++; return undefined; });
		const before = 'a\ngap\nb\nend\nc';
		const input = (text: string) => request(before, 'x\ngap\n' + text + '\nend\nz', { ignoreTrimWhitespace: true });
		let id = 1;
		await worker.handleRequest({ requestId: id, remember: true, request: input('y') }, signal);
		for (const text of ['1', '2', ' a ']) {
			const delta = { base: id, original: [], modified: [[2, 0, 2, 1, text]] };
			const result = await worker.handleRequest({ requestId: ++id, delta, options: input(text).options }, signal);
			assert.deepEqual(result, await diffWorkerHandler.handleRequest({ request: input(text) }, signal));
			assert.equal(calls, text === ' a ' ? 2 : 1);
		}
	});

	test('live matching defers to Myers when an edit creates a competing match', async () => {
		const signal = new AbortController().signal;
		const input = request('a\nb\nc\nd', 'x\nb\nc\nd');
		const calls: [string, string][] = [];
		const worker = createDiffWorkerHandler(async () => (left, right) => { calls.push([left, right]); return undefined; });
		await worker.handleRequest({ requestId: 1, remember: true, request: input }, signal);
		const current = request(input.original.text, 'x\nb\na\nd');
		const result = await worker.handleRequest({
			requestId: 2, options: input.options, delta: { base: 1, original: [], modified: [[2, 0, 2, 1, 'a']] },
		}, signal);
		assert.deepEqual(calls.at(-1), ['a\nb\nc', 'x\nb\na']);
		assert.deepEqual(result, await diffWorkerHandler.handleRequest({ request: current }, signal));
	});

	test('a general search reuses only untouched character mappings with the same final boundaries', async () => {
		const signal = new AbortController().signal;
		const left = ['const a = 1;', 'gap', 'before', 'context', 'const b = 2;'];
		const right = ['const a = 3;', 'gap', 'after', 'context', 'const b = 4;'];
		const input = () => request(left.join('\n'), right.join('\n'));
		let calls = 0;
		const worker = createDiffWorkerHandler(async () => () => { calls++; return undefined; });
		let id = 1;
		const seed = await worker.handleRequest({ requestId: id, remember: true, request: input() }, signal);
		assert.ok(seed instanceof LinesDiff);
		const prior = seed.changes.at(-1)!.innerChanges![0]!;
		for (const text of ['gap', 'gap\nchanged']) {
			const delta = { base: id, original: [], modified: [[2, 0, 2, right[2]!.length, text]] };
			right.splice(2, 1, ...text.split('\n'));
			const result = await worker.handleRequest({ requestId: ++id, delta, options: input().options }, signal);
			assert.deepEqual(result, await diffWorkerHandler.handleRequest({ request: input() }, signal));
			assert.ok(result instanceof LinesDiff);
			assert.equal(result.changes[0], seed.changes[0]);
			assert.notEqual(result.changes[1], seed.changes[1]);
			const last = result.changes.at(-1)!.innerChanges![0]!;
			assert.equal(last.originalRange, prior.originalRange);
			assert.equal(last.modifiedRange.startLineNumber, right.length);
		}
		assert.equal(calls, 3);
	});

	test('the active window and edit cost guide the choice of matcher on competing rows', async () => {
		const signal = new AbortController().signal;
		for (const mode of ['spread', 'dense', 'repeated', 'clustered']) {
			const left = Array.from({ length: 1600 }, (_, i) => '  row ' + (mode === 'repeated' ? i % 3 : i));
			const right = left.slice();
			const count = mode === 'dense' ? 96 : 24;
			const stride = mode === 'clustered' ? 3 : Math.floor(left.length / (count + 1));
			for (let i = 1; i <= count; i++) right[i * stride] = left[i * stride + 1]!;
			const input = () => request(left.join('\n'), right.join('\n'), { ignoreTrimWhitespace: true });
			let calls = 0;
			const worker = createDiffWorkerHandler(async () => () => { calls++; return undefined; });
			await worker.handleRequest({ requestId: 1, remember: true, request: input() }, signal);
			assert.equal(calls, 1, mode);
			const delta = { base: 1, original: [], modified: [[stride, 0, stride, 0, 'new']] };
			right[stride] = 'new' + right[stride];
			const result = await worker.handleRequest({ requestId: 2, delta, options: input().options }, signal);
			assert.deepEqual(result, await diffWorkerHandler.handleRequest({ request: input() }, signal), mode);
			assert.equal(calls, mode === 'spread' ? 1 : 2, mode);
		}
	});

	test('bounded Myers only skips known pairs on their own diagonal, including reverse searches', async () => {
		const signal = new AbortController().signal;
		for (const ignoreTrimWhitespace of [false, true]) {
			const left = Array.from({ length: 5200 }, (_, i) => i % 137 === 0 ? 'anchor ' + i : '  row ' + i % 3);
			const right = left.map((line, i) => ignoreTrimWhitespace && i % 2 ? line.trim() : line);
			for (const row of [50, 1001, 3182, 5040]) right[row] = left[row + 1]!;
			const input = () => request(left.join('\n'), right.join('\n'), { ignoreTrimWhitespace });
			let calls = 0;
			const worker = createDiffWorkerHandler(async () => () => { calls++; return undefined; });
			await worker.handleRequest({ requestId: 1, remember: true, request: input() }, signal);
			assert.equal(calls, 1);
			let id = 1;
			for (const [a, b] of [[72, 4123], [3456, 309], [0, 4902]] as const) {
				const delta = { base: id, original: [[a, 0, a, 0, '  row 1\n']], modified: [[b, 0, b + 1, 0, '']] };
				left.splice(a, 0, '  row 1');
				right.splice(b, 1);
				const result = await worker.handleRequest({ requestId: ++id, delta, options: input().options }, signal);
				assert.deepEqual(result, await diffWorkerHandler.handleRequest({ request: input() }, signal));
			}
			assert.equal(calls, 1, 'bounded search needs no new Wasm input');
			const expired = await worker.handleRequest({
				requestId: ++id, options: { ...input().options, maxComputationTimeMs: Number.MIN_VALUE },
				delta: { base: id - 1, original: [], modified: [] },
			}, signal);
			assert.ok(expired instanceof LinesDiff && expired.hitTimeout);
			const retry = await worker.handleRequest({
				requestId: id + 1, options: input().options, delta: { base: id, original: [], modified: [] },
			}, signal);
			assert.deepEqual(retry, await diffWorkerHandler.handleRequest({ request: input() }, signal));
			assert.equal(calls, 2, 'timeout discards the bounds');
		}
	});

	test('shared edges respect prefix-first ties, two-sided line shifts and trim changes', async () => {
		const signal = new AbortController().signal;
		const input = request('  a\nb\nb\nb\nc\n', 'a\nx\nb\nb\nc\n', { ignoreTrimWhitespace: true });
		const calls: [string, string][] = [];
		const worker = createDiffWorkerHandler(async () => (left, right) => {
			calls.push([left, right]);
			return left === 'b' && right === 'x' ? Uint32Array.of(0, 1, 0, 1) : undefined;
		});
		await worker.handleRequest({ requestId: 1, remember: true, request: input }, signal);
		const restored = await worker.handleRequest({
			requestId: 2, options: input.options,
			delta: { base: 1, original: [], modified: [[1, 0, 1, 1, 'b\nb']] },
		}, signal);
		const extended = 'a\nb\nb\nb\nb\nc\n';
		assert.deepEqual(restored, await diffWorkerHandler.handleRequest({ request: request(input.original.text, extended, input.options) }, signal));
		assert.deepEqual(calls, [['b', 'x']]);
		const strict = request('  a\nb\nb\nb\nc\n', extended);
		const visible = await worker.handleRequest({ requestId: 3, options: strict.options, delta: { base: 2, original: [], modified: [] } }, signal);
		assert.deepEqual(visible, await diffWorkerHandler.handleRequest({ request: strict }, signal));
		assert.deepEqual(calls.at(-1), ['  a', 'a\nb']);
		const joined = request('  a\nb\nb\nb\nb\nc\n', '  a\nb\nb\nb\nc\n', { computeMoves: true });
		const shifted = await worker.handleRequest({
			requestId: 4, options: joined.options,
			delta: { base: 3, original: [[2, 0, 2, 0, 'b\n']], modified: [[1, 0, 2, 0, ''], [0, 0, 0, 0, '  ']] },
		}, signal);
		assert.deepEqual(shifted, await diffWorkerHandler.handleRequest({ request: joined }, signal));
	});

	test('live option changes invalidate earlier character mappings and recompute moves', async () => {
		const signal = new AbortController().signal;
		const input = request('a-b\nmiddle\nc-d', 'x-y\nmiddle\nz-w');
		const worker = createDiffWorkerHandler();
		const seed = await worker.handleRequest({ requestId: 1, remember: true, request: input }, signal);
		assert.ok(seed instanceof LinesDiff);
		let id = 1;
		for (const settings of [{ languageId: 'css' }, { computeRawChanges: true }, { computeMoves: true }]) {
			const options = { ...input.options, ...settings };
			const delta = { base: id, original: [], modified: [] };
			const result = await worker.handleRequest({ requestId: ++id, delta, options }, signal);
			assert.deepEqual(result, await diffWorkerHandler.handleRequest({ request: { ...input, options } }, signal));
			assert.ok(result instanceof LinesDiff);
			assert.notEqual(result.changes[0], seed.changes[0]);
		}
	});

	test('a timed out edit never becomes the source of reused ranges', async () => {
		const signal = new AbortController().signal;
		const input = request('a\nb\nc', 'x\nb\nc');
		const worker = createDiffWorkerHandler();
		await worker.handleRequest({ requestId: 1, remember: true, request: input }, signal);
		const expired = await worker.handleRequest({
			requestId: 2, options: { ...input.options, maxComputationTimeMs: Number.MIN_VALUE },
			delta: { base: 1, original: [], modified: [[2, 0, 2, 1, 'z']] },
		}, signal);
		assert.ok(expired instanceof LinesDiff && expired.hitTimeout);
		const result = await worker.handleRequest({
			requestId: 3, options: input.options, delta: { base: 2, original: [], modified: [[0, 0, 0, 1, 'y']] },
		}, signal);
		assert.deepEqual(result, await diffWorkerHandler.handleRequest({ request: request(input.original.text, 'y\nb\nz') }, signal));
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

	test('an external alignment cannot hide a changed line in a well-formed gap', async () => {
		const signal = new AbortController().signal;
		const handler = createDiffWorkerHandler(async () => () => Uint32Array.of(0, 1, 0, 1, 2, 3, 2, 3));
		for (const ignoreTrimWhitespace of [false, true]) {
			const input = request('left\n  middle\nlast', 'right\nmiddle\nother', { ignoreTrimWhitespace });
			const actual = await handler.handleRequest({ request: input }, signal);
			assert.deepEqual(actual, await diffWorkerHandler.handleRequest({ request: input }, signal));
			assert.deepEqual(await handler.handleRequest({ request: input, statisticsOnly: true }, signal), {
				additions: ignoreTrimWhitespace ? 2 : 3,
				deletions: ignoreTrimWhitespace ? 2 : 3,
			});
		}
	});

	test('unacknowledged or oversized reply bases keep the full result protocol', async () => {
		const signal = new AbortController().signal;
		for (const count of [2, 256, 257]) {
			const handler = createDiffWorkerHandler(async () => () => undefined);
			const rows = Array.from({ length: count * 2 }, (_, i) => 'row ' + i);
			const input = request(rows.join('\n'), rows.map((line, i) => i % 2 ? line : 'changed ' + i).join('\n'));
			await handler.handleRequest({ requestId: 1, remember: true, request: input }, signal);
			const delta = { original: [], modified: [] };
			const full = await handler.handleRequest({ requestId: 2, delta: { ...delta, base: 1 }, resultBase: 0, options: input.options }, signal);
			assert.ok(full instanceof LinesDiff);
			assert.equal(full.changes.length, count);
			const next = await handler.handleRequest({ requestId: 3, delta: { ...delta, base: 2 }, resultBase: 2, options: input.options }, signal);
			assert.deepEqual(next, count <= 256 ? { resultBase: 2, splices: [] } : full);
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
		let elapsed = 0;
		let matched = false;
		const now = mock.method(performance, 'now', () => elapsed);
		try {
			const handler = createDiffWorkerHandler(async () => {
				elapsed = 1;
				return () => { matched = true; return undefined; };
			});
			const input = request('a', 'b', { maxComputationTimeMs: 1 });
			const result = await handler.handleRequest({ request: input }, new AbortController().signal);
			assert.equal(elapsed, 1);
			assert.equal(matched, false);
			assert.equal(readDiffResult(result, input).hitTimeout, true);
		} finally {
			now.mock.restore();
		}
	});

	test('a pending module cannot block the built-in matcher indefinitely', async () => {
		const handler = createDiffWorkerHandler(() => new Promise<LineMatcher>(() => { }));
		const message = { request: request('a', 'b') };
		const signal = new AbortController().signal;
		assert.deepEqual(await handler.handleRequest(message, signal), await diffWorkerHandler.handleRequest(message, signal));
	});
});
