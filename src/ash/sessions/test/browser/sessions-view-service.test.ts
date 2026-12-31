import { SessionDraftsService } from '../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
import { createLastViewedReader } from '../../../workbench/services/sessions/browser/sessionsRecencyHistory.js';
import { SessionModel, createDraftSession, copyChat, copySession, createSession } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { SessionsWindowUsageService } from '../../services/sessions/browser/sessionsWindowUsageService.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { autorun, constObservable, observableValue } from '../../../base/common/observable.js';
import assert from 'node:assert/strict';
import { setup, teardown, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../workbench/services/storage/browser/storageService.js';
import { readNewChatDraftState, writeNewChatDraftState } from '../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { DeferredPromise } from '../../../base/common/async.js';
import type { ApprovalMode, IActiveSessionThread, ISession, ISessionComposerState, ModelRef, SessionId, ThreadId } from '../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService, type SessionsManagementState } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService, SessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import { SessionActionsService } from '../../../workbench/contrib/sessions/browser/sessionActionsService.js';
import type { IChatSessionNavigationService } from '../../../workbench/services/chat/common/chatSessionNavigationService.js';
import type { ISessionsListModelService } from '../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import type { ISessionGroupsService } from '../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import type { SessionsViewSelection } from '../../../workbench/services/sessions/browser/visibleSessions.js';
import { ASH_CHAT_SOURCE, SHOW_ASH_CHAT_COMMAND } from '../../../workbench/services/sessions/common/chatWorkspace.js';
import { WELCOME_COMPLETE_KEY } from '../../../workbench/services/sessions/common/welcome.js';
import { CustomViewService } from '../../services/customView/browser/customViewService.js';
import { ICustomViewService } from '../../../workbench/contrib/sessions/browser/customView.js';
import { NullLoggerService } from '../../../platform/log/common/log.js';
import { SyncDescriptor } from '../../../platform/instantiation/common/descriptors.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import { KeybindingRuleKind, KeybindingWeight, KeybindingsRegistry } from '../../../platform/keybinding/common/keybindingsRegistry.js';
import { IsSessionsWindowContext } from '../../../workbench/common/contextkeys.js';
import '../../../workbench/contrib/sessions/browser/sessionsActions.contribution.js';
import { groupSessionsForPicker } from '../../../workbench/contrib/sessions/browser/sessionsPicker.js';
import { AbstractCustomView } from '../../../workbench/contrib/sessions/browser/customView.js';
import { loadSessionGridState, readUntitledSession, saveSessionGridState, storedReference } from '../../../workbench/services/sessions/browser/sessionGridState.js';

let storageResources: DisposableStore;
setup(() => { storageResources = new DisposableStore(); });
teardown(() => storageResources.dispose());
ensureNoDisposablesAreLeakedInTestSuite();

function createTestStorage(): BrowserStorageService {
	const storageEnvironment = new JSDOM('', { url: 'https://ash.test' });
	storageResources.add(toDisposable(() => storageEnvironment.window.close()));
	return new BrowserStorageService({ ownerWindow: storageEnvironment.window as unknown as Window, workspaceId: 'sessions', flushInterval: 0 });
}

function createView(sessions: ISessionsManagementService, storage: IStorageService, customViews = storageResources.add(new CustomViewService(undefined, new NullLoggerService(), storage))): SessionsService {
	const services = storageResources.add(new InstantiationService());
	services.registerInstance(ISessionsManagementService, sessions);
	services.registerInstance(IStorageService, storage);
	services.registerInstance(ICustomViewService, customViews);
	services.registerInstance(ICommandService, storageResources.add(new CommandService(services)));
	return services.createInstance(SessionsService, undefined);
}

function observePaneMounts(view: SessionsService, mounted: string[]) {
	return view.attachPart({
		_serviceBrand: undefined,
		onDidFocusPane: Event.None, onDidToggleMaximizeSession: Event.None,
		prepareChatSource() { },
		updatePanes(panes, active) { if (panes.length) mounted.push(active?.chatSource ?? 'code'); },
		getViewOfPane: () => undefined, getActiveSessionView: () => undefined, getFocusedSessionView: () => undefined,
		getNeighborPane: () => undefined, focusPane() { }, toggleMaximizePane() { }, setContentVisible() { },
	});
}

test('desktop restore mounts the chosen source once and keeps the Code draft for a later switch', async () => {
	using sessions = new FakeSessionService([]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	const mounted: string[] = [];
	using binding = observePaneMounts(view, mounted);
	using pending = view.deferInitialPanes();
	await view.initialize();
	const draft = view.openNewSession('Restored', { source: 'restore' });
	assert.deepEqual(mounted, []);
	view.setChatSource(ASH_CHAT_SOURCE);
	pending.dispose();
	assert.deepEqual(mounted, [ASH_CHAT_SOURCE]);
	view.setChatSource(undefined);
	assert.deepEqual(mounted, [ASH_CHAT_SOURCE, 'code']);
	assert.equal(selectionId(view.codeHost.selection.get()), `untitled:${draft.untitledSessionId}`);
});

for (const entry of ['code', 'custom', 'detached']) {
	test(`desktop restore settles the pending grid for a ${entry} entry`, async () => {
		using sessions = new FakeSessionService([]);
		using storage = createTestStorage();
		using view = createView(sessions, storage);
		const mounted: string[] = [];
		using binding = observePaneMounts(view, mounted);
		{
			using pending = view.deferInitialPanes();
			await view.initialize();
			view.openNewSession(undefined, { source: 'restore' });
			assert.deepEqual(mounted, []);
			if (entry === 'code') {
				view.setChatSource(undefined);
				assert.deepEqual(mounted, ['code']);
			} else if (entry === 'detached') {
				binding.dispose();
			}
		}
		assert.deepEqual(mounted, entry === 'detached' ? [] : ['code']);
	});
}

test('page entries share Back and Forward with Custom Views and await replay without recording a new visit', async () => {
	using sessions = new FakeSessionService([session('first', 'root')]);
	using storage = createTestStorage();
	using custom = new CustomViewService(undefined, new NullLoggerService(), storage);
	using registration = custom.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView) });
	using view = createView(sessions, storage, custom);
	await view.initialize();
	let page = 'chat';
	const visit = (id: string) => {
		page = id;
		custom.hideCustomView();
		view.recordEntryNavigation(id, async () => { await Promise.resolve(); visit(id); }, id === 'chat');
	};
	visit('chat');
	assert.equal(view.canNavigateBack, false, 'Startup composition is not a second conversation visit');
	visit('artifacts.home');
	visit('artifacts.docs');
	custom.showCustomView('automations');
	await view.openPreviousSession();
	assert.equal(page, 'artifacts.docs');
	assert.equal(custom.activeCustomView.get(), undefined);
	await view.openPreviousSession();
	assert.equal(page, 'artifacts.home');
	await view.openPreviousSession();
	assert.equal(page, 'chat');
	await view.openNextSession();
	assert.equal(page, 'artifacts.home');
	await view.openNextSession();
	assert.equal(page, 'artifacts.docs');
	await view.openNextSession();
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
	assert.equal(view.canNavigateForward, false);
	visit('artifacts.docs');
	await view.openPreviousSession();
	assert.equal(custom.activeCustomView.get()?.id, 'automations', 'Explicitly returning to the covered page is a visit');
});

test('a missing compact thread recovers its input and preferences once without taking over Code', async () => {
	using sessions = new FakeSessionService([session('code', 'root')]);
	using storage = createTestStorage();
	const model = { provider: 'fixture', model: 'saved' };
	const missing = { kind: 'thread', sessionId: 'gone', threadId: 'missing', model, effort: 'high' } as const;
	writeNewChatDraftState(storage, { text: 'not sent', contexts: [] }, 'ash-chat:missing');
	using view = createView(sessions, storage);
	await view.initialize();
	await view.restoreChatSelection(missing);
	const recovered = view.chatSelection.get();
	assert.ok(recovered?.kind === 'draft');
	assert.deepEqual(recovered.model, model);
	assert.equal(recovered.effort, 'high');
	assert.equal(readNewChatDraftState(storage, `ash-chat:untitled:${recovered.id}`)?.text, 'not sent');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:code:root');
	assert.equal(view.recoverMissingThread('gone', 'missing'), false);
	assert.equal(view.chatSelection.get(), recovered);
	using restored = createView(sessions, storage);
	await restored.restoreChatSelection();
	assert.deepEqual(restored.chatSelection.get(), { kind: 'draft', id: recovered.id, model, effort: 'high' });
});

