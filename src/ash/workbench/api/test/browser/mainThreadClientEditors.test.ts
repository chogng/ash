import type { IExtensionService } from '../../../services/extensions/common/extensionService.js';
import type { DocumentEditorConfiguration } from '../../../services/documentEditor/browser/documentEditorProfile.js';
import { type IDisposable } from '../../../../base/common/lifecycle.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'mocha';
import { URI } from '../../../../base/common/uri.js';
import { IExtensionHostApi, type ExtensionHostRuntime, type JsonValue } from '../../../../platform/extensions/common/extensionHostApi.js';
import { IExtensionApi, type ExtensionDescriptor } from '../../../../platform/extensions/common/extensionApi.js';
import { EditorPanes } from '../../../browser/editor.js';
import { DocumentTypes } from '../../../services/documentEditor/common/documentTypes.js';
import { type ExtensionEditorModuleLoader } from '../../../services/extensions/browser/extensionEditor.js';
import { ResourceEditorNotifications } from '../../../services/extensions/browser/resourceEditorNotifications.js';
import { TestNotificationService } from '../../../services/notification/test/common/testNotificationService.js';
import { MainThreadClientEditors } from '../../browser/mainThreadClientEditors.js';

const sampleProfile = { create: () => ({} as DocumentEditorConfiguration) };
const owner = { id: 'ash.sample', name: 'sample', publisher: 'ash', version: '1.0.0', sourceKind: 'builtIn', packageSha256: 'a'.repeat(64) } as ExtensionDescriptor;
const declaration: { readonly [key: string]: JsonValue; } = {
	version: 1, clientModule: 'dist/editor.js', clientDigest: `sha256:${'a'.repeat(64)}`, editors: [{
		editorId: 'stanza.editor.document', displayName: 'Sample Document', selectors: ['*.ash-sample', '*.note'],
		documentType: 'sample', contentType: 'application/vnd.ash.sample-document+json',
	}],
};
const runtime: ExtensionHostRuntime = {
	id: owner.id, version: owner.version, packageDigest: `sha256:${'a'.repeat(64)}`, runtimeApiVersion: 1,
	activationGeneration: 1, incarnation: 1, lifecycle: 'ready', failure: undefined, stderr: '', outputEvents: [],
	registrations: [{ kind: 'dataChannel', channelId: 'editor.client.v1', registrationId: 'editor.client.v1' }],
};

let fileEditors: IDisposable;
beforeEach(() => { fileEditors = DocumentTypes.enableFileEditors(); });
afterEach(() => fileEditors.dispose());

test('a host without document file authoring keeps MIME-only documents available', async () => {
	fileEditors.dispose();
	const notes = {
		editorId: 'example.notes', displayName: 'Example notes', selectors: [],
		documentType: 'example.notes', contentType: 'application/vnd.example.notes+json',
	};
	const api = { invoke: async () => ({ ...declaration, editors: [...declaration.editors as JsonValue[], notes] }) } as unknown as IExtensionHostApi;
	const packages = { list: async () => ({ generation: 1, extensions: [owner], diagnostics: [] }) } as unknown as IExtensionApi;
	using bridge = new MainThreadClientEditors(30_000, async () => { throw new Error('must not load'); }, api, packages, emptyEditorDeclarations);
	await bridge.update({ generation: 1, extensions: [runtime] });
	assert.equal(EditorPanes.getEditorPanesForInput({ resource: URI.file('/paper.note') }).length, 0);
	assert.equal(EditorPanes.getEditorPane({ resource: URI.parse('untitled:/example/notes'), contentType: notes.contentType })?.id, notes.editorId);
});

