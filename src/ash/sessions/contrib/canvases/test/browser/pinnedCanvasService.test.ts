import { testSessionLookup } from '../../../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { copySession, createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { languagePackCatalog as chineseCatalog } from '../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { resetNlsResolver, setNlsMessages } from '../../../../../nls.js';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { suite, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { setARIAContainer } from '../../../../../base/browser/ui/aria/aria.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue, constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { NullLoggerService } from '../../../../../platform/log/common/log.js';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import type { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { CanvasesEnabledSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import type { IAgentHostCanvasCollection } from '../../../../../workbench/contrib/canvases/common/agentHostCanvas.js';
import type { CanvasDefinitionSnapshot, ICanvasDefinition } from '../../../../../workbench/contrib/canvases/common/canvas.js';
import type { ICanvas, ICanvasOwner, ICanvasReference } from '../../../../../workbench/common/canvasReference.js';
import type { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import type { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import type { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { AbstractCustomView } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { CustomViewService } from '../../../../services/customView/browser/customViewService.js';
import { PinnedCanvasService } from '../../browser/pinnedCanvasService.js';
import { MAX_PINNED_CANVASES, PINNED_CANVAS_PAGE_ID, PinnedCanvasState } from '../../../../../workbench/contrib/sessions/browser/pinnedCanvases.js';

const fixtureDefinition: ICanvasDefinition = {
	extensionId: 'fixture', canvasId: 'board', displayName: 'Board', description: '',
	extensionSource: 'plugin', requiresInput: false,
};

class Page extends AbstractCustomView {
	readonly title = constObservable('Canvas');
	render(): void { }
	layout(): void { }
}

suite('Pinned Canvas ownership', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('persists identities without URLs, deduplicates pins and enforces the sidebar limit', () => {
		using f = fixture();
		for (let index = 0; index < MAX_PINNED_CANVASES; index++) { assert.equal(f.pins.pin(f.reference(index)), true); }
		assert.equal(f.pins.pin(f.reference(0)), true);
		assert.equal(f.pins.pin(f.reference(5)), false);
		assert.equal(f.pins.entries.get().length, MAX_PINNED_CANVASES);
		const saved = f.storage.get('sessions.pinnedCanvases', StorageScope.PROFILE)!;
		assert.equal(saved.includes('secret'), false);
		assert.equal(saved.includes('agent-host-canvas'), false);
		assert.equal(JSON.parse(saved).pins[0].instanceId, 'instance-0');
		assert.equal(f.warnings.length, 1);
	});

	test('rejects saved source fields at the persistence boundary and translates limit announcements', async () => {
		using original = fixture(); original.pins.pin(original.reference(0));
		const saved = JSON.parse(original.storage.get('sessions.pinnedCanvases', StorageScope.PROFILE)!);
		saved.pins[0].url = 'https://secret.test/?token=private';
		using invalid = fixture(JSON.stringify(saved));
		assert.equal(invalid.pins.entries.get().length, 0);
		assert.equal(invalid.errors.length, 1);
		try {
			setNlsMessages('zh-CN', chineseCatalog.bundles);
			using chinese = fixture();
			for (let index = 0; index <= MAX_PINNED_CANVASES; index++) { chinese.pins.pin(chinese.reference(index)); }
			assert.deepEqual(chinese.warnings, ['最多可将 5 个 Canvas 固定到侧栏。']);
		} finally { resetNlsResolver(); }
	});

	test('full pages retain their own navigation state and unpinning keeps the underlying page', async () => {
		using f = fixture();
		f.pins.pin(f.reference(0)); f.pins.pin(f.reference(1));
		const [first, second] = f.pins.entries.get();
		await f.pins.show(first!, { preserveFocus: true });
		assert.equal(f.views.activeCustomViewOpen.get()?.preserveFocus, true);
		assert.equal(f.pins.selected.get(), first);
		await f.pins.show(second!);
		assert.equal(f.views.activeCustomViewOpen.get()?.preserveFocus, undefined);
		assert.equal(f.views.activeCustomViewOpen.get()?.state, second!.id);
		f.views.showCustomView(PINNED_CANVAS_PAGE_ID, { source: 'history', state: first!.id });
		assert.equal(f.pins.selected.get(), first);
		f.pins.unpin(first!);
		assert.equal(f.views.activeCustomView.get(), undefined);
		assert.equal(f.membership.get()!.length, 6);
		f.views.showCustomView(PINNED_CANVAS_PAGE_ID, { source: 'history', state: first!.id });
		assert.equal(f.views.activeCustomView.get(), undefined, 'Removed pin history must not reopen an empty page');
	});

	test('unknown membership preserves a pin; confirmed closure removes it and hides the full page', async () => {
		using f = fixture();
		f.pins.pin(f.reference(0));
		const pin = f.pins.entries.get()[0]!;
		await f.pins.show(pin);
		f.membership.set(undefined);
		assert.equal(pin.state.get(), PinnedCanvasState.Pending);
		assert.equal(pin.canvas.get(), undefined);
		assert.equal(f.pins.entries.get()[0], pin);
		f.membership.set([]);
		assert.equal(f.pins.entries.get().length, 0);
		assert.equal(f.views.activeCustomView.get(), undefined);
	});

	test('restoration matches stable provider identity to a new live target and never restores a page URL', async () => {
		using f = fixture();
		f.pins.pin(f.reference(0));
		const saved = f.storage.get('sessions.pinnedCanvases', StorageScope.PROFILE)!;
		using restored = fixture(saved, null);
		const pin = restored.pins.entries.get()[0]!;
		assert.equal(restored.views.activeCustomView.get(), undefined);
		assert.equal(pin.reference.get(), undefined);
		restored.membership.set([{ ...f.membership.get()![0]!, resource: URI.parse('agent-host-canvas:/new-target') }]);
		assert.equal(pin.reference.get()?.canvas.path, '/new-target');
		assert.equal(pin.state.get(), PinnedCanvasState.Live);
		await restored.pins.show(pin);
		assert.equal(restored.pins.isShown(pin.reference.get()!), true);
	});

	test('selecting a restored pin opens its instance once and waits for publication', async () => {
		using original = fixture();
		original.pins.pin(original.reference(0));
		using f = fixture(original.storage.get('sessions.pinnedCanvases', StorageScope.PROFILE), null);
		f.sessions.push(createSession({ sessionId: 'session', title: 'Conversation', status: 'active', chats: [], nextApprovalMode: 'manual' }));
		f.catalog.fire();
		const started = new DeferredPromise<void>();
		const opened = new DeferredPromise<void>();
		f.definitionProvider.openCanvas = async (_definition, instanceId) => {
			f.opened.push(instanceId);
			started.complete();
			await opened.p;
		};
		const pin = f.pins.entries.get()[0]!;
		const first = f.pins.show(pin);
		await started.p;
		const second = f.pins.show(pin);
		f.sessions[0] = copySession(f.sessions[0]!, { title: 'Updated snapshot' });
		f.catalog.fire();
		assert.deepEqual(f.opened, ['instance-0']);
		assert.equal(pin.reconnecting.get(), true);
		opened.complete();
		await opened.p;
		assert.equal(pin.reference.get(), undefined);
		f.membership.set([{ ...original.membership.get()![0]!, resource: URI.parse('agent-host-canvas:/restored') }]);
		await Promise.all([first, second]);
		assert.equal(pin.reference.get()?.canvas.path, '/restored');
		assert.equal(pin.state.get(), PinnedCanvasState.Live);
		assert.equal(pin.reconnecting.get(), false);
	});

	test('a restored pin waits through definition changes until its provider finishes registering', async () => {
		using original = fixture();
		original.pins.pin(original.reference(0));
		using f = fixture(original.storage.get('sessions.pinnedCanvases', StorageScope.PROFILE), null);
		f.sessions.push(createSession({ sessionId: 'session', title: 'Conversation', status: 'active', chats: [], nextApprovalMode: 'manual' }));
		f.catalog.fire();
		const waiting = new DeferredPromise<void>();
		let listings = 0;
		f.definitionProvider.listCanvases = async () => {
			listings++;
			if (listings === 1) {
				f.definitionsChanged.fire();
				return undefined;
			}
			if (listings === 2) {
				waiting.complete();
				return undefined;
			}
			return [fixtureDefinition];
		};
		f.definitionProvider.openCanvas = async (_definition, instanceId) => {
			f.opened.push(instanceId);
			f.membership.set([original.membership.get()![0]!]);
		};

		const pin = f.pins.entries.get()[0]!;
		const showing = f.pins.show(pin);
		await Promise.race([waiting.p, showing]);
		assert.equal(listings, 2);
		assert.equal(pin.state.get(), PinnedCanvasState.Pending);
		assert.equal(pin.reconnecting.get(), true);
		assert.deepEqual([f.opened, f.errors], [[], []]);

		f.definitionsChanged.fire();
		await showing;
		assert.deepEqual(f.opened, ['instance-0']);
		assert.equal(pin.state.get(), PinnedCanvasState.Live);
		assert.equal(pin.reconnecting.get(), false);
		assert.deepEqual(f.errors, []);
	});

	test('unpinning abandons discovery before it can reopen a Canvas', async () => {
		using f = fixture();
		f.pins.pin(f.reference(0));
		const pin = f.pins.entries.get()[0]!;
		const started = new DeferredPromise<void>();
		const definitions = new DeferredPromise<readonly ICanvasDefinition[]>();
		f.definitionProvider.listCanvases = () => { started.complete(); return definitions.p; };
		const reconnecting = f.pins.reconnect(pin);
		await started.p;
		f.pins.unpin(pin);
		await reconnecting;
		definitions.complete([fixtureDefinition]);
		await definitions.p;
		assert.deepEqual([f.opened, f.errors], [[], []]);
	});

	test('replacing a selected provider retries through the new owner and ignores a late failure', async () => {
		using original = fixture();
		original.pins.pin(original.reference(0));
		using f = fixture(original.storage.get('sessions.pinnedCanvases', StorageScope.PROFILE), null);
		const owner = createSession({ sessionId: 'session', title: 'Conversation', status: 'active', chats: [], nextApprovalMode: 'manual' });
		f.sessions.push(owner);
		f.catalog.fire();
		const started = new DeferredPromise<void>();
		const retired = new DeferredPromise<void>();
		const rebound = new DeferredPromise<void>();
		f.definitionProvider.openCanvas = async (_definition, instanceId) => {
			f.opened.push(instanceId);
			if (f.opened.length === 1) { started.complete(); await retired.p; }
			else { f.membership.set([original.membership.get()![0]!]); rebound.complete(); }
		};
		const pin = f.pins.entries.get()[0]!;
		const showing = f.pins.show(pin);
		await started.p;
		f.replaceProvider();
		await rebound.p;
		await showing;
		retired.error(new Error('retired owner'));
		await retired.p.catch(() => { });
		assert.deepEqual(f.opened, ['instance-0', 'instance-0']);
		assert.equal(pin.state.get(), PinnedCanvasState.Live);
		assert.deepEqual(f.errors, []);
	});

	test('a reopen deadline releases its operation and permits retry without accepting a late failure', async () => {
		using original = fixture();
		original.pins.pin(original.reference(0));
		using f = fixture(original.storage.get('sessions.pinnedCanvases', StorageScope.PROFILE), null);
		const pin = f.pins.entries.get()[0]!;
		const started = new DeferredPromise<void>();
		const retired = new DeferredPromise<void>();
		f.definitionProvider.openCanvas = async () => { started.complete(); await retired.p; };
		mock.timers.enable({ apis: ['setTimeout'] });
		try {
			const reconnecting = f.pins.reconnect(pin);
			await started.p;
			mock.timers.tick(15_000);
			await reconnecting;
			assert.equal(pin.reconnecting.get(), false);
			assert.equal(String(f.errors[0]), 'Error: The Canvas did not reopen in time.');
			f.catalog.fire();
			assert.equal(pin.state.get(), PinnedCanvasState.Unavailable);
			assert.equal(pin.reconnecting.get(), false);
			f.definitionProvider.openCanvas = async () => { f.membership.set([original.membership.get()![0]!]); };
			await f.pins.reconnect(pin);
			retired.error(new Error('late timeout result'));
			await retired.p.catch(() => { });
			assert.equal(pin.state.get(), PinnedCanvasState.Live);
			assert.equal(f.errors.length, 1);
		} finally { mock.timers.reset(); }
	});

	test('unavailable definitions report a translated failure and allow another attempt', async () => {
		try {
			setNlsMessages('zh-CN', chineseCatalog.bundles);
			using f = fixture();
			f.pins.pin(f.reference(0));
			const pin = f.pins.entries.get()[0]!;
			f.definitionProvider.listCanvases = async () => [];
			await f.pins.reconnect(pin);
			assert.equal(String(f.errors[0]), 'Error: 此 Canvas 不可用。');
			f.definitionProvider.listCanvases = async () => [fixtureDefinition];
			await f.pins.reconnect(pin);
			assert.deepEqual(f.opened, ['instance-0']);
		} finally { resetNlsResolver(); }
	});

	test('disable preserves pins, reconnect uses the provider, and close ends only the selected Canvas', async () => {
		using f = fixture();
		f.pins.pin(f.reference(0));
		const pin = f.pins.entries.get()[0]!;
		await f.pins.show(pin);
		f.setEnabled(false);
		assert.equal(f.pins.entries.get().length, 0);
		assert.equal(f.views.activeCustomView.get(), undefined);
		assert.equal(JSON.parse(f.storage.get('sessions.pinnedCanvases', StorageScope.PROFILE)!).pins.length, 1);
		f.setEnabled(true);
		await f.pins.reconnect(pin);
		assert.deepEqual(f.opened, ['instance-0']);
		await f.pins.closeCanvas(pin);
		assert.deepEqual(f.closed, ['instance-0']);
		assert.equal(f.pins.entries.get().length, 0);
	});

	test('catalog loss during disconnect preserves pins and a confirmed deletion retires them', () => {
		using f = fixture();
		f.sessions.push(createSession({ sessionId: 'session', title: 'Conversation', status: 'active', chats: [], nextApprovalMode: 'manual' }));
		f.pins.pin(f.reference(0));
		f.connection.set('disconnected'); f.sessions.splice(0); f.catalog.fire();
		assert.equal(f.pins.entries.get().length, 1);
		f.connection.set('connected');
		assert.equal(f.pins.entries.get().length, 0);
	});

	test('a connection retirement can release a native target without removing its saved pin', async () => {
		using f = fixture(); f.pins.pin(f.reference(0));
		const pin = f.pins.entries.get()[0]!;
		f.connection.set('disconnected'); f.membership.set([]);
		assert.equal(pin.state.get(), PinnedCanvasState.Pending);
		f.connection.set('connected');
		assert.equal(f.pins.entries.get()[0], pin);
		assert.equal(pin.state.get(), PinnedCanvasState.Unavailable);
		await f.pins.reconnect(pin);
		assert.deepEqual(f.opened, ['instance-0']);
	});

	test('archiving the owner retires its pin without changing another pin', () => {
		using f = fixture();
		f.pins.pin(f.reference(0));
		f.sessions.push(createSession({ sessionId: 'session', title: 'Conversation', status: 'archived', chats: [], nextApprovalMode: 'manual' }));
		f.catalog.fire();
		assert.equal(f.pins.entries.get().length, 0);
	});
});

function fixture(saved?: string, initial: readonly ICanvas[] | null = Array.from({ length: 6 }, (_, index) => ({
	resource: URI.parse('agent-host-canvas:/target-' + index), instanceId: 'instance-' + index, title: 'Board ' + index,
	extensionId: 'fixture', canvasId: 'board', source: URI.parse('https://secret.test/?token=private'),
}))) {
	const lifetime = new DisposableStore();
	const dom = new JSDOM('', { url: 'https://pins.test', pretendToBeVisual: true });
	lifetime.add(toDisposable(() => dom.window.close()));
	lifetime.add(setARIAContainer(dom.window.document.body));
	const storage = lifetime.add(new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'pins', flushInterval: 0 }));
	if (saved) { storage.store('sessions.pinnedCanvases', saved, StorageScope.PROFILE, StorageTarget.USER); }
	const views = lifetime.add(new CustomViewService(undefined, new NullLoggerService(), storage));
	const catalog = lifetime.add(new Emitter<void>());
	const configurationChanges = lifetime.add(new Emitter<unknown>());
	let enabled = true;
	const sessions: ISession[] = [];
	const connection = observableValue<'connected' | 'disconnected'>('test', 'connected');
	const membership = observableValue<readonly ICanvas[] | undefined>('test', initial ?? undefined);
	const closed: string[] = [], opened: string[] = [], warnings: string[] = [], errors: string[] = [];
	const owner: ICanvasOwner = { providerId: 'local-agent-host', session: URI.parse('ash-session:/session'), chat: URI.parse('ash-thread:/thread') };
	const definitionsChanged = lifetime.add(new Emitter<void>());
	const definitionProvider = {
		onDidChangeDefinitions: definitionsChanged.event,
		listCanvases: async (): Promise<CanvasDefinitionSnapshot> => [fixtureDefinition],
		openCanvas: async (_definition: unknown, instanceId: string) => { opened.push(instanceId); },
	};
	let provider = { connectionStatus: connection };
	const collection = {
		createContext: () => ({
			owner, canvases: membership,
			definitionProvider,
			closeCanvas: async (canvas: ICanvas) => { closed.push(canvas.instanceId!); membership.set(membership.get()!.filter(candidate => candidate !== canvas)); },
		})
	} as unknown as IAgentHostCanvasCollection;
	const pins = lifetime.add(new PinnedCanvasService(collection, { ...testSessionLookup, onDidChange: catalog.event, state: 'ready', get sessions() { return sessions; } } as unknown as ISessionsManagementService, { openThread: async () => { views.hideCustomView(); } } as unknown as ISessionsService,
		{ onDidChangeProviders: Event.None, getProvider: () => provider } as unknown as ISessionsProvidersService, views, { onDidChangeConfiguration: configurationChanges.event, getValue: (key: string) => key === CanvasesEnabledSettingId ? enabled : false } as unknown as IConfigurationService,
		storage, { warn: (message: string) => warnings.push(message), error: (message: string) => errors.push(message) } as unknown as INotificationService));
	lifetime.add(views.registerCustomView({ id: PINNED_CANVAS_PAGE_ID, ctor: new SyncDescriptor(Page), acceptsState: id => pins.entries.get().some(pin => pin.id === id) }, { restore: false }));
	return Object.assign(lifetime, {
		pins, storage, views, membership, sessions, catalog, connection, definitionProvider, definitionsChanged, closed, opened, warnings, errors,
		replaceProvider: () => { provider = { connectionStatus: connection }; catalog.fire(); },
		reference: (index: number): ICanvasReference => ({ ...owner, canvas: URI.parse('agent-host-canvas:/target-' + index) }),
		setEnabled: (value: boolean) => { enabled = value; configurationChanges.fire({}); },
	});
}
