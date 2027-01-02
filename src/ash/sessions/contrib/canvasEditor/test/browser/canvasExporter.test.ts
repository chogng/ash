import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IDesktopFileDownloadService } from '../../../../../platform/files/common/diskFileSystemProviderClient.js';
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

test('Desktop exports stream through IDesktopFileDownloadService without workspace file-service writes', async () => {
	using services = new InstantiationService();
	const unexpected = (): never => { throw new Error('Unexpected service call'); };
	services.registerInstance(IFileService, { writeFile: unexpected, writeFileBytes: unexpected, writeFileStream: unexpected } as unknown as IFileService);
	services.registerInstance(IFileDialogService, {
		_serviceBrand: undefined, pickFolderAndOpen: unexpected, pickWorkspaceAndOpen: unexpected,
		pickFileToSave: unexpected, showSaveConfirm: unexpected, showOpenDialog: unexpected, showSaveDialog: unexpected,
	});
	services.registerInstance(IWorkspaceContextService, {
		_serviceBrand: undefined, onDidChangeWorkspace: Event.None, onDidChangeWorkspaceFolders: Event.None,
		onDidChangeWorkbenchState: Event.None, onDidChangeWorkspaceName: Event.None,
		getWorkspace: () => ({ id: 'canvas', folders: [] }), getWorkbenchState: () => WorkbenchState.EMPTY,
		getWorkspaceFolder: () => null,
	});
	const destination = URI.file('/outside-workspace/site.html');
	const written: string[] = [];
	let finished = false;
	services.registerInstance(IDesktopFileDownloadService, {
		_serviceBrand: undefined,
		async save(name, transfer, options) {
			assert.equal(name, 'site.html');
			assert.equal(options?.title, 'Export website');
			assert.deepEqual(options?.filters, [{ name: 'HTML', extensions: ['html'] }]);
			await transfer({
				token: CancellationToken.None,
				write: async data => { written.push(data.toString()); },
				finish: async () => { finished = true; },
				cancel: () => { },
			});
			return finished ? destination : undefined;
		},
	});
	using exporter = services.createInstance(CanvasExporter, new AbortController().signal);
	const saved = await exporter.save({
		title: 'Export website', extension: 'html', filename: 'site.html', content: '<!doctype html><main></main>',
	}, documentFromShapes([rectangle]), () => true);
	assert.equal(saved?.toString(), destination.toString());
	assert.equal(finished, true);
	assert.equal(written.join(''), '<!doctype html><main></main>');
});
