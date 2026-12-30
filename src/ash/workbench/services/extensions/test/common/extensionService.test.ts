import { AdapterManager } from '../../../../contrib/debug/browser/debugAdapterManager.js';
import '../../../../contrib/speech/browser/speechService.js';
import { createEmptyTestLanguagePacks } from '../../../localization/test/common/localizationTestUtils.js';
import { JSDOM } from 'jsdom';
import { GlobalExtensionEnablementService } from '../../../../../platform/extensionManagement/common/extensionEnablementService.js';
import { BrowserStorageService } from '../../../storage/browser/storageService.js';
import { createAppServerExtensionApi, withEnabledBuiltInExtensions } from '../../../../../platform/extensions/browser/extensionApi.js';
import { Emitter } from '../../../../../base/common/event.js';
import type { AppServerProtocolClient } from '../../../../../platform/agentHost/browser/appServerProtocolClient.js';
import type { AppServerConnectionState, IResourceApi } from '../../../../../platform/agentHost/common/appServerApi.js';
import { ViewsRegistry } from '../../../../common/views.js';
import { normalizeExtensionCatalog } from '../../../../../platform/extensions/common/extensionApi.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { TestConfigurationService as WorkbenchConfigurationService } from '../../../configuration/test/common/testServices.js';
import { resetNlsResolver } from '../../../../../nls.js';
import { initializeTestLocalization } from '../../../localization/test/common/localizationTestUtils.js';
import { ExtensionResourceLoaderService } from '../../../../../platform/extensionResourceLoader/browser/extensionResourceLoaderService.js';
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test, after } from 'mocha';
import { readFile, readdir } from 'node:fs/promises';
import { ColorScheme } from '../../../../../platform/theme/common/theme.js';
import { WorkbenchFileIconThemesRegistry } from '../../../themes/common/themeExtensionPoints.js';
import { DisposableTracker, installDisposableTracker, toDisposable } from '../../../../../base/common/lifecycle.js';
import type { ExtensionCatalog, ExtensionDescriptor, IExtensionApi } from '../../../../../platform/extensions/common/extensionApi.js';
import type { IServerEventApi } from '../../../../../platform/agentHost/common/appServerApi.js';
import type { ServerNotification } from '../../../../../../../.build/protocol/typescript/index.js';
import { AppServerExtensionService } from '../../browser/appServerExtensionService.js';
import { parseExtensionManifest, type ExtensionCatalog as WorkbenchExtensionCatalog } from '../../common/extensionService.js';
import { verifyExtensionManifestDigest, type ExtensionCustomEditorContribution } from '../../common/extensionManifest.js';
import { parseJsonc } from '../../common/jsonc.js';
import { SnippetsService } from '../../../../contrib/snippets/browser/snippetsService.js';
import { MainThreadLocalization } from '../../../../api/browser/mainThreadLocalization.js';
import { ExtensionThemeRegistry, parseExtensionTheme } from '../../common/extensionTheme.js';
import { ExtensionDebugAdapterRegistry } from '../../common/extensionDebugAdapter.js';

import { parseProblemMatchers } from '../../../../contrib/tasks/common/problemMatcher.js';
import { WatchingProblemCollector } from '../../../../contrib/tasks/common/problemCollectors.js';
import { MarkerService } from '../../../../../platform/markers/common/markerService.js';
import { TestLanguageFeaturesService as LanguageFeaturesService } from '../../../../../editor/test/common/testLanguageFeaturesService.js';
import { LanguageService } from '../../../../../editor/common/services/languageService.js';
import { URI } from '../../../../../base/common/uri.js';

const adapters = new AdapterManager();
after(() => adapters.dispose());

const descriptorManifest = JSON.stringify({
	name: 'demo',
	publisher: 'ash',
	version: '1.0.0',
	contributes: {
		grammars: [{ language: 'demo', scopeName: 'source.demo', path: './syntaxes/demo.tmLanguage.json' }],
		debuggers: [{ type: 'demo', label: 'Demo Debug', debugAdapter: { program: 'demo-adapter', args: ['--stdio', '', '$HOME'] } }, { type: 'pure-debug', label: 'Pure debug' }],
	},
});
const descriptor: ExtensionDescriptor = Object.freeze({
	id: 'ash.demo',
	name: 'demo',
	publisher: 'ash',
	version: '1.0.0',
	displayName: 'Demo',
	sourceKind: 'builtIn',
	manifestJson: descriptorManifest,
	manifestSha256: digestText(descriptorManifest),
	packageSha256: `sha256:${'b'.repeat(64)}`,
});

test('the Rust LLDB package contributes debugger metadata and settings without an eager executable factory', async () => {
	const manifestJson = await readFile('extensions/debug-lldb/package.json', 'utf8');
	const entry: ExtensionDescriptor = {
		...descriptor, id: 'ash.debug-lldb', name: 'debug-lldb', manifestJson, manifestSha256: digestText(manifestJson),
	};
	const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	{
		using service = new AppServerExtensionService({
			api: {
				_serviceBrand: undefined,
				list: async () => ({ generation: 1, extensions: [entry], diagnostics: [] }),
				resources: new ExtensionResourceLoaderService(async request => new Uint8Array(await readFile(`extensions/debug-lldb/${request.path}`))),
			}
		}, createEmptyTestLanguagePacks(), adapters);
		await service.start();
		assert.equal(service.debugAdapters.get('lldb-dap')?.extensionId, entry.id);
		assert.equal(service.debugAdapters.get('lldb-dap')?.program, undefined);
		assert.equal(adapters.get('lldb-dap'), undefined, 'the descriptor comes from the separately activated Rust provider');
		assert.equal(service.debugAdapters.get('lldb')?.extensionId, entry.id);
		assert.equal(adapters.get('lldb'), undefined, 'initial discovery must not download a runtime');
		assert.equal(registry.getConfiguration('debug.lldb.codeLldbPath')?.defaultValue, '');
		assert.equal(registry.getConfiguration('debug.lldb.runtimeDirectory')?.defaultValue, '');
		assert.equal(registry.getConfiguration('debug.lldb.adapterPath')?.defaultValue, 'lldb-dap');
	}
	assert.equal(adapters.get('lldb-dap'), undefined);
	assert.equal(registry.getConfiguration('debug.lldb.adapterPath'), undefined);
	assert.equal(registry.getConfiguration('debug.lldb.runtimeDirectory'), undefined);
});

test('parses TextMate grammar contributions and normalizes package-relative paths', () => {
	const manifest = parseExtensionManifest(JSON.stringify({
		name: 'demo',
		publisher: 'ash',
		version: '1.0.0',
		contributes: {
			grammars: [{
				language: 'demo',
				scopeName: 'source.demo',
				path: './syntaxes/demo.tmLanguage.json',
				injectTo: ['source.js'],
				tokenTypes: { 'comment.demo': 'comment' },
			}],
		},
	}), descriptor);

	assert.deepEqual(manifest.contributes.grammars[0], {
		language: 'demo',
		scopeName: 'source.demo',
		path: 'syntaxes/demo.tmLanguage.json',
		injectTo: ['source.js'],
		tokenTypes: { 'comment.demo': 'comment' },
	});
});

test('parses bounded chat context declarations and rejects invalid icons and duplicate ids', () => {
	const parse = (chatContext: unknown) => parseExtensionManifest(JSON.stringify({ name: 'demo', publisher: 'ash', version: '1.0.0', contributes: { chatContext } }), descriptor);
	assert.deepEqual(parse([{ id: 'records', displayName: 'Records', icon: '$(file)' }]).contributes.chatContext,
		[{ id: 'records', displayName: 'Records', icon: '$(file)' }]);
	assert.throws(() => parse([{ id: 'records', displayName: 'Records', icon: 'file' }]));
	assert.throws(() => parse(Array.from({ length: 65 }, (_, index) => ({ id: String(index), displayName: 'Record', icon: '$(file)' }))));
	assert.throws(() => parse(Array.from({ length: 2 }, () => ({ id: 'same', displayName: 'Record', icon: '$(file)' }))));
});

test('parses bounded chat session declarations and rejects invalid icons and duplicate ids', () => {
	const parse = (chatSessions: unknown) => parseExtensionManifest(JSON.stringify({ name: 'demo', publisher: 'ash', version: '1.0.0', contributes: { chatSessions } }), descriptor);
	assert.deepEqual(parse([{ id: 'records', displayName: 'Records', icon: '$(file)' }]).contributes.chatSessions,
		[{ id: 'records', displayName: 'Records', icon: '$(file)' }]);
	const provider = { id: 'records', displayName: 'Records', icon: '$(file)' };
	assert.equal(parse([{ ...provider, connector: 'records-1' }]).contributes.chatSessions[0].connector, 'records-1');
	for (const connector of ['other/plugin:connector:records', 'Records', 'a--b', '-a', 'a'.repeat(65)]) {
		assert.throws(() => parse([{ ...provider, connector }]));
	}
	assert.throws(() => parse([{ ...provider, icon: 'file' }]));
	assert.throws(() => parse(Array.from({ length: 65 }, (_, index) => ({ id: String(index), displayName: 'Record', icon: '$(file)' }))));
	assert.throws(() => parse(Array.from({ length: 2 }, () => ({ id: 'same', displayName: 'Record', icon: '$(file)' }))));
});

test('fails closed for invalid or escaping grammar contributions', () => {
	assert.throws(() => parseExtensionManifest(JSON.stringify({
		name: 'demo',
		publisher: 'ash',
		version: '1.0.0',
		contributes: { grammars: [{ scopeName: 'source.demo', path: '../outside.json' }] },
	}), descriptor));
	assert.throws(() => parseExtensionManifest(JSON.stringify({
		name: 'demo',
		publisher: 'ash',
		version: '1.0.0',
		contributes: { grammars: [{ scopeName: 'source.demo', path: 'grammar.json', tokenTypes: { 'source.js': 'invalid' } }] },
	}), descriptor), /invalid/);
});

