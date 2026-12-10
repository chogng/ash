import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ISessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionGitActionsService, SessionGitActionsService } from '../../../services/sessions/browser/sessionGitActionsService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { AutomationsCustomViewContribution } from './views/automationsView.js';
import { SessionsTitleBarWidget } from './sessionsTitleBarWidget.js';
import { BlockedSessions, IBlockedSessionsIndicatorService } from '../../../../workbench/contrib/sessions/browser/blockedSessions.js';
import './sessionsActions.js';
import './views/sessionsViewActions.js';
import './sessionDetailsAction.js';
import { MOUSE_BACK_FORWARD_NAVIGATION_SETTING, SessionsMouseNavigationContribution } from './sessionsMouseNavigation.js';
import { AutomationSessionsListingContribution } from './automationSessionsListing.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { localize, localize2 } from '../../../../nls.js';
import { combinedDisposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { Menus } from '../../../browser/menus.js';
import { SHOW_SESSIONS_PICKER_COMMAND_ID } from './sessionsActions.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Lazy } from '../../../../base/common/lazy.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableFromEvent } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ISessionsConversationService } from '../../../services/sessions/common/sessionsConversation.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { chatExecutionWorkspace } from '../../../../workbench/services/sessions/common/session.js';
import { getSelectedChatListEntry, IChatListCatalog } from '../../chat/browser/chatListModel.js';
import { NativeChatShare } from '../../chat/browser/nativeChatShare.js';

// Keep the folder introduction visible across launches until the user starts or dismisses it.
registerWorkbenchContribution('sessions.contrib.firstWorkspaceNotice', WorkbenchPhase.AfterRestored, accessor => {
	const sessions = accessor.get(ISessionsManagementService);
	const list = accessor.get(ISessionsListModelService);
	const storage = accessor.get(IStorageService);
	const commands = accessor.get(ICommandService);
	const resources = new DisposableStore();
	const notice = resources.add(new MutableDisposable());
	const key = 'sessions.list.firstWorkspaceIntroductionSeen';
	const dismiss = () => storage.store(key, true, StorageScope.PROFILE, StorageTarget.USER);
	const update = () => {
		if (storage.getBoolean(key, StorageScope.PROFILE, false)) { notice.clear(); return; }
		if (sessions.state !== 'ready' || !sessions.primaryCatalogReady) { notice.clear(); return; }
		if (sessions.sessions.some(session => session.kind === 'code')) { dismiss(); return; }
		notice.value ??= list.showNotice({
			mode: 'code', message: localize('sessions.list.firstWorkspace', 'Choose a project folder for your first Code conversation.'),
			dismiss, actions: [
				{ label: localize('sessions.newSession.pickFolderQuickPick.label', 'New Session in Folder…'), run: async () => { await commands.executeCommand('workbench.action.sessions.newSession.pickFolderQuickPick'); } },
				{ label: localize('sessions.storage.dismissSuggestion', 'Dismiss'), run: dismiss },
			],
		});
	};
	resources.add(sessions.onDidChange(update));
	resources.add(storage.onDidChangeValue(event => { if (event.scope === StorageScope.PROFILE && event.key === key) update(); }));
	update();
	return resources;
});

const shareAvailable = new RawContextKey<boolean>('sessions.conversationShareAvailable', false);
const shareEnabled = new RawContextKey<boolean>('sessions.conversationShareEnabled', false);
const shareConversation = { id: 'sessions.shareConversation', title: localize2('sessions.titlebar.share', 'Share'), icon: Lxicon.share };
const manageNativeShares = 'sessions.manageNativeShareLinks';