test('retired and late capability responses never restore editor registrations', async () => {
	let finish!: (value: JsonValue) => void;
	let started!: () => void;
	const requested = new Promise<void>(resolve => { started = resolve; });
	const api = { invoke: () => { started(); return new Promise<JsonValue>(resolve => { finish = resolve; }); } } as unknown as IExtensionHostApi;
	const packages = { list: async () => ({ generation: 1, extensions: [owner], diagnostics: [] }) } as unknown as IExtensionApi;
	using bridge = new MainThreadClientEditors(30_000, async () => { throw new Error('must not load'); }, api, packages, emptyEditorDeclarations);
	const pending = bridge.update({ generation: 1, extensions: [runtime] });
	await requested;
	bridge.clear();
	finish(declaration);
	await pending;
	assert.equal(EditorPanes.getEditorPane({ resource: URI.file('/late.note') }), undefined);
	await bridge.update({ generation: 3, extensions: [] });
	await bridge.update({ generation: 2, extensions: [runtime] });
	assert.equal(EditorPanes.getEditorPane({ resource: URI.file('/late.note') }), undefined);

});

test('invalid or unadmitted client declarations fail without partial registrations', async () => {
	let value: JsonValue = declaration;
	let entries = [owner];
	const api = { invoke: async () => value } as unknown as IExtensionHostApi;
	const packages = { list: async () => ({ generation: 1, extensions: entries, diagnostics: [] }) } as unknown as IExtensionApi;
	let generation = 1;
	for (const invalid of [
		{ ...declaration, version: 2 },
		{ ...declaration, clientModule: '../other/editor.ts' },
		{ ...declaration, editors: [{ ...(declaration as any).editors[0] }, { editorId: 'invalid' }] },
	]) {
		value = invalid;
		using bridge = new MainThreadClientEditors(30_000, async () => { throw new Error('must not load'); }, api, packages, emptyEditorDeclarations);
		await assert.rejects(bridge.update({ generation: generation++, extensions: [runtime] }));
		assert.equal(DocumentTypes.find({ resource: URI.file('/invalid.note') }), undefined);
	}
	value = declaration;
	entries = [{ ...owner, sourceKind: 'user' }];
	using bridge = new MainThreadClientEditors(30_000, async () => { throw new Error('must not load'); }, api, packages, emptyEditorDeclarations);
	await assert.rejects(bridge.update({ generation, extensions: [runtime] }), /unavailable/);
	entries = [owner];
	await bridge.update({ generation: generation + 1, extensions: [runtime] });
	assert.equal(DocumentTypes.find({ resource: URI.file('/retry.note') })?.id, 'sample');

});


test('retiring the connection while the catalog is loading cannot create a new editor scope', async () => {
	let resolve!: (value: unknown) => void;
	let invoked = false;
	const catalog = new Promise(resolveCatalog => { resolve = resolveCatalog; });
	using bridge = new MainThreadClientEditors(30_000, async () => { throw new Error('must not load'); }, {
		invoke: async () => { invoked = true; return declaration; },
	} as unknown as IExtensionHostApi, { list: () => catalog } as unknown as IExtensionApi, emptyEditorDeclarations);
	const pending = bridge.update({ generation: 1, extensions: [runtime] });
	bridge.clear();
	resolve({ generation: 1, extensions: [owner], diagnostics: [] });
	await pending;
	assert.equal(invoked, false);
	assert.equal(EditorPanes.getEditorPane({ resource: URI.file('/late-catalog.note') }), undefined);
});