test('parses declarative debugger contributions and rejects duplicate adapter ownership', () => {
	const manifest = parseExtensionManifest(JSON.stringify({
		name: 'demo',
		publisher: 'ash',
		version: '1.0.0',
		contributes: { debuggers: [{ type: 'demo', label: 'Demo Debug', debugAdapter: { program: 'demo-adapter', args: ['--stdio'] } }] },
	}), descriptor);
	assert.deepEqual(manifest.contributes.debuggers, [{ type: 'demo', label: 'Demo Debug', program: 'demo-adapter', arguments: ['--stdio'] }]);

	using registry = new ExtensionDebugAdapterRegistry();
	registry.replace([{ extensionId: 'ash.demo', ...manifest.contributes.debuggers[0]! }]);
	assert.equal(registry.get('demo')?.program, 'demo-adapter');
	assert.throws(() => registry.replace([{ extensionId: 'ash.demo', ...manifest.contributes.debuggers[0]! }, { extensionId: 'other.demo', ...manifest.contributes.debuggers[0]! }]), /both/);
});

test('debugger command mappings are validated and remain immutable across catalog generations', () => {
	const parse = (variables: unknown) => parseExtensionManifest(JSON.stringify({ name: 'demo', publisher: 'ash', version: '1.0.0', contributes: { debuggers: [{ type: 'mapped', variables }] } }), descriptor);
	const contribution = parse({ PickProcess: 'ash.demo.pick' }).contributes.debuggers[0]!;
	assert.deepEqual(contribution.variables, { PickProcess: 'ash.demo.pick' });
	assert.equal(contribution.program, undefined);
	assert.equal(Object.isFrozen(contribution.variables), true);
	using registry = new ExtensionDebugAdapterRegistry();
	const variables = { PickProcess: 'ash.demo.pick' };
	registry.replace([{ extensionId: 'ash.demo', ...contribution, variables }]);
	variables.PickProcess = 'ash.demo.replacement';
	assert.deepEqual(registry.get('mapped')?.variables, { PickProcess: 'ash.demo.pick' });
	registry.replace([{ extensionId: 'ash.demo', ...contribution, variables }]);
	assert.deepEqual(registry.get('mapped')?.variables, { PickProcess: 'ash.demo.replacement' });
	registry.replace([]);
	assert.equal(registry.get('mapped'), undefined);
	using localization = toDisposable(resetNlsResolver);
	initializeTestLocalization('zh-CN');
	for (const invalid of [null, [], true, { PickProcess: '' }, { PickProcess: 1 }, { '': 'command' }, { PickProcess: 'bad\0command' }, Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`pick${index}`, 'command']))]) {
		assert.throws(() => parse(invalid), { message: '调试适配器“mapped”的命令变量映射无效。' });
	}
});

test('disposing a declarative Debug Adapter registry revokes its catalog', () => {
	const registry = new ExtensionDebugAdapterRegistry();
	const definition = Object.freeze({ extensionId: 'ash.demo', type: 'demo', label: 'Demo', program: 'demo-adapter', arguments: Object.freeze([]) });
	registry.replace([definition]);

	registry.dispose();

	assert.deepEqual(registry.definitions, []);
	assert.equal(registry.get('demo'), undefined);
	assert.throws(() => registry.replace([definition]), /disposed/);
});

test('preserves language, snippet, theme, and advanced TextMate metadata', () => {
	const manifest = parseExtensionManifest(JSON.stringify({
		name: 'demo',
		publisher: 'ash',
		version: '1.0.0',
		contributes: {
			languages: [{ id: 'demo', extensions: ['.demo'], firstLine: '^#!.*\\bdemo', configuration: './language-configuration.json' }],
			snippets: [{ language: ['demo'], path: './snippets/demo.json' }],
			themes: [{ label: 'Demo Dark', path: './themes/demo.json', uiTheme: 'vs-dark' }],
			grammars: [{
				language: 'demo',
				scopeName: 'source.demo',
				path: './syntaxes/demo.tmLanguage.json',
				embeddedLanguages: { 'meta.embedded': 'javascript' },
				tokenTypes: { 'constant.demo': 'string' },
				balancedBracketScopes: ['*'],
				unbalancedBracketScopes: ['string.quoted'],
			}],
		},
	}), descriptor);

	assert.deepEqual(manifest.contributes.languages[0], {
		id: 'demo',
		aliases: [],
		extensions: ['.demo'],
		filenames: [],
		filenamePatterns: [],
		mimetypes: [],
		firstLine: '^#!.*\\bdemo',
		configuration: 'language-configuration.json',
	});
	assert.deepEqual(manifest.contributes.snippets[0], { language: ['demo'], path: 'snippets/demo.json' });
	assert.deepEqual(manifest.contributes.themes[0], { label: 'Demo Dark', path: 'themes/demo.json', uiTheme: 'vs-dark' });
	assert.deepEqual(manifest.contributes.grammars[0]!.embeddedLanguages, { 'meta.embedded': 'javascript' });
	assert.deepEqual(manifest.contributes.grammars[0]!.tokenTypes, { 'constant.demo': 'string' });
	assert.deepEqual(manifest.contributes.grammars[0]!.balancedBracketScopes, ['*']);
});

test('validates extension theme catalogs', () => {
	const theme = parseExtensionTheme(
		{
			semanticTokenColors: { comment: { foreground: '#6A9955', fontStyle: 'italic' } },
			colors: { 'editor.foreground': '#D4D4D4' },
		},
		'ash.demo:0',
		'ash.demo',
		'Demo Dark',
		'vs-dark',
		'theme test',
	);
	using themes = new ExtensionThemeRegistry();
	themes.replace([theme]);
	assert.equal(themes.currentCatalog.themes[0]!.label, 'Demo Dark');
	assert.deepEqual(themes.currentCatalog.themes[0]!.semanticTokenColors?.comment, { foreground: '#6A9955', fontStyle: 'italic' });
});

test('activates declarations without fetching legacy TextMate grammar resources', async () => {
	const catalog: ExtensionCatalog = Object.freeze({
		generation: 1,
		extensions: [descriptor],
		diagnostics: [],
	});
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: async () => catalog,
		resources: new ExtensionResourceLoaderService(async request => {
			throw new Error(`Legacy grammar resource must not be read: ${request.path}`);
		}),
	};

	const service = new AppServerExtensionService({ api, }, createEmptyTestLanguagePacks(), adapters);
	assert.equal('replace' in service.themes, false);
	assert.equal('replace' in service.fileTemplates, false);
	assert.equal('replace' in service.debugAdapters, false);
	assert.equal(Object.isFrozen(service.themes), true);
	assert.equal(Object.isFrozen(service.fileTemplates), true);
	assert.equal(Object.isFrozen(service.debugAdapters), true);

	await service.start();
	const factory = adapters.get('demo');
	const previousCatalog = service.currentCatalog;
	let changes = 0;
	using change = service.onDidChange(() => changes++);
	await service.reload();
	assert.equal(adapters.get('demo'), factory);
	assert.equal(service.currentCatalog, previousCatalog);
	assert.equal(changes, 0);

	assert.equal(service.currentCatalog.generation, catalog.generation);
	assert.equal(service.currentCatalog.extensions[0]?.id, descriptor.id);
	assert.equal(service.currentCatalog.extensions[0]?.packageSha256, descriptor.packageSha256);
	assert.equal('manifestJson' in service.currentCatalog.extensions[0]!, false);
	assert.equal(service.debugAdapters.get('demo')?.program, 'demo-adapter');
	assert.equal(service.debugAdapters.get('pure-debug')?.label, 'Pure debug');
	assert.equal(adapters.get('pure-debug'), undefined);
	assert.deepEqual(adapters.get('demo')?.createDebugAdapter?.(), { program: 'demo-adapter', arguments: ['--stdio', '', '$HOME'] });
	service.dispose();
	assert.equal(adapters.get('demo'), undefined);
});

test('disposes extension activation without leaking registrations', () => {
	const tracker = new DisposableTracker();
	using installation = installDisposableTracker(tracker);
	{
		using service = new AppServerExtensionService({ api: { _serviceBrand: undefined, list: async () => emptyCatalog(1), resources: new ExtensionResourceLoaderService(async () => new Uint8Array()) }, }, createEmptyTestLanguagePacks(), adapters);
	}
	tracker.assertNoLeaks();
});

test('reads each generation-scoped resource once while preparing one catalog', async () => {
	const themedDescriptor = descriptorWithManifest({
		name: 'demo',
		publisher: 'ash',
		version: '1.0.0',
		contributes: {
			themes: [
				{ id: 'first', label: 'First', path: 'themes/shared.json', uiTheme: 'vs-dark' },
				{ id: 'second', label: 'Second', path: 'themes/shared.json', uiTheme: 'vs' },
			]
		},
	});
	let reads = 0;
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: async () => Object.freeze({ generation: 7, extensions: Object.freeze([themedDescriptor]), diagnostics: Object.freeze([]) }),
		resources: new ExtensionResourceLoaderService(async () => { reads += 1; return new TextEncoder().encode('{"colors":{},"semanticTokenColors":{}}'); }),
	};
	using service = new AppServerExtensionService({ api, }, createEmptyTestLanguagePacks(), adapters);

	await service.start();

	assert.equal(reads, 1);
	assert.equal(service.themes.currentCatalog.themes.length, 2);
});

test('loads an extension theme include through its package resources', async () => {
	const themedDescriptor = descriptorWithManifest({
		name: 'demo', publisher: 'ash', version: '1.0.0',
		contributes: { themes: [{ id: 'inherited', label: 'Inherited', path: 'themes/child.json', uiTheme: 'vs-dark' }] },
	});
	const resources = new Map([
		[
			'themes/child.json',
			JSON.stringify({
				include: './base.json',
				colors: { 'editor.background': '#445566' },
				semanticTokenColors: { string: { foreground: '#556677' } },
			}),
		],
		[
			'themes/base.json',
			JSON.stringify({
				colors: { 'editor.background': '#112233', 'statusBar.background': '#223344' },
				semanticTokenColors: { comment: { foreground: '#334455' } },
			}),
		],
	]);
	const reads: string[] = [];
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: async () => ({ generation: 1, extensions: [themedDescriptor], diagnostics: [] }),
		resources: new ExtensionResourceLoaderService(async request => {
			reads.push(request.path);
			return new TextEncoder().encode(resources.get(request.path)!);
		}),
	};
	using service = new AppServerExtensionService({ api }, createEmptyTestLanguagePacks(), adapters);
	await service.start();
	const theme = service.themes.currentCatalog.themes[0]!;
	assert.deepEqual(reads, ['themes/child.json', 'themes/base.json']);
	assert.deepEqual(theme.colors, { 'editor.background': '#445566', 'statusBar.background': '#223344' });
	assert.deepEqual(theme.semanticTokenColors, { comment: { foreground: '#334455' }, string: { foreground: '#556677' } });
	assert.equal(theme.colors['statusBar.background'], '#223344');
});

