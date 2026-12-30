import { CancellationToken } from '../../../base/common/cancellation.js';
import { IKeybindingService } from '../../../platform/keybinding/common/keybinding.js';
import { createLabelKeybindingService } from '../../../platform/keybinding/test/common/keybindingTestUtils.js';
import { registerTestComponentServices } from '../../../workbench/test/common/testEditorServices.js';
import { registerTestTitlebarServices } from '../../../workbench/test/common/testTitlebarServices.js';
import assert from 'node:assert/strict';
import { setup, test, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import type { IAction } from '../../../base/common/actions.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';

const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
for (const [name, value] of Object.entries({
	window: browser.window,
	document: browser.window.document,
	Node: browser.window.Node,
	Element: browser.window.Element,
	HTMLElement: browser.window.HTMLElement,
	Event: browser.window.Event,
	MouseEvent: browser.window.MouseEvent,
})) {
	Object.defineProperty(globalThis, name, { configurable: true, value });
}

const { InstantiationService } = await import('../../../platform/instantiation/common/instantiationService.js');
const { IConfigurationService } = await import('../../../platform/configuration/common/configuration.js');
const { BrowserContextViewService } = await import('../../../platform/contextview/browser/contextViewService.js');
const { HoverService, IHoverService } = await import('../../../platform/hover/browser/hoverService.js');
const { Event } = await import('../../../base/common/event.js');
const { setARIAContainer } = await import('../../../base/browser/ui/aria/aria.js');
const { ActivityBar } = await import('../../browser/parts/activitybar/activityBarPart.js');
const { MenusRegistry, IMenuService } = await import('../../../platform/actions/common/actions.js');
const { MenuService } = await import('../../../platform/actions/common/menuService.js');
const { ContextKeyService, IContextKeyService } = await import('../../../platform/contextkey/browser/contextKeyService.js');
const { CommandRegistry, CommandsRegistry, ICommandService } = await import('../../../platform/commands/common/commands.js');
const { CommandService } = await import('../../../workbench/services/commands/common/commandService.js');
const { IEditorService } = await import('../../../workbench/services/editor/common/editorService.js');
const { IEditorPart } = await import('../../../workbench/browser/parts/editor/editorPart.js');
const { IAgentWindowService, pointerNavigation } = await import('../../../workbench/services/sessions/common/agentWindowService.js');
const { IProjectsViewService } = await import('../../../workbench/contrib/sessions/browser/projects/projectsView.js');
const { DisposableStore } = await import('../../../base/common/lifecycle.js');
const { Menus } = await import('../../../workbench/contrib/sessions/browser/menus.js');
const { ActivityBarItemContext } = await import('../../../workbench/contrib/sessions/common/sessionContextKeys.js');
const { Lxicon } = await import('../../../base/common/lxicons.js');
const { IStorageService, StorageScope, StorageTarget } = await import('../../../platform/storage/common/storage.js');
const { BrowserStorageService } = await import('../../../workbench/services/storage/browser/storageService.js');
await import('../../sessions.common.main.js');
suiteTeardown(() => browser.window.close());
setup(() => browser.window.localStorage.clear());
const { TestConfigurationService: WorkbenchConfigurationService } = await import('../../../workbench/services/configuration/test/common/testServices.js');

test('Sessions common entry registers the shared speech service for unavailable capture hosts', async () => {
	const { getSingletonServiceDescriptors } = await import('../../../platform/instantiation/common/extensions.js');
	const { ServiceCollection } = await import('../../../platform/instantiation/common/serviceCollection.js');
	const { IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService } = await import('../../../platform/dictation/common/dictation.js');
	const { ISpeechService } = await import('../../../workbench/contrib/speech/common/speechService.js');
	const registrations = getSingletonServiceDescriptors().filter(([id]) => id === ISpeechService);
	assert.equal(registrations.length, 1);
	const { IExtensionService } = await import('../../../workbench/services/extensions/common/extensionService.js');
	using services = new InstantiationService(new ServiceCollection(...registrations, [IExtensionService, undefined], [IConfigurationService, undefined], [IContextKeyService, undefined]));
	services.registerInstance(IVoiceCodeTranscriptionBackendService, NullVoiceCodeTranscriptionBackendService);
	const speech = services.get(ISpeechService);
	assert.equal(speech.hasSpeechProvider, false);
	await assert.rejects(speech.createSpeechToTextSession(CancellationToken.None), /No speech extension provider/);
	assert.equal(speech.hasActiveSpeechToTextSession, false);
});

test('Sessions common entry supplies shared Chat services and startup contributions without IDE window actions', async () => {
	const { getSingletonServiceDescriptors } = await import('../../../platform/instantiation/common/extensions.js');
	const { WorkbenchContributionsRegistry } = await import('../../../workbench/common/contributions.js');
	const { IChatEditingService } = await import('../../../workbench/contrib/chat/common/editing/chatEditingService.js');
	const { IChatDebugService } = await import('../../../workbench/contrib/chat/common/chatDebugService.js');
	const { IChatResponseResourceFileSystemProvider } = await import('../../../workbench/contrib/chat/common/widget/chatResponseResourceFileSystemProvider.js');
	const registrations = getSingletonServiceDescriptors();
	for (const id of [IChatEditingService, IChatDebugService, IChatResponseResourceFileSystemProvider]) {
		assert.equal(registrations.filter(([candidate]) => candidate === id).length, 1, String(id));
	}
	using services = new InstantiationService();
	using host = WorkbenchContributionsRegistry.createHost(services, undefined, [
		'chatResponseResourceWorkbenchContribution', 'chat.edits.editorOverlay', 'chat.promptLanguageFeatures',
	]);
	assert.equal(host.phase, undefined);
});

test('Discussions is the only registered entry for Bots and Collab in the Agent Window', () => {
	assert.equal(typeof CommandsRegistry.getCommand('sessions.open.discussions'), 'function');
	for (const id of ['sessions.open.bots', 'sessions.show.bot', 'sessions.open.collaboration', 'ash.collaboration.open']) {
		assert.equal(CommandsRegistry.getCommand(id), undefined, id);
	}
});

test('the Agent Window opens linked issues without a standalone Symphony or workflow entry', () => {
	assert.equal(typeof CommandsRegistry.getCommand('sessions.open.symphonyIssue'), 'function');
	for (const id of ['sessions.open.workflows', 'sessions.newWorkflow', 'sessions.scheduleWorkflow', 'sessions.open.symphony', 'sessions.symphony.sortProjects']) {
		assert.equal(CommandsRegistry.getCommand(id), undefined, id);
	}
});

test('Sessions owns Prompt authoring command registration until its contribution host closes', async () => {
	const { WorkbenchContributionsRegistry, WorkbenchPhase } = await import('../../../workbench/common/contributions.js');
	const { CommandsRegistry } = await import('../../../platform/commands/common/commands.js');
	using services = new InstantiationService();
	const commands = ['workbench.command.new.agent', 'workbench.command.new.instructions', 'workbench.action.chat.configure.customagents', 'workbench.action.chat.run.prompt', 'workbench.action.chat.run.prompt.current', 'workbench.action.chat.configure.skills', 'workbench.action.chat.newWithCurrentAgent', 'workbench.action.chat.importInstructions'];
	const host = WorkbenchContributionsRegistry.createHost(services, undefined, ['chat.newPromptFileActions', 'chat.agentActions', 'chat.runPromptActions', 'chat.skillActions', 'chat.promptActions']);
	try {
		host.advance(WorkbenchPhase.BlockStartup);
		for (const id of commands) assert.equal(typeof CommandsRegistry.getCommand(id), 'function');
	} finally { host.dispose(); }
	for (const id of commands) assert.equal(CommandsRegistry.getCommand(id), undefined);
});

test('Sessions common entry supplies the shared editor Worker service in each window scope', async () => {
	const { getSingletonServiceDescriptors } = await import('../../../platform/instantiation/common/extensions.js');
	const { ServiceCollection } = await import('../../../platform/instantiation/common/serviceCollection.js');
	const { IWebWorkerService } = await import('../../../platform/webWorker/browser/webWorkerService.js');
	const { WebWorkerService } = await import('../../../platform/webWorker/browser/webWorkerServiceImpl.js');
	const registrations = getSingletonServiceDescriptors().filter(([id]) => id === IWebWorkerService);
	assert.equal(registrations.length, 1);
	assert.equal(registrations[0][1].supportsDelayedInstantiation, true);
	using firstWindow = new InstantiationService(new ServiceCollection(...registrations));
	using secondWindow = new InstantiationService(new ServiceCollection(...registrations));
	const first = firstWindow.get(IWebWorkerService);
	assert.ok(first instanceof WebWorkerService);
	assert.equal(firstWindow.get(IWebWorkerService), first);
	assert.notEqual(secondWindow.get(IWebWorkerService), first);
});

test('New Chat is selected only while the current page shows a new draft', async () => {
	const ownerDocument = browser.window.document;
	ownerDocument.body.replaceChildren();
	const executedActions: string[] = [];
	const contextMenu: IContextMenuService = {
		_serviceBrand: undefined,
		contextMenuStyle: 'custom' as const,
		onDidShowContextMenu: Event.None,
		onDidHideContextMenu: Event.None,
		showContextMenu() { },
		hideContextMenu() { },
	};
	const configuration = new WorkbenchConfigurationService();
	using contextViews = new BrowserContextViewService(ownerDocument.body);
	using hovers = new HoverService(configuration, contextViews, contextMenu);
	using services = new InstantiationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IContextMenuService, contextMenu);
	services.registerInstance(IHoverService, hovers);
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'sessions', flushInterval: 0 });
	services.registerInstance(IStorageService, storage);
	const registry = new CommandRegistry();
	let created = 0;
	using create = registry.register('sessions.projects.createFromCatalog', () => { created++; });
	using menuServices = registerMenus(services, registry);
	using executed = services.get(ICommandService).onWillExecuteCommand(event => { if (event.commandId === 'sessions.newSession') { executedActions.push('chat'); } else if (event.commandId.startsWith('sessions.open.')) { executedActions.push(event.commandId.slice('sessions.open.'.length)); } });
	const bar = registerTestComponentServices(services).createInstance(ActivityBar, ownerDocument.body);
	try {
		const buttons = [...bar.domNode.querySelectorAll<HTMLButtonElement>('button.ash-sessions-activity-item')];
		assert.deepEqual(buttons.map(button => ({
			icon: button.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'),
			disabled: button.disabled,
		})), [
			{ icon: 'add-large', disabled: false },
			{ icon: 'search-large', disabled: false },
			{ icon: 'projects', disabled: false },
			{ icon: 'library', disabled: false },
			{ icon: 'briefcase', disabled: false },
			{ icon: 'ellipsis-large', disabled: false },
		]);
		assert.deepEqual([...bar.domNode.querySelectorAll(':scope > [role="toolbar"]')].map(group =>
			[...group.querySelectorAll('button.ash-sessions-activity-item')].map(button => button.textContent),
		), [['New Chat', 'Search', 'Projects', 'Your library', 'Customize', 'More']]);
		assert.equal(bar.domNode.querySelectorAll('.ash-composite-bar-navigation-item > button.ash-sessions-activity-item').length, 6);
		assert.equal(bar.domNode.querySelectorAll('.ash-composite-bar-navigation-item.checked').length, 0);
		assert.equal(buttons[0]?.getAttribute('aria-current'), null);
		assert.ok(!buttons[0]?.classList.contains('selected'));
		const contexts = services.get(IContextKeyService);
		contexts.setContext('sessions.isNewSession', true);
		assert.equal(buttons[0]?.getAttribute('aria-current'), 'page');
		assert.ok(buttons[0]?.classList.contains('selected'));
		buttons[2]?.click();
		assert.equal(buttons[2]?.getAttribute('aria-current'), 'page');
		assert.equal(buttons[0]?.getAttribute('aria-current'), null);
		assert.equal(buttons[0]?.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'), 'add-large');
		assert.equal(buttons[2]?.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'), 'projects');
		buttons[3]?.click();
		assert.equal(buttons[3]?.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'), 'library');
		buttons[4]?.click();
		assert.equal(buttons[4]?.getAttribute('aria-current'), 'page');
		assert.equal(bar.domNode.querySelectorAll('.ash-composite-bar-navigation-item.checked').length, 1);
		buttons[0]?.click();
		assert.deepEqual(executedActions, ['projects', 'artifacts', 'customize', 'chat']);
		assert.equal(buttons[0]?.getAttribute('aria-current'), 'page');
		assert.equal(buttons[4]?.getAttribute('aria-current'), null);
		contexts.setContext('sessions.isNewSession', false);
		assert.equal(buttons[0]?.getAttribute('aria-current'), null);
		assert.ok(buttons.every(button => !button.classList.contains('icon-only')));
		const add = buttons[2]!.parentElement!.querySelector<HTMLButtonElement>('.ash-sessions-activity-actions button')!;
		assert.equal(add.getAttribute('aria-label'), 'New project');
		const newArtifact = buttons[3]!.parentElement!.querySelector<HTMLButtonElement>('.ash-sessions-activity-actions button')!;
		assert.equal(newArtifact.getAttribute('aria-label'), 'New artifact');
		assert.equal(newArtifact.getAttribute('aria-haspopup'), 'menu');
		assert.equal(bar.domNode.querySelectorAll('.ash-sessions-activity-actions button').length, 2);
		add.click();
		assert.equal(created, 1);
		assert.equal(buttons[0]!.getAttribute('aria-current'), null);
		const requests: unknown[] = [];
		using observe = services.get(ICommandService).onWillExecuteCommand(event => {
			if (event.commandId === 'sessions.show.projects') requests.push(event.args[0]);
		});
		buttons[2]!.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true, detail: 1 }));
		// No intervening keydown or pointerdown. Each activation supplies its own focus intent.
		buttons[2]!.click();
		await services.get(ICommandService).executeCommand('sessions.open.projects');
		assert.deepEqual(requests, [pointerNavigation, undefined, undefined]);

		services.get(IContextKeyService).setContext('sessions.scheduledAvailable', true);
		const navigationButtons = [...bar.domNode.querySelectorAll<HTMLButtonElement>('button.ash-sessions-activity-item')];
		assert.deepEqual(navigationButtons.map(button => button.textContent), ['New Chat', 'Search', 'Scheduled', 'Projects', 'Your library', 'Customize', 'More']);
		navigationButtons[0]!.focus();
		navigationButtons[0]!.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		assert.equal(ownerDocument.activeElement, navigationButtons[1]);

		bar.dispose();
	} finally {
		bar.dispose();
		configuration.dispose();
	}
});