registerWorkbenchContribution('sessions.contrib.titleBarShare', WorkbenchPhase.BlockRestore, accessor => {
	const contextKeys = accessor.get(IContextKeyService);
	const layout = accessor.get(IAgentWorkbenchLayoutService);
	const catalog = accessor.get(IChatListCatalog);
	const conversation = accessor.get(ISessionsConversationService);
	const sessions = accessor.get(ISessionsService);
	const customViews = accessor.get(ICustomViewService);
	const notifications = accessor.get(INotificationService);
	const instantiation = accessor.get(IInstantiationService);
	const resources = new DisposableStore();
	const nativeChatShare = new Lazy(() => resources.add(instantiation.createInstance(NativeChatShare)));
	const modeKey = AgentWindowModeContext.key;
	const modeKeys = new Set([modeKey]);
	const mode = observableFromEvent(resources, listener => contextKeys.onDidChangeContext(event => {
		if (event.affectsSome(modeKeys)) listener(event);
	}), () => contextKeys.getValue(modeKey));
	const visible = observableFromEvent(resources, layout.onDidChangePartVisibility, () => layout.isPartVisible('sessions'));
	let running = false;
	const link = derived(reader => {
		if (!visible.read(reader) || customViews.activeCustomView.read(reader)) return undefined;
		if (mode.read(reader) !== 'code' && conversation.hasDesktopChatSource.read(reader)) {
			const entry = getSelectedChatListEntry(catalog, reader);
			if (entry?.share) return { run: entry.share.run, enabled: entry.share.enabled && !entry.disabled && !entry.actionsDisabled };
			const native = sessions.chatSelection.read(reader);
			return entry && native?.kind === 'thread' && entry.sessionId === native.sessionId
				? { run: () => nativeChatShare.value.open(native.sessionId, native.threadId), enabled: !entry.disabled && !entry.actionsDisabled }
				: undefined;
		}
		const selection = sessions.getSelection(reader).activeSelection;
		if (selection?.kind !== 'session') return undefined;
		const { session, threadId } = selection.active;
		return { run: () => nativeChatShare.value.open(session.sessionId, threadId), enabled: true };
	});
	const available = shareAvailable.bindTo(contextKeys);
	const enabled = shareEnabled.bindTo(contextKeys);
	resources.add(toDisposable(() => contextKeys.bufferChangeEvents(() => {
		available.reset();
		enabled.reset();
	})));
	resources.add(autorun(reader => {
		const selected = link.read(reader);
		contextKeys.bufferChangeEvents(() => {
			available.set(!!selected);
			enabled.set(selected?.enabled ?? false);
		});
	}));
	const runShareAction = async (run: () => Promise<void>): Promise<void> => {
		if (running) return;
		running = true;
		try { await run(); }
		catch (error) { if (!isCancellationError(error)) notifications.error(toErrorMessage(error)); }
		finally { running = false; }
	};
	resources.add(CommandsRegistry.register(shareConversation.id, async () => {
		const selected = link.get();
		if (selected?.enabled) await runShareAction(selected.run);
	}));
	resources.add(CommandsRegistry.register(manageNativeShares, () => runShareAction(() => nativeChatShare.value.revokeFromPicker())));
	resources.add(MenusRegistry.appendMenuItem(MenuId.CommandPalette, {
		command: { id: manageNativeShares, title: localize2('sessions.chat.shareRevokeCommand', 'Revoke Ash Share Link') },
	}));
	resources.add(MenusRegistry.appendMenuItem(Menus.SessionTitleBar, {
		command: { ...shareConversation, precondition: shareEnabled.isEqualTo(true) },
		when: shareAvailable.isEqualTo(true), group: 'navigation', order: 0,
	}));
	return resources;
});

CommandsRegistry.register('sessions.copyWorkingDirectory', async (accessor, target: unknown) => {
	const management = accessor.get(ISessionsManagementService);
	if (!isRecord(target) || typeof target.sessionId !== 'string' || typeof target.threadId !== 'string') return;
	const session = management.sessions.find(session => session.sessionId === target.sessionId);
	const chat = session?.chats.find(chat => chat.threadId === target.threadId);
	const workspace = session && chat && chatExecutionWorkspace(session, chat);
	if (!workspace) throw new Error(localize('sessions.copy.directoryUnavailable', 'This conversation has no working directory.'));
	await accessor.get(IClipboardService).writeText(workspace.root);
	accessor.get(IAccessibilityService).status(localize('sessions.copy.directoryCopied', 'Working directory copied.'));
});

registerSingleton(IBlockedSessionsIndicatorService, BlockedSessions, InstantiationType.Delayed);

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: MOUSE_BACK_FORWARD_NAVIGATION_SETTING,
	defaultValue: true,
	parse: value => {
		if (typeof value !== 'boolean') throw new TypeError(localize({ bundle: 'ash.sessions', key: 'sessions.mouseNavigation.invalid' }, 'Mouse navigation must be enabled or disabled.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize({ bundle: 'ash.sessions', key: 'sessions.mouseNavigation.title' }, 'Mouse back and forward'),
		description: localize({ bundle: 'ash.sessions', key: 'sessions.mouseNavigation.description' }, 'Use the mouse Back and Forward buttons to navigate between sessions.'),
	},
});

registerWorkbenchContribution(AutomationsCustomViewContribution.ID, WorkbenchPhase.BlockRestore,
	accessor => accessor.get(IInstantiationService).createInstance(AutomationsCustomViewContribution));

registerWorkbenchContribution('sessions.contrib.titleBarWidget', WorkbenchPhase.BlockRestore, accessor => combinedDisposable(
	accessor.get(IActionViewItemService).register(Menus.CommandCenter, SHOW_SESSIONS_PICKER_COMMAND_ID, (action, options, instantiation) =>
		instantiation.createInstance(SessionsTitleBarWidget, action, options)),
	MenusRegistry.appendMenuItem(Menus.CommandCenter, {
		command: {
			id: SHOW_SESSIONS_PICKER_COMMAND_ID,
			title: localize2({ bundle: 'ash.sessions', key: 'command.ShowSessionsChatHistoryAction' }, 'Show Session History'),
		},
		group: 'navigation',
	}),
));

registerWorkbenchContribution(SessionsMouseNavigationContribution.ID, WorkbenchPhase.AfterRestored,
	accessor => accessor.get(IInstantiationService).createInstance(SessionsMouseNavigationContribution));

registerWorkbenchContribution(AutomationSessionsListingContribution.ID, WorkbenchPhase.BlockRestore,
	accessor => accessor.get(IInstantiationService).createInstance(AutomationSessionsListingContribution));

registerSingleton(ISessionGitActionsService, SessionGitActionsService, InstantiationType.Delayed);
