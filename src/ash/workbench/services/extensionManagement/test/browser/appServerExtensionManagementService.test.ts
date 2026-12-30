import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import type { ServerNotification } from '../../../../../../../.build/protocol/typescript/index.js';
import type { IServerEventApi } from '../../../../../platform/agentHost/common/appServerApi.js';
import type { IExtensionManagementApi } from '../../../../../platform/extensionManagement/common/extensionManagementApi.js';
import { AppServerExtensionManagementService } from '../../browser/appServerExtensionManagementService.js';
import { ExtensionUiTarget } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';

test('Extension update adapter reads authoritative snapshots and preserves policy revisions', async () => {
	const requests: unknown[] = [];
	const response = { revision: 7, policy: { autoCheckUpdates: true, autoUpdate: false }, canManage: true, checking: false, lastCheckedAt: null, available: [], updated: [], failures: [] };
	const api: Pick<IExtensionManagementApi, 'updates' | 'setUpdatePolicy' | 'checkForUpdates'> = {
		updates: async () => response,
		setUpdatePolicy: async params => { requests.push(params); return { ...response, revision: 8, policy: params.policy }; },
		checkForUpdates: async () => ({ ...response, lastCheckedAt: 1234 }),
	};
	using service = new AppServerExtensionManagementService(api as unknown as IExtensionManagementApi, { _serviceBrand: undefined, subscribe: () => ({ dispose() { } }) } as IServerEventApi);
	assert.equal((await service.updates()).lastCheckedAt, undefined);
	assert.deepEqual(await service.setUpdatePolicy({ autoCheckUpdates: false, autoUpdate: false }, 7), { ...response, revision: 8, policy: { autoCheckUpdates: false, autoUpdate: false }, lastCheckedAt: undefined });
	assert.deepEqual(requests, [{ policy: { autoCheckUpdates: false, autoUpdate: false }, expectedRevision: 7 }]);
	assert.equal((await service.checkForUpdates()).lastCheckedAt, 1234);
});

test('Extensions paged adapter preserves source, cursor and filters without keeping a second catalog', async () => {
	const requests: unknown[] = [];
	const summary = { id: 'example/review@ash', version: '1.0.0', packageType: 'skill', displayName: 'Review', description: 'Review changes.', updatedAt: '2026-12-10', recommendationRank: 2, hasIcon: true, uiTargets: ['agents' as const] };
	const api: Pick<IExtensionManagementApi, 'searchPage'> = {
		searchPage: async params => { requests.push(params); return { packages: [summary], total: 257n, nextCursor: 'backend-page-two' }; },
	};
	using service = new AppServerExtensionManagementService(api as IExtensionManagementApi, { _serviceBrand: undefined, subscribe: () => ({ dispose() { } }) } as IServerEventApi);
	assert.deepEqual(await service.searchPage('review', { sourceId: 'signed', capabilityKind: 'skill', pageSize: 30, cursor: 'backend-page-one' }), {
		packages: [{ ...summary, uiTargets: [ExtensionUiTarget.Agents] }], total: 257, nextCursor: 'backend-page-two',
	});
	assert.deepEqual(requests, [{ query: 'review', sourceId: 'signed', capabilityKind: 'skill', pageSize: 30, cursor: 'backend-page-one', packageType: null, languageId: null }]);
});

test('an exact lookup reads over 200 installed packages in one batch and caches only complete results', async () => {
	const ids = Array.from({ length: 257 }, (_, index) => 'ash.item-' + index + '@ash');
	const requests: string[][] = [];
	const api: Pick<IExtensionManagementApi, 'lookup' | 'listInstalled'> = {
		lookup: async ({ packageIds }) => {
			requests.push(packageIds);
			return {
				unavailableSources: requests.length === 1 ? ['offline'] : [],
				packages: packageIds.map(id => ({ id, version: '1.0.0', packageType: 'skill', displayName: id, description: '' })),
			};
		},
		listInstalled: async () => ({ instanceId: 'test', generation: 1, packages: [] }),
	};
	using service = new AppServerExtensionManagementService(api as IExtensionManagementApi, { _serviceBrand: undefined, subscribe: () => ({ dispose() { } }) } as IServerEventApi);
	assert.deepEqual((await service.lookup(ids)).packages.map(item => item.id), ids);
	assert.equal(service.cachedLookup(ids), undefined);
	const complete = await service.lookup(ids);
	assert.equal(service.cachedLookup(ids), complete);
	assert.equal(service.cachedLookup(['ash.item-0@other']), undefined);
	assert.equal(service.cachedBrowse(''), undefined);
	assert.equal(await service.lookup(ids), complete);
	assert.deepEqual(requests, [ids, ids]);
});

