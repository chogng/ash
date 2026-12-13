import { CancellationToken } from '../../../base/common/cancellation.js';
import { registerTestComponentServices } from '../../../workbench/test/common/testEditorServices.js';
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
const { MenusRegistry, IMenuService, MenuId } = await import('../../../platform/actions/common/actions.js');
const { MenuService } = await import('../../../platform/actions/common/menuService.js');
const { ContextKeyService, IContextKeyService } = await import('../../../platform/contextkey/browser/contextKeyService.js');
const { CommandRegistry, CommandsRegistry, ICommandService } = await import('../../../platform/commands/common/commands.js');
const { CommandService } = await import('../../../workbench/services/commands/common/commandService.js');
const { IEditorService } = await import('../../../workbench/services/editor/common/editorService.js');
const { IEditorPart } = await import('../../../workbench/browser/parts/editor/editorPart.js');
const { IAgentWindowService, pointerNavigation } = await import('../../services/agentWindow/common/agentWindowService.js');
const { IProjectsViewService } = await import('../../contrib/projects/browser/projectsViewService.js');
const { IArtifactCanvasEditorService } = await import('../../contrib/artifact/browser/artifactCanvasEditorService.js');
const { URI } = await import('../../../base/common/uri.js');
const { DisposableStore } = await import('../../../base/common/lifecycle.js');
const { Menus } = await import('../../browser/menus.js');
const { ActivityBarItemContext } = await import('../../common/contextkeys.js');
const { Lxicon } = await import('../../../base/common/lxicons.js');
const { IStorageService, StorageScope, StorageTarget } = await import('../../../platform/storage/common/storage.js');
const { BrowserStorageService } = await import('../../../workbench/services/storage/browser/storageService.js');
await import('../../sessions.common.main.js');
suiteTeardown(() => browser.window.close());
setup(() => browser.window.localStorage.clear());
const { SessionsConfiguration } = await import('../../common/configuration.js');
const { ActivityBarPosition, WorkbenchConfiguration } = await import('../../../workbench/common/configuration.js');
const { TestConfigurationService: WorkbenchConfigurationService } = await import('../../../workbench/services/configuration/test/common/testServices.js');