test('navigation order survives a new window and includes new menu contributions', async () => {
	using configuration = new WorkbenchConfigurationService();
	using contextViews = new BrowserContextViewService(document.body);
	let shownActions: readonly IAction[] = [];
	const contextMenu: IContextMenuService = { _serviceBrand: undefined, contextMenuStyle: 'custom' as const, onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu(delegate) { shownActions = delegate.getActions!(); }, hideContextMenu() { } };
	using hovers = new HoverService(configuration, contextViews, contextMenu);
	using services = new InstantiationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IContextMenuService, contextMenu);
	services.registerInstance(IHoverService, hovers);
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'sessions', flushInterval: 0 });
	services.registerInstance(IStorageService, storage);
	using menuServices = registerMenus(services);
	using bar = registerTestComponentServices(services).createInstance(ActivityBar, document.body);
	setARIAContainer(document.body);
	const buttons = [...bar.domNode.querySelectorAll<HTMLButtonElement>('button.ash-sessions-activity-item')];
	for (const fixed of [buttons[0]!, buttons.at(-1)!]) {
		assert.equal(fixed.parentElement!.draggable, false);
		fixed.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
		assert.ok(shownActions.some(action => action.id === 'sessions.customizeSidebar'));
		assert.ok(!shownActions.some(action => ['sessions.activity.unpin', 'sessions.activity.moveBefore', 'sessions.activity.moveAfter'].includes(action.id)));
	}
	const source = buttons[1]!.parentElement!;
	const target = buttons[2]!.parentElement!;
	target.getBoundingClientRect = () => new browser.window.DOMRect(0, 36, 36, 36);
	const savedBeforeDrag = storage.get('sessions.sidebar.layout.chat', StorageScope.PROFILE);
	const announcement = () => document.querySelector('.ash-aria-live')!.textContent;
	const announcementBeforeDrag = announcement();
	const dragStart = new browser.window.MouseEvent('dragstart', { bubbles: true });
	Object.defineProperty(dragStart, 'dataTransfer', { value: { setData() { } } });
	source.dispatchEvent(dragStart);
	target.dispatchEvent(new browser.window.MouseEvent('dragover', { bubbles: true, clientY: 40 }));
	assert.equal(target.classList.contains('ash-dnd-drop-before'), true);
	target.dispatchEvent(new browser.window.MouseEvent('drop', { bubbles: true, clientY: 40 }));
	assert.equal(storage.get('sessions.sidebar.layout.chat', StorageScope.PROFILE), savedBeforeDrag);
	assert.equal(announcement(), announcementBeforeDrag);

	buttons[2]!.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
	await shownActions.find(action => action.id === 'sessions.activity.moveBefore')!.run();
	assert.equal(bar.domNode.querySelectorAll('button.ash-sessions-activity-item')[1], buttons[2]);
	await storage.flush();
	using restored = registerTestComponentServices(services).createInstance(ActivityBar, document.body);
	assert.deepEqual([...restored.domNode.querySelectorAll('button.ash-sessions-activity-item')].map(button => button.textContent), ['New Chat', 'Projects', 'Search', 'Your library', 'Customize', 'More']);
	using contribution = MenusRegistry.appendMenuItem(Menus.ActivityBar, { command: { id: 'test.activity', title: 'Test action', icon: Lxicon.chat }, order: 60 });
	assert.deepEqual([...restored.domNode.querySelectorAll('button.ash-sessions-activity-item')].map(button => button.textContent), ['New Chat', 'Projects', 'Search', 'Your library', 'Customize', 'Test action', 'More']);
	assert.equal(restored.domNode.querySelector('button')!.getAttribute('aria-current'), null);
});

