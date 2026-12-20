import assert from 'node:assert/strict';
import { test } from 'mocha';
import { URI } from '../../../../base/common/uri.js';
import { extractEditorsDropData, LocalSelectionTransfer } from '../../browser/dnd.js';

test('extractEditorsDropData combines editor selections and Explorer paths without duplicates', () => {
	const extract = (data: Record<string, string>) => extractEditorsDropData({
		dataTransfer: { getData: type => data[type] ?? '' } as DataTransfer,
	} as DragEvent);
	const file = URI.file('/workspace/notes with spaces.txt');
	const folder = URI.file('/workspace/folder');
	const selection = { startLineNumber: 1, startColumn: 2, endLineNumber: 3, endColumn: 4 };
	const editor = { resource: file, options: { selection } };
	const CodeFiles = JSON.stringify([file.fsPath, folder.fsPath]);
	const ResourceURLs = JSON.stringify([file.with({ fragment: '1,2-3,4' }).toString()]);
	assert.deepEqual(extract({ ResourceURLs, CodeFiles }), [editor, { resource: folder }]);
	assert.deepEqual(extract({ CodeEditors: JSON.stringify([editor]), ResourceURLs: 'invalid', CodeFiles }), [editor, { resource: folder }]);
	assert.deepEqual(extract({ CodeEditors: 'invalid', CodeFiles }), [{ resource: file }, { resource: folder }]);
	assert.deepEqual(extract({ CodeEditors: JSON.stringify([null]), CodeFiles: 'invalid' }), []);
	assert.deepEqual(extract({ ResourceURLs: JSON.stringify(['relative/path']) }), []);
	assert.deepEqual(extract({ 'text/uri-list': file.toString(), 'text/plain': file.fsPath }), []);
});

test('LocalSelectionTransfer isolates one renderer drag payload by token', () => {
	const transfer = LocalSelectionTransfer.getInstance<string>();
	const editorToken = {};
	const terminalToken = {};
	transfer.setData(['editor'], editorToken);

	assert.equal(transfer.hasData(editorToken), true);
	assert.deepEqual(transfer.getData(editorToken), ['editor']);
	assert.equal(transfer.hasData(terminalToken), false);
	assert.equal(transfer.getData(terminalToken), undefined);

	transfer.clearData(terminalToken);
	assert.deepEqual(transfer.getData(editorToken), ['editor']);
	transfer.clearData(editorToken);
	assert.equal(transfer.getData(editorToken), undefined);
});
