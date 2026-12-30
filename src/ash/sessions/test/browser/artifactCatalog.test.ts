import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { DeferredPromise } from '../../../base/common/async.js';
import { observableValue, autorun } from '../../../base/common/observable.js';
import { URI } from '../../../base/common/uri.js';
import { parseArtifactKey, parseArtifactLink } from '../../../platform/artifactIntegrations/common/artifactLink.js';
import { InMemoryFileSystemProvider } from '../../../platform/files/common/inMemoryFilesystemProvider.js';
import { createTestFileService } from '../../../workbench/test/common/testEditorServices.js';
import { managedArtifactId, managedArtifactResource } from '../../contrib/artifact/common/artifactStorage.js';
import { ArtifactCatalog, type ArtifactCard } from '../../contrib/artifact/browser/artifactCatalog.js';
import { artifactDate, selectArtifactCards, type ArtifactCatalogOptions } from '../../contrib/artifact/browser/artifactCatalogFilter.js';
import { productLanguagePackCatalogs } from '../../../workbench/services/localization/common/localizationCatalogs.js';
import { setNlsMessages, resetNlsResolver } from '../../../nls.js';

const options: ArtifactCatalogOptions = { sort: 'modified', descending: true, owner: 'anyone', kind: 'any' };
const card = (title: string, fields: Partial<ArtifactCard> = {}): ArtifactCard => ({ title, kind: 'docs', detail: 'Docs', owner: 'you', command: { id: 'open', args: [] }, ...fields });

test('Managed document identities are stable without opening editors or registering file codecs', () => {
	const profile = URI.file('/profile');
	const id = '78a69096-9427-4e7d-b968-bcf3a3cec3ff';
	for (const kind of ['docs', 'sheet', 'data', 'design', 'whiteboard', 'motion', 'slides'] as const) {
		const resource = managedArtifactResource(kind, id, profile);
		assert.equal(managedArtifactId(kind, resource, profile), id);
		assert.equal(managedArtifactId(kind, resource.with({ query: 'copy' }), profile), undefined);
		assert.equal(managedArtifactId(kind === 'sheet' ? 'data' : 'sheet', resource, profile), undefined);
		if (resource.scheme === 'file') assert.equal(managedArtifactId(kind, resource, URI.file('/other')), undefined);
	}
	assert.throws(() => managedArtifactResource('slides', '../outside'));
	assert.equal(managedArtifactId('docs', URI.joinPath(profile, 'Artifacts', 'docs', id, 'copy.docx'), profile), undefined);
});

test('Only canvas links may address a slide by a single stable ID', () => {
	const id = '78a69096-9427-4e7d-b968-bcf3a3cec3ff';
	const slide = 'f84a1b8d-d9b8-4fa3-a488-f63ca06f805c';
	const link = (type: string, page: string) => parseArtifactLink(URI.parse(`ash://artifact/open/${type}/${id}?workspace=work&slide=${page}`));
	assert.deepEqual(link('canvas', slide), { identity: { type: 'canvas', id }, workspace: { id: 'work' }, slide });
	assert.equal(link('docs', slide), undefined);
	assert.equal(link('canvas', '1'), undefined);
	assert.equal(link('canvas', slide + '&slide=' + id), undefined);
});

