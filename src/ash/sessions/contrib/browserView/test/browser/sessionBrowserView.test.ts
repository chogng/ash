import { testSessionPanes } from '../../../../test/browser/testSessionPanes.js';
import { copyChat, copySession, createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { TestWorkspaceTrustManagementService } from '../../../../../workbench/test/common/workbenchTestServices.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { observableValue, type IReader } from '../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IBrowserViewService, BrowserViewStorageScope, getBrowserViewSessionNetwork, type BrowserViewEvent, type IBrowserViewInfo } from '../../../../../platform/browserView/common/browserView.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryServiceShape } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IEditorPart } from '../../../../../workbench/browser/parts/editor/editorPart.js';
import { IEditorPartsService } from '../../../../../workbench/browser/parts/editor/editorParts.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import type { IResourceEditorInput } from '../../../../../workbench/common/editor.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { DialogService } from '../../../../../workbench/services/dialogs/common/dialogService.js';
import type { BrowserEditorInput } from '../../../../../workbench/contrib/browserView/common/browserEditorInput.js';
import { IBrowserViewWorkbenchService } from '../../../../../workbench/contrib/browserView/common/browserView.js';
import { BrowserViewWorkbenchService } from '../../../../../workbench/contrib/browserView/electron-browser/browserViewWorkbenchService.js';
import { IEditorService, type EditorOpenOptions } from '../../../../../workbench/services/editor/common/editorService.js';
import type { EditorPartChangeEvent } from '../../../../../workbench/services/editor/common/editorState.js';
import { emptyEditorServiceState } from '../../../../../workbench/test/common/testEditorService.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionsViewSelection } from '../../../../../workbench/services/sessions/browser/visibleSessions.js';
import type { AgentTreeNode, ISession, ISessionComposerState } from '../../../../../workbench/services/sessions/common/session.js';
import type { SessionWorkspaceSelection } from '../../../../../workbench/services/sessions/common/workspaceSelection.js';
import { ISessionsManagementService, type SessionsManagementState } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SessionBrowserNetworkContribution } from '../../browser/sessionBrowserNetwork.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { ILogService, NullLoggerService } from '../../../../../platform/log/common/log.js';
import { promiseWithResolvers } from '../../../../../base/common/async.js';
import { SessionBrowserViewController } from '../../browser/sessionBrowserView.js';
import { IAgentWindowService, type IConversationWorkingSet } from '../../../../../workbench/services/sessions/common/agentWindowService.js';
import { AgentWindowModeContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';

const first = session('session-one', 'thread-one');
const second = session('session-two', 'thread-two');

suite('Session browser page policy', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('Chat pages use local browsing and survive the retained Code session being archived', async () => {
		using f = fixture();
		f.catalog = [copySession(first, { workspace: { authorityId: 'ssh+code-host', root: '/code' } }), second];
		f.selection.set(selected(f.catalog[0]!));
		f.mode = 'chat';
		const input = await f.create();
		assert.equal(getBrowserViewSessionNetwork(f.pages.get(input.id)!.session), undefined);
		assert.deepEqual(f.opened, [input]);
		f.catalog = [copySession(first, { status: 'archived' }), second];
		f.catalogChanged.fire();
		await f.controller.onWorkspaceRestored();
		assert.deepEqual(f.destroyed, []);
		f.mode = 'code';
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], []);
		f.mode = 'chat';
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [input]);
	});

	test('a browser opened from Chat stays with its conversation while Code is in the foreground', async () => {
		using f = fixture();
		f.mode = 'chat';
		const discovery = promiseWithResolvers<IBrowserViewInfo[]>();
		f.main.getBrowserViews = () => discovery.promise;
		const pending = f.create();
		f.chatGroupId.set(102, undefined);
		f.groups.delete(101);
		f.mode = 'code';
		discovery.resolve([]);
		const chat = await pending;
		assert.equal(f.groups.has(101), false);
		assert.equal(f.views.getKnownBrowserViews().get(chat.id), chat);
		assert.equal(f.views.getContextualBrowserViews().size, 0);
		const code = await f.create();
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [code]);
		f.mode = 'chat';
		assert.equal(f.views.getContextualBrowserViews().size, 0);
		f.chatGroupId.set(101, undefined);
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [chat]);
	});

	test('Chat draft promotion transfers pending pages without exposing them to Code tools', async () => {
		using f = fixture();
		f.mode = 'chat';
		const discovery = promiseWithResolvers<IBrowserViewInfo[]>();
		f.main.getBrowserViews = () => discovery.promise;
		const pending = f.create();
		f.promotedFrom.set('101', undefined);
		f.chatGroupId.set(102, undefined);
		f.groups.delete(101);
		discovery.resolve([]);
		const input = await pending;
		assert.deepEqual(f.opened, []);
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [input]);
		assert.equal(f.views.getContextualBrowserViews({ activeSessionId: 'thread-one' }).size, 0);
		f.promotedFrom.set(undefined, undefined);
		f.chatGroupId.set(101, undefined);
		assert.equal(f.views.getContextualBrowserViews().size, 0);
	});

	test('archiving a background Chat thread closes its pages and leaves the Code session live', async () => {
		using f = fixture();
		const code = await f.create();
		f.mode = 'chat';
		f.chatThread.set({ sessionId: first.sessionId, threadId: 'thread-one' }, undefined);
		const chat = await f.create();
		f.mode = 'code';
		f.catalog = [copySession(first, { chats: first.chats.get().map(chat => copyChat(chat, { status: 'archived' })) }), second];
		f.catalogChanged.fire();
		await f.controller.onWorkspaceRestored();
		assert.deepEqual(f.destroyed, [chat.id]);
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [code]);
	});

	test('a late Code page stays available to its owner after working set replacement removes the group', async () => {
		using f = fixture();
		const discovery = promiseWithResolvers<IBrowserViewInfo[]>();
		f.main.getBrowserViews = () => discovery.promise;
		const pending = f.create();
		f.selection.set(selected(second));
		f.codeGroupId = 2;
		f.groups.delete(1);
		discovery.resolve([]);
		const input = await pending;
		assert.deepEqual(f.opened, []);
		assert.equal(f.views.getContextualBrowserViews().size, 0);
		f.selection.set(selected(first));
		assert.equal(f.views.getContextualBrowserViews().get(input.id), input);
		assert.deepEqual(f.destroyed, []);
	});

	test('Code tabs follow the current editor working set within the same Session', async () => {
		using f = fixture();
		const firstTab = await f.create();
		f.codeGroupId = 2;
		assert.equal(f.views.getContextualBrowserViews().size, 0);
		const secondTab = await f.create();
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [secondTab]);
		f.codeGroupId = 1;
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [firstTab]);
	});

	test('a working set reset keeps a live page until the user closes its restored tab', async () => {
		using f = fixture();
		const input = await f.create('thread-one');
		const model = await input.resolve();
		const close = (reason: 'reset' | 'close') => {
			f.groupInputs.length = 0;
			f.editorEvents.fire({
				kind: 'groupChanged', groupId: 1, event: {
					kind: 'editorClosed', reason, editor: {
						input, groupId: 1, instanceId: 'browser', paneId: 'browser', index: 0,
						isActive: true, isPreview: false, isSticky: false, isDirty: false, canRevert: false, hasExternalChange: false,
					},
				},
			});
		};
		close('reset');
		assert.equal(await f.views.getKnownBrowserView(input.id)?.resolve(), model);
		assert.deepEqual(f.destroyed, []);
		f.groupInputs.push(input);
		close('close');
		assert.deepEqual(f.destroyed, [input.id]);
		assert.equal(f.views.getKnownBrowserView(input.id), undefined);
	});

	test('a Main close supersedes queued archive cleanup instead of destroying the page twice', async () => {
		using f = fixture();
		const input = await f.create();
		f.catalog = [copySession(first, { status: 'archived' }), second];
		f.catalogChanged.fire();
		await f.main.destroyBrowserView(input.id);
		await f.controller.onWorkspaceRestored();
		assert.deepEqual(f.destroyed, [input.id]);
	});

	test('foreground and background Thread pages share one Main owner and follow the selected Session', async () => {
		using f = fixture();
		const foreground = await f.create('thread-one');
		const background = await f.create('thread-two');
		assert.deepEqual(f.opened, [foreground]);
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [foreground]);
		f.selection.set(selected(second));
		f.codeGroupId = 2;
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [background]);
		assert.deepEqual([...f.views.getContextualBrowserViews({ activeSessionId: 'thread-one' }).values()], [foreground]);
		assert.deepEqual(f.destroyed, []);
		const model = await foreground.resolve();
		f.groupInputs.length = 0;
		f.editorEvents.fire({
			kind: 'groupChanged', groupId: 1, event: {
				kind: 'editorClosed', reason: 'reset', editor: {
					input: foreground, groupId: 1, instanceId: 'browser', paneId: 'browser', index: 0,
					isActive: true, isPreview: false, isSticky: false, isDirty: false, canRevert: false, hasExternalChange: false,
				},
			}
		});
		f.selection.set(selected(first));
		f.codeGroupId = 1;
		assert.equal(await foreground.resolve(), model);
		assert.equal(f.pages.has(foreground.id), true);
		assert.deepEqual(f.destroyed, []);
	});

	test('archiving and removal close only pages belonging to the affected Session', async () => {
		using f = fixture();
		const user = await f.create();
		const background = await f.create('thread-two');
		f.catalog = [copySession(first, { status: 'archived' }), second];
		f.catalogChanged.fire();
		await f.controller.onWorkspaceRestored();
		assert.deepEqual(f.destroyed, [user.id]);
		assert.equal(user.isDisposed, true);
		assert.equal(f.views.getKnownBrowserViews().get(background.id), background);
		f.state = 'loading';
		f.catalog = [];
		f.catalogChanged.fire();
		await f.controller.onWorkspaceRestored();
		assert.deepEqual(f.destroyed, [user.id]);
		f.state = 'ready';
		f.catalogChanged.fire();
		await f.controller.onWorkspaceRestored();
		assert.deepEqual(f.destroyed, [user.id, background.id]);
		assert.equal(f.views.getKnownBrowserViews().size, 0);
	});

	test('draft promotion preserves browser ownership and an error catalog does not close pages', async () => {
		using f = fixture();
		const draft: ISessionComposerState = { untitledSessionId: 'draft-one', title: 'Draft', model: undefined, agent: undefined, workspace: { type: 'current' } };
		f.drafts = [draft];
		f.selection.set({ kind: 'untitled', session: draft });
		const input = await f.create();
		f.materialized.set(new Map([[draft.untitledSessionId, { sessionId: first.sessionId, threadId: 'thread-one' }]]));
		f.drafts = [];
		f.selection.set(selected(first));
		f.catalogChanged.fire();
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [input]);
		f.state = 'error';
		f.catalog = [];
		f.catalogChanged.fire();
		await f.controller.onWorkspaceRestored();
		assert.deepEqual(f.destroyed, []);
	});

	test('nested Agent Thread pages belong to their root Session rather than the foreground Session', async () => {
		using f = fixture();
		f.catalog = [first, copySession(second, { agentTree: [node('thread-two', [node('peer-thread', [node('child-thread')])])] })];
		f.catalogChanged.fire();
		const child = await f.create('child-thread');
		assert.deepEqual(f.opened, []);
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], []);
		f.selection.set(selected(second));
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [child]);
		f.controller.dispose();
		assert.deepEqual(f.destroyed, []);
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [child]);
	});

	test('moving a nested thread refreshes page ownership without closing the page', async () => {
		using f = fixture();
		const tree = [node('peer', [node('moved')])];
		f.catalog = [first, copySession(second, { agentTree: tree })];
		f.catalogChanged.fire();
		const input = await f.create('moved');
		assert.equal(f.views.getContextualBrowserViews().size, 0);
		f.catalog = [copySession(first, { agentTree: tree }), copySession(second, { status: 'archived' })];
		f.catalogChanged.fire();
		await f.controller.onWorkspaceRestored();
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [input]);
		assert.deepEqual(f.destroyed, []);
	});

	test('catalog discovery resolves background ownership without opening a tab during loading', async () => {
		using f = fixture();
		f.state = 'loading';
		f.catalog = [];
		f.catalogChanged.fire();
		await f.views.initialize();
		const info = await f.main.getOrCreateBrowserView('browser_target_' + crypto.randomUUID(), { initialUrl: 'about:blank', owner: { type: 'agent', sessionId: 'thread-two' }, session: { scope: BrowserViewStorageScope.Agent, affinity: 'thread-two' } });
		const input = f.views.getKnownBrowserViews().get(info.id)!;
		assert.equal(f.opened.length, 0);
		f.catalog = [first, second];
		f.state = 'ready';
		f.catalogChanged.fire();
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], []);
		f.selection.set(selected(second));
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [input]);
	});
});