test('Extensions browse snapshots survive view recreation and invalidate after lifecycle changes', async () => {
	let searches = 0;
	const requests: Parameters<IExtensionManagementApi['search']>[0][] = [];
	let installedReads = 0;
	let eventListener: ((event: ServerNotification) => void) | undefined;
	let authority = { instanceId: 'extensionManagement-runtime-1', generation: 1 };
	const summary = { id: 'example/docs', version: '1.0.0', packageType: 'mcp', displayName: 'Docs', description: 'Documentation search.', uiTargets: ['ide' as const, 'agents' as const] };
	const packageReference = { id: summary.id, version: summary.version, digest: `sha256:${'a'.repeat(64)}` };
	const details = { package: packageReference, packageType: summary.packageType, displayName: summary.displayName, description: summary.description, license: 'MIT', source: 'thirdParty' as const, developer: { name: 'Example', verified: false }, updatedAt: '2026-12-12', archiveSizeBytes: 8192, downloadSizeBytes: 16384, upstream: null, capabilities: [], uiTargets: summary.uiTargets };
	const extension = { ...summary, id: 'example/editor@ash', packageType: 'editor' };
	const detailRequests: string[] = [];
	const installed = { installationId: 'installed-1', package: packageReference, state: 'installed' as const, capabilities: [] };
	const api = {
		icon: async () => null,
		updates: async () => { throw new Error('This fixture does not exercise extension updates'); },
		setUpdatePolicy: async () => { throw new Error('This fixture does not exercise extension updates'); },
		checkForUpdates: async () => { throw new Error('This fixture does not exercise extension updates'); },
		recommendationEnvironment: async () => ({ platform: 'other', executables: [] }),
		lookup: async () => { throw new Error('Unexpected installed catalog lookup'); },
		searchPage: async () => { throw new Error('This test exercises the existing browse API'); },
		builtInProviders: async () => ({ revision: 1, canChangeEnablement: true, providers: [] }),
		toolDetails: async () => { throw new Error('unused'); },
		setToolPermission: async () => { throw new Error('unused'); },
		setBuiltInProviderEnablement: async () => { throw new Error('unused'); },
		sources: async () => ({ revision: 0, sources: [] }),
		addSource: async () => ({ revision: 1, sources: [] }),
		setSourceEnabled: async () => ({ revision: 2, sources: [] }),
		editorExtensions: async () => ({ revision: 1, extensions: [] }),
		setEditorExtensionPolicy: async () => { throw new Error('unused'); },
		search: async (params: Parameters<IExtensionManagementApi['search']>[0]) => {
			requests.push(params);
			searches += 1;
			return { packages: [summary, extension], unavailableSources: [] };
		},
		get: async (params: Parameters<IExtensionManagementApi['get']>[0]) => { detailRequests.push(params.packageId); return details; },
		download: async () => ({ id: 'artifact-1', package: packageReference }),
		install: async () => installed,
		update: async () => installed,
		uninstall: async () => { },
		listInstalled: async () => {
			installedReads += 1;
			return { ...authority, packages: [] };
		},
		acquireCapability: async () => { throw new Error('unused'); },
		releaseCapability: async () => { },
		openResource: async () => { throw new Error('unused'); },
	} as IExtensionManagementApi;
	const events = {
		subscribe: (listener: (event: ServerNotification) => void) => {
			eventListener = event => {
				if (event.method === 'extensions/changed') { authority = event.params; }
				listener(event);
			};
			return { dispose: () => { eventListener = undefined; } };
		},
	} as IServerEventApi;
	using service = new AppServerExtensionManagementService(api, events);
	let installedChanges = 0;
	service.onDidChangeInstalled(() => installedChanges++);

	const first = await service.browse('', { limit: 100 });
	const reopened = await service.browse('', { limit: 100 });
	assert.equal(reopened, first);
	assert.equal(service.cachedBrowse('', { limit: 100 }), first);
	assert.equal(searches, 1);
	assert.equal(installedReads, 1);
	assert.deepEqual(first.packages[0]!.uiTargets, [ExtensionUiTarget.IDE, ExtensionUiTarget.Agents]);
	assert.deepEqual(detailRequests, [], 'listing summaries does not fetch every package');
	assert.deepEqual(await service.get(extension.id, extension.version), { ...details, uiTargets: [ExtensionUiTarget.IDE, ExtensionUiTarget.Agents] });
	assert.deepEqual(detailRequests, [extension.id], 'only the opened package fetches metadata');

	await service.install(summary.id, summary.version);
	assert.equal(installedChanges, 0);
	assert.equal(service.cachedBrowse('', { limit: 100 }), first);

	eventListener?.({ method: 'extensions/changed', params: { instanceId: 'extensionManagement-runtime-1', generation: 2 } });
	assert.equal(installedChanges, 1);
	assert.equal(service.cachedBrowse('', { limit: 100 }), undefined);
	await service.browse('', { limit: 100 });
	assert.equal(searches, 2);
	assert.equal(installedReads, 2);

	eventListener?.({ method: 'extensions/changed', params: { instanceId: 'extensionManagement-runtime-1', generation: 2 } });
	assert.equal(installedChanges, 1, 'replayed generations are ignored');

	eventListener?.({ method: 'extensions/changed', params: { instanceId: 'extensionManagement-runtime-1', generation: 3 } });
	assert.equal(installedChanges, 2, 'another connection invalidates this service');

	eventListener?.({ method: 'extensions/changed', params: { instanceId: 'extensionManagement-runtime-2', generation: 1 } });
	assert.equal(installedChanges, 3, 'a restarted authority accepts its lower initial generation');
	const skills = await service.browse('', { capabilityKind: 'skill' });
	const lsp = await service.browse('', { capabilityKind: 'executable', languageId: 'typescriptreact' });
	assert.notEqual(skills, lsp);
	assert.equal(await service.browse('', { capabilityKind: 'skill' }), skills);
	assert.deepEqual(requests.slice(-2), [
		{ query: '', packageType: null, limit: null, capabilityKind: 'skill', languageId: null },
		{ query: '', packageType: null, limit: null, capabilityKind: 'executable', languageId: 'typescriptreact' },
	]);
	await service.addSource({ sourceId: 'vendor', metadataBaseUrl: 'https://vendor.example/metadata/', targetsBaseUrl: 'https://vendor.example/targets/', trustedRootJson: '{}' }, 0);
	assert.equal(service.cachedBrowse('', { capabilityKind: 'skill' }), undefined, 'source changes invalidate browsing before a notification arrives');
	await service.browse('', { capabilityKind: 'skill' });
	await service.setSourceEnabled('vendor', false, 1);
	assert.equal(service.cachedBrowse('', { capabilityKind: 'skill' }), undefined, 'pausing a source cannot reuse its cached search results');
});