test('sidebar maturity stays with the navigation button as its contribution changes', async () => {
	const { ContextKeyExpr } = await import('../../../platform/contextkey/common/contextkey.js');
	using services = new InstantiationService();
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'sidebar-maturity', flushInterval: 0 });
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IContextMenuService, { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu() { }, hideContextMenu() { } });
	using menuServices = registerMenus(services);
	const context = services.get(IContextKeyService);
	const id = 'test.maturity';
	const stage = context.createKey<string>('test.stage', 'preview');
	using items = new DisposableStore();
	for (const [value, tags] of [['preview', ['preview']], ['experiment', ['preview', 'experimental']], ['stable', undefined]] as const) {
		items.add(MenusRegistry.appendMenuItem(Menus.ActivityBar, {
			command: { id, title: 'Atlas', tags, icon: Lxicon.chat }, when: ContextKeyExpr.equals('test.stage', value),
		}));
	}
	using bar = registerTestComponentServices(services).createInstance(ActivityBar, document.body);
	const entry = () => bar.domNode.querySelector<HTMLButtonElement>(`[data-action-id="${id}"] button`)!;
	const button = entry();
	assert.equal(button.getAttribute('aria-label'), 'Atlas');
	assert.equal(button.querySelector('.ash-badge')?.textContent, 'Beta');
	assert.match(button.getAttribute('aria-description')!, /in beta/);
	stage.set('experiment');
	assert.equal(entry(), button);
	assert.equal(button.querySelector('.ash-badge')?.textContent, 'Experimental');
	assert.match(button.getAttribute('aria-description')!, /experimental/);
	stage.set('stable');
	assert.equal(entry(), button);
	assert.equal(button.querySelector('.ash-badge'), null);
	assert.equal(button.getAttribute('aria-description'), null);
});