suite('Session browser networks', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('network selection follows the owning Thread, independently of the foreground and window', async () => {
		using f = fixture();
		f.catalog = [
			copySession(first, { workspace: { authorityId: 'local', root: '/local' } }),
			copySession(second, {
				workspace: { authorityId: 'ssh+host-b', root: '/repo' }, chats: [
					copyChat(second.chats.get()[0]!, { workspace: { authorityId: 'ssh+host-c', root: '/other' } }),
				]
			}),
		];
		f.selection.set(selected(f.catalog[0]!));
		f.windowRemote = 'ssh+window-host';
		assert.equal(f.views.resolveNetwork({ type: 'user' }), undefined);
		assert.deepEqual(f.views.resolveNetwork({ type: 'agent', sessionId: 'thread-two' }), { authority: 'ssh+host-c', root: '/other' });
		assert.throws(() => f.views.resolveNetwork({ type: 'agent', sessionId: 'removed-thread' }), /BrowserOwnerNetworkUnavailable/);
		f.catalog = [copySession(second, { workspace: { authorityId: 'wsl+abc', root: '/repo' } })];
		assert.deepEqual(f.views.resolveNetwork({ type: 'agent', sessionId: 'thread-two' }), { authority: 'wsl+abc', root: '/repo' });
	});

	test('workspace-less remote sessions use the provider domain and ambiguous or container drafts never fall back to the source network', () => {
		using f = fixture();
		f.catalog = [copySession(first, { providerId: 'remote-provider', workspace: null })];
		f.providerWorkspace = { type: 'ssh', host: 'provider-host', root: '/repo' };
		assert.deepEqual(f.views.resolveNetwork({ type: 'agent', sessionId: 'thread-one' }), { authority: 'ssh+provider-host', root: '/repo' });
		const container: ISessionComposerState = { ...draft('container', 'source-host', '/repo'), workspace: { type: 'provider', providerId: 'container', workspace: 'runtime', root: '/workspace', hostAuthority: 'ssh+source-host' } };
		f.selection.set({ kind: 'untitled', session: container });
		assert.equal(f.views.resolveNetwork({ type: 'user' })!.authority.startsWith('provider-host+'), true);
		assert.equal(f.views.resolveNetwork({ type: 'user' })!.root, '/workspace');
		f.selection.set({
			kind: 'untitled', session: {
				...container, workspace: {
					type: 'multiple', folders: [
						{ label: 'local', target: { type: 'local', root: '/local' } },
						{ label: 'remote', target: { type: 'ssh', host: 'host-a', root: '/remote' } },
					]
				}
			}
		});
		assert.throws(() => f.views.resolveNetwork({ type: 'user' }), /BrowserOwnerNetworkUnavailable/);
	});

	test('local workspace storage retains its directory partition without recreating the tab on catalog refresh', async () => {
		using f = fixture();
		f.workbenchState = WorkbenchState.EMPTY;
		await f.configuration.updateValue('workbench.browser.dataStorage', 'workspace', ConfigurationTarget.MEMORY);
		const local: ISessionComposerState = { ...draft('local', 'unused', '/repo'), workspace: { type: 'local', root: '/repo' } };
		f.drafts = [local]; f.selection.set({ kind: 'untitled', session: local });
		const input = await f.create();
		await flush();
		let serializations = 0;
		const serialize = input.serialize.bind(input);
		input.serialize = () => { serializations++; return serialize(); };
		for (let i = 0; i < 50; i++) { f.catalogChanged.fire(); }
		await flush();
		assert.equal(serializations, 1);
		assert.equal(f.replacements.length, 0);
		assert.deepEqual(input.model!.info.session, { scope: BrowserViewStorageScope.Workspace, affinity: '["local","/repo"]' });
	});

	test('multiple container roots retain a real execution directory and isolate storage by the complete root set', async () => {
		using f = fixture();
		const folder = (root: string) => ({ label: root, target: { type: 'provider' as const, providerId: 'container', workspace: 'runtime', root } });
		const container: ISessionComposerState = { ...draft('container', 'unused', '/a'), workspace: { type: 'multiple', folders: [folder('/b'), folder('/a')] } };
		f.drafts = [container]; f.selection.set({ kind: 'untitled', session: container });
		const input = await f.create();
		const network = f.views.resolveNetwork({ type: 'user' })!;
		assert.equal(network.root, '/b');
		assert.deepEqual(input.model!.info.session, { scope: BrowserViewStorageScope.Workspace, network, affinity: JSON.stringify([network.authority, ['/a', '/b']]) });
	});

	test('ephemeral container tabs move when the execution root changes within the same runtime', async () => {
		using f = fixture();
		await f.configuration.updateValue('workbench.browser.dataStorage', 'ephemeral', ConfigurationTarget.MEMORY);
		const container: ISessionComposerState = { ...draft('container', 'unused', '/a'), workspace: { type: 'provider', providerId: 'container', workspace: 'runtime', root: '/a' } };
		f.drafts = [container]; f.selection.set({ kind: 'untitled', session: container });
		const input = await f.create();
		f.drafts = [{ ...container, workspace: { type: 'provider', providerId: 'container', workspace: 'runtime', root: '/b' } }];
		f.catalogChanged.fire(); await flush();
		assert.equal(f.replacements.length, 1);
		assert.equal(f.replacements[0]!.from, input);
		assert.deepEqual(f.replacements[0]!.to.model!.info.session, { scope: BrowserViewStorageScope.Ephemeral, network: { ...f.views.resolveNetwork({ type: 'user' }), root: '/b' } });
	});

	test('a failed network replacement retires its reservation while preserving the original page', async () => {
		using f = fixture();
		const original = draft('draft', 'host-a', '/repo');
		f.drafts = [original]; f.selection.set({ kind: 'untitled', session: original });
		const input = await f.create();
		f.main.getOrCreateBrowserView = async () => { throw new Error('Proxy failed'); };
		await assert.rejects(f.views.replaceBrowserView(input, { scope: BrowserViewStorageScope.Ephemeral, network: { authority: 'ssh+failed' } }), /Proxy failed/);
		assert.deepEqual([...f.views.getKnownBrowserViews().keys()], [input.id]);
		assert.equal(f.pages.has(input.id), true);
		assert.equal(f.replacements.length, 0);
		assert.equal(f.groupInputs[0], input);
	});

	test('creation captures its draft network before asynchronous discovery and keeps its original Session visibility', async () => {
		using f = fixture();
		const original = draft('original', 'host-a', '/project');
		const another = draft('another', 'host-b', '/other');
		f.drafts = [original, another];
		f.selection.set({ kind: 'untitled', session: original });
		const discovery = promiseWithResolvers<IBrowserViewInfo[]>();
		f.main.getBrowserViews = () => discovery.promise;
		const pending = f.views.createBrowserView({ initialUrl: 'http://localhost:3000/', owner: { type: 'user' } });
		f.selection.set({ kind: 'untitled', session: another });
		f.codeGroupId = 2;
		discovery.resolve([]);
		const input = await pending;
		assert.deepEqual(input.model!.info.session, {
			scope: BrowserViewStorageScope.Workspace,
			network: { authority: 'ssh+host-a', root: '/project' }, affinity: '["ssh+host-a","/project"]',
		});
		assert.deepEqual(f.groupInputs, [input]);
		assert.equal(f.lastOpenOptions?.inactive, true);
		assert.equal(f.views.getContextualBrowserViews().size, 0);
		f.selection.set({ kind: 'untitled', session: original });
		f.codeGroupId = 1;
		assert.deepEqual([...f.views.getContextualBrowserViews().values()], [input]);
	});

	test('only visible tabs of the changed draft move, retaining their URL and storage scope', async () => {
		using f = fixture();
		const a = draft('a', 'host-a', '/repo');
		const b = draft('b', 'host-b', '/repo');
		f.drafts = [a, b];
		f.selection.set({ kind: 'untitled', session: a });
		const visible = await f.create();
		const hidden = await f.create();
		f.groupInputs.splice(f.groupInputs.indexOf(hidden), 1);
		f.selection.set({ kind: 'untitled', session: b });
		f.codeGroupId = 2;
		const other = await f.create();
		f.drafts = [{ ...a, workspace: { type: 'ssh', host: 'host-c', root: '/changed' } }, b];
		f.catalogChanged.fire();
		await flush();
		assert.equal(f.replacements.length, 1);
		assert.equal(f.replacements[0]!.from, visible);
		assert.deepEqual(f.replacements[0]!.to.serialize(), {
			...visible.serialize(), id: f.replacements[0]!.to.id,
			session: { scope: BrowserViewStorageScope.Workspace, network: { authority: 'ssh+host-c', root: '/changed' }, affinity: '["ssh+host-c","/changed"]' },
		});
		assert.equal(hidden.model!.info.session.scope, BrowserViewStorageScope.Workspace);
		assert.equal(other.model!.info.session.scope, BrowserViewStorageScope.Workspace);
		assert.deepEqual(f.groupInputs, [f.replacements[0]!.to]);
		assert.deepEqual(f.groups.get(2)?.inputs, [other]);
		assert.deepEqual([...f.views.getContextualBrowserViews().keys()], [other.id]);
	});

	test('promotion moves to the materialized execution directory and ends draft tracking', async () => {
		using f = fixture();
		const original = draft('draft', 'host-a', '/repo');
		f.drafts = [original];
		f.selection.set({ kind: 'untitled', session: original });
		const input = await f.create();
		f.catalog = [copySession(first, { workspace: { authorityId: 'ssh+host-b', root: '/runtime' } })];
		f.materialized.set(new Map([['draft', { sessionId: first.sessionId, threadId: 'thread-one' }]]));
		f.drafts = [];
		f.selection.set(selected(f.catalog[0]!));
		f.catalogChanged.fire();
		await flush();
		assert.equal(f.replacements.length, 1);
		assert.equal(f.replacements[0]!.from, input);
		assert.deepEqual(f.replacements[0]!.to.model!.info.session, { scope: BrowserViewStorageScope.Workspace, network: { authority: 'ssh+host-b', root: '/runtime' }, affinity: '["ssh+host-b","/runtime"]' });
		f.catalog = [copySession(first, { workspace: { authorityId: 'ssh+host-c', root: '/later' } })];
		f.catalogChanged.fire();
		await flush();
		assert.equal(f.replacements.length, 1);
	});
});