test('an installed read that wins the race with its notification invalidates Discover once', async () => {
	let generation = 1;
	let notify!: (event: ServerNotification) => void;
	const api: Pick<IExtensionManagementApi, 'search' | 'listInstalled'> = {
		search: async () => ({ packages: [], unavailableSources: [] }),
		listInstalled: async () => ({ instanceId: 'profile', generation, packages: [] }),
	};
	using service = new AppServerExtensionManagementService(api as IExtensionManagementApi, {
		subscribe: (listener: typeof notify) => { notify = listener; return { dispose() { } }; },
	} as IServerEventApi);
	let changes = 0;
	service.onDidChangeInstalled(() => changes++);
	const first = await service.browse('');
	assert.equal(changes, 0);
	generation++;
	await service.listInstalled();
	assert.equal(changes, 1);
	assert.notEqual(await service.browse(''), first);
	notify({ method: 'extensions/changed', params: { instanceId: 'profile', generation } });
	assert.equal(changes, 1);
});

test('manual refresh supersedes a pending browse and incomplete sources are retried', async () => {
	const requests: (boolean | undefined)[] = [];
	const stale = new DeferredPromise<Awaited<ReturnType<IExtensionManagementApi['search']>>>();
	const api: Pick<IExtensionManagementApi, 'search' | 'listInstalled'> = {
		search: async ({ forceRefresh }) => {
			requests.push(forceRefresh);
			if (requests.length === 1) { return stale.p; }
			return { packages: [], unavailableSources: requests.length === 2 ? ['offline'] : [] };
		},
		listInstalled: async () => ({ instanceId: 'one', generation: 1, packages: [] }),
	};
	using service = new AppServerExtensionManagementService(api as IExtensionManagementApi, { _serviceBrand: undefined, subscribe: () => ({ dispose() { } }) } as IServerEventApi);
	const first = service.browse('');
	assert.equal(service.browse(''), first);
	const forced = service.refreshBrowse('');
	assert.equal(service.refreshBrowse(''), forced);
	assert.deepEqual((await forced).unavailableSources, ['offline']);
	const recovered = await service.browse('');
	await stale.complete({ packages: [], unavailableSources: [] });
	await first;
	assert.equal(await service.browse(''), recovered);
	await service.browse('review');
	await service.browse('review');
	assert.deepEqual(requests, [undefined, true, undefined, undefined, undefined]);
});

