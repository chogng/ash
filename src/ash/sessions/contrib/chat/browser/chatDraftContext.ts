import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import type { ChatInputState } from '../../../../workbench/contrib/chat/browser/widget/input/chatInput.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { ASH_CHAT_SELECTED_CONTEXT, CHAT_SELECTED_CONTEXT, SHOW_ASH_CHAT_COMMAND } from '../../../common/chatWorkspace.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { AshChatModel } from './ashChatModel.js';

/** A gallery visit can outlive its original composer. Never retain the widget itself. */
export interface ChatDraftTarget {
	readonly id: string;
	readonly generation: number;
	readonly source: 'chat' | 'project';
}

export function canChangeChatContext(state: ChatInputState): boolean {
	return !state.aiDisabled && state.phase !== 'submitting';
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
		const selection = CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND) ? view.getChatSelection() : view.activeSelection;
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
	const owner = resolveChatDraft(accessor, origin);
	if (origin && !owner) return;
	const artifact = 'creationKind' in choice;
	// A project page owns a fixed membership. Its sidebar New Chat action opens the requested project.
	if (owner && (artifact || owner.target.source === 'chat')) {
		const { widget, model, target } = owner;
		if (widget.input.isSubmitting || !canChangeChatContext(model.inputState)) return;
		const changed = artifact ? model.setCreationKind(choice.creationKind) : sessions.setUntitledSessionProject(target.id, choice.projectId);
		if (!changed) return;
		if (origin) await commands.executeCommand(target.source === 'project' ? 'sessions.show.projects' : showChat);
		if (widget.visible && model.untitledSessionId === target.id && model.composerGeneration === target.generation) widget.focusInput();
		return;
	}

	const prepare = (id: string) => artifact ? sessions.setUntitledSessionCreationKind(id, choice.creationKind) : sessions.setUntitledSessionProject(id, choice.projectId);
	if (compact) view.openChatDraft(undefined, prepare);
	else {
		const fresh = view.openNewSession(artifact ? undefined : '', { workspace: { type: 'current' }, providerId: LOCAL_AGENT_HOST_PROVIDER_ID });
		prepare(fresh.untitledSessionId);
	}
	await commands.executeCommand(showChat);
}
