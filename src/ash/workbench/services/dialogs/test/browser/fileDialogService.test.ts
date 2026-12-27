import { registerTestWorkbenchHostServices } from '../../../../test/common/workbenchHostTestServices.js';
import '../../../../../editor/test/browser/testEditorDom.js';
import { BrowserHostService } from '../../../host/browser/browserHostService.js';
import type { ILifecycleService } from '../../../lifecycle/common/lifecycle.js';
import { IPathService } from '../../../../../platform/path/common/pathService.js';
import { IHostService } from '../../../host/browser/host.js';
import { TestHostService } from '../../../host/test/browser/testHostService.js';
import { TestWorkspaceService } from '../../../configuration/test/common/testServices.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { afterEach, suiteTeardown } from 'mocha';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { createDisconnectedRendererApi } from '../../../../browser/rendererApi.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';

import '../../../path/browser/pathService.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ConfirmResult, DialogResult, DialogSeverity, type IDialogService, IFileDialogService, type IInputDialogOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import type { HTMLFileSystemProvider } from '../../../../../platform/files/browser/htmlFileSystemProvider.js';
import { FileKind, FileNotFoundError, IFileService } from '../../../../../platform/files/common/files.js';
import type { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { openPickedFolder } from '../../browser/abstractFileDialogService.js';
import { FileDialogService } from '../../browser/fileDialogService.js';
import { DialogService } from '../../common/dialogService.js';
import type { IWebWorkspaceClient } from '../../../workspaces/browser/appServerWebWorkspaceClient.js';

test('file dialog service owns the save, discard, and cancel decision', async () => {
	using dialogs = new DialogService();
	const service = createFileDialogService({
		kind: 'server', client: {} as IWebWorkspaceClient,
		quickInput: () => { throw new Error('No picker expected'); },
		fileService: () => { throw new Error('No file service expected'); },
		workspaceRoot: () => undefined,
	}, () => dialogs);
	const result = service.showSaveConfirm([URI.file('/work/draft.md')], { detail: 'The file changed on disk.' });
	const item = dialogs.model.dialogs[0];
	assert.deepEqual(item?.request, {
		kind: 'choice', severity: DialogSeverity.Warning, title: 'Save Changes',
		message: 'Do you want to save the changes you made to draft.md?',
		detail: "Your changes will be lost if you don't save them.\nThe file changed on disk.",
		checkbox: undefined, custom: undefined, buttons: ['Save', "Don't Save"], cancelButton: 'Cancel',
	});
	item?.close({ button: DialogResult.Primary, buttonIndex: 1 });
	assert.equal(await result, ConfirmResult.DONT_SAVE);
	const cancelled = service.showSaveConfirm(['draft.md']);
	dialogs.model.dialogs[0]?.cancel();
	assert.equal(await cancelled, ConfirmResult.CANCEL);
	assert.equal(await service.showSaveConfirm([]), ConfirmResult.DONT_SAVE);
});

test('a file conflict keeps the discard choice and shows the caller detail', async () => {
	using dialogs = new DialogService();
	const service = createFileDialogService({
		kind: 'server', client: {} as IWebWorkspaceClient,
		quickInput: () => { throw new Error('No picker expected'); },
		fileService: () => { throw new Error('No file service expected'); },
		workspaceRoot: () => undefined,
	}, () => dialogs);
	const result = service.showSaveConfirm(['draft.pdf'], { detail: 'The file changed on disk.' });
	const item = dialogs.model.dialogs[0]!;
	assert.equal(item.request.detail, "Your changes will be lost if you don't save them.\nThe file changed on disk.");
	assert.equal(item.request.kind, 'choice');
	assert.deepEqual(item.request.buttons, ['Save', "Don't Save"]);
	item.cancel();
	assert.equal(await result, ConfirmResult.CANCEL);
});

test('file dialog service lists multiple unsaved files and offers Save All', async () => {
	using dialogs = new DialogService();
	const service = createFileDialogService({
		kind: 'server', client: {} as IWebWorkspaceClient,
		quickInput: () => { throw new Error('No picker expected'); },
		fileService: () => { throw new Error('No file service expected'); },
		workspaceRoot: () => undefined,
	}, () => dialogs);
	const result = service.showSaveConfirm(['one.md', URI.file('/work/two.md')]);
	const request = dialogs.model.dialogs[0]?.request;
	assert.equal(request?.message, 'Do you want to save the changes to the following 2 files?');
	assert.equal(request?.detail, "one.md\ntwo.md\nYour changes will be lost if you don't save them.");
	assert.deepEqual(request?.kind === 'choice' ? request.buttons : undefined, ['Save All', "Don't Save"]);
	dialogs.model.dialogs[0]?.close({ button: DialogResult.Primary, buttonIndex: 0 });
	assert.equal(await result, ConfirmResult.SAVE);
});

test('browser folder selection registers the chosen directory once', async () => {
	const handle = { name: 'notes' } as FileSystemDirectoryHandle;
	const registered: FileSystemDirectoryHandle[] = [];
	const provider = {
		async registerDirectoryHandle(value: FileSystemDirectoryHandle) {
			registered.push(value);
			return URI.file('/@browser/notes');
		},
	} as HTMLFileSystemProvider;
	const service = createFileDialogService({
		kind: 'local', provider, pickDirectory: async () => handle,
		quickInput: () => { throw new Error('No file picker expected'); },
		fileService: () => { throw new Error('No file service expected'); },
		workspaceRoot: () => undefined,
	}, () => { throw new Error('No message dialog expected'); });

	assert.deepEqual(await service.showOpenDialog({ canSelectFiles: false, canSelectFolders: true }), [URI.file('/@browser/notes')]);
	assert.deepEqual(registered, [handle]);
});

test('browser folder picker starts in the requested authorized directory', async () => {
	const startIn = { name: 'notes' } as FileSystemDirectoryHandle;
	let received: FileSystemDirectoryHandle | undefined;
	const provider = {
		getDirectoryHandle: async (resource: URI) => {
			assert.deepEqual(resource, URI.file('/@browser/session/notes'));
			return startIn;
		},
		registerDirectoryHandle: async () => URI.file('/@browser/selected'),
	} as unknown as HTMLFileSystemProvider;
	const service = createFileDialogService({
		kind: 'local', provider,
		pickDirectory: async initial => { received = initial; return startIn; },
		quickInput: () => { throw new Error('No Quick Pick expected'); },
		fileService: () => { throw new Error('No file service expected'); },
		workspaceRoot: () => undefined,
	}, () => { throw new Error('No message expected'); });
	assert.deepEqual(await service.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, defaultUri: URI.file('/@browser/session/notes') }), [URI.file('/@browser/selected')]);
	assert.equal(received, startIn);
});

