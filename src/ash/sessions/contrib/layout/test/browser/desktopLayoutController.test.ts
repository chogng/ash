import { createDraftSession, copyChat, copySession, createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { DesktopLayoutController } from '../../browser/desktopLayoutController.js';
import { DOCS_EDITOR_ID } from '../../../../contrib/docs/common/docs.js';
import { LEGACY_CODE_BROWSER_STATE_KEY } from '../../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import { DeferredPromise, raceCancellationError } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ILogService, NullLoggerService } from '../../../../../platform/log/common/log.js';
import { LogService } from '../../../../../platform/log/common/logServiceImpl.js';
import { CustomViewService } from '../../../../services/customView/browser/customViewService.js';
import { ICustomViewService } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IWorkspaceContextService, type IWorkspace } from '../../../../../platform/workspace/common/workspace.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { TestConfigurationFiles } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { UserDataProfileService } from '../../../../../workbench/services/userDataProfile/browser/userDataProfileService.js';
import { IUserDataProfileService } from '../../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { ILifecycleService, LifecyclePhase } from '../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { AbstractLifecycleService } from '../../../../../workbench/services/lifecycle/common/lifecycleService.js';
import type { EditorWorkingSet, EditorWorkingSetTarget } from '../../../../../workbench/services/editor/common/editorWorkingSet.js';
import { ISessionsService, SessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { FILE_EDITOR_INPUT_ID } from '../../../../../workbench/contrib/files/common/files.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { emptyEditorServiceState } from '../../../../../workbench/test/common/testEditorService.js';
import { ConfigurationService } from '../../../../services/configuration/browser/configurationService.js';
import type { IActiveSessionThread, ISession, ISessionComposerState } from '../../../../../workbench/services/sessions/common/session.js';
import type { SessionWorkspaceSelection } from '../../../../../workbench/services/sessions/common/workspaceSelection.js';

const { isSessionTerminal } = await import('../../../../contrib/terminal/browser/sessionsTerminalContribution.js');
const { IEditorPart } = await import('../../../../../workbench/browser/parts/editor/editorPart.js');
const storageKey = 'sessions.singlePane.layoutState';

suite('DesktopLayoutController', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Chat groups wait for a pending Code restore and restore once per owner', async () => {
		using fixture = new LayoutFixture();
		fixture.storage.store('sessions.layout.conversationEditors', JSON.stringify({
			'files:chat': workingSet('files:chat', 'one.txt'),
			chat: workingSet('chat', 'two.txt'),
		}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		await initializeFixture(fixture);
		const pending = new DeferredPromise<void>();
		fixture.editor.pending = pending.p;
		const switching = fixture.open('b');
		await fixture.editor.started.p;
		fixture.conversation.set({ id: 'chat' }, undefined);
		const restoring = fixture.workingSets.whenSettled();
		await Promise.resolve();
		assert.equal(fixture.editor.applied.length, 1);
		await pending.complete();
		await Promise.all([switching, restoring]);
		fixture.conversation.set({ id: 'chat' }, undefined);
		await fixture.workingSets.whenSettled();
		assert.equal(fixture.editor.applied.length, 2);
		const saved = fixture.editor.current;
		assert.notEqual(saved, 'empty');
		if (saved !== 'empty') {
			assert.equal(saved.id, 'chat:chat');
			assert.equal(saved.groups.length, 2);
		}
		await fixture.storage.flush();
		assert.equal(fixture.storage.get('sessions.layout.conversationEditors', StorageScope.WORKSPACE), undefined);
	});

	test('hidden Canvas retention preserves split geometry while still capturing new tabs', async () => {
		using fixture = await createFixture();
		const initial = {
			...workingSet('initial'), groups: [
				{ ...workingSet('left', 'one.ts').groups[0]!, id: 1, size: 0.25 },
				{ ...workingSet('right', 'two.ts').groups[0]!, id: 2, size: 0.75 },
			]
		};
		fixture.editor.set(initial);
		await fixture.open('b'); await fixture.open('a');
		const retained = { resource: URI.parse('session-canvas:/live') };
		fixture.editor.groups = [{ inputs: [retained] }];
		using lease = fixture.workingSets.registerEditorToRetain(retained);
		fixture.editor.set({ ...initial, groups: initial.groups.map((group, index) => ({ ...group, size: 0.5, editors: index ? group.editors : [...group.editors, workingSet('new', 'new.ts').groups[0]!.editors[0]!] })) });
		fixture.editorVisible = false;
		await fixture.open('b'); await fixture.open('a');
		assert.notEqual(fixture.editor.current, 'empty');
		const restored = fixture.editor.current as EditorWorkingSet;
		assert.deepEqual(restored.groups.map(group => group.size), [0.25, 0.75]);
		assert.equal(restored.groups[0]!.editors.length, 2);
	});

	test(`session restores documents and panel visibility by its own owner`, async () => {
		using fixture = await createFixture(undefined);
		fixture.catalog.sessions = fixture.catalog.sessions.map(session => session.sessionId === 'a'
			? copySession(session, { chats: [...session.chats.get(), { threadId: 'peer', status: 'active', origin: { type: 'root' }, workspace: null }] })
			: session);
		fixture.editor.set(workingSet('main', 'main.ts'));
		fixture.editorVisible = true;
		fixture.auxiliaryVisible = false;
		await fixture.sessions.openSession('a', 'peer');
		await fixture.workingSets.whenSettled();
		assert.deepEqual(fixture.editor.current, 'empty');
		fixture.editor.set(workingSet('peer', 'peer.ts'));
		fixture.editorVisible = false;
		fixture.auxiliaryVisible = true;
		await fixture.open('b');
		fixture.editorVisible = true;
		fixture.auxiliaryVisible = false;
		await fixture.open('a');
		const key = 'session:["a","a-thread"]';
		assert.deepEqual(fixture.editor.current, workingSet(key, 'main.ts'));
		assert.deepEqual([fixture.editorVisible, fixture.auxiliaryVisible], [true, false]);
		assert.equal(fixture.workingSets.restoreState.get().owner?.chatResource?.path, '/a-thread');
		await fixture.sessions.openSession('a', 'peer');
		await fixture.workingSets.whenSettled();
		assert.deepEqual(fixture.editor.current, workingSet('session:["a","peer"]', 'peer.ts'));
		assert.deepEqual([fixture.editorVisible, fixture.auxiliaryVisible], [false, true]);
		await fixture.storage.flush();
		const saved = JSON.parse(fixture.storage.get(storageKey, StorageScope.WORKSPACE)!);
		using restored = await createFixture(saved);
		assert.deepEqual(restored.editor.current, workingSet(key, 'main.ts'));
		assert.deepEqual([restored.editorVisible, restored.auxiliaryVisible], [true, false]);
	});

	test('restoring an older Code working set removes page tabs and retains the selected file', async () => {
		const saved = workingSet('session:["b","b-thread"]', 'retained.ts');
		const file = saved.groups[0]!.editors[0]!;
		const page = (resource: string): typeof file => ({ input: { typeId: 'workbench.editorInput.resource', value: { resource } }, preview: false });
		const docsResource = { ...page('file:///old-docs.md'), input: { ...file.input, value: { resource: 'file:///old-docs.md', editorId: DOCS_EDITOR_ID } } };
		const docsPane = { ...page('file:///other-docs.md'), paneId: DOCS_EDITOR_ID };
		const wordPane = { ...page('file:///draft.docx'), paneId: DOCS_EDITOR_ID };
		const mixed = { ...saved, groups: [{ ...saved.groups[0]!, editors: [page('ash-design:/canvas'), docsResource, file, docsPane, wordPane], activeEditorIndex: 2 }] };
		using fixture = await createFixture([{ sessionResource: 'session:["b","b-thread"]', editorWorkingSet: mixed }]);
		await fixture.open('b');
		assert.deepEqual(fixture.editor.current, saved);
		await fixture.storage.flush();
		const persisted = JSON.parse(fixture.storage.get(storageKey, StorageScope.WORKSPACE)!);
		assert.deepEqual(persisted.find((entry: { sessionResource: string; }) => entry.sessionResource === 'session:["b","b-thread"]').editorWorkingSet, saved);
	});


	test('a new Code draft keeps files without adopting the previous session’s terminal', async () => {
		using fixture = await createFixture();
		const files = workingSet('session:["a","a-thread"]', 'a.ts');
		const terminal = { input: { typeId: 'workbench.editor.terminal', value: { resource: 'vscode-terminal:/fixture/1#Shell' } }, preview: false };
		const group = files.groups[0]!;
		const original = { ...files, groups: [{ ...group, editors: [...group.editors, terminal], activeEditorIndex: 1 }] };
		fixture.editor.set(original);
		const draft = fixture.sessions.openNewSession('Draft');
		await fixture.workingSets.whenSettled();
		assert.deepEqual(fixture.editor.current, { ...files, id: `untitled:${draft.untitledSessionId}` });
		await fixture.open('a');
		assert.deepEqual(fixture.editor.current, original);
		assert.equal(fixture.workingSets.hasDraftEditors(draft.untitledSessionId), true);
	});

	test('switching sessions restores their editors and layout visibility does not change selection', async () => {
		using fixture = await createFixture();
		fixture.editor.set(workingSet('a', 'a.ts'));
		await fixture.open('b');
		assert.equal(fixture.editor.current, 'empty');
		fixture.editor.set(workingSet('b', 'b.ts'));
		await fixture.open('a');
		assert.deepEqual(fixture.editor.current, workingSet('session:["a","a-thread"]', 'a.ts'));
		const restores = fixture.editor.applied.length;
		fixture.sessionsVisible = false;
		fixture.partsChanged.fire();
		fixture.sessionsVisible = true;
		fixture.partsChanged.fire();
		await fixture.workingSets.whenSettled();
		assert.equal(fixture.editor.applied.length, restores);
	});

	test('captures outgoing editors immediately and waits for the incoming workspace', async () => {
		using fixture = await createFixture();
		fixture.editor.set(workingSet('a', 'a.ts'));
		fixture.followWorkspace = false;
		fixture.sessions.openSession('b', 'b-thread');
		await fixture.workingSets.whenSettled();
		assert.equal(fixture.editor.applied.length, 0);
		await fixture.storage.flush();
		assert.deepEqual(JSON.parse(fixture.storage.get(storageKey, StorageScope.WORKSPACE)!).map((entry: { sessionResource: string; }) => entry.sessionResource), ['session:["a","a-thread"]']);
		fixture.workspace.updateWorkspace({ id: 'b', folders: [] });
		await fixture.workingSets.whenSettled();
		assert.equal(fixture.editor.current, 'empty');
	});

	test('editor restoration waits for directory hydration and does not settle against a source folder', async () => {
		using fixture = await createFixture();
		const directory = new DeferredPromise<void>();
		fixture.catalog.directoryReady = directory.p;
		fixture.catalog.sessions = fixture.catalog.sessions.map(session => session.sessionId === 'b' ? copySession(session, { chats: session.chats.get().map(chat => copyChat(chat, { workspace: { authorityId: 'local', root: '/managed/b' } })) }) : session);
		fixture.editor.set(workingSet('a', 'a.ts'));
		fixture.sessions.openSession('b', 'b-thread');
		fixture.workspace.updateWorkspace({ id: 'b', folders: [{ id: 'b-source', index: 0, name: 'source', uri: URI.file('/source/b') }] });
		let settled = false;
		const restoring = fixture.workingSets.whenSettled().then(() => { settled = true; });
		await Promise.resolve();
		assert.equal(settled, false);
		assert.equal(fixture.editor.applied.length, 0);
		fixture.workspace.updateWorkspace({ id: 'b', folders: [{ id: 'b-managed', index: 0, name: 'managed', uri: URI.file('/managed/b') }] });
		await directory.complete();
		await restoring;
		assert.equal(fixture.editor.current, 'empty');
	});

	for (const { label, file, typeId, requested } of [
		{ label: 'no files', file: undefined, requested: ['a'] },
		{ label: 'workspace resource inputs', file: 'workspace/a/local.ts', requested: ['a'] },
		{ label: 'workspace file editor inputs', file: 'workspace/a/local.ts', typeId: FILE_EDITOR_INPUT_ID, requested: ['a'] },
		{ label: 'files outside the workspace', file: 'workspace/b/other.ts', requested: undefined },
	]) {
		test(`restoring a working set with ${label} prepares the required directories`, async () => {
			const saved = workingSet('saved', file, typeId);
			using fixture = new LayoutFixture([{ sessionResource: 'session:["a","a-thread"]', editorWorkingSet: saved }]);
			fixture.followWorkspace = false;
			fixture.catalog.sessions = fixture.catalog.sessions.map(session => session.sessionId === 'a' ? copySession(session, {
				chats: session.chats.get().map(chat => copyChat(chat, { workspace: { authorityId: 'local', root: '/workspace/a' } })),
			}) : session);
			await fixture.sessions.initialize();
			fixture.sessions.openSession('a', 'a-thread');
			fixture.workspace.updateWorkspace({ id: 'a', folders: [{ id: 'workspace-a', index: 0, name: 'a', uri: URI.file('/workspace/a') }] });
			fixture.lifecycle.phase = LifecyclePhase.Restored;
			fixture.start();
			await fixture.workingSets.whenSettled();
			assert.deepEqual(fixture.catalog.directoryRequests, [requested]);
			assert.deepEqual(fixture.editor.applied, [saved]);
		});
	}

	test('switching selection cancels the old directory wait before restoring the latest session', async () => {
		using fixture = await createFixture();
		const directory = new DeferredPromise<void>();
		fixture.catalog.directoryReady = directory.p;
		fixture.editor.set(workingSet('a', 'a.ts'));
		fixture.sessions.openSession('b', 'b-thread');
		fixture.catalog.directoryReady = undefined;
		fixture.sessions.openSession('a', 'a-thread');
		await fixture.workingSets.whenSettled();
		assert.deepEqual(fixture.errors, []);
		assert.equal(fixture.editor.applied.length, 0);
		await directory.complete();
	});

	test('switching threads in one session during directory hydration restores the latest selection', async () => {
		const saved = workingSet('session:["b","b-second"]', 'retained.ts');
		using fixture = new LayoutFixture([{ sessionResource: saved.id, editorWorkingSet: saved }]);
		fixture.followWorkspace = false;
		fixture.catalog.sessions = fixture.catalog.sessions.map(session => session.sessionId === 'b' ? copySession(session, {
			chats: [
				copyChat(session.chats.get()[0]!, { workspace: { authorityId: 'local', root: '/managed/b/first' } }),
				{ threadId: 'b-second', status: 'active', origin: { type: 'root' }, workspace: { authorityId: 'local', root: '/managed/b/second' } },
			],
		}) : session);
		await initializeFixture(fixture);
		fixture.editor.set(workingSet('a', 'unsaved-source.ts'));
		const directory = new DeferredPromise<void>();
		const started = new DeferredPromise<void>();
		fixture.catalog.directoryReady = directory.p;
		const ready = fixture.catalog.whenDirectoriesReady.bind(fixture.catalog);
		fixture.catalog.whenDirectoriesReady = async signal => {
			if (!started.isSettled) { await started.complete(); }
			await ready(signal);
		};
		fixture.sessions.openSession('b', 'b-thread');
		fixture.workspace.updateWorkspace({ id: 'b', folders: [{ id: 'first', index: 0, name: 'first', uri: URI.file('/managed/b/first') }] });
		await started.p;
		assert.equal(fixture.editor.applied.length, 0);
		fixture.sessions.openSession('b', 'b-second');
		fixture.workspace.updateWorkspace({ id: 'b', folders: [{ id: 'second', index: 0, name: 'second', uri: URI.file('/managed/b/second') }] });
		await directory.complete();
		await fixture.workingSets.whenSettled();
		assert.deepEqual(fixture.editor.applied, [saved]);
		const selection = fixture.sessions.codeHost.selection.get();
		assert.equal(selection?.kind === 'session' ? selection.active.threadId : undefined, 'b-second');
		assert.deepEqual(fixture.errors, []);
		await fixture.storage.flush();
		const persisted = JSON.parse(fixture.storage.get(storageKey, StorageScope.WORKSPACE)!) as { sessionResource: string; editorWorkingSet: EditorWorkingSet; }[];
		assert.deepEqual(persisted.find(entry => entry.sessionResource === 'session:["a","a-thread"]')?.editorWorkingSet, workingSet('session:["a","a-thread"]', 'unsaved-source.ts'));
	});

	test('serializes rapid switches without attributing partially restored editors to the next session', async () => {
		using fixture = await createFixture();
		fixture.editor.set(workingSet('a', 'a.ts'));
		const pending = new DeferredPromise<void>();
		fixture.editor.pending = pending.p;
		fixture.sessions.openSession('b', 'b-thread');
		await fixture.editor.started.p;
		fixture.sessions.openSession('c', 'c-thread');
		fixture.sessions.openSession('a', 'a-thread');
		await pending.complete();
		await fixture.workingSets.whenSettled();
		assert.deepEqual(fixture.editor.applied, ['empty', workingSet('session:["a","a-thread"]', 'a.ts')]);
		assert.deepEqual(fixture.errors, []);
	});

	test('a covering entry retires an applying Thread restore before it can publish side-pane visibility', async () => {
		const saved = workingSet('session:["b","b-thread"]', 'b.ts');
		using fixture = await createFixture([{ sessionResource: saved.id, editorWorkingSet: saved, partVisibility: { editor: true, auxiliarybar: true } }]);
		const appliedBeforeSwitch = fixture.editor.applied.length;
		const pending = new DeferredPromise<void>();
		fixture.editor.started = new DeferredPromise<void>();
		fixture.editor.pending = pending.p;
		fixture.sessions.openSession('b', 'b-thread');
		await fixture.editor.started.p;
		fixture.sessionsVisible = false;
		await pending.complete();
		await fixture.workingSets.whenSettled();
		assert.deepEqual([fixture.editorVisible, fixture.auxiliaryVisible], [false, false]);
		assert.equal(fixture.workingSets.restoreState.get().owner?.chatResource?.path, '/a-thread');
		fixture.sessionsVisible = true;
		await fixture.workingSets.whenSettled();
		assert.deepEqual([fixture.editorVisible, fixture.auxiliaryVisible], [true, true]);
		assert.deepEqual(fixture.editor.applied.slice(appliedBeforeSwitch), [saved]);
		assert.deepEqual(fixture.errors, []);
	});

	test('editor restoration preserves explicit visibility', async () => {
		using fixture = await createFixture();
		fixture.editor.set(workingSet('a', 'a.ts'));
		await fixture.open('b');
		fixture.editor.set(workingSet('b', 'b.ts'));
		fixture.editorVisible = false;
		await fixture.open('a');
		assert.equal(fixture.editorVisible, false);
	});

	test('retains the primary editor while Design covers Sessions and defers Code restoration until it returns', async () => {
		using fixture = await createFixture();
		fixture.sessionsVisible = false;
		fixture.editorVisible = true;
		fixture.editor.set('empty');
		fixture.sessions.openSession('b', 'b-thread');
		await fixture.workingSets.whenSettled();
		assert.deepEqual({ restores: fixture.editor.applied, editorVisible: fixture.editorVisible }, { restores: [], editorVisible: true });
		fixture.sessionsVisible = true;
		fixture.partsChanged.fire();
		await fixture.workingSets.whenSettled();
		assert.deepEqual(fixture.editor.applied, ['empty']);
	});

	test('restores persisted tabs on startup without revealing a hidden editor', async () => {
		using fixture = await createFixture([{ sessionResource: 'session:["a","a-thread"]', editorWorkingSet: workingSet('saved', 'saved.ts') }]);
		assert.deepEqual({ editors: fixture.editor.current, visible: fixture.editorVisible }, { editors: workingSet('saved', 'saved.ts'), visible: false });
		await fixture.storage.flush();
		assert.deepEqual(JSON.parse(fixture.storage.get(storageKey, StorageScope.WORKSPACE)!)[0].editorWorkingSet, workingSet('session:["a","a-thread"]', 'saved.ts'));
	});

	test('keeps the legacy Browser snapshot until it captures a document working set', async () => {
		using fixture = new LayoutFixture();
		fixture.storage.store(LEGACY_CODE_BROWSER_STATE_KEY, 'legacy', StorageScope.WORKSPACE, StorageTarget.MACHINE);
		fixture.start();
		await fixture.workingSets.checkpoint();
		assert.equal(fixture.storage.get(LEGACY_CODE_BROWSER_STATE_KEY, StorageScope.WORKSPACE), 'legacy');

		await fixture.sessions.initialize();
		await fixture.open('a');
		fixture.editor.set(workingSet('a', 'restored.ts'));
		await fixture.workingSets.checkpointEntry();
		assert.equal(fixture.storage.get(LEGACY_CODE_BROWSER_STATE_KEY, StorageScope.WORKSPACE), undefined);
		const [entry] = JSON.parse(fixture.storage.get(storageKey, StorageScope.WORKSPACE)!);
		assert.deepEqual(entry.editorWorkingSet, workingSet('session:["a","a-thread"]', 'restored.ts'));
	});

	test('catalog readiness does not discard editor state before local Code drafts are restored', async () => {
		using fixture = new LayoutFixture([{ sessionResource: 'untitled:draft-0', editorWorkingSet: workingSet('saved', 'saved.ts') }]);
		fixture.lifecycle.phase = LifecyclePhase.Ready;
		fixture.start();
		fixture.sessions.openNewSession('Saved draft');
		await fixture.sessions.initialize();
		await fixture.workingSets.whenSettled();
		fixture.lifecycle.phase = LifecyclePhase.Restored;
		await fixture.storage.flush();
		assert.deepEqual(fixture.editor.current, workingSet('saved', 'saved.ts'));
	});

	for (const outcome of ['bound', 'unavailable', 'switched'] as const) {
		test(`saved draft waits for its workspace projection (${outcome})`, async () => {
			const projection = new DeferredPromise<IWorkspace>();
			const saved = workingSet('saved', 'saved.ts');
			using fixture = new LayoutFixture([{ sessionResource: 'untitled:draft-0', editorWorkingSet: saved }]);
			const root = '/draft';
			fixture.sessions.openNewSession('Saved draft', { workspace: { type: 'local', root } });
			const empty: IWorkspace = { id: 'host', folders: [] };
			const mounted: IWorkspace = { ...empty, folders: [{ id: 'draft', uri: URI.file(root), name: 'draft', index: 0 }] };
			const addedFolders: string[] = [];
			using workspaceChanged = fixture.workspace.onDidChangeWorkspaceFolders(event => {
				addedFolders.push(...event.added.map(folder => folder.uri.path));
			});
			fixture.workspace.updateWorkspace(empty, projection.p);
			fixture.lifecycle.phase = LifecyclePhase.Ready;
			fixture.start();
			await Promise.resolve();
			assert.deepEqual(fixture.editor.applied, []);

			if (outcome === 'switched') {
				await fixture.open('b');
			}
			await projection.complete(outcome === 'unavailable' ? empty : mounted);
			await fixture.workingSets.whenSettled();
			assert.equal(fixture.workspace.getWorkspace().id, outcome === 'switched' ? 'b' : 'host');
			assert.deepEqual(fixture.workspace.getWorkspace().folders.map(folder => folder.uri.path), outcome === 'bound' ? [root] : []);
			assert.deepEqual(addedFolders, outcome === 'bound' ? [root] : []);
			assert.deepEqual(fixture.editor.applied, outcome === 'switched' ? [] : [saved]);
			assert.deepEqual(fixture.errors, []);
		});
	}

	test(`materializing a session draft carries live editors and panel visibility into the created owner`, async () => {
		using fixture = await createFixture(undefined);
		const draft = fixture.sessions.openNewSession('Draft');
		await fixture.workingSets.whenSettled();
		fixture.editor.set(workingSet('draft', 'draft.ts'));
		fixture.editorVisible = true;
		fixture.catalog.promoteUntitledSession(draft.untitledSessionId, { session: fixture.catalog.sessions[1]!, threadId: 'b-thread' });
		await fixture.workingSets.whenSettled();
		assert.equal(fixture.editor.applied.length, 0);
		await fixture.open('c');
		fixture.editorVisible = false;
		await fixture.open('b');
		assert.deepEqual(fixture.editor.current, workingSet('session:["b","b-thread"]', 'draft.ts'));
		assert.equal(fixture.editorVisible, true);
	});

	test('archiving a session removes its persisted editor state', async () => {
		using fixture = await createFixture();
		fixture.editor.set(workingSet('a', 'a.ts'));
		await fixture.open('b');
		fixture.catalog.remove('a');
		await fixture.workingSets.whenSettled();
		await fixture.storage.flush();
		assert.deepEqual(JSON.parse(fixture.storage.get(storageKey, StorageScope.WORKSPACE)!).map((entry: { sessionResource: string; }) => entry.sessionResource), ['session:["b","b-thread"]']);
	});

	test('draft materialization during restoration preserves the created identity for later saves', async () => {
		using fixture = await createFixture();
		const draft = fixture.sessions.openNewSession('Draft');
		await fixture.workingSets.whenSettled();
		fixture.editor.set(workingSet('draft', 'draft.ts'));
		await fixture.open('c');
		const pending = new DeferredPromise<void>();
		fixture.editor.started = new DeferredPromise<void>();
		fixture.editor.pending = pending.p;
		fixture.sessions.openUntitledSession(draft.untitledSessionId);
		await fixture.editor.started.p;
		fixture.catalog.promoteUntitledSession(draft.untitledSessionId, { session: fixture.catalog.sessions[1]!, threadId: 'b-thread' });
		await pending.complete();
		await fixture.workingSets.whenSettled();
		await fixture.open('a');
		await fixture.open('b');
		assert.deepEqual(fixture.editor.current, workingSet('session:["b","b-thread"]', 'draft.ts'));
	});

	test('reports a failed restore and allows the next session switch to complete', async () => {
		using fixture = await createFixture();
		const pending = new DeferredPromise<void>();
		fixture.editor.pending = pending.p;
		fixture.sessions.openSession('b', 'b-thread');
		await fixture.editor.started.p;
		const failure = new Error('Could not restore the Files grid');
		await pending.error(failure);
		await fixture.workingSets.whenSettled();
		await fixture.open('c');
		assert.deepEqual(fixture.errors, ['Could not restore the editors for this session. See the Window log for details.']);
		assert.deepEqual(fixture.loggedErrors, [failure]);
		assert.equal(fixture.editor.current, 'empty');
	});

	test('disposal stops queued restores and persistence', async () => {
		using fixture = await createFixture();
		const pending = new DeferredPromise<void>();
		fixture.editor.pending = pending.p;
		fixture.sessions.openSession('b', 'b-thread');
		await fixture.editor.started.p;
		fixture.sessions.openSession('c', 'c-thread');
		fixture.workingSets.dispose();
		await pending.complete();
		await fixture.workingSets.whenSettled();
		fixture.editor.set(workingSet('later', 'later.ts'));
		assert.deepEqual({ applied: fixture.editor.applied, visible: fixture.editorVisible }, { applied: ['empty'], visible: false });
	});

	test('reload waits for an in-flight editor restore before saving session state', async () => {
		using fixture = await createFixture([{ sessionResource: 'session:["b","b-thread"]', editorWorkingSet: workingSet('saved', 'b.ts') }]);
		const pending = new DeferredPromise<void>();
		fixture.editor.pending = pending.p;
		fixture.sessions.openSession('b', 'b-thread');
		await fixture.editor.started.p;
		const joining = new DeferredPromise<void>();
		using listener = fixture.lifecycle.onWillShutdown(() => { void joining.complete(); });
		let closed = false;
		const closing = fixture.lifecycle.shutdown('reload').then(() => { closed = true; });
		await joining.p;
		assert.equal(closed, false);
		await pending.complete();
		await closing;
		const saved = JSON.parse(fixture.storage.get(storageKey, StorageScope.WORKSPACE)!) as { sessionResource: string; editorWorkingSet: EditorWorkingSet; }[];
		assert.deepEqual(saved.find(entry => entry.sessionResource === 'session:["b","b-thread"]')?.editorWorkingSet, workingSet('session:["b","b-thread"]', 'b.ts'));
	});

	test('completed shutdown stops storage refreshes from capturing released editor state', async () => {
		using fixture = await createFixture();
		fixture.editor.set(workingSet('session:["a","a-thread"]', 'saved.ts'));
		await fixture.lifecycle.shutdown('pageHide');
		const saved = fixture.storage.get(storageKey, StorageScope.WORKSPACE);
		assert.equal(fixture.workingSets.isDisposed, true);
		fixture.editor.set(workingSet('session:["a","a-thread"]', 'after-shutdown.ts'));
		await fixture.storage.flush();
		assert.equal(fixture.storage.get(storageKey, StorageScope.WORKSPACE), saved);
	});

	test('requires the Sessions dependency through the production creation path', () => {
		using services = new InstantiationService();
		assert.throws(() => services.createInstance(DesktopLayoutController), /sessionsService/);
	});
});

