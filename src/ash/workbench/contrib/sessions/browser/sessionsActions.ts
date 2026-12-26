import { ISessionHostService } from '../../../services/sessions/browser/sessionHost.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { isRecord } from '../../../../base/common/types.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, type IObservable } from '../../../../base/common/observable.js';
import { TerminalContextKeys } from '../../terminal/common/terminalContextKey.js';
import { inQuickInputContext } from '../../../../platform/quickinput/browser/quickInput.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import type { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { CanGoBackContext, CanGoForwardContext, IsNewChatSessionContext } from '../common/contextkeys.js';
import { hasSelectedCodeWorkspace, ISessionsManagementService } from '../common/sessionsManagement.js';
import { ISessionsService } from './sessionsService.js';
import { IsSessionsWindowContext } from '../../../common/contextkeys.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { groupSessionsForPicker, pickSessionDestination, type ISessionPickItem } from './sessionsPicker.js';
import { runSessionsListMove } from './views/sessionsListChatMove.js';
import { Menus } from './menus.js';
import type { Event } from '../../../../base/common/event.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../services/sessions/common/chatWorkspace.js';
import { AgentWindowModeContext, NewSessionHasUsableWorkspaceContext, SessionsEditorToolContext, SessionsMenuCanMoveConversationContext, SessionsSettingsVisibleContext } from '../common/sessionContextKeys.js';

/** Binds history commands and draft-dependent tool availability to the window selection. */
export function registerSessionSelectionActions(
	sessions: ISessionsService,
	contextKeys: IContextKeyService,
	layout: { isPartVisible(part: 'sessions'): boolean; readonly onDidChangePartVisibility: Event<unknown>; },
	workspace: IWorkspaceContextService,
	hasDesktopChatSource: IObservable<boolean>,
): IDisposable {
	const disposables = new DisposableStore();
	const backEnabled = CanGoBackContext.bindTo(contextKeys);
	const forwardEnabled = CanGoForwardContext.bindTo(contextKeys);
	const isNewSession = IsNewChatSessionContext.bindTo(contextKeys);
	const canPin = CanPinPane.bindTo(contextKeys);
	const canCloseTab = CanCloseTab.bindTo(contextKeys);
	const canReopenTab = CanReopenTab.bindTo(contextKeys);
	const canCreateChat = CanCreateChat.bindTo(contextKeys);
	const hasUsableWorkspace = NewSessionHasUsableWorkspaceContext.bindTo(contextKeys);
	const updateContext = (): void => contextKeys.bufferChangeEvents(() => {
		backEnabled.set(sessions.canNavigateBack);
		forwardEnabled.set(sessions.canNavigateForward);
		const code = sessions.codeHost.selection.get();
		const draft = hasDesktopChatSource.get()
			? sessions.editingDraftId.get() !== undefined
			: code?.kind === 'untitled' && !code.session.forkSource;
		isNewSession.set(layout.isPartVisible('sessions') && draft);
		hasUsableWorkspace.set(code?.kind === 'untitled' && hasSelectedCodeWorkspace(code.session)
			&& workspace.getWorkspace().folders.length > 0);
	});
	disposables.add(autorun(reader => {
		const external = hasDesktopChatSource.read(reader);
		const pane = sessions.activePane.read(reader);
		const grid = !external && !!pane && pane !== sessions.compactPane;
		canPin.set(grid);
		canCloseTab.set(grid && pane.tabs.shouldShowChatTabs.read(reader));
		canReopenTab.set(grid && pane.tabs.closedChats.read(reader).length > 0);
		const session = sessions.gridHost.session.read(reader);
		canCreateChat.set(!external && !!session && !session.composer && !session.isArchived.read(reader) && session.capabilities.read(reader).supportsMultipleChats);
		updateContext();
	}));
	disposables.add(sessions.onDidChange(updateContext));
	disposables.add(sessions.editingDraftId.onDidChange(updateContext));
	disposables.add(workspace.onDidChangeWorkspace(updateContext));
	disposables.add(workspace.onDidChangeWorkspaceFolders(updateContext));
	disposables.add(layout.onDidChangePartVisibility(updateContext));
	disposables.add(toDisposable(() => contextKeys.bufferChangeEvents(() => {
		backEnabled.reset();
		forwardEnabled.reset();
		isNewSession.reset();
		canCreateChat.reset();
		canPin.reset();
		canCloseTab.reset();
		canReopenTab.reset();
		hasUsableWorkspace.reset();
	})));
	disposables.add(CommandsRegistry.register('ash.sessions.back', () => sessions.openPreviousSession()));
	disposables.add(CommandsRegistry.register('ash.sessions.forward', () => sessions.openNextSession()));
	for (const [id, title, icon, precondition, order] of [
		[
			'ash.sessions.back',
			localize2({ bundle: 'ash', key: 'sessions.navigation.back' }, 'Back'),
			Lxicon.chevronLeft,
			CanGoBackContext.isEqualTo(true),
			1,
		],
		[
			'ash.sessions.forward',
			localize2({ bundle: 'ash', key: 'sessions.navigation.forward' }, 'Forward'),
			Lxicon.chevronRight,
			CanGoForwardContext.isEqualTo(true),
			2,
		],
	] as const) {
		const command = { id, title, icon, precondition };
		disposables.add(
			MenusRegistry.appendMenuItems([
				{ id: Menus.TitleBarLeftLayout, item: { command, when: ContextKeyExpr.not(SessionsSettingsVisibleContext.key), group: 'navigation', order } },
				{ id: MenuId.MenubarGoMenu, item: { command, group: 'navigation', order } },
			]),
		);
	}

	return disposables;
}