test('browser Save As selects a directory and reads the file name from a dialog', async () => {
	const inputs: string[] = [];
	const provider = {
		async registerDirectoryHandle() { return URI.file('/@browser/notes'); },
	} as unknown as HTMLFileSystemProvider;
	const dialogs = {
		async input(options: { readonly inputs: readonly { readonly value?: string; }[]; }) {
			inputs.push(options.inputs[0]?.value ?? '');
			return { confirmed: true, values: ['draft with spaces.txt'] };
		},
	} as unknown as IDialogService;
	const service = createFileDialogService({
		kind: 'local', provider, pickDirectory: async () => ({ name: 'notes' }) as FileSystemDirectoryHandle,
		quickInput: () => { throw new Error('No file picker expected'); },
		fileService: () => ({ stat: async (resource: URI) => { throw new FileNotFoundError(resource); } }) as unknown as IFileService,
		workspaceRoot: () => undefined,
	}, () => dialogs);

	assert.deepEqual(await service.pickFileToSave(URI.file('/Untitled-1')), URI.file('/@browser/notes/draft with spaces.txt'));
	assert.deepEqual(inputs, ['Untitled-1']);
});

test('browser Save As requires confirmation before replacing an existing file', async () => {
	let confirmed = false;
	const existing = URI.file('/@browser/notes/report.txt');
	const dialogs = {
		input: async () => ({ confirmed: true, values: ['report.txt'] }),
		confirm: async () => ({ confirmed }),
	} as unknown as IDialogService;
	const service = createFileDialogService({
		kind: 'local',
		provider: { registerDirectoryHandle: async () => URI.file('/@browser/notes') } as unknown as HTMLFileSystemProvider,
		pickDirectory: async () => ({ name: 'notes' }) as FileSystemDirectoryHandle,
		quickInput: () => { throw new Error('No file picker expected'); },
		fileService: () => ({ stat: async () => ({ kind: FileKind.File }) }) as unknown as IFileService,
		workspaceRoot: () => undefined,
	}, () => dialogs);

	assert.equal(await service.pickFileToSave(URI.file('/report.txt')), undefined);
	confirmed = true;
	assert.deepEqual(await service.pickFileToSave(URI.file('/report.txt')), existing);
});