test('Sessions common entry registers the shared speech service for unavailable capture hosts', async () => {
	const { getSingletonServiceDescriptors } = await import('../../../platform/instantiation/common/extensions.js');
	const { ServiceCollection } = await import('../../../platform/instantiation/common/serviceCollection.js');
	const { IVoiceCodeTranscriptionBackendService } = await import('../../../platform/dictation/common/dictation.js');
	const { ISpeechService } = await import('../../../workbench/contrib/speech/common/speechService.js');
	const registrations = getSingletonServiceDescriptors().filter(([id]) => id === ISpeechService);
	assert.equal(registrations.length, 1);
	const { IExtensionService } = await import('../../../workbench/services/extensions/common/extensionService.js');
	using services = new InstantiationService(new ServiceCollection(...registrations, [IExtensionService, undefined], [IConfigurationService, undefined], [IContextKeyService, undefined]));
	services.registerInstance(IVoiceCodeTranscriptionBackendService, undefined);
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

test('New Chat stays selected for saved conversations and drafts and yields to product pages', async () => {
	const ownerDocument = browser.window.document;
	ownerDocument.body.replaceChildren();
	const selectedActions: string[] = [];
	const contextMenu: IContextMenuService = {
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
	using menuServices = registerMenus(services);
	using executed = services.get(ICommandService).onWillExecuteCommand(event => { if (event.commandId === 'sessions.newSession') { selectedActions.push('chat'); } else if (event.commandId.startsWith('sessions.open.')) { selectedActions.push(event.commandId.slice('sessions.open.'.length)); } });
	selectedActions.push('chat');
	const bar = registerTestComponentServices(services).createInstance(ActivityBar, ownerDocument.body);
	try {
		const buttons = [...bar.domNode.querySelectorAll<HTMLButtonElement>('button.ash-sessions-activity-item')];
		assert.deepEqual(buttons.map(button => ({
			icon: button.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'),
			disabled: button.disabled,
		})), [
			{ icon: 'new-session-filled', disabled: false },
			{ icon: 'projects', disabled: false },
			{ icon: 'artifacts', disabled: false },
			{ icon: 'briefcase', disabled: false },
			{ icon: 'ellipsis', disabled: false },
		]);
		assert.deepEqual([...bar.domNode.querySelectorAll(':scope > [role="toolbar"]')].map(group =>
			[...group.querySelectorAll('button.ash-sessions-activity-item')].map(button => button.textContent),
		), [['New Chat', 'Projects', 'Artifacts', 'Customize', 'More']]);
		assert.ok(buttons.every(button => button.classList.contains('icon-only')));
		assert.equal(bar.domNode.querySelectorAll('.ash-composite-bar-navigation-item > button.ash-sessions-activity-item').length, 4);
		assert.equal(bar.domNode.querySelectorAll('.ash-composite-bar-navigation-item.checked').length, 1);
		assert.equal(buttons[0]?.getAttribute('aria-current'), 'page');
		assert.ok(buttons[0]?.classList.contains('selected'));
		const contextKeys = services.get(IContextKeyService);
		contextKeys.setContext('sessions.activity.newSessionDraftVisible', false);
		assert.equal(buttons[0]?.getAttribute('aria-current'), 'page');
		buttons[1]?.click();
		assert.equal(buttons[1]?.getAttribute('aria-current'), 'page');
		assert.equal(buttons[0]?.getAttribute('aria-current'), null);
		assert.equal(buttons[0]?.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'), 'new-session');
		assert.equal(buttons[1]?.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'), 'projects-filled');
		buttons[2]?.click();
		assert.equal(buttons[2]?.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'), 'artifacts-filled');
		buttons[3]?.click();
		assert.equal(buttons[3]?.getAttribute('aria-current'), 'page');
		assert.equal(bar.domNode.querySelectorAll('.ash-composite-bar-navigation-item.checked').length, 1);
		buttons[0]?.click();
		assert.deepEqual(selectedActions, ['chat', 'projects', 'artifacts', 'customize', 'chat']);
		assert.equal(buttons[0]?.getAttribute('aria-current'), 'page');
		assert.equal(buttons[3]?.getAttribute('aria-current'), null);
		const navigationHost = ownerDocument.body.appendChild(ownerDocument.createElement('div'));
		bar.domNode.querySelector<HTMLButtonElement>('button')!.focus();
		bar.setLocation(ActivityBarPosition.DEFAULT, navigationHost);
		assert.equal(navigationHost.contains(bar.domNode), true);
		assert.equal(navigationHost.querySelector('button')!.classList.contains('icon-only'), true);
		assert.equal(ownerDocument.activeElement, navigationHost.querySelector('button'), 'Changing placement retains navigation focus');
		assert.equal(navigationHost.querySelector('button')!.getAttribute('aria-current'), 'page');
		bar.domNode.querySelectorAll<HTMLButtonElement>('button.ash-sessions-activity-item')[1]!.focus();
		const outside = ownerDocument.body.appendChild(ownerDocument.createElement('button'));
		outside.focus();
		bar.setLocation(ActivityBarPosition.TOP, navigationHost);
		bar.setLocation(ActivityBarPosition.DEFAULT, navigationHost);
		assert.equal(ownerDocument.activeElement, outside, 'A presentation change does not steal outside focus');
		assert.equal(navigationHost.querySelectorAll<HTMLButtonElement>('button')[1]!.tabIndex, 0, 'The navigation tab stop survives while focus is elsewhere');

		const requests: unknown[] = [];
		using observe = services.get(ICommandService).onWillExecuteCommand(event => {
			if (event.commandId === 'sessions.show.projects') requests.push(event.args[0]);
		});
		buttons[1]!.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true, detail: 1 }));
		// No intervening keydown or pointerdown. Each activation supplies its own focus intent.
		buttons[1]!.click();
		await services.get(ICommandService).executeCommand('sessions.open.projects');
		assert.deepEqual(requests, [pointerNavigation, undefined, undefined]);

		contextKeys.setContext('sessions.scheduledAvailable', true);
		const navigationButtons = [...bar.domNode.querySelectorAll<HTMLButtonElement>('button.ash-sessions-activity-item')];
		assert.deepEqual(navigationButtons.map(button => button.textContent), ['New Chat', 'Scheduled', 'Projects', 'Artifacts', 'Customize', 'More']);
		navigationButtons[0]!.focus();
		navigationButtons[0]!.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		assert.equal(ownerDocument.activeElement, navigationButtons[1]);

		bar.dispose();
		assert.equal(navigationHost.childElementCount, 0, 'Disposal releases navigation from its host');
	} finally {
		bar.dispose();
		configuration.dispose();
	}
});

test('Sessions Activity Bar context menu changes its own position with a fixed size', async () => {
	const ownerDocument = browser.window.document;
	ownerDocument.body.replaceChildren();
	let shownActions: readonly IAction[] = [];
	const contextMenu: IContextMenuService = {
		contextMenuStyle: 'custom' as const,
		onDidShowContextMenu: Event.None,
		onDidHideContextMenu: Event.None,
		showContextMenu(delegate) { shownActions = delegate.getActions?.() ?? []; },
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
	const moveToSide = 'sessions.action.activityBar.position.default';
	using moveToSideCommand = registry.register(moveToSide, CommandsRegistry.getCommand(moveToSide)!);
	using menuServices = registerMenus(services, registry);
	using itemMenu = MenusRegistry.appendMenuItem(Menus.ActivityBarContext, {
		command: { id: 'test.activity.context', title: 'Code action' },
		when: ActivityBarItemContext.isEqualTo('sessions.open.artifacts'),
	});
	const bar = registerTestComponentServices(services).createInstance(ActivityBar, ownerDocument.body);
	try {
		bar.domNode.dispatchEvent(new browser.window.MouseEvent('contextmenu', { bubbles: true, button: 2 }));
		assert.deepEqual(shownActions.map(action => action.label), ['Navigation Dock']);
		const position = shownActions[0] as import('../../../base/common/actions.js').SubmenuAction;
		assert.deepEqual(position.actions.map(action => [action.label, action.checked]), [
			['Floating', true], ['Side', false], ['Top', false], ['Bottom', false],
		]);
		await position.actions.find(action => action.id === moveToSide)!.run();
		assert.equal(configuration.getValue(SessionsConfiguration.activityBarLocation), ActivityBarPosition.DEFAULT);
		assert.equal(configuration.getValue(WorkbenchConfiguration.activityBarLocation), ActivityBarPosition.DEFAULT);
		assert.equal(configuration.getValue(WorkbenchConfiguration.activityBarCompact), false);
		bar.domNode.querySelector('button')?.dispatchEvent(new browser.window.KeyboardEvent('keydown', { bubbles: true, key: 'F10', shiftKey: true }));
		assert.deepEqual(shownActions.map(action => action.label), ['Move earlier', 'Move later', '', 'Navigation Dock']);
		bar.domNode.querySelector('[data-action-id="sessions.open.artifacts"] button')?.dispatchEvent(new browser.window.MouseEvent('contextmenu', { bubbles: true, button: 2 }));
		assert.equal(shownActions[0]!.id, 'test.activity.context');
		assert.equal(services.get(IContextKeyService).getContext().getValue(ActivityBarItemContext.key), undefined);
		bar.domNode.querySelector('[data-action-id="sessions.newSession"] button')?.dispatchEvent(new browser.window.KeyboardEvent('keydown', { bubbles: true, key: 'F10', shiftKey: true }));
		assert.equal(shownActions.some(action => action.id === 'test.activity.context'), false);
	} finally {
		bar.dispose();
		configuration.dispose();
	}
});

test('navigation order survives a new window and includes new menu contributions', async () => {
	using configuration = new WorkbenchConfigurationService();
	using contextViews = new BrowserContextViewService(document.body);
	let shownActions: readonly IAction[] = [];
	const contextMenu: IContextMenuService = { contextMenuStyle: 'custom' as const, onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu(delegate) { shownActions = delegate.getActions!(); }, hideContextMenu() { } };
	using hovers = new HoverService(configuration, contextViews, contextMenu);
	using services = new InstantiationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IContextMenuService, contextMenu);
	services.registerInstance(IHoverService, hovers);
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'sessions', flushInterval: 0 });
	services.registerInstance(IStorageService, storage);
	using menuServices = registerMenus(services);
	storage.store('sessions.activityBar.actionOrder', JSON.stringify(['sessions.open.chat', 'sessions.newSession', 'sessions.open.teams', 'sessions.open.projects', 'sessions.open.code', 'sessions.open.design']), StorageScope.PROFILE, StorageTarget.USER);
	using bar = registerTestComponentServices(services).createInstance(ActivityBar, document.body);
	assert.equal(storage.get('sessions.activityBar.actionOrder', StorageScope.PROFILE), JSON.stringify(['sessions.newSession', 'sessions.open.projects', 'sessions.open.artifacts']));
	setARIAContainer(document.body);
	const buttons = [...bar.domNode.querySelectorAll<HTMLButtonElement>('button.ash-sessions-activity-item')];
	const source = buttons[0]!.parentElement!;
	const target = buttons[1]!.parentElement!;
	target.getBoundingClientRect = () => new browser.window.DOMRect(0, 36, 36, 36);
	const savedBeforeDrag = storage.get('sessions.activityBar.actionOrder', StorageScope.PROFILE);
	const announcement = () => document.querySelector('.ash-aria-live')!.textContent;
	const announcementBeforeDrag = announcement();
	const dragStart = new browser.window.MouseEvent('dragstart', { bubbles: true });
	Object.defineProperty(dragStart, 'dataTransfer', { value: { setData() { } } });
	source.dispatchEvent(dragStart);
	target.dispatchEvent(new browser.window.MouseEvent('dragover', { bubbles: true, clientY: 40 }));
	assert.equal(target.classList.contains('ash-dnd-drop-before'), true);
	target.dispatchEvent(new browser.window.MouseEvent('drop', { bubbles: true, clientY: 40 }));
	assert.equal(storage.get('sessions.activityBar.actionOrder', StorageScope.PROFILE), savedBeforeDrag);
	assert.equal(announcement(), announcementBeforeDrag);

	buttons[2]!.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
	await shownActions[0]!.run();
	assert.equal(bar.domNode.querySelectorAll('button.ash-sessions-activity-item')[1], buttons[2]);
	await storage.flush();
	using restored = registerTestComponentServices(services).createInstance(ActivityBar, document.body);
	assert.deepEqual([...restored.domNode.querySelectorAll('button.ash-sessions-activity-item')].slice(0, 4).map(button => button.textContent), ['New Chat', 'Artifacts', 'Projects', 'Customize']);
	using contribution = MenusRegistry.appendMenuItem(Menus.ActivityBar, { command: { id: 'test.activity', title: 'Test action', icon: Lxicon.chat2 }, order: 60 });
	assert.deepEqual([...restored.domNode.querySelectorAll('button.ash-sessions-activity-item')].map(button => button.textContent), ['New Chat', 'Artifacts', 'Projects', 'Customize', 'Test action', 'More']);
	assert.equal(restored.domNode.querySelector('button')!.getAttribute('aria-current'), 'page');
});

test('restoring the default navigation order clears the shared order and keeps pins', async () => {
	const ownerDocument = browser.window.document;
	ownerDocument.body.replaceChildren();
	using configuration = new WorkbenchConfigurationService();
	using contextViews = new BrowserContextViewService(ownerDocument.body);
	let shownActions: readonly IAction[] = [];
	const contextMenu: IContextMenuService = { contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu(delegate) { shownActions = delegate.getActions!(); }, hideContextMenu() { } };
	using hovers = new HoverService(configuration, contextViews, contextMenu);
	using services = new InstantiationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IContextMenuService, contextMenu);
	services.registerInstance(IHoverService, hovers);
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'sessions', flushInterval: 0 });
	services.registerInstance(IStorageService, storage);
	const registry = new CommandRegistry();
	using menuServices = registerMenus(services, registry);
	const contexts = services.get(IContextKeyService);
	contexts.setContext('sessions.scheduledAvailable', true);
	const orderKey = 'sessions.activityBar.actionOrder';
	const pinsKey = 'sessions.activityBar.pinnedCodeActions';
	const pins = JSON.stringify(['sessions.open.collaboration', 'sessions.open.symphony']);
	storage.store(orderKey, JSON.stringify(['sessions.open.projects', 'sessionsView.manageScheduledTasks']), StorageScope.PROFILE, StorageTarget.USER);
	storage.store(pinsKey, pins, StorageScope.PROFILE, StorageTarget.USER);
	using bar = registerTestComponentServices(services).createInstance(ActivityBar, ownerDocument.body);
	using restoreOrderCommand = bar.registerRestoreOrderCommand();
	const labels = (activityBar = bar) => [...activityBar.domNode.querySelectorAll('button.ash-sessions-activity-item')].map(button => button.textContent);
	const openContextMenu = (button: HTMLElement) => button.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
	const restoreId = 'sessions.action.activityBar.restoreDefaultOrder';
	assert.deepEqual(labels().slice(0, 3), ['Projects', 'Scheduled', 'New Chat']);
	const more = bar.domNode.querySelector<HTMLButtonElement>('[data-action-id="sessions.activity.more"] button')!;
	more.focus();
	openContextMenu(more);
	assert.equal(shownActions.at(-1)?.id, restoreId);
	await shownActions.at(-1)!.run();
	assert.deepEqual(labels(), ['New Chat', 'Scheduled', 'Projects', 'Artifacts', 'Customize', 'Collab', 'More']);
	assert.equal(storage.get(orderKey, StorageScope.PROFILE), undefined);
	assert.equal(storage.get(pinsKey, StorageScope.PROFILE), pins);
	assert.equal(ownerDocument.activeElement, more);
	openContextMenu(more);
	assert.equal(shownActions.some(action => action.id === restoreId), false);

	contexts.setContext('sessions.agentWindowMode', 'code');
	const defaultCodeOrder = ['New Session', 'Bots', 'Customize', 'Symphony', 'More'];
	assert.deepEqual(labels(), defaultCodeOrder);
	openContextMenu(bar.domNode.querySelector('button')!);
	await shownActions.find(action => action.id === 'sessions.activity.moveAfter')!.run();
	assert.deepEqual(labels().slice(0, 2), ['Bots', 'New Session']);
	const paletteActions = services.get(IMenuService).getMenuActions(MenuId.CommandPalette, undefined, contexts).flatMap(([, actions]) => actions);
	assert.ok(paletteActions.some(action => action.id === restoreId && action.enabled));
	using command = registry.register(restoreId, CommandsRegistry.getCommand(restoreId)!);
	await services.get(ICommandService).executeCommand(restoreId);
	assert.deepEqual(labels(), defaultCodeOrder);
	assert.equal(storage.get(orderKey, StorageScope.PROFILE), undefined);
	assert.equal(storage.get(pinsKey, StorageScope.PROFILE), pins);
	await storage.flush();
	using reopened = registerTestComponentServices(services).createInstance(ActivityBar, ownerDocument.body);
	assert.deepEqual(labels(reopened), defaultCodeOrder);
});

