import { getSessionById, ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { sessionResource, sessionWorkspaceUri, type ISession } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { resolveSessionThreadSelection } from '../../../../workbench/contrib/sessions/browser/sessionActionsService.js';
import { SessionsMenuActiveConversationContext, AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';

const canShowSessionDetails = ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), ChatContextKeys.enabled.isEqualTo(true), AgentWindowModeContext.isEqualTo('code'));
const detailsTitle = () => localize({ bundle: 'ash.sessions', key: 'sessions.details.editorTitle' }, 'Session Details');

function formatSessionDetails(catalog: readonly ISession[]): string {
	const entries = catalog.filter(session => session.isArchived.get() === false && session.source !== 'automation');
	const lines = [detailsTitle(), ''];
	if (!entries.length) {
		lines.push(localize({ bundle: 'ash.sessions', key: 'sessions.details.empty' }, 'No non-archived user sessions.'));
	}
	for (const session of entries) {
		const title = session.title.get().trim().replace(/[\r\n]+/g, ' ') || localize('sessions.list.untitled', 'Untitled Session');
		lines.push(localize({ bundle: 'ash.sessions', key: 'sessions.details.name' }, 'Session: {0}', title));
		const workspace = session.privateWorkspace.get() ?? session.workspace.get();
		if (workspace) {
			const path = workspace.authorityId === 'local' ? workspace.root : sessionWorkspaceUri(workspace).toString(true);
			lines.push(localize({ bundle: 'ash.sessions', key: 'sessions.details.directory' }, 'Working directory: {0}', path));
		} else {
			lines.push(localize({ bundle: 'ash.sessions', key: 'sessions.details.noDirectory' }, 'Working directory: (none)'));
		}
		lines.push(localize({ bundle: 'ash.sessions', key: 'sessions.details.resource' }, 'Resource: {0}', sessionResource('session', session.sessionId).toString()), '');
	}
	return lines.join('\n') + '\n';
}

registerAction2(class ShowSessionDetailsAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.showSessionDetails',
			title: localize2({ bundle: 'ash.sessions', key: 'sessions.details.command' }, 'Developer: Show Session Details'),
			f1: true,
			precondition: canShowSessionDetails,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		if (!accessor.get(IContextKeyService).contextMatchesRules(canShowSessionDetails)) return;
		const catalog = accessor.get(ISessionsManagementService).sessions;
		await accessor.get(IEditorService).openEditor({
			resource: URI.from({ scheme: 'ash-session-details', path: '/sessions.txt', query: generateUuid() }),
			label: detailsTitle(),
			initialText: formatSessionDetails(catalog),
			languageId: 'plaintext',
			readOnly: true,
			showBreadcrumbs: false,
		}, { pinned: true });
	}
});

registerAction2(class ShowConversationRecapAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.showConversationRecap',
			title: localize2({ bundle: 'ash.sessions', key: 'sessions.recap.command' }, 'Show Session Recap'),
			f1: true,
			menu: { id: Menus.SidebarCodeSessionContext, group: 'navigation', order: 3, when: SessionsMenuActiveConversationContext.isEqualTo(true) },
			precondition: canShowSessionDetails,
		});
	}

	override async run(accessor: ServicesAccessor, argument?: unknown): Promise<void> {
		if (!accessor.get(IContextKeyService).contextMatchesRules(canShowSessionDetails)) return;
		const sessions = accessor.get(ISessionsManagementService);
		const target = argument === undefined ? accessor.get(ISessionsService).codeHost.selection.get() : resolveSessionThreadSelection(sessions, argument);
		if (target?.kind !== 'session') { return; }
		const { session, threadId } = target.active;
		const current = getSessionById(sessions, session.sessionId) ?? session;
		const recap = current.getChat(threadId)?.recap.get();
		await accessor.get(IEditorService).openEditor({
			resource: URI.from({ scheme: 'ash-session-details', path: '/recap.txt', query: generateUuid() }),
			label: localize({ bundle: 'ash.sessions', key: 'sessions.recap.editorTitle' }, 'Session Recap'),
			initialText: recap ?? localize({ bundle: 'ash.sessions', key: 'sessions.recap.empty' }, 'A recap is not available for this session yet.'),
			languageId: 'plaintext',
			readOnly: true,
			showBreadcrumbs: false,
		}, { pinned: true });
	}
});
