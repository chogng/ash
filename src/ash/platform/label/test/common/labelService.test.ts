import { createTestPathService, testAppServerApi } from '../../../../workbench/test/common/workbenchHostTestServices.js';
import { createDisconnectedRendererApi } from '../../../../workbench/browser/rendererApi.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter, Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { operatingSystem, OperatingSystem } from '../../../../base/common/platform.js';
import { WorkbenchState, type IWorkspaceContextService } from '../../../workspace/common/workspace.js';
import { LabelService } from '../../../../workbench/services/label/common/labelService.js';

test('LabelService formats workspace paths and invalidates registered formatters', () => {
	const root = URI.file('/workspace');
	const resource = URI.file('/workspace/src/main.ts');
	const workspace: IWorkspaceContextService = {
		_serviceBrand: undefined,
		onDidChangeWorkspace: Event.None,
		onDidChangeWorkspaceFolders: Event.None,
		onDidChangeWorkbenchState: Event.None,
		onDidChangeWorkspaceName: Event.None,
		getWorkspace: () => ({ id: 'workspace', folders: [{ id: 'root', uri: root, name: 'workspace', index: 0 }] }),
		getWorkbenchState: () => WorkbenchState.FOLDER,
		getWorkspaceFolder: () => ({ id: 'root', uri: root, name: 'workspace', index: 0 }),
	};
	using labels = createTestLabelService(workspace, OperatingSystem.Linux);

	assert.equal(labels.getUriLabel(resource, { relative: true }), 'src/main.ts');
	assert.equal(labels.getUriBasenameLabel(resource), 'main.ts');
	assert.equal(labels.getSeparator(resource.scheme, resource.authority), '/');

	const changes: string[] = [];
	using listener = labels.onDidChangeFormatters(event => changes.push(event.scheme));
	using formatter = labels.registerFormatter({
		scheme: 'file',
		priority: true,
		formatting: { label: 'formatted:${path}', separator: '/' },
	});
	assert.equal(labels.getUriLabel(resource), 'formatted:/workspace/src/main.ts');
	assert.equal(labels.getUriLabel(resource, { relative: true }), 'src/main.ts');
	assert.deepEqual(changes, ['file']);
	formatter.dispose();
	assert.equal(labels.getUriLabel(resource, { relative: true }), 'src/main.ts');
	assert.deepEqual(changes, ['file', 'file']);
});

test('LabelService normalizes absolute Windows drive labels while retaining workspace-relative paths', () => {
	const root = URI.from({ scheme: 'file', path: '/e:/workspace' });
	const resource = root.with({ path: '/e:/workspace/src/main.ts' });
	const folder = { id: 'root', uri: root, name: 'workspace', index: 0 };
	const workspace: IWorkspaceContextService = {
		_serviceBrand: undefined,
		onDidChangeWorkspace: Event.None,
		onDidChangeWorkspaceFolders: Event.None,
		onDidChangeWorkbenchState: Event.None,
		onDidChangeWorkspaceName: Event.None,
		getWorkspace: () => ({ id: 'workspace', folders: [folder] }),
		getWorkbenchState: () => WorkbenchState.FOLDER,
		getWorkspaceFolder: () => folder,
	};
	using labels = createTestLabelService(workspace, OperatingSystem.Windows);
	assert.deepEqual([
		labels.getUriLabel(resource),
		labels.getUriLabel(resource, { separator: '/' }),
		labels.getUriLabel(resource, { relative: true }),
		resource.path,
	], ['E:\\workspace\\src\\main.ts', 'E:/workspace/src/main.ts', 'src\\main.ts', '/e:/workspace/src/main.ts']);
});

function createTestLabelService(workspace: ConstructorParameters<typeof LabelService>[0], os: OperatingSystem = operatingSystem): LabelService {
	const api = createDisconnectedRendererApi();
	const host = { ...api, appServer: { ...api.appServer, operatingSystem: os, isAvailable: true } };
	return new LabelService(workspace, createTestPathService(host, workspace), testAppServerApi(host));
}