test('rejects retired extension token themes without reading syntax resources', async () => {
	const { loadExtensionTheme } = await import('../../common/extensionTheme.js');
	const reads: string[] = [];
	await assert.rejects(loadExtensionTheme(async path => {
		reads.push(path);
		return new TextEncoder().encode(JSON.stringify({ tokenColors: './syntax.tmTheme' }));
	}, 'ash.demo', { id: 'old', label: 'Old', path: 'themes/main.json', uiTheme: 'vs-dark' }, 0), /Invalid color theme/);
	assert.deepEqual(reads, ['themes/main.json']);
});

test('theme and editor checks share only a matching catalog descriptor and retry failures', async () => {
	const item = { ...descriptor };
	const check = verifyExtensionManifestDigest(item);
	assert.equal(verifyExtensionManifestDigest(item), check);
	await check;
	assert.equal(verifyExtensionManifestDigest(item), check);
	const other = verifyExtensionManifestDigest({ ...item });
	assert.notEqual(other, check);
	await other;
	item.manifestJson += ' ';
	const mismatch = verifyExtensionManifestDigest(item);
	await assert.rejects(mismatch, /manifest digest/);
	const retry = verifyExtensionManifestDigest(item);
	assert.notEqual(retry, mismatch);
	await assert.rejects(retry, /manifest digest/);
	item.manifestSha256 = digestText(item.manifestJson);
	await verifyExtensionManifestDigest(item);
	item.manifestSha256 = descriptor.manifestSha256;
	await assert.rejects(verifyExtensionManifestDigest(item), /manifest digest/);
});

test('rejects a catalog whose canonical manifest digest does not match', async () => {
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: async () => Object.freeze({ generation: 1, extensions: Object.freeze([Object.freeze({ ...descriptor, manifestSha256: `sha256:${'0'.repeat(64)}` })]), diagnostics: Object.freeze([]) }),
		resources: new ExtensionResourceLoaderService(async () => new Uint8Array()),
	};
	using service = new AppServerExtensionService({ api, }, createEmptyTestLanguagePacks(), adapters);

	await assert.rejects(service.start(), /manifest digest/);
	assert.equal(service.currentCatalog.generation, 0);
});

test('startup reads the authoritative snapshot while an explicit reload rescans sources', async () => {
	const modes: string[] = [];
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: async mode => { modes.push(mode); return emptyCatalog(modes.length); },
		resources: new ExtensionResourceLoaderService(async () => new Uint8Array()),
	};
	using adapters = new AdapterManager();
	using service = new AppServerExtensionService({ api }, createEmptyTestLanguagePacks(), adapters);
	await service.start();
	await service.reload();
	assert.deepEqual(modes, ['cached', 'refresh']);
	assert.equal(service.currentCatalog.generation, 2);
});

test('concurrent startup readiness checks share the current transaction without queuing another catalog read', async () => {
	const first = deferred<ExtensionCatalog>();
	const modes: string[] = [];
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: async mode => { modes.push(mode); return modes.length === 1 ? first.promise : emptyCatalog(2); },
		resources: new ExtensionResourceLoaderService(async () => new Uint8Array()),
	};
	using adapters = new AdapterManager();
	using service = new AppServerExtensionService({ api }, createEmptyTestLanguagePacks(), adapters);
	const initial = service.start();
	assert.equal(service.start(), initial);
	first.resolve(emptyCatalog(1));
	await initial;
	assert.deepEqual(modes, ['cached']);
	await service.start();
	assert.deepEqual(modes, ['cached', 'cached'], 'A later connection readiness check still reads the backend snapshot');
});

test('enablement updates cannot downgrade a queued source refresh', async () => {
	const changes = new Emitter<void>();
	using changeOwner = changes;
	const first = deferred<ExtensionCatalog>();
	const modes: string[] = [];
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		onDidChange: changes.event,
		list: async mode => { modes.push(mode); return modes.length === 1 ? first.promise : emptyCatalog(2); },
		resources: new ExtensionResourceLoaderService(async () => new Uint8Array()),
	};
	using adapters = new AdapterManager();
	using service = new AppServerExtensionService({ api }, createEmptyTestLanguagePacks(), adapters);
	const starting = service.start();
	changes.fire();
	assert.equal(service.reload(), starting);
	changes.fire();
	first.resolve(emptyCatalog(1));
	await starting;
	assert.deepEqual(modes, ['cached', 'refresh']);
	assert.equal(service.currentCatalog.generation, 2);
});

test('coalesces concurrent reload requests into one queued follow-up refresh', async () => {
	const first = deferred<ExtensionCatalog>();
	let listCalls = 0;
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: () => {
			listCalls += 1;
			return listCalls === 1 ? first.promise : Promise.resolve(emptyCatalog(2));
		},
		resources: new ExtensionResourceLoaderService(async () => new Uint8Array()),
	};
	using service = new AppServerExtensionService({ api, }, createEmptyTestLanguagePacks(), adapters);

	const starting = service.start();
	const firstQueued = service.reload();
	const secondQueued = service.reload();
	assert.equal(starting, firstQueued);
	assert.equal(starting, secondQueued);
	assert.equal(listCalls, 1);

	first.resolve(emptyCatalog(1));
	await starting;

	assert.equal(listCalls, 2);
	assert.equal(service.currentCatalog.generation, 2);
});

test('a superseded failed reload does not reject a caller after the latest catalog commits', async () => {
	let rejectFirst: (error: Error) => void = () => { throw new Error('First catalog request was not started'); };
	let requests = 0;
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: () => ++requests === 1 ? new Promise((_resolve, reject) => { rejectFirst = reject; }) : Promise.resolve(emptyCatalog(2)),
		resources: new ExtensionResourceLoaderService(async () => new Uint8Array()),
	};
	using service = new AppServerExtensionService({ api, }, createEmptyTestLanguagePacks(), adapters);
	const failures: unknown[] = [];
	using listener = service.onDidFail(failure => failures.push(failure.error));
	const starting = service.start();
	assert.equal(service.reload(), starting);
	rejectFirst(new Error('Catalog generation changed during a resource read'));
	await starting;
	assert.deepEqual({ requests, generation: service.currentCatalog.generation, failures }, { requests: 2, generation: 2, failures: [] });
});

test('queued reloads report the final failure and retain the last committed catalog', async () => {
	let rejectFirst: (error: Error) => void = () => { throw new Error('First reload was not started'); };
	let requests = 0;
	const finalFailure = new Error('Latest resource is unavailable');
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: () => {
			requests++;
			if (requests === 1) return Promise.resolve(emptyCatalog(1));
			if (requests === 2) return new Promise((_resolve, reject) => { rejectFirst = reject; });
			return Promise.reject(finalFailure);
		},
		resources: new ExtensionResourceLoaderService(async () => new Uint8Array()),
	};
	using service = new AppServerExtensionService({ api, }, createEmptyTestLanguagePacks(), adapters);
	await service.start();
	const failures: unknown[] = [];
	using listener = service.onDidFail(failure => failures.push(failure.error));
	const loading = service.reload();
	assert.equal(service.reload(), loading);
	rejectFirst(new Error('Superseded generation'));
	await assert.rejects(loading, error => error === finalFailure);
	assert.deepEqual({ requests, generation: service.currentCatalog.generation, failures }, { requests: 3, generation: 1, failures: [finalFailure] });
});

test('reloads declarations for Plugin activation and Extensions installation changes', async () => {
	let generation = 0;
	const modes: string[] = [];
	let listener: ((event: ServerNotification) => void) | undefined;
	const eventApi: IServerEventApi = {
		_serviceBrand: undefined,
		subscribe(next) {
			listener = next;
			return { dispose: () => { listener = undefined; } };
		},
	};
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: async mode => { modes.push(mode); return emptyCatalog(++generation); },
		resources: new ExtensionResourceLoaderService(async () => new Uint8Array()),
	};
	using service = new AppServerExtensionService({ api, eventApi, }, createEmptyTestLanguagePacks(), adapters);
	await service.start();
	const refreshed = deferred<WorkbenchExtensionCatalog>();
	using changed = service.onDidChange(catalog => {
		if (catalog.generation === 2) refreshed.resolve(catalog);
	});

	listener?.({ method: 'plugin/changed', params: { revision: 2, activationGeneration: 2 } });
	const catalog = await refreshed.promise;

	assert.equal(catalog.generation, 2);
	const installed = deferred<WorkbenchExtensionCatalog>();
	using installedChange = service.onDidChange(next => { if (next.generation === 3) installed.resolve(next); });
	listener?.({ method: 'extensions/changed', params: { instanceId: 'manager-1', generation: 2 } });
	assert.equal((await installed.promise).generation, 3);
	listener?.({ method: 'extensions/changed', params: { instanceId: 'manager-1', generation: 2 } });
	listener?.({ method: 'extensions/changed', params: { instanceId: 'manager-1', generation: 1 } });
	assert.equal(generation, 3, 'replayed or older generations do not reinstall contributions');
	const restarted = deferred<WorkbenchExtensionCatalog>();
	using restartChange = service.onDidChange(next => { if (next.generation === 4) restarted.resolve(next); });
	listener?.({ method: 'extensions/changed', params: { instanceId: 'manager-2', generation: 1 } });
	assert.equal((await restarted.promise).generation, 4, 'a new manager instance can start at a lower generation');
	assert.deepEqual(modes, ['cached', 'cached', 'cached', 'cached'], 'notifications read the new backend snapshot without rescanning unchanged sources');
});

test('dispose suppresses a queued reload and ignores the in-flight result', async () => {
	const first = deferred<ExtensionCatalog>();
	let listCalls = 0;
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: () => {
			listCalls += 1;
			return first.promise;
		},
		resources: new ExtensionResourceLoaderService(async () => new Uint8Array()),
	};
	const service = new AppServerExtensionService({ api, }, createEmptyTestLanguagePacks(), adapters);
	const starting = service.start();
	service.reload();
	service.dispose();

	first.resolve(emptyCatalog(1));
	await assert.doesNotReject(starting);
	assert.equal(listCalls, 1);
});