test('sidebar order and visibility are scoped to each mode and restored in a new window', () => {
	using configuration = new WorkbenchConfigurationService();
	using contextViews = new BrowserContextViewService(document.body);
	const menus: IContextMenuService = { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu() { }, hideContextMenu() { } };
	using hovers = new HoverService(configuration, contextViews, menus);
	using services = new InstantiationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IContextMenuService, menus);
	services.registerInstance(IHoverService, hovers);
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'sidebar-layout', flushInterval: 0 });
	services.registerInstance(IStorageService, storage);
	using menuServices = registerMenus(services);
	const contexts = services.get(IContextKeyService);
	contexts.setContext('sessions.agentWindowMode', 'chat');
	storage.store('sessions.sidebar.layout.chat', JSON.stringify({
		order: ['sessions.customizeSidebar', 'sessions.open.workflows', 'sessions.open.customize', 'sessions.newSession'],
		overrides: { 'sessions.newSession': false, 'sessions.customizeSidebar': false, 'sessions.open.projects': false, 'sessions.open.workflows': true },
	}), StorageScope.PROFILE, StorageTarget.USER);
	storage.store('sessions.sidebar.layout.code', JSON.stringify({
		order: ['sessions.open.symphony', 'sessions.open.workflows', 'sessions.open.discussions'],
		overrides: { 'sessions.open.symphony': true, 'sessions.open.workflows': true, 'sessions.open.discussions': true },
	}), StorageScope.PROFILE, StorageTarget.USER);
	using bar = registerTestComponentServices(services).createInstance(ActivityBar, document.body);
	const labels = () => [...bar.domNode.querySelectorAll('.ash-sessions-activity-item')].map(button => button.textContent);
	assert.deepEqual(labels(), ['New Chat', 'Customize', 'Search', 'Your library', 'More']);
	contexts.setContext('sessions.agentWindowMode', 'code');
	assert.deepEqual(labels(), ['New Session', 'Discussions', 'Search', 'Projects', 'Customize', 'More']);
	const newSession = bar.domNode.querySelector<HTMLButtonElement>('button.ash-sessions-activity-item')!;
	newSession.click();
	assert.equal(newSession.getAttribute('aria-current'), null);
	assert.ok(!newSession.classList.contains('selected'));
	contexts.setContext('sessions.isNewSession', true);
	assert.equal(newSession.getAttribute('aria-current'), 'page');
	assert.ok(newSession.classList.contains('selected'));
	contexts.setContext('sessions.agentWindowMode', 'chat');
	assert.deepEqual(labels(), ['New Chat', 'Customize', 'Search', 'Your library', 'More']);
});