function draft(id: string, host: string, root: string): ISessionComposerState {
	return { untitledSessionId: id, title: id, model: undefined, agent: undefined, workspace: { type: 'ssh', host, root } };
}

function flush(): Promise<void> { return new Promise(resolve => setImmediate(resolve)); }

function session(sessionId: string, threadId: string): ISession {
	return createSession({ sessionId, title: sessionId, status: 'active', nextApprovalMode: 'manual', chats: [{ threadId, origin: { type: 'root' }, status: 'active' }] });
}

function selected(session: ISession): SessionsViewSelection {
	return { kind: 'session', active: { session, threadId: session.chats.get()[0]!.threadId } };
}

function node(threadId: string, children: readonly AgentTreeNode[] = []): AgentTreeNode {
	return { threadId, threadSequence: 1, title: threadId, origin: { type: 'root' }, membershipStatus: 'active', executionStatus: 'idle', usage: { inputTokens: 0, outputTokens: 0 }, joins: [], children };
}

function fixture() {
	const resources = new DisposableStore();
	const events = resources.add(new Emitter<BrowserViewEvent>());
	const editorEvents = resources.add(new Emitter<EditorPartChangeEvent>());
	const catalogChanged = resources.add(new Emitter<void>());
	const selection = observableValue<SessionsViewSelection | undefined>('browser foreground', selected(first));
	const materialized = observableValue<ReadonlyMap<string, { sessionId: string; threadId: string; }>>('browser draft promotion', new Map());
	const chatThread = observableValue<{ sessionId: string; threadId: string; } | undefined>('Chat thread', undefined);
	const promotedFrom = observableValue<string | undefined>('Chat draft', undefined);
	const chatGroupId = observableValue('Chat browser group', 101);
	const f = {
		mode: 'code' as 'chat' | 'code', codeGroupId: 1, chatGroupId, promotedFrom, chatThread, lastOpenOptions: undefined as EditorOpenOptions | undefined,
		pages: new Map<string, IBrowserViewInfo>(), catalog: [first, second] as readonly ISession[], drafts: [] as readonly ISessionComposerState[],
		workbenchState: WorkbenchState.FOLDER, windowRemote: undefined as string | undefined, providerWorkspace: undefined as SessionWorkspaceSelection | undefined,
		replacements: [] as { from: BrowserEditorInput; to: BrowserEditorInput; }[],
		state: 'ready' as SessionsManagementState, opened: [] as IResourceEditorInput[], groupInputs: [] as IResourceEditorInput[], destroyed: [] as string[],
		selection, materialized, catalogChanged, editorEvents,
	};
	const groups = new Map<number, ReturnType<typeof createGroup>>();
	function createGroup(id: number, inputs: IResourceEditorInput[]) {
		return {
			id, inputs, domNode: { ownerDocument: {} },
			replaceEditor: async (from: BrowserEditorInput, to: BrowserEditorInput) => {
				f.replacements.push({ from, to });
				inputs.splice(inputs.indexOf(from), 1, to);
			},
			closeEditor: async (input: IResourceEditorInput) => { inputs.splice(inputs.indexOf(input), 1); return true; },
		};
	}
	groups.set(1, createGroup(1, f.groupInputs));
	function group(id: number) {
		if (!groups.has(id)) groups.set(id, createGroup(id, []));
		return groups.get(id)!;
	}
	const management = {
		onDidChange: catalogChanged.event, getSessionReplacement: (id: string) => materialized.get().get(id),
		getSession: (id: string) => f.catalog.find(session => session.sessionId === id),
		get sessions() { return f.catalog; }, get untitledSessions() { return f.drafts; }, get state() { return f.state; },
	} as unknown as ISessionsManagementService;
	const sessions = {
		...testSessionPanes({ code: () => { return selection.get(); }, grid: (reader?: IReader) => { const active = selection.read(reader); return { activeSelection: active, visibleSelections: active ? [active] : [] }; } }),

	} as unknown as ISessionsService;
	const pages: IBrowserViewService = {
		_serviceBrand: undefined,
		controlPage: async () => { },
		respondToPasswordSave: async () => { }, respondToPasswordFill: async () => { }, respondToAuthentication: async () => { }, setPermissions: async () => { }, respondToFileRequest: async () => { },
		toggleDevTools: async () => { }, clearAllData: async () => { }, clearStorage: async () => { }, setBrowserZoomIndex: async () => { }, setDeviceEmulation: async () => { },
		updateWindowConfiguration: async () => { }, getConsoleLogs: async () => '', getSelectedText: async () => '', getAccessibilityTree: async () => '', findInPage: async () => { }, stopFindInPage: async () => { },
		toggleElementSelection: async () => { }, setElementComments: async () => { }, toggleAreaSelection: async () => { }, captureScreenshot: async () => { throw new Error('Unexpected screenshot'); },
		getBrowserHistory: async () => ({ items: [] }), deleteBrowserHistory: async () => { },
		getWebsiteFavicon: async () => undefined,
		getBrowserViews: async () => [...f.pages.values()],
		getOrCreateBrowserView: async (id, options) => {
			const existing = f.pages.get(id);
			if (existing) { return existing; }
			const info: IBrowserViewInfo = { id, host: { windowId: 1 }, owner: options.owner, session: options.session, state: { isDevToolsOpen: false, targetId: id, url: options.initialUrl, title: '', loading: false, canGoBack: false, canGoForward: false, visible: false } };
			f.pages.set(id, info);
			events.fire({ type: 'created', info });
			return info;
		},
		getState: async id => f.pages.get(id)!.state,
		getSharing: async () => [], setSharing: async () => { }, respondToUserControl: async () => { }, respondToPermission: async () => { }, clearPermissions: async () => { }, cancelDownloads: async () => { },
		loadURL: async () => { }, goBack: async () => { }, goForward: async () => { }, reload: async () => { }, stop: async () => { }, focus: async () => { }, layout: async () => { }, setVisible: async () => { },
		destroyBrowserView: async id => { f.destroyed.push(id); f.pages.delete(id); events.fire({ type: 'closed', targetId: id }); },
		onDidEvent: events.event,
	};
	const editors: IEditorService = {
		...emptyEditorServiceState,
		onDidActiveEditorChange: Event.None, onDidVisibleEditorsChange: Event.None, activeEditor: undefined, visibleEditors: [], focusActiveEditor: () => { },
		openEditor: async (input, options, target) => {
			f.opened.push(input);
			f.lastOpenOptions = options;
			if ('resolve' in input && typeof input.resolve === 'function') { await input.resolve(); }
			group(typeof target === 'object' ? target.groupId : f.codeGroupId).inputs.push(input);
		},
	};
	const editorPart = {
		onDidChangeEditors: editorEvents.event,
		get groups() { return [...groups.values()]; },
		get mainWindowGroups() { return [...groups.values()]; },
		getToolGroups: (accepts: (input: IResourceEditorInput) => boolean) => [group(f.codeGroupId)].filter(group => group.inputs.some(accepts)),
		isWorkingSetGroup: (id: number) => id === f.codeGroupId,
		resolveBrowserEditorTarget: () => ({ groupId: group(f.codeGroupId).id }),
	} as unknown as IEditorPart;
	const dialogs = resources.add(new DialogService());
	const configuration = resources.add(new InMemoryConfigurationService());
	const services = resources.add(new InstantiationService(new ServiceCollection(
		[IConfigurationService, configuration],
		[INotificationService, resources.add(new TestNotificationService())],
		[IWorkspaceContextService, {
			onDidChangeWorkspace: Event.None,
			onDidChangeWorkspaceFolders: Event.None,
			onDidChangeWorkbenchState: Event.None,
			onDidChangeWorkspaceName: Event.None, getWorkspace: () => ({ id: 'browser-test', folders: [], remoteAuthority: f.windowRemote }), getWorkbenchState: () => f.workbenchState, getWorkspaceFolder: () => null
		}],
		[IWorkspaceTrustManagementService, resources.add(Object.assign(new TestWorkspaceTrustManagementService(), { onDidChangeTrust: Event.None, getUriTrustInfo: async (uri: import('../../../../../base/common/uri.js').URI) => ({ uri, trusted: true, permissions: undefined }), getWorkspaceTrustInfo: async () => ({ isTrusted: true, isReadOnly: false }) } satisfies Partial<IWorkspaceTrustManagementService>))],
		[IFileService, { readFileBytes: async () => { throw new Error('No test file configured'); } } as unknown as IFileService], [IBrowserViewService, pages], [IEditorService, editors], [IEditorPart, editorPart], [IEditorPartsService, editorPart as IEditorPartsService], [IContextKeyService, {
			getValue: (key: string) => key === AgentWindowModeContext.key ? f.mode : undefined,
			createKey: () => ({ set: () => { }, reset: () => { } }),
		} as unknown as IContextKeyService], [IDialogService, dialogs],
		[ITelemetryService, new NullTelemetryServiceShape()], [ILogService, new NullLoggerService()],
		[ISessionsProvidersService, { getProvider: () => f.providerWorkspace ? { currentWorkspace: () => f.providerWorkspace } : undefined } as unknown as ISessionsProvidersService],
		[IAgentHostConnectionsService, { _serviceBrand: undefined, onDidChangeConnections: Event.None, connections: [], resolveConnection: () => undefined } as unknown as IAgentHostConnectionsService], [ISessionsManagementService, management], [ISessionsService, sessions],
	)));
	const views = resources.add(services.createInstance(BrowserViewWorkbenchService));
	services.registerInstance(IAgentWindowService, {
		conversationBrowserContext: chatGroupId.map<IConversationWorkingSet | undefined>((id, reader) => ({ id: String(id), draftId: promotedFrom.read(reader), thread: chatThread.read(reader) })),
		isConversationBrowserGroup: (id, activeOnly) => id >= 101 && (!activeOnly || (f.mode === 'chat' && id === chatGroupId.get())),
		resolveConversationBrowserTarget: () => f.mode === 'chat' ? { groupId: group(chatGroupId.get()).id } : undefined,
	} as IAgentWindowService);
	services.registerInstance(IBrowserViewWorkbenchService, views);
	const controller = resources.add(services.createInstance(SessionBrowserViewController));
	resources.add(services.createInstance(SessionBrowserNetworkContribution));
	return Object.assign(f, {
		views, controller, groups, main: pages, configuration, [Symbol.dispose]: () => resources.dispose(),
		create: (threadId?: string) => views.createBrowserView({
			initialUrl: 'https://example.test/',
			owner: threadId ? { type: 'agent', sessionId: threadId } : { type: 'user' },
			...(threadId ? { session: { scope: BrowserViewStorageScope.Agent, affinity: threadId } } : {}),
		}),
	});
}

import { IFileService } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../workbench/services/notification/test/common/testNotificationService.js';

import { IConfigurationService, ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';

import '../../../../../workbench/contrib/browserView/electron-browser/features/browserDataStorageFeatures.js';
