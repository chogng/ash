import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { TestConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { createDisconnectedAgentHostInputCompletionService } from '../../../../../platform/agentHost/browser/appServerAgentService.js';
import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { IBrowserViewWorkbenchService } from '../../../../../workbench/contrib/browserView/common/browserView.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IChatSessionsService } from '../../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { ChatSessionsService } from '../../../../../workbench/contrib/chat/browser/chatSessions/chatSessions.contribution.js';
import { ChatSessionContentProvider, ChatSessionItemController } from '../../../../../workbench/contrib/chat/browser/chatSessions/chatSession.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../../workbench/services/sessions/common/agentWindowService.js';
import { IChatViewFactory, type IChatViewSource } from '../../../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { ExtensionChatListSource } from '../../electron-browser/extensionChatListSource.js';

ensureNoDisposablesAreLeakedInTestSuite();

function fixture(services: InstantiationService) {
	services.registerSingleton(IWorkspaceContextService, () => new TestConfigurationService());
	services.registerSingleton(IChatSessionsService, () => new ChatSessionsService(createDisconnectedAgentHostInputCompletionService(), services.get(IWorkspaceContextService)));
	const registry = services.get(IChatSessionsService);
	const views = new Map<string, IChatViewSource>();
	const active = observableValue<string | undefined>('active', undefined);
	let entry: IAgentWindowEntry | undefined;
	services.registerInstance(IAgentWindowService, {
		conversationBrowserContext: active.map(id => id === undefined ? undefined : { id }),
		openEntry: async (value: IAgentWindowEntry) => { entry = value; active.set(value.id, undefined); },
	} as unknown as IAgentWindowService);
	services.registerInstance(IChatViewFactory, {
		_serviceBrand: undefined,
		onDidUnregisterSource: Event.None,
		registerSource(id, view) {
			if (typeof view === 'function') assert.fail();
			views.set(id, view);
			return toDisposable(() => views.delete(id));
		},
		createChatView: () => assert.fail(),
		createSessionChatView: () => assert.fail(),
	});
	services.registerInstance(ICommandService, {
		executeCommand: (id: string, ...args: unknown[]) => services.invokeFunction(CommandsRegistry.getCommand(id)!, ...args),
	} as ICommandService);
	return { registry, views, get entry() { return entry!; } };
}

test('native chat owns its composer lifetime across stream updates and retires all UI when a provider is disabled', async () => {
	using services = new InstantiationService();
	const f = fixture(services);
	const { registry, views } = f;
	using source = services.createInstance(ExtensionChatListSource);
	const completion = new DeferredPromise<string>();
	let append: ((delta: string) => void) | undefined;
	let sending: AbortSignal | undefined;
	const provider = new ChatSessionItemController({
		id: 'demo:echo', title: 'Echo', icon: { id: 'file' },
	}, Event.None, async () => ({
		projects: [{ id: 'p', title: 'Project' }], models: [{ id: 'm', title: 'Model' }],
		sessions: [{ id: 's', title: 'Conversation', projectId: 'p' }],
	}));
	const content = new ChatSessionContentProvider(
		async id => [{ id, role: 'assistant', text: 'Prior message' }],
		async (input, progress, signal) => {
			assert.deepEqual(input, { text: 'question', sessionId: 's', modelId: 'm', projectId: 'p' });
			append = progress;
			sending = signal;
			return completion.p;
		},
	);
	using contentRegistration = registry.registerChatSessionContentProvider(provider.chatSessionType, content);
	using registration = registry.registerChatSessionItemController(provider.chatSessionType, provider);
	await Promise.resolve();
	const catalog = source.snapshot.get();
	const row = catalog.entries[0]!;
	assert.equal(row.projectId, catalog.projects![0]!.id);
	await row.open(new AbortController().signal);
	assert.equal(source.snapshot.get().entries[0]!.selected, true);
	const view = views.get(f.entry.chatSource!)!;
	using model = services.createInstance(view.model);
	assert.equal(model.items[0]!.text, 'Prior message');
	const composer = new AbortController();
	using listener = model.onDidChangeComposer(() => composer.abort());
	const response = model.send('question', undefined, undefined, { signal: composer.signal });
	append!('Streaming ');
	append!('reply');
	assert.equal(composer.signal.aborted, false);
	assert.equal(model.items.at(-1)?.text, 'Streaming reply');
	assert.equal(model.inputState.canInterrupt, true);
	await model.interrupt();
	assert.equal(sending!.aborted, true);
	append!('late');
	assert.equal(model.items.at(-1)?.text, 'Streaming reply');
	void completion.complete('s');
	await assert.rejects(response);
	assert.equal(model.inputState.canInterrupt, false);
	await catalog.projects![0]!.startChat!(new AbortController().signal);
	assert.equal(composer.signal.aborted, true);
	assert.equal(model.items.length, 0);
	assert.ok(CommandsRegistry.hasCommand(f.entry.newSessionCommand!));
	registration.dispose();
	assert.equal(views.size, 0);
	assert.equal(source.snapshot.get().entries.length, 0);
	assert.equal(CommandsRegistry.hasCommand(f.entry.newSessionCommand!), false);
});

test('account changes clear drafts and transcripts and invalidate prior session and project actions', async () => {
	using services = new InstantiationService();
	const f = fixture(services);
	using source = services.createInstance(ExtensionChatListSource);
	const scope = observableValue<string | undefined>('account', undefined);
	let lists = 0;
	let reads = 0;
	const provider = new ChatSessionItemController({
		id: 'demo:connected', title: 'Connected', icon: { id: 'file' },
		connection: { scope, connect: async () => assert.fail() },
	}, Event.None, async () => {
		lists++;
		return {
			projects: [{ id: 'p', title: 'Project' }], models: [],
			sessions: [{ id: 's', title: 'Conversation', projectId: 'p' }],
		};
	});
	const content = new ChatSessionContentProvider(
		async id => [{ id, role: 'assistant', text: 'History ' + ++reads }],
		async () => assert.fail(),
	);
	using contentRegistration = f.registry.registerChatSessionContentProvider(provider.chatSessionType, content);
	using registration = f.registry.registerChatSessionItemController(provider.chatSessionType, provider);
	await Promise.resolve();
	assert.equal(lists, 0);
	scope.set('first', undefined);
	await Promise.resolve();
	const previous = source.snapshot.get();
	const signal = new AbortController().signal;
	await previous.entries[0].open(signal);
	using model = services.createInstance(f.views.get(f.entry.chatSource!)!.model);
	assert.equal(model.items[0].text, 'History 1');
	model.draft!.setText('private draft');
	assert.equal(model.inputState.draft?.text, 'private draft');
	scope.set('second', undefined);
	assert.equal(model.items.length, 0);
	assert.equal(model.inputState.draft?.text, '');
	assert.equal(source.snapshot.get().entries.length, 0);
	await Promise.resolve();
	const current = source.snapshot.get();
	assert.notEqual(previous.entries[0].id, current.entries[0].id);
	await current.entries[0].open(signal);
	await previous.entries[0].open(signal);
	await previous.projects![0].startChat!(signal);
	assert.equal(reads, 2);
	assert.equal(model.items[0].text, 'History 2');
	scope.set(undefined, undefined);
	assert.equal(model.inputState.inputBlocked, true);
	assert.equal(source.snapshot.get().projects?.length, 0);
	assert.equal(model.items.length, 0);
	await assert.rejects(model.send('unavailable'));
	assert.equal(lists, 2);
});

test('an archive replacement invalidates the previous transcript and stale sidebar actions even when IDs are reused', async () => {
	using services = new InstantiationService();
	const f = fixture(services);
	services.registerInstance(IContextKeyService, {} as IContextKeyService);
	services.registerInstance(IDialogService, {} as IDialogService);
	services.registerInstance(INotificationService, {} as INotificationService);
	services.registerInstance(IOpenerService, {} as IOpenerService);
	services.registerInstance(IProgressService, {} as IProgressService);
	services.registerInstance(IBrowserViewWorkbenchService, {} as IBrowserViewWorkbenchService);
	services.registerInstance(IEditorService, {} as IEditorService);
	using source = services.createInstance(ExtensionChatListSource);
	using changes = new Emitter<void>();
	let reads = 0;
	let version = 1;
	const provider = new ChatSessionItemController({
		id: 'demo:reader', title: 'Reader', icon: { id: 'file' },
		archive: { location: async () => assert.fail(), clear: async () => assert.fail(), replace: async () => assert.fail() },
	}, changes.event, async () => ({
		projects: [{ id: 'p', title: 'Project' }], models: [],
		sessions: [{ id: 's', title: 'Version ' + version, projectId: 'p' }],
	}));
	const content = new ChatSessionContentProvider(
		async id => [{ id, role: 'assistant', text: 'Copy ' + ++reads }],
	);
	using contentRegistration = f.registry.registerChatSessionContentProvider(provider.chatSessionType, content);
	using registration = f.registry.registerChatSessionItemController(provider.chatSessionType, provider);
	await Promise.resolve();
	const old = source.snapshot.get();
	const signal = new AbortController().signal;
	assert.equal(old.projects![0].startChat, undefined);
	await old.entries[0].open(signal);
	using model = services.createInstance(f.views.get(f.entry.chatSource!)!.model);
	assert.equal(model.items[0].text, 'Copy 1');
	assert.equal(model.inputState.draft?.readOnly, true);
	await assert.rejects(model.send('no reply'));
	version++;
	changes.fire();
	assert.equal(model.items.length, 0);
	await Promise.resolve();
	const next = source.snapshot.get();
	assert.equal(next.entries[0].title, 'Version 2');
	await old.entries[0].open(signal);
	assert.equal(reads, 1);
	assert.equal(model.items.length, 0);
	await next.entries[0].open(signal);
	assert.equal(model.items[0].text, 'Copy 2');
});

test('switching conversations detaches the composer without interrupting or redirecting a running reply', async () => {
	using services = new InstantiationService();
	const f = fixture(services);
	using source = services.createInstance(ExtensionChatListSource);
	const completion = new DeferredPromise<string>();
	const reads: string[] = [];
	let append: (delta: string) => void;
	let running: AbortSignal | undefined;
	const provider = new ChatSessionItemController({ id: 'test', title: 'Test', icon: { id: 'file' } }, Event.None, async () => ({
		sessions: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }], projects: [], models: [],
	}));
	const content = new ChatSessionContentProvider(async id => {
		reads.push(id);
		return [{ id, role: 'assistant', text: id }];
	}, async (_, progress, signal) => {
		append = progress;
		running = signal;
		return completion.p;
	});
	using contentRegistration = f.registry.registerChatSessionContentProvider(provider.chatSessionType, content);
	using registration = f.registry.registerChatSessionItemController(provider.chatSessionType, provider);
	await Promise.resolve();
	const [a, b] = source.snapshot.get().entries;
	const signal = new AbortController().signal;
	await a.open(signal);
	using model = services.createInstance(f.views.get(f.entry.chatSource!)!.model);
	const composer = new AbortController();
	using listener = model.onDidChangeComposer(() => composer.abort());
	const reply = model.send('question', undefined, undefined, { signal: composer.signal });
	append!('part');
	await b.open(signal);
	assert.equal(composer.signal.aborted, true);
	assert.equal(running?.aborted, false);
	append!(' two');
	assert.deepEqual(model.items.map(item => item.text), ['b']);
	await a.open(signal);
	assert.deepEqual(reads, ['a', 'b']);
	assert.equal(model.inputState.canInterrupt, true);
	assert.deepEqual(model.items.map(item => item.text), ['a', 'question', 'part two']);
	await completion.complete('a');
	await reply;
	assert.equal(model.inputState.inputBlocked, false);
	assert.equal(model.items.at(-1)?.transient, false);
});

