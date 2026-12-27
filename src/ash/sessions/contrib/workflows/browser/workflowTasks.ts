import { localize } from '../../../../nls.js';
import type { SymphonyConversation } from '../../../../platform/symphony/common/symphonyService.js';
import type { WorkflowRecord, WorkflowTarget } from '../../../../platform/workflows/common/workflowService.js';
import { getSessionWindowMode, type ISession, type SessionManagementInfo } from '../../../../workbench/services/sessions/common/session.js';

export const taskGroups = {
	attention: localize('workflow.attention', 'Needs attention'),
	review: localize('workflow.review', 'Ready for review'),
	active: localize('workflow.active', 'In progress'),
	waiting: localize('workflow.waiting', 'Waiting'),
	done: localize('workflow.done', 'Completed'),
};
type Group = keyof typeof taskGroups;

export interface WorkflowTask {
	readonly target: WorkflowTarget;
	readonly title: string;
	readonly detail: string;
	readonly group: Group;
	readonly unavailable?: boolean;
	readonly external?: boolean;
}

export function canAccept(task: WorkflowTask): boolean {
	return !task.unavailable && !task.external;
}

export function sameTarget(left: WorkflowTarget, right: WorkflowTarget): boolean {
	return left.type === 'issue'
		? right.type === 'issue' && left.projectId === right.projectId && left.jobId === right.jobId
		: right.type === 'session' && left.sessionId === right.sessionId && left.threadId === right.threadId;
}

export function sessionGroup(status: SessionManagementInfo['status'] | undefined): Group {
	switch (status) {
		case 'needsInput': case 'failed': return 'attention';
		case 'readyForReview': return 'review';
		case 'working': return 'active';
		case 'completed': return 'done';
		default: return 'waiting';
	}
}

export function issueGroup(issue: Pick<SymphonyConversation, 'pendingPlanTurnId' | 'stage' | 'status'>): Group {
	if (issue.pendingPlanTurnId) return 'attention';
	if (issue.stage === 'done') return 'done';
	if (issue.stage === 'inReview') return 'review';
	if (issue.status === 'retrying' || issue.status === 'pending') return 'active';
	if (issue.status === 'paused') return 'waiting';
	if (issue.stage === 'attention' || issue.status === 'blocked') return 'attention';
	if (issue.stage === 'todo') return 'waiting';
	return 'active';
}

export function sessionCandidate(session: ISession, workflows: readonly WorkflowRecord[], issues: readonly SymphonyConversation[]): boolean {
	return session.backendSessionId === undefined && !!session.memoryNamespace && !session.isArchived.get()
		&& !workflows.some(record => record.sessionId === session.sessionId)
		&& !issues.some(issue => issue.sessionId === session.sessionId);
}

export function workflowTask(target: WorkflowTarget, getSession: (id: string) => ISession | undefined, issues: readonly SymphonyConversation[]): WorkflowTask {
	if (target.type === 'issue') {
		const issue = issues.find(item => item.id === target.jobId && item.projectId === target.projectId);
		if (issue) {
			const reason = issue.pendingPlanTurnId ? localize('workflow.plan', 'Approve plan')
				: issue.backlog ? localize('workflow.backlog', 'Backlog')
					: issue.status === 'retrying' ? localize('workflow.retrying', 'Retrying')
						: issue.status === 'pending' ? localize('workflow.pending', 'Queued') : undefined;
			return { target, title: issue.title, external: issue.issueState !== undefined, detail: [localize('workflow.symphony', 'Symphony'), issue.identifier, reason].filter(Boolean).join(' · '), group: issueGroup(issue) };
		}
	} else {
		const session = getSession(target.sessionId);
		const chat = session?.getChat(target.threadId);
		if (session?.memoryNamespace && session.backendSessionId === undefined && chat && !session.isArchived.get() && !chat.isArchived.get()) {
			const status = session.management.get()?.status;
			const reason = status === 'failed' ? localize('workflow.failed', 'Failed') : status === 'needsInput' ? localize('workflow.input', 'Input needed') : undefined;
			return { target, title: session.title.get(), detail: [getSessionWindowMode(session) === 'chat' ? 'Chat' : 'Code', reason].filter(Boolean).join(' · '), group: sessionGroup(status) };
		}
	}
	return { target, title: localize('workflow.missing', 'Task unavailable'), detail: target.type === 'issue' ? target.jobId : target.sessionId, group: 'attention', unavailable: true };
}