test('navigation and ordering labels use the Chinese language catalog', async () => {
	const { localize, setNlsResolver, resetNlsResolver, formatNlsMessage } = await import('../../../nls.js');
	const { productLanguagePackCatalogs } = await import('../../../workbench/services/localization/common/localizationCatalogs.js');
	const catalog = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, message, parameters) => formatNlsMessage(catalog.bundles[bundle]?.[key] ?? message, parameters));
	try {
		const ownerDocument = browser.window.document;
		ownerDocument.body.replaceChildren();
		using configuration = new WorkbenchConfigurationService();
		using contextViews = new BrowserContextViewService(ownerDocument.body);
		let actions: readonly IAction[] = [];
		const menus: IContextMenuService = { contextMenuStyle: 'custom' as const, onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu(delegate) { actions = delegate.getActions!(); }, hideContextMenu() { } };
		using hovers = new HoverService(configuration, contextViews, menus);
		using services = new InstantiationService();
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IContextMenuService, menus);
		services.registerInstance(IHoverService, hovers);
		using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'sessions', flushInterval: 0 });
		services.registerInstance(IStorageService, storage);
		using menuServices = registerMenus(services);
		storage.store('sessions.activityBar.actionOrder', JSON.stringify(['sessions.newSession', 'sessions.open.artifacts']), StorageScope.PROFILE, StorageTarget.USER);
		using bar = registerTestComponentServices(services).createInstance(ActivityBar, ownerDocument.body);
		const buttons = [...bar.domNode.querySelectorAll('button.ash-sessions-activity-item')];
		buttons[1]!.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
		assert.deepEqual({ navigation: bar.domNode.querySelector('.ash-sessions-navigation')!.getAttribute('aria-label'), moves: actions.slice(0, 2).map(action => action.label) }, {
			navigation: '导航', moves: ['向前移动', '向后移动'],
		});
		bar.domNode.querySelector('[data-action-id="sessions.activity.more"] button')!.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
		assert.equal(actions.at(-1)?.label, '恢复默认导航顺序');
		services.get(IContextKeyService).setContext('sessions.agentWindowMode', 'code');
		assert.equal(bar.domNode.querySelector('[data-action-id="sessions.activity.more"] button')?.textContent, '更多');
		assert.match(localize('sessions.activity.moreHelp', ''), /固定项显示在“更多”之前/u);
		assert.match(localize('sessions.activity.help', ''), /空间不足会优先将固定入口收进“更多”/u);
	} finally {
		resetNlsResolver();
	}
});