test('LabelService reads connection home for each label and invalidates labels on replacement and disconnect', () => {
	using changes = new Emitter<import('../../../agentHost/common/appServerApi.js').AppServerConnectionState>();
	const api = createDisconnectedRendererApi();
	let os: OperatingSystem | undefined = OperatingSystem.Linux;
	let home: string | undefined = '/home/remote';
	const host = {
		...api, appServer: {
			...api.appServer,
			get operatingSystem() { return os; }, get userHome() { return home; },
			onConnectionState: changes.event,
			isAvailable: true
		}
	};
	const workspace = {
		_serviceBrand: undefined,
		onDidChangeWorkspace: Event.None,
		onDidChangeWorkspaceFolders: Event.None,
		onDidChangeWorkbenchState: Event.None,
		onDidChangeWorkspaceName: Event.None, getWorkspace: () => ({ id: 'label-home', folders: [] }),
		getWorkbenchState: () => WorkbenchState.EMPTY, getWorkspaceFolder: () => null
	};
	using labels = new LabelService(workspace, createTestPathService(host, workspace), testAppServerApi(host));
	const resource = URI.parse('file:///home/remote/notes.txt');
	const values = [labels.getUriLabel(resource)];
	assert.equal(labels.getUriLabel(resource, { noPrefix: true }), '/home/remote/notes.txt');
	let invalidations = 0;
	using listener = labels.onDidChangeFormatters(() => invalidations++);
	home = '/home/other';
	changes.fire('ready');
	values.push(labels.getUriLabel(resource));
	os = OperatingSystem.Windows;
	home = 'C:\\Users\\remote';
	changes.fire('ready');
	values.push(labels.getUriLabel(URI.parse('file:///C:/Users/remote/notes.txt')));
	home = undefined;
	os = undefined;
	changes.fire('stopped');
	values.push(labels.getUriLabel(resource));
	assert.deepEqual({ values, invalidations }, { values: ['~/notes.txt', '/home/remote/notes.txt', 'C:\\Users\\remote\\notes.txt', '/home/remote/notes.txt'], invalidations: 3 });
	labels.dispose();
	assert.equal(changes.hasListeners(), false);
});

test('LabelService formats remote drive and UNC paths independently of the App Server OS', () => {
	const root = URI.parse('ash-remote://ssh+build/C%3A/work');
	const workspace = {
		_serviceBrand: undefined,
		onDidChangeWorkspace: Event.None, onDidChangeWorkspaceFolders: Event.None,
		onDidChangeWorkbenchState: Event.None, onDidChangeWorkspaceName: Event.None,
		getWorkspace: () => ({ id: 'remote-labels', folders: [{ id: 'root', uri: root, name: 'work', index: 0 }] }),
		getWorkbenchState: () => WorkbenchState.FOLDER, getWorkspaceFolder: () => null,
	};
	using labels = createTestLabelService(workspace, OperatingSystem.Macintosh);
	assert.equal(labels.getUriLabel(root, { noPrefix: true }), 'C:\\work');
	assert.equal(labels.getSeparator(root.scheme, root.authority), '\\');
	assert.equal(labels.getUriLabel(URI.parse('ash-remote://ssh+build//server/share/file.ts')), '\\\\server\\share\\file.ts');
	assert.equal(labels.getUriLabel(URI.parse('ash-remote://ssh+posix/work/part%5Cname.ts%20')), '/work/part\\name.ts ');
	using formatter = labels.registerFormatter({ scheme: 'virtual', formatting: { label: '${path}/END', separator: '\\', normalizeDriveLetter: true } });
	const virtual = URI.parse('virtual:/c:/code/main.ts');
	assert.equal(labels.getUriLabel(virtual), 'C:\\code\\main.ts\\END');
	assert.equal(labels.getUriBasenameLabel(virtual), 'END');
});