test('server folder selection navigates directories before returning the chosen path', async () => {
	const listed: string[] = [];
	const client = {
		async list(path: string) {
			listed.push(path);
			return path === ''
				? { path: '/work', parent: null, directories: [{ name: 'notes', path: '/work/notes' }] }
				: { path: '/work/notes', parent: '/work', directories: [] };
		},
		async authorize() { throw new Error('Authorization is owned by workspace opening'); },
	} as IWebWorkspaceClient;
	let pickerCount = 0;
	const quickInput = {
		createQuickPick() {
			const accepted = new Emitter<{ inBackground: boolean; }>();
			const hidden = new Emitter<void>();
			const index = pickerCount++;
			return {
				items: [] as IQuickPickItem[], selectedItems: [] as IQuickPickItem[],
				onDidAccept: accepted.event,
				onDidHide: hidden.event,
				show() { this.selectedItems = [this.items[index === 0 ? 1 : 0]!]; accepted.fire({ inBackground: false }); },
				dispose() { accepted.dispose(); hidden.dispose(); },
				[Symbol.dispose]() { accepted.dispose(); hidden.dispose(); },
			};
		},
	} as unknown as IQuickInputService;
	const service = createFileDialogService({
		kind: 'server', client, quickInput: () => quickInput, workspaceRoot: () => URI.file('/work'),
		fileService: () => { throw new Error('No file service expected'); },
	}, () => { throw new Error('No message dialog expected'); });

	assert.deepEqual(await service.showOpenDialog({ canSelectFiles: false, canSelectFolders: true }), [URI.file('/work/notes')]);
	assert.deepEqual(listed, ['', '/work/notes']);
});

test('browser Open File browses the current workspace and returns the chosen file', async () => {
	const root = URI.file('/work');
	const notes = URI.file('/work/notes');
	const paper = URI.file('/work/notes/paper.md');
	const listed: URI[] = [];
	const files = {
		async readDirectory(resource: URI) {
			listed.push(resource);
			return resource.toString() === root.toString()
				? [{ resource: notes, name: 'notes', kind: FileKind.Directory }]
				: [{ resource: paper, name: 'paper.md', kind: FileKind.File }];
		},
	} as unknown as IFileService;
	const quickInput = {
		createQuickPick() {
			const accepted = new Emitter<{ inBackground: boolean; }>();
			const hidden = new Emitter<void>();
			const triggered = new Emitter<{ item: IQuickPickItem; button: { id: string; label: string; }; }>();
			return {
				items: [] as IQuickPickItem[], selectedItems: [] as IQuickPickItem[],
				onDidAccept: accepted.event,
				onDidHide: hidden.event,
				onDidTriggerItemButton: triggered.event,
				show() { this.selectedItems = [this.items.find(item => item.label !== '..')!]; accepted.fire({ inBackground: false }); },
				dispose() { accepted.dispose(); hidden.dispose(); triggered.dispose(); },
				[Symbol.dispose]() { accepted.dispose(); hidden.dispose(); triggered.dispose(); },
			};
		},
	} as unknown as IQuickInputService;
	const service = createFileDialogService({
		kind: 'server',
		client: {} as IWebWorkspaceClient,
		quickInput: () => quickInput,
		fileService: () => files,
		workspaceRoot: () => root,
	}, () => { throw new Error('No message dialog expected'); });

	assert.deepEqual(await service.showOpenDialog({ canSelectFiles: true, canSelectFolders: false }), [paper]);
	assert.deepEqual(listed, [root, notes]);
});