test('preserves the last active catalog when refreshed theme materialization fails', async () => {
	const extension = descriptorWithManifest({ name: 'demo', publisher: 'ash', version: '1.0.0', contributes: { themes: [{ id: 'demo', label: 'Demo', path: 'theme.json', uiTheme: 'vs-dark' }] } });
	let generation = 1;
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: async () => ({ generation, extensions: [extension], diagnostics: [] }),
		resources: new ExtensionResourceLoaderService(async () => new TextEncoder().encode(generation === 1 ? '{"colors":{},"semanticTokenColors":{}}' : 'invalid theme')),
	};
	using service = new AppServerExtensionService({ api }, createEmptyTestLanguagePacks(), adapters);
	await service.start();
	const previousCatalog = service.currentCatalog;
	const previousThemes = service.themes.currentCatalog;
	generation++;
	await assert.rejects(service.reload());
	assert.equal(service.currentCatalog, previousCatalog);
	assert.equal(service.themes.currentCatalog, previousThemes);
});

test('publishes one coherent contribution generation to registry listeners', async () => {
	const catalog: ExtensionCatalog = Object.freeze({
		generation: 3,
		extensions: Object.freeze([descriptorWithManifest({
			name: 'demo',
			publisher: 'ash',
			version: '1.0.0',
			contributes: {
				languages: [{ id: 'demo', extensions: ['.demo'] }],
				themes: [{ id: 'dark', label: 'Demo Dark', path: 'themes/dark.json', uiTheme: 'vs-dark' }],
				debuggers: [{ type: 'demo', label: 'Demo Debug', debugAdapter: { program: 'demo-adapter' } }],
			},
		})]),
		diagnostics: Object.freeze([]),
	});
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: async () => catalog,
		resources: new ExtensionResourceLoaderService(async () => new TextEncoder().encode('{"colors":{},"semanticTokenColors":{}}')),
	};
	using languageService = new LanguageService();
	using languages = new LanguageFeaturesService();
	using service = new AppServerExtensionService({ api, languageService, languageConfigurationService: languages.languageConfigurationService }, createEmptyTestLanguagePacks(), adapters);
	const observations: Array<{ readonly themeCount: number; readonly adapterCount: number; readonly generation: number; }> = [];
	using listener = languageService.languages.onDidChange(() => observations.push({
		themeCount: service.themes.currentCatalog.themes.length,
		adapterCount: service.debugAdapters.definitions.length,
		generation: service.currentCatalog.generation,
	}));

	await service.start();

	assert.deepEqual(observations, [{ themeCount: 1, adapterCount: 1, generation: 3 }]);
});

test('resolves extension language first-line patterns after file content is available', () => {
	using languages = new LanguageService();
	using registration = languages.registerLanguage({ id: 'demo', firstLine: '^#!.*\\bdemo' }, { priority: 100 });

	assert.equal(languages.resolveLanguageId({ resource: URI.file('C:\\workspace\\script'), firstLine: '#!/usr/bin/env demo' }), 'demo');
	assert.equal(languages.resolveLanguageId({ resource: URI.file('C:\\workspace\\script'), firstLine: '#!/usr/bin/env python' }), undefined);
});

test('treats an in-flight load cancelled by disposal as normal shutdown', async () => {
	let rejectList: ((error: Error) => void) | undefined;
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: () => new Promise((_resolve, reject) => { rejectList = reject; }),
		resources: new ExtensionResourceLoaderService(async () => new Uint8Array()),
	};

	const service = new AppServerExtensionService({ api, }, createEmptyTestLanguagePacks(), adapters);
	const failures: unknown[] = [];
	using listener = service.onDidFail(failure => failures.push(failure.error));

	const starting = service.start();
	service.dispose();
	rejectList?.(new Error('transport disposed'));

	await assert.doesNotReject(starting);
	assert.deepEqual(failures, []);
});

function catalogWithGeneration(generation: number): ExtensionCatalog {
	return Object.freeze({ generation, extensions: Object.freeze([descriptor]), diagnostics: Object.freeze([]) });
}

test('loads icon manifests and fonts through generation-bound resources and revokes them on disposal', async () => {
	const manifest = JSON.parse(await readFile('extensions/theme-seti/package.json', 'utf8'));
	const entry = descriptorWithManifest({ ...manifest, name: 'demo' });
	let generation = 1;
	let fail = false;
	const requests: string[] = [];
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: async () => ({ generation, extensions: [entry], diagnostics: [] }),
		resources: new ExtensionResourceLoaderService(async request => {
			assert.equal(request.generation, generation);
			requests.push(request.path);
			if (fail && request.path.endsWith('.woff')) { throw new Error('Font unavailable'); }
			return readFile('extensions/theme-seti/' + request.path);
		}),
	};
	using service = new AppServerExtensionService({ api, }, createEmptyTestLanguagePacks(), adapters);
	await service.start();
	const theme = WorkbenchFileIconThemesRegistry.getThemes().find(theme => theme.id === 'vs-seti');
	assert.ok(theme?.resolveFileIcon(['file-icon', 'typescript-lang-file-icon'], ColorScheme.Dark)?.character);
	assert.deepEqual(requests, ['icons/vs-seti-icon-theme.json', 'icons/seti.woff']);
	generation++;
	fail = true;
	await assert.rejects(service.reload(), /Font unavailable/);
	assert.equal(WorkbenchFileIconThemesRegistry.getThemes().find(theme => theme.id === 'vs-seti'), theme);
	assert.equal(service.currentCatalog.generation, 1);
	service.dispose();
	assert.equal(WorkbenchFileIconThemesRegistry.getThemes().find(theme => theme.id === 'vs-seti'), undefined);
});