test('workspace mode controls switch retained pages, bind shortcuts and show compact tooltips', async () => {
	await import('../../contrib/agentWindow/browser/agentWindow.contribution.js');
	const { TitlebarPart } = await import('../../browser/parts/titlebarPart.js');
	const { AgentWindowModeContext } = await import('../../../workbench/contrib/sessions/common/sessionContextKeys.js');
	const { OPEN_AGENT_WINDOW_CHAT_MODE_COMMAND, OPEN_AGENT_WINDOW_CODE_MODE_COMMAND, OPEN_AGENT_WINDOW_MODE_COMMAND } = await import('../../../workbench/services/sessions/common/agentWindowService.js');
	const { KeybindingsRegistry } = await import('../../../platform/keybinding/common/keybindingsRegistry.js');
	const { KeyCode, KeyMod } = await import('../../../base/common/keyCodes.js');
	const { IsAuxiliaryWindowContext, IsSessionsWindowContext } = await import('../../../workbench/common/contextkeys.js');
	const { TerminalContextKeys } = await import('../../../workbench/contrib/terminal/common/terminalContextKey.js');
	const { decodeKeybinding, Keybinding, logicalKey, resolveKeybinding } = await import('../../../base/common/keybindings.js');
	const { OperatingSystem, operatingSystem } = await import('../../../base/common/platform.js');
	const ownerDocument = browser.window.document;
	ownerDocument.body.replaceChildren();
	using configuration = new WorkbenchConfigurationService();
	using views = new BrowserContextViewService(ownerDocument.body);
	const contextMenus: IContextMenuService = { _serviceBrand: undefined, contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu() { }, hideContextMenu() { } };
	const bindings = new Map([
		[OPEN_AGENT_WINDOW_CHAT_MODE_COMMAND, resolveKeybinding(Keybinding.single(logicalKey('ArrowLeft', { ctrlKey: true, altKey: true })), OperatingSystem.Windows)],
		[OPEN_AGENT_WINDOW_CODE_MODE_COMMAND, resolveKeybinding(Keybinding.single(logicalKey('ArrowRight', { ctrlKey: true, altKey: true })), OperatingSystem.Windows)],
	]);
	using hovers = new HoverService(configuration, views, contextMenus, {
		lookupKeybinding: commandId => bindings.get(commandId),
	});
	using contexts = new ContextKeyService();
	contexts.setContext(IsSessionsWindowContext.key, true);
	using services = new InstantiationService();
	using commands = new CommandService(services);
	services.registerInstance(IContextKeyService, contexts);
	services.registerInstance(ICommandService, commands);
	services.registerInstance(IHoverService, hovers);
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IContextMenuService, contextMenus);
	services.registerInstance(IMenuService, new MenuService(commands, contexts));
	const active = AgentWindowModeContext.bindTo(contexts);
	const opened: string[] = [];
	using openMode = CommandsRegistry.register(OPEN_AGENT_WINDOW_MODE_COMMAND, (_accessor, mode) => {
		assert.ok(mode === 'chat' || mode === 'code');
		opened.push(mode);
		active.set(mode);
	});
	using titlebar = registerTestTitlebarServices(registerTestComponentServices(services)).createInstance(TitlebarPart, ownerDocument.body, 'actions-only');
	const buttons = [...ownerDocument.querySelectorAll<HTMLButtonElement>('.ash-window-mode-control .ash-segmented-control-option')];
	assert.deepEqual(buttons.map(button => button.getAttribute('aria-label')), ['Ash', 'Code']);
	assert.equal(buttons[0]!.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'), 'chat');
	buttons[0]!.click();
	assert.deepEqual(opened, ['chat']);
	buttons[1]!.click();
	assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['false', 'true']);
	buttons[1]!.click();
	assert.deepEqual(opened, ['chat', 'code', 'code']);
	buttons[0]!.click();
	assert.deepEqual(opened, ['chat', 'code', 'code', 'chat']);
	assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['true', 'false']);
	active.set('code');
	assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['false', 'true']);

	hovers.showManagedHover(buttons[0]!);
	assert.equal(ownerDocument.querySelector('.ash-hover-compact .ash-hover-action > span')?.textContent, 'Ash');
	assert.deepEqual([...ownerDocument.querySelectorAll('.ash-hover-compact .ash-keybinding-label-keycap kbd')].map(node => node.textContent), ['Ctrl', 'Alt', '←']);
	hovers.showManagedHover(buttons[1]!);
	assert.equal(ownerDocument.querySelector('.ash-hover-compact .ash-hover-action > span')?.textContent, 'Code');
	assert.deepEqual([...ownerDocument.querySelectorAll('.ash-hover-compact .ash-keybinding-label-keycap kbd')].map(node => node.textContent), ['Ctrl', 'Alt', '→']);
	hovers.hideHover();

	const rules = KeybindingsRegistry.getKeybindings();
	const chatRule = rules.find(rule => 'command' in rule && rule.command === OPEN_AGENT_WINDOW_CHAT_MODE_COMMAND);
	const codeRule = rules.find(rule => 'command' in rule && rule.command === OPEN_AGENT_WINDOW_CODE_MODE_COMMAND);
	assert.deepEqual(chatRule?.keybinding, decodeKeybinding(KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.LeftArrow, operatingSystem));
	assert.deepEqual(codeRule?.keybinding, decodeKeybinding(KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.RightArrow, operatingSystem));
	assert.equal(contexts.contextMatchesRules(chatRule?.when), true);
	assert.equal(contexts.contextMatchesRules(codeRule?.when), true);
	contexts.setContext(TerminalContextKeys.focus.key, true);
	assert.equal(contexts.contextMatchesRules(chatRule?.when), false);
	assert.equal(contexts.contextMatchesRules(codeRule?.when), false);
	contexts.setContext(TerminalContextKeys.focus.key, false);
	await commands.executeCommand(OPEN_AGENT_WINDOW_CHAT_MODE_COMMAND);
	await commands.executeCommand(OPEN_AGENT_WINDOW_CODE_MODE_COMMAND);
	assert.deepEqual(opened.slice(-2), ['chat', 'code']);
	contexts.setContext(IsAuxiliaryWindowContext.key, true);
	await commands.executeCommand(OPEN_AGENT_WINDOW_CHAT_MODE_COMMAND);
	assert.deepEqual(opened.slice(-2), ['chat', 'code']);
	titlebar.dispose();
	assert.equal(ownerDocument.querySelector('.ash-window-mode-control'), null);
});