test('browser file dialog filters files and returns every selected file from the default folder', async () => {
	const root = URI.file('/work');
	const folder = URI.file('/work/docs');
	const first = URI.file('/work/docs/first.md');
	const second = URI.file('/work/docs/second.MD');
	const shown: string[][] = [];
	let step = 0;
	const quickInput = {
		createQuickPick() {
			const accepted = new Emitter<{ inBackground: boolean; }>();
			const hidden = new Emitter<void>();
			const triggered = new Emitter<{ item: IQuickPickItem; button: { id: string; label: string; }; }>();
			return {
				items: [] as IQuickPickItem[], selectedItems: [] as IQuickPickItem[],
				onDidAccept: accepted.event,
				onDidHide: hidden.event,
				onDidTriggerItemButton: triggered.event,
				show() {
					shown.push(this.items.map(item => item.label));
					this.selectedItems = [this.items[[0, 1, 3, 0][step++]!]!]; accepted.fire({ inBackground: false });
				},
				dispose() { accepted.dispose(); hidden.dispose(); triggered.dispose(); },
				[Symbol.dispose]() { accepted.dispose(); hidden.dispose(); triggered.dispose(); },
			};
		},
	} as unknown as IQuickInputService;
	const files = {
		stat: async () => ({ kind: FileKind.Directory }),
		readDirectory: async () => [
			{ resource: first, name: 'first.md', kind: FileKind.File },
			{ resource: second, name: 'second.MD', kind: FileKind.File },
			{ resource: URI.file('/work/docs/skip.txt'), name: 'skip.txt', kind: FileKind.File },
		],
	} as unknown as IFileService;
	const service = createFileDialogService({ kind: 'server', client: {} as IWebWorkspaceClient, quickInput: () => quickInput, fileService: () => files, workspaceRoot: () => root }, () => { throw new Error('No message expected'); });
	const result = await service.showOpenDialog({
		canSelectFiles: true, canSelectFolders: false, canSelectMany: true, defaultUri: folder,
		filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'Text', extensions: ['txt'] }],
	});
	assert.deepEqual(result, [first, second]);
	assert.deepEqual(shown[0], ['Markdown', 'Text']);
	assert.ok(shown[1]?.includes('Select first.md'));
	assert.ok(!shown.flat().includes('skip.txt'));
	assert.ok(shown[3]?.[0]?.startsWith('Done (2)'));
});

test('server folder dialog selects folders across directory navigation', async () => {
	const shown: string[][] = [];
	let step = 0;
	const quickInput = {
		createQuickPick() {
			const accepted = new Emitter<{ inBackground: boolean; }>();
			const hidden = new Emitter<void>();
			const triggered = new Emitter<{ item: IQuickPickItem; button: { id: string; label: string; }; }>();
			return {
				items: [] as IQuickPickItem[], selectedItems: [] as IQuickPickItem[], onDidAccept: accepted.event, onDidHide: hidden.event, onDidTriggerItemButton: triggered.event,
				show() {
					shown.push(this.items.map(item => item.label));
					const label = ['Select /work', 'other', 'Select /work/other', 'Done (2)'][step++];
					this.selectedItems = [this.items.find(item => item.label === label)!]; accepted.fire({ inBackground: false });
				},
				dispose() { accepted.dispose(); hidden.dispose(); triggered.dispose(); },
				[Symbol.dispose]() { accepted.dispose(); hidden.dispose(); triggered.dispose(); },
			};
		},
	} as unknown as IQuickInputService;
	const client = {
		list: async (path: string) => path === '' || path === '/work'
			? { path: '/work', parent: null, directories: [{ path: '/work/other', name: 'other' }] }
			: { path: '/work/other', parent: '/work', directories: [] }, authorize: async () => { throw new Error('Not needed'); }
	} as IWebWorkspaceClient;
	const service = createFileDialogService({ kind: 'server', client, quickInput: () => quickInput, fileService: () => { throw new Error('No file service expected'); }, workspaceRoot: () => undefined }, () => { throw new Error('No message expected'); });
	assert.deepEqual(await service.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: true }), [URI.file('/work'), URI.file('/work/other')]);
	assert.ok(shown[3]?.includes('Done (2)'));
});