test('Artifact links accept draft and published document IDs but never document paths', () => {
	for (const id of ['78a69096-9427-4e7d-b968-bcf3a3cec3ff', 'a'.repeat(64)]) {
		const identity = { type: 'docs' as const, id };
		const link = URI.parse(`ash://artifact/open/docs/${id}?workspace=work`);
		assert.deepEqual(parseArtifactLink(link), { identity, workspace: { id: 'work' } });
	}
	const id = '78a69096-9427-4e7d-b968-bcf3a3cec3ff';
	for (const type of ['sheet', 'data'] as const) {
		const identity = { type, id };
		assert.deepEqual(parseArtifactKey(`${type}:${id}`), identity);
		assert.deepEqual(parseArtifactLink(URI.parse(`ash://artifact/open/${type}/${id}?workspace=work`))?.identity, identity);
		assert.equal(parseArtifactKey(type + ':' + 'a'.repeat(64)), undefined);
	}
	assert.equal(parseArtifactLink(URI.parse(`ash-artifact://open/canvas/${id}?workspace=work`)), undefined);
	const encodedWorkspace = encodeURIComponent(encodeURIComponent(JSON.stringify({ id: 'work' })));
	assert.equal(parseArtifactLink(URI.parse(`ash://artifact/open/canvas/${id}?workspace=${encodedWorkspace}`)), undefined);
	assert.equal(parseArtifactKey('table:' + id), undefined);
	assert.equal(parseArtifactLink(URI.parse('ash://artifact/open/table/' + id + '?workspace=work')), undefined);
	for (const value of ['file:///notes.docx', '../notes.docx', 'notes.docx', 'a'.repeat(63)]) {
		assert.equal(parseArtifactLink(URI.parse('ash://artifact/open/docs/' + value + '?workspace=work')), undefined);
	}
});

test('Artifact sorting uses real dates, places missing dates last in both directions and combines filters', () => {
	const cards = [card('Beta', { modifiedAt: 200, createdAt: 10, folder: 'Launch' }), card('Alpha', { modifiedAt: 100, createdAt: 20, owner: 'others' }), card('Unknown'), card('Deck', { kind: 'slides', createdAt: 300 })];
	const names = (overrides: Partial<ArtifactCatalogOptions>, query = '') => selectArtifactCards(cards, { ...options, ...overrides }, query).map(card => card.title);
	assert.deepEqual(names({}), ['Deck', 'Beta', 'Alpha', 'Unknown']);
	assert.deepEqual(names({ descending: false }), ['Alpha', 'Beta', 'Deck', 'Unknown']);
	assert.deepEqual(names({ sort: 'created' }), ['Deck', 'Alpha', 'Beta', 'Unknown']);
	assert.deepEqual(names({ sort: 'name', descending: false }), ['Alpha', 'Beta', 'Deck', 'Unknown']);
	assert.deepEqual(names({ owner: 'others', kind: 'docs' }, 'ALP'), ['Alpha']);
	assert.deepEqual(names({}, 'laUnch'), ['Beta']);
	assert.deepEqual(names({ owner: 'others', kind: 'slides' }), []);
	assert.deepEqual(cards.map(card => card.title), ['Beta', 'Alpha', 'Unknown', 'Deck']);
});

test('Artifact dates distinguish recent, absolute and unknown dates and use Chinese localization', () => {
	const now = new Date(2026, 6, 15, 12).getTime();
	assert.equal(artifactDate(now, now).label, 'Just now');
	assert.equal(artifactDate(now - 2 * 3_600_000, now).label, '2 hours ago');
	assert.equal(artifactDate(now - 86_400_000, now).label, 'yesterday');
	assert.match(artifactDate(now - 8 * 86_400_000, now).label, /Jul/u);
	assert.equal(artifactDate(undefined, now).label, 'Date unavailable');
	setNlsMessages('zh-CN', productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!.bundles);
	try {
		assert.equal(artifactDate(now, now).label, '刚刚');
		assert.equal(artifactDate(now - 2 * 3_600_000, now).label, '2小时前');
		assert.equal(artifactDate(undefined, now).label, '日期未知');
	} finally { resetNlsResolver(); }
});

async function waitForCards(catalog: ArtifactCatalog, predicate: (cards: readonly ArtifactCard[]) => boolean): Promise<void> {
	let resolve!: () => void;
	const done = new Promise<void>(complete => { resolve = complete; });
	using observation = autorun(reader => { if (predicate(catalog.cards.read(reader))) resolve(); });
	await done;
}