test('only complete unfiltered first pages are reused within their source and capability', async () => {
	const requests: (boolean | undefined)[] = [];
	const api: Pick<IExtensionManagementApi, 'searchPage'> = {
		searchPage: async ({ sourceId, forceRefresh }) => {
			requests.push(forceRefresh);
			return { packages: [], total: 0n, nextCursor: sourceId === 'paged' ? 'next' : null };
		},
	};
	using service = new AppServerExtensionManagementService(api as IExtensionManagementApi, { _serviceBrand: undefined, subscribe: () => ({ dispose() { } }) } as IServerEventApi);
	const options = { sourceId: 'ash', pageSize: 30, capabilityKind: 'skill' as const };
	const first = await service.searchPage('', options);
	assert.equal(await service.searchPage('', options), first);
	assert.notEqual(await service.searchPage('', { ...options, capabilityKind: 'mcp' }), first);
	assert.notEqual(await service.searchPage('', { ...options, sourceId: 'other' }), first);
	const fresh = await service.searchPage('', { ...options, forceRefresh: true });
	assert.notEqual(fresh, first);
	assert.equal(await service.searchPage('', options), fresh);
	for (let i = 0; i < 2; i++) {
		await service.searchPage('', { ...options, sourceId: 'paged' });
		await service.searchPage('review', options);
	}
	await service.searchPage('', { ...options, cursor: 'next', forceRefresh: true });
	assert.deepEqual(requests, [undefined, undefined, undefined, true, undefined, undefined, undefined, undefined, undefined]);
});

test('Legacy summaries and details keep their missing UI declaration through the adapter', async () => {
	const summary = { id: 'example/legacy@ash', version: '1.0.0', packageType: 'editor', displayName: 'Legacy', description: 'No window declaration.' };
	const details = { package: { id: summary.id, version: summary.version, digest: 'digest' }, packageType: summary.packageType, displayName: summary.displayName, description: summary.description, license: 'MIT', source: 'official' as const, upstream: null, capabilities: [] };
	const api: Pick<IExtensionManagementApi, 'search' | 'get'> = { search: async () => ({ packages: [summary], unavailableSources: [] }), get: async () => details };
	using service = new AppServerExtensionManagementService(api as IExtensionManagementApi, { _serviceBrand: undefined, subscribe: () => ({ dispose() { } }) } as IServerEventApi);
	assert.deepEqual(await service.search('legacy'), [summary]);
	assert.deepEqual(await service.get(summary.id), details);
});

test('package details localize signed server copy and preserve connector bindings and tool names', async () => {
	const api: Pick<IExtensionManagementApi, 'get'> = {
		get: async () => ({
			package: { id: 'sample.public@source', version: '1.0.0', digest: 'digest' },
			packageType: 'plugin', displayName: 'Sample', description: '', license: 'MIT', source: 'official', upstream: null,
			capabilities: [{
				kind: 'mcp', id: 'search', contractVersion: '1', permissions: [], authenticationProvider: null,
				mcpPreview: { apiUrl: 'https://api.example.org', mcpUrl: 'https://example.org/mcp', hosting: 'search_hosted', label: { en: 'Search' }, description: { en: 'Find records' }, tools: ['find'], connectors: { team: 'Team' } },
			}],
		}),
	};
	using service = new AppServerExtensionManagementService(api as IExtensionManagementApi, { _serviceBrand: undefined, subscribe: () => ({ dispose() { } }) } as IServerEventApi);
	const result = await service.get('sample.public@source');
	assert.deepEqual(result.capabilities[0]?.mcpPreview, {
		apiUrl: 'https://api.example.org', mcpUrl: 'https://example.org/mcp', hosting: 'search_hosted', label: 'Search', description: 'Find records', tools: ['find'], connectors: { team: 'Team' },
	});
});

test('Tool recommendations read the current host through the API without keeping a second environment snapshot', async () => {
	let executables = ['python3'];
	const api: Pick<IExtensionManagementApi, 'recommendationEnvironment'> = { recommendationEnvironment: async () => ({ platform: 'linux', executables }) };
	using service = new AppServerExtensionManagementService(api as IExtensionManagementApi, { _serviceBrand: undefined, subscribe: () => ({ dispose() { } }) } as IServerEventApi);
	assert.deepEqual(await service.recommendationEnvironment(), { platform: 'linux', executables: ['python3'] });
	executables = ['node'];
	assert.deepEqual(await service.recommendationEnvironment(), { platform: 'linux', executables: ['node'] });
});