test('opening a folder blocked by an active request explains why the workspace stayed open', async () => {
	using dialogs = new DialogService();
	const host = new TestHostService();
	host.openWindow = async () => { throw new Error('Finish the active request'); };
	const shown = new Promise<void>(resolve => Event.once(dialogs.onWillShowDialog)(resolve));
	const opening = openPickedFolder(URI.file('/work'), host, () => dialogs);
	await shown;
	const item = dialogs.model.dialogs[0]!;
	assert.equal(item.request.kind, 'message');
	assert.equal(item.request.severity, DialogSeverity.Info);
	assert.match(item.request.message, /Finish the active request/);
	assert.match(item.request.detail!, /kept unchanged/);
	item.cancel();
	await opening;
});

test('opening a file without a workspace shows a warning before asking for a selection', async () => {
	using dialogs = new DialogService();
	const service = createFileDialogService({
		kind: 'server', client: {} as IWebWorkspaceClient, workspaceRoot: () => undefined,
		quickInput: () => assert.fail('Unexpected picker'), fileService: () => assert.fail('Unexpected file access'),
	}, () => dialogs);
	const opening = service.showOpenDialog({ canSelectFiles: true });
	const item = dialogs.model.dialogs[0]!;
	assert.equal(item.request.kind, 'message');
	assert.equal(item.request.severity, DialogSeverity.Warning);
	assert.equal(item.request.message, 'Open a folder to choose a file.');
	item.cancel();
	assert.equal(await opening, undefined);
});

test('browser Save As applies the chosen filter and custom dialog labels', async () => {
	const messages: string[] = [];
	let inputs = 0;
	const dialogs = {
		input: async (options: { title?: string; primaryButton?: string; }) => {
			assert.equal(options.title, 'Export');
			assert.equal(options.primaryButton, 'Write');
			return { confirmed: true, values: [inputs++ === 0 ? 'report.txt' : 'report.md'] };
		},
		error: async (message: string) => { messages.push(message); },
	} as unknown as IDialogService;
	const service = createFileDialogService({
		kind: 'server', client: {} as IWebWorkspaceClient,
		quickInput: () => { throw new Error('No filter picker expected'); },
		fileService: () => ({ stat: async (resource: URI) => { throw new FileNotFoundError(resource); } }) as unknown as IFileService,
		workspaceRoot: () => URI.file('/work'),
	}, () => dialogs);
	assert.deepEqual(await service.showSaveDialog({ title: 'Export', saveLabel: 'Write', defaultUri: URI.file('/work/report.md'), filters: [{ name: 'Markdown', extensions: ['md'] }] }), URI.file('/work/report.md'));
	assert.equal(inputs, 2);
	assert.deepEqual(messages, ['Choose a file name matching the selected file types.']);
	await assert.rejects(service.showOpenDialog({ canSelectFiles: true, availableFileSystems: ['other'] }), /file scheme only/);
});