test('verified installed packages bind editor scopes to exact admitted runtime and package bytes', async () => {
	let entries: ExtensionDescriptor[] = [{
		...owner,
		sourceKind: 'registry',
		manifestSha256: `sha256:${'b'.repeat(64)}`,
		packageSha256: runtime.packageDigest,
		rendererClient: {
			runtimeId: 'marketplace:verified-sample:editor-extension:editor', apiVersion: 1,
			entry: 'dist/editor.js', digest: `sha256:${'c'.repeat(64)}`,
			style: 'dist/editor.css', styleDigest: `sha256:${'d'.repeat(64)}`,
			sourceDigest: declaration.clientDigest as string,
		},
	}];
	const admittedRuntime = { ...runtime, id: entries[0].rendererClient!.runtimeId };
	let loads = 0;
	let providerSignal: AbortSignal | undefined;
	const packages = { list: async () => ({ generation: 7, extensions: entries, diagnostics: [] }) } as unknown as IExtensionApi;
	using bridge = new MainThreadClientEditors(30_000, async request => {
		loads++;
		assert.strictEqual(request.package, entries[0]);
		assert.equal(request.generation, 7);
		assert.equal(request.entry, 'dist/editor.js');
		providerSignal = request.signal;
		return {
			packageId: owner.id, packageVersion: owner.version,
			getEditorProfile: () => ({ ...sampleProfile, id: 'sample', contentType: 'application/vnd.ash.sample-document+json' }),
		};
	}, { invoke: async () => declaration } as unknown as IExtensionHostApi, packages, emptyEditorDeclarations);
	await bridge.update({ generation: 1, extensions: [admittedRuntime] });
	const input = { resource: URI.file('/installed.note') };
	const descriptor = EditorPanes.getEditorPane(input)!;
	assert.ok(descriptor);
	await descriptor.resolveDocumentProfile!();
	await descriptor.resolveDocumentProfile!();
	assert.equal(loads, 1, 'one capability shares one verified module across its document profiles');
	entries = [{ ...entries[0], packageSha256: `sha256:${'e'.repeat(64)}` }];
	await assert.rejects(descriptor.resolveDocumentProfile!(), /retired/);
	await assert.rejects(bridge.update({ generation: 2, extensions: [admittedRuntime] }), /unavailable/);
	assert.equal(providerSignal?.aborted, true);
	assert.equal(EditorPanes.getEditorPane(input), undefined);
});

test('a publisher name or runtime identity cannot grant installed renderer execution', async () => {
	let invoked = false;
	using bridge = new MainThreadClientEditors(30_000, async () => { throw new Error('must not load'); }, {
		invoke: async () => { invoked = true; return declaration; },
	} as unknown as IExtensionHostApi, {
		list: async () => ({ generation: 1, extensions: [{ ...owner, sourceKind: 'registry', publisher: 'ash', packageSha256: runtime.packageDigest }], diagnostics: [] }),
	} as unknown as IExtensionApi, emptyEditorDeclarations);
	await assert.rejects(bridge.update({ generation: 1, extensions: [runtime] }), /unavailable/);
	assert.equal(invoked, false);
});

test('temporary client resource failures can retry within the same live capability', async () => {
	let attempts = 0;
	using bridge = new MainThreadClientEditors(30_000, async () => {
		if (++attempts === 1) throw new Error('Temporary resource read failure');
		return {
			packageId: owner.id,
			packageVersion: owner.version,
			getEditorProfile: () => ({
				...sampleProfile,
				id: 'sample',
				contentType: 'application/vnd.ash.sample-document+json'
			})
		};
	}, { invoke: async () => declaration } as unknown as IExtensionHostApi, {
		list: async () => ({ generation: 1, extensions: [owner], diagnostics: [] }),
	} as unknown as IExtensionApi, emptyEditorDeclarations);
	await bridge.update({ generation: 1, extensions: [runtime] });
	const descriptor = EditorPanes.getEditorPane({ resource: URI.file('/retry-resources.note') })!;
	await assert.rejects(descriptor.resolveDocumentProfile!(), /Temporary resource read failure/);
	assert.equal((await descriptor.resolveDocumentProfile!()).id, 'sample');
	await descriptor.resolveDocumentProfile!();
	assert.equal(attempts, 2);
});

test('fleets without editor channels only query the catalog including disabled packages', async () => {
	const reads: boolean[] = [];
	using bridge = new MainThreadClientEditors(30_000, async () => { throw new Error('must not load'); }, {} as IExtensionHostApi, {
		list: async (_mode: string, options?: { includeDisabled?: boolean; }) => {
			reads.push(!!options?.includeDisabled);
			return { generation: 1, extensions: [], diagnostics: [] };
		},
	} as unknown as IExtensionApi, emptyEditorDeclarations);
	await bridge.update({ generation: 1, extensions: [{ ...runtime, registrations: [] }] });
	assert.deepEqual(reads, [true]);
	await bridge.update({ generation: 2, extensions: [runtime] });
	assert.deepEqual(reads, [true, true, false]);
});