test('a live snapshot updates only the open chat and disconnect retires its rows and draft', async () => {
	using services = new InstantiationService();
	const f = fixture(services);
	using source = services.createInstance(ExtensionChatListSource);
	using changes = new Emitter<void>();
	let connected = true;
	let active = 'other';
	const provider = new ChatSessionItemController({
		id: 'live', title: 'Live', icon: { id: 'file' },
	}, changes.event, async () => ({
		sync: connected ? {
			state: 'on', scope: 'current',
			current: { sessionId: active, messages: [{ id: 'a', role: 'assistant', text: 'Updated' }] },
		} : { state: 'off', scope: 'next' },
		models: [], sessions: connected ? [{ id: 'c', title: 'Online', projectId: 'p' }] : [],
		projects: connected ? [{ id: 'p', title: 'Project' }] : [],
	}), async enabled => { connected = enabled; });
	const content = new ChatSessionContentProvider(async () => [{ id: 'a', role: 'assistant', text: 'Initial' }], async () => assert.fail());
	using contentRegistration = f.registry.registerChatSessionContentProvider(provider.chatSessionType, content);
	using registration = f.registry.registerChatSessionItemController(provider.chatSessionType, provider);
	const refresh = async () => {
		changes.fire();
		await Promise.resolve();
		await Promise.resolve();
	};
	await refresh();
	const item = source.snapshot.get().entries[0]!;
	const signal = new AbortController().signal;
	await item.open(signal);
	using model = services.createInstance(f.views.get(f.entry.chatSource!)!.model);
	await refresh();
	assert.equal(model.items[0]?.text, 'Initial');
	active = 'c';
	await refresh();
	assert.equal(model.items[0]?.text, 'Updated');
	const command = f.entry.newSessionCommand! + '.sync';
	await services.invokeFunction(CommandsRegistry.getCommand(command)!);
	assert.equal(model.items.length, 0);
	assert.equal(model.inputState.inputBlocked, true);
	assert.equal(source.snapshot.get().entries.length, 0);
	await item.open(signal);
	assert.equal(model.items.length, 0);
	registration.dispose();
	assert.equal(CommandsRegistry.hasCommand(command), false);
});
