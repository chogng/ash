import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Lazy } from '../../../../base/common/lazy.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, observableFromEvent } from '../../../../base/common/observable.js';
import { localize2 } from '../../../../nls.js';
import { MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { getSelectedChatListEntry, IChatListCatalog } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { SessionStatus } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsConversationService } from '../../../../workbench/services/sessions/common/sessionsConversation.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { shareCommand } from '../../share/browser/shareActions.js';
import { NativeChatShare } from './nativeChatShare.js';

const shareAvailable = new RawContextKey<boolean>('sessions.conversationShareAvailable', false);
const shareEnabled = new RawContextKey<boolean>('sessions.conversationShareEnabled', false);
const shareConversation = { id: 'sessions.shareConversation', title: localize2('sessions.chat.shareChat', 'Share chat'), icon: shareCommand.icon };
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
		if (conversation.hasDesktopChatSource.read(reader)) {
			if (mode.read(reader) === 'code') return undefined;
			const entry = getSelectedChatListEntry(catalog, reader);
			if (entry?.share) return { run: entry.share.run, enabled: entry.share.enabled && !entry.disabled && !entry.actionsDisabled };
			const native = sessions.chatSelection.read(reader);
			return entry && native?.kind === 'thread' && entry.sessionId === native.sessionId
				? { run: () => nativeChatShare.value.open(native.sessionId, native.threadId), enabled: !entry.disabled && !entry.actionsDisabled }
				: undefined;
		}
		const chat = sessions.gridHost.chat.read(reader);
		if (!chat || chat.status.read(reader) === SessionStatus.Untitled) return undefined;
		return { run: () => nativeChatShare.value.open(chat.sessionId, chat.threadId), enabled: true };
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
	resources.add(MenusRegistry.appendMenuItem(Menus.SessionTitleBarMore, {
		command: { ...shareConversation, precondition: shareEnabled.isEqualTo(true) },
		when: shareAvailable.isEqualTo(true), group: '3_copy', order: 1,
	}));
	return resources;
});
