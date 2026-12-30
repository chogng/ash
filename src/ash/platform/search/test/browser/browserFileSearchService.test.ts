import { strict as assert } from 'node:assert';
import { test } from 'mocha';
import type { IWorkspaceFoldersChangeEvent } from '../../../workspace/common/workspace.js';
import { URI } from '../../../../base/common/uri.js';
import { FileChangesEvent, FileKind } from '../../../files/common/files.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { BrowserFileSearchService } from '../../browser/browserFileSearchService.js';
import { isCancellationError } from '../../../../base/common/errors.js';

const folder = { target: { type: 'workspace' as const, dirId: 'browser-folder' }, resource: URI.file('/@browser/granted') };

const workspace = { _serviceBrand: undefined, onDidChangeWorkspace: Event.None, onDidChangeWorkspaceFolders: Event.None };
const fileEvents = {
	onDidChangeFiles: Event.None,
	onDidChangeFileSystemProviderRegistrations: Event.None,
	watch: () => toDisposable(() => { }),
	stat: async (resource: URI) => ({ resource, kind: FileKind.Directory, sizeBytes: 0, readonly: false, modifiedAtMillis: undefined }),
};

test('browser fuzzy rankings reuse the eligible inventory, respect grants and expire with changes', async () => {
	using changes = new Emitter<FileChangesEvent>();
	let reads = 0;
	let granted = true;
	using service = new BrowserFileSearchService({
		_serviceBrand: undefined,
		...fileEvents, onDidChangeFiles: changes.event,
		async stat(resource) { if (!granted) throw new Error('revoked'); return fileEvents.stat(resource); },
		async readDirectory(directory) {
			reads++;
			return ['ab.ts', 'az.ts'].map(name => ({ resource: URI.joinPath(directory, name), name, kind: FileKind.File }));
		},
	}, workspace);
	const search = (query: string) => service.fuzzy(folder, { query, maxResults: 1 });
	const a = await search('a');
	assert.equal((await search('az')).matches[0]?.path, 'az.ts');
	assert.equal(await search('a'), a);
	assert.equal(reads, 1);
	changes.fire(new FileChangesEvent([URI.joinPath(folder.resource, 'ab.ts')]));
	await search('a');
	assert.equal(reads, 2);
	granted = false;
	await assert.rejects(search('a'), /revoked/);
});

test('browser fuzzy results expire with workspace scope and only four exact rankings survive', async () => {
	using changed = new Emitter<IWorkspaceFoldersChangeEvent>();
	let reads = 0;
	let watches = 0;
	using service = new BrowserFileSearchService({
		_serviceBrand: undefined,
		...fileEvents,
		watch() { watches++; return toDisposable(() => { watches--; }); },
		async readDirectory(directory) {
			reads++;
			return [{ name: 'abcde', resource: URI.joinPath(directory, 'abcde'), kind: FileKind.File }];
		},
	}, { ...workspace, onDidChangeWorkspaceFolders: changed.event });
	const run = (query: string) => service.fuzzy(folder, { query, maxResults: 10 });
	const first = await run('a');
	for (const query of ['b', 'c', 'd', 'e']) await run(query);
	assert.notEqual(await run('a'), first);
	assert.equal(reads, 1);
	changed.fire({ added: [], removed: [], changed: [] });
	assert.equal(watches, 0);
	await run('a');
	assert.equal(reads, 2);
});

test('browser path discovery filters before truncation without reading file contents', async () => {
	using service = new BrowserFileSearchService({
		_serviceBrand: undefined,
		...fileEvents,
		async readDirectory(directory) {
			const entries: [string, FileKind][] = directory.path === folder.resource.path ? [['root.txt', FileKind.File], ['src', FileKind.Directory]] : [['中文.txt', FileKind.File], ['skip.txt', FileKind.File], ['link.txt', FileKind.SymbolicLink]];
			return entries.map(([name, kind]) => ({ resource: URI.joinPath(directory, name), name, kind }));
		},
	}, workspace);
	const result = await service.glob(folder, { includePatterns: ['**/*.txt'], excludePatterns: ['**/skip.txt'], maxResults: 1 });
	assert.deepEqual(result.matches.map(item => item.path), ['root.txt']);
	assert.equal(result.totalMatches, 2);
	const nested = await service.glob(folder, { includePatterns: ['src/*.txt'], excludePatterns: ['**/skip.txt'], maxResults: 1 });
	assert.deepEqual(nested.matches.map(item => item.path), ['src/中文.txt']);
});