test('Chat and Code show their own actions and retain shared navigation preferences', async () => {
	const document = browser.window.document;
	document.body.replaceChildren();
	using configuration = new WorkbenchConfigurationService();
	using views = new BrowserContextViewService(document.body);
	let shown: readonly IAction[] = [];
	let hideMenu: (() => void) | undefined;
	const contextMenus: IContextMenuService = { contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu(delegate) { shown = delegate.getActions!(); hideMenu = () => delegate.onHide?.(true); }, hideContextMenu() { } };
	using hovers = new HoverService(configuration, views, contextMenus);
	using services = new InstantiationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IContextMenuService, contextMenus);
	services.registerInstance(IHoverService, hovers);
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'navigation', flushInterval: 0 });
	services.registerInstance(IStorageService, storage);
	using menus = registerMenus(services);
	const contexts = services.get(IContextKeyService);
	contexts.setContext('sessions.automationsAvailable', true);
	contexts.setContext('sessions.scheduledAvailable', true);
	contexts.setContext('sessions.agentWindowMode', 'chat');
	const chatOrder = ['sessions.open.artifacts', 'sessions.newSession', 'sessions.search', 'sessions.open.projects'];
	const codeOrder = ['sessions.newSession', 'sessions.open.customize', 'sessions.open.symphony', 'sessions.open.collaboration'];
	storage.store('sessions.activityBar.actionOrder', JSON.stringify(chatOrder), StorageScope.PROFILE, StorageTarget.USER);
	storage.store('sessions.activityBar.codeActionOrder', JSON.stringify(codeOrder), StorageScope.PROFILE, StorageTarget.USER);
	storage.store('sessions.activityBar.pinnedCodeActions', JSON.stringify(['sessions.open.symphony']), StorageScope.PROFILE, StorageTarget.USER);
	using bar = registerTestComponentServices(services).createInstance(ActivityBar, document.body);
	const labels = () => [...bar.domNode.querySelectorAll('.ash-sessions-navigation .ash-sessions-activity-item')].map(button => button.textContent);
	const divider = () => bar.domNode.querySelector('[role="separator"]');
	assert.deepEqual(labels(), ['Artifacts', 'New Chat', 'Projects', 'Customize', 'Scheduled', 'More']);
	assert.equal(divider()?.previousElementSibling?.textContent, 'Scheduled');
	assert.equal(divider()?.nextElementSibling?.textContent, 'More');
	assert.equal(storage.get('sessions.activityBar.codeActionOrder', StorageScope.PROFILE), undefined);
	assert.deepEqual(JSON.parse(storage.get('sessions.activityBar.actionOrder', StorageScope.PROFILE)!), [...chatOrder.filter(id => id !== 'sessions.search'), ...codeOrder.slice(1)]);
	const newButton = bar.domNode.querySelector<HTMLButtonElement>('[data-action-id="sessions.newSession"] button')!;
	contexts.setContext('sessions.agentWindowMode', 'code');
	assert.deepEqual(labels(), ['New Session', 'Customize', 'Bots', 'Symphony', 'More']);
	assert.equal(divider()?.previousElementSibling?.textContent, 'Bots');
	assert.equal(divider()?.nextElementSibling?.textContent, 'Symphony');
	assert.equal(bar.domNode.querySelector('[data-action-id="sessions.newSession"] button'), newButton);
	const more = bar.domNode.querySelector<HTMLButtonElement>('[data-action-id="sessions.activity.more"] button')!;
	assert.equal(more.getAttribute('aria-haspopup'), 'menu');
	assert.equal(more.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'), 'ellipsis');
	more.click();
	assert.equal(more.getAttribute('aria-expanded'), 'true');
	assert.deepEqual(shown.map(action => action.label), ['Symphony', 'Routines']);
	hideMenu?.();
	assert.equal(more.getAttribute('aria-expanded'), 'false');
	assert.equal(bar.domNode.querySelector('[data-action-id="sessions.open.code"]'), null);
	setARIAContainer(document.body);
	bar.domNode.querySelector('[data-action-id="sessions.open.customize"] button')!.dispatchEvent(new browser.window.KeyboardEvent('keydown', { bubbles: true, key: 'F10', shiftKey: true }));
	await shown[0]!.run();
	assert.deepEqual(labels(), ['Customize', 'New Session', 'Bots', 'Symphony', 'More']);
	contexts.setContext('sessions.agentWindowMode', 'chat');
	assert.deepEqual(labels(), ['Artifacts', 'Customize', 'Projects', 'New Chat', 'Scheduled', 'More']);
	assert.equal(divider()?.nextElementSibling?.textContent, 'More');
	more.click();
	assert.deepEqual(shown.map(action => action.label), ['Collab']);
	hideMenu?.();
	contexts.setContext('sessions.agentWindowMode', 'code');
	const symphony = bar.domNode.querySelector<HTMLButtonElement>('[data-action-id="sessions.open.symphony"] button')!;
	const openOrderingMenu = (button: HTMLElement) => button.dispatchEvent(new browser.window.KeyboardEvent('keydown', { bubbles: true, key: 'F10', shiftKey: true }));
	using shortcut = MenusRegistry.appendMenuItem(Menus.ActivityBar, { command: { id: 'test.pinnedCanvas', title: 'Pinned Canvas' }, group: 'pinned' });
	assert.deepEqual(labels(), ['Customize', 'New Session', 'Bots', 'Symphony', 'Pinned Canvas', 'More']);
	const bots = bar.domNode.querySelector<HTMLElement>('[data-action-id="sessions.open.bots"]')!;
	bots.getBoundingClientRect = () => new browser.window.DOMRect(0, 36, 36, 36);
	const dragStart = new browser.window.MouseEvent('dragstart', { bubbles: true });
	Object.defineProperty(dragStart, 'dataTransfer', { value: { setData() { } } });
	symphony.parentElement!.dispatchEvent(dragStart);
	bots.dispatchEvent(new browser.window.MouseEvent('dragover', { bubbles: true, clientY: 40 }));
	assert.equal(bots.classList.contains('ash-dnd-drop-before'), false);
	symphony.parentElement!.dispatchEvent(new browser.window.MouseEvent('dragend', { bubbles: true }));
	openOrderingMenu(symphony);
	assert.equal(shown.find(action => action.id === 'sessions.activity.moveBefore')?.enabled, false);
	await shown.find(action => action.id === 'sessions.activity.moveAfter')!.run();
	assert.deepEqual(labels(), ['Customize', 'New Session', 'Bots', 'Pinned Canvas', 'Symphony', 'More']);

	const navigation = bar.domNode.querySelector<HTMLElement>('.ash-sessions-navigation')!;
	navigation.style.setProperty('--ash-spacing-size240', '24px');
	navigation.style.columnGap = '8px';
	let width = 300;
	navigation.getBoundingClientRect = () => new browser.window.DOMRect(0, 0, width, 24);
	bar.setLocation(ActivityBarPosition.TOP, document.body);
	const buttons = () => [...navigation.querySelectorAll<HTMLButtonElement>('button')];
	const actionIds = () => buttons().map(button => button.closest<HTMLElement>('[data-action-id]')!.dataset.actionId);
	const wideIds = actionIds();
	assert.deepEqual(wideIds.slice(3), ['test.pinnedCanvas', 'sessions.open.symphony', 'sessions.activity.more']);
	buttons().at(-2)!.focus();
	width = 129;
	bar.setLocation(ActivityBarPosition.BOTTOM, document.body);
	assert.deepEqual(actionIds(), [...wideIds.slice(0, 3), 'sessions.activity.more']);
	assert.equal(divider()?.nextElementSibling?.getAttribute('data-action-id'), 'sessions.activity.more');
	assert.equal(document.activeElement, buttons().at(-1));
	buttons().at(-1)!.click();
	assert.deepEqual(shown.map(action => action.label), ['Routines', 'Symphony', 'Pinned Canvas']);
	hideMenu?.();
	width = 120;
	bar.setLocation(ActivityBarPosition.BOTTOM, document.body);
	assert.deepEqual(actionIds(), [...wideIds.slice(0, 2), 'sessions.activity.more']);
	buttons().at(-1)!.click();
	assert.deepEqual(shown.map(action => action.label), ['Bots', 'Routines', 'Symphony', 'Pinned Canvas']);
	hideMenu?.();
	width = 24;
	bar.setLocation(ActivityBarPosition.BOTTOM, document.body);
	assert.deepEqual(actionIds(), ['sessions.activity.more']);
	assert.equal(divider(), null);
	width = 300;
	bar.setLocation(ActivityBarPosition.BOTTOM, document.body);
	assert.deepEqual(actionIds(), wideIds);
	openOrderingMenu(buttons().at(-2)!);
	await shown.find(action => action.id === 'sessions.activity.unpin')!.run();
	assert.deepEqual(actionIds(), [...wideIds.slice(0, -2), 'sessions.activity.more']);
	assert.equal(document.activeElement, buttons().at(-1));
});

