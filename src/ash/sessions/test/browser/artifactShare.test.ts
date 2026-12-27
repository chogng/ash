import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { renderDashboard } from '../../contrib/data/browser/dataShare.js';
import { newData } from '../../contrib/data/common/dataDocument.js';
import { DataModel } from '../../contrib/data/common/dataModel.js';
import { renderWorkbook } from '../../contrib/sheets/browser/sheetShare.js';
import { WorkbookModel } from '../../contrib/sheets/common/workbookModel.js';
import { createWorksheet } from '../../contrib/sheets/common/worksheet.js';

test('The shared workbook preserves visible sheet order, calculated values and merges without source metadata', () => {
	const sheet = createWorksheet([['Revenue', 'Private covered value'], ['12', '=A2*3']], 'Quarterly');
	sheet.merges = [{ top: 0, left: 0, bottom: 0, right: 1 }];
	sheet.numberFormats = { B2: { kind: 'number', decimals: 2 } };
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
