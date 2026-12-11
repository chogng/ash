import { status } from '../../../../base/browser/ui/aria/aria.js';
import type { IAction } from '../../../../base/common/actions.js';
import { findLast } from '../../../../base/common/arraysFind.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import type { ThreadRead, ThreadTranscriptEntry } from '../../../../platform/agentHost/common/agent.js';
import type { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IProjectService, projectFolders, type ProjectSummary } from '../../../../platform/projects/common/projectService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { writeNewChatDraftState } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChatService } from '../../../../workbench/services/chat/common/chatService.js';
import { chatExecutionWorkspace, sessionWorkspaceUri, type IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import { Menus } from '../../../browser/menus.js';
import { resolveSessionThreadSelection } from '../../../browser/sessionActionsService.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { workspaceFolderKey } from '../../chat/browser/sessionWorkspaceProjects.js';

const continueInPrimaryFolder = 'sessions.continueInPrimaryFolder';
const title = localize2({ bundle: 'ash.sessions', key: 'sessions.projectContinuation.action' }, 'Continue in New Primary Folder');
export const CanContinueInPrimaryFolderContext = new RawContextKey<boolean>('sessions.menu.canContinueInPrimaryFolder', false);

export function canContinueProjectConversation({ session, threadId }: IActiveSessionThread): boolean {
	const chat = session.chats.find(chat => chat.threadId === threadId);
	const execution = chatExecutionWorkspace(session, chat);
	return session.kind === 'code' && session.status === 'active' && !session.backendSessionId
		&& (!session.providerId || session.providerId === LOCAL_AGENT_HOST_PROVIDER_ID)
		&& chat?.status === 'active' && execution?.authorityId === 'local' && !execution.runtime
		&& session.workspace?.authorityId === 'local';
}

function continuationFolder(active: IActiveSessionThread, project: ProjectSummary) {
	if (!canContinueProjectConversation(active) || project.archived || !project.sessionIds?.includes(active.session.sessionId)) return;
	const folders = projectFolders(project);
	const primaryKey = project.primaryFolder && workspaceFolderKey(project.primaryFolder);
	const primary = primaryKey ? folders.find(folder => workspaceFolderKey(folder) === primaryKey) : folders[0];
	// The creation folder identifies the project source even when the Thread uses a managed checkout.
	if (primary && active.session.workspace
		&& workspaceFolderKey(primary) !== workspaceFolderKey(sessionWorkspaceUri(active.session.workspace))) return primary;
}

export function projectContinuationTarget(active: IActiveSessionThread, projects: readonly ProjectSummary[], projectId?: string): ProjectSummary | undefined {
	const memberships = projects.filter(project => !project.archived && project.sessionIds?.includes(active.session.sessionId));
	const project = projectId ? memberships.find(project => project.id === projectId) : memberships.length === 1 ? memberships[0] : undefined;
	return project && continuationFolder(active, project) ? project : undefined;
}

export function createProjectContinuationAction(active: IActiveSessionThread, projectId: string, commands: ICommandService): IAction {
	return {
		id: continueInPrimaryFolder, label: title.value, tooltip: '', icon: Lxicon.folder, enabled: true,
		run: () => commands.executeCommand(continueInPrimaryFolder, { sessionId: active.session.sessionId, threadId: active.threadId, projectId }),
	};
}

function continuationPrompt(snapshot: ThreadRead, recap: string | undefined): string {
	const { thread, transcript } = snapshot;
	const entries = transcript.entries.filter((entry): entry is Extract<ThreadTranscriptEntry, { type: 'item'; }> => entry.type === 'item' && !entry.transient);
	const request = findLast(entries, entry => entry.item.type === 'userMessage' && entry.item.text.trim());
	const completed = new Set(thread.turns.filter(turn => turn.status === 'completed').map(turn => turn.turnId));
	const reply = recap?.trim() ? undefined : findLast(entries, ({ item, turnId }) => item.type === 'agentMessage'
		&& completed.has(turnId) && (!item.phase || item.phase === 'final_answer') && item.text.trim());
	const bounded = (text: string): string => {
		const characters = Array.from(text.trim().slice(0, 4001));
		return characters.length > 2000 ? characters.slice(0, 2000).join('') + '…' : characters.join('');
	};
	const title = bounded(thread.title);
	const sections = [title
		? localize({ bundle: 'ash.sessions', key: 'sessions.projectContinuation.prompt' }, 'Continue the task from “{0}” in this folder. Check the current files before continuing.', title)
		: localize({ bundle: 'ash.sessions', key: 'sessions.projectContinuation.untitledPrompt' }, 'Continue the previous task in this folder. Check the current files before continuing.')];
	if (thread.goal?.objective) sections.push(localize({ bundle: 'ash.sessions', key: 'sessions.projectContinuation.goal' }, 'Task goal\n{0}', bounded(thread.goal.objective)));
	if (recap?.trim()) sections.push(localize({ bundle: 'ash.sessions', key: 'sessions.projectContinuation.recap' }, 'Conversation recap\n{0}', bounded(recap)));
	if (request?.item.type === 'userMessage') sections.push(localize({ bundle: 'ash.sessions', key: 'sessions.projectContinuation.request' }, 'Latest request\n{0}', bounded(request.item.text)));
	if (reply?.item.type === 'agentMessage') sections.push(localize({ bundle: 'ash.sessions', key: 'sessions.projectContinuation.reply' }, 'Latest completed reply\n{0}', bounded(reply.item.text)));
	return sections.join('\n\n');
}

export class ContinueInPrimaryFolderAction extends Action2 {
	constructor() {
		super({
			id: continueInPrimaryFolder, title, icon: Lxicon.folder,
			precondition: ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), AgentWindowModeContext.isEqualTo('code')),
			menu: { id: Menus.SidebarCodeSessionContext, group: '4_conversation', order: 1, when: CanContinueInPrimaryFolderContext.isEqualTo(true) },
		});
	}

	override async run(accessor: ServicesAccessor, argument?: unknown): Promise<void> {
		const context = accessor.get(IContextKeyService);
		if (context.getValue(AgentWindowModeContext.key) !== 'code' || !isRecord(argument) || typeof argument.projectId !== 'string') return;
		const management = accessor.get(ISessionsManagementService);
		const selection = resolveSessionThreadSelection(management, argument);
		if (!selection || !canContinueProjectConversation(selection.active)) return;
		const projects = accessor.get(IProjectService);
		const chat = accessor.get(IChatService);
		const sessions = accessor.get(ISessionsService);
		const storage = accessor.get(IStorageService);
		const notifications = accessor.get(INotificationService);
		const revision = sessions.navigationRevision;
		const { session, threadId } = selection.active;
		const snapshot = await chat.readThread(session.sessionId, threadId, { type: 'latest', turnLimit: 4, previewToolResults: true });
		const project = await projects.read(argument.projectId, 'code');
		if (sessions.navigationRevision !== revision || context.getValue(AgentWindowModeContext.key) !== 'code') return;
		const current = resolveSessionThreadSelection(management, argument)?.active;
		const folder = current && continuationFolder(current, project);
		if (!current || !folder || snapshot.thread.status !== 'active') {
			notifications.info(localize({ bundle: 'ash.sessions', key: 'sessions.projectContinuation.unavailable' }, 'This conversation has no new primary folder to continue in.'));
			return;
		}

		const recap = current.session.chats.find(chat => chat.threadId === threadId)?.recap;
		const text = continuationPrompt(snapshot, recap);
		const draft = management.createUntitledSession(undefined, { type: 'local', root: folder.fsPath },
			LOCAL_AGENT_HOST_PROVIDER_ID, false, undefined, { kind: 'code', projectId: project.id });
		try {
			writeNewChatDraftState(storage, { text, contexts: [] }, `untitled:${draft.untitledSessionId}`);
		} catch (error) {
			management.discardUntitledSession(draft.untitledSessionId, { onlyIfParked: true });
			throw error;
		}
		await sessions.openUntitledSession(draft.untitledSessionId, { reveal: 'code' });
		status(localize({ bundle: 'ash.sessions', key: 'sessions.projectContinuation.draftOpened' }, 'Opened a continuation draft in the new primary folder.'));
	}
}
