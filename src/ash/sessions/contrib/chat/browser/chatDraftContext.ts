import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { canChangeChatContext } from '../../../../workbench/contrib/chat/browser/widget/input/chatInput.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { ASH_CHAT_SELECTED_CONTEXT, CHAT_SELECTED_CONTEXT, SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { AshChatModel } from './ashChatModel.js';

/** A gallery visit can outlive its original composer. Never retain the widget itself. */
export interface ChatDraftTarget {
	readonly id: string;
	readonly generation: number;
	readonly source: 'chat' | 'project';
}

function draftSource(context: IContextKeyService): ChatDraftTarget['source'] | undefined {
	const chat = CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND) ? ASH_CHAT_SELECTED_CONTEXT : CHAT_SELECTED_CONTEXT;
	if (context.getValue(chat) === true) return 'chat';
	if (context.getValue('sessions.activity.projectsSelected') === true) return 'project';
}

/** The gallery may resolve a hidden composer only by its captured identity. */
function resolveChatDraft(accessor: ServicesAccessor, origin?: ChatDraftTarget) {
	const context = accessor.get(IContextKeyService);
	const source = origin?.source ?? draftSource(context);
	if (!source || context.getValue(AgentWindowModeContext.key) === 'code') return undefined;
	let selected = origin?.id;
	if (source === 'chat') {
		const view = accessor.get(ISessionsService);
		const selection = CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND) ? view.compactPane.selection.get() : view.codeHost.selection.get();
		if (selection?.kind !== 'untitled' || (origin && origin.id !== selection.session.untitledSessionId)) return undefined;
		selected = selection.session.untitledSessionId;
	}
	for (const widget of accessor.get(IChatWidgetService).getAllWidgets()) {
		const model = widget.model;
		if (!(model instanceof AshChatModel) || model.selectedSession.kind !== 'untitled') continue;
		const draft = model.selectedSession.session;
		if (draft.forkSource || draft.mode === 'code' || draft.providerId !== LOCAL_AGENT_HOST_PROVIDER_ID) continue;
		if (selected !== undefined && selected !== draft.untitledSessionId) continue;
		if (origin ? origin.generation !== model.composerGeneration : !widget.visible || !widget.domNode.checkVisibility()) continue;
		const target: ChatDraftTarget = { id: draft.untitledSessionId, generation: model.composerGeneration, source };
		return { widget, model, target };
	}
	return undefined;
}

export function activeChatDraft(accessor: ServicesAccessor): ChatDraftTarget | undefined {
	return resolveChatDraft(accessor)?.target;
}

/** A rejected edit must not silently become a new conversation. */
export async function openChatDraftWith(accessor: ServicesAccessor, choice: { projectId: string; } | { creationKind: ChatCreationKind; }, origin?: ChatDraftTarget): Promise<void> {
	if (accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) === 'code') return;
	const view = accessor.get(ISessionsService);
	const sessions = accessor.get(ISessionsManagementService);
	const commands = accessor.get(ICommandService);
	const compact = CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND);
	const showChat = compact ? SHOW_ASH_CHAT_COMMAND : 'sessions.open.chat';
	const services = accessor.get(IInstantiationService);
	const owner = resolveChatDraft(accessor, origin);
	if (origin && !owner) return;
	const artifact = 'creationKind' in choice;
	// A project page owns a fixed membership. Its sidebar New Chat action opens the requested project.
	const current = owner && (artifact || owner.target.source === 'chat') ? owner : undefined;
	if (current && (current.widget.input.isSubmitting || !canChangeChatContext(current.model.inputState))) return;
	// New from the library leaves an edited film and its unsent message together.
	if (current && !(artifact && current.target.source === 'chat' && current.model.hasLocalArtifact)) {
		const { widget, model, target } = current;
		const changed = artifact ? model.setCreationKind(choice.creationKind) : sessions.setUntitledSessionProject(target.id, choice.projectId);
		if (!changed) return;
		if (origin) await commands.executeCommand(target.source === 'project' ? 'sessions.show.projects' : showChat);
		if (artifact && target.source === 'chat' && widget.visible && model.untitledSessionId === target.id && model.composerGeneration === target.generation) {
			await model.openDraftStarter();
		}
		if (widget.visible && model.untitledSessionId === target.id && model.composerGeneration === target.generation) widget.focusInput();
		return;
	}

	let draftId: string | undefined;
	const prepare = (id: string) => {
		draftId = id;
		return artifact ? sessions.setUntitledSessionCreationKind(id, choice.creationKind) : sessions.setUntitledSessionProject(id, choice.projectId);
	};
	if (compact) view.openChatDraft(undefined, prepare);
	else {
		const fresh = view.openNewSession(artifact ? undefined : '', { mode: 'chat', workspace: { type: 'current' }, providerId: LOCAL_AGENT_HOST_PROVIDER_ID });
		prepare(fresh.untitledSessionId);
	}
	await commands.executeCommand(showChat);
	if (artifact && draftId) {
		const current = services.invokeFunction(resolveChatDraft);
		if (current?.target.id !== draftId || current.model.creationKind !== choice.creationKind) return;
		await current.model.openDraftStarter();
		if (current.widget.visible && current.model.untitledSessionId === draftId) current.widget.focusInput();
	}
}