test('Recommendation updates validate the host catalog before using its project paths', async () => {
	const tips = { projects: [{ filename: 'go.mod', language: 'go' }], executables: [], keymaps: [], remote: [], web: [] };
	const api: Pick<IExtensionManagementApi, 'recommendationEnvironment'> = {
		recommendationEnvironment: async () => ({ platform: 'linux', executables: [], catalog: { schemaVersion: 1, ...tips } }),
	};
	using service = new AppServerExtensionManagementService(api as IExtensionManagementApi, { _serviceBrand: undefined, subscribe: () => ({ dispose() { } }) } as IServerEventApi);
	assert.deepEqual((await service.recommendationEnvironment()).catalog, tips);
	for (const filename of ['.', '..', '../go.mod']) {
		tips.projects[0].filename = filename;
		await assert.rejects(service.recommendationEnvironment(), TypeError);
	}
});

test('tool details preserve the original schema and expose required and nullable inputs', async () => {
	const schema = {
		type: 'object', required: ['owner'], additionalProperties: false,
		properties: { owner: { type: 'string', description: 'Repository owner' }, account_id: { type: ['string', 'null'] } },
	};
	const api: Pick<IExtensionManagementApi, 'toolDetails'> = {
		async toolDetails({ id, tool }) {
			assert.equal(id, 'ash.github');
			return { description: 'Read a PR', inputSchema: tool === 'github_pr_read' ? schema : { type: 'object', required: [1] } };
		},
	};
	using service = new AppServerExtensionManagementService(api as IExtensionManagementApi, { _serviceBrand: undefined, subscribe: () => ({ dispose() { } }) } as IServerEventApi);
	assert.deepEqual(await service.getToolDetails('ash.github', 'github_pr_read'), {
		description: 'Read a PR', inputSchema: schema,
		inputs: [
			{ name: 'owner', types: ['string'], required: true, description: 'Repository owner' },
			{ name: 'account_id', types: ['string', 'null'], required: false, description: undefined },
		],
	});
	await assert.rejects(service.getToolDetails('ash.github', 'invalid'), /Invalid plugin tool input schema/);
});

test('Registry icons share exact reads, isolate sources and reject non-SVG content', async () => {
	const requests: string[] = [];
	const api: Pick<IExtensionManagementApi, 'icon'> = {
		icon: async ({ packageId, version }) => {
			requests.push(`${packageId}/${version}`);
			if (version === '1.0.1') { throw new Error('offline'); }
			return { mediaType: packageId.endsWith('@ash') ? 'image/svg+xml' : 'image/png', dataBase64: 'PHN2Zy8+' };
		},
	};
	using service = new AppServerExtensionManagementService(api as IExtensionManagementApi, { _serviceBrand: undefined, subscribe: () => ({ dispose() { } }) } as IServerEventApi);
	const read = () => service.getPackageIcon('example.docs@ash', '1.0.0');
	assert.deepEqual(await Promise.all([read(), read()]), Array(2).fill('data:image/svg+xml;base64,PHN2Zy8+'));
	await read();
	assert.equal(await service.getPackageIcon('example.docs@other', '1.0.0'), undefined);
	assert.equal(await service.getPackageIcon('example.docs@ash', '1.0.1'), undefined);
	assert.deepEqual(requests, ['example.docs@ash/1.0.0', 'example.docs@other/1.0.0', 'example.docs@ash/1.0.1']);
});

test('installation summaries work offline and cannot describe a different package or version', async () => {
	const summary = { id: 'example.echo@ash', version: '1.0.0', packageType: 'plugin', displayName: 'Echo', description: '', hasIcon: true, uiTargets: ['agents' as const] };
	const entry = {
		installationId: 'installed', package: { id: summary.id, version: summary.version, digest: 'digest' },
		state: 'installed' as const, capabilities: [], summary,
	};
	const api: Pick<IExtensionManagementApi, 'listInstalled' | 'install' | 'update'> = {
		listInstalled: async () => ({ instanceId: 'one', generation: 1, packages: [entry] }),
		install: async () => entry,
		update: async () => entry,
	};
	using service = new AppServerExtensionManagementService(api as IExtensionManagementApi, { _serviceBrand: undefined, subscribe: () => ({ dispose() { } }) } as IServerEventApi);
	const expected = { ...summary, uiTargets: [ExtensionUiTarget.Agents] };
	assert.deepEqual((await service.install(summary.id)).summary, expected);
	assert.deepEqual((await service.update(entry.installationId)).summary, expected);
	assert.deepEqual((await service.listInstalled())[0].summary, expected);
	for (const change of [{ id: 'other' }, { version: '2.0.0' }]) {
		entry.summary = { ...summary, ...change };
		await assert.rejects(service.listInstalled(), /does not match/);
	}
});