test('disabled installed declarations protect document routing and uninstall removes their reservation', async () => {
	const manifestJson = JSON.stringify({
		name: 'sample', publisher: 'ash', version: '1.0.0', ashRuntime: { kind: 'rust' },
		contributes: { customEditors: [{ viewType: 'stanza.editor.document', displayName: 'Sample', priority: 'default', selector: [{ filenamePattern: '*.ash-protected', mimeType: 'application/vnd.ash.sample-document+json' }] }] },
	});
	let entries = [{ ...owner, sourceKind: 'registry', manifestJson, manifestSha256: `sha256:${'a'.repeat(64)}` }];
	using bridge = new MainThreadClientEditors(30_000, async () => { throw new Error('must not load'); }, {} as IExtensionHostApi, {
		list: async () => ({ generation: 1, extensions: entries, diagnostics: [] }),
	} as unknown as IExtensionApi, emptyEditorDeclarations);
	const input = { resource: URI.file('/disabled.ash-protected') };
	await bridge.update({ generation: 1, extensions: [] });
	assert.equal(DocumentTypes.requiresProvider(input), true);
	assert.equal(DocumentTypes.find(input), undefined);
	entries = [];
	await bridge.update({ generation: 2, extensions: [] });
	assert.equal(DocumentTypes.requiresProvider(input), false);
});

test('package artifact capabilities validate targets and cancel conversion when the provider retires', async () => {
	const api = { invoke: async () => declaration } as unknown as IExtensionHostApi;
	const packages = { list: async () => ({ generation: 1, extensions: [owner], diagnostics: [] }) } as unknown as IExtensionApi;
	let invalid = true, started!: () => void;
	const entered = new Promise<void>(resolve => { started = resolve; });
	const load: ExtensionEditorModuleLoader = async () => ({
		packageId: owner.id, packageVersion: owner.version, getEditorProfile: () => ({
			...sampleProfile, id: 'sample', contentType: 'application/vnd.ash.sample-document+json',
			create: () => ({
				...sampleProfile.create(), artifactFormats: [{ id: 'test', label: 'Test', extension: invalid ? '../escape' : 'test', mimeType: 'application/test', canImport: true }], importBinary: async (_bytes, _format, _owner, signal) => {
					started(); await new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
					throw new Error('must cancel');
				}
			}),
		})
	});
	using bridge = new MainThreadClientEditors(30_000, load, api, packages, emptyEditorDeclarations);
	await bridge.update({ generation: 1, extensions: [runtime] });
	const profile = await EditorPanes.getEditorPane({ resource: URI.file('/paper.note') })!.resolveDocumentProfile!();
	assert.throws(() => profile.create(), /Invalid document artifact format/);
	invalid = false;
	const conversion = profile.create().importBinary!(new Uint8Array(), 'test', {} as Document, new AbortController().signal);
	const outcome = assert.rejects(conversion, /abort/i);
	await entered; bridge.clear(); await outcome;
	assert.throws(() => profile.create(), /abort/i);
});

