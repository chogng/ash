import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import { setARIAContainer } from '../../../../../base/browser/ui/aria/aria.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { Schemas } from '../../../../../base/common/network.js';
import { dirname, extUri } from '../../../../../base/common/resources.js';
import { IClipboardService, type IClipboardResources } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDialogService, type IActionPromptOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService, FileKind, FileNotFoundError } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IPathService } from '../../../../../platform/path/common/pathService.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { TestWorkspaceService } from '../../../../services/configuration/test/common/testServices.js';
import { IFilesConfigurationService, FilesConfigurationService } from '../../../../services/filesConfiguration/common/filesConfigurationService.js';
import { IWorkingCopyFileService, WorkingCopyFileService } from '../../../../services/workingCopy/common/workingCopyFileService.js';
import { BrowserWorkingCopyService } from '../../../../services/workingCopy/browser/browserWorkingCopyService.js';
import { IExplorerService } from '../../browser/files.js';
import { ExplorerService } from '../../browser/explorerService.js';
import { ExplorerItem } from '../../common/explorerModel.js';
import { pasteExplorerItems } from '../../browser/fileActions.js';
import { canMergeFolders, getMergeFileEdits } from '../../browser/fileImportExport.js';
import { FileDragAndDrop } from '../../browser/views/explorerViewer.js';
import '../../browser/files.contribution.js';

const root = URI.file('/project');
const from = URI.joinPath(root, 'from/docs');
const dest = URI.joinPath(root, 'to');
const to = URI.joinPath(dest, 'docs');

class Transfer extends Disposable {
	readonly services = this._register(new InstantiationService());
	readonly workspace = this._register(new TestWorkspaceService({ id: 'project', uri: root }));
	readonly files = this._register(new FileService());
	readonly provider = this._register(new InMemoryFileSystemProvider());
	readonly identity = this._register(new UriIdentityService(this.files));
	readonly copies = this._register(new BrowserWorkingCopyService(this.identity));
	readonly moves = this._register(new WorkingCopyFileService(this.copies, this.identity, this.files));
	readonly configuration = this._register(new FilesConfigurationService(this.workspace, this.workspace));
	clipboard: IClipboardResources = { resources: [from], operation: 'copy' };
	choice: 'merge' | 'replace' | 'cancel' = 'merge';
	onPrompt?: () => void;
	prompts = 0;

	constructor() {
		super();
		this._register(this.files.registerProvider(Schemas.file, this.provider));
		this.services.registerInstance(IFileService, this.files);
		this.services.registerInstance(IConfigurationService, this.workspace);
		this.services.registerInstance(IWorkspaceContextService, this.workspace);
		this.services.registerInstance(IWorkingCopyFileService, this.moves);
		this.services.registerInstance(IFilesConfigurationService, this.configuration);
		this.services.registerInstance(IPathService, { hasValidBasename: async (_resource: URI, name?: string) => !!name } as IPathService);
		this.services.registerInstance(IProgressService, { _serviceBrand: undefined, withProgress: (_options, task) => task({ report() { } }) });
		this.services.registerInstance(IDialogService, {
			prompt: async <T>(options: IActionPromptOptions<T>) => {
				this.prompts++;
				this.onPrompt?.();
				assert.equal(options.buttons?.length, 2);
				if (this.choice === 'cancel') return {};
				return { result: await options.buttons![this.choice === 'merge' ? 0 : 1]!.run({}) };
			},
		} as IDialogService);
		this.services.registerInstance(IClipboardService, {
			readResources: async () => this.clipboard,
			writeResources: async (resources, operation) => { this.clipboard = { resources, operation }; },
		} as IClipboardService);
		const explorer = this._register(new ExplorerService(this.workspace, this.files, this.workspace));
		this.services.registerInstance(IExplorerService, explorer);
		this._register(explorer.registerView({
			getContext: () => [new ExplorerItem(dest, 'to', FileKind.Directory)],
			refresh: async () => { }, selectResource: async () => { }, getAccessibleContent: () => '', hasFocus: () => false, focus() { },
		}));
	}

	async write(folder: URI, path: string, content: string) {
		const resource = URI.joinPath(folder, path);
		await this.files.createDirectory(dirname(resource));
		await this.files.writeFile({ resource, content });
	}

