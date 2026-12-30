import { needsDecision, stepStatus, verificationLines } from './workflowSteps.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { IConversationTaskResults } from '../../../../workbench/contrib/sessions/browser/chat/conversationTaskResults.js';
import { WorkflowActions } from './workflowActions.js';
import { isBackgroundWorkflow, IWorkflowCatalog } from './workflowCatalog.js';
import { localize } from '../../../../nls.js';
import type { WorkflowActivity, WorkflowRecord, WorkflowReport, WorkflowTarget } from '../../../../platform/workflows/common/workflowService.js';
import type { IChatListItem } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';

function status(report: WorkflowReport): string {
	switch (report.status) {
		case 'completed': return localize('workflow.returned', 'Result received');
		case 'failed': return localize('workflow.failed', 'Failed');
		case 'interrupted': return localize('workflow.stopped', 'Interrupted');
		case 'waitingForApproval': return localize('workflow.approval', 'Approval required');
		default: return localize('workflow.input', 'Input needed');
	}
}

export class ConversationTaskResults implements IConversationTaskResults {
	declare readonly _serviceBrand: undefined;
	readonly workerSessions;

	constructor(
		@IWorkflowCatalog private readonly workflows: IWorkflowCatalog,
		@IInstantiationService private readonly services: IInstantiationService,
	) {
		this.workerSessions = workflows.records.map(records => new Set(records.filter(isBackgroundWorkflow).flatMap(record =>
			record.definition.targets.flatMap(target => target.type === 'session' ? [target.sessionId] : []))));
	}

	watch(sessionId: string, threadId: string, receive: (results: readonly IChatListItem[]) => void) {
		const store = new DisposableStore();
		const watch = store.add(new MutableDisposable());
		let previous: WorkflowRecord | undefined;
		store.add(autorun(reader => {
			const main = this.workflows.records.read(reader).find(record =>
				record.sessionId === sessionId && record.threadId === threadId && isBackgroundWorkflow(record));
			if (previous?.revision === main?.revision) return;
			previous = main;
			watch.clear();
			if (!main) return receive([]);
			watch.value = this.workflows.watch(main, activity => {
				receive([...activity.reports].reverse().map(report => ({
					type: 'workflowNotice', id: JSON.stringify([main.workflowId, report.target, report.turnId]),
					text: report.status === 'completed' && report.excerpt ? report.excerpt : [status(report), report.excerpt].filter(Boolean).join('\n'),
					timestamp: report.updatedAt, transient: false,
					noticeAction: {
						label: localize('workflow.source', 'Open task'),
						run: () => this.services.createInstance(WorkflowActions).openTask(report.target).catch(error => this.services.get(INotificationService).error(error)),
					},
				})));
			});
		}));
		return store;
	}
}

/** A live projection, separate from user requests and assistant responses. */
export function withWorkflowInbox(items: readonly IChatListItem[], main: WorkflowRecord, activity: WorkflowActivity,
	title: (target: WorkflowTarget) => string, open: (target: WorkflowTarget) => Promise<void>, review: (stepId?: string) => Promise<void>): readonly IChatListItem[] {
	const decisions = activity.steps?.filter(needsDecision) ?? [];
	// Use the host's command identity, never the content of a user message.
	const mergeWake = (item: IChatListItem) => (item.type === 'userMessage' && item.requestClientId?.startsWith('workflow:merge:')) ||
		(item.type === 'queuedMessage' && item.queueTarget?.commandId.startsWith('workflow:merge:'));
	const helpWake = (item: IChatListItem) => (item.type === 'userMessage' && item.requestClientId?.startsWith('workflow:help:')) ||
		(item.type === 'queuedMessage' && item.queueTarget?.commandId.startsWith('workflow:help:'));
	const reviewWake = (item: IChatListItem) => item.type === 'userMessage' && item.requestClientId?.startsWith('workflow:review:');
	const queuedWake = (item: IChatListItem) => item.type === 'queuedMessage' && item.queueTarget?.commandId.startsWith('workflow:review:');
	if (!decisions.length && !activity.reports.length && !activity.pending.length && !activity.proposals.length && !items.some(item => mergeWake(item) || helpWake(item) || reviewWake(item) || queuedWake(item))) return items;
	const result = items.map((item): IChatListItem => {
		if (mergeWake(item)) {
			const text = localize('workflow.mergeWake', 'Confirmation requested to merge a pull request');
			return item.type === 'queuedMessage' ? { ...item, text } : { type: 'workflowNotice', id: item.id, timestamp: item.timestamp, transient: item.transient, text };
		}
		if (helpWake(item)) {
			const text = localize('workflow.helpWake', 'Task paused for review after verification');
			return item.type === 'queuedMessage' ? { ...item, text } : { type: 'workflowNotice', id: item.id, timestamp: item.timestamp, transient: item.transient, text };
		}
		if (reviewWake(item)) return {
			type: 'workflowNotice', id: item.id, timestamp: item.timestamp, transient: item.transient,
			text: localize('workflow.reviewWake', 'Task accepted. Confirmation requested for the follow-up.'),
		};
		if (queuedWake(item)) return { ...item, text: localize('workflow.reviewQueued', 'Follow-up awaiting confirmation') };
		return item;
	});
	for (const report of [...activity.reports].reverse()) {
		const { target, turnId, excerpt, updatedAt } = report;
		const label = [status(report), title(target)].join(' · ');
		const item: IChatListItem = {
			type: 'workflowNotice', id: JSON.stringify(['workflow', main.workflowId, target, turnId]),
			text: [label, excerpt].filter(Boolean).join('\n'), timestamp: updatedAt, transient: false,
			noticeAction: { label: localize('workflow.source', 'Open task'), run: () => open(target) },
		};
		const next = result.findIndex(entry => entry.type === 'queuedMessage' || ((entry.type === 'userMessage' || entry.type === 'workflowNotice') && (entry.timestamp ?? 0) > updatedAt));
		result.splice(next < 0 ? result.length : next, 0, item);
	}
	for (const step of decisions) {
		result.push({
			type: 'workflowNotice', id: 'workflow:step:' + step.stepId,
			text: ['needsIntervention', 'authorizePublication', 'confirmMerge'].includes(step.status) || (step.rule.actions?.prGate && step.status === 'review')
				? [step.rule.objective, stepStatus(step), ...verificationLines(step)].join('\n')
				: [stepStatus(step), step.rule.objective, ...(step.status === 'checking' ? verificationLines(step) : [])].join(' · '),
			transient: false,
			noticeAction: { label: localize('workflow.reviewStep', 'Review follow-up'), run: () => review(step.stepId) },
		});
	}
	const count = activity.pending.length + activity.proposals.length;
	if (count) result.push({
		type: 'workflowNotice', id: 'workflow:pending:' + main.workflowId,
		text: localize('workflow.waitingDispatch', 'Tasks awaiting confirmation ({0})', count), transient: false,
		noticeAction: { label: localize('workflow.reviewTasks', 'Review tasks'), run: review },
	});
	return result;
}