test('workspace mode controls switch retained pages and follow their owner selection', async () => {
	const { WindowModeControl } = await import('../../browser/parts/titlebar/windowModeControl.js');
	const { OPEN_AGENT_WINDOW_MODE_COMMAND } = await import('../../services/agentWindow/common/agentWindowService.js');
	const { observableValue } = await import('../../../base/common/observable.js');
	const ownerDocument = browser.window.document;
	ownerDocument.body.replaceChildren();
	using configuration = new WorkbenchConfigurationService();
	using views = new BrowserContextViewService(ownerDocument.body);
	const contextMenus: IContextMenuService = { contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None, showContextMenu() { }, hideContextMenu() { } };
	using hovers = new HoverService(configuration, views, contextMenus);
	using services = new InstantiationService();
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	services.registerInstance(IHoverService, hovers);
	const active = observableValue<'chat' | 'code'>('test mode', 'chat');
	const opened: string[] = [];
	using openMode = CommandsRegistry.register(OPEN_AGENT_WINDOW_MODE_COMMAND, (_accessor, mode) => {
		assert.ok(mode === 'chat' || mode === 'code');
		opened.push(mode);
		active.set(mode);
	});
	using control = services.createInstance(WindowModeControl, ownerDocument.body, active);
	const buttons = [...ownerDocument.querySelectorAll<HTMLButtonElement>('.ash-window-mode-control .ash-segmented-control-option')];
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
	control.dispose();
	assert.equal(ownerDocument.querySelector('.ash-window-mode-control'), null);
});