function registerMenus(services: InstanceType<typeof InstantiationService>, registry = new CommandRegistry()): InstanceType<typeof DisposableStore> {
	services.registerInstance(IKeybindingService, createLabelKeybindingService());
	const resources = new DisposableStore();
	const contexts = resources.add(new ContextKeyService());
	services.registerInstance(IContextKeyService, contexts);
	const commands = resources.add(new CommandService(services, registry));
	services.registerInstance(ICommandService, commands);
	services.registerInstance(IMenuService, services.createInstance(MenuService));
	contexts.setContext('sessions.activity.chatNavigationSelected', true);
	contexts.setContext('sessions.agentWindowMode', 'chat');
	const keys = new Map(['chat', 'discussions', 'teams', 'projects', 'code', 'artifacts', 'customize'].map(id => [id, contexts.createKey<boolean>(`sessions.activity.${id}Selected`, id === 'chat')]));
	const select = (id: string): void => contexts.bufferChangeEvents(() => {
		contexts.setContext('sessions.agentWindowMode', ['code', 'discussions', 'teams'].includes(id) ? 'code' : 'chat');
		contexts.setContext('sessions.activity.chatNavigationSelected', id === 'chat');
		for (const [candidate, key] of keys) { key.set(candidate === id); }
	});
	services.registerInstance(IAgentWindowService, {
		openEntry: async (entry: { activityContext?: string; }) => {
			const id = entry.activityContext?.match(/^sessions\.activity\.(.+)Selected$/u)?.[1];
			if (id) select(id);
		}
	} as unknown as import('../../../workbench/services/sessions/common/agentWindowService.js').IAgentWindowService);
	services.registerInstance(IEditorPart, { activePane: undefined } as unknown as import('../../../workbench/browser/parts/editor/editorPart.js').IEditorPart);
	services.registerInstance(IProjectsViewService, { state: { get: () => ({ selectedId: undefined, conversationProjectId: undefined }) } } as import('../../../workbench/contrib/sessions/browser/projects/projectsView.js').IProjectsViewService);
	resources.add(registry.register('sessions.open.customize', CommandsRegistry.getCommand('sessions.open.customize')!));
	resources.add(registry.register('sessions.newSession', () => select(contexts.getValue('sessions.agentWindowMode') === 'code' ? 'code' : 'chat')));
	for (const id of ['chat', 'discussions', 'teams', 'code']) { resources.add(registry.register(`sessions.open.${id}`, () => select(id))); }
	for (const id of ['projects', 'artifacts']) {
		resources.add(registry.register(`sessions.open.${id}`, CommandsRegistry.getCommand(`sessions.open.${id}`)!));
	}
	resources.add(registry.register('sessions.show.projects', CommandsRegistry.getCommand('sessions.show.projects')!));
	resources.add(registry.register('sessions.show.artifacts', () => select('artifacts')));
	services.registerInstance(IEditorService, { openEditor: async (input: { resource: { scheme: string; }; }) => select(input.resource.scheme === 'ash-projects' ? 'projects' : 'artifacts') } as unknown as import('../../../workbench/services/editor/common/editorService.js').IEditorService);
	return resources;
}