test('the compact Sessions slot restores a legacy Ash draft and persists its promoted Thread without moving Code', async () => {
	const model = { provider: 'fixture', model: 'saved' };
	const compact = session('compact', 'root', 'chat');
	using sessions = new FakeSessionService([session('code', 'code-root')]);
	using storage = createTestStorage();
	storage.store('sessions.chat.ashSelection', JSON.stringify({ kind: 'draft', id: 'old-draft', model }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	using view = createView(sessions, storage);
	await view.initialize();
	await view.restoreChatSelection();
	const draft = view.compactPane.selection.get();
	assert.ok(draft?.kind === 'untitled');
	assert.equal(draft.session.untitledSessionId, 'old-draft');
	assert.deepEqual(draft.session.model, model);
	assert.equal(draft.session.mode, 'chat');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:code:code-root');

	sessions.promoteUntitledSession('old-draft', { session: compact, threadId: 'root' });
	assert.equal(selectionId(view.compactPane.selection.get()), 'session:compact:root');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:code:code-root');
	using restored = createView(sessions, storage);
	await restored.restoreChatSelection();
	assert.equal(selectionId(restored.compactPane.selection.get()), 'session:compact:root');
	assert.deepEqual(restored.chatSelection.get()?.model, model);
});

test('Explicit Code opens reveal the selected conversation only when the target is available', async () => {
	using sessions = new FakeSessionService([session('first', 'root'), session('second', 'other')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	const reveals: string[] = [];
	using command = CommandsRegistry.register('sessions.open.code', (_accessor, reason) => {
		assert.equal(reason, 'conversation');
		reveals.push(selectionId(view.codeHost.selection.get()));
	});
	await view.initialize();
	const draft = view.openNewSession('Parked draft');
	await view.openSession('first', 'root');
	await view.openSession('missing', 'root', { reveal: 'code' });
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:root');
	assert.deepEqual(reveals, []);

	await view.openSession('second', 'other', { reveal: 'code' });
	await view.openUntitledSession(draft.untitledSessionId, { reveal: 'code' });
	assert.deepEqual(reveals, ['session:second:other', `untitled:${draft.untitledSessionId}`]);
});

class TestCustomView extends AbstractCustomView {
	readonly title = constObservable('Automations');
	render(): void { }
	layout(): void { }
}

test('A restored Custom View survives delayed catalog initialization and automatic draft recovery', async () => {
	const ready = new DeferredPromise<void>();
	using sessions = new class extends FakeSessionService {
		override initialize(): Promise<void> { return ready.p; }
	}([session('saved', 'root')]);
	using storage = createTestStorage();
	storage.store('sessions.activeCustomView', 'automations', StorageScope.WORKSPACE, StorageTarget.MACHINE);
	using custom = new CustomViewService(undefined, new NullLoggerService(), storage);
	using view = createView(sessions, storage, custom);
	const initializing = view.initialize();
	using registration = custom.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView) });
	await ready.complete();
	await initializing;
	const selected = view.codeHost.selection.get()!;
	view.openNewSession('Recovered draft', { sideBySide: true, source: 'restore' });
	view.activateSelection(selected, { source: 'restore' });
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:saved:root');
	await view.openPreviousSession();
	assert.equal(custom.activeCustomView.get(), undefined);
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:saved:root');
	assert.equal(view.canNavigateBack, false, 'Recovered drafts must not become navigation visits');
	await view.openNextSession();
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
});

test('The automatic startup draft remains behind the restored Custom View', async () => {
	using sessions = new FakeSessionService([]);
	using storage = createTestStorage();
	storage.store('sessions.activeCustomView', 'automations', StorageScope.WORKSPACE, StorageTarget.MACHINE);
	using custom = new CustomViewService(undefined, new NullLoggerService(), storage);
	using registration = custom.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView) });
	using view = createView(sessions, storage, custom);
	await view.initialize();
	const draft = view.openNewSession('Startup draft', { source: 'restore' });
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
	await view.openPreviousSession();
	assert.equal(custom.activeCustomView.get(), undefined);
	assert.equal(selectionId(view.codeHost.selection.get()), `untitled:${draft.untitledSessionId}`);
	await view.openNextSession();
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
	view.activateSelection(view.codeHost.selection.get()!);
	assert.equal(custom.activeCustomView.get(), undefined);
});

test('Explicit Session opens dismiss Custom Views atomically and Back/Forward revisits both destinations', async () => {
	using sessions = new FakeSessionService([session('first', 'first-thread'), session('second', 'second-thread')]);
	using storage = createTestStorage();
	using custom = new CustomViewService(undefined, new NullLoggerService(), storage);
	using registration = custom.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView) });
	using view = createView(sessions, storage, custom);
	await view.initialize();
	custom.showCustomView('automations');
	const observed: string[] = [];
	using observer = autorun(reader => {
		const selected = view.codeHost.selection.read(reader);
		observed.push(custom.activeCustomView.read(reader)?.id ?? selectionId(selected)!);
	});
	view.openSession('second', 'second-thread');
	assert.deepEqual(observed.filter((destination, index) => index === 0 || destination !== observed[index - 1]), ['automations', 'session:second:second-thread']);
	await view.openPreviousSession();
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
	await view.openPreviousSession();
	assert.equal(custom.activeCustomView.get(), undefined);
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:first-thread');
	await view.openNextSession();
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
	await view.openNextSession();
	assert.equal(custom.activeCustomView.get(), undefined);
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:second:second-thread');
	assert.equal(view.canNavigateForward, false);
});

test('Opening the covered Session again and creating a draft each close the Custom View', async () => {
	using sessions = new FakeSessionService([session('first', 'first-thread')]);
	using storage = createTestStorage();
	using custom = new CustomViewService(undefined, new NullLoggerService(), storage);
	using registration = custom.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView) });
	using view = createView(sessions, storage, custom);
	await view.initialize();
	custom.showCustomView('automations');
	view.openSession('first', 'first-thread');
	assert.equal(custom.activeCustomView.get(), undefined);
	await view.openPreviousSession();
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
	const draft = view.openNewSession('New draft');
	assert.equal(custom.activeCustomView.get(), undefined);
	assert.equal(selectionId(view.codeHost.selection.get()), `untitled:${draft.untitledSessionId}`);
	await view.openPreviousSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:first-thread');
	await view.openPreviousSession();
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
});

test('Sessions window usage records the next start in application storage', () => {
	using storage = createTestStorage();
	const first = new SessionsWindowUsageService(storage);
	const second = new SessionsWindowUsageService(storage);
	assert.deepEqual([first.windowOpenCount, first.hadPriorWindowOpen, second.windowOpenCount, second.hadPriorWindowOpen], [1, false, 2, true]);
});

test('Custom View navigation supersedes a pending Thread open and survives automatic fallback', async () => {
	using sessions = new FakeSessionService([session('first', 'first-thread'), session('second', 'second-thread')]);
	using storage = createTestStorage();
	using custom = new CustomViewService(undefined, new NullLoggerService(), storage);
	using registration = custom.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView) });
	using view = createView(sessions, storage, custom);
	await view.initialize();
	const gate = new DeferredPromise<void>();
	sessions.prepareThread = async () => gate.p;
	const outcomes: string[] = [];
	using diagnostics = view.onDidFinishThreadOpen(({ outcome }) => outcomes.push(outcome));
	const pending = view.openThread('second', 'second-thread');
	const revision = view.navigationRevision;
	custom.showCustomView('automations');
	assert.ok(view.navigationRevision > revision, 'Covered conversation identity must not hide explicit navigation');
	await gate.complete();
	await pending;
	assert.deepEqual(outcomes, ['superseded']);
	assert.equal(sessions.active?.threadId, 'first-thread');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:first-thread');
	sessions.removeSession('first');
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
	view.openSession('second', 'second-thread');
	custom.showCustomView('automations');
	view.closeVisibleSelection(view.codeHost.selection.get()!);
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
	assert.equal(view.codeHost.selection.get()?.kind, 'untitled');
});

test('History skips a Custom View whose contribution was removed', async () => {
	using sessions = new FakeSessionService([session('first', 'first-thread'), session('second', 'second-thread')]);
	using storage = createTestStorage();
	using custom = new CustomViewService(undefined, new NullLoggerService(), storage);
	using registration = custom.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView) });
	using view = createView(sessions, storage, custom);
	await view.initialize();
	custom.showCustomView('automations');
	view.openSession('second', 'second-thread');
	registration.dispose();
	await view.openPreviousSession();
	assert.equal(custom.activeCustomView.get(), undefined);
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:first-thread');
	assert.equal(view.canNavigateBack, false);
});

test('History distinguishes stateful pages and skips a removed state within the same contribution', async () => {
	using sessions = new FakeSessionService([session('first', 'first-thread')]);
	using storage = createTestStorage();
	using custom = new CustomViewService(undefined, new NullLoggerService(), storage);
	const states = new Set(['pin-one', 'pin-two']);
	using registration = custom.registerCustomView({ id: 'canvas', ctor: new SyncDescriptor(TestCustomView), acceptsState: state => states.has(state) }, { restore: false });
	using view = createView(sessions, storage, custom);
	await view.initialize();
	custom.showCustomView('canvas', { state: 'pin-one' });
	custom.showCustomView('canvas', { state: 'pin-two' });
	await view.openPreviousSession();
	assert.equal(custom.activeCustomViewOpen.get()?.state, 'pin-one');
	await view.openNextSession();
	assert.equal(custom.activeCustomViewOpen.get()?.state, 'pin-two');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:first-thread');
	states.delete('pin-one');
	await view.openPreviousSession();
	assert.equal(custom.activeCustomView.get(), undefined);
	assert.equal(view.canNavigateBack, false);
});

test('welcome completion persists for a durable catalog and stays incomplete for drafts alone', async () => {
	using storage = createTestStorage();
	using drafts = new FakeSessionService([]);
	using draftView = createView(drafts, storage);
	await draftView.initialize();
	drafts.createNewSession('Draft');
	assert.equal(storage.getBoolean(WELCOME_COMPLETE_KEY, StorageScope.PROFILE, false), false);
	using catalog = new FakeSessionService([session('one', 'thread')]);
	using catalogView = createView(catalog, storage);
	await catalogView.initialize();
	assert.equal(storage.getBoolean(WELCOME_COMPLETE_KEY, StorageScope.PROFILE, false), true);
	using returning = createView(drafts, storage);
	await returning.initialize();
	assert.equal(storage.getBoolean(WELCOME_COMPLETE_KEY, StorageScope.PROFILE, false), true);
});