test('reconnection restores file icons after interrupted activation and releases its state listener', async () => {
	const manifest = JSON.parse(await readFile('extensions/theme-seti/package.json', 'utf8'));
	const entry = descriptorWithManifest({ ...manifest, name: 'demo' });
	using states = new Emitter<AppServerConnectionState>();
	let incarnation = 1;
	let interruptFont = true;
	let listRequests = 0;
	let releasedResources = 0;
	const resources = new Map<string, Buffer>();
	const connection = {
		onStateChange: states.event,
		request: async ({ method }: { method: string; }, params: { path: string; }) => {
			if (method === 'extensions/list') {
				listRequests++;
				return { generation: 17, extensions: [entry], diagnostics: [] };
			}
			assert.equal(method, 'extensions/resource/open');
			if (interruptFont && params.path.endsWith('.woff')) {
				interruptFont = false;
				states.fire('crashed');
				throw new Error('App Server connection interrupted');
			}
			const bytes = await readFile('extensions/theme-seti/' + params.path);
			const resourceId = `resource_${resources.size}`;
			resources.set(resourceId, bytes);
			return { resource: { resourceId, size: bytes.length, mimeType: 'application/octet-stream', sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}` } };
		},
	} as unknown as AppServerProtocolClient;
	const resourceApi: IResourceApi = {
		get connectionGeneration() { return incarnation; },
		metadata: async () => { throw new Error('Unexpected metadata request'); },
		read: async request => {
			const bytes = resources.get(request.resourceId)!;
			const chunk = bytes.subarray(request.offset, request.offset + request.maxBytes);
			return { resourceId: request.resourceId, offset: request.offset, decodedLength: chunk.length, dataBase64: chunk.toString('base64'), eof: request.offset + chunk.length === bytes.length };
		},
		release: async () => { releasedResources++; },
	};
	const api = createAppServerExtensionApi(connection, resourceApi);
	using service = new AppServerExtensionService({ api, }, createEmptyTestLanguagePacks(), adapters);
	await assert.rejects(service.start(), /connection interrupted/);
	assert.equal(WorkbenchFileIconThemesRegistry.getThemes().find(theme => theme.id === 'vs-seti'), undefined);
	assert.equal(listRequests, 1);
	assert.equal(states.hasListeners(), true);
	states.fire('starting');
	states.fire('initializing');
	assert.equal(listRequests, 1);
	incarnation++;
	let restored!: () => void;
	const activation = new Promise<void>(resolve => { restored = resolve; });
	using activationListener = service.onDidChange(() => restored());
	states.fire('ready');
	await activation;
	const theme = WorkbenchFileIconThemesRegistry.getThemes().find(theme => theme.id === 'vs-seti');
	assert.ok(theme?.resolveFileIcon(['file-icon', 'typescript-lang-file-icon'], ColorScheme.Light)?.character);
	assert.equal(listRequests, 2);
	assert.equal(service.currentCatalog.generation, 2);
	assert.equal(releasedResources, 3);
	service.dispose();
	assert.equal(states.hasListeners(), false);
	states.fire('ready');
	assert.equal(listRequests, 2);
});

function descriptorWithManifest(manifest: unknown): ExtensionDescriptor {
	const manifestJson = JSON.stringify(manifest);
	return Object.freeze({ ...descriptor, manifestJson, manifestSha256: digestText(manifestJson) });
}

function digestText(value: string): string {
	return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function emptyCatalog(generation: number): ExtensionCatalog {
	return Object.freeze({ generation, extensions: Object.freeze([]), diagnostics: Object.freeze([]) });
}

test('publishes editor declarations while optional package assets are blocked', async () => {
	const startAssets = deferred<void>();
	const readingAsset = deferred<void>();
	const finishAsset = deferred<void>();
	const key = 'startupDeclaration.trim';
	const entry = descriptorWithManifest({
		name: 'demo', publisher: 'ash', version: '1.0.0', contributes: {
			configuration: { title: 'Startup declarations', properties: { [key]: { type: 'boolean', default: true } } },
			languages: [{ id: 'startup-test', extensions: ['.startup-test'], configuration: 'language.json' }],
		}
	});
	using configuration = new WorkbenchConfigurationService();
	using languageService = new LanguageService();
	using languages = new LanguageFeaturesService();
	const reads: string[] = [];
	using service = new AppServerExtensionService({
		api: {
			_serviceBrand: undefined,
			list: async () => ({ generation: 1, extensions: [entry], diagnostics: [] }),
			resources: new ExtensionResourceLoaderService(async ({ path }) => {
				reads.push(path);
				readingAsset.resolve();
				await finishAsset.promise;
				return new TextEncoder().encode('{"comments":{"lineComment":"#"}}');
			}),
		},
		languageService, languageConfigurationService: languages.languageConfigurationService, loadStartupAssetsAfter: startAssets.promise,
	}, createEmptyTestLanguagePacks(), adapters);
	const loading = service.start();
	await service.whenEditorContributionsReady();
	assert.equal(service.currentCatalog.generation, 1);
	assert.equal((await service.getExtension(entry.id))?.id, entry.id);
	assert.equal(languageService.guessLanguageIdByFilepathOrFirstLine(URI.file('/notes/test.startup-test')), 'startup-test');
	assert.equal(configuration.getValue(key), true);
	assert.deepEqual(reads, []);
	startAssets.resolve();
	await readingAsset.promise;
	assert.equal(configuration.getValue(key), true);
	assert.equal(languages.languageConfigurationService.getLanguageConfiguration('startup-test').comments, null);
	finishAsset.resolve();
	await loading;
	assert.deepEqual(reads, ['language.json']);
	assert.equal(languages.languageConfigurationService.getLanguageConfiguration('startup-test').comments?.lineCommentToken, '#');
});

test('serves localized editor selectors and defaults from the exact built-in declaration index', async () => {
	using localization = toDisposable(resetNlsResolver);
	await import('../../../../contrib/codeEditor/common/editorConfiguration.js');
	const index = JSON.parse(await readFile('.build/builtin/extensionDeclarations.json', 'utf8'));
	const id = 'ash.markdown-language-features';
	const indexed = index[id];
	const manifestJson = JSON.stringify(indexed.manifest);
	const entry: ExtensionDescriptor = {
		...descriptor, id, name: indexed.manifest.name, publisher: indexed.manifest.publisher,
		version: indexed.manifest.version, manifestJson, manifestSha256: digestText(manifestJson), packageSha256: indexed.packageSha256,
	};
	for (const locale of ['en', 'zh-CN']) {
		initializeTestLocalization(locale);
		const startAssets = deferred<void>();
		const reads: { generation: number; path: string; }[] = [];
		let generation = 1;
		let extension = entry;
		using configuration = new WorkbenchConfigurationService();
		using service = new AppServerExtensionService({
			api: {
				_serviceBrand: undefined,
				list: async () => ({ generation, extensions: [extension], diagnostics: [] }),
				resources: new ExtensionResourceLoaderService(async request => {
					reads.push(request);
					return new TextEncoder().encode('{ "markdown.preview.editor": "Replacement label" }');
				}),
			},
			loadStartupAssetsAfter: startAssets.promise,
		}, createEmptyTestLanguagePacks(), adapters);
		const preview = () => service.getExtensionPointContributions<readonly ExtensionCustomEditorContribution[]>('customEditors')[0].value[0];
		const loading = service.start();
		try {
			await service.whenEditorContributionsReady();
			assert.equal(service.currentCatalog.generation, 1);
			assert.equal(preview().viewType, 'vscode.markdown.preview.editor');
			assert.ok(preview().selector.some(selector => selector.filenamePattern === '*.md'));
			assert.equal(preview().displayName, locale === 'en' ? 'Markdown Preview' : 'Markdown 预览');
			assert.equal(configuration.getValue('editor.wordWrap', { overrideIdentifier: 'markdown' }), 'on');
			assert.equal(reads.length, 0);
		} finally {
			startAssets.resolve();
			await loading;
		}
		generation = 2;
		extension = { ...entry, packageSha256: descriptor.packageSha256 };
		await service.reload();
		assert.equal(service.currentCatalog.generation, 2);
		assert.equal(preview().displayName, 'Replacement label');
		assert.ok(reads.length > 0 && reads.every(read => read.generation === 2 && read.path.startsWith('package.nls')));
	}
});

test('prepares extension resources with bounded concurrency and commits in catalog order', async () => {
	const entries = Array.from({ length: 24 }, (_, index) => {
		const name = `parallel-${index}`;
		return Object.freeze({
			...descriptorWithManifest({ name, publisher: 'ash', version: '1.0.0', contributes: { themes: [{ id: name, label: name, path: 'theme.json', uiTheme: 'vs-dark' }] } }),
			id: `ash.${name}`, name,
		});
	});
	const firstBatch = deferred<void>();
	const release = deferred<void>();
	let active = 0;
	let peak = 0;
	const reads: string[] = [];
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: async () => ({ generation: 1, extensions: entries, diagnostics: [] }),
		resources: new ExtensionResourceLoaderService(async request => {
			reads.push(request.extensionId);
			peak = Math.max(peak, ++active);
			if (active === 8) firstBatch.resolve();
			try {
				await release.promise;
				return new TextEncoder().encode('{"colors":{},"semanticTokenColors":{}}');
			} finally { active--; }
		}),
	};
	using adapters = new AdapterManager();
	using service = new AppServerExtensionService({ api }, createEmptyTestLanguagePacks(), adapters);
	const loading = service.start();
	await firstBatch.promise;
	assert.equal(reads.length, 8);
	assert.equal(service.currentCatalog.generation, 0);
	assert.equal(service.themes.currentCatalog.themes.length, 0);
	release.resolve();
	await loading;
	assert.equal(peak, 8);
	assert.equal(reads.length, 24, 'assembly reuses prepared resources');
	assert.deepEqual(service.themes.currentCatalog.themes.map(theme => theme.label), entries.map(entry => entry.name));
});

test('themes in one package prepare their includes concurrently without exposing a partial catalog', async () => {
	const entry = descriptorWithManifest({
		name: 'demo', publisher: 'ash', version: '1.0.0', contributes: {
			themes: Array.from({ length: 12 }, (_, index) => ({ id: `theme-${index}`, label: `Theme ${index}`, path: `themes/${index}.json`, uiTheme: 'vs-dark' })),
		}
	});
	const firstBatch = deferred<void>();
	const release = deferred<void>();
	let active = 0;
	let peak = 0;
	const reads: string[] = [];
	const api: IExtensionApi = {
		_serviceBrand: undefined,
		list: async () => ({ generation: 1, extensions: [entry], diagnostics: [] }),
		resources: new ExtensionResourceLoaderService(async ({ path }) => {
			reads.push(path);
			if (!path.includes('/base-')) return new TextEncoder().encode(JSON.stringify({ include: './base-' + path.split('/')[1] }));
			peak = Math.max(peak, ++active);
			if (active === 8) firstBatch.resolve();
			try {
				await release.promise;
				return new TextEncoder().encode(JSON.stringify({ colors: { 'editor.background': '#123456' } }));
			} finally { active--; }
		}),
	};
	using adapters = new AdapterManager();
	using service = new AppServerExtensionService({ api }, createEmptyTestLanguagePacks(), adapters);
	const loading = service.start();
	await firstBatch.promise;
	assert.equal(reads.length, 20);
	assert.equal(service.currentCatalog.generation, 0);
	assert.equal(service.themes.currentCatalog.themes.length, 0);
	release.resolve();
	await loading;
	assert.equal(peak, 8);
	assert.equal(reads.filter(path => path.includes('/base-')).length, 12);
	assert.deepEqual(service.themes.currentCatalog.themes.map(theme => [theme.label, theme.colors]),
		Array.from({ length: 12 }, (_, index) => [`Theme ${index}`, { 'editor.background': '#123456' }]));
});

test('failed or disposed resource preparation stops admitting packages and observes in-flight reads', async () => {
	for (const action of ['fail', 'dispose'] as const) {
		const entries = Array.from({ length: 24 }, (_, index) => {
			const name = `pending-${index}`;
			return Object.freeze({
				...descriptorWithManifest({ name, publisher: 'ash', version: '1.0.0', contributes: { themes: [{ id: name, label: name, path: 'theme.json', uiTheme: 'vs-dark' }] } }),
				id: `ash.${name}`, name,
			});
		});
		const firstBatch = deferred<void>();
		const release = deferred<void>();
		let generation = 1;
		let reads = 0;
		const failure = new Error('Package resource unavailable');
		const api: IExtensionApi = {
			_serviceBrand: undefined,
			list: async () => ({ generation, extensions: generation === 1 ? [entries[0]!] : entries, diagnostics: [] }),
			resources: new ExtensionResourceLoaderService(async request => {
				if (generation === 2) {
					if (++reads === 8) firstBatch.resolve();
					await release.promise;
					if (action === 'fail' && request.extensionId === entries[0]!.id) throw failure;
				}
				return new TextEncoder().encode('{"colors":{},"semanticTokenColors":{}}');
			}),
		};
		using adapters = new AdapterManager();
		using service = new AppServerExtensionService({ api }, createEmptyTestLanguagePacks(), adapters);
		await service.start();
		const committed = service.currentCatalog;
		const themes = service.themes.currentCatalog;
		generation = 2;
		const loading = service.reload();
		await firstBatch.promise;
		if (action === 'dispose') service.dispose();
		release.resolve();
		if (action === 'fail') {
			await assert.rejects(loading, error => error === failure);
			assert.equal(service.currentCatalog, committed);
			assert.equal(service.themes.currentCatalog, themes);
		} else {
			await assert.doesNotReject(loading);
		}
		assert.equal(reads, 8, action);
	}
});

function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void; } {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(accept => { resolve = accept; });
	return { promise, resolve };
}

test('extension theme contributions activate together, retain the last valid catalog, and revoke on removal', async () => {
	const { Colors } = await import('../../../../../platform/theme/common/colorRegistry.js');
	const { getIconRegistry, getIconDefinition } = await import('../../../../../platform/theme/common/iconRegistry.js');
	const { getTokenClassificationRegistry } = await import('../../../../../platform/theme/common/tokenClassificationRegistry.js');
	const { parseUserColorTheme } = await import('../../../themes/common/colorThemeData.js');
	let generation = 1;
	let contributed = true;
	let invalid = false;
	const manifest = () => descriptorWithManifest({
		name: 'demo', publisher: 'ash', version: '1.0.0', contributes: {
			colors: [{ id: 'test.extensionAccent', description: 'Extension accent', defaults: { light: '#123456', dark: '#654321', highContrast: '#fedcba', highContrastLight: '#aabbcc' } }],
			semanticTokenTypes: [{ id: 'testCustomFunction', description: 'Custom function', superType: invalid ? 'missingType' : 'function' }],
			semanticTokenModifiers: [{ id: 'testCustomModifier', description: 'Custom modifier' }],

			icons: { 'test-extension-alias': { description: 'Extension icon', default: 'add' } },
		}
	});
	using service = new AppServerExtensionService({ api: { _serviceBrand: undefined, list: async () => ({ generation, extensions: contributed ? [manifest()] : [], diagnostics: [] }), resources: new ExtensionResourceLoaderService(async () => { throw new Error('Unexpected resource'); }) }, }, createEmptyTestLanguagePacks(), adapters);
	await service.start();
	for (const [type, expected] of [['hcDark', '#fedcba'], ['hcLight', '#aabbcc']]) {
		const contrast = parseUserColorTheme(JSON.stringify({ name: 'Extension contrast', type, colors: {} }));
		assert.equal(contrast.getColorCss('test.extensionAccent'), expected);
	}
	const themed = parseUserColorTheme(JSON.stringify({
		name: 'Extension mappings', colors: { 'test.extensionAccent': '#abcdef' },
		semanticTokenColors: { function: { foreground: '#112233', fontStyle: 'italic', bold: true } },
	}));
	const style = themed.getTokenStyleMetadata('testCustomFunction', ['testCustomModifier'], 'typescript')!;
	assert.equal(themed.tokenColorMap[style.foreground!], '#112233');
	assert.equal(style.bold, true);
	assert.equal(style.italic, true);
	assert.equal(themed.getColorCss('test.extensionAccent'), '#abcdef');
	assert.ok(getIconDefinition({ id: 'test-extension-alias' }));
	invalid = true; generation++;
	await assert.rejects(service.reload(), /Unknown semantic super type/);
	assert.equal(service.currentCatalog.generation, 1);
	assert.ok(getTokenClassificationRegistry().getTokenTypes().some(type => type.id === 'testCustomFunction'));
	assert.ok(getIconRegistry().getIcon('test-extension-alias'));
	contributed = false; generation++;
	await service.reload();
	assert.equal(themed.getColor('test.extensionAccent'), undefined);
	assert.equal(Colors.getColors().some(color => color.id === 'test.extensionAccent'), false);
	assert.equal(getTokenClassificationRegistry().getTokenTypes().some(type => type.id === 'testCustomFunction'), false);
	assert.equal(getIconRegistry().getIcon('test-extension-alias'), undefined);
});

test('the packaged browser catalog activates Markdown grammar and configuration as one generation', async () => {
	const bundle = JSON.parse(await readFile('.build/builtin/fixture.json', 'utf8'));
	using languages = new LanguageFeaturesService();
	using languageService = new LanguageService();
	using service = new AppServerExtensionService({ api: { _serviceBrand: undefined, list: async () => bundle.catalog, resources: new ExtensionResourceLoaderService(async request => Uint8Array.from(Buffer.from(bundle.resources[request.extensionId][request.path], 'base64'))) }, languageService, languageConfigurationService: languages.languageConfigurationService }, createEmptyTestLanguagePacks(), adapters);
	using snippets = new SnippetsService(service);
	await service.start();
	assert.equal(languageService.guessLanguageIdByFilepathOrFirstLine(URI.file('/notes/draft.md')), 'markdown');
	assert.equal(languageService.createByMimeType('text/markdown').languageId, 'markdown');
});

test('the Rust package defaults to on-demand analysis and preserves explicit settings in English and Chinese', async () => {
	using localization = toDisposable(resetNlsResolver);
	const manifestJson = await readFile('extensions/rust/package.json', 'utf8');
	const resources = new Set(await readdir('extensions/rust'));
	const manifest = JSON.parse(manifestJson);
	const entry: ExtensionDescriptor = { ...descriptor, id: `${manifest.publisher}.${manifest.name}`, name: manifest.name, publisher: manifest.publisher, version: manifest.version, manifestJson, manifestSha256: digestText(manifestJson) };
	const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	const key = 'rust-analyzer.cachePriming.enable';
	for (const locale of ['en', 'zh-CN']) {
		initializeTestLocalization(locale);
		using configuration = new WorkbenchConfigurationService();
		using explicit = new WorkbenchConfigurationService({ source: JSON.stringify({ [key]: true }) });
		using languageService = new LanguageService();
		using languages = new LanguageFeaturesService();
		using service = new AppServerExtensionService({
			api: {
				_serviceBrand: undefined,
				list: async () => ({ generation: 1, extensions: [entry], diagnostics: [] }),
				resources: new ExtensionResourceLoaderService(request => {
					if (!resources.has(request.path)) throw new Error(`Missing case-sensitive Rust resource: ${request.path}`);
					return readFile(`extensions/rust/${request.path}`);
				}),
			}, languageService, languageConfigurationService: languages.languageConfigurationService
		}, createEmptyTestLanguagePacks(), adapters);
		await service.start();
		const settings = registry.getRegisteredConfigurations().filter(setting => setting.source?.id === entry.id);
		assert.equal(settings.length, 194, 'the pinned server configuration catalog must be complete');
		assert.ok(settings.every(setting => setting.source?.displayName === 'Rust'), 'the Settings category is named Rust in every locale');
		assert.ok(settings.every(setting => setting.schema?.title && !setting.schema.title.startsWith('%')));
		assert.ok(settings.every(setting => setting.schema?.markdownDescription && !setting.schema.markdownDescription.startsWith('%')));
		assert.equal(configuration.getValue(key), false);
		assert.equal(explicit.getValue(key), true);
		assert.equal(configuration.getValue('rust-analyzer.lru.capacity'), null);
		assert.equal(configuration.getValue('rust-analyzer.check.command'), 'check');
		assert.equal(configuration.getValue('rust-analyzer.procMacro.enable'), true);
		assert.throws(() => registry.getConfiguration('rust-analyzer.lru.capacity')!.parse(-1), /declared schema|声明的架构/u);
		assert.throws(() => registry.getConfiguration('rust-analyzer.cargo.features')!.parse('invalid-feature-mode'));
		assert.equal((await configuration.read()).source.trim(), '{}', 'extension defaults must not write the profile');
		assert.match(registry.getConfiguration(key)!.schema!.markdownDescription!, locale === 'en' ? /analysis is computed on demand/ : /改为按需分析/);
		assert.match(registry.getConfiguration('rust-analyzer.lru.capacity')!.schema!.title!, locale === 'en' ? /Cache: Syntax tree capacity/ : /语法树容量/);
		service.dispose();
		assert.equal(registry.getConfiguration(key), undefined, 'the setting belongs to the Rust extension');
		assert.equal(explicit.getValue(key), true, 'withdrawing the default preserves the user setting');
	}
});

test('extension configuration defaults refresh, reject invalid replacements and withdraw with their owner', async () => {
	const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	const node = { properties: { 'extensionDefault.wrap': { type: 'string' as const, enum: ['off', 'on'], default: 'off', scope: 5 } } };
	registry.updateConfigurations({ add: [node], remove: [] });
	using registration = toDisposable(() => registry.updateConfigurations({ add: [], remove: [node] }));
	let generation = 1;
	let present = true;
	let value = 'on';
	using configuration = new WorkbenchConfigurationService();
	using service = new AppServerExtensionService({
		api: {
			_serviceBrand: undefined,
			list: async () => ({ generation, diagnostics: [], extensions: present ? [descriptorWithManifest({ name: 'demo', publisher: 'ash', version: '1.0.0', contributes: { configurationDefaults: { '[markdown]': { 'extensionDefault.wrap': value } } } })] : [] }),
			resources: new ExtensionResourceLoaderService(async () => { throw new Error('No resources'); }),
		}
	}, createEmptyTestLanguagePacks(), adapters);
	await service.start();
	assert.equal(configuration.getValue('extensionDefault.wrap'), 'off');
	assert.equal(configuration.getValue('extensionDefault.wrap', { overrideIdentifier: 'markdown' }), 'on');
	assert.equal(configuration.inspect('extensionDefault.wrap', { overrideIdentifier: 'markdown' }).defaultValue, 'on');
	assert.equal((await configuration.read()).source.trim(), '{}');
	value = 'invalid'; generation++;
	await assert.rejects(service.reload());
	assert.equal(service.currentCatalog.generation, 1);
	assert.equal(configuration.getValue('extensionDefault.wrap', { overrideIdentifier: 'markdown' }), 'on');
	value = 'off'; generation++;
	await service.reload();
	assert.equal(configuration.getValue('extensionDefault.wrap', { overrideIdentifier: 'markdown' }), 'off');
	present = false; generation++;
	await service.reload();
	assert.equal(registry.getConfigurationDefaultsOverrides().has('[markdown]'), false);
	present = true; value = 'on'; generation++;
	await service.reload();
	assert.equal(configuration.getValue('extensionDefault.wrap', { overrideIdentifier: 'markdown' }), 'on');
	service.dispose();
	assert.equal(configuration.getValue('extensionDefault.wrap', { overrideIdentifier: 'markdown' }), 'off');
});

test('extension configuration activates in the canonical owner and rolls back other contributions on schema failure', async () => {
	let generation = 1;
	let present = true;
	let invalid = false;
	const manifest = (): ExtensionDescriptor => descriptorWithManifest({
		name: 'demo', publisher: 'ash', version: '1.0.0', contributes: {
			configuration: { title: 'Extension configuration', properties: { 'extensionConfiguration.value': { type: 'string', default: 'default', scope: 'language-overridable' }, 'extensionConfiguration.count': { type: 'integer', default: invalid ? 'invalid' : generation } } },
			problemMatchers: [{ name: 'extension-configuration-matcher', owner: invalid ? 'changed' : 'original', pattern: { regexp: '^(.+):(\\d+) (.+)$', file: 1, line: 2, message: 3 } }],
		}
	});
	const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	const source = '{"extensionConfiguration.value":"user value"}';
	using configuration = new WorkbenchConfigurationService({ source: source });
	using service = new AppServerExtensionService({ api: { _serviceBrand: undefined, list: async () => ({ generation, extensions: present ? [manifest()] : [], diagnostics: [] }), resources: new ExtensionResourceLoaderService(async () => { throw new Error('No contribution resources'); }) }, }, createEmptyTestLanguagePacks(), adapters);
	await service.start();
	assert.deepEqual({ value: configuration.getValue('extensionConfiguration.value'), count: configuration.getValue('extensionConfiguration.count') }, { value: 'user value', count: 1 });
	using locale = toDisposable(resetNlsResolver);
	const localized = deferred<WorkbenchExtensionCatalog>();
	using listener = service.onDidChange(catalog => localized.resolve(catalog));
	initializeTestLocalization('zh-CN');
	assert.equal((await localized.promise).generation, 1, 'Switching languages refreshes declarations without a package change');
	await service.start(); // Let the active refresh settle before testing the next, invalid generation.
	invalid = true; generation++;
	await assert.rejects(service.reload(), { message: '设置“extensionConfiguration.count”不符合其声明的架构。' });
	assert.throws(() => registry.updateConfigurations({ add: [{ properties: { 'extensionConfiguration.count': { type: 'integer', default: 1 } } }], remove: [] }), { message: '扩展贡献的设置“extensionConfiguration.count”无效或重复。' });
	assert.throws(() => parseExtensionManifest(JSON.stringify({ name: 'demo', publisher: 'ash', version: '1.0.0', contributes: { configuration: Array.from({ length: 65 }, () => ({ properties: {} })) } }), manifest()), { message: '扩展最多可贡献 64 个配置部分。' });
	assert.deepEqual({ count: configuration.getValue('extensionConfiguration.count'), generation: service.currentCatalog.generation, matcher: parseProblemMatchers(['$extension-configuration-matcher'])[0].owner }, { count: 1, generation: 1, matcher: 'original' });
	invalid = false; present = false; generation++;
	await service.reload();
	// Withdrawing a schema retires extension defaults, while saved user settings
	// remain in the configuration owner's read model and survive reactivation.
	assert.equal(configuration.getValue('extensionConfiguration.value'), 'user value');
	assert.equal(configuration.getValue('extensionConfiguration.count'), undefined);
	assert.equal(registry.owns('extensionConfiguration.value'), false);
	assert.equal(registry.owns('extensionConfiguration.count'), false);
	assert.equal((await configuration.read()).source, source);
	present = true; generation++;
	await service.reload();
	assert.equal(configuration.getValue('extensionConfiguration.count'), 4);
	assert.equal(configuration.getValue('extensionConfiguration.value'), 'user value');
	service.dispose();
	assert.equal(registry.owns('extensionConfiguration.count'), false);
});

test('declarative extension problem contributions activate, roll back failed reloads, and retire on removal', async () => {
	let generation = 1;
	let present = true;
	let invalid = false;
	const manifest = (): ExtensionDescriptor => descriptorWithManifest({
		name: 'demo', publisher: 'ash', version: '1.0.0', contributes: {
			problemPatterns: [{ name: 'extension-service-pattern', regexp: '^(.+):(\\d+):(\\d+) (.+)$', file: 1, line: 2, column: 3, message: 4 }],
			problemMatchers: [{ name: 'extension-service-matcher', owner: 'extension-service', pattern: invalid ? '$missing-pattern' : '$extension-service-pattern', background: { beginsPattern: '^BUILD$', endsPattern: '^READY$' } }],
		},
	});
	using service = new AppServerExtensionService({ api: { _serviceBrand: undefined, list: async () => ({ generation, extensions: present ? [manifest()] : [], diagnostics: [] }), resources: new ExtensionResourceLoaderService(async () => { throw new Error('Matcher declarations have no resources'); }) }, }, createEmptyTestLanguagePacks(), adapters);
	await service.start();
	using markers = new MarkerService();
	using collector = new WatchingProblemCollector(parseProblemMatchers(['$extension-service-matcher']), URI.file('/workspace'), markers, 'extension-service', () => false);
	collector.accept(new TextEncoder().encode('BUILD\napp.ts:1:2 extension issue\nREADY\n'));
	assert.equal(collector.isReady, true);
	assert.equal(markers.read()[0].message, 'extension issue');
	invalid = true;
	generation++;
	await assert.rejects(service.reload(), /Unknown problem pattern '\$missing-pattern'/);
	assert.equal(service.currentCatalog.generation, 1);
	assert.equal(parseProblemMatchers(['$extension-service-matcher'])[0].owner, 'extension-service');
	invalid = false;
	present = false;
	generation++;
	await service.reload();
	assert.throws(() => parseProblemMatchers(['$extension-service-matcher']), /Unknown problem matcher/);
	present = true;
	generation++;
	await service.reload();
	service.dispose();
	assert.throws(() => parseProblemMatchers(['$extension-service-matcher']), /Unknown problem matcher/);
});

for (const [targetPlatform, extensionLocation, selected, expectedProgram] of [
	['linux-x64', 'file:///installed/extension', 'linux', '/installed/extension/linux-adapter.js'],
	['darwin-arm64', 'file:///installed/extension', 'osx', '/installed/extension/osx-adapter.js'],
	['win32-ia32', 'file:///C:/installed/extension', 'winx86', 'C:\\installed\\extension\\winx86-adapter.js'],
	['win32-x64', 'file://server/share/extension', 'windows', '\\\\server\\share\\extension\\windows-adapter.js'],
] as const) {
	test(`standard declarative Debug executable uses package paths and the ${targetPlatform} execution host`, async () => {
		const declaration = {
			type: 'standard', runtime: 'runtime-command', runtimeArgs: ['--runtime', '', '$HOME'], program: 'base-adapter.js', args: ['base'],
			linux: { program: 'linux-adapter.js', args: ['linux', '', '$HOME'] },
			osx: { program: 'osx-adapter.js', args: ['osx', '', '$HOME'] },
			windows: { program: 'windows-adapter.js', args: ['windows', '', '$HOME'] },
			winx86: { program: 'winx86-adapter.js', args: ['winx86', '', '$HOME'] },
		};
		const manifestJson = JSON.stringify({ name: 'demo', publisher: 'ash', version: '1.0.0', contributes: { debuggers: [declaration] } });
		let present = true;
		let generation = 1;
		using service = new AppServerExtensionService({
			api: { _serviceBrand: undefined, list: async () => normalizeExtensionCatalog({ generation, extensions: present ? [{ ...descriptor, extensionLocation, targetPlatform, manifestJson, manifestSha256: digestText(manifestJson) }] : [], diagnostics: [] }), resources: new ExtensionResourceLoaderService(async () => { throw Error('Debugger metadata must not read a resource'); }) },

		}, createEmptyTestLanguagePacks(), adapters);
		await service.reload();
		assert.deepEqual(adapters.get('standard')?.createDebugAdapter?.(), {
			program: 'runtime-command', arguments: ['--runtime', '', '$HOME', expectedProgram, selected, '', '$HOME'],
		});
		assert.equal(service.debugAdapters.get('standard')?.label, 'standard');
		present = false;
		generation++;
		await service.reload();
		assert.equal(adapters.get('standard'), undefined);
	});
}

test('relative Debug runtime paths use the installed package and missing host facts are localized', () => {
	using localization = toDisposable(resetNlsResolver);
	initializeTestLocalization('zh-CN');
	const declaration = { type: 'standard', program: './adapter.js', runtime: './bin/runtime', runtimeArgs: ['-r'], args: [''] };
	const manifestJson = JSON.stringify({ name: 'demo', publisher: 'ash', version: '1.0.0', contributes: { debuggers: [declaration] } });
	const manifest = parseExtensionManifest(manifestJson, { ...descriptor, extensionLocation: 'file:///installed/extension', targetPlatform: 'linux-x64' });
	assert.deepEqual(manifest.contributes.debuggers, [{ type: 'standard', label: 'standard', program: '/installed/extension/bin/runtime', arguments: ['-r', '/installed/extension/adapter.js', ''] }]);
	assert.throws(() => parseExtensionManifest(manifestJson, descriptor), /无法获取调试适配器“standard”的安装位置/);
	const platformManifest = JSON.stringify({ name: 'demo', publisher: 'ash', version: '1.0.0', contributes: { debuggers: [{ type: 'standard', linux: { program: 'adapter' } }] } });
	assert.throws(() => parseExtensionManifest(platformManifest, descriptor), /无法获取调试适配器“standard”的执行平台/);
});

test('catalog refresh preserves an unchanged declarative Debug owner and retires a changed package', async () => {
	let generation = 1;
	let entry = descriptor;
	let present = true;
	using service = new AppServerExtensionService({ api: { _serviceBrand: undefined, list: async () => ({ generation, extensions: present ? [entry] : [], diagnostics: [] }), resources: new ExtensionResourceLoaderService(async () => new TextEncoder().encode('{"scopeName":"source.demo","patterns":[]}')) }, }, createEmptyTestLanguagePacks(), adapters);
	await service.start();
	const original = adapters.get('demo');
	assert.ok(original);
	generation++;
	await service.reload();
	assert.equal(adapters.get('demo'), original, 'scan revision changes do not revoke an unchanged package');
	entry = { ...descriptor, packageSha256: `sha256:${'c'.repeat(64)}` };
	generation++;
	await service.reload();
	assert.notEqual(adapters.get('demo'), original, 'changed package content retires the executable owner');
	present = false;
	generation++;
	await service.reload();
	assert.equal(adapters.get('demo'), undefined);
});

test('window package support filters disabled declarations without changing shared profile enablement', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	try {
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'window-package-support', flushInterval: 0 });
		using enablement = new GlobalExtensionEnablementService(storage);
		const agentOnly = { ...descriptor, id: 'ash.agent-only', name: 'agent-only', sourceKind: 'registry' as const };
		const catalog = { generation: 7, diagnostics: [], extensions: [descriptor, agentOnly] };
		const packages: IExtensionApi = {
			_serviceBrand: undefined,
			list: async () => catalog,
			resources: new ExtensionResourceLoaderService(async () => { throw new Error('No resource should load'); }),
		};
		const ide = withEnabledBuiltInExtensions(packages, enablement, undefined, extension => extension.id !== agentOnly.id);
		const agents = withEnabledBuiltInExtensions(packages, enablement);
		for (const includeDisabled of [false, true]) {
			assert.deepEqual((await ide.list('cached', { includeDisabled })).extensions, [descriptor]);
			assert.deepEqual((await agents.list('cached', { includeDisabled })).extensions, [descriptor, agentOnly]);
		}
		assert.deepEqual(enablement.getDisabledExtensions(), []);
		assert.deepEqual(catalog.extensions, [descriptor, agentOnly], 'window projections must not mutate the shared catalog');
	} finally {
		dom.window.close();
	}
});

test('profile disablement retires declarative settings and welcome content without a catalog mutation', async () => {
	const dom = new JSDOM('', { url: 'https://ash.test' });
	try {
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'test', flushInterval: 0 });
		using enablement = new GlobalExtensionEnablementService(storage);
		const entry = descriptorWithManifest({
			name: 'demo', publisher: 'ash', version: '1.0.0', contributes: {
				configuration: { title: 'Provider', properties: { 'test.enablement.option': { type: 'boolean', default: false } } },
				viewsWelcome: [{ view: 'test.enablement.scm', contents: 'Enablement welcome' }],
			}
		});
		const api = withEnabledBuiltInExtensions({ _serviceBrand: undefined, list: async () => ({ generation: 1, diagnostics: [], extensions: [entry] }), resources: new ExtensionResourceLoaderService(async () => { throw new Error('No contribution resource'); }) }, enablement);
		using service = new AppServerExtensionService({ api, }, createEmptyTestLanguagePacks(), adapters);
		const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		await service.start();
		assert.ok(registry.getConfiguration('test.enablement.option'));
		assert.deepEqual(ViewsRegistry.getViewWelcomeContent('test.enablement.scm').map(value => value.content), ['Enablement welcome']);
		await enablement.disableExtension({ id: entry.id });
		await service.reload();
		assert.equal(service.currentCatalog.extensions.length, 0);
		assert.equal(registry.getConfiguration('test.enablement.option'), undefined);
		assert.deepEqual(ViewsRegistry.getViewWelcomeContent('test.enablement.scm'), []);
		await enablement.enableExtension({ id: entry.id });
		await service.reload();
		assert.deepEqual(service.currentCatalog.extensions.map(value => value.id), [entry.id]);
		assert.ok(registry.getConfiguration('test.enablement.option'));
	} finally { dom.window.close(); }
});

test('speech provider declarations remain bounded immutable metadata in the original manifest owner', () => {
	const manifest = parseExtensionManifest(JSON.stringify({ name: 'demo', publisher: 'ash', version: '1.0.0', contributes: { speechProviders: [{ name: 'acme.speech', description: 'Recognition' }] } }), descriptor);
	assert.deepEqual(manifest.contributes.speechProviders, [{ name: 'acme.speech', description: 'Recognition' }]);
	assert.equal(Object.isFrozen(manifest.contributes.speechProviders[0]), true);
	for (const providers of [[{ name: '' }], [{ name: 'a', model: 'untrusted' }], [{ name: 'same' }, { name: 'same' }], [{ name: 'a', description: 1 }]]) {
		assert.throws(() => parseExtensionManifest(JSON.stringify({ name: 'demo', publisher: 'ash', version: '1.0.0', contributes: { speechProviders: providers } }), descriptor), /Invalid speech provider contribution/);
	}
});

test('built-in language associations agree with ash-language on the shared conformance corpus', async () => {
	using languages = new LanguageService();
	for (const directory of (await readdir('extensions')).sort()) {
		let raw;
		try { raw = JSON.parse(await readFile(`extensions/${directory}/package.json`, 'utf8')); }
		catch (error) { if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) continue; throw error; }
		if (!raw.contributes?.languages) continue;
		// Use the product manifest boundary, including normalization of case-variant suffixes.
		const descriptor = { id: `${raw.publisher}.${raw.name}`, name: raw.name, publisher: raw.publisher, version: raw.version };
		const manifest = parseExtensionManifest(JSON.stringify({ name: raw.name, publisher: raw.publisher, version: raw.version, contributes: { languages: raw.contributes.languages } }), descriptor);
		for (const language of manifest.contributes.languages) {
			languages.registerLanguage({ id: language.id, aliases: language.aliases, extensions: language.extensions, filenames: language.filenames, filenamePatterns: language.filenamePatterns, mimetypes: language.mimetypes, firstLine: language.firstLine });
		}
	}
	const cases: { path: string; firstLine?: string; language: string; }[] = JSON.parse(await readFile('test/fixtures/languages/associations.json', 'utf8'));
	assert.equal(languages.getLanguageName('json'), 'JSON');
	assert.equal(languages.getLanguageName('jsonc'), 'JSON with Comments');
	assert.equal(languages.getLanguageIdByLanguageName('JSON with Comments'), 'jsonc');
	for (const entry of cases) {
		const path = entry.path.startsWith('/') || /^[a-z]:/i.test(entry.path) ? entry.path : `/repo/${entry.path}`;
		assert.equal(languages.resolveLanguageId({ resource: URI.file(path), firstLine: entry.firstLine }) ?? 'plaintext', entry.language, entry.path);
	}
});

test('common project language packages register resources and localize English and Chinese labels', async () => {
	using localization = toDisposable(resetNlsResolver);
	const packages = ['bat', 'cpp', 'csharp', 'java', 'powershell', 'docker', 'make', 'dotenv', 'lua', 'ruby', 'php', 'swift', 'dart', 'log', 'json', 'r', 'julia', 'clojure', 'groovy', 'coffeescript', 'perl'];
	const extensions = await Promise.all(packages.map(async directory => {
		const manifestJson = await readFile(`extensions/${directory}/package.json`, 'utf8');
		const manifest = JSON.parse(manifestJson);
		return { ...descriptor, id: `${manifest.publisher}.${manifest.name}`, name: manifest.name, publisher: manifest.publisher, version: manifest.version, manifestJson, manifestSha256: digestText(manifestJson) };
	}));
	for (const locale of ['en', 'zh-CN']) {
		initializeTestLocalization(locale);
		const api: IExtensionApi = {
			_serviceBrand: undefined,
			list: async () => ({ generation: 1, extensions, diagnostics: [] }),
			resources: new ExtensionResourceLoaderService(request => readFile(`extensions/${request.extensionId.slice('ash.'.length)}/${request.path}`)),
		};
		using languageService = new LanguageService();
		using languages = new LanguageFeaturesService();
		const languagePacks = createEmptyTestLanguagePacks();
		using service = new AppServerExtensionService({ api, languageService, languageConfigurationService: languages.languageConfigurationService }, languagePacks, adapters);
		using snippets = new SnippetsService(service);
		await service.start();
		assert.equal(service.currentCatalog.extensions.length, packages.length);
		const labels = new MainThreadLocalization(languagePacks, api);
		for (const extension of extensions) {
			const manifest = JSON.parse(await labels.localizeManifest(extension.id, extension.manifestJson, 1));
			if (extension.name === 'json') {
				assert.deepEqual(manifest.contributes.languages.find((language: { id: string; }) => language.id === 'snippets').aliases, [locale === 'en' ? 'Code Snippets' : '代码片段', 'snippets']);
			} else {
				assert.match(manifest.displayName, locale === 'en' ? /(?:Language|File) Support$/ : /(?:语言|文件)支持$/);
			}
		}
	}
});

test('custom editor declarations accept MIME-only channel resources and reject empty selectors', () => {
	const parse = (selector: unknown) => parseExtensionManifest(JSON.stringify({
		name: 'demo', publisher: 'ash', version: '1.0.0',
		contributes: { customEditors: [{ viewType: 'test.notes', displayName: 'Notes', selector: [selector] }] },
	}), descriptor);
	assert.deepEqual(parse({ mimeType: 'application/vnd.example.notes+json' }).contributes.customEditors[0]!.selector, [{ mimeType: 'application/vnd.example.notes+json' }]);
	assert.throws(() => parse({}), /filename pattern or MIME type/);
});

test('Plugin executable binding survives catalog projection and refresh without replacing the resource digest', async () => {
	const packageDigest = `sha256:${'c'.repeat(64)}`;
	let runtimeBinding = { runtimeId: 'acme/terminal-pairing-producer:producer', packageDigest };
	const manifestJson = JSON.stringify({ publisher: 'ash', name: 'demo', version: '1.0.0' });
	using service = new AppServerExtensionService({
		api: {
			_serviceBrand: undefined,
			list: async () => normalizeExtensionCatalog({ generation: 1, diagnostics: [], extensions: [{ ...descriptor, sourceKind: 'plugin', manifestJson, manifestSha256: digestText(manifestJson), runtimeBinding }] }),
			resources: new ExtensionResourceLoaderService(async () => { throw new Error('No contribution resources'); }),
		}
	}, createEmptyTestLanguagePacks(), adapters);
	await service.start();
	assert.deepEqual(service.currentCatalog.extensions[0].runtimeBinding, runtimeBinding);
	assert.equal(service.currentCatalog.extensions[0].packageSha256, descriptor.packageSha256);
	assert.ok(Object.isFrozen(service.currentCatalog.extensions[0].runtimeBinding));
	// A source authority change must publish even if the declarative package and
	// snapshot generation remain identical.
	runtimeBinding = { ...runtimeBinding, packageDigest: `sha256:${'d'.repeat(64)}` };
	await service.reload();
	assert.deepEqual(service.currentCatalog.extensions[0].runtimeBinding, runtimeBinding);
	assert.equal(service.currentCatalog.extensions[0].packageSha256, descriptor.packageSha256);
});

test('catalog boundary rejects malformed or non-Plugin executable bindings', () => {
	const valid = { runtimeId: 'acme/terminal-pairing-producer:producer', packageDigest: `sha256:${'c'.repeat(64)}` };
	const catalog = (runtimeBinding: unknown, sourceKind = 'plugin') => ({ generation: 1, diagnostics: [], extensions: [{ ...descriptor, sourceKind, runtimeBinding }] });
	for (const binding of [null, {}, { ...valid, unknown: true }, { ...valid, runtimeId: '' }, { ...valid, runtimeId: 'x'.repeat(257) }, { ...valid, runtimeId: 'acme\nproducer' }, { ...valid, packageDigest: 'sha256:invalid' }]) {
		assert.throws(() => normalizeExtensionCatalog(catalog(binding)), TypeError);
	}
	for (const sourceKind of ['builtIn', 'user', 'registry']) {
		assert.throws(() => normalizeExtensionCatalog(catalog(valid, sourceKind)), /Plugin source/);
	}
	assert.deepEqual(normalizeExtensionCatalog(catalog(valid)).extensions[0].runtimeBinding, valid);
});