test('browser document open chooses an authorized folder without replacing the workspace', async () => {
	const root = URI.file('/@browser/chosen');
	const paper = root.joinPathSegment('design.ash-design.json');
	const handle = { name: 'chosen' } as FileSystemDirectoryHandle;
	const provider = {
		registerDirectoryHandle: async () => root,
		getDirectoryHandle: async (resource: URI) => { assert.deepEqual(resource, root); return handle; },
	} as unknown as HTMLFileSystemProvider;
	const files = {
		stat: async (resource: URI) => ({ resource, kind: resource.toString() === paper.toString() ? FileKind.File : FileKind.Directory }),
		readDirectory: async () => [{ resource: paper, name: 'design.ash-design.json', kind: FileKind.File }],
	} as unknown as IFileService;
	const quickInput = {
		createQuickPick() {
			const accepted = new Emitter<{ inBackground: boolean; }>();
			const hidden = new Emitter<void>();
			const triggered = new Emitter<{ item: IQuickPickItem; button: { id: string; label: string; }; }>();
			return {
				items: [] as IQuickPickItem[], selectedItems: [] as IQuickPickItem[], onDidAccept: accepted.event, onDidHide: hidden.event, onDidTriggerItemButton: triggered.event,
				show() { this.selectedItems = [this.items[0]]; accepted.fire({ inBackground: false }); },
				dispose() { accepted.dispose(); hidden.dispose(); triggered.dispose(); },
				[Symbol.dispose]() { accepted.dispose(); hidden.dispose(); triggered.dispose(); },
			};
		},
	} as unknown as IQuickInputService;
	const service = createFileDialogService({ kind: 'local', provider, pickDirectory: async () => handle, quickInput: () => quickInput, fileService: () => files, workspaceRoot: () => undefined }, () => { throw new Error('Unexpected message'); });
	assert.deepEqual(await service.showOpenDialog({ canSelectFiles: true, filters: [{ name: 'Ash design', extensions: ['ash-design.json'] }] }), [paper]);
	assert.deepEqual(await service.showOpenDialog({ canSelectFiles: true, defaultUri: paper, filters: [{ name: 'Ash design', extensions: ['json'] }] }), [paper]);
});

test('server Save As preserves a POSIX basename and trailing spaces', async () => {
	const suggested = URI.parse('file:///work/part%5Cname.txt');
	const defaults: string[] = [];
	const dialogs = {
		input: async (options: IInputDialogOptions) => {
			defaults.push(options.inputs[0]?.value ?? '');
			return { confirmed: true, values: ['part\\name.txt '] };
		}
	} as unknown as IDialogService;
	const service = createFileDialogService({
		kind: 'server', client: {} as IWebWorkspaceClient, workspaceRoot: () => URI.parse('file:///work'),
		quickInput: () => { throw new Error('Unexpected picker'); },
		fileService: () => ({ stat: async (resource: URI) => { throw new FileNotFoundError(resource); } }) as unknown as IFileService,
	}, () => dialogs, OperatingSystem.Linux);
	assert.equal((await service.showSaveDialog({ defaultUri: suggested }))?.path, '/work/part\\name.txt ');
	assert.deepEqual(defaults, ['part\\name.txt']);
});

test('server Save As rejects Windows aliases before touching disk and accepts the corrected name', async () => {
	const names = ['CON.txt', 'corrected.txt'];
	const messages: string[] = [];
	const checked: string[] = [];
	const dialogs = {
		input: async () => ({ confirmed: true, values: [names.shift()!] }),
		error: async (message: string) => { messages.push(message); },
	} as unknown as IDialogService;
	const service = createFileDialogService({
		kind: 'server', client: {} as IWebWorkspaceClient, workspaceRoot: () => URI.parse('file:///C:/work'),
		quickInput: () => { throw new Error('Unexpected picker'); },
		fileService: () => ({ stat: async (resource: URI) => { checked.push(resource.path); throw new FileNotFoundError(resource); } }) as unknown as IFileService,
	}, () => dialogs, OperatingSystem.Windows);
	assert.equal((await service.showSaveDialog({}))?.path, '/C:/work/corrected.txt');
	assert.deepEqual({ messages, checked }, { messages: ['Enter a valid file name for the target file system.'], checked: ['/C:/work/corrected.txt'] });
});