export const SHOW_SESSIONS_PICKER_COMMAND_ID = 'sessions.showSessionsPicker';

function showSessionsPicker(accessor: ServicesAccessor): void {
	const contextKeys = accessor.get(IContextKeyService);
	const mode = contextKeys.getValue(AgentWindowModeContext.key);
	const nativeChat = mode === 'chat' && CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND);
	const commands = nativeChat ? accessor.get(ICommandService) : undefined;
	const catalog = accessor.get(ISessionsManagementService);
	const sessions = accessor.get(ISessionsService);
	const lifetime = new DisposableStore();
	const picker = lifetime.add(accessor.get(IQuickInputService).createQuickPick<ISessionPickItem>());
	picker.placeholder = localize({ bundle: 'ash.sessions', key: 'sessions.picker.placeholder' }, 'Select a session');
	picker.ariaLabel = picker.placeholder;
	picker.sortByLabel = false;
	const selected = nativeChat ? sessions.compactPane.selection.get() : sessions.codeHost.selection.get();
	const candidates = catalog.sessions.filter(session => {
		if (mode === 'code') return true;
		if (nativeChat) return session.backendSessionId === undefined;
		return true;
	});
	const groups = groupSessionsForPicker(candidates, sessions.recentSessions, selected?.kind === 'session'
		? { sessionId: selected.active.session.sessionId, threadId: selected.active.threadId } : undefined);
	picker.items = [
		...groups.needsInput,
		...(groups.unread.length ? [
			{ type: 'separator' as const, label: localize({ bundle: 'ash.sessions', key: 'sessions.picker.unread' }, 'Unread'), presentation: 'section' as const },
			...groups.unread,
			...(groups.other.length ? [{ type: 'separator' as const, label: localize({ bundle: 'ash.sessions', key: 'sessions.picker.other' }, 'Other sessions'), presentation: 'section' as const }] : []),
		] : []),
		...groups.other,
	];
	lifetime.add(picker.onDidAccept(() => {
		const item = picker.selectedItems[0];
		if (!item) return;
		picker.hide();
		if (contextKeys.getValue(AgentWindowModeContext.key) !== mode) return;
		if (commands) {
			void commands.executeCommand(SHOW_ASH_CHAT_COMMAND).then(() => {
				if (contextKeys.getValue(AgentWindowModeContext.key) === 'chat') sessions.selectChatThread(item.sessionId, item.threadId);
			}).catch(onUnexpectedError);
		} else {
			void sessions.openSession(item.sessionId, item.threadId, mode === 'code' ? { reveal: 'code' } : undefined).catch(onUnexpectedError);
		}
	}));
	lifetime.add(picker.onDidHide(() => lifetime.dispose()));
	picker.show();
}

export const MOVE_CHAT_TO_SESSION_ACTION_ID = 'sessions.list.moveChatToSession';

const CanCreateChat = new RawContextKey<boolean>('sessions.canCreateChatInSession', false);

const CanPinPane = new RawContextKey<boolean>('sessions.canPinPane', false);
const CanCloseTab = new RawContextKey<boolean>('sessions.canCloseChatTab', false);
const CanReopenTab = new RawContextKey<boolean>('sessions.canReopenChatTab', false);