test('Sessions view service replaces visible sessions on open and Back/Forward navigation', async () => {
	using sessions = new FakeSessionService([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);

	await view.initialize();
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:session-1:thread-1']);

	view.openSession('session-2', 'thread-2');
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:session-2:thread-2']);
	assert.equal(view.canNavigateBack, true);
	assert.equal(view.canNavigateForward, false);

	let projectedNavigation: readonly [boolean, boolean] | undefined;
	using navigationListener = view.onDidChange(() => {
		projectedNavigation = [view.canNavigateBack, view.canNavigateForward];
	});
	await view.openPreviousSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:session-1:thread-1');
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:session-1:thread-1']);
	assert.equal(view.canNavigateForward, true);
	assert.deepEqual(projectedNavigation, [false, true]);

	await view.openNextSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:session-2:thread-2');

	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:session-2:thread-2']);
});

test('Code retains and reopens directoryless conversations through session navigation', async () => {
	const legacy = session('legacy', 'legacy-root');
	const bound = copySession(session('bound', 'bound-root'), { workspace: { authorityId: 'local', root: '/workspace' } });
	using sessions = new FakeSessionService([legacy, bound]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	await view.openThread('bound', 'bound-root', { sideBySide: true });
	view.openSession('legacy', 'legacy-root');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:legacy:legacy-root');

	view.setAgentWindowMode('code');
	assert.ok(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).some(selection => selectionId(selection) === 'session:legacy:legacy-root'));
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:legacy:legacy-root');
	view.openSession('bound', 'bound-root');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:bound:bound-root');
	await view.openThread('legacy', 'legacy-root');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:legacy:legacy-root');
	await view.openPreviousSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:bound:bound-root');
	await view.openNextSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:legacy:legacy-root');

	view.setAgentWindowMode('chat');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:legacy:legacy-root');
});

test('a side Thread retains its source slot and restores both slots from workspace state', async () => {
	const root = session('session', 'source');
	using sessions = new FakeSessionService([copySession(root, {
		chats: [...root.chats.get(), { threadId: 'side', origin: { type: 'root' }, status: 'active' }],
	})]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	const sourcePane = view.activePane.get()!;
	await view.openThread('session', 'side', { sideBySide: true });
	const sidePane = view.activePane.get()!;
	assert.notEqual(sourcePane.id, sidePane.id);
	assert.equal(sidePane.kind, 'detached');
	assert.equal(view.gridHost.chat.get(), sidePane.chat.get());
	assert.deepEqual(sidePane.tabs.visibleChatTabs.get(), [sidePane.chat.get()]);
	assert.equal(sourcePane.session.get(), sidePane.session.get());
	assert.equal(sourcePane.chat.get()?.threadId, 'source');
	assert.equal(sidePane.chat.get()?.threadId, 'side');
	assert.equal(view.panes.get()[0], sourcePane);
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:session:source', 'session:session:side']);
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:session:side');

	view.openSession('session', 'source');
	await view.openThread('session', 'side');
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:session:source', 'session:session:side']);
	using restored = createView(sessions, storage);
	await restored.initialize();
	assert.deepEqual(restored.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:session:source', 'session:session:side']);
	assert.equal(selectionId(restored.codeHost.selection.get()), 'session:session:side');
	restored.closeVisibleSelection(restored.codeHost.selection.get()!);
	assert.deepEqual(restored.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:session:source']);
});

test('clearing a side chat replaces its own slot without displacing either neighbor', async () => {
	const root = session('session', 'main');
	using sessions = new FakeSessionService([copySession(root, {
		chats: [...root.chats.get(), { threadId: 'side', origin: { type: 'root' }, status: 'active' }],
	}), session('right', 'other')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	await view.openThread('session', 'side', { sideBySide: true });
	await view.openThread('right', 'other', { sideBySide: true });
	await view.openThread('session', 'side');
	const [left, , right] = view.codePanes.get();
	await view.clearChat('session', 'side');
	assert.equal(view.codePanes.get().length, 3);
	assert.equal(view.codePanes.get()[0], left);
	assert.equal(view.codePanes.get()[2], right);
	assert.equal(view.activePane.get(), view.codePanes.get()[1]);
	assert.equal(view.codeHost.selection.get()?.kind, 'untitled');
	assert.equal(sessions.untitledSessions.length, 1);
	assert.equal(sessions.startNewSessionCalls, 0);
});

test('clearing a chat respects navigation during archive and keeps the source on rejection', async () => {
	const gate = new DeferredPromise<void>();
	const started = new DeferredPromise<void>();
	using sessions = new FakeSessionService([session('first', 'main'), session('second', 'other')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	sessions.archiveChat = async () => { throw new Error('Offline'); };
	await assert.rejects(view.clearChat('first', 'main'), /Offline/);
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:main');
	sessions.archiveChat = async () => {
		await started.complete();
		await gate.p;
		sessions.removeSession('first');
	};
	const clearing = view.clearChat('first', 'main');
	await started.p;
	await view.openThread('second', 'other');
	await gate.complete();
	await clearing;
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:second:other');
	assert.equal(sessions.untitledSessions.length, 0);
});

test('deletion retires every slot and visit for a session and activates the nearest surviving left pane', async () => {
	const target = session('target', 'main');
	using sessions = new FakeSessionService([session('first', 'root'), session('left', 'root'), copySession(target, {
		chats: [...target.chats.get(), { threadId: 'side', origin: { type: 'root' }, status: 'active' }],
	}), session('right', 'root')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	await view.openThread('left', 'root', { sideBySide: true });
	await view.openThread('target', 'main', { sideBySide: true });
	await view.openThread('target', 'side', { sideBySide: true });
	await view.openThread('right', 'root', { sideBySide: true });
	await view.openThread('target', 'side');
	assert.ok(view.getLastViewedAt({ sessionId: 'target', threadId: 'side' }));
	await sessions.deleteSession('target');
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:first:root', 'session:left:root', 'session:right:root']);
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:left:root');
	assert.equal(sessions.active?.session.sessionId, 'left');
	assert.equal(view.getLastViewedAt({ sessionId: 'target', threadId: 'main' }), undefined);
	assert.equal(view.getLastViewedAt({ sessionId: 'target', threadId: 'side' }), undefined);
	assert.ok(view.getLastViewedAt({ sessionId: 'right', threadId: 'root' }));
	assert.ok(!view.recentSessions.some(entry => entry.sessionId === 'target'));
	await view.openPreviousSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:right:root');
	await view.openNextSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:left:root');
	using restored = createView(sessions, storage);
	await restored.initialize();
	assert.equal(selectionId(restored.codeHost.selection.get()), 'session:left:root');
	assert.ok(!restored.recentSessions.some(entry => entry.sessionId === 'target'));
});

test('deleting the last visible session opens a draft without uncovering a custom view', async () => {
	using sessions = new FakeSessionService([session('first', 'root'), session('unopened', 'root')]);
	using storage = createTestStorage();
	using custom = new CustomViewService(undefined, new NullLoggerService(), storage);
	using registration = custom.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView) });
	using view = createView(sessions, storage, custom);
	await view.initialize();
	custom.showCustomView('automations');
	await sessions.deleteSession('first');
	assert.equal(view.codeHost.selection.get()?.kind, 'untitled');
	assert.equal(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).length, 1);
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
	await view.reopenLastClosedItem();
	assert.equal(view.codeHost.selection.get()?.kind, 'untitled');
});

test('opening a native Chat validates the thread before revealing it and preserves the Code selection', async () => {
	using sessions = new FakeSessionService([session('code', 'root'), session('chat', 'message', 'chat')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	const code = view.codeHost.selection.get();
	const opened: (string | undefined)[] = [];
	using command = CommandsRegistry.register(SHOW_ASH_CHAT_COMMAND, () => {
		const selection = view.chatSelection.get();
		opened.push(selection?.kind === 'thread' ? selection.threadId : undefined);
	});
	await assert.rejects(view.openAshChat('code', 'root'), /unavailable/);
	await assert.rejects(view.openAshChat('chat', 'missing'), /unavailable/);
	await view.openAshChat('chat', 'message');
	assert.deepEqual(opened, ['message']);
	assert.equal(view.codeHost.selection.get(), code);
});

test('active chat follows the visible mode and retains the session when switching threads', async () => {
	const first = session('chat', 'first', 'chat');
	using sessions = new FakeSessionService([session('code', 'root'), copySession(first, { chats: [...first.chats.get(), ...session('chat', 'second').chats.get()] })]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	view.selectChatThread('chat', 'first');
	const active = view.activePane.get()!;
	const observed: (string | undefined)[] = [];
	using watch = autorun(reader => { observed.push(view.activePane.read(reader)?.chat.read(reader)?.threadId); });
	view.selectChatThread('chat', 'second');
	assert.equal(view.activePane.get(), active);
	assert.equal(active.session.get()!.mainChat.get()?.threadId, 'first');
	assert.equal(observed.at(-1), 'second');
	view.setAgentWindowMode('code');
	assert.equal(observed.at(-1), 'root');
	view.setAgentWindowMode('chat');
	assert.equal(observed.at(-1), 'second');
	view.openChatDraft();
	assert.equal(observed.at(-1), undefined);
});

test('confirmed compact deletion recovers the draft without a mounted chat or changing Code', async () => {
	using sessions = new FakeSessionService([session('code', 'root'), session('chat', 'message')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	view.selectChatThread('chat', 'message');
	writeNewChatDraftState(storage, { text: 'unsent', contexts: [] }, 'ash-chat:message');
	await sessions.deleteSession('chat');
	const draft = view.chatSelection.get();
	assert.ok(draft?.kind === 'draft');
	assert.equal(draft.recoveredFromThreadId, 'message');
	assert.equal(readNewChatDraftState(storage, `ash-chat:untitled:${draft.id}`)?.text, 'unsent');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:code:root');
	assert.equal(sessions.active?.session.sessionId, 'code');
	assert.ok(!storage.get('sessions.chat.ashSelection', StorageScope.WORKSPACE)?.includes('message'));
});

test('Chat revisions keep their own pane identities and only the active version is restored', async () => {
	const root = session('shared', 'main', 'chat');
	const revision = (threadId: string) => ({
		threadId, origin: { type: 'rewind' as const, parentThreadId: 'main', parentSequence: 1, beforeTurnId: 'turn' }, status: 'active' as const,
	});
	using sessions = new FakeSessionService([copySession(root, { chats: [...root.chats.get(), revision('retry'), revision('edit')] }), session('other', 'source', 'chat')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	using binding = observePaneMounts(view, []);
	await view.initialize();
	view.selectChatThread('shared', 'main');
	view.setChatSource(ASH_CHAT_SOURCE);
	const left = view.compactPane;
	await view.openChatVersion(left, 'retry', true);
	const right = view.compactPane;
	assert.notEqual(right, left);
	assert.deepEqual(view.panes.get(), [left, right]);
	view.selectChatThread('shared', 'edit', left);
	assert.equal(view.compactPane, right);
	assert.equal(selectionId(left.selection.get()), 'session:shared:edit');
	assert.equal(selectionId(right.selection.get()), 'session:shared:retry');
	await view.openChatVersion(right, 'edit', true);
	assert.equal(view.compactPane, left);
	assert.equal(view.panes.get().length, 2);
	view.setChatSource(undefined);
	view.setChatSource(ASH_CHAT_SOURCE);
	assert.deepEqual(view.panes.get(), [left, right]);
	view.closeChatPane(left);
	assert.equal(view.compactPane, right);
	assert.deepEqual(view.panes.get(), [right]);
	using restored = createView(sessions, storage);
	assert.equal(selectionId(restored.compactPane.selection.get()), 'session:shared:retry');
	await view.openChatVersion(right, 'main', true);
	view.selectChatThread('other', 'source');
	assert.equal(view.panes.get().length, 1);
	assert.equal(selectionId(view.compactPane.selection.get()), 'session:other:source');
});

test('a late catalog miss cannot supersede another Chat selection', async () => {
	const gate = new DeferredPromise<void>();
	const lookup = new DeferredPromise<void>();
	using sessions = new class extends FakeSessionService {
		async resolveSessions() { await lookup.complete(); await gate.p; }
	}([session('old', 'first', 'chat'), session('new', 'second', 'chat')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	view.selectChatThread('old', 'first');
	using mounted = autorun(reader => { view.compactPane.selection.read(reader); });
	sessions.removeSession('old');
	await lookup.p;
	view.selectChatThread('new', 'second');
	await gate.complete();
	await Promise.resolve();
	assert.equal(selectionId(view.compactPane.selection.get()), 'session:new:second');
	assert.equal(sessions.untitledSessions.length, 0);
});

test('an offline compact catalog keeps the selected identity and the draft until reconnect', async () => {
	using sessions = new FakeSessionService([session('chat', 'root')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	view.selectChatThread('chat', 'root');
	const reference = view.chatSelection.get();
	sessions.primaryCatalogReady = false;
	sessions.removeSession('chat');
	await Promise.resolve();
	assert.equal(view.chatSelection.get(), reference);
	assert.equal(sessions.untitledSessions.length, 0);
});

test('a thread read miss removes just that thread and preserves its sibling and recent visit', async () => {
	const root = session('shared', 'main');
	using sessions = new FakeSessionService([copySession(root, { chats: [...root.chats.get(), { threadId: 'side', origin: { type: 'root' }, status: 'active' }] })]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	await view.openSession('shared', 'main');
	await view.openThread('shared', 'side', { sideBySide: true });
	assert.equal(view.recoverMissingThread('shared', 'side'), true);
	assert.equal(view.recoverMissingThread('shared', 'side'), false);
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:shared:main']);
	assert.equal(sessions.active?.threadId, 'main');
	assert.deepEqual(view.recentSessions.map(entry => entry.threadId), ['main']);
	assert.equal(view.canNavigateBack, false);
	await view.reopenLastClosedItem();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:shared:main');
});

test('Sessions view navigation skips references that are no longer available', async () => {
	using sessions = new FakeSessionService([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	view.openSession('session-2', 'thread-2');

	sessions.removeSession('session-1');

	assert.equal(view.canNavigateBack, false);
	await view.openPreviousSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:session-2:thread-2');
});

test('an explicit session open supersedes a pending Back without losing the intervening visit', async () => {
	using sessions = new FakeSessionService([session('first', 'root'), session('second', 'root'), session('third', 'root')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	const reveal = new DeferredPromise<void>();
	view.recordEntryNavigation('conversation', () => reveal.p, true);
	await view.openSession('first', 'root');
	await view.openSession('second', 'root');

	const back = view.openPreviousSession();
	await view.openSession('third', 'root');
	await reveal.complete();
	await back;
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:third:root');
	assert.equal(view.canNavigateForward, false);
	await view.openPreviousSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:second:root');
	await view.openNextSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:third:root');
});

test('Back cannot supersede a newer thread while the provider prepares it', async () => {
	using sessions = new FakeSessionService([session('first', 'root'), session('second', 'root'), session('third', 'root')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	const reveal = new DeferredPromise<void>();
	const prepare = new DeferredPromise<void>();
	sessions.prepareThread = () => prepare.p;
	view.recordEntryNavigation('conversation', () => reveal.p, true);
	await view.openSession('first', 'root');
	await view.openSession('second', 'root');

	const back = view.openPreviousSession();
	const opening = view.openThread('third', 'root');
	await reveal.complete();
	await back;
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:second:root');
	assert.equal(view.canNavigateForward, false);
	await prepare.complete();
	await opening;
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:third:root');
});

test('Back skips a Session removed while its history entry is opening', async () => {
	using sessions = new FakeSessionService([session('first', 'root'), session('removed', 'root'), session('last', 'root')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	const first = view.codeHost.selection.get()!;
	const reveal = new DeferredPromise<void>();
	let reveals = 0;
	view.recordEntryNavigation('conversation', async () => {
		reveals++;
		await reveal.p;
		view.activateSelection(first, { source: 'history' });
	}, true);
	await view.openSession('removed', 'root');
	await view.openSession('last', 'root');

	const back = view.openPreviousSession();
	assert.equal(reveals, 1);
	await sessions.deleteSession('removed');
	await reveal.complete();
	await back;

	assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:root');
	assert.equal(view.canNavigateBack, false);
	assert.equal(view.canNavigateForward, true);
	await view.openNextSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:last:root');
});

test('Sessions view records window-local untitled sessions without creating durable state', async () => {
	using sessions = new FakeSessionService([]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();

	const draft = view.openNewSession('Draft task');

	assert.equal(selectionId(view.codeHost.selection.get()), `untitled:${draft.untitledSessionId}`);
	assert.equal(sessions.startNewSessionCalls, 0);
});

test('new Sessions replace the active slot and preserve siblings across navigation history', async () => {
	using sessions = new FakeSessionService([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using storage = createTestStorage();
	const visible = sessions.sessions.map(session => ({ kind: 'session', sessionId: session.sessionId, threadId: session.chats.get()[0]!.threadId }));
	storage.store('sessions.viewState', JSON.stringify({
		version: 2, drafts: [], visible, active: 0,
	}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	using view = createView(sessions, storage);
	await view.initialize();
	view.activateSelection(view.codePanes.get().flatMap(pane => pane.selection.get() ?? [])[1]!);
	assert.equal(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).length, 2);

	const first = view.openNewSession('First draft');
	const second = view.openNewSession('Second draft');
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:session-1:thread-1', `untitled:${second.untitledSessionId}`]);
	await view.openPreviousSession();
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:session-1:thread-1', `untitled:${first.untitledSessionId}`]);
	await view.openNextSession();
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:session-1:thread-1', `untitled:${second.untitledSessionId}`]);
});

for (const target of ['active', 'inactive', 'untitled'] as const) {
	test(`opening the ${target} Session from a restored split preserves siblings`, async () => {
		using sessions = new FakeSessionService([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
		using storage = createTestStorage();
		const visible = [
			{ kind: 'session', sessionId: 'session-1', threadId: 'thread-1' },
			{ kind: 'session', sessionId: 'session-2', threadId: 'thread-2' },
			{ kind: 'untitled', session: { untitledSessionId: 'saved-draft', title: 'Draft', workspace: { type: 'current' } } },
		];
		storage.store('sessions.viewState', JSON.stringify({
			version: 2, drafts: [visible[2]!.session], visible, active: 0,
		}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		using view = createView(sessions, storage);
		await view.initialize();
		assert.equal(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).length, 3);

		if (target === 'untitled') {
			view.openUntitledSession('saved-draft');
		} else {
			const index = target === 'active' ? 1 : 2;
			view.openSession(`session-${index}`, `thread-${index}`);
		}

		const expected = {
			active: 'session:session-1:thread-1',
			inactive: 'session:session-2:thread-2',
			untitled: 'untitled:saved-draft',
		}[target];
		assert.deepEqual({ visible: view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), active: selectionId(view.codeHost.selection.get()) }, {
			visible: ['session:session-1:thread-1', 'session:session-2:thread-2', 'untitled:saved-draft'], active: expected,
		});
	});
}

test('pane focus and closing a pane preserve the remaining split while history navigation replaces the active slot', async () => {
	using sessions = new FakeSessionService([session('session-1', 'thread-1'), session('session-2', 'thread-2'), session('session-3', 'thread-3')]);
	using storage = createTestStorage();
	const visible = sessions.sessions.map(session => ({ kind: 'session', sessionId: session.sessionId, threadId: session.chats.get()[0]!.threadId }));
	storage.store('sessions.viewState', JSON.stringify({
		version: 2, drafts: [], visible, active: 0,
	}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	using view = createView(sessions, storage);
	await view.initialize();
	view.activateSelection(view.codePanes.get().flatMap(pane => pane.selection.get() ?? [])[1]!);
	assert.equal(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).length, 3);
	view.closeVisibleSelection(view.codeHost.selection.get()!);
	assert.deepEqual({ visible: view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), active: selectionId(view.codeHost.selection.get()) }, {
		visible: ['session:session-1:thread-1', 'session:session-3:thread-3'], active: 'session:session-3:thread-3',
	});
	await view.openPreviousSession();
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:session-1:thread-1', 'session:session-2:thread-2']);
});

test('Recent visits persist as deduplicated conversation identities without changing Back and Forward', async () => {
	using sessions = new FakeSessionService([session('first', 'root'), session('second', 'root'), session('third', 'root')]);
	using storage = createTestStorage();
	{
		using view = createView(sessions, storage);
		await view.initialize();
		view.openSession('second', 'root');
		view.openSession('third', 'root');
		view.openSession('second', 'root');
		await view.openPreviousSession();
		assert.equal(selectionId(view.codeHost.selection.get()), 'session:third:root');
		await view.openPreviousSession();
		assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:root');
		view.openSession('first', 'root');
		await view.openPreviousSession();
		assert.equal(selectionId(view.codeHost.selection.get()), 'session:second:root');
		assert.ok(view.getLastViewedAt({ sessionId: 'first', threadId: 'root' }));
		assert.deepEqual(view.recentSessions, [
			{ sessionId: 'first', threadId: 'root' },
			{ sessionId: 'second', threadId: 'root' },
			{ sessionId: 'third', threadId: 'root' },
		]);
	}
	using restored = createView(sessions, storage);
	await restored.initialize();
	assert.deepEqual(restored.recentSessions.map(entry => entry.sessionId), ['first', 'second', 'third']);
	assert.ok(restored.getLastViewedAt({ sessionId: 'first', threadId: 'root' }));
});

test('Viewing activity in a detached Thread clears its unread group without navigating', async () => {
	const main = session('main', 'root');
	const detached = session('detached', 'root');
	const catalog = [main, copySession(detached, {
		chats: [
			copyChat(detached.chats.get()[0]!, { updatedAt: new Date(200) }),
			copyChat(detached.chats.get()[0]!, { threadId: 'sibling', updatedAt: new Date(200) }),
		],
	})];
	using sessions = new FakeSessionService(catalog);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();

	for (const item of catalog) {
		assert.ok(item instanceof SessionModel);
		item.bindCatalog(createLastViewedReader(storage));
	}
	const unreadThreads = () => groupSessionsForPicker(catalog, view.recentSessions).unread.map(item => item.threadId);
	assert.deepEqual(unreadThreads(), ['root', 'sibling']);
	const revision = view.navigationRevision;
	const recent = view.recentSessions;
	const entry = { sessionId: 'detached', threadId: 'root' };
	view.markVisibleThreadViewed(entry);

	assert.equal(view.getLastViewedAt(entry), 200);
	assert.deepEqual(unreadThreads(), ['sibling']);
	assert.equal(view.navigationRevision, revision);
	assert.deepEqual(view.recentSessions, recent);
});

test('Restoring a Session window keeps the Forward destination from the saved recency order', async () => {
	using sessions = new FakeSessionService([session('first', 'root'), session('second', 'root')]);
	using storage = createTestStorage();
	{
		using view = createView(sessions, storage);
		await view.initialize();
		view.openSession('first', 'root');
		view.openSession('second', 'root');
		await view.openPreviousSession();
		assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:root');
	}
	using restored = createView(sessions, storage);
	await restored.initialize();
	assert.equal(restored.canNavigateForward, true);
	await restored.openNextSession();
	assert.equal(selectionId(restored.codeHost.selection.get()), 'session:second:root');
});

test('Back and Forward can revisit a custom page after restoring the window', async () => {
	using sessions = new FakeSessionService([session('first', 'root')]);
	using storage = createTestStorage();
	using custom = new CustomViewService(undefined, new NullLoggerService(), storage);
	using registration = custom.registerCustomView({ id: 'automations', ctor: new SyncDescriptor(TestCustomView) });
	{
		using view = createView(sessions, storage, custom);
		await view.initialize();
		custom.showCustomView('automations');
		view.openSession('first', 'root');
	}
	using restored = createView(sessions, storage, custom);
	await restored.initialize();
	await restored.openPreviousSession();
	assert.equal(custom.activeCustomView.get()?.id, 'automations');
	await restored.openNextSession();
	assert.equal(custom.activeCustomView.get(), undefined);
	assert.equal(selectionId(restored.codeHost.selection.get()), 'session:first:root');
});

test('Reopen Closed Chat or Session restores the closed pane in place and consumes the entry', async () => {
	using sessions = new FakeSessionService([session('first', 'root'), session('middle', 'root'), session('last', 'root')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	using services = new InstantiationService();
	using contexts = new ContextKeyService();
	contexts.setContext('isSessionsWindow', true);
	contexts.setContext('sessions.agentWindowMode', 'code');
	services.registerInstance(IContextKeyService, contexts);
	services.registerInstance(ISessionsService, view);
	using commands = new CommandService(services);
	await view.initialize();
	await view.openThread('middle', 'root', { sideBySide: true });
	await view.openThread('last', 'root', { sideBySide: true });
	view.activateSelection(view.codePanes.get().flatMap(pane => pane.selection.get() ?? [])[1]!);

	await commands.executeCommand('sessionsViewPane.closeSession');
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:first:root', 'session:last:root']);
	await commands.executeCommand('sessions.reopenLastClosedItem');
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:first:root', 'session:middle:root', 'session:last:root']);
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:middle:root');

	view.activateSelection(view.codePanes.get().flatMap(pane => pane.selection.get() ?? [])[0]!);
	await commands.executeCommand('sessions.reopenLastClosedItem');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:root');
});

test('Reopening a displaced Session restores its pane without replacing the focused sibling', async () => {
	using sessions = new FakeSessionService([session('first', 'root'), session('second', 'root')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	await view.openThread('second', 'root', { sideBySide: true });
	view.openNewSession('Replacement draft');
	view.activateSelection(view.codePanes.get().flatMap(pane => pane.selection.get() ?? [])[0]!);

	await view.reopenLastClosedItem();
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:first:root', 'session:second:root']);
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:second:root');
	view.activateSelection(view.codePanes.get().flatMap(pane => pane.selection.get() ?? [])[0]!);
	await view.reopenLastClosedItem();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:root');
});

test('The Sessions reopen shortcut yields to editor tools and other windows', () => {
	const shortcut = KeybindingsRegistry.getKeybindings().find(rule =>
		rule.kind === KeybindingRuleKind.Command && rule.command === 'sessions.reopenLastClosedItem');
	assert.ok(shortcut?.when);
	assert.equal(shortcut.priority, KeybindingWeight.SessionsContrib);

	const inSessions = { [IsSessionsWindowContext.key]: true };
	for (const [values, expected] of [
		[inSessions, true],
		[{ ...inSessions, 'sessions.editorTool': 'files' }, false],
		[{}, false],
	] as const) {
		assert.equal(shortcut.when.evaluate({ getValue: key => Reflect.get(values, key) }), expected);
	}
});

test('Reopening a closed pane leaves later navigation in control and can be retried', async () => {
	using sessions = new FakeSessionService([session('first', 'root'), session('closed', 'root')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	await view.openThread('closed', 'root', { sideBySide: true });
	view.closeVisibleSelection(view.codeHost.selection.get()!);

	const preparing = new DeferredPromise<void>();
	sessions.prepareThread = () => preparing.p;
	const reopening = view.reopenLastClosedItem();
	const draft = view.openNewSession('New task', { sideBySide: true });
	await preparing.complete();
	await reopening;
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:first:root', `untitled:${draft.untitledSessionId}`]);

	await view.reopenLastClosedItem();
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:first:root', 'session:closed:root', `untitled:${draft.untitledSessionId}`]);
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:closed:root');
});

test('Sessions view replaces a visible draft when it materializes', async () => {
	using sessions = new FakeSessionService([]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	const draft = view.openNewSession('Draft task');

	const active = await sessions.materializeUntitledSession(draft.untitledSessionId);
	sessions.promoteUntitledSession(draft.untitledSessionId, active);

	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), ['session:materialized-1:materialized-thread-1']);
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:materialized-1:materialized-thread-1');
});

test('closing the last draft does not reopen a previously closed durable Session', async () => {
	using sessions = new FakeSessionService([session('session-1', 'thread-1')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	const draft = view.openNewSession('Draft task');
	const draftKey = `untitled:${draft.untitledSessionId}`;
	writeNewChatDraftState(storage, { text: 'Unsent draft', contexts: [] }, draftKey);
	writeNewChatDraftState(storage, { text: 'Durable conversation draft', contexts: [] }, 'thread-1');

	view.closeVisibleSelection(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).find(selection => selection.kind === 'untitled' && selection.session.untitledSessionId === draft.untitledSessionId)!);

	assert.equal(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).length, 1);
	assert.equal(view.codePanes.get().flatMap(pane => pane.selection.get() ?? [])[0]?.kind, 'untitled');
	assert.notEqual(selectionId(view.codePanes.get().flatMap(pane => pane.selection.get() ?? [])[0]), draftKey);
	assert.equal(readNewChatDraftState(storage, draftKey), undefined);
	assert.equal(readNewChatDraftState(storage, 'thread-1')?.text, 'Durable conversation draft');
});

test('Chat and Code keep only the current empty composers and skip abandoned ones in history', async () => {
	using sessions = new FakeSessionService([session('first', 'root')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	for (let i = 0; i < 3; i++) view.openChatDraft();
	const chat = view.chatSelection.get();
	assert.ok(chat?.kind === 'draft');
	view.setAgentWindowMode('code');
	view.openNewSession();
	view.openNewSession('', { projectId: 'project' });
	const code = view.openNewSession();
	assert.deepEqual(sessions.untitledSessions.map(draft => draft.untitledSessionId), [code.untitledSessionId, chat.id]);
	assert.deepEqual(new SessionDraftsService(view, constObservable(true), sessions, storage).sections.get(), []);
	await view.openPreviousSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:first:root');
	assert.equal(view.canNavigateForward, false);
	assert.deepEqual(loadSessionGridState(storage)?.drafts.map(draft => draft.untitledSessionId), [chat.id]);
	assert.equal(sessions.startNewSessionCalls, 0);
});

test('failed draft saves leave no parked session and preserve the active composer', () => {
	using storage = createTestStorage();
	using sessions = new FakeSessionService([]);
	const current = sessions.createNewSession('Current').composer!;
	const drafts = new SessionDraftsService(undefined, constObservable(true), sessions, storage);
	assert.throws(() => drafts.save({ text: '  ', contexts: [] }, current), /empty session draft/);
	storage.store = () => { throw new Error('Storage unavailable'); };
	assert.throws(() => drafts.save({ text: 'Notes', contexts: [] }, current), /Storage unavailable/);
	assert.deepEqual(sessions.untitledSessions, [current]);
	assert.equal(sessions.activeUntitledSession, current);
});

test('Chat text and Code attachments survive navigation and reload until cleared or sent', async () => {
	using storage = createTestStorage();
	const input = { text: 'keep this', contexts: [] };
	const attachment = { text: '', contexts: [{ id: 'file', kind: 'file' as const, name: 'report.txt', content: 'content' }] };
	let chatId: string;
	let codeId: string;
	{
		using sessions = new FakeSessionService([]);
		using view = createView(sessions, storage);
		await view.initialize();
		view.openChatDraft();
		const chat = view.chatSelection.get();
		assert.ok(chat?.kind === 'draft');
		chatId = chat.id;
		const seen: string[][] = [];
		const drafts = new SessionDraftsService(view, constObservable(true), sessions, storage);
		using subscription = autorun(reader => seen.push(drafts.sections.read(reader).flatMap(section => section.items.map(item => item.id))));
		writeNewChatDraftState(storage, input, `ash-chat:untitled:${chatId}`);
		assert.deepEqual(seen, [[]]);
		view.openChatDraft();
		assert.deepEqual(seen.at(-1), [chatId]);
		view.setAgentWindowMode('code');
		const code = view.openNewSession();
		codeId = code.untitledSessionId;
		writeNewChatDraftState(storage, attachment, `untitled:${codeId}`);
		assert.deepEqual(seen.at(-1), [chatId]);
		view.recordEntryNavigation('customize', async () => { }, false);
		assert.deepEqual(seen.at(-1), [codeId, chatId]);
		assert.equal(drafts.sections.get()[0]?.items[0]?.title, 'Attachments');
		view.recordEntryNavigation('code', async () => { }, true);
		assert.deepEqual(seen.at(-1), [chatId]);
		view.setAgentWindowMode('chat');
		assert.deepEqual(seen.at(-1), [codeId, chatId]);
		view.setAgentWindowMode('code');
		view.openNewSession();
		assert.deepEqual(seen.at(-1), [codeId, chatId]);
		await storage.flush();
	}
	using sessions = new FakeSessionService([]);
	using restored = createView(sessions, storage);
	await restored.initialize();
	const drafts = new SessionDraftsService(restored, constObservable(true), sessions, storage);
	assert.deepEqual(drafts.sections.get().flatMap(section => section.items.map(item => item.id)).sort(), [chatId, codeId].sort());
	await restored.restoreChatSelection({ kind: 'draft', id: chatId });
	assert.deepEqual(readNewChatDraftState(storage, `ash-chat:untitled:${chatId}`), input);
	writeNewChatDraftState(storage, { text: '  ', contexts: [] }, `ash-chat:untitled:${chatId}`);
	restored.openChatDraft();
	assert.ok(!sessions.untitledSessions.some(draft => draft.untitledSessionId === chatId));
	await restored.openUntitledSession(codeId);
	assert.deepEqual(readNewChatDraftState(storage, `untitled:${codeId}`), attachment);
	sessions.promoteUntitledSession(codeId, await sessions.materializeUntitledSession(codeId));
	assert.deepEqual(drafts.sections.get(), []);
});

test('organizing and discarding parked Chat drafts use the compact input store', async () => {
	using sessions = new FakeSessionService([]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	const actions = new SessionActionsService(undefined, sessions, storage, {} as IChatSessionNavigationService, {} as ISessionsListModelService, {} as ISessionGroupsService);
	const input = { text: 'Pending Chat message', contexts: [] };
	const drafts = new SessionDraftsService(view, constObservable(true), sessions, storage);
	const park = () => {
		view.openChatDraft(undefined, id => writeNewChatDraftState(storage, input, `ash-chat:untitled:${id}`));
		view.openChatDraft();
		const draft = drafts.sections.get()[0]?.items[0]?.draft;
		assert.ok(draft);
		return { untitledSessionId: draft.untitledSessionId };
	};
	const kept = park();
	const session = await actions.resolveTarget(kept).resolve();
	const threadId = session.rootThreadId;
	assert.deepEqual(readNewChatDraftState(storage, `ash-chat:${threadId}`), input);
	assert.equal(readNewChatDraftState(storage, `ash-chat:untitled:${kept.untitledSessionId}`), undefined);
	const removed = park();
	assert.ok(actions.discardDraft(removed));
	assert.equal(readNewChatDraftState(storage, `ash-chat:untitled:${removed.untitledSessionId}`), undefined);
	assert.deepEqual(drafts.sections.get(), []);
});

test('restore drops abandoned blanks but keeps editor owners, unreadable input and visible panes', async () => {
	using sessions = new FakeSessionService([]);
	using storage = createTestStorage();
	const drafts = ['abandoned', 'editor', 'unreadable', 'visible'].map(untitledSessionId => ({
		untitledSessionId, automaticTitle: true, title: 'New Chat', workspace: { type: 'current' }, projectId: 'project',
		model: { provider: 'test', model: 'model' },
	}));
	storage.store('sessions.viewState', JSON.stringify({
		version: 2, drafts, visible: [{ kind: 'untitled', session: drafts[3] }], active: 0,
	}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	storage.store('sessions.inputDraft:untitled:unreadable', '{', StorageScope.WORKSPACE, StorageTarget.MACHINE);
	using view = createView(sessions, storage);
	view.setDraftRetention(id => id === 'editor');
	await view.initialize();
	assert.deepEqual(loadSessionGridState(storage)?.drafts.map(draft => draft.untitledSessionId).sort(), ['editor', 'unreadable', 'visible']);
	const saved = new SessionDraftsService(view, constObservable(true), sessions, storage);
	assert.deepEqual(saved.sections.get().flatMap(section => section.items.map(item => item.id)), ['unreadable']);
	assert.equal(selectionId(view.codeHost.selection.get()), 'untitled:visible');
});

test('Code releases empty placeholders and keeps occupied drafts when their editor groups close', async () => {
	using sessions = new FakeSessionService([session('session-1', 'thread-1')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	view.setAgentWindowMode('code');
	const openPlaceholder = (): string => {
		view.closeVisibleSelection(view.codeHost.selection.get()!);
		const selection = view.codeHost.selection.get();
		assert.ok(selection?.kind === 'untitled');
		return selection.session.untitledSessionId;
	};
	const unused = openPlaceholder();
	view.discardUnusedDraft(unused);
	assert.equal(view.codeHost.selection.get()?.kind, 'untitled');
	await view.openSession('session-1', 'thread-1');
	assert.equal(sessions.untitledSessions.length, 0);

	const edited = openPlaceholder();
	writeNewChatDraftState(storage, { text: 'Unsent draft', contexts: [] }, `untitled:${edited}`);
	await view.openSession('session-1', 'thread-1');
	view.discardUnusedDraft(edited);
	assert.deepEqual(sessions.untitledSessions.map(draft => draft.untitledSessionId), [edited]);
	await view.openPreviousSession();
	assert.equal(selectionId(view.codeHost.selection.get()), `untitled:${edited}`);
});

test('an explicit draft chosen during catalog loading remains active', async () => {
	const pending = new DeferredPromise<void>();
	using sessions = new class extends FakeSessionService {
		override initialize(): Promise<void> { return pending.p; }
	}([]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	const initializing = view.initialize();
	const chosen = view.openNewSession('Chosen draft');
	await pending.complete();
	await initializing;
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), [`untitled:${chosen.untitledSessionId}`]);
});

test('the session owner keeps one active selection and one navigation history', async () => {
	using sessions = new FakeSessionService([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	const draft = view.openNewSession('Draft');
	view.openSession('session-2', 'thread-2');
	await view.openPreviousSession();
	assert.equal(selectionId(view.codeHost.selection.get()), `untitled:${draft.untitledSessionId}`);
	assert.equal(view.canNavigateForward, true);
	await view.openPreviousSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:session-1:thread-1');
	await view.openNextSession();
	await view.openNextSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:session-2:thread-2');
});

test('background first send materializes its history entry without replacing a later selection', async () => {
	using sessions = new FakeSessionService([]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	const pending = view.openNewSession('Sending draft');
	const later = view.openNewSession('Later draft');
	const active = await sessions.materializeUntitledSession(pending.untitledSessionId);
	sessions.promoteUntitledSession(pending.untitledSessionId, active);
	assert.deepEqual(view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), [`untitled:${later.untitledSessionId}`]);
	await view.openPreviousSession();
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:materialized-1:materialized-thread-1');
});

test('a delayed conversation open does not steal focus from a newer choice', async () => {
	const pending = new DeferredPromise<void>();
	using sessions = new class extends FakeSessionService {
		override async prepareThread(): Promise<void> {
			await pending.p;
		}
	}([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	const opening = view.openThread('session-2', 'thread-2');
	view.openSession('session-1', 'thread-1');
	await pending.complete();
	await opening;
	assert.equal(sessions.active?.threadId, 'thread-1');
	assert.equal(selectionId(view.codeHost.selection.get()), 'session:session-1:thread-1');
});

test('catalog notifications do not replace the foreground draft', async () => {
	using sessions = new FakeSessionService([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	view.closeVisibleSelection(view.codeHost.selection.get()!);
	const draft = selectionId(view.codeHost.selection.get());
	sessions.selectThread('session-2', 'thread-2');
	assert.equal(selectionId(view.codeHost.selection.get()), draft);
});

test('Sessions reads the current creationKind field', () => {
	const draft = { untitledSessionId: 'saved-creation', title: 'Draft', workspace: { type: 'current' } };
	const session = readUntitledSession({ ...draft, creationKind: 'slides' })!;
	assert.equal(session.creationKind, 'slides');
	using storage = createTestStorage();
	saveSessionGridState(storage, { references: [{ kind: 'untitled', untitledSessionId: session.untitledSessionId }], active: 0 }, [session]);
	assert.deepEqual(loadSessionGridState(storage)?.drafts, [session]);
	assert.equal(readUntitledSession({ ...draft, creationKind: 'unknown' }), undefined);
});

test('the session grid stores drafts from both composers together', () => {
	using storage = createTestStorage();
	const chatDraft = { untitledSessionId: 'chat-draft', title: 'Chat draft', mode: 'chat', workspace: { type: 'current' } } as const;
	const codeDraft = { untitledSessionId: 'code-draft', title: 'Code draft', mode: 'code', workspace: { type: 'current' } } as const;
	storage.store('sessions.chat.ashSelection', JSON.stringify({ kind: 'draft', id: chatDraft.untitledSessionId }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	storage.store('sessions.viewState', JSON.stringify({
		version: 2, drafts: [chatDraft, codeDraft], active: 0,
		visible: [chatDraft, codeDraft].map(session => ({ kind: 'untitled', session })),
	}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	const grid = loadSessionGridState(storage)!;
	assert.deepEqual(grid.drafts, [chatDraft, codeDraft]);
	assert.deepEqual(grid.visible.map(storedReference), [chatDraft, codeDraft].map(draft => ({ kind: 'untitled', untitledSessionId: draft.untitledSessionId })));
	assert.equal(grid.active, 0);
});

test('Sessions restores one order, active selection and draft identities after restart', async () => {
	using storage = createTestStorage();
	using sessions = new FakeSessionService([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	const chatDraft = { kind: 'untitled', session: { untitledSessionId: 'saved-chat', title: 'Chat draft', workspace: { type: 'current' } } };
	const firstCode = { kind: 'untitled', session: { untitledSessionId: 'saved-code-first', title: 'New code session', workspace: { type: 'current' }, automaticTitle: true, modelDefaults: { workspace: null, effort: 'high' } } };
	const secondCode = { kind: 'untitled', session: { untitledSessionId: 'saved-code-second', title: 'Second Code draft', workspace: { type: 'current' } } };
	storage.store('sessions.viewState', JSON.stringify({
		version: 2, drafts: [chatDraft.session, firstCode.session, secondCode.session], visible: [{ kind: 'session', sessionId: 'session-1', threadId: 'thread-1' }, chatDraft, { kind: 'session', sessionId: 'session-2', threadId: 'thread-2' }, firstCode, secondCode], active: 1,
	}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	using view = createView(sessions, storage);
	await view.initialize();
	view.activateSelection(view.codePanes.get().flatMap(pane => pane.selection.get() ?? [])[0]!);
	const expected = { visible: view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), active: selectionId(view.codeHost.selection.get()) };
	assert.deepEqual(expected.visible, ['session:session-1:thread-1', 'untitled:saved-chat', 'session:session-2:thread-2', 'untitled:saved-code-first', 'untitled:saved-code-second']);
	await storage.flush();
	using nextCatalog = new FakeSessionService([session('session-2', 'thread-2'), session('session-1', 'thread-1')]);
	using restored = createView(nextCatalog, storage);
	await restored.initialize();
	assert.deepEqual({ visible: restored.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), active: selectionId(restored.codeHost.selection.get()) }, expected);
	assert.equal(JSON.parse(storage.get('sessions.viewState', StorageScope.WORKSPACE)!).version, 2);
	assert.deepEqual(nextCatalog.untitledSessions.map(draft => draft.title).sort(), ['Chat draft', 'New code session', 'Second Code draft']);
	assert.deepEqual(nextCatalog.untitledSessions.find(draft => draft.untitledSessionId === firstCode.session.untitledSessionId), firstCode.session);
});

test('Sessions restoration prunes unavailable conversations and persists materialized identities', async () => {
	using storage = createTestStorage();
	using sessions = new FakeSessionService([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	const draft = { untitledSessionId: 'saved-draft', title: 'Send this', workspace: { type: 'current' as const } };
	storage.store('sessions.viewState', JSON.stringify({
		version: 2, drafts: [draft], visible: [{ kind: 'session', sessionId: 'session-1', threadId: 'thread-1' }, { kind: 'session', sessionId: 'session-2', threadId: 'thread-2' }, { kind: 'untitled', session: draft }], active: 2,
	}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	using view = createView(sessions, storage);
	await view.initialize();
	const materialized = await sessions.materializeUntitledSession(draft.untitledSessionId);
	sessions.promoteUntitledSession(draft.untitledSessionId, materialized);
	await storage.flush();
	using nextCatalog = new FakeSessionService([session('session-1', 'thread-1'), materialized.session]);
	using restored = createView(nextCatalog, storage);
	await restored.initialize();
	assert.deepEqual({ visible: restored.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), active: selectionId(restored.codeHost.selection.get()), drafts: nextCatalog.untitledSessions }, {
		visible: ['session:session-1:thread-1', 'session:materialized-1:materialized-thread-1'], active: 'session:materialized-1:materialized-thread-1', drafts: [],
	});
});

test('a choice during catalog loading supersedes the saved foreground selection', async () => {
	using storage = createTestStorage();
	using sessions = new FakeSessionService([]);
	using view = createView(sessions, storage);
	await view.initialize();
	view.openNewSession('Saved Chat');
	view.openNewSession('Saved Code');
	await storage.flush();
	const pending = new DeferredPromise<void>();
	using nextCatalog = new class extends FakeSessionService {
		override initialize(): Promise<void> { return pending.p; }
	}([]);
	using restored = createView(nextCatalog, storage);
	const initializing = restored.initialize();
	const choice = restored.openNewSession('Chosen during startup');
	const savedRaw = storage.get('sessions.viewState', StorageScope.WORKSPACE);
	await storage.flush();
	assert.equal(storage.get('sessions.viewState', StorageScope.WORKSPACE), savedRaw);
	await pending.complete();
	await initializing;
	assert.deepEqual({ visible: restored.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), active: selectionId(restored.codeHost.selection.get()) }, {
		visible: [`untitled:${choice.untitledSessionId}`], active: `untitled:${choice.untitledSessionId}`,
	});
});

test('invalid persisted Sessions arrangements are rejected at service creation', () => {
	using storage = createTestStorage();
	using sessions = new FakeSessionService([]);
	const draft = { untitledSessionId: 'draft', title: 'Draft', workspace: { type: 'current' }, automaticTitle: true, modelDefaults: { workspace: null, effort: 'high' } };
	for (const reference of [
		{ kind: 'session', sessionId: '', threadId: 'thread' },
		{ kind: 'untitled', session: { ...draft, workspace: { type: 'ssh', root: '/workspace' } } },
		{ kind: 'untitled', session: { ...draft, automaticTitle: false } },
		{ kind: 'untitled', session: { ...draft, modelDefaults: { ...draft.modelDefaults, effort: 'invalid' } } },
	]) {
		storage.store('sessions.viewState', JSON.stringify({
			version: 2, drafts: [], visible: [reference], active: 0,
		}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		assert.throws(() => createView(sessions, storage), /Invalid stored/);
	}
});

test('an unavailable catalog restores local drafts and preserves unresolved conversation references', async () => {
	using storage = createTestStorage();
	using sessions = new FakeSessionService([session('session-1', 'thread-1')]);
	const draft = { untitledSessionId: 'saved-local-draft', title: 'Local draft', workspace: { type: 'current' as const } };
	storage.store('sessions.viewState', JSON.stringify({
		version: 2, drafts: [draft], visible: [{ kind: 'session', sessionId: 'session-1', threadId: 'thread-1' }, { kind: 'untitled', session: draft }], active: 1,
	}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	using view = createView(sessions, storage);
	await view.initialize();
	await storage.flush();
	using disconnected = new class extends FakeSessionService {
		override readonly state: SessionsManagementState = 'error';
	}([]);
	using restored = createView(disconnected, storage);
	await restored.initialize();
	assert.deepEqual(restored.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), [`untitled:${draft.untitledSessionId}`]);
	await storage.flush();
	const saved = JSON.parse(storage.get('sessions.viewState', StorageScope.WORKSPACE)!);
	assert.deepEqual(saved.visible.map((reference: { kind: string; sessionId?: string; session?: ISessionComposerState; }) => reference.kind === 'session' ? reference.sessionId : reference.session!.untitledSessionId), ['session-1', draft.untitledSessionId]);
	assert.doesNotThrow(() => restored.closeVisibleSelection(restored.codeHost.selection.get()!));
	assert.equal(restored.codeHost.selection.get()?.kind, 'untitled');
});

class FakeSessionService implements ISessionsManagementService {
	declare readonly _serviceBrand: undefined;
	getSessions() { return [...this.sessions]; }
	getSession(resource: string | import('../../../base/common/uri.js').URI): ISession | undefined {
		return this.sessions.find(session => typeof resource === 'string' ? session.sessionId === resource : session.resource.toString() === resource.toString());
	}
	readonly pendingArchives = constObservable<ReadonlySet<string>>(new Set());
	completeBackgroundSend(): never { throw new Error('Unexpected background send'); }
	readonly navigationRevision = 0;
	primaryCatalogReady = true;
	private readonly _onDidChange = new Emitter<void>();
	private readonly deleted = new Emitter<string>();
	readonly onDidChangeSessions = Event.None;
	getDraftSession() { return undefined; }
	getSessionForChatResource() { return undefined; }

	createNewChatInSession(): never { throw new Error('Unexpected chat'); }
	sendRequest(): never { throw new Error('Unexpected request'); }
	readonly onDidReplaceSession = Event.None;
	readonly onWillSendRequest = Event.None;
	readonly onDidStartSession = Event.None;
	readonly onDidRunSessionAction = Event.None;
	readonly onDidDeleteSession = this.deleted.event;
	private _sessions: readonly ISession[];
	private _active: IActiveSessionThread | undefined;
	private _untitledSessions: readonly ISessionComposerState[] = [];
	private activeUntitledSessionId: string | undefined;
	private nextMaterializedId = 1;

	readonly onDidChange = this._onDidChange.event;
	private readonly targets = observableValue<ReadonlyMap<string, { readonly sessionId: SessionId; readonly threadId: ThreadId; }>>(this, new Map());
	getSessionReplacement(id: string) { return this.targets.get().get(id); }
	getReplacedDraft() { return undefined; }
	readonly state: SessionsManagementState = 'ready';
	readonly error = undefined;
	startNewSessionCalls = 0;

	constructor(sessions: readonly ISession[]) {
		this._sessions = sessions;
		const first = sessions[0];
		const thread = first?.chats.get()[0];
		this._active = first && thread ? { session: first, threadId: thread.threadId } : undefined;
	}

	get sessions(): readonly ISession[] { return this._sessions; }
	get active(): IActiveSessionThread | undefined { return this._active; }
	get untitledSessions(): readonly ISessionComposerState[] { return this._untitledSessions; }
	get activeUntitledSession(): ISessionComposerState | undefined { return this._untitledSessions.find(session => session.untitledSessionId === this.activeUntitledSessionId); }

	whenDirectoriesReady(): Promise<void> { return Promise.resolve(); }

	async initialize(): Promise<void> { }
	async refresh(): Promise<void> { }
	async readCatalog(sessionId: SessionId): Promise<ISession | undefined> { return this.sessions.find(session => session.sessionId === sessionId); }
	async listAgents(): Promise<readonly import('../../../workbench/services/chat/common/chatService.js').ChatAgent[]> { return []; }
	registerThreadRequestHandler(): never { throw new Error('Unexpected project Bot registration'); }
	async prepareThread(): Promise<void> { }
	async openThread(sessionId: SessionId, threadId: ThreadId): Promise<void> { this.selectThread(sessionId, threadId); }

	selectThread(sessionId: SessionId, threadId: ThreadId): void {
		const session = this._sessions.find(candidate => candidate.sessionId === sessionId);
		if (!session?.chats.get().some(thread => thread.threadId === threadId)) throw new Error('Thread unavailable');
		this._active = { session, threadId };
		this.activeUntitledSessionId = undefined;
		this._onDidChange.fire();
	}
	async interruptThread(): Promise<void> { }

	createNewSession(...[title, , , activate = true, forkSource, options]: Parameters<ISessionsManagementService['createNewSession']>) {
		const draft: ISessionComposerState = {
			untitledSessionId: generateUuid(), title: title ?? 'New session', automaticTitle: title === undefined ? true : undefined,
			forkSource, projectId: options?.projectId, mode: options?.mode, model: undefined, agent: undefined, workspace: { type: 'current' },
		};
		this._untitledSessions = [draft, ...this._untitledSessions];
		if (activate) this.activeUntitledSessionId = draft.untitledSessionId;
		this._onDidChange.fire();
		return createDraftSession(draft);
	}

	async resolveNewSessionTarget() { return { providerId: 'test', workspace: { type: 'current' as const } }; }

	selectUntitledSession(untitledSessionId: string): void {
		if (!this._untitledSessions.some(session => session.untitledSessionId === untitledSessionId)) throw new Error('Draft unavailable');
		this.activeUntitledSessionId = untitledSessionId;
		this._onDidChange.fire();
	}

	restoreUntitledSession(session: ISessionComposerState): void {
		this._untitledSessions = [session, ...this._untitledSessions];
		this._onDidChange.fire();
	}

	discardUntitledSession(untitledSessionId: string): void {
		this._untitledSessions = this._untitledSessions.filter(session => session.untitledSessionId !== untitledSessionId);
		if (this.activeUntitledSessionId === untitledSessionId) this.activeUntitledSessionId = undefined;
		this._onDidChange.fire();
	}

	canEditUntitledSessionContext(): boolean { return false; }

	setUntitledSessionCreationKind(): never { throw new Error('Unexpected artifact draft edit'); }
	setUntitledSessionCreationDocument(): never { throw new Error('Unexpected artifact draft edit'); }
	setUntitledSessionModel(_untitledSessionId: string, _model: ModelRef): void { }
	setUntitledSessionDefaultModel(_untitledSessionId: string, _model: ModelRef | undefined): void { }
	setUntitledSessionReasoningEffort() { }
	setUntitledSessionAgent(_untitledSessionId: string, _agent: import('../../../workbench/services/chat/common/chatService.js').ChatAgent | undefined): void { }
	setUntitledSessionProject(): never { throw new Error('Unexpected draft project edit'); }
	setUntitledSessionWorkspace(): void { throw new Error('Unexpected workspace edit'); }
	async resolveUntitledSessionWorkspace(): Promise<undefined> { return undefined; }
	invalidatePreparedThread(): void { throw new Error('Unexpected missing thread'); }
	cancelUntitledSessionPreparation(): void { throw new Error('Unexpected preparation cancellation'); }
	async materializeUntitledSession(_untitledSessionId: string): Promise<IActiveSessionThread> {
		const id = this.nextMaterializedId++;
		const durable = session(`materialized-${id}`, `materialized-thread-${id}`);
		return { session: durable, threadId: durable.chats.get()[0]!.threadId };
	}
	promoteUntitledSession(untitledSessionId: string, active: IActiveSessionThread): void {
		this.targets.set(new Map([...this.targets.get(), [untitledSessionId, { sessionId: active.session.sessionId, threadId: active.threadId }]]));
		this._untitledSessions = this._untitledSessions.filter(session => session.untitledSessionId !== untitledSessionId);
		this._sessions = [active.session, ...this._sessions];
		this._active = active;
		if (this.activeUntitledSessionId === untitledSessionId) this.activeUntitledSessionId = undefined;
		this._onDidChange.fire();
	}
	async ensureActiveThread(): Promise<IActiveSessionThread> { throw new Error('Not implemented'); }
	async startNewSession(): Promise<IActiveSessionThread> { this.startNewSessionCalls++; throw new Error('Not implemented'); }
	async stopSession(): Promise<void> { }
	async archiveSession(): Promise<void> { }
	async archiveChat(sessionId: SessionId, threadId: ThreadId): Promise<void> {
		this._sessions = this._sessions.map(session => session.sessionId === sessionId ? copySession(session, {
			chats: session.chats.get().map(chat => chat.threadId === threadId ? copyChat(chat, { status: 'archived' }) : chat),
		}) : session);
		this._onDidChange.fire();
	}
	async renameSession(): Promise<never> { throw new Error('Unexpected rename'); }
	async deleteSession(sessionId: string): Promise<void> {
		this._sessions = this._sessions.filter(session => session.sessionId !== sessionId);
		if (this._active?.session.sessionId === sessionId) this._active = undefined;
		this.deleted.fire(sessionId);
		this._onDidChange.fire();
	}
	async unarchiveSession(): Promise<void> { }
	async setModel(): Promise<void> { }
	async setNextApprovalMode(_sessionId: SessionId, _approvalMode: ApprovalMode): Promise<void> { }

	removeSession(sessionId: SessionId): void {
		this._sessions = this._sessions.filter(session => session.sessionId !== sessionId);
		if (this._active?.session.sessionId === sessionId) this._active = undefined;
		this._onDidChange.fire();
	}

	dispose(): void { this.deleted.dispose(); this._onDidChange.dispose(); }
	[Symbol.dispose](): void { this.dispose(); }
}

function session(sessionId: SessionId, threadId: ThreadId, windowMode?: ISession['windowMode']): ISession {
	return createSession({
		sessionId,
		windowMode,
		title: sessionId,
		status: 'active',
		nextApprovalMode: 'manual',
		chats: [{ threadId, origin: { type: 'root' }, status: 'active' }],
	});
}

function selectionId(selection: SessionsViewSelection | undefined): string {
	if (!selection) return 'none';
	return selection.kind === 'session'
		? `session:${selection.active.session.sessionId}:${selection.active.threadId}`
		: `untitled:${selection.session.untitledSessionId}`;
}

test('closing a visible sibling supersedes a pending open of that conversation', async () => {
	const pending = new DeferredPromise<void>();
	using sessions = new class extends FakeSessionService {
		override async prepareThread(): Promise<void> {
			await pending.p;
		}
	}([session('first', 'first-thread'), session('second', 'second-thread')]);
	using storage = createTestStorage();
	const visible = sessions.sessions.map(session => ({ kind: 'session', sessionId: session.sessionId, threadId: session.chats.get()[0]!.threadId }));
	storage.store('sessions.viewState', JSON.stringify({ version: 2, drafts: [], visible, active: 0 }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	using view = createView(sessions, storage);
	await view.initialize();
	const opening = view.openThread('second', 'second-thread');
	view.closeVisibleSelection(view.codePanes.get().flatMap(pane => pane.selection.get() ?? [])[1]!);
	await pending.complete();
	await opening;
	assert.deepEqual({ visible: view.codePanes.get().flatMap(pane => pane.selection.get() ?? []).map(selectionId), active: selectionId(view.codeHost.selection.get()) }, { visible: ['session:first:first-thread'], active: 'session:first:first-thread' });
});

test('a pinned pane retains its chat and pane-local closed tabs across ordinary opens', async () => {
	const root = session('first', 'root');
	using sessions = new FakeSessionService([copySession(root, {
		chats: [...root.chats.get(), { threadId: 'other', origin: { type: 'root' }, status: 'active' }],
	}), session('second', 'root')]);
	using storage = createTestStorage();
	using view = createView(sessions, storage);
	await view.initialize();
	await view.openThread('first', 'root');
	const pane = view.activePane.get()!;
	assert.equal(view.gridHost.content.get().kind, 'chat');
	const main = pane.chat.get()!;
	assert.equal(pane.tabs.shouldShowChatTabs.get(), true);
	await view.openThread('first', 'other');
	pane.tabs.close(main);
	assert.equal(pane.tabs.lastClosedChat, main);
	assert.equal(pane.tabs.shouldShowChatTabs.get(), false);
	const toggles: [string, boolean][] = [];
	using listener = view.onDidToggleSessionStickiness(({ session, sticky }) => toggles.push([session.sessionId, sticky]));
	view.toggleSessionStickiness();
	assert.deepEqual(toggles, [['first', true]]);
	await view.openThread('second', 'root');
	assert.equal(view.codePanes.get().length, 2);
	assert.equal(pane.chat.get()?.threadId, 'other');
	await view.openThread('first', 'root');
	assert.equal(view.activePane.get(), pane);
	assert.equal(pane.tabs.lastClosedChat, undefined);
	assert.equal(pane.tabs.shouldShowChatTabs.get(), true);
});
