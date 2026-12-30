import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { constObservable } from '../../../../../base/common/observable.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import type { IChatListItem } from '../../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { SymphonyConversation } from '../../../../../platform/symphony/common/symphonyService.js';
import type { WorkflowRecord, WorkflowStep, WorkflowTarget } from '../../../../../platform/workflows/common/workflowService.js';
import type { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { ConversationTaskResults, withWorkflowInbox } from '../../browser/workflowInbox.js';
import { workflowIssueOptions, workflowScheduleLabel } from '../../browser/workflowSchedule.js';
import { mainWorkflow, WorkflowCatalog } from '../../browser/workflowCatalog.js';
import { checkLabel, needsDecision, reportTemplate, stepActionLabel, stepRoute, stepStatus, validReportPath, verificationLines, workflowPrUrl } from '../../browser/workflowSteps.js';
import { canAccept, sameTarget, issueGroup, sessionCandidate, sessionGroup, workflowTask } from '../../browser/workflowTasks.js';

const issue: WorkflowTarget = { type: 'issue', projectId: 'ash', jobId: 'job' };
const task: WorkflowTarget = { type: 'session', sessionId: 'task', threadId: 'root' };
const main: WorkflowRecord = {
	workflowId: 'delivery', revision: 1, sessionId: 'main', threadId: 'coordinator',
	definition: { name: 'Release', goal: 'Ship together', projectIds: ['docs', 'ash'], targets: [task, issue] },
};
const pending: SymphonyConversation = {
	id: 'job', projectId: 'ash', workflowId: 'tracker', identifier: 'LOCAL-1', title: 'Check launch', status: 'pending', stage: 'todo',
	issueUrl: undefined, issueState: undefined, labels: [], priority: undefined, sessionId: undefined, threadId: undefined,
	tokens: 0, tokensComplete: true, durationMs: 0, error: undefined,
};

suite('Workflows', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('schedules show the confirmed route and distinguish queued issues from backlog', () => {
		assert.equal(workflowScheduleLabel(null), 'Wake main chat');
		assert.equal(workflowScheduleLabel({ type: 'session', projectId: null, root: null, team: { teamId: 'qa', revision: 1 } }), 'Team task');
		for (const { template, mode, label } of workflowIssueOptions) {
			assert.equal(workflowScheduleLabel({ type: 'issue', projectId: 'desktop', directory: '/app', template, mode }), 'Local Symphony issue · ' + label);
		}
	});

	test('only the dedicated thread restores the overview', () => {
		assert.equal(mainWorkflow([main], main), main);
		assert.equal(mainWorkflow([main], task), undefined);
		assert.equal(mainWorkflow([main], { ...main, threadId: 'fork' }), undefined);
		assert.equal(mainWorkflow([main], undefined), undefined);
	});

	test('automatic work leaves the overview closed and returns decisions to its own conversation', async () => {
		const automatic = { ...main, workflowId: 'auto:' + 'a'.repeat(64) };
		assert.equal(mainWorkflow([automatic], automatic), undefined);
		using changes = new Emitter<void>();
		using tasks = new Emitter<string | undefined>();
		const workflows = {
			onDidChange: changes.event, list: async () => [automatic], write: async () => assert.fail(), tasks: {
				onDidChangeTask: tasks.event,
				activity: async () => ({
					reports: [{ target: task, turnId: 'one', status: 'waitingForApproval', updatedAt: 10, excerpt: '' }],
					proposals: [], pending: [],
				}),
				dispatch: async () => assert.fail(), dismiss: async () => assert.fail(),
			}
		};
		using catalog = new WorkflowCatalog({ _serviceBrand: undefined, workflows }, { _serviceBrand: undefined, error: () => assert.fail() });
		const results = new ConversationTaskResults(catalog, {} as IInstantiationService);
		const received = new DeferredPromise<readonly IChatListItem[]>();
		using unrelated = results.watch(main.sessionId, 'other', () => assert.fail());
		using watch = results.watch(main.sessionId, main.threadId, items => void received.complete(items));
		const items = await received.p;
		assert.equal(items.length, 1);
		assert.equal(items[0].text, 'Approval required');
		assert.equal(items[0].noticeAction?.label, 'Open task');
		assert.deepEqual([...results.workerSessions.get()], ['task']);
		assert.equal(catalog.activity.get(), undefined);
	});

	test('projects a queued issue before a session exists and keeps the same link across publication', () => {
		const queued = workflowTask(issue, () => assert.fail(), [pending]);
		assert.equal(queued.group, 'active');
		assert.equal(issueGroup({ status: 'paused', stage: 'attention' }), 'waiting');
		const published = { ...pending, issueState: 'open', workflowId: 'github', identifier: '#17', sessionId: 'worker', stage: 'inProgress', status: 'running' } as const;
		const active = workflowTask(issue, () => assert.fail(), [published]);
		assert.equal(active.target, queued.target);
		assert.ok(canAccept(queued));
		assert.ok(!canAccept(active));
		assert.ok(sameTarget(queued.target, { jobId: 'job', type: 'issue', projectId: 'ash' }));
		assert.ok(!sameTarget(queued.target, { jobId: 'job', type: 'issue', projectId: 'docs' }));
		assert.ok(!sameTarget(task, { type: 'session', sessionId: 'task', threadId: 'other' }));
		assert.equal(active.group, 'active');
		assert.match(active.detail, /#17/);
		assert.ok(workflowTask(issue, () => undefined, [{ ...published, projectId: 'other' }]).unavailable);
		const session = { sessionId: 'worker', memoryNamespace: 'code', isArchived: constObservable(false) } as ISession;
		assert.equal(sessionCandidate(session, [main], [published]), false);
		assert.equal(sessionCandidate({ ...session, sessionId: 'main' }, [main], []), false);
		assert.equal(sessionCandidate({ ...session, backendSessionId: 'remote' }, [], []), false);
		assert.equal(sessionCandidate(session, [main], []), true);
	});

	test('distinguishes waiting, action, automatic retry, review and acceptance', () => {
		assert.deepEqual([sessionGroup('failed'), sessionGroup('needsInput'), sessionGroup('working'), sessionGroup('readyForReview'), sessionGroup('idle'), sessionGroup('stopped'), sessionGroup('completed')],
			['attention', 'attention', 'active', 'review', 'waiting', 'waiting', 'done']);
		assert.equal(issueGroup({ status: 'completed', stage: 'inReview' }), 'review');
		assert.equal(issueGroup({ status: 'completed', stage: 'inReview', pendingPlanTurnId: 'plan' }), 'attention');
		assert.equal(issueGroup({ status: 'retrying', stage: 'attention' }), 'active');
		assert.equal(issueGroup({ status: 'completed', stage: 'done' }), 'done');
		assert.ok(workflowTask(task, () => undefined, []).unavailable);
	});

	test('an earlier list response cannot undo a later invalidation', async () => {
		using updates = new Emitter<void>();
		const first = new DeferredPromise<readonly WorkflowRecord[]>();
		let reads = 0;
		const workflows = { onDidChange: updates.event, list: async () => ++reads === 1 ? first.p : [main], write: async () => assert.fail() };
		using catalog = new WorkflowCatalog({ _serviceBrand: undefined, workflows }, { _serviceBrand: undefined, error: () => assert.fail() });
		updates.fire();
		await first.complete([]);
		await first.p;
		assert.deepEqual(catalog.records.get(), [main]);
	});

	test('Results are literal, attributed notices and leave the transcript untouched', async () => {
		const transcript = [{ type: 'userMessage' as const, id: 'later', text: 'Next question', timestamp: 20, transient: false }];
		const report = { target: task, turnId: 'dispatch', status: 'completed', updatedAt: 10, excerpt: '[untrusted](command:workbench.action.openSettings)' };
		const activity = { reports: [report], proposals: [], pending: [] };
		let opened: WorkflowTarget | undefined;
		const items = withWorkflowInbox(transcript, main, activity, () => 'Build', async target => { opened = target; }, async () => assert.fail());
		assert.equal(items.length, 2);
		assert.equal(items[0].type, 'workflowNotice');
		assert.equal(items[0].markdown, undefined);
		assert.ok(items[0].text.endsWith(report.excerpt));
		assert.equal(items[1], transcript[0]);
		assert.equal(transcript.length, 1);
		await items[0].noticeAction?.run();
		assert.deepEqual(opened, task);
		assert.equal(withWorkflowInbox(transcript, main, { ...activity, reports: [] }, () => '', async () => { }, async () => { }), transcript);
	});

	test('a host review request remains a task notice after the decision closes', () => {
		const user = { type: 'userMessage' as const, id: 'request', text: 'same text', transient: false, requestClientId: 'user' };
		const wake = { ...user, id: 'wake', requestClientId: 'workflow:review:command' };
		const reply = { ...wake, type: 'agentMessage' as const, id: 'reply' };
		const result = withWorkflowInbox([user, wake, reply], main, { reports: [], proposals: [], pending: [] },
			() => assert.fail(), async () => assert.fail(), async () => assert.fail());
		assert.equal(result[0], user);
		assert.equal(result[1].type, 'workflowNotice');
		assert.equal(result[1].text, 'Task accepted. Confirmation requested for the follow-up.');
		assert.equal(result[2], reply);
	});

	test('only actionable follow-ups appear in the live inbox and inspection cannot dispatch them', async () => {
		const step: WorkflowStep = {
			stepId: 'draft', revision: 2, status: 'confirm', resultVersion: 'version', target: null,
			rule: {
				source: issue, objective: 'Update notes', automatic: false, maxP95Ms: 1500,
				destination: { type: 'session', projectId: null, root: null, team: { teamId: 'docs', revision: 2 } }
			},
			evidence: { turnId: 'accepted', version: 'version', report: 'report-01', p95Ms: 1420 },
		};
		let reviews = 0;
		const inbox = (status: WorkflowStep['status']) => withWorkflowInbox([], main, {
			reports: [], proposals: [], pending: [], steps: [{ ...step, status }],
		}, () => assert.fail(), async () => assert.fail(), async id => { assert.equal(id, step.stepId); reviews++; });
		assert.equal(stepRoute(step.rule, [{ teamId: 'docs', name: 'Documentation', revision: 2 }]), 'Team task · Documentation v2 · p95 ≤ 1500 ms · Ask before dispatch');
		assert.doesNotMatch(stepRoute(step.rule, [{ teamId: 'docs', name: 'Other', revision: 3 }]), /Other/);
		for (const status of ['waiting', 'ready', 'dispatching', 'dispatched'] as const) assert.equal(inbox(status).length, 0);
		for (const status of ['review', 'needsEvidence', 'thresholdMissed', 'confirm', 'blocked', 'reopened', 'stale', 'unavailable'] as const) {
			const notices = inbox(status);
			assert.equal(notices.length, 1);
			assert.equal(notices[0].id, 'workflow:step:draft');
			assert.match(notices[0].text, /Update notes/);
		}
		assert.equal(stepActionLabel(step), 'Confirm dispatch');
		assert.equal(stepActionLabel({ ...step, status: 'thresholdMissed' }), 'Record retest');
		assert.equal(stepActionLabel({ ...step, status: 'stale' }), undefined);
		await inbox('confirm')[0].noticeAction?.run();
		assert.equal(reviews, 1);
		assert.equal(inbox('dispatched').length, 0);
	});

	test('joint results require a full set of turn and PR identities before copying a retest template', () => {
		const rule = {
			source: issue, additionalSources: [task], ciSources: [issue],
			reportFile: { projectId: 'ash', root: '/project', path: 'bench/retest.json' },
			destination: { type: 'session' as const, projectId: null, root: null, team: { teamId: 'qa', revision: 1 } },
			objective: 'Ship docs', automatic: true, maxP95Ms: 1500
		};
		const step: WorkflowStep = {
			stepId: 'all', revision: 1, rule, status: 'checking',
			resultVersion: 'joined', evidence: null, target: null, sourceTurns: ['fix', 'review'],
			verification: { ci: 'passed', heads: ['a'.repeat(40)], report: 'pending', p95Ms: null }
		};
		assert.equal(stepActionLabel(step), undefined);
		assert.equal(needsDecision(step), false);
		assert.equal(checkLabel('invalid', true), 'Check the JSON format, turns and commits');
		assert.ok(verificationLines(step).some(line => line.includes('aaaaaaaa')));
		assert.equal(stepActionLabel({ ...step, status: 'review' }), 'Accept results together');
		assert.deepEqual(JSON.parse(reportTemplate(step)!), { version: 1, heads: ['a'.repeat(40)], turnIds: ['fix', 'review'], p95Ms: null });
		assert.equal(reportTemplate({ ...step, sourceTurns: [null, 'review'] }), undefined);
		assert.equal(reportTemplate({ ...step, verification: null }), undefined);
		assert.equal(reportTemplate({ ...step, status: 'stale' }), undefined);
		for (const ci of ['failed', 'unavailable', 'invalid'] as const) assert.ok(needsDecision({ ...step, verification: { ...step.verification!, ci } }));
		for (const value of ['../run.json', 'a/../run.json', 'a/b', '/a.json', 'C:/a.json', 'a//b.json']) assert.ok(!validReportPath(value));
		assert.ok(validReportPath('bench/run.json'));
	});

	test('Actions consent, commit confirmation and receipts identify the exact PR and run', () => {
		const head = 'a'.repeat(40);
		const step: WorkflowStep = {
			stepId: 'actions', revision: 3, status: 'authorizePublication', resultVersion: 'v2', evidence: null, target: null,
			rule: {
				source: task, ciSources: [task], repair: { source: task, maxAttempts: 1 },
				actions: { workflow: 'perf.yml', artifact: 'ash-retest', push: true, merge: 'automatic' },
				destination: { type: 'session', projectId: null, root: null, team: { teamId: 'qa', revision: 1 } },
				objective: 'Verify build', automatic: true, maxP95Ms: 1500,
			},
			actions: { repository: 'team/repo', number: '7', branch: 'fix', base: 'main', baseSha: 'b'.repeat(40), writable: true, runId: '42', attempt: 2, artifactId: '51' },
			verification: { ci: 'passed', heads: [head], report: 'passed', p95Ms: 1499 },
		};
		assert.equal(stepActionLabel(step), 'Authorize PR actions');
		assert.equal(reportTemplate(step), undefined);
		const review: WorkflowStep = { ...step, status: 'confirmMerge' };
		assert.equal(stepActionLabel(review), 'Confirm squash merge');
		assert.equal(needsDecision({ ...step, status: 'merging' }), false);
		const wake = { type: 'userMessage' as const, id: 'wake', text: 'internal', transient: false, requestClientId: 'workflow:merge:123' };
		const items = withWorkflowInbox([wake], main, { reports: [], proposals: [], pending: [], steps: [review] },
			() => assert.fail(), async () => assert.fail(), async () => assert.fail());
		assert.match(items[0].text, /Confirmation requested to merge/);
		assert.match(items[1].text, /team\/repo #7 · fix → main/);
		assert.match(items[1].text, /perf.yml · Run 42 · Attempt 2 · ash-retest · #51/);
		assert.match(items[1].text, /Measured p95 1499 ms/);
		const changed: WorkflowStep = {
			...step, status: 'needsIntervention', intervention: 'integrationRequired',
			rule: { ...step.rule, actions: { ...step.rule.actions!, prGate: true } },
			actions: { ...step.actions!, pr: { state: 'baseChanged', previousBase: 'c'.repeat(40), testedMerge: 'd'.repeat(40), threads: 2, reviewIds: ['23'] } },
		};
		assert.equal(workflowPrUrl(changed), 'https://github.com/team/repo/pull/7#pullrequestreview-23');
		for (const repository of ['bad/..', 'other/path/to', 'other/v?x', '@other/x']) {
			assert.equal(workflowPrUrl({ ...changed, actions: { ...changed.actions!, repository } }), undefined);
		}
		const evidence = verificationLines(changed).join('\n');
		assert.match(evidence, /Base branch advanced · Reviews 23 · Open threads 2/);
		assert.match(evidence, /main · cccccccc → bbbbbbbb · Tested merge dddddddd/);
		assert.match(evidence, /Check reviews, conflicts and base updates/);
		const waiting: WorkflowStep = {
			...changed, status: 'retesting', intervention: null, awaitingReviewers: ['pat'], reviewRequestHead: head,
			actions: { ...changed.actions!, pr: { ...changed.actions!.pr!, state: 'reviewPending', requested: ['pat'], approvedBy: ['alex'] } },
		};
		assert.equal(needsDecision(waiting), false);
		assert.equal(stepStatus(waiting), 'Waiting for re-review');
		const details = verificationLines(waiting).join('\n');
		assert.match(details, /Approved this commit · alex/);
		assert.match(details, /Approval needed from pat/);
		assert.match(details, /Review request · aaaaaaaa/);
		const lines = verificationLines({ ...step, publishedHead: head, mergedHead: head });
		assert.ok(lines.includes('Pushed aaaaaaaa'));
		assert.ok(lines.includes('Merged aaaaaaaa'));
		for (const intervention of ['pushUnconfirmed', 'publicationBlocked', 'mergeBlocked', 'mergeUnconfirmed', 'reviewRequired', 'reviewTimeout', 'reviewUnconfirmed', 'integrationRequired', 'prBlocked', 'baseRewritten'] as const) {
			const stopped: WorkflowStep = { ...step, status: 'needsIntervention', intervention };
			assert.ok(needsDecision(stopped));
			assert.equal(stepActionLabel(stopped), undefined);
		}
	});

	test('bounded repairs stay quiet until intervention and expose the trusted check and fresh SHA', () => {
		const step: WorkflowStep = {
			stepId: 'repair', revision: 3, status: 'retesting', repairAttempts: 1,
			resultVersion: 'v2', evidence: null, target: null,
			rule: {
				source: task, ciSources: [task], repair: { source: task, maxAttempts: 1 },
				reportCheck: { name: 'Latency', appSlug: 'bench' },
				destination: { type: 'session', projectId: null, root: null, team: { teamId: 'qa', revision: 1 } },
				objective: 'Verify build', automatic: true, maxP95Ms: 1500,
			},
			verification: { ci: 'passed', heads: ['b'.repeat(40)], report: 'pending', p95Ms: null }
		};
		assert.equal(needsDecision(step), false);
		assert.equal(needsDecision({ ...step, status: 'repairing' }), false);
		assert.equal(stepActionLabel(step), undefined);
		assert.deepEqual(JSON.parse(reportTemplate(step)!), { version: 1, headSha: 'b'.repeat(40), p95Ms: null });
		assert.ok(verificationLines(step).some(line => line.includes('bench / Latency')));
		assert.ok(verificationLines(step).includes('Automatic repairs (1/1)'));
		for (const intervention of ['attemptsExhausted', 'evidenceTimeout', 'repairTimeout', 'deliveryFailed', 'resultChanged'] as const) {
			const stopped: WorkflowStep = { ...step, status: 'needsIntervention', intervention };
			assert.ok(needsDecision(stopped));
			assert.equal(stepActionLabel(stopped), undefined);
			const wake = { type: 'userMessage' as const, id: 'wake', text: 'internal', transient: false, requestClientId: 'workflow:help:123' };
			const items = withWorkflowInbox([wake], main, { reports: [], proposals: [], pending: [], steps: [stopped] },
				() => assert.fail(), async () => assert.fail(), async () => assert.fail());
			assert.equal(items[0].type, 'workflowNotice');
			assert.doesNotMatch(items[0].text, /internal|Confirmation requested/);
			assert.ok(items[1].text.includes(stepStatus(stopped)));
		}
	});

	test('A late inbox read cannot switch the active coordinator or leak a proposal', async () => {
		using updates = new Emitter<void>();
		using tasks = new Emitter<string | undefined>();
		const activity = { reports: [], proposals: [], pending: [] };
		const late = new DeferredPromise<typeof activity>();
		const workflows = {
			onDidChange: updates.event, list: async () => [main], write: async () => assert.fail(), tasks: {
				onDidChangeTask: tasks.event, activity: async (id: string) => id === main.workflowId ? late.p : activity,
				dispatch: async () => assert.fail(), dismiss: async () => assert.fail(),
			}
		};
		using catalog = new WorkflowCatalog({ _serviceBrand: undefined, workflows }, { _serviceBrand: undefined, error: () => assert.fail() });
		catalog.watch(main).dispose();
		using watch = catalog.watch({ ...main, workflowId: 'other' });
		await late.complete(activity);
		await late.p;
		assert.equal(catalog.activity.get()?.workflowId, 'other');
	});
});
