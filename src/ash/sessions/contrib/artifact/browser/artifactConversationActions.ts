import type { IConversationHost } from '../../../browser/windowContributions.js';
import { ISessionFolderAuthorizationService } from '../../../../workbench/services/sessions/common/sessionFolderAuthorizationService.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { AppServerAvailableContext } from '../../../../workbench/common/contextkeys.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import type { ChatContextAttachment } from '../../../../workbench/services/chat/common/chatContextService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IWorkspaceContextService, type IWorkspace } from '../../../../platform/workspace/common/workspace.js';
import { URI } from '../../../../base/common/uri.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { isRecord } from '../../../../base/common/types.js';
import { handoffArtifactToCodeCommand } from '../common/artifactWorkspace.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';

export async function appendArtifactToChatDraft(accessor: ServicesAccessor, text: string, isSourceCurrent: () => boolean, selection?: ChatContextAttachment): Promise<void> {
	const config = accessor.get(IConfigurationService);
	const chats = accessor.get(IChatSessionNavigationService);
	const canAppend = () => isSourceCurrent() && !config.getValue<boolean>(ChatAIDisabledSettingId);
	if (!canAppend()) return;
	const window = accessor.get(IAgentWindowService);
	const editors = accessor.get(IEditorService);
	const editor = editors.activeEditor;
	const owner = window.activeArtifactOwner;
	const target = chats.getActiveConversation();
	const revision = chats.revision;
	// Revealing a standalone tab selects its document conversation inside the window's navigation transaction.
	await window.setConversationVisible(true);
	if (!canAppend() || editor !== editors.activeEditor) return;
	const current = window.activeArtifactOwner;
	if (owner && owner !== current) return;
	if (owner === current && revision !== chats.revision) return;
	if (!current) {
		const active = chats.getActiveConversation();
		if (target?.sessionId !== active?.sessionId || target?.threadId !== active?.threadId) return;
	}
	await chats.appendToActiveDraft(text, undefined, selection);
}

export function registerConversationCommands(services: InstantiationService, lifetime: DisposableStore, host: IConversationHost): void {
	lifetime.add(CommandsRegistry.register(handoffArtifactToCodeCommand, async (accessor, value) => {
		if (URI.isUri(value) && value.scheme === 'file' && !value.authority && value.path.startsWith('/') && !value.query && !value.fragment) {
			const context = accessor.get(IContextKeyService);
			const commands = accessor.get(ICommandService);
			const revision = host.sessionsView.navigationRevision;
			const mode = context.getValue(AgentWindowModeContext.key);
			const controller = new AbortController();
			using navigation = host.sessionsView.onDidChange(() => {
				if (host.sessionsView.navigationRevision !== revision) controller.abort();
			});
			using modes = context.onDidChangeContext(() => {
				if (context.getValue(AgentWindowModeContext.key) !== mode) controller.abort();
			});
			if (!context.getValue(AppServerAvailableContext.key) || services.get(IConfigurationService).getValue<boolean>(ChatAIDisabledSettingId)) return;
			if (!await accessor.get(ISessionFolderAuthorizationService).authorize([value.fsPath], controller.signal) || lifetime.isDisposed || controller.signal.aborted) return;
			await commands.executeCommand('sessions.open.code', 'conversation');
			if (lifetime.isDisposed || context.getValue(AgentWindowModeContext.key) !== 'code') return;
			const workspace = services.get(IWorkspaceContextService);
			const matches = (folder: IWorkspace['folders'][number]) => services.get(IUriIdentityService).extUri.isEqual(folder.uri, value);
			if (!workspace.getWorkspace().folders.some(matches)) {
				host.sessionsView.openNewSession(undefined, { providerId: LOCAL_AGENT_HOST_PROVIDER_ID, workspace: { type: 'local', root: value.fsPath } });
			}
			const target = await workspace.getCompleteWorkspace?.() ?? workspace.getWorkspace();
			if (lifetime.isDisposed || context.getValue(AgentWindowModeContext.key) !== 'code' || !target.folders.some(matches)) return;
			host.sessionsPart.focus();
			return true;
		}
		if (!value || typeof value !== 'object' || !('name' in value) || !('content' in value)
			|| typeof value.name !== 'string' || !value.name.trim() || typeof value.content !== 'string') {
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
		host.sessionsPart.content.addContext({ id: 'artifact-handoff', name, kind: 'file', resolve: async () => ({ name, content }) });
		host.sessionsPart.focus();
	}));
	lifetime.add(CommandsRegistry.register('sessions.design.buildWithAgent', async (accessor, value) => {
		if (!isRecord(value) || typeof value.content !== 'string') {
			throw new TypeError('Invalid Design request');
		}
		const { content } = value;
		await accessor.get(IAgentWindowService).setConversationVisible(true);
		if (lifetime.isDisposed) return;
		host.sessionsPart.content.addContext({ id: 'design-source', name: 'design.html', kind: 'file', resolve: async () => ({ name: 'design.html', content }) });
		host.sessionsPart.content.appendToDraft(localize('sessions.design.agentRequest', 'Update the attached Design HTML and return a runnable preview.'));
		host.sessionsPart.focus();
	}));
	lifetime.add(CommandsRegistry.register('sessions.addContextToAgent', async (_accessor, value) => {
		const context = value as { readonly id: string; readonly name: string; readonly content: string; };
		await services.get(IAgentWindowService).setConversationVisible(true);
		host.sessionsPart.content.addContext({ id: context.id, name: context.name, kind: 'file', resolve: async () => ({ name: context.name, content: context.content }) });
		host.sessionsPart.focus();
	}));
}
