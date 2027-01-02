import { languagePackCatalog as chineseCatalog } from '../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { TestWorkspaceTrustManagementService } from '../../../../test/common/workbenchTestServices.js';
import { emptyEditorServiceState } from '../../../../test/common/testEditorService.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { promiseWithResolvers } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IBrowserViewService, BrowserElementSelectionMode, BrowserViewCommandId, BrowserViewStorageScope, type BrowserViewEvent, type IBrowserViewInfo } from '../../../../../platform/browserView/common/browserView.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { IEditorPartsService } from '../../../../browser/parts/editor/editorParts.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IAgentHostConnectionsService, type IAgentHostConnectionInfo } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { createProviderRemoteWorkspaceUri } from '../../../../../platform/remote/common/remote.js';
import { DialogService } from '../../../../services/dialogs/common/dialogService.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { BrowserViewWorkbenchService } from '../../electron-browser/browserViewWorkbenchService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryServiceShape } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IQuickInputService, type IQuickPick, type IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { BrowserViewEditorId, IBrowserViewWorkbenchService } from '../../common/browserView.js';
import '../../electron-browser/features/browserTabManagementFeatures.js';
import '../../electron-browser/features/browserDevToolsFeature.js';
import { ActiveEditorContext, ActiveEditorFirstInGroupContext, ActiveEditorLastInGroupContext, EditorGroupEditorsCountContext, EditorsVisibleContext, IsSessionsWindowContext, SessionsCodeEditorContext } from '../../../../common/contextkeys.js';
import { MenuId, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { CommandService } from '../../../../services/commands/common/commandService.js';
import { BrowserEditor, CONTEXT_BROWSER_HAS_ERROR, CONTEXT_BROWSER_HAS_URL } from '../../electron-browser/browserEditor.js';
import { CONTEXT_BROWSER_DEVTOOLS_OPEN } from '../../electron-browser/features/browserDevToolsFeature.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { DialogResult, DialogSeverity, IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { resetNlsResolver, setNlsMessages } from '../../../../../nls.js';
import { IEditorGroupsService, type IEditorGroup, type IEditorPartChangeEvent } from '../../../../services/editor/common/editorGroupsService.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { URI } from '../../../../../base/common/uri.js';

const id = 'browser_target_123e4567-e89b-12d3-a456-426614174000';
const info: IBrowserViewInfo = {
	id, host: { windowId: 1 }, owner: { type: 'user' }, session: { scope: BrowserViewStorageScope.Workspace },
	state: { isDevToolsOpen: false, targetId: id, url: 'https://example.test/', title: 'Original page', loading: false, visible: false, canGoBack: false, canGoForward: false },
};

suite('Browser Workbench page lifecycle', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the IDE new tab menu opens a blank user browser after the last tab of its group', async () => {
		using f = fixture();
		f.services.registerInstance(IBrowserViewWorkbenchService, f.views);
		const group = { id: 7, inputs: [{ resource: URI.file('/a.txt') }, { resource: URI.file('/b.txt') }] } as unknown as IEditorGroup;
		f.services.registerInstance(IEditorGroupsService, { activeGroup: group, activateGroup: () => group } as unknown as IEditorGroupsService);
		const opens: unknown[] = [];
		using handler = f.views.registerOpenHandler({
			resolveEditorOpenOptions: (input, owner, options, target) => {
				opens.push({ url: input.serialize().url, owner, options, target });
				return options;
			},
		});
		await f.services.invokeFunction(CommandsRegistry.getCommand('workbench.action.browser.open.fromNewTabButton')!);
		assert.deepEqual(opens, [{ url: 'about:blank', owner: { type: 'user' }, options: { index: 2 }, target: { groupId: 7 } }]);
		assert.equal(f.opened.length, 1);
	});

	test('Canvas pages are excluded from ordinary browser inputs and automatic tabs', async () => {
		using f = fixture();
		await f.views.initialize();
		const canvasId = 'browser_target_223e4567-e89b-12d3-a456-426614174000';
		const canvas = { ...info, id: canvasId, canvas: { sessionId: 'session-one', instanceId: 'preview', title: 'Preview' }, owner: { type: 'agent' as const, sessionId: 'thread-one' }, state: { ...info.state, targetId: canvasId } };
		f.events.fire({ type: 'created', info: canvas });
		f.events.fire({ type: 'canvasOpened', targetId: canvasId, info: canvas });
		await Promise.resolve();
		assert.equal(f.views.getKnownBrowserViews().has(canvasId), false);
		assert.equal(f.opened.length, 0);
	});

	test('authentication uses translated masked inputs, defaults to no persistence and cancels retired requests', async () => {
		const chinese = chineseCatalog.bundles;
		try {
			setNlsMessages('zh-CN', chinese);
			using f = fixture(); await f.views.initialize();
			const dialogs = f.dialogs;
			const answered = promiseWithResolvers<unknown>();
			f.service.respondToAuthentication = async (...args) => { answered.resolve(args); };
			const event = { type: 'authenticationRequested' as const, targetId: id, requestId: 'one', origin: 'https://private.test', realm: 'Private area', isProxy: false, canRemember: true, storageFailed: false };
			f.events.fire(event);
			const dialog = dialogs.dialogs[0]!;
			assert.equal(dialog.request.kind, 'input');
			if (dialog.request.kind !== 'input') { throw new Error('Expected input dialog'); }
			assert.deepEqual([dialog.request.title, dialog.request.message, dialog.request.inputs, dialog.request.checkbox], [
				'浏览器身份验证', '登录 https://private.test', [{ placeholder: '用户名' }, { type: 'password', placeholder: '密码' }],
				{ label: '为此浏览器存储会话记住加密凭据', checked: false },
			]);
			dialog.close({ button: DialogResult.Primary, values: ['user', 'secret'], checkboxChecked: true });
			assert.deepEqual(await answered.promise, [id, 'one', { username: 'user', password: 'secret', remember: true }]);
			f.events.fire({ ...event, requestId: 'two', canRemember: false, storageFailed: true });
			assert.equal(dialogs.dialogs[0]!.request.checkbox, undefined);
			assert.match(dialogs.dialogs[0]!.request.detail!, /未加密/);
			let lateResponses = 0;
			f.service.respondToAuthentication = async () => { lateResponses++; };
			f.events.fire({ type: 'authenticationRequestClosed', targetId: id, requestId: 'two' });
			await Promise.resolve();
			assert.deepEqual([dialogs.dialogs.length, lateResponses], [0, 0]);
		} finally { resetNlsResolver(); }
	});

	test('saving a password and picking a saved account return the chosen answers', async () => {
		using f = fixture();
		await f.views.initialize();
		const site = { targetId: id, origin: 'https://example.test' };
		const saved = promiseWithResolvers<unknown>();
		const filled = promiseWithResolvers<unknown>();
		f.service.respondToPasswordSave = async (...args) => { saved.resolve(args); };
		f.service.respondToPasswordFill = async (...args) => { filled.resolve(args); };

		f.events.fire({ ...site, type: 'passwordSaveRequested', requestId: 'save', username: 'reader', update: true });
		const save = f.dialogs.dialogs[0]!;
		assert.equal(save.request.kind, 'confirmation');
		save.close({ button: DialogResult.Primary });
		assert.deepEqual(await saved.promise, [id, 'save', true]);

		f.events.fire({
			...site, type: 'passwordFillRequested', requestId: 'fill', accounts: [
				{ id: 'a', username: 'reader' }, { id: 'b', username: 'writer' },
			]
		});
		const fill = f.dialogs.dialogs[0]!;
		assert.equal(fill.request.kind, 'choice');
		fill.close({ button: DialogResult.Primary, buttonIndex: 1 });
		assert.deepEqual(await filled.promise, [id, 'fill', 'b']);
	});

	test('denying permission replies once, retiring browser requests sends no reply', async () => {
		using f = fixture();
		await f.views.initialize();
		const site = { targetId: id, origin: 'https://example.test' };
		const responses: unknown[] = [];
		f.service.respondToPermission = async (...args) => { responses.push(args); };
		f.service.respondToPasswordSave = async (...args) => { responses.push(args); };

		f.events.fire({ ...site, type: 'permissionRequested', requestId: 'deny', permission: 'camera' });
		const permission = f.dialogs.dialogs[0]!;
		assert.equal(permission.request.kind, 'confirmation');
		permission.cancel();
		f.events.fire({ ...site, type: 'permissionRequested', requestId: 'retired', permission: 'camera' });
		f.events.fire({ ...site, type: 'passwordSaveRequested', requestId: 'save', username: 'reader', update: false });
		assert.equal(f.dialogs.dialogs.length, 2);
		f.events.fire({ type: 'passwordRequestClosed', requestId: 'save', targetId: id });
		f.events.fire({ type: 'permissionRequestClosed', requestId: 'retired', targetId: id });
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(f.dialogs.dialogs.length, 0);
		assert.deepEqual(responses, [[id, 'deny', false]]);
	});

	test('credential storage failures use the standard warning without asking for credentials again', async () => {
		using f = fixture();
		await f.views.initialize();
		f.events.fire({ type: 'authenticationStorageFailed', targetId: id });
		const dialog = f.dialogs.dialogs[0]!;
		assert.equal(dialog.request.kind, 'message');
		assert.equal(dialog.request.severity, DialogSeverity.Warning);
		assert.match(dialog.request.message, /sign-in will continue without saving/);
		assert.equal(dialog.request.primaryButton, 'OK');
		dialog.close({ button: DialogResult.Primary });
	});

	test('new user pages resolve storage preferences, remote isolation and live backend trust', async () => {
		using f = fixture();
		const create = () => f.views.createBrowserView({ initialUrl: 'https://example.test/', owner: { type: 'user' } });
		const first = await create();
		assert.equal(first.model!.info.session.scope, BrowserViewStorageScope.Global);
		await f.configuration.updateValue('workbench.browser.dataStorage', 'workspace', ConfigurationTarget.MEMORY);
		assert.equal((await create()).model!.info.session.scope, BrowserViewStorageScope.Workspace);
		assert.equal(first.model!.info.session.scope, BrowserViewStorageScope.Global);
		await f.configuration.updateValue('workbench.browser.dataStorage', 'global', ConfigurationTarget.MEMORY);
		f.remote = 'ssh-remote+test';
		assert.equal((await create()).model!.info.session.scope, BrowserViewStorageScope.Workspace);
		f.trusted = false;
		assert.equal((await create()).model!.info.session.scope, BrowserViewStorageScope.Ephemeral);
		f.trustUnavailable = true;
		assert.equal((await create()).model!.info.session.scope, BrowserViewStorageScope.Ephemeral);
		f.trustUnavailable = false;
		f.trusted = true; f.remote = undefined; f.state = WorkbenchState.EMPTY;
		await f.configuration.updateValue('workbench.browser.dataStorage', 'workspace', ConfigurationTarget.MEMORY);
		assert.equal((await create()).model!.info.session.scope, BrowserViewStorageScope.Ephemeral);
		const agent = await f.views.createBrowserView({ initialUrl: 'https://example.test/', owner: { type: 'agent', sessionId: 'thread-one' }, session: { scope: BrowserViewStorageScope.Agent, affinity: 'thread-one' } });
		assert.deepEqual(agent.model!.info.session, { scope: BrowserViewStorageScope.Agent, affinity: 'thread-one' });
	});

	test('provider network status follows its backing host instead of the opaque runtime authority', () => {
		using f = fixture();
		const ambient: IAgentHostConnectionInfo = {
			id: 'local', authority: 'local', address: undefined, name: 'Current Window', isAmbient: true,
			state: 'ready', connection: undefined, remoteConnection: undefined, directory: undefined,
		};
		const remote = { ...ambient, id: 'build', authority: 'ssh+build', name: 'Build host', isAmbient: false };
		f.hosts.push(ambient, remote);
		const localRuntime = createProviderRemoteWorkspaceUri('containers', 'local-container', '/work');
		const remoteRuntime = createProviderRemoteWorkspaceUri('containers', 'remote-container', '/work', 'ssh+build');
		assert.deepEqual(f.views.getNetworkStatus({ authority: localRuntime.authority, root: '/work' }), {
			label: 'Current Window', connected: true, proxySupported: undefined,
		});
		assert.deepEqual(f.views.getNetworkStatus({ authority: remoteRuntime.authority, root: '/work' }), {
			label: 'Build host', connected: true, proxySupported: undefined,
		});
		f.hosts[1] = { ...remote, state: 'crashed' };
		assert.deepEqual(f.views.getNetworkStatus({ authority: remoteRuntime.authority, root: '/work' }), {
			label: 'Build host', connected: false, proxySupported: undefined,
		});
	});

	test('registered navigation commands call the current page owner and hard reload preserves cache bypass', async () => {
		using f = fixture(); await f.views.initialize();
		IsSessionsWindowContext.bindTo(f.services.get(IContextKeyService)).set(true);
		SessionsCodeEditorContext.bindTo(f.services.get(IContextKeyService)).set(false);
		f.active = f.views.getKnownBrowserViews().get(id);
		const calls: string[] = [];
		f.service.goBack = async () => { calls.push('back'); };
		f.service.goForward = async () => { calls.push('forward'); };
		f.service.reload = async (_id, hard) => { calls.push(hard ? 'hard' : 'reload'); };
		for (const command of ['goBack', 'goForward']) {
			await f.services.invokeFunction(CommandsRegistry.getCommand('workbench.action.browser.' + command)!);
		}
		assert.deepEqual(calls, []);
		f.events.fire({ type: 'stateChanged', state: { ...info.state, canGoBack: true, canGoForward: true } });
		for (const command of ['goBack', 'goForward', 'reload', 'hardReload']) {
			await f.services.invokeFunction(CommandsRegistry.getCommand('workbench.action.browser.' + command)!);
		}
		assert.deepEqual(calls, ['back', 'forward', 'reload', 'hard']);
	});

	test('browser tab menus omit file commands and retain the clicked page across tab moves', async () => {
		using f = fixture();
		await f.views.initialize();
		const clicked = f.views.getKnownBrowserViews().get(id)!;
		await clicked.resolve();
		const other = f.views.getOrCreateLazy({ id: 'browser_target_223e4567-e89b-12d3-a456-426614174000', url: 'https://other.test/', title: 'Other', session: info.session });
		const inputs: IResourceEditorInput[] = [clicked];
		const closed: IResourceEditorInput[] = [];
		const group = {
			id: 1, inputs, selectedInputs: [], activeInput: other,
			isSticky: () => false,
			closeEditor: async (input: IResourceEditorInput) => { closed.push(input); inputs.splice(inputs.indexOf(input), 1); return true; },
		} as unknown as IEditorGroup;
		f.services.registerInstance(IEditorGroupsService, { getGroup: groupId => groupId === 1 ? group : undefined } as IEditorGroupsService);
		let copied = '';
		f.services.registerInstance(IClipboardService, { writeText: async value => { copied = value; } } as IClipboardService);
		using contexts = new ContextKeyService();
		EditorsVisibleContext.bindTo(contexts).set(true);
		EditorGroupEditorsCountContext.bindTo(contexts).set(1);
		ActiveEditorFirstInGroupContext.bindTo(contexts).set(true);
		ActiveEditorLastInGroupContext.bindTo(contexts).set(true);
		using commands = new CommandService(f.services);
		const menus = new MenuService(commands, contexts);
		const argument = { groupId: 1, editorIndex: 0, editor: clicked };
		const actions = () => menus.getMenuActions(MenuId.BrowserTabContext, contexts, { arg: argument }).flatMap(([, actions]) => actions);
		const ids = actions().map(action => action.id);
		assert.ok(ids.includes('workbench.action.browser.tab.copyUrl'));
		assert.ok(!ids.includes('workbench.action.browser.tab.closeOthers'));
		assert.ok(!ids.includes('workbench.action.browser.tab.closeLeft'));
		assert.ok(!ids.includes('workbench.action.browser.tab.closeRight'));
		assert.ok(!ids.includes('workbench.action.reopenWithEditor'));
		assert.ok(!ids.includes('workbench.action.closeUnmodifiedEditors'));
		await actions().find(action => action.id === 'workbench.action.browser.tab.copyUrl')!.run();
		assert.equal(copied, info.state.url);
		const reloaded: unknown[] = [];
		f.service.reload = async (target, hard) => { reloaded.push([target, hard]); };
		inputs.unshift({ resource: URI.file('/workspace/file.txt') });
		inputs.push(other);
		await actions().find(action => action.id === 'workbench.action.browser.tab.hardReload')!.run();
		assert.deepEqual(reloaded, [[id, true]]);
		await commands.executeCommand('workbench.action.browser.tab.closeRight', argument);
		assert.deepEqual(closed, [other]);
		assert.equal(inputs[0]!.resource.scheme, 'file');
		inputs.splice(inputs.indexOf(clicked), 1);
		await commands.executeCommand('workbench.action.browser.tab.reload', argument);
		assert.equal(reloaded.length, 1);
	});

	test('browser developer tools are offered only for a browser editor and toggle its page', async () => {
		using f = fixture();
		await f.views.initialize();
		using contexts = new ContextKeyService();
		const activeEditor = ActiveEditorContext.bindTo(contexts);
		const hasUrl = CONTEXT_BROWSER_HAS_URL.bindTo(contexts);
		const hasError = CONTEXT_BROWSER_HAS_ERROR.bindTo(contexts);
		const devToolsOpen = CONTEXT_BROWSER_DEVTOOLS_OPEN.bindTo(contexts);
		using commands = new CommandService(f.services);
		const menus = new MenuService(commands, contexts);
		const developerTools = () => menus.getMenuActions(MenuId.CommandPalette)
			.flatMap(([, actions]) => actions)
			.find(action => action.id === 'workbench.action.browser.toggleDevTools');
		assert.equal(developerTools(), undefined);
		activeEditor.set(BrowserViewEditorId);
		assert.equal(developerTools(), undefined);
		hasUrl.set(true);
		hasError.set(true);
		assert.equal(developerTools(), undefined);
		hasError.set(false);
		f.active = f.views.getKnownBrowserViews().get(id);
		const toggled: string[] = [];
		f.service.toggleDevTools = async targetId => { toggled.push(targetId); };
		const action = developerTools();
		assert.ok(action?.enabled);
		// A webpage beside Chat owns DevTools independently of Code's document tools.
		IsSessionsWindowContext.bindTo(contexts).set(true);
		SessionsCodeEditorContext.bindTo(contexts).set(false);
		assert.ok(developerTools()?.enabled);
		const pane = Object.create(BrowserEditor.prototype, { model: { value: await f.views.getKnownBrowserViews().get(id)!.resolve() } });
		const toolbarAction = () => menus.getMenuActions(MenuId.BrowserActionsToolbar, contexts, { arg: pane })
			.flatMap(([, actions]) => actions)
			.find(candidate => candidate.id === 'workbench.action.browser.toggleDevTools');
		assert.equal(toolbarAction()?.checked, false);
		await toolbarAction()!.run();
		assert.deepEqual(toggled, [id]);
		devToolsOpen.set(true);
		assert.equal(toolbarAction()?.checked, true);
		hasError.set(true);
		assert.equal(toolbarAction()?.enabled, false);
		activeEditor.set('workbench.editor.theme');
		f.active = undefined;
		assert.equal(developerTools(), undefined);
	});

	test('browser Chat selection and DevTools remain separate toolbar actions', async () => {
		using f = fixture();
		await f.views.initialize();
		using contexts = new ContextKeyService();
		ActiveEditorContext.bindTo(contexts).set(BrowserViewEditorId);
		CONTEXT_BROWSER_HAS_URL.bindTo(contexts).set(true);
		ChatContextKeys.enabled.bindTo(contexts).set(true);
		IsSessionsWindowContext.bindTo(contexts).set(true);
		SessionsCodeEditorContext.bindTo(contexts).set(false);
		using commands = new CommandService(f.services);
		const menus = new MenuService(commands, contexts);
		const model = await f.views.getKnownBrowserViews().get(id)!.resolve();
		const pane = Object.create(BrowserEditor.prototype, {
			model: { value: model },
			ensureBrowserFocus: { value: () => { } },
		});
		const actions = menus.getMenuActions(MenuId.BrowserActionsToolbar, contexts, { arg: pane }).flatMap(([, actions]) => actions);
		const chat = actions.find(action => action instanceof SubmenuItemAction && action.item.submenu === MenuId.BrowserChatActionsMenu) as SubmenuItemAction;
		assert.ok(chat);
		assert.equal(chat.item.icon?.id, 'inspect');
		assert.equal(chat.item.isSplitButton, true);
		assert.deepEqual(chat.actions.map(action => action.id), [BrowserViewCommandId.AddElementToChat, BrowserViewCommandId.AddElementCommentToChat, BrowserViewCommandId.AddAreaScreenshotToChat]);
		assert.ok(actions.find(action => action.id === BrowserViewCommandId.ToggleDevTools)?.enabled);
		const selections: unknown[] = [];
		f.service.toggleElementSelection = async (target, active, options) => { selections.push({ target, active, options }); };
		await chat.actions[0]!.run();
		assert.deepEqual(selections, [{ target: id, active: true, options: { mode: BrowserElementSelectionMode.Select, continuous: false, highlightFocusedElement: true } }]);
		f.events.fire({ type: 'stateChanged', state: { ...info.state, elementSelectionState: { active: true, options: { mode: BrowserElementSelectionMode.Select } } } });
		await chat.actions[0]!.run();
		assert.equal((selections[1] as { active: boolean; }).active, false);
	});

	test('the browser tab command lists contextual pages and rechecks ownership before opening a stale selection', async () => {
		using f = fixture();
		await f.views.initialize();
		using resources = new DisposableStore();
		const accepted = resources.add(new Emitter<void>());
		const hidden = resources.add(new Emitter<void>());
		const query = resources.add(new Emitter<string>());
		const shown = promiseWithResolvers<void>();
		type Pick = IQuickPickItem & { viewId?: string; };
		const picker = {
			items: [] as Pick[], activeItems: [] as Pick[], selectedItems: [] as Pick[], value: '',
			ariaLabel: '', placeholder: '', sortByLabel: false,
			onDidHide: hidden.event, onDidAccept: accepted.event, onDidChangeValue: query.event,
			show: () => shown.resolve(), hide: () => hidden.fire(), dispose: () => { }, [Symbol.dispose]: () => { },
		};
		f.services.registerInstance(IBrowserViewWorkbenchService, f.views);
		f.services.registerInstance(IQuickInputService, { createQuickPick: () => picker as unknown as IQuickPick<IQuickPickItem> } as unknown as IQuickInputService);
		let included = true;
		using changed = new Emitter<void>();
		using filter = f.views.registerContextualFilter({ include: () => included, onDidChange: changed.event });
		const command = Promise.resolve(f.services.invokeFunction(CommandsRegistry.getCommand('workbench.action.browser.quickOpen')!));
		await shown.promise;
		assert.deepEqual(picker.items.map(item => item.label), ['Original page', 'Open new browser tab']);
		const selected = picker.items[0]!;
		picker.activeItems = [selected];
		f.events.fire({ type: 'stateChanged', state: { ...info.state, title: 'Changed title' } });
		assert.equal(picker.activeItems[0]!.viewId, id);
		assert.equal(picker.activeItems[0]!.label, 'Changed title');
		picker.selectedItems = [selected];
		included = false;
		changed.fire();
		assert.deepEqual(picker.items.map(item => item.label), ['Open new browser tab']);
		accepted.fire();
		await command;
		assert.deepEqual(f.opened, []);
	});

	test('open handlers suppress background presentation while retaining the Main page and owner', async () => {
		using f = fixture();
		const calls: string[] = [];
		using handler = f.views.registerOpenHandler({
			resolveEditorOpenOptions: (_input, owner) => {
				calls.push(owner.type === 'agent' ? owner.sessionId : 'user');
				return owner.type === 'user' ? undefined : false;
			},
		});
		const input = await f.views.createBrowserView({
			initialUrl: 'https://example.test/background',
			owner: { type: 'agent', sessionId: 'background-thread' },
			session: { scope: BrowserViewStorageScope.Agent, affinity: 'background-thread' },
		});
		assert.deepEqual([calls, f.opened, f.destroyed, input.model?.info.owner], [['background-thread'], [], [], { type: 'agent', sessionId: 'background-thread' }]);
		assert.equal(f.views.getKnownBrowserViews().get(input.id), input);
	});

	test('Main-created pages consult the same open handlers and a removed handler permits the next page', async () => {
		using f = fixture();
		await f.views.initialize();
		const evaluated = promiseWithResolvers<void>();
		const handler = f.views.registerOpenHandler({ resolveEditorOpenOptions: () => { evaluated.resolve(); return false; } });
		const targetId = 'browser_target_123e4567-e89b-12d3-a456-426614174001';
		f.events.fire({ type: 'created', info: { ...info, id: targetId, state: { ...info.state, targetId } } });
		await evaluated.promise;
		assert.deepEqual([f.opened, f.destroyed], [[], []]);
		handler.dispose();
		await f.views.createBrowserView({ initialUrl: 'about:blank', owner: { type: 'user' }, session: info.session });
		assert.equal(f.opened.length, 1);
	});

	test('context filters compose, notify consumers and keep sandbox storage restricted to its owner', async () => {
		using f = fixture();
		await f.views.initialize();
		const agentId = 'browser_target_123e4567-e89b-12d3-a456-426614174002';
		const owner = { type: 'agent' as const, sessionId: 'thread-two' };
		f.events.fire({ type: 'created', info: { ...info, id: agentId, owner, session: { scope: BrowserViewStorageScope.Agent, affinity: owner.sessionId }, state: { ...info.state, targetId: agentId } } });
		await f.editorOpened.promise;
		using changed = new Emitter<void>();
		let allowedId = agentId;
		let notifications = 0;
		using listener = f.views.onDidChangeBrowserViews(() => notifications++);
		const filter = f.views.registerContextualFilter({ include: input => input.id === allowedId, onDidChange: changed.event });
		assert.deepEqual([...f.views.getContextualBrowserViews().keys()], [agentId]);
		assert.deepEqual([...f.views.getContextualBrowserViews({ sandboxSessionId: 'thread-one' }).keys()], []);
		assert.deepEqual([...f.views.getContextualBrowserViews({ sandboxSessionId: owner.sessionId }).keys()], [agentId]);
		allowedId = id;
		changed.fire();
		assert.deepEqual([...f.views.getContextualBrowserViews().keys()], [id]);
		filter.dispose();
		assert.deepEqual([...f.views.getContextualBrowserViews().keys()], [id, agentId]);
		assert.equal(notifications, 3);
	});

	test('new user pages record their source once without emitting a website address', async () => {
		using f = fixture();
		await f.views.createBrowserView({ initialUrl: 'https://private.example.test/', owner: { type: 'user' }, session: { scope: BrowserViewStorageScope.Workspace } });
		assert.deepEqual(f.telemetryEvents, [{ name: 'integratedBrowser.open', data: { source: 'commandWithUrl' } }]);
	});

	test('close reaches model consumers and finishes closing the old editor before opening a replacement', async () => {
		using f = fixture();
		await f.views.initialize();
		const original = f.views.getKnownBrowserViews().get(id)!;
		const model = await original.resolve();
		f.groupInputs.push(original);
		const closing = promiseWithResolvers<void>();
		const closed = promiseWithResolvers<void>();
		f.closeEditor = async input => {
			closing.resolve();
			await closed.promise;
			f.groupInputs.splice(f.groupInputs.indexOf(input), 1);
			return true;
		};
		const received: string[] = [];
		using listener = model.onDidClose(() => {
			received.push('closed');
			f.info = { ...info, state: { ...info.state, title: 'Replacement page' } };
			f.events.fire({ type: 'created', info: f.info });
		});
		f.events.fire({ type: 'closed', targetId: id });
		assert.deepEqual(received, ['closed']);
		await closing.promise;
		assert.deepEqual(f.opened, []);
		closed.resolve();
		await f.editorOpened.promise;
		const replacement = f.views.getKnownBrowserViews().get(id)!;
		assert.deepEqual([original.isDisposed, replacement !== original, replacement.label, f.groupInputs, f.destroyed], [true, true, 'Replacement page', [replacement], []]);
	});

	test('Workbench shutdown releases an input whose page close is still pending', async () => {
		using f = fixture();
		await f.views.initialize();
		const input = f.views.getKnownBrowserViews().get(id)!;
		f.events.fire({ type: 'closed', targetId: id });
		f.views.dispose();
		assert.equal(input.isDisposed, true);
		await Promise.resolve();
	});

	test('creation rejects if Main closes the reserved page before returning its snapshot', async () => {
		using f = fixture();
		const snapshot = promiseWithResolvers<IBrowserViewInfo>();
		const requested = promiseWithResolvers<string>();
		f.service.getOrCreateBrowserView = async targetId => { requested.resolve(targetId); return snapshot.promise; };
		const creation = f.views.createBrowserView({ initialUrl: 'about:blank', owner: { type: 'user' }, session: info.session });
		const targetId = await requested.promise;
		f.events.fire({ type: 'closed', targetId });
		snapshot.resolve({ ...info, id: targetId, state: { ...info.state, targetId } });
		await assert.rejects(creation, /BrowserTargetUnavailable/);
		assert.deepEqual([f.views.getKnownBrowserViews().has(targetId), f.opened], [false, []]);
	});

	test('initial discovery can recover after failure and still replay events received before its snapshot', async () => {
		using f = fixture();
		let attempts = 0;
		f.service.getBrowserViews = async () => {
			if (++attempts === 1) { throw new Error('Discovery unavailable'); }
			return [];
		};
		f.events.fire({ type: 'created', info });
		await assert.rejects(f.views.initialize(), /Discovery unavailable/);
		await f.views.initialize();
		await f.editorOpened.promise;
		assert.deepEqual([attempts, f.views.getKnownBrowserViews().size, f.opened.length], [2, 1, 1]);
	});

	test('restoration waits for a buffered close before exposing the initial page set', async () => {
		using f = fixture();
		const input = f.views.getOrCreateLazy({ id, url: info.state.url, title: info.state.title, session: info.session });
		f.groupInputs.push(input);
		const snapshot = promiseWithResolvers<readonly IBrowserViewInfo[]>();
		const closing = promiseWithResolvers<void>();
		const closed = promiseWithResolvers<void>();
		f.service.getBrowserViews = () => snapshot.promise;
		f.closeEditor = async () => { closing.resolve(); await closed.promise; f.groupInputs.length = 0; return true; };
		let ready = false;
		const initialization = f.views.initialize().then(() => { ready = true; });
		f.events.fire({ type: 'closed', targetId: id });
		snapshot.resolve([info]);
		await closing.promise;
		await Promise.resolve();
		assert.equal(ready, false);
		closed.resolve();
		await initialization;
		assert.deepEqual([input.isDisposed, f.views.getKnownBrowserViews().size, f.groupInputs], [true, 0, []]);
	});
});