for (const { label, os, resource, path } of [
	{ label: 'Windows drive', os: OperatingSystem.Windows, resource: URI.parse('file:///C:/work/notes'), path: 'C:\\work\\notes' },
	{ label: 'Windows UNC', os: OperatingSystem.Windows, resource: URI.parse('file://server/share/notes'), path: '\\\\server\\share\\notes' },
	{ label: 'POSIX backslash', os: OperatingSystem.Linux, resource: URI.parse('file:///work/part%5Cname'), path: '/work/part\\name' },
	{ label: 'POSIX colon', os: OperatingSystem.Linux, resource: URI.parse('file:///C:/work'), path: '/C:/work' },
]) {
	test(`server folder selection and authorization preserve ${label} paths`, async () => {
		const listed: string[] = [];
		const authorized: string[] = [];
		let activated = false;
		const quickInput = {
			createQuickPick() {
				const accepted = new Emitter<{ inBackground: boolean; }>();
				const hidden = new Emitter<void>();
				return {
					items: [] as IQuickPickItem[], selectedItems: [] as IQuickPickItem[], onDidAccept: accepted.event, onDidHide: hidden.event,
					show() { this.selectedItems = [this.items[0]!]; accepted.fire({ inBackground: false }); },
					dispose() { accepted.dispose(); hidden.dispose(); },
					[Symbol.dispose]() { this.dispose(); },
				};
			},
		} as unknown as IQuickInputService;
		const client: IWebWorkspaceClient = {
			list: async selected => { listed.push(selected); return { path, parent: null, directories: [] }; },
			authorize: async selected => { authorized.push(selected); return () => { activated = true; }; },
		};
		const dialogs = { confirm: async () => ({ confirmed: true }) } as unknown as IDialogService;
		const home = os === OperatingSystem.Windows ? 'C:\\Users\\picker' : '/home/picker';
		const services = createServices(os, home);
		const service = services.createInstance(FileDialogService, {
			kind: 'server', workspaceRoot: () => undefined, quickInput: () => quickInput,
			client,
			fileService: () => { throw new Error('Folder listing is owned by the workspace client'); },
		}, () => dialogs);
		assert.deepEqual(await service.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, defaultUri: resource }), [resource]);
		assert.deepEqual(listed, [path]);
		services.registerInstance(IFileDialogService, service);
		using workspace = new BrowserHostService({ workspaceProvider: { kind: 'server', client, prepareSwitch: async () => true } }, {} as ILifecycleService, dialogs, services.get(IPathService), {} as IFileService);
		const picked = await service.showOpenDialog({ canSelectFiles: false, canSelectFolders: true });
		await workspace.openWindow([{ folderUri: picked![0]! }]);
		assert.deepEqual({ listed, authorized, activated }, { listed: [path, home, path], authorized: [path], activated: true });
	});
}

const serviceFixtures = new DisposableStore();
afterEach(() => serviceFixtures.clear());
suiteTeardown(() => serviceFixtures.dispose());

function createFileDialogService(host: ConstructorParameters<typeof FileDialogService>[0], dialogs: () => IDialogService, os: OperatingSystem = OperatingSystem.Linux): FileDialogService {
	return createServices(os).createInstance(FileDialogService, host, dialogs);
}

function createServices(os: OperatingSystem, userHome?: string): InstantiationService {
	const api = createDisconnectedRendererApi();
	const services = serviceFixtures.add(new InstantiationService(new ServiceCollection(...getSingletonServiceDescriptors())));
	services.registerInstance(IHostService, new TestHostService());
	services.registerInstance(IWorkspaceContextService, serviceFixtures.add(new TestWorkspaceService({ id: 'dialog-test', folders: [] })));
	registerTestWorkbenchHostServices(services, { ...api, appServer: { ...api.appServer, operatingSystem: os, userHome, isAvailable: true } });
	return services;
}
