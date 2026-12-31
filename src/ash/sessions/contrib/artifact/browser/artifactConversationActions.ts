import type { IConversationHost } from '../../../browser/windowContributions.js';
import { AppServerAvailableContext } from '../../../../workbench/common/contextkeys.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuItemAction, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IChatWidgetService, type IChatWidget } from '../../../../workbench/contrib/chat/browser/chat.js';
import type { ChatContextAttachment } from '../../../../workbench/services/chat/common/chatContextService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentWindowModeContext, SessionsEditorPageCanStartChatContext, SessionsPartHiddenContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { isRecord } from '../../../../base/common/types.js';
import { handoffArtifactToCodeCommand } from '../common/artifactWorkspace.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';

async function revealConversation(accessor: ServicesAccessor, isSourceCurrent: () => boolean, preserveFocus = false): Promise<boolean> {
	const config = accessor.get(IConfigurationService);
	const chats = accessor.get(IChatSessionNavigationService);
	const canAppend = () => isSourceCurrent() && !config.getValue<boolean>(ChatAIDisabledSettingId);
	if (!canAppend()) return false;
	const window = accessor.get(IAgentWindowService);
	const editors = accessor.get(IEditorService);
	const editor = editors.activeEditor;
	const owner = window.activeArtifactOwner;
	const target = chats.getActiveConversation();
	const revision = chats.revision;
	// Revealing a standalone tab selects its document conversation inside the window's navigation transaction.
	await window.setConversationVisible(true, { preserveFocus });
	if (!canAppend() || editor !== editors.activeEditor) return false;
	const current = window.activeArtifactOwner;
	if (owner && owner !== current) return false;
	if (owner === current && revision !== chats.revision) return false;
	if (!current) {
		const active = chats.getActiveConversation();
		if (target?.sessionId !== active?.sessionId || target?.threadId !== active?.threadId) return false;
	}
	return true;
}

export async function revealArtifactChat(accessor: ServicesAccessor, isSourceCurrent: () => boolean): Promise<IChatWidget | undefined> {
	const window = accessor.get(IAgentWindowService);
	const widgets = accessor.get(IChatWidgetService);
	if (!await revealConversation(accessor, isSourceCurrent, true)) return;
	const owner = window.activeArtifactOwner;
	if (!owner) return;
	return widgets.getAllWidgets().find(widget => widget.visible && ('untitledSessionId' in owner
		? widget.untitledSessionId === owner.untitledSessionId
		: widget.sessionId === owner.sessionId && widget.threadId === owner.threadId));
}

export async function appendArtifactToChatDraft(accessor: ServicesAccessor, text: string, isSourceCurrent: () => boolean, selection?: ChatContextAttachment): Promise<void> {
	const chats = accessor.get(IChatSessionNavigationService);
	if (!await revealConversation(accessor, isSourceCurrent)) return;
	await chats.appendToActiveDraft(text, undefined, selection);
}

export function registerConversationCommands(services: InstantiationService, lifetime: DisposableStore, host: IConversationHost): void {
	const startChat = 'sessions.artifacts.startChat';
	const canStartChat = ContextKeyExpr.and(AgentWindowModeContext.isEqualTo('chat'), SessionsEditorPageCanStartChatContext.isEqualTo(true),
		SessionsPartHiddenContext.isEqualTo(true), ContextKeyExpr.not('config.' + ChatAIDisabledSettingId));
	lifetime.add(CommandsRegistry.register(startChat, accessor => {
		if (accessor.get(IContextKeyService).contextMatchesRules(canStartChat)) return accessor.get(IAgentWindowService).setConversationVisible(true);
	}));
	lifetime.add(services.get(IActionViewItemService).register(Menus.TitleBarSidePane, startChat, (action, options) =>
		action instanceof MenuItemAction ? new MenuEntryActionViewItem(action, { ...options, iconOnly: false, buttonPresentation: 'quiet' }) : undefined));
	lifetime.add(MenusRegistry.appendMenuItem(Menus.TitleBarSidePane, {
		command: { id: startChat, title: localize2('sessions.artifacts.startChat', 'Chat'), icon: Lxicon.chat },
		group: 'navigation', order: 1, when: canStartChat,
	}));
	lifetime.add(CommandsRegistry.register(handoffArtifactToCodeCommand, async (accessor, value) => {
		if (!isRecord(value) || typeof value.name !== 'string' || !value.name.trim() || typeof value.content !== 'string') {
			throw new TypeError('Invalid artifact attachment');
		}
		if (!accessor.get(IContextKeyService).getValue(AppServerAvailableContext.key)
			|| services.get(IConfigurationService).getValue<boolean>(ChatAIDisabledSettingId) === true) return;
		const { name, content } = value;
		const commands = accessor.get(ICommandService);
		const management = accessor.get(ISessionsManagementService);
		const target = await management.resolveNewSessionTarget();
		if (lifetime.isDisposed) return;
		await commands.executeCommand('sessions.open.code', 'conversation');
		if (lifetime.isDisposed) return;
		host.sessionsView.openNewSession(undefined, target);
		host.conversation.addContext({ id: 'artifact-handoff', name, kind: 'file', resolve: async () => ({ name, content }) });
		host.conversation.focus();
	}));
	lifetime.add(CommandsRegistry.register('sessions.design.buildWithAgent', async (accessor, value) => {
		if (!isRecord(value) || typeof value.content !== 'string') {
			throw new TypeError('Invalid Design request');
		}
		const { content } = value;
		await accessor.get(IAgentWindowService).setConversationVisible(true);
		if (lifetime.isDisposed) return;
		host.conversation.addContext({ id: 'design-source', name: 'design.html', kind: 'file', resolve: async () => ({ name: 'design.html', content }) });
		host.conversation.appendToDraft(localize('sessions.design.agentRequest', 'Update the attached Design HTML and return a runnable preview.'));
		host.conversation.focus();
	}));
	lifetime.add(CommandsRegistry.register('sessions.addContextToAgent', async (_accessor, value) => {
		const context = value as { readonly id: string; readonly name: string; readonly content: string; };
		await services.get(IAgentWindowService).setConversationVisible(true);
		host.conversation.addContext({ id: context.id, name: context.name, kind: 'file', resolve: async () => ({ name: context.name, content: context.content }) });
		host.conversation.focus();
	}));
}