class TestEditors extends Disposable {
	public groups: { inputs: { resource: URI; }[]; }[] = [];
	public get documentGroups() { return this.groups; }
	public readonly filesDetailsOpen = false;
	public started = new DeferredPromise<void>();
	public current: EditorWorkingSetTarget = 'empty';
	public readonly applied: EditorWorkingSetTarget[] = [];
	public mergeWorkingSets(first: EditorWorkingSet, second: EditorWorkingSet) {
		return { ...first, groups: [...first.groups, ...second.groups] };
	}
	public pending: Promise<void> | undefined;
	public set(value: EditorWorkingSetTarget): void {
		this.current = value;
	}
	public activateDocumentGroup(): void { }
	public saveWorkingSet(id: string): EditorWorkingSet {
		return this.current === 'empty' ? workingSet(id) : { ...this.current, id };
	}
	public async applyWorkingSet(value: EditorWorkingSetTarget): Promise<void> {
		this.applied.push(value);
		this.set('empty');
		if (!this.started.isSettled) {
			await this.started.complete();
		}
		const pending = this.pending;
		this.pending = undefined;
		await pending;
		this.set(value);
	}
}

class TestCatalog extends Disposable {
	getSession(id: string) { return this.sessions.find(session => session.sessionId === id); }
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	public readonly onDidDeleteSession = Event.None;
	private readonly replaced = this._register(new Emitter<{ from: { sessionId: string; }; to: ISession; chat: { threadId: string; }; }>());
	public readonly onDidReplaceSession = this.replaced.event;
	private readonly targets = new Map<string, { sessionId: string; threadId: string; }>();
	getSessionReplacement(id: string) { return this.targets.get(id); }
	public sessions: readonly ISession[] = ['a', 'b', 'c'].map(id => createSession({ sessionId: id, title: id, status: 'active', nextApprovalMode: 'manual', chats: [{ threadId: `${id}-thread`, status: 'active', origin: { type: 'root' } }] }));
	private readonly draftModels = new Map<string, ISession>();
	public untitledSessions: readonly ISessionComposerState[] = [];
	public getDraftSession(id: string): ISession | undefined { return this.draftModels.get(id); }
	public active: IActiveSessionThread | undefined = { session: this.sessions[0]!, threadId: 'a-thread' };
	public activeUntitledSession: ISessionComposerState | undefined;
	public readonly state = 'ready';
	public readonly error = undefined;
	public directoryReady: Promise<void> | undefined;
	public readonly directoryRequests: (readonly string[] | undefined)[] = [];
	public async whenDirectoriesReady(signal?: AbortSignal, sessionIds?: readonly string[]): Promise<void> {
		this.directoryRequests.push(sessionIds);
		if (this.directoryReady) { await (signal ? raceCancellationError(this.directoryReady, signal) : this.directoryReady); }
		const previous = this.sessions;
		this.sessions = this.sessions.map(session => (!sessionIds || sessionIds.includes(session.sessionId)) && session.chats.get().some(chat => chat.workspace.get() === undefined)
			? copySession(session, { chats: session.chats.get().map(chat => copyChat(chat, { workspace: chat.workspace.get() ?? null })) })
			: session);
		if (this.sessions.some((session, index) => session !== previous[index])) this.changed.fire();
	}
	public async initialize(): Promise<void> { }
	public selectThread(sessionId: string, threadId: string): void {
		this.active = { session: this.sessions.find(session => session.sessionId === sessionId)!, threadId };
		this.activeUntitledSession = undefined;
		this.changed.fire();
	}
	public createNewSession(title: string, workspace: SessionWorkspaceSelection = { type: 'current' }) {
		const draft: ISessionComposerState = { untitledSessionId: `draft-${this.untitledSessions.length}`, title, workspace, model: undefined, agent: undefined };
		this.untitledSessions = [...this.untitledSessions, draft];
		const session = createDraftSession(draft);
		this.draftModels.set(draft.untitledSessionId, session);
		return session;
	}
	public selectUntitledSession(id: string): void {
		this.activeUntitledSession = this.untitledSessions.find(draft => draft.untitledSessionId === id);
		this.changed.fire();
	}
	public promoteUntitledSession(id: string, active: IActiveSessionThread): void {
		this.targets.set(id, { sessionId: active.session.sessionId, threadId: active.threadId });
		this.replaced.fire({ from: { sessionId: id }, to: active.session, chat: active });
		this.draftModels.delete(id);
		this.untitledSessions = this.untitledSessions.filter(draft => draft.untitledSessionId !== id);
		this.activeUntitledSession = undefined;
		this.active = active;
		this.changed.fire();
	}
	public remove(id: string): void {
		this.sessions = this.sessions.filter(session => session.sessionId !== id);
		this.changed.fire();
	}
}