test('resource editors validate manifest scope, reserve binary resources and retire without loading a fallback', async () => {
	const manifest = {
		name: 'resource-reader', publisher: 'ash', version: '1.0.0', engines: { ash: '*' },
		ashRuntime: { kind: 'rust', entrypoint: 'ash-resource-reader' },
		contributes: { customEditors: [{ viewType: 'test.resourceReader', displayName: 'PDF Reader', priority: 'default', selector: [{ filenamePattern: '*.pdf', mimeType: 'application/pdf' }] }] },
	};
	const installed = { ...owner, id: 'ash.resource-reader', name: 'resource-reader', manifestJson: JSON.stringify(manifest) };
	const resourceRuntime = { ...runtime, id: installed.id, registrations: [{ kind: 'dataChannel' as const, registrationId: 'editor.resource.v1', channelId: 'editor.resource.v1' }] };
	const editor = { editorId: 'test.resourceReader', displayName: 'PDF Reader', selectors: ['*.pdf'], contentType: 'application/pdf' };
	let value: JsonValue = { ...declaration, editors: [editor] };
	const packages = { list: async () => ({ generation: 1, extensions: [installed], diagnostics: [] }) } as unknown as IExtensionApi;
	using bridge = new MainThreadClientEditors(30_000, async () => { throw new Error('no static implementation'); }, { invoke: async () => value } as unknown as IExtensionHostApi, packages, emptyEditorDeclarations);
	let generation = 1;
	for (const invalid of [{ ...editor, selectors: ['*.txt'] }, { ...editor, contentType: 'text/plain' }, { ...editor, documentType: 'pdf' }]) {
		value = { ...declaration, editors: [invalid] };
		await assert.rejects(bridge.update({ generation: generation++, extensions: [resourceRuntime] }));
		assert.equal(EditorPanes.getEditorPanesForInput({ resource: URI.file('/scope.pdf') }).length, 0);
	}
	value = { ...declaration, editors: [editor] };
	await bridge.update({ generation: generation++, extensions: [resourceRuntime] });
	const input = { resource: URI.file('/scope.PDF') };
	const descriptor = EditorPanes.getEditorPane(input)!;
	assert.equal(descriptor.resourceEditor, true);
	assert.equal(descriptor.documentType, undefined);
	assert.equal(EditorPanes.getEditorPane({ resource: URI.file('/scope.bin'), contentType: 'Application/PDF; charset=binary' }), descriptor);
	await assert.rejects(async () => descriptor.create({ input, instantiationService: {} as IInstantiationService }), /no static implementation/);
	await bridge.update({ generation: generation++, extensions: [] });
	assert.throws(() => EditorPanes.getEditorPane(input), /unavailable/);
	await assert.rejects(async () => descriptor.create({ input }), /abort/i);
});

const emptyEditorDeclarations = { getExtensionPointContributions: () => [] } as unknown as IExtensionService;

test('resource editor notification callbacks reject non-text and stop on provider retirement', () => {
	using services = new InstantiationService();
	using notifications = new TestNotificationService();
	services.registerInstance(INotificationService, notifications);
	const provider = new AbortController();
	const reporter = services.createInstance(ResourceEditorNotifications, provider.signal);
	assert.throws(() => reporter.error(['Unexpected'] as unknown as string), TypeError);
	reporter.error('PDF render failed');
	provider.abort();
	reporter.error('Late error');
	assert.deepEqual(notifications.model.getNotifications().map(item => item.message), ['PDF render failed']);
});

test('a sibling window resource runtime does not register, invoke or load without a local package', async () => {
	const requests: string[] = [];
	using bridge = new MainThreadClientEditors(30_000, async () => {
		requests.push('load');
		throw new Error('An unsupported window must not load the client');
	}, {
		invoke: async () => { requests.push('invoke'); throw new Error('An unsupported window must not invoke the client'); },
	} as unknown as IExtensionHostApi, {
		list: async () => ({ generation: 1, extensions: [], diagnostics: [] }),
	} as unknown as IExtensionApi, emptyEditorDeclarations);
	const resourceRuntime = {
		...runtime, id: 'marketplace:resource-reader:editor',
		registrations: [{ kind: 'dataChannel' as const, registrationId: 'editor.resource.v1', channelId: 'editor.resource.v1' }],
	};
	await bridge.update({ generation: 1, extensions: [resourceRuntime] });
	assert.deepEqual(requests, []);
	const input = { resource: URI.file('/sibling-window.pdf'), contentType: 'application/pdf' };
	assert.deepEqual(EditorPanes.getEditorPanesForInput(input), []);
	assert.equal(DocumentTypes.requiresProvider(input), false);
});