function registerMenus(services: InstanceType<typeof InstantiationService>, registry = new CommandRegistry()): InstanceType<typeof DisposableStore> {
	const resources = new DisposableStore();
	const contexts = resources.add(new ContextKeyService());
	services.registerInstance(IContextKeyService, contexts);
	const commands = resources.add(new CommandService(services, registry));
	services.registerInstance(ICommandService, commands);
	services.registerInstance(IMenuService, services.createInstance(MenuService));
	contexts.setContext('sessions.activity.newSessionDraftVisible', true);
	contexts.setContext('sessions.activity.chatNavigationSelected', true);
	contexts.setContext('sessions.agentWindowMode', 'chat');
	const keys = new Map(['chat', 'collaboration', 'teams', 'projects', 'code', 'artifacts', 'symphony', 'customize'].map(id => [id, contexts.createKey<boolean>(`sessions.activity.${id}Selected`, id === 'chat')]));
	const select = (id: string): void => contexts.bufferChangeEvents(() => {
		contexts.setContext('sessions.agentWindowMode', ['code', 'collaboration', 'teams', 'symphony'].includes(id) ? 'code' : 'chat');
		contexts.setContext('sessions.activity.newSessionDraftVisible', id === 'chat' || id === 'code');
		contexts.setContext('sessions.activity.chatNavigationSelected', id === 'chat');
		for (const [candidate, key] of keys) { key.set(candidate === id); }
	});
	services.registerInstance(IAgentWindowService, {
		openEntry: async (entry: { activityContext?: string; }) => {
			const id = entry.activityContext?.match(/^sessions\.activity\.(.+)Selected$/u)?.[1];
			if (id) select(id);
		}
	} as unknown as import('../../services/agentWindow/common/agentWindowService.js').IAgentWindowService);
	services.registerInstance(IEditorPart, { activePane: undefined } as unknown as import('../../../workbench/browser/parts/editor/editorPart.js').IEditorPart);
	services.registerInstance(IProjectsViewService, { state: { get: () => ({ selectedId: undefined, conversationProjectId: undefined }) } } as import('../../contrib/projects/browser/projectsViewService.js').IProjectsViewService);
	resources.add(registry.register('sessions.open.customize', CommandsRegistry.getCommand('sessions.open.customize')!));
	resources.add(registry.register('sessions.newSession', () => select(contexts.getValue('sessions.agentWindowMode') === 'code' ? 'code' : 'chat')));
	for (const id of ['chat', 'collaboration', 'teams', 'code', 'symphony']) { resources.add(registry.register(`sessions.open.${id}`, () => select(id))); }
	for (const id of ['projects', 'artifacts']) {
		resources.add(registry.register(`sessions.open.${id}`, CommandsRegistry.getCommand(`sessions.open.${id}`)!));
	}
	resources.add(registry.register('sessions.show.projects', CommandsRegistry.getCommand('sessions.show.projects')!));
	resources.add(registry.register('sessions.show.artifacts', () => select('artifacts')));
	services.registerInstance(IEditorService, { openEditor: async (input: { resource: { scheme: string; }; }) => select(input.resource.scheme === 'ash-projects' ? 'projects' : 'artifacts') } as unknown as import('../../../workbench/services/editor/common/editorService.js').IEditorService);
	services.registerInstance(IArtifactCanvasEditorService, { input: { resource: URI.parse('ash-design:/canvas') } } as unknown as import('../../contrib/artifact/browser/artifactCanvasEditorService.js').IArtifactCanvasEditorService);
	return resources;
}
