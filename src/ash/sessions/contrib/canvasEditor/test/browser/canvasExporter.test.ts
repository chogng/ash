import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { CanvasExporter } from '../../browser/export/canvasExport.js';
import { exportCanvasSvg } from '../../../canvas/browser/export/canvasSvgExport.js';
import { documentFromShapes } from '../../../canvas/common/model/canvasDocument.js';

const rectangle = { kind: 'rectangle', id: '11223344-1234-4888-9555-123456789012', fill: '#cc0000', x: -20, y: -7, width: 64, height: 32, rotation: 0 } as const;

test('A snapshot can be saved without a working copy and stale output cannot overwrite it', async () => {
	using services = new InstantiationService();
	using files = new FileService();
	using provider = new InMemoryFileSystemProvider();
	using registration = files.registerProvider('file', provider);
	const resource = URI.file('/drawing.svg');
	services.registerInstance(IFileService, files);
	const unexpected = (): never => { throw new Error('Unexpected service call'); };
	services.registerInstance(IFileDialogService, {
		_serviceBrand: undefined, pickFolderAndOpen: unexpected, pickWorkspaceAndOpen: unexpected,
		pickFileToSave: unexpected, showSaveConfirm: unexpected, showOpenDialog: unexpected,
		showSaveDialog: async () => resource,
	});
	services.registerInstance(IWorkspaceContextService, {
		_serviceBrand: undefined, onDidChangeWorkspace: Event.None, onDidChangeWorkspaceFolders: Event.None,
		onDidChangeWorkbenchState: Event.None, onDidChangeWorkspaceName: Event.None,
		getWorkspace: () => ({ id: 'canvas', folders: [] }), getWorkbenchState: () => WorkbenchState.EMPTY,
		getWorkspaceFolder: () => null,
	});
	using exporter = services.createInstance(CanvasExporter, new AbortController().signal);
	const snapshot = documentFromShapes([rectangle]);
	const format = { title: 'Export SVG', extension: 'svg', filename: 'drawing.svg' };
	let current = true;
	const saved = await exporter.save({
		...format, render: async document => exportCanvasSvg(document),
	}, snapshot, () => current);
	assert.equal(saved, resource);
	const original = (await files.readFile(resource)).content;
	assert.match(original, /<svg/u);
	const skipped = await exporter.save({
		...format, async render() { current = false; return 'stale'; },
	}, snapshot, () => current);
	assert.equal(skipped, undefined);
	assert.equal((await files.readFile(resource)).content, original);
});