export function registerSessionsActions(): void {
	registerAction2(class ShowSessionsPickerAction extends Action2 {
		constructor() {
			super({
				id: SHOW_SESSIONS_PICKER_COMMAND_ID,
				keybinding: {
					primary: KeyMod.CtrlCmd | KeyCode.KeyR,
					mac: { primary: KeyMod.WinCtrl | KeyMod.Alt | KeyCode.KeyR },
					weight: KeybindingWeight.SessionsContrib,
					when: ContextKeyExpr.and(ContextKeyExpr.not(TerminalContextKeys.focus.key), ContextKeyExpr.not(inQuickInputContext.key)),
				},
				f1: true,
				title: localize2({ bundle: 'ash.sessions', key: 'command.ShowSessionsChatHistoryAction' }, 'Show Session History'),
				precondition: IsSessionsWindowContext.isEqualTo(true),
			});
		}

		override run(accessor: ServicesAccessor): void { showSessionsPicker(accessor); }
	});

	CommandsRegistry.register('sessions.chat.history', showSessionsPicker);

	registerAction2(class ReopenLastClosedItemAction extends Action2 {
		constructor() {
			super({
				id: 'sessions.reopenLastClosedItem',
				title: localize2('reopenLastClosedItem', 'Reopen Closed Chat or Session'),
				f1: true,
				precondition: IsSessionsWindowContext.isEqualTo(true),
				keybinding: {
					weight: KeybindingWeight.SessionsContrib,
					when: ContextKeyExpr.not(SessionsEditorToolContext.key),
					primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyT,
				},
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			await accessor.get(ISessionsService).reopenLastClosedItem();
		}
	});

	registerAction2(class MoveChatToSessionAction extends Action2 {
		constructor() {
			super({
				id: MOVE_CHAT_TO_SESSION_ACTION_ID, title: localize2({ bundle: 'ash.sessions', key: 'sessions.list.moveChat' }, 'Move to Another Session…'),
				menu: { id: Menus.SidebarCodeSessionContext, group: '2_organize', order: 5, when: SessionsMenuCanMoveConversationContext.isEqualTo(true) },
			});
		}

		override async run(accessor: ServicesAccessor, argument?: unknown): Promise<void> {
			if (!isRecord(argument) || typeof argument.sessionId !== 'string' || typeof argument.threadId !== 'string') return;
			const { sessionId, threadId } = argument;
			const sessions = accessor.get(ISessionsManagementService);
			const view = accessor.get(ISessionsService);
			const input = accessor.get(IQuickInputService);
			const destinations = sessions.getChatMoveDestinations?.(sessionId, threadId);
			const moveChat = sessions.moveChat?.bind(sessions);
			if (!destinations?.length || !moveChat) return;
			const selected = await pickSessionDestination(input, localize({ bundle: 'ash.sessions', key: 'sessions.list.moveChat' }, 'Move to Another Session…'),
				destinations.map(session => ({ label: session.title.get(), id: session.sessionId, description: session.workspace.get()?.root })));
			if (!selected) return;
			await runSessionsListMove(view, sessionId, threadId, selected.id, moveChat);
		}
	});

	registerAction2(class CreateChatInSessionAction extends Action2 {
		constructor() {
			super({
				id: 'sessions.createNewChatInSession',
				title: localize2({ bundle: 'ash.sessions', key: 'sessions.newChatInSession' }, 'New Chat in Current Session'),
				f1: true,
				precondition: ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), CanCreateChat.isEqualTo(true)),
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const view = accessor.get(ISessionsService);
			const host = accessor.getOptional(ISessionHostService)?.getFocusedHost();
			if (host && host.chat.get() !== view.gridHost.chat.get()) return;
			await view.openNewChatInSession();
		}
	});

	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: 'sessions.toggleStickyPane', title: localize2('sessions.toggleStickyPane', 'Toggle Session Pin'),
				f1: true, precondition: CanPinPane.isEqualTo(true)
			});
		}

		override run(accessor: ServicesAccessor): void {
			accessor.get(ISessionsService).activePane.get()?.toggleSticky();
		}
	});

	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: 'sessions.closeChatTab', title: localize2('sessions.closeChatTab', 'Close Chat Tab'),
				f1: true, precondition: CanCloseTab.isEqualTo(true)
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const view = accessor.get(ISessionsService);
			const pane = view.activePane.get();
			const content = pane?.content.get();
			if (!pane || content?.kind !== 'chat') return;
			const tabs = pane.tabs.visibleChatTabs.get();
			const index = tabs.indexOf(content.chat);
			const next = tabs[index + 1] ?? tabs[index - 1];
			if (!next) return;
			await view.openThread(content.session.sessionId, next.threadId);
			if (pane === view.activePane.get() && pane.chat.get() === next) pane.tabs.close(content.chat);
		}
	});

	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: 'sessions.reopenChatTab', title: localize2('sessions.reopenChatTab', 'Reopen Closed Chat Tab'),
				f1: true, precondition: CanReopenTab.isEqualTo(true)
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const view = accessor.get(ISessionsService);
			const pane = view.activePane.get();
			const chat = pane?.tabs.lastClosedChat;
			const session = pane?.session.get();
			if (chat && session) await view.openThread(session.sessionId, chat.threadId);
		}
	});
}