function fixture() {
	const resources = new DisposableStore();
	const events = resources.add(new Emitter<BrowserViewEvent>());
	const editorEvents = resources.add(new Emitter<IEditorPartChangeEvent>());
	const f = {
		trusted: true, trustUnavailable: false, remote: undefined as string | undefined, state: WorkbenchState.FOLDER, active: undefined as IResourceEditorInput | undefined,
		hosts: [] as IAgentHostConnectionInfo[],
		info, events, editorEvents, groupInputs: [] as IResourceEditorInput[], opened: [] as IResourceEditorInput[], destroyed: [] as string[],
		editorOpened: promiseWithResolvers<void>(),
		closeEditor: async (input: IResourceEditorInput): Promise<boolean> => { f.groupInputs.splice(f.groupInputs.indexOf(input), 1); return true; },
	};
	const service: IBrowserViewService = {
		_serviceBrand: undefined,
		controlPage: async () => { },
		respondToPasswordSave: async () => { }, respondToPasswordFill: async () => { }, respondToAuthentication: async () => { }, setPermissions: async () => { }, respondToFileRequest: async () => { },
		toggleDevTools: async () => { }, clearAllData: async () => { }, clearStorage: async () => { }, setBrowserZoomIndex: async () => { }, setDeviceEmulation: async () => { },
		updateWindowConfiguration: async () => { }, getConsoleLogs: async () => '', getSelectedText: async () => '', getAccessibilityTree: async () => '', findInPage: async () => { }, stopFindInPage: async () => { },
		toggleElementSelection: async () => { }, setElementComments: async () => { }, toggleAreaSelection: async () => { }, captureScreenshot: async () => { throw new Error('Unexpected screenshot'); },
		getBrowserHistory: async () => ({ items: [] }), deleteBrowserHistory: async () => { },
		getWebsiteFavicon: async () => undefined,
		getBrowserViews: async () => [f.info],
		getOrCreateBrowserView: async (targetId, options) => ({ ...f.info, id: targetId, owner: options.owner, session: options.session, state: { ...f.info.state, targetId, url: options.initialUrl } }),
		getState: async targetId => ({ ...f.info.state, targetId }),
		getSharing: async () => [], setSharing: async () => { }, respondToUserControl: async () => { }, respondToPermission: async () => { }, clearPermissions: async () => { }, cancelDownloads: async () => { },
		loadURL: async () => { }, goBack: async () => { }, goForward: async () => { }, reload: async () => { }, stop: async () => { }, focus: async () => { }, layout: async () => { }, setVisible: async () => { },
		destroyBrowserView: async targetId => { f.destroyed.push(targetId); }, onDidEvent: events.event,
	};
	const editors: IEditorService = {
		...emptyEditorServiceState,
		onDidActiveEditorChange: Event.None, onDidVisibleEditorsChange: Event.None, get activeEditor() { return f.active; }, visibleEditors: [], focusActiveEditor: () => { },
		openEditor: async input => {
			f.opened.push(input);
			if ('resolve' in input && typeof input.resolve === 'function') { await input.resolve(); }
			f.groupInputs.push(input);
			f.editorOpened.resolve();
		},
	};
	const editorPart = {
		onDidChangeEditors: editorEvents.event,
		groups: [{ inputs: f.groupInputs, closeEditor: (input: IResourceEditorInput) => f.closeEditor(input) }],
	} as unknown as IEditorPart;
	const dialogs = resources.add(new DialogService());
	const telemetryEvents: Array<{ name: string; data: unknown; }> = [];
	const telemetry = new NullTelemetryServiceShape();
	telemetry.publicLog2 = (name, data) => { telemetryEvents.push({ name, data }); };
	const configuration = resources.add(new InMemoryConfigurationService());
	const services = resources.add(new InstantiationService(new ServiceCollection(
		[IConfigurationService, configuration],
		[IWorkspaceContextService, {
			onDidChangeWorkspace: Event.None,
			onDidChangeWorkspaceFolders: Event.None,
			onDidChangeWorkbenchState: Event.None,
			onDidChangeWorkspaceName: Event.None, getWorkspace: () => ({ id: 'browser-test', folders: [], ...(f.remote ? { remoteAuthority: f.remote } : {}) }), getWorkbenchState: () => f.state, getWorkspaceFolder: () => null
		}],
		[IWorkspaceTrustManagementService, resources.add(Object.assign(new TestWorkspaceTrustManagementService(), { onDidChangeTrust: Event.None, getUriTrustInfo: async (uri: import('../../../../../base/common/uri.js').URI) => ({ uri, trusted: true, permissions: undefined }), getWorkspaceTrustInfo: async () => { if (f.trustUnavailable) { throw new Error('Backend unavailable'); } return { isTrusted: f.trusted, isReadOnly: false }; } } satisfies Partial<IWorkspaceTrustManagementService>))], [IFileService, { readFileBytes: async () => { throw new Error('No test file configured'); } } as unknown as IFileService], [INotificationService, {} as INotificationService], [IBrowserViewService, service], [IEditorService, editors], [IEditorPart, editorPart], [IEditorPartsService, editorPart as IEditorPartsService], [IContextKeyService, resources.add(new ContextKeyService())], [IAgentHostConnectionsService, {
			_serviceBrand: undefined,
			get ambientConnection(): never { throw new Error('Unexpected connection acquisition'); },
			onDidChangeConnections: Event.None, get connections() { return f.hosts; },
			resolveConnection: resource => f.hosts.find(host => !host.isAmbient && host.authority === resource.authority),
		} satisfies IAgentHostConnectionsService], [IDialogService, dialogs], [ITelemetryService, telemetry])));
	const views = resources.add(services.createInstance(BrowserViewWorkbenchService));
	return Object.assign(f, { [Symbol.dispose]: () => resources.dispose(), views, service, services, telemetryEvents, configuration, dialogs: dialogs.model });
}

import { IFileService } from '../../../../../platform/files/common/files.js';

import { IConfigurationService, ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import '../../electron-browser/features/browserDataStorageFeatures.js';

import '../../electron-browser/features/browserNavigationFeatures.js';