class LayoutFixture extends Disposable {
	private readonly storageEnvironment = new JSDOM('', { url: 'https://sessions-layout.test' });
	public readonly services = this._register(new InstantiationService());
	public readonly storage = this._register(new BrowserStorageService({ ownerWindow: browserEnvironment.window as unknown as Window, workspaceId: 'sessions', backend: this.storageEnvironment.window.localStorage, flushInterval: 0 }));
	public readonly lifecycle = this._register(new TestLifecycle(undefined, new NullLoggerService(), this.storage));
	public readonly catalog = this._register(new TestCatalog());
	public readonly editor = this._register(new TestEditors());
	public readonly workspace: ConfigurationService;
	public readonly errors: string[] = [];
	public readonly loggedErrors: unknown[] = [];
	public readonly partsChanged = this._register(new Emitter<void>());
	public readonly restoreEnabled = observableValue('document restoration', true);
	public get sessionsVisible(): boolean { return this.restoreEnabled.get(); }
	public set sessionsVisible(visible: boolean) { this.restoreEnabled.set(visible, undefined); }
	public editorVisible = false;
	public auxiliaryVisible = false;
	public followWorkspace = true;
	public readonly sessions: SessionsService;
	public readonly workingSets: DesktopLayoutController;
	public readonly conversation = observableValue<{ id: string; } | undefined>('conversation', undefined);
	constructor(saved?: readonly unknown[]) {
		super();
		this._register(toDisposable(() => this.storageEnvironment.window.close()));
		if (saved) {
			this.storage.store(storageKey, JSON.stringify(saved), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
		this.services.registerInstance(IStorageService, this.storage);
		this.services.registerInstance(IFileService, this._register(new TestConfigurationFiles()));
		this.services.registerInstance(ILogService, this._register(new LogService({ sinks: [{ log: entry => this.loggedErrors.push(entry.error) }] })));
		this.services.registerInstance(IUserDataProfileService, new UserDataProfileService());
		this.workspace = this._register(this.services.createInstance(ConfigurationService, { workspace: { id: 'a', folders: [] } }));
		this.services.registerInstance(ILifecycleService, this.lifecycle);
		this.services.registerInstance(ISessionsManagementService, this.catalog as unknown as ISessionsManagementService);
		this.services.registerInstance(ICustomViewService, this._register(new CustomViewService(undefined, new NullLoggerService(), this.storage)));
		this.services.registerInstance(ICommandService, this._register(new CommandService(this.services)));
		this.sessions = this._register(this.services.createInstance(SessionsService, undefined));
		this.services.registerInstance(ISessionsService, this.sessions);
		this.services.registerInstance(IEditorPart, this.editor as unknown as import('../../../../../workbench/browser/parts/editor/editorPart.js').IEditorPart);
		this.services.registerInstance(IEditorService, emptyEditorServiceState);
		this.services.registerInstance(IWorkspaceContextService, this.workspace);
		this.services.registerInstance(ILayoutService, {
			onDidChangePartVisibility: this.partsChanged.event,
			isEditorPartAutoVisibilitySuppressed: () => false,
			isPartAvailable: (part: string) => part !== 'sessions' || this.sessionsVisible,
			isPartRequested: (part: string) => part === 'auxiliarybar' ? this.auxiliaryVisible : this.editorVisible,
			isPartVisible: (part: string) => part === 'auxiliarybar' ? this.auxiliaryVisible : this.editorVisible,
			updateParts: (update: () => void) => update(),
			showPart: (part: string) => { if (part === 'auxiliarybar') { this.auxiliaryVisible = true; } else { this.editorVisible = true; } },
			hidePart: (part: string) => { if (part === 'auxiliarybar') { this.auxiliaryVisible = false; } else { this.editorVisible = false; } },
		} as unknown as ILayoutService);
		this.services.registerInstance(INotificationService, { error: (message: string) => this.errors.push(message) } as unknown as INotificationService);
		this._register(this.sessions.onDidChange(() => {
			const selected = this.sessions.codeHost.selection.get();
			if (this.followWorkspace && selected?.kind === 'session') {
				this.workspace.updateWorkspace({ id: selected.active.session.sessionId, folders: [] });
			}
		}));
		this.workingSets = this._register(this.services.createInstance(DesktopLayoutController));
	}
	public start(): void {
		this.workingSets.start({
			conversation: this.conversation,
			restoreEnabled: this.restoreEnabled,
			isSessionScopedEditor: isSessionTerminal,
			canCapture: () => true,
			isDocumentEntry: () => this.sessionsVisible,
			onRestored: async () => { },
			onEmptyDraftReleased: () => { },
		});
	}
	public async open(id: string): Promise<void> {
		this.sessions.openSession(id, `${id}-thread`);
		await this.workingSets.whenSettled();
	}
}

async function createFixture(saved?: readonly unknown[]): Promise<LayoutFixture> {
	return initializeFixture(new LayoutFixture(saved));
}

async function initializeFixture(fixture: LayoutFixture): Promise<LayoutFixture> {
	fixture.catalog.selectThread('a', 'a-thread');
	await fixture.sessions.initialize();
	fixture.sessions.openSession('a', 'a-thread');
	fixture.lifecycle.phase = LifecyclePhase.Restored;
	fixture.start();
	await fixture.workingSets.whenSettled();
	return fixture;
}

class TestLifecycle extends AbstractLifecycleService { }

function workingSet(id: string, file?: string, typeId = 'workbench.editorInput.resource'): EditorWorkingSet {
	return { id, activeGroupIndex: 0, groups: [{ editors: file ? [{ input: { typeId, value: { resource: `file:///${file}` } }, preview: false }] : [], activeEditorIndex: file ? 0 : -1, size: 1 }] };
}
