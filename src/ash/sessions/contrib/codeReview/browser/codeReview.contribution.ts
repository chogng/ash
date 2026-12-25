import { LocalChatSessionUri } from '../../../../workbench/contrib/chat/common/model/chatUri.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { ActiveEditorContext, IsSessionsWindowContext, SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { chatExecutionWorkspace } from '../../../../workbench/services/sessions/common/session.js';
import { SessionsRunCodeReviewCommandId } from '../../../../workbench/services/sessions/common/configuration.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ChangesHasWorkspaceContext, SessionChangesEditor } from '../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditor.js';
import { CodeReviewService, ICodeReviewService } from './codeReviewService.js';

registerSingleton(ICodeReviewService, CodeReviewService, InstantiationType.Delayed);

const canReviewChanges = ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), AgentWindowModeContext.isEqualTo('code'));
const canRunCodeReview = ContextKeyExpr.and(canReviewChanges, ContextKeyExpr.notEquals(`config.${ChatAIDisabledSettingId}`, true));

registerAction2(class RunSessionCodeReviewAction extends Action2 {
	constructor() {
		super({
			id: SessionsRunCodeReviewCommandId,
			title: localize2('sessions.codeReview.run', 'Run Code Review'),
			icon: Lxicon.codeReview,
			f1: true,
			precondition: canRunCodeReview,
			menu: {
				id: Menus.SessionsEditorHeaderPrimary,
				group: 'navigation',
				order: 10,
				when: ContextKeyExpr.and(SessionsCodeEditorContext.isEqualTo(true),
					ActiveEditorContext.isEqualTo(SessionChangesEditor.ID), ChangesHasWorkspaceContext.isEqualTo(true), canRunCodeReview),
			},
		});
	}

	override run(accessor: ServicesAccessor, context?: unknown, focus?: unknown, signal?: AbortSignal): Promise<void> {
		return runReview(accessor, 'inline', context, focus, signal);
	}
});

registerAction2(class RunCodeReviewInNewConversationAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.codeReview.runInNewConversation',
			title: localize2('sessions.codeReview.runInNewConversation', 'Run Code Review in New Session'),
			icon: Lxicon.codeReview,
			f1: true,
			precondition: canRunCodeReview,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		return runReview(accessor, 'separate');
	}
});

async function runReview(accessor: ServicesAccessor, delivery: 'inline' | 'separate', context?: unknown, focus?: unknown, signal?: AbortSignal): Promise<void> {
	const contextKeys = accessor.get(IContextKeyService);
	if (signal?.aborted || !contextKeys.contextMatchesRules(canRunCodeReview)) return;
	const views = accessor.get(ISessionsService);
	const catalog = accessor.get(ISessionsManagementService);
	const selection = views.codeHost.selection.get();
	const active = selection?.kind === 'session' ? selection.active : undefined;
	let resource: URI | undefined;
	if (URI.isUri(context)) {
		if (context.scheme !== 'ash-session' && context.scheme !== 'ash-session-changes') return;
		resource = context;
	} else if (isRecord(context) && typeof context.groupId === 'number') {
		resource = accessor.get(IEditorPart).groups.find(group => group.id === context.groupId)?.activeInput?.resource;
		if (resource?.scheme !== 'ash-session-changes') return;
	}
	const sessionId = resource ? /^\/([^/]+)$/u.exec(resource.path)?.[1] : active?.session.sessionId;
	const threadId = resource ? new URLSearchParams(resource.query).get('thread') : active?.threadId;
	if (!sessionId || !threadId) return;
	const targetChat = catalog.getSessionForChatResource(LocalChatSessionUri.forSession(sessionId, threadId));
	if (!targetChat) return;
	const { session, chat: thread } = targetChat;
	if (session.isArchived.get() || thread.isArchived.get() || !chatExecutionWorkspace(session, thread)) return;
	const revision = views.navigationRevision;
	const isCurrent = () => !signal?.aborted && views.navigationRevision === revision && contextKeys.contextMatchesRules(canRunCodeReview);
	const review = await accessor.get(ICodeReviewService).runReview({ sessionId, threadId }, isCurrent,
		delivery, typeof focus === 'string' ? focus.trim() : '');
	if (delivery === 'separate' && review && isCurrent()) {
		await views.openThread(review.sessionId, review.threadId);
	}
}