test('browser path discovery stops a superseded directory scan', async () => {
	const controller = new AbortController();
	let reads = 0;
	using service = new BrowserFileSearchService({
		_serviceBrand: undefined,
		...fileEvents,
		async readDirectory(directory) {
			reads++;
			controller.abort();
			return [{ resource: URI.joinPath(directory, 'nested'), name: 'nested', kind: FileKind.Directory }];
		},
	}, workspace);
	await assert.rejects(service.glob(folder, { includePatterns: [], excludePatterns: [], maxResults: 100 }, controller.signal), isCancellationError);
	assert.equal(reads, 1);
});

test('browser fuzzy discovery ranks before truncation and matches case and Unicode', async () => {
	using service = new BrowserFileSearchService({
		_serviceBrand: undefined,
		...fileEvents,
		async readDirectory(directory) {
			return ['a_l_p_h_a.bin', 'ALPHA.bin', '中文.bin'].map(name => ({ resource: URI.joinPath(directory, name), name, kind: FileKind.File }));
		},
	}, workspace);
	const result = await service.fuzzy(folder, { query: 'alpha', maxResults: 1 });
	assert.deepEqual(result.matches.map(item => item.path), ['ALPHA.bin']);
	assert.equal(result.totalMatches, 2);
	assert.deepEqual((await service.fuzzy(folder, { query: '中文', maxResults: 1 })).matches.map(item => item.path), ['中文.bin']);
});

test('browser fuzzy discovery skips generated directories and stops cancelled scans', async () => {
	const controller = new AbortController();
	const visited: string[] = [];
	using service = new BrowserFileSearchService({
		_serviceBrand: undefined,
		...fileEvents,
		async readDirectory(directory) {
			visited.push(directory.path);
			if (directory.path === folder.resource.path) { return ['target', 'src'].map(name => ({ resource: URI.joinPath(directory, name), name, kind: FileKind.Directory })); }
			controller.abort();
			return [{ resource: URI.joinPath(directory, 'late.ts'), name: 'late.ts', kind: FileKind.File }];
		},
	}, workspace);
	await assert.rejects(service.fuzzy(folder, { query: 'late', maxResults: 1 }, controller.signal), isCancellationError);
	assert.deepEqual(visited, [folder.resource.path, folder.resource.path + '/src']);
});

test('browser fuzzy discovery uses strongest matches, all tokens and deterministic path ties', async () => {
	using service = new BrowserFileSearchService({
		_serviceBrand: undefined,
		...fileEvents,
		async readDirectory(directory) {
			return ['a--xb-two.ts', 'a---ab-two.ts', 'a---ab-one.ts', 'ab-other.ts'].map(name => ({ resource: URI.joinPath(directory, name), name, kind: FileKind.File }));
		},
	}, workspace);
	const result = await service.fuzzy(folder, { query: 'ab two', maxResults: 1 });
	assert.deepEqual(result.matches.map(item => item.path), ['a---ab-two.ts']);
	assert.equal(result.totalMatches, 2);
	using tied = new BrowserFileSearchService({
		_serviceBrand: undefined,
		...fileEvents,
		async readDirectory(directory) {
			return ['ab-z.ts', 'ab-a.ts'].map(name => ({ resource: URI.joinPath(directory, name), name, kind: FileKind.File }));
		},
	}, workspace);
	assert.deepEqual((await tied.fuzzy(folder, { query: 'ab', maxResults: 2 })).matches.map(item => item.path), ['ab-a.ts', 'ab-z.ts']);
});

test('browser filename filters intersect before glob limiting and fuzzy ranking', async () => {
	using service = new BrowserFileSearchService({
		_serviceBrand: undefined,
		...fileEvents,
		async readDirectory(directory) {
			const entries: [string, FileKind][] = directory.path === folder.resource.path
				? [['needle.ts', FileKind.File], ['src', FileKind.Directory]]
				: [['needle_skip.ts', FileKind.File], ['long_needle.ts', FileKind.File], ['long_needle.md', FileKind.File]];
			return entries.map(([name, kind]) => ({ resource: URI.joinPath(directory, name), name, kind }));
		},
	}, workspace);
	const constraints = { includePatterns: ['src/**'], excludePatterns: ['**/*skip*', '**/*.md'], maxResults: 1 };
	const glob = await service.glob(folder, { ...constraints, requiredPattern: '**/*.ts' });
	assert.deepEqual(glob.matches.map(item => item.path), ['src/long_needle.ts']);
	assert.equal(glob.totalMatches, 1);
	const fuzzy = await service.fuzzy(folder, { ...constraints, query: 'needle' });
	assert.deepEqual(fuzzy.matches.map(item => item.path), ['src/long_needle.ts']);
	assert.equal(fuzzy.totalMatches, 1);
});
