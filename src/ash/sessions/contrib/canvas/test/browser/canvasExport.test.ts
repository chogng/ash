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
import { exportCanvasSvg } from '../../browser/export/canvasSvgExport.js';
import { canvasExportBounds } from '../../browser/rendering/canvasRenderBounds.js';
import { resolveCanvasStill } from '../../browser/rendering/canvasScene.js';
import { documentFromShapes, parseCanvasDocument, serializeCanvasDocument } from '../../common/model/canvasDocument.js';
import { CanvasModel } from '../../common/model/canvasModel.js';

const rectangle = { kind: 'rectangle', id: '11223344-1234-4888-9555-123456789012', fill: '#cc0000', x: -20, y: -7, width: 64, height: 32, rotation: 0 } as const;

test('A standalone document projects the same artwork for a still and an SVG', async () => {
	using model = new CanvasModel();
	model.replace(parseCanvasDocument(serializeCanvasDocument(documentFromShapes([rectangle]))));
	const snapshot = model.value;
	const bounds = canvasExportBounds(snapshot.shapes);
	const { root } = await resolveCanvasStill(snapshot.shapes, bounds);
	assert.equal(root.width, 64);
	assert.equal(root.height, 32);
	assert.equal(root.children.length, 1);
	const svg = exportCanvasSvg(snapshot);
	assert.match(svg, /viewBox="-20 -7 64 32"/u);
	assert.match(svg, /#cc0000/u);
	assert.doesNotMatch(svg, /data-shape-id|data-design-hit-area/u);
});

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

test('Hidden artwork and fully transparent objects cannot enlarge a static export', () => {
	const shadow = { ...rectangle, id: 'hidden', visible: false, effects: [{ id: 'drop', type: 'drop-shadow', x: 80, y: 0, blur: 10, color: '#000000' }] } as const;
	const transparent = { ...rectangle, id: 'transparent', x: 2000, opacity: 0 };
	const bounds = canvasExportBounds([rectangle], 16);
	assert.deepEqual(canvasExportBounds([rectangle, shadow, transparent], 16), bounds);
	const frame = { ...rectangle, kind: 'frame', id: 'frame', clip: false, children: [shadow, transparent] } as const;
	assert.deepEqual(canvasExportBounds([frame], 16), bounds);
	assert.deepEqual(canvasExportBounds([rectangle, { ...shadow, visible: true }], 16).width, bounds.width + 200);
});