test('Catalog reads file metadata without writing and observes saved edits without changing creation dates', async () => {
	let timestamp = 1000;
	let writes = 0;
	using provider = new class extends InMemoryFileSystemProvider {
		override async stat(resource: URI) { return { ...await super.stat(resource), modifiedAtMillis: timestamp }; }
	}();
	using files = createTestFileService(provider);
	const resource = URI.file('/draft.md');
	await files.createDirectory(URI.file('/'));
	await files.writeFile({ resource, content: 'original' });
	using changes = files.onDidChangeFiles(() => { writes++; });
	const source = observableValue<readonly ArtifactCard[]>('test', [card('Draft', { resource, createdAt: 500 })]);
	using catalog = new ArtifactCatalog([{ cards: source }], files);
	await waitForCards(catalog, cards => cards[0]?.modifiedAt === 1000);
	assert.equal(writes, 0);
	assert.equal(catalog.cards.get()[0].createdAt, 500);
	timestamp = 2000;
	await files.writeFile({ resource, content: 'edited' });
	await waitForCards(catalog, cards => cards[0]?.modifiedAt === 2000);
	assert.equal(catalog.cards.get()[0].createdAt, 500);
	assert.equal(writes, 1);
	source.set([], undefined);
	assert.deepEqual(catalog.cards.get(), []);
});

test('Artifact previews share work, survive title changes and refresh on same-timestamp writes', async () => {
	const dom = new JSDOM();
	try {
		using provider = new class extends InMemoryFileSystemProvider {
			override async stat(resource: URI) { return { ...await super.stat(resource), modifiedAtMillis: 1000 }; }
		}();
		using files = createTestFileService(provider);
		const resource = URI.file('/draft.docx');
		await files.createDirectory(URI.file('/'));
		await files.writeFile({ resource, content: 'original' });
		let reads = 0;
		const draft = card('Draft', {
			resource, watchPreviewResource: true, async createPreview(owner) {
				reads++;
				const result = owner.createElement('span');
				result.textContent = (await files.readFile(resource)).content;
				return result;
			}
		});
		const source = observableValue<readonly ArtifactCard[]>('test', [draft]);
		using catalog = new ArtifactCatalog([{ cards: source }], files);
		await waitForCards(catalog, cards => cards[0]?.modifiedAt === 1000);
		const signal = new AbortController().signal;
		const preview = () => catalog.getPreview(catalog.cards.get()[0], dom.window.document, signal);
		assert.equal(reads, 0);
		const [first, second] = await Promise.all([preview(), preview()]);
		assert.equal(first?.textContent, 'original');
		assert.notEqual(first, second);
		source.set([{ ...draft, title: 'Renamed' }], undefined);
		assert.equal((await preview())?.textContent, 'original');
		assert.equal(reads, 1);
		const version = catalog.cards.get()[0].previewVersion;
		await files.writeFile({ resource, content: 'updated' });
		await waitForCards(catalog, cards => cards[0]?.previewVersion !== version);
		assert.equal((await preview())?.textContent, 'updated');
		assert.equal(reads, 2);
		source.set([], undefined);
		source.set([draft], undefined);
		await preview();
		assert.equal(reads, 3);
	} finally { dom.window.close(); }
});

test('Artifact previews discard canceled work and retry failures without reusing an older model', async () => {
	const dom = new JSDOM();
	try {
		using provider = new InMemoryFileSystemProvider();
		using files = createTestFileService(provider);
		const started = new DeferredPromise<void>();
		const finish = new DeferredPromise<void>();
		let attempts = 0;
		const previewVersion = observableValue('sheet', 1);
		const draft = card('Sheet', {
			kind: 'sheet', workspaceKey: 'sheet:1', previewVersion,
			async createPreview(owner) {
				attempts++;
				if (attempts === 1) {
					await started.complete();
					await finish.p;
				}
				if (attempts === 2) throw new Error('Preview unavailable');
				return owner.createElement('span');
			},
		});
		const source = observableValue<readonly ArtifactCard[]>('test', [draft]);
		using catalog = new ArtifactCatalog([{ cards: source }], files);
		const controller = new AbortController();
		const canceled = catalog.getPreview(draft, dom.window.document, controller.signal);
		await started.p;
		controller.abort();
		await finish.complete();
		assert.equal(await canceled, undefined);
		const preview = () => catalog.getPreview(catalog.cards.get()[0], dom.window.document, new AbortController().signal);
		await assert.rejects(preview(), /Preview unavailable/);
		assert.ok(await preview());
		assert.ok(await preview());
		assert.equal(attempts, 3);
		previewVersion.set(2);
		assert.ok(await preview());
		assert.equal(attempts, 4);
	} finally { dom.window.close(); }
});