test('an installed document editor declares restore and creation routes before starting its runtime', async () => {
	const installed = {
		...owner, sourceKind: 'registry' as const, packageSha256: runtime.packageDigest, manifestSha256: `sha256:${'b'.repeat(64)}`,
		rendererClient: { runtimeId: 'marketplace:lazy-sample:editor', apiVersion: 1 as const, entry: 'dist/editor.js', digest: `sha256:${'c'.repeat(64)}`, style: 'dist/editor.css', styleDigest: `sha256:${'d'.repeat(64)}`, sourceDigest: declaration.clientDigest as string },
		manifestJson: JSON.stringify({ name: 'sample', publisher: 'ash', version: '1.0.0', engines: { ash: '*' }, ashRuntime: { kind: 'rust' }, contributes: { customEditors: [{ viewType: 'stanza.editor.document', displayName: 'Sample Document', priority: 'default', documentType: 'sample', selector: [{ filenamePattern: '*.note', mimeType: 'application/vnd.ash.sample-document+json' }] }] } }),
	};
	const ready = { ...runtime, id: installed.rendererClient.runtimeId };
	const dormant = { ...ready, lifecycle: 'dormant' as const, incarnation: undefined, registrations: [], activation: { events: ['onDemand:dataChannel'], commands: [] } };
	let starts = 0, reads = 0, loads = 0;
	const packages = { list: async () => ({ generation: 1, extensions: [installed], diagnostics: [] }) } as unknown as IExtensionApi;
	const api = {
		activateByEvent: async (request: Parameters<IExtensionHostApi['activateByEvent']>[0]) => {
			starts++;
			assert.deepEqual(request.event, { type: 'capability', capability: 'dataChannel' });
			await bridge.update({ generation: 1, extensions: [{ ...dormant, lifecycle: 'starting' }] });
			assert.equal(EditorPanes.getEditorPane({ resource: URI.file('/restored.note') })?.id, 'stanza.editor.document');
			return { generation: 2, extensions: [ready] };
		},
		invoke: async () => { reads++; return declaration; },
	} as unknown as IExtensionHostApi;
	const extensions = { getExtensionPointContributions: () => [{ description: { id: installed.id }, value: [{ viewType: 'stanza.editor.document', displayName: 'Sample Document', priority: 'default', documentType: 'sample', selector: [{ filenamePattern: '*.note', mimeType: 'application/vnd.ash.sample-document+json' }] }] }] } as unknown as IExtensionService;
	using bridge = new MainThreadClientEditors(30_000, async () => {
		loads++;
		return {
			packageId: owner.id,
			packageVersion: owner.version,
			getEditorProfile: () => ({
				...sampleProfile,
				id: 'sample',
				contentType: 'application/vnd.ash.sample-document+json'
			})
		};
	}, api, packages, extensions);
	await bridge.update({ generation: 1, extensions: [dormant] });
	const input = { resource: URI.file('/restored.note') };
	const pending = EditorPanes.getEditorPane(input)!;
	assert.equal(pending.id, 'stanza.editor.document');
	assert.equal(DocumentTypes.find(input)?.id, 'sample');
	assert.deepEqual([starts, reads, loads], [0, 0, 0]);
	const profile = await pending.resolveDocumentProfile!();
	assert.equal(profile.id, 'sample');
	assert.deepEqual([starts, reads, loads], [1, 1, 1]);
	assert.notStrictEqual(EditorPanes.getEditorPane(input), pending);
	await EditorPanes.getEditorPane(input)!.resolveDocumentProfile!();
	assert.deepEqual([starts, reads, loads], [1, 1, 1]);
	bridge.clear();
	assert.throws(() => EditorPanes.getEditorPane(input), /unavailable/);
	await assert.rejects(pending.resolveDocumentProfile!(), /retired/);
	assert.equal(starts, 1);
});