	async read(folder: URI, path: string) {
		return (await this.files.readFile(URI.joinPath(folder, path))).content;
	}

	paste() {
		return this.services.invokeFunction(pasteExplorerItems);
	}
}

suite('Explorer folder transfers', () => {
	test('dropping a folder uses the same merge decision as paste', async () => {
		using t = new Transfer();
		await t.write(from, 'new.txt', 'new');
		await t.write(to, 'keep.txt', 'keep');
		const browser = new JSDOM('<body></body>');
		using windowLifetime = { [Symbol.dispose]: () => browser.window.close() };
		using aria = setARIAContainer(browser.window.document.body);
		const published = new DeferredPromise<void>();
		using listener = t.files.onDidChangeFiles(event => {
			if (event.contains(URI.joinPath(to, 'new.txt'))) void published.complete();
		});
		using dnd = t.services.createInstance(FileDragAndDrop, error => { void published.error(error); }, items => items);
		const target = new ExplorerItem(dest, 'to', FileKind.Directory);
		const item = new ExplorerItem(from, 'docs', FileKind.Directory);
		dnd.drop({ kind: 'internal', elements: [item], types: [], files: [] }, target, undefined, undefined, { ctrlKey: true, altKey: true } as DragEvent);
		await published.p;
		assert.equal(await t.read(to, 'new.txt'), 'new');
		assert.equal(await t.read(to, 'keep.txt'), 'keep');
		assert.equal(t.prompts, 1);
	});

	test('a link substituted while the prompt is open never receives a write', async () => {
		using t = new Transfer();
		await t.write(from, 'incoming', 'new');
		await t.write(to, 'existing', 'old');
		const stat = t.provider.stat.bind(t.provider);
		t.onPrompt = () => {
			t.provider.stat = async resource => extUri.isEqual(resource, to) ? { ...await stat(resource), kind: FileKind.SymbolicLink } : stat(resource);
		};
		await assert.rejects(t.paste(), /docs/);
		assert.equal(await t.read(to, 'existing'), 'old');
		await assert.rejects(t.files.stat(URI.joinPath(to, 'incoming')), FileNotFoundError);
	});

	test('switching workspaces during confirmation cancels the transfer', async () => {
		using t = new Transfer();
		await t.write(from, 'incoming', 'new');
		await t.write(to, 'existing', 'old');
		t.onPrompt = () => t.workspace.updateWorkspace({ id: 'elsewhere', uri: URI.file('/elsewhere') });
		await t.paste();
		assert.equal(t.prompts, 1);
		await assert.rejects(t.files.stat(URI.joinPath(to, 'incoming')), FileNotFoundError);
	});

	for (const operation of ['copy', 'move'] as const) {
		test(operation + ' merges overlapping directories and only replaces conflicting leaves', async () => {
			using t = new Transfer();
			t.clipboard = { resources: [from], operation };
			await t.write(from, 'nested/both.txt', 'new');
			await t.write(from, 'fresh/added.txt', 'added');
			await t.write(from, 'wasFile/child', 'tree');
			await t.write(from, 'wasFolder', 'leaf');
			await t.write(to, 'nested/both.txt', 'old');
			await t.write(to, 'nested/keep.txt', 'keep');
			await t.write(to, 'wasFile', 'leaf');
			await t.write(to, 'wasFolder/old.txt', 'tree');
			const moved: string[] = [];
			using listener = t.moves.onDidRunWorkingCopyFileOperation(event => {
				if (event.operation === 'move') moved.push(event.target.path);
			});
			await t.paste();
			assert.equal(t.prompts, 1);
			assert.equal(await t.read(to, 'nested/both.txt'), 'new');
			assert.equal(await t.read(to, 'nested/keep.txt'), 'keep');
			assert.equal(await t.read(to, 'fresh/added.txt'), 'added');
			assert.equal(await t.read(to, 'wasFile/child'), 'tree');
			assert.equal(await t.read(to, 'wasFolder'), 'leaf');
			assert.deepEqual((await t.files.readDirectory(to)).map(entry => entry.name).sort(), ['fresh', 'nested', 'wasFile', 'wasFolder']);
			if (operation === 'move') {
				assert.equal(moved.length, 4);
				await assert.rejects(t.files.stat(from), FileNotFoundError);
				assert.deepEqual(t.clipboard.resources, []);
			} else {
				assert.equal(moved.length, 0);
				assert.equal(await t.read(from, 'nested/both.txt'), 'new');
			}
		});
	}

	test('cancel preserves earlier siblings, the destination and the cut clipboard', async () => {
		using t = new Transfer();
		await t.write(root, 'from/first', 'first');
		await t.write(from, 'incoming', 'new');
		await t.write(to, 'existing', 'old');
		t.choice = 'cancel';
		t.clipboard = { resources: [URI.joinPath(root, 'from/first'), from], operation: 'move' };
		await t.paste();
		assert.equal(t.prompts, 1);
		assert.equal(t.clipboard.resources.length, 2);
		assert.equal(await t.read(root, 'from/first'), 'first');
		assert.equal(await t.read(from, 'incoming'), 'new');
		assert.equal(await t.read(to, 'existing'), 'old');
		await assert.rejects(t.files.stat(URI.joinPath(to, 'incoming')), FileNotFoundError);
	});

	test('explicit replacement removes destination-only files and preserves a copied source', async () => {
		using t = new Transfer();
		await t.write(from, 'incoming', 'new');
		await t.write(to, 'existing', 'old');
		t.choice = 'replace';
		await t.paste();
		assert.equal(await t.read(to, 'incoming'), 'new');
		assert.equal(await t.read(from, 'incoming'), 'new');
		await assert.rejects(t.files.stat(URI.joinPath(to, 'existing')), FileNotFoundError);
	});

	test('a failed copy restores the previous destination', async () => {
		using t = new Transfer();
		await t.write(from, 'entry', 'new');
		await t.write(to, 'entry', 'old');
		t.provider.copy = async () => { throw new Error('storage unavailable'); };
		await assert.rejects(t.paste(), /storage unavailable/);
		assert.equal(await t.read(to, 'entry'), 'old');
		assert.equal(await t.read(from, 'entry'), 'new');
		assert.deepEqual((await t.files.readDirectory(to)).map(entry => entry.name), ['entry']);
	});

	test('preflights configured read-only targets before writing any siblings', async () => {
		using t = new Transfer();
		await t.write(from, 'first', 'first');
		await t.write(from, 'locked', 'new');
		await t.write(to, 'locked', 'old');
		await t.workspace.updateValue('files.readonlyInclude', { '**/locked': true });
		await assert.rejects(t.paste(), /locked/);
		await assert.rejects(t.files.stat(URI.joinPath(to, 'first')), FileNotFoundError);
		assert.equal(await t.read(to, 'locked'), 'old');
	});

	test('neither follows symbolic links nor merges a folder into itself', async () => {
		using t = new Transfer();
		await t.write(from, 'sub/incoming', 'new');
		await t.write(to, 'sub/existing', 'keep');
		const link = URI.joinPath(to, 'sub');
		const stat = t.provider.stat.bind(t.provider);
		t.provider.stat = async resource => extUri.isEqual(resource, link) ? { ...await stat(resource), kind: FileKind.SymbolicLink } : stat(resource);
		assert.equal(await canMergeFolders(t.files, from, link), false);
		assert.equal(await canMergeFolders(t.files, link, from), false);
		assert.equal(await canMergeFolders(t.files, from, from), false);
		const edits = await getMergeFileEdits(t.files, [from], dest, true);
		assert.deepEqual(edits, [{ kind: 'copy', source: URI.joinPath(from, 'sub'), target: link, overwrite: true }]);
	});

	test('moving never recursively removes a new child left in the source', async () => {
		using t = new Transfer();
		await t.write(from, 'incoming', 'new');
		await t.write(to, 'existing', 'old');
		t.clipboard = { resources: [from], operation: 'move' };
		const rename = t.provider.rename.bind(t.provider);
		t.provider.rename = async (...args) => {
			await rename(...args);
			await t.write(from, 'later', 'added during move');
		};
		await assert.rejects(t.paste(), /not empty/);
		assert.equal(await t.read(from, 'later'), 'added during move');
		assert.equal(await t.read(to, 'incoming'), 'new');
	});
});
