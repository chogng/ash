import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { AgentExecutionNode } from '../../../../platform/agentHost/common/agent.js';
import { IAgentSessionService } from '../../../../platform/agentHost/common/agentService.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { URI } from '../../../../base/common/uri.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { OpenChatDebugCommandId, OpenChatDebugForSessionCommandId } from '../../../../workbench/contrib/chat/common/chatDebug.js';
import { createChatDebugInput, createChatDebugResource, createChatDebugSessionResource, type ChatDebugSessionTarget } from '../../../../workbench/contrib/chat/browser/chatDebug/chatDebugEditorInput.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { AgentTreeNode } from '../../../../workbench/services/sessions/common/session.js';
import { ChatDebugOutput } from './chatDebugOutput.js';
import { getChatDebugSession, usesChatSelection } from './chatDebugSession.js';

registerAction2(class OpenAgentDebugPanelForSessionAction extends Action2 {
	constructor() {
		super({
			id: OpenChatDebugForSessionCommandId,
			title: localize2('chatDebug.showForSession', 'Show Agent Debug Logs'),
			f1: true,
			icon: Lxicon.history,
			menu: { id: MenuId.ChatTitle, group: 'navigation', order: 3 },
		});
	}

	public override async run(accessor: ServicesAccessor, target?: ChatDebugSessionTarget, filter?: string): Promise<void> {
		await openChatDebugEntry(accessor, { target, filter });
	}
});

function findTurn(nodes: readonly (AgentTreeNode | AgentExecutionNode)[], threadId: string): string | undefined {
	for (const node of nodes) {
		if (node.threadId === threadId) { return node.currentTurnId ?? undefined; }
		const turnId = findTurn(node.children ?? [], threadId);
		if (turnId) { return turnId; }
	}
	return undefined;
}

registerAction2(class OpenAgentDebugPanelAction extends Action2 {
	constructor() {
		super({
			id: OpenChatDebugCommandId,
			title: localize2('chatDebug.openViewer', 'Open Agent Debug Logs'),
			category: localize2('debugLogs.developer', 'Developer'),
			f1: true,
		});
	}
	public override async run(accessor: ServicesAccessor, source?: unknown): Promise<void> {
		await openChatDebugEntry(accessor, { target: createChatDebugResource(), source: source === 'restore' ? source : undefined });
	}
});

async function openChatDebugEntry(accessor: ServicesAccessor, options: { target?: ChatDebugSessionTarget; source?: 'restore'; filter?: string; }): Promise<void> {
	const { target, source, filter } = options;
	const agentWindow = accessor.get(IAgentWindowService);
	let resource: URI;
	if (target !== undefined) {
		resource = createChatDebugSessionResource(target, filter);
	} else {
		const sessions = accessor.get(ISessionsService);
		const contexts = accessor.get(IContextKeyService);
		const chat = usesChatSelection(contexts);
		const active = getChatDebugSession(sessions, chat);
		if (active) {
			const { session: { sessionId }, threadId } = active;
			const agentTree = active.session.agentTree.get();
			let turnId = findTurn(agentTree ?? [], threadId);
			// Chat can open a catalog entry before its agent tree has been subscribed.
			if (!agentTree) {
				const revision = sessions.navigationRevision;
				const snapshot = await accessor.get(IAgentSessionService).read({ sessionId }).catch(() => undefined);
				const current = getChatDebugSession(sessions, chat);
				if (revision !== sessions.navigationRevision || chat !== usesChatSelection(contexts)
					|| current?.session.sessionId !== sessionId || current.threadId !== threadId) return;
				turnId = findTurn(snapshot?.agentTree.roots ?? [], threadId);
			}
			resource = createChatDebugSessionResource({ sessionId, threadId, turnId }, filter);
		} else {
			resource = createChatDebugResource();
		}
	}
	await agentWindow.openEntry({
		id: 'trace', agentWindowMode: 'current', activityContext: 'sessions.activity.traceSelected', content: 'editor',
		showEditorTabs: true, restoreCommand: OpenChatDebugCommandId, focus: 'editor',
		editorInput: createChatDebugInput(resource),
	}, undefined, source ? { source } : undefined);
}

registerWorkbenchContribution2('sessions.contrib.agentOutput', ChatDebugOutput, WorkbenchPhase.AfterRestored);
