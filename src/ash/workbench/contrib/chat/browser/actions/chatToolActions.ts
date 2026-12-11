import { isCancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { SessionMcpServer } from '../../../../../platform/mcp/common/mcpServerManagementService.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IChatWidgetService } from '../chat.js';
import { showToolsPicker } from './chatToolPicker.js';
import { createToolSelectionAttachment, readChatSelectedTools } from '../widget/input/chatSelectedTools.js';
import { ISessionProviderScopeService } from '../../../sessions/providers/agentHost/browser/sessionProviderScopeService.js';

export const AcceptToolConfirmationActionId = 'workbench.action.chat.acceptTool';
export const SkipToolConfirmationActionId = 'workbench.action.chat.skipTool';
export const AcceptToolPostConfirmationActionId = 'workbench.action.chat.acceptToolPostExecution';
export const SkipToolPostConfirmationActionId = 'workbench.action.chat.skipToolPostExecution';

/** Commands act only on the approval currently presented by the focused composer. */
export function registerChatToolActions(): DisposableStore {
	const store = new DisposableStore();
	for (const [id, title, operation] of [
		[AcceptToolConfirmationActionId, localize2('chat.tools.accept', 'Chat: Approve Tool Once'), 'acceptActiveToolConfirmation'],
		[SkipToolConfirmationActionId, localize2('chat.tools.skip', 'Chat: Decline Tool'), 'skipActiveToolConfirmation'],
		[AcceptToolPostConfirmationActionId, localize2('chat.resultReview.shareCommand', 'Chat: Share Tool Results'), 'acceptActiveToolPostConfirmation'],
		[SkipToolPostConfirmationActionId, localize2('chat.resultReview.skipCommand', 'Chat: Skip Tool Results'), 'skipActiveToolPostConfirmation'],
	] as const) {
		store.add(registerAction2(class extends Action2 {
			constructor() { super({ id, title, f1: true, precondition: ChatContextKeys.enabled.isEqualTo(true) }); }
			public override async run(accessor: ServicesAccessor): Promise<void> {
				const widgets = accessor.get(IChatWidgetService);
				const widget = widgets.lastFocusedWidget;
				if (!widget?.visible || !widget.sessionId || !widget.threadId) { return; }
				const { sessionId, threadId } = widget;
				let retired = false;
				using lifetime = new DisposableStore();
				lifetime.add(widget.onDidChangeViewModel(() => { retired = true; }));
				lifetime.add(widget.onDidHide(() => { retired = true; }));
				await widget.input[operation]();
				if (!retired && widgets.getAllWidgets().includes(widget) && widget.visible && widget.sessionId === sessionId && widget.threadId === threadId) { widget.focusInput(); }
			}
		}));
	}
	store.add(registerAction2(ConfigureToolsAction));
	store.add(registerAction2(ConfigureSessionMcpServersAction));
	return store;
}

class ConfigureSessionMcpServersAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.configureSessionMcpServers',
			title: localize2('chat.tools.sessionMcpCommand', 'Chat: Configure MCP Servers for This Conversation'),
			f1: true,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled.isEqualTo(true), ContextKeyExpr.not(ChatContextKeys.replyOnlyInput.key)),
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const widget = accessor.get(IChatWidgetService).lastFocusedWidget;
		const notifications = accessor.get(INotificationService);
		const service = widget?.sessionMcpServers;
		const sessionId = widget?.sessionId;
		if (!widget?.visible || widget.input.replyOnly || !sessionId || !service) {
			notifications.info(localize('chat.tools.sessionMcpUnavailable', 'MCP server selection is unavailable for this conversation.'));
			return;
		}
		const scope = accessor.getOptional(ISessionProviderScopeService)?.getScope(sessionId);
		const backendId = scope?.backendIdentity(sessionId) ?? sessionId;
		using lifetime = new DisposableStore();
		const picker = lifetime.add(accessor.get(IQuickInputService).createQuickPick<IQuickPickItem & { server: SessionMcpServer; }>());
		lifetime.add(widget.onDidHide(() => picker.hide()));
		lifetime.add(widget.onDidChangeViewModel(() => { if (widget.sessionId !== sessionId) picker.hide(); }));
		picker.title = localize('chat.tools.sessionMcpTitle', 'MCP Servers for This Conversation');
		picker.placeholder = localize('chat.tools.sessionMcpPlaceholder', 'Select a server to toggle it for future turns');
		const showServers = (servers: readonly SessionMcpServer[], activeId?: string): void => {
			const items = servers.map(server => ({
				id: server.id, server, label: server.displayName, description:
					server.state.status === 'disabled' ? localize('chat.tools.sessionMcpDisabledInSettings', 'Disabled in settings')
						: server.enabled ? localize('chat.tools.sessionMcpEnabled', 'Enabled') : localize('chat.tools.sessionMcpDisabled', 'Disabled'),
				detail: server.state.status === 'unavailable' ? server.state.reason : undefined,
			}));
			picker.items = items;
			const active = items.find(item => item.id === activeId);
			if (active) picker.activeItems = [active];
			if (!servers.length) picker.placeholder = localize('chat.tools.sessionMcpEmpty', 'No MCP servers configured');
		};
		const update = async (load: () => Promise<readonly SessionMcpServer[]>, activeId?: string): Promise<void> => {
			picker.busy = true;
			try {
				scope?.assertCurrent();
				const servers = await load();
				scope?.assertCurrent();
				if (!lifetime.isDisposed) showServers(servers, activeId);
			} catch (error) {
				if (!lifetime.isDisposed) notifications.error(error instanceof Error ? error.message : String(error));
			} finally {
				if (!lifetime.isDisposed) picker.busy = false;
			}
		};
		lifetime.add(picker.onDidAccept(() => {
			const server = picker.selectedItems[0]?.server;
			if (picker.busy || !server || server.state.status === 'disabled' || widget.sessionId !== sessionId) return;
			void update(() => service.setEnabled(backendId, server.id, !server.enabled), server.id);
		}));
		const closed = new Promise<void>(resolve => lifetime.add(picker.onDidHide(() => resolve())));
		picker.show();
		void update(() => service.read(backendId));
		await closed;
	}
}

