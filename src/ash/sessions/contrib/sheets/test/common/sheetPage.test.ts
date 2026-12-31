import assert from 'node:assert/strict';
import { test } from 'mocha';
import type { ArtifactSheetRead } from '../../../../../platform/agentHost/common/appServerApi.js';
import { readSheetPage } from '../../common/sheetPage.js';

const revision = 'a'.repeat(64);

test('A1 ranges expose raw values and relative row offsets without reading unrelated cells', () => {
	const rows = [['Private', 'Title', 'Title'], ['Private', '001', '=B2+1'], ['Private', '', '3'], ['Private', '4', '5']];
	Object.defineProperty(rows[0], 0, { get() { assert.fail('Read outside the selection'); } });
	Object.defineProperty(rows[1], 0, { get() { assert.fail('Read outside the selection'); } });
	const book = { name: 'Prices', rows };
	const page = readSheetPage(book, { range: 'b2:c20', limit: 2 }, revision);
	assert.deepEqual(JSON.parse(page.content), [['001', '=B2+1'], ['', '3']]);
	assert.equal(page.sheet.range, 'B2:C3');
	assert.equal(page.sheet.rowCount, 4);
	assert.equal(page.sheet.columnCount, 3);
	assert.equal(page.sheet.next?.offset, 2);
	assert.equal(page.sheet.next?.revision, revision);
	const last = readSheetPage(book, page.sheet.next!, revision);
	assert.equal(last.sheet.range, 'B4:C4');
	assert.deepEqual(JSON.parse(last.content), [['4', '5']]);
	assert.equal(last.sheet.next, undefined);
	assert.equal(readSheetPage(book, { range: 'C2' }, revision).content, '[["=B2+1"]]');
});

test('Sheet pages stop at row and byte boundaries and preserve every raw cell in a large sheet', () => {
	const book = { name: 'Large', rows: Array.from({ length: 456 }, (_, i) => [String(i), 'é\\\n"'.repeat(500)]) };
	assert.ok(JSON.stringify(book.rows).length > 512 * 1024);
	const all: string[][] = [];
	let request: ArtifactSheetRead | undefined = {};
	while (request) {
		const { content, sheet } = readSheetPage(book, request, revision);
		assert.ok(new TextEncoder().encode(content).length <= 32 * 1024);
		const page = JSON.parse(content);
		assert.ok(page.length > 0 && page.length < 100);
		all.push(...page);
		if (sheet.next) assert.equal(sheet.next.offset, all.length);
		request = sheet.next;
	}
	assert.deepEqual(all, book.rows);
	const short = { name: 'Small', rows: book.rows.map(([index]) => [index]) };
	assert.equal(readSheetPage(short, {}, revision).sheet.next?.offset, 100);
});

test('Very wide rows and individual oversized cells continue in order without splitting surrogate pairs', () => {
	const long = 'x' + '🧾\u0000"'.repeat(75_000);
	const wide = Array.from({ length: 12_000 }, (_, i) => String(i));
	const book = { name: 'Wide', rows: [['skip', ...wide, long, 'tail'], ['skip', 'next', ...wide, 'end']] };
	const all: string[][] = [[], []];
	let request: ArtifactSheetRead | undefined = { range: 'B1:ZZZ2' };
	let fragments = 0;
	while (request) {
		const { sheet, content } = readSheetPage(book, request, revision);
		assert.ok(new TextEncoder().encode(content).length <= 32 * 1024);
		const [cells] = JSON.parse(content) as string[][];
		const row: string[] = all[request.offset ?? 0];
		if (sheet.textOffset !== undefined) {
			assert.equal(cells.length, 1);
			assert.equal(sheet.textLength, long.length);
			assert.ok(cells[0].length && !/[\ud800-\udbff]$/u.test(cells[0]));
			if (!sheet.textOffset) row.push('');
			assert.equal(row.at(-1)!.length, sheet.textOffset);
			row[row.length - 1] += cells[0];
			fragments++;
		} else row.push(...cells);
		request = sheet.next;
	}
	assert.ok(fragments > 1);
	assert.deepEqual(all, book.rows.map(row => row.slice(1)));
});

test('Sheet reads reject invalid ranges, offsets and page sizes', () => {
	const book = { name: 'Sample', rows: [['🧾']] };
	for (const request of [
		{ range: 'bad' }, { range: 'A0' }, { range: 'B1' }, { range: 'Other!A1' },
		{ offset: -1 }, { offset: 1 }, { offset: 0.5 }, { limit: 0 }, { limit: 1001 },
		{ columnOffset: 1 }, { textOffset: 1 }, { textOffset: 2 },
	]) assert.throws(() => readSheetPage(book, request, revision));
});
