import assert from 'node:assert/strict';
import { test } from 'mocha';
import { URI } from '../../../../base/common/uri.js';
import { extractEditorsDropData, LocalSelectionTransfer } from '../../browser/dnd.js';

test('extractEditorsDropData accepts Workbench resources without an active drag source', () => {
	const extract = (data: Record<string, string>) => extractEditorsDropData({ getData: type => data[type] ?? '' } as DataTransfer);
	const file = URI.file('/workspace/notes with spaces.txt');
	const folder = URI.file('/workspace/folder');
	const urls = [file.toString(), folder.toString()];
	const entries = [{ resource: file }, { resource: folder }];
	assert.deepEqual(extract({ ResourceURLs: JSON.stringify(urls), CodeFiles: JSON.stringify([file.fsPath]) }), entries);
	assert.deepEqual(extract({ CodeFiles: JSON.stringify([file.fsPath, folder.fsPath]) }), entries);
	assert.deepEqual(extract({ 'application/vnd.code.uri-list': '# selection\r\n' + urls.join('\r\n') + '\r\n' }), entries);
	assert.deepEqual(extract({ CodeEditors: JSON.stringify([{ resource: urls[0], instanceId: 'tab' }]) }), [{ resource: file, instanceId: 'tab' }]);
	assert.deepEqual(extract({ 'text/uri-list': urls.join('\r\n'), 'text/plain': file.fsPath }), []);
	assert.throws(() => extract({ ResourceURLs: JSON.stringify(['relative/path']) }));
	assert.throws(() => extract({ CodeEditors: JSON.stringify([null]) }));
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