test('Catalog preserves dates and order during metadata refresh and ignores equivalent source updates', async () => {
	let timestamp = 1000;
	let pending: { started: DeferredPromise<void>; finish: DeferredPromise<void>; } | undefined;
	using provider = new class extends InMemoryFileSystemProvider {
		override async stat(resource: URI) {
			const result = { ...await super.stat(resource), modifiedAtMillis: timestamp };
			if (pending) {
				const { started, finish } = pending;
				await started.complete();
				await finish.p;
			}
			return result;
		}
	}();
	using files = createTestFileService(provider);
	const resource = URI.file('/draft.md');
	await files.createDirectory(URI.file('/'));
	await files.writeFile({ resource, content: 'original' });
	const draft = card('Draft', { resource, createdAt: 100 });
	const other = card('Other', { modifiedAt: 500 });
	const source = observableValue<readonly ArtifactCard[]>('test', [draft, other]);
	using catalog = new ArtifactCatalog([{ cards: source }], files);
	await waitForCards(catalog, cards => cards[0]?.modifiedAt === 1000);
	const snapshots: { dates: (number | undefined)[]; order: string[]; }[] = [];
	using observation = autorun(reader => {
		const cards = catalog.cards.read(reader);
		snapshots.push({ dates: cards.map(card => card.modifiedAt), order: selectArtifactCards(cards, options, '').map(card => card.title) });
	});
	const initial = { dates: [1000, 500], order: ['Draft', 'Other'] };
	source.set([{ ...draft, command: { id: 'open', args: [] } }, { ...other }], undefined);
	assert.deepEqual(snapshots, [initial]);

	// A slow metadata read must not temporarily fall back to the older creation date.
	await files.writeFile({ resource, content: 'edited' });
	timestamp = 2000;
	pending = { started: new DeferredPromise<void>(), finish: new DeferredPromise<void>() };
	try {
		await pending.started.p;
		assert.deepEqual(snapshots, [initial]);
		// Navigation can publish equivalent source cards while the read is in flight.
		source.set([{ ...draft }, { ...other }], undefined);
		assert.deepEqual(snapshots, [initial]);
	} finally {
		await pending.finish.complete();
		pending = undefined;
	}
	await waitForCards(catalog, cards => cards[0]?.modifiedAt === 2000);
	assert.deepEqual(snapshots, [initial, { dates: [2000, 500], order: ['Draft', 'Other'] }]);
});

test('Workspace locations accept only a single, type-specific internal destination', () => {
	const id = '78a69096-9427-4e7d-b968-bcf3a3cec3ff';
	const link = (kind: string, location: string) => parseArtifactLink(URI.parse(`ash://artifact/open/${kind}/${id}?workspace=work&location=${location}`));
	const sheet = 'sheet-' + id;
	for (const ref of [sheet, sheet + '~A2', sheet + '~A2-F9', sheet + '~name-' + id]) {
		assert.equal(link('sheet', encodeURIComponent(ref).replace('~', '%7E'))?.location, ref);
		assert.equal(link('data', ref), undefined);
	}
	for (const ref of ['data-dashboard', 'data-widget-Q2FyZA', 'data-source-VGFibGU']) {
		assert.equal(link('data', ref)?.location, ref);
		assert.equal(link('sheet', ref), undefined);
		assert.equal(link('docs', ref), undefined);
		assert.equal(link('canvas', ref), undefined);
	}
	for (const value of ['', 'https://example.org/', 'data-source-file:///local', 'data-dashboard&location=data-dashboard',
		'data-widget-../../a', 'data-source-' + 'a'.repeat(2049)]) assert.equal(link('data', value), undefined);
	for (const value of ['sheet-x', sheet + '~C0', sheet + '~C1~C3', sheet + '~name-x', sheet + '&slide=' + id]) assert.equal(link('sheet', value), undefined);
});