export class ConfigureToolsAction extends Action2 {
	public static readonly ID = 'workbench.action.chat.configureTools';
	constructor() {
		super({
			id: ConfigureToolsAction.ID, title: localize2('chat.tools.configureCommand', 'Chat: Configure Tools'),
			f1: true, precondition: ContextKeyExpr.and(ChatContextKeys.enabled.isEqualTo(true), ContextKeyExpr.not(ChatContextKeys.replyOnlyInput.key)),
		});
	}
	public override async run(accessor: ServicesAccessor): Promise<void> {
		const widget = accessor.get(IChatWidgetService).lastFocusedWidget;
		if (!widget?.visible || widget.input.replyOnly) { return; }
		const tools = widget.input.languageModelTools;
		const quickInput = accessor.get(IQuickInputService);
		if (!tools.isAvailable) { return; }
		const sessionId = widget.sessionId;
		try {
			const backendId = sessionId ? accessor.get(ISessionProviderScopeService).getScope(sessionId).backendIdentity(sessionId) : undefined;
			await widget.acquireContext(async signal => {
				using catalog = tools.createSessionCatalog(backendId, widget.model?.toolScope);
				await catalog.refresh();
				if (signal.aborted) { return []; }
				const disabled = await readChatSelectedTools(widget.input.attachmentModel.attachments);
				if (signal.aborted) { return []; }
				const result = await showToolsPicker(quickInput, catalog, disabled, signal);
				return result && !signal.aborted ? [createToolSelectionAttachment(result)] : [];
			});
		} catch (error) {
			if (!isCancellationError(error)) { throw error; }
		}
	}
}
