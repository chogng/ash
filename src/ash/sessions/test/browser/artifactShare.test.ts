import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { dashboardHref, dataHref, newData } from '../../contrib/data/common/dataDocument.js';
import { sheetHref } from '../../contrib/sheets/common/sheetLinks.js';
import { CellFormat } from '../../contrib/sheets/common/sheetFormats.js';
import { parseSheetRange } from '../../contrib/sheets/common/sheetCells.js';
import { renderDashboard } from '../../contrib/data/browser/dataShare.js';
import { DataModel } from '../../contrib/data/common/dataModel.js';
import { renderWorkbook } from '../../contrib/sheets/browser/sheetDraft.js';
import { WorkbookModel } from '../../contrib/sheets/common/workbookModel.js';
import { createWorksheet } from '../../contrib/sheets/common/worksheet.js';

test('The shared workbook preserves visible sheet order, calculated values and merges without source metadata', () => {
	const sheet = createWorksheet([['Revenue', 'Private covered value'], ['12', '=A2*3']], 'Quarterly');
	sheet.merges = [{ top: 0, left: 0, bottom: 0, right: 1 }];
	sheet.numberFormats = { B2: { kind: 'number', decimals: 2 } };
	sheet.rows.push(['007', '0.25']);
	sheet.numberFormats.A3 = { kind: 'text' };
	sheet.formats.B3 = CellFormat.Percent;
	const hidden = { ...createWorksheet([['Confidential']], 'Payroll'), hidden: true };
	const summary = createWorksheet([['<script>Literal</script>']], 'Overview');
	const book = new WorkbookModel('source-id', 'sheet', { sheets: [sheet, hidden, summary], activeSheet: 2, locale: 'en-US' }, undefined, () => assert.fail());
	const owner = new JSDOM();
	try {
		const [file] = renderWorkbook(book, '</title><script>Title</script>', owner.window.document);
		const page = new owner.window.DOMParser().parseFromString(file.content, 'text/html');
		assert.deepEqual(Array.from(page.querySelectorAll('nav a'), item => item.textContent), ['Quarterly', 'Overview']);
		assert.equal(page.querySelector('td')?.getAttribute('colspan'), '2');
		assert.equal(page.querySelector('tbody tr:nth-child(2) td:last-child')?.textContent, '36.00');
		const cells = page.querySelectorAll('tbody tr:nth-child(3) td');
		assert.deepEqual(Array.from(cells, cell => cell.textContent), ['007', '25%']);
		assert.notEqual((cells[0] as HTMLElement).style.textAlign, 'right');
		assert.equal((cells[1] as HTMLElement).style.textAlign, 'right');
		assert.equal(page.querySelectorAll('script').length, 0);
		assert.match(page.body.textContent!, /<script>Literal/);
		assert.doesNotMatch(file.content, /A2\*3|source-id|Private covered|Confidential|Payroll/);
		assert.equal(book.activeSheet, 2);
	} finally { owner.window.close(); }
});

test('The shared dashboard applies filters and omits source paths, hidden rows and unused fields', () => {
	const model = new DataModel('source-id', newData({
		rows: [['Region', 'Revenue', 'Private'], ['North', '23', 'private record'], ['South', '194', 'hidden record']],
		header: true, source: { kind: 'file', name: 'private.csv', uri: 'file:///home/private.csv' },
	}), undefined, () => { });
	model.setFilters([{ type: 'in', column: 1, values: ['North'] }]);
	const owner = new JSDOM();
	try {
		const [file] = renderDashboard(model, 'Report', owner.window.document);
		assert.match(file.content, /North/);
		assert.match(file.content, />23</);
		assert.doesNotMatch(file.content, /source-id|South|private record|hidden record|private\.csv|file:\/\/|sourceId|queryId/);
		model.setDashboard([], []);
		assert.deepEqual(renderDashboard(model, 'Report', owner.window.document), []);
	} finally { owner.window.close(); }
});

test('Published sheet links map visible tabs, names and ranges to rendered cells without private identifiers', () => {
	const first = createWorksheet([['Whole sheet', 'Named', 'Range', 'Hidden', 'Web', 'Virtual', 'Legacy']], 'Start');
	const hidden = createWorksheet([['Secret']], 'Internal');
	const target = createWorksheet([['Merged', 'Covered'], ['Bottom', 'Right']], 'End');
	target.merges = [parseSheetRange('A1:B1')!];
	const named = { name: 'Amount', range: parseSheetRange('B2')! };
	target.namedRanges = [named];
	const book = new WorkbookModel('source-id', 'sheet', { sheets: [first, hidden, target], activeSheet: 0 }, undefined, () => { });
	const links = [
		sheetHref({ sheet: target }), sheetHref({ sheet: target, named }), sheetHref({ sheet: target, range: parseSheetRange('B1:B2') }),
		sheetHref({ sheet: hidden }), 'https://example.org/', sheetHref({ sheet: target, range: parseSheetRange('Z8') }),
	];
	links.forEach((href, column) => book.setLink({ row: 0, column }, href));
	first.links!.G1 = 'https://user:secret@example.org/';
	book.hideSheet(hidden);
	const owner = new JSDOM();
	try {
		const [file] = renderWorkbook(book, 'Book', owner.window.document);
		const page = new owner.window.DOMParser().parseFromString(file.content, 'text/html');
		assert.deepEqual([...page.querySelectorAll('td a')].map(a => a.getAttribute('href')), ['#sheet-2', '#sheet-2-B2', '#sheet-2-A1', 'https://example.org/']);
		assert.equal(page.getElementById('sheet-2-B2')?.textContent, 'Right');
		assert.equal(page.getElementById('sheet-2-A1')?.textContent, 'Merged');
		for (const a of page.querySelectorAll('a[href^="#"]')) assert.ok(page.getElementById(a.getAttribute('href')!.slice(1)));
		assert.ok(!file.content.includes(target.id!) && !file.content.includes(hidden.id!));
		assert.doesNotMatch(file.content, /Secret|Internal|Covered|user:secret|ash:\/\//u);
	} finally { owner.window.close(); }
});

test('Shared dashboards link to public cards and the dashboard but never to raw sources or private IDs', () => {
	const model = new DataModel('private-id', newData({
		rows: [['Category', 'Amount'], ['North', '8']], header: true,
		source: { name: 'private.csv', kind: 'file', uri: 'file:///private.csv' },
	}), undefined, () => { });
	const cards = ['Back', 'Details', 'Inspect', 'External'].map(title => ({ title, id: 'internal-' + title, type: 'text' as const, queryId: null }));
	model.setDashboard([], cards);
	model.setCardLink(cards[0].id, dashboardHref);
	model.setCardLink(cards[1].id, dataHref('widget', cards[0].id));
	model.setCardLink(cards[2].id, dataHref('source', model.current.id));
	model.setCardLink(cards[3].id, 'https://example.org/');
	model.setDashboard([], [...cards].reverse());
	const owner = new JSDOM();
	try {
		const [file] = renderDashboard(model, 'Report', owner.window.document);
		const page = new owner.window.DOMParser().parseFromString(file.content, 'text/html');
		assert.deepEqual([...page.querySelectorAll('a')].map(a => a.getAttribute('href')), ['https://example.org/', '#card-4', '#dashboard']);
		assert.equal(page.getElementById('card-4')?.textContent, 'Back');
		assert.equal(page.getElementById('card-2')?.textContent, 'Inspect');
		assert.doesNotMatch(file.content, /internal-|private|North|#data-|file:|ash:/u);
	} finally { owner.window.close(); }
});
