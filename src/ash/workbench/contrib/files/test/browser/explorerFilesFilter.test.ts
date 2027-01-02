import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { dirname } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { Schemas } from '../../../../../base/common/network.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { FileKind, FileSystemProviderCapabilities } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestWorkspaceService } from '../../../../services/configuration/test/common/testServices.js';
import { ExplorerDataSource, FileSorter } from '../../browser/views/explorerViewer.js';
import { ExplorerItem } from '../../common/explorerModel.js';
import '../../browser/files.contribution.js';

class ExplorerTree extends Disposable {
	readonly root = URI.file('/project');
	readonly settings = this._register(new TestWorkspaceService({ id: 'project', uri: this.root }));
	readonly files = this._register(new FileService());
	readonly provider = this._register(new InMemoryFileSystemProvider());
	readonly source = this._register(new ExplorerDataSource(new FileSorter(this.settings), this.files, this.settings, this.settings));
	readonly folder = new ExplorerItem(this.root, 'project', FileKind.Directory);

	constructor() {
		super();
		this._register(this.files.registerProvider(Schemas.file, this.provider));
	}

	async write(path: string, content = '') {
		const resource = URI.joinPath(this.root, path);
		await this.files.createDirectory(dirname(resource));
		await this.files.writeFile({ resource, content });
	}

	async names(folder = this.folder) {
		return (await this.source.getChildren(folder)).map(item => item.name);
	}
}

suite('Explorer file filtering', () => {
	test('keeps only the path to an included subtree and applies exceptions before file nesting', async () => {
		using tree = new ExplorerTree();
		await tree.write('vendor/deps/types/api.js');
		await tree.write('vendor/deps/other.js');
		await tree.write('vendor/tool.js');
		await tree.write('app.js');
		await tree.write('keep.js');
		await tree.settings.updateValue('files.exclude', { vendor: true, '**/*.js': true, '!vendor/deps/types': true, '!keep.js': true });
		const [vendor] = await tree.source.getChildren(tree.folder);
		assert.deepEqual(await tree.names(), ['vendor', 'keep.js']);
		assert.deepEqual(await tree.names(vendor), ['deps']);
		const [deps] = await tree.source.getChildren(vendor!);
		assert.deepEqual(await tree.names(deps), ['types']);
		const [types] = await tree.source.getChildren(deps!);
		assert.deepEqual(await tree.names(types), ['api.js']);
	});

	test('recompiles globs and sibling conditions for the current provider casing', async () => {
		using tree = new ExplorerTree();
		await tree.write('example.ts');
		await tree.write('EXAMPLE.JS');
		await tree.write('KEEP.js');
		await tree.settings.updateValue('files.exclude', { '*.JS': { when: '$(basename).ts' }, 'KEEP.*': true, '!keep.js': true });
		assert.deepEqual(await tree.names(), ['EXAMPLE.JS', 'example.ts']);
		Object.defineProperty(tree.provider, 'capabilities', { value: tree.provider.capabilities & ~FileSystemProviderCapabilities.PathCaseSensitive });
		assert.deepEqual(await tree.names(), ['example.ts', 'KEEP.js']);
	});

	test('reloads nested ignore rules on edits and deletion, including parents discovered after the child', async () => {
		using tree = new ExplorerTree();
		await tree.write('src/log.txt');
		await tree.write('src/one.tmp');
		await tree.write('src/keep.tmp');
		await tree.write('src/.gitignore', '*.txt\n!keep.tmp');
		const [src] = await tree.source.getChildren(tree.folder);
		assert.deepEqual(await tree.names(src), ['.gitignore', 'keep.tmp', 'log.txt', 'one.tmp']);
		await tree.settings.updateValue('explorer.excludeGitIgnore', true);
		assert.deepEqual(await tree.names(src), ['.gitignore', 'keep.tmp', 'one.tmp']);
		await tree.write('.gitignore', '*.tmp');
		assert.deepEqual(await tree.names(src), ['.gitignore', 'keep.tmp']);
		await tree.write('src/.gitignore', '!keep.tmp');
		assert.deepEqual(await tree.names(src), ['.gitignore', 'keep.tmp', 'log.txt']);
		await tree.files.delete(URI.joinPath(tree.root, 'src/.gitignore'), 'error', 'fileOrEmptyDirectory');
		assert.deepEqual(await tree.names(src), ['log.txt']);
		await tree.files.delete(URI.joinPath(tree.root, '.gitignore'), 'error', 'fileOrEmptyDirectory');
		assert.deepEqual(await tree.names(src), ['keep.tmp', 'log.txt', 'one.tmp']);
	});

	test('showing a file inside a Git-ignored folder leaves its siblings hidden', async () => {
		using tree = new ExplorerTree();
		await tree.write('.gitignore', 'out/');
		await tree.write('out/bin');
		await tree.write('out/manifest');
		await tree.settings.updateValue('explorer.excludeGitIgnore', true);
		assert.deepEqual(await tree.names(), ['.gitignore']);
		await tree.settings.updateValue('files.exclude', { '!out/manifest': true });
		const [out] = await tree.source.getChildren(tree.folder);
		assert.deepEqual(await tree.names(out), ['manifest']);
		await tree.settings.updateValue('explorer.excludeGitIgnore', false);
		assert.deepEqual(await tree.names(out), ['bin', 'manifest']);
	});
});
