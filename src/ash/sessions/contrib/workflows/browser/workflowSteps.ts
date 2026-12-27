import { localize } from '../../../../nls.js';
import type { WorkflowCheckState, WorkflowStep, WorkflowStepRule } from '../../../../platform/workflows/common/workflowService.js';
import type { Team } from '../../../../workbench/services/teams/common/team.js';
import { workflowScheduleLabel } from './workflowSchedule.js';

export function stepStatus(step: WorkflowStep): string {
	switch (step.status) {
		case 'authorizePublication': return localize('workflow.needsWrites', 'Review the PR and branch permissions');
		case 'confirmMerge': return localize('workflow.needsMerge', 'Awaiting confirmation to squash merge');
		case 'merging': return localize('workflow.merging', 'Merging the verified commit');
		case 'repairing': return localize('workflow.repairing', 'Waiting for the upstream repair');
		case 'retesting': return step.reviewRequestHead && step.awaitingReviewers?.length ? localize('workflow.prAgain', 'Waiting for re-review') : localize('workflow.retesting', 'Waiting for fresh verification');
		case 'needsIntervention':
			switch (step.intervention) {
				case 'reviewUnconfirmed': return localize('workflow.reviewUnknown', 'Review request not confirmed. Check GitHub before requesting it manually.');
				case 'reviewTimeout': return localize('workflow.reviewExpired', 'Review pending for 24 hours. Check the PR and follow up with the reviewers.');
				case 'reviewRequired': return localize('workflow.reviewNeeded', 'Review the requested changes and open threads. Recheck after the reviewer responds.');
				case 'integrationRequired': return localize('workflow.integrateNeeded', 'Update the PR branch and verify the new commit before continuing.');
				case 'prBlocked': return localize('workflow.prStopped', 'Check the PR status and branch rules on GitHub, then recheck.');
				case 'baseRewritten': return localize('workflow.baseStopped', 'Base history was rewritten. Review the new base and set up a new follow-up.');
				case 'publicationBlocked': return localize('workflow.writeBlocked', 'Check the attached PR, origin and clean local branch before setting up a new follow-up.');
				case 'pushUnconfirmed': return localize('workflow.pushUnknown', 'Push not confirmed. Check the remote branch before continuing.');
				case 'mergeUnconfirmed': return localize('workflow.mergeUnknown', 'Merge not confirmed. Check the PR on GitHub before continuing.');
				case 'mergeBlocked': return localize('workflow.mergeBlocked', 'Check branch protection, reviews, other merge rules and squash availability.');
				case 'attemptsExhausted': return !step.rule.repair ? localize('workflow.noRepair', 'Verification failed. Review the PR and retest.') : localize('workflow.exhausted', 'Repair limit reached. Review the failure before continuing.');
				case 'evidenceTimeout': return localize('workflow.verifyTimeout', 'Verification timed out. Check the report or GitHub connection.');
				case 'repairTimeout': return localize('workflow.repairTimeout', 'Repair timed out. Review the upstream task.');
				case 'resultChanged': return localize('workflow.repairChanged', 'The result or verification changed. Review the task and set up a new follow-up.');
				default: return localize('workflow.repairFailed', 'Automatic repair stopped. Check the upstream task.');
			}
		case 'checking': return localize('workflow.waitChecks', 'Waiting for verification');
		case 'waiting': return step.rule.additionalSources?.length ? localize('workflow.waitAll', 'Waiting for all results') : step.rule.source.type === 'issue' ? localize('workflow.waitIssue', 'Awaiting acceptance in Symphony') : localize('workflow.waitResult', 'Waiting for a result');
		case 'review': return localize('workflow.acceptRequired', 'Result ready for acceptance');
		case 'needsEvidence': return localize('workflow.retestNeeded', 'Retest report required');
		case 'thresholdMissed': return localize('workflow.missed', 'Retest above the limit');
		case 'confirm': return localize('workflow.awaitDispatch', 'Awaiting dispatch confirmation');
		case 'ready': return step.rule.actions && step.rule.actions.merge !== 'never' && !step.mergedHead ? localize('workflow.mergeChecks', 'Checking merge requirements') : localize('workflow.stepReady', 'Ready to dispatch');
		case 'dispatching': return localize('workflow.dispatching', 'Dispatching');
		case 'blocked': return localize('workflow.stepBlocked', 'Dispatch failed. Check the team, project and folder.');
		case 'dispatched': return localize('workflow.stepSent', 'Dispatched');
		case 'reopened': return localize('workflow.reopened', 'Source changed. Review the task already dispatched.');
		case 'stale': return localize('workflow.stale', 'Result or link changed. Set up a new follow-up.');
		case 'unavailable': return localize('workflow.sourceMissing', 'Source unavailable');
	}
}

export function stepPolicy(automatic: boolean): string {
	return automatic ? localize('workflow.autoStep', 'Dispatch automatically') : localize('workflow.askStep', 'Ask before dispatch');
}

export function stepRoute(rule: WorkflowStepRule, teams: readonly Pick<Team, 'teamId' | 'revision' | 'name'>[]): string {
	const dest = rule.destination;
	const team = dest.type === 'session' ? dest.team : null;
	const name = team && teams.find(t => t.teamId === team.teamId && t.revision === team.revision)?.name;
	return [workflowScheduleLabel(dest), team && localize('workflow.teamVersion', '{0} v{1}', name ?? team.teamId, team.revision),
	rule.maxP95Ms !== null && localize('workflow.limit', 'p95 ≤ {0} ms', rule.maxP95Ms), stepPolicy(rule.automatic)].filter(Boolean).join(' · ');
}

export function stepActionLabel(step: WorkflowStep): string | undefined {
	switch (step.status) {
		case 'authorizePublication': return localize('workflow.allowWrites', 'Authorize PR actions');
		case 'confirmMerge': return localize('workflow.confirmMerge', 'Confirm squash merge');
		case 'review': return step.rule.additionalSources?.length ? localize('workflow.acceptAll', 'Accept results together') : localize('workflow.accept', 'Accept result');
		case 'needsEvidence':
		case 'thresholdMissed': return localize('workflow.record', 'Record retest');
		case 'confirm': return localize('workflow.askDispatch', 'Confirm dispatch');
		case 'blocked': return localize('workflow.resume', 'Retry');
		default: return undefined;
	}
}

export function needsDecision(step: WorkflowStep): boolean {
	return !!stepActionLabel(step) || step.status === 'needsIntervention' || (!step.rule.repair && step.status === 'checking' && [step.verification?.ci, step.verification?.report].some(state => state && state !== 'passed' && state !== 'pending')) || ['reopened', 'stale', 'unavailable'].includes(step.status);
}

export function checkLabel(state: WorkflowCheckState | null | undefined, report: boolean): string {
	switch (state) {
		case 'passed': return localize('workflow.passed', 'Passed');
		case 'failed': return report ? localize('workflow.missed', 'Retest above the limit') : localize('workflow.ciFailed', 'Checks failed');
		case 'changed': return localize('workflow.ciChanged', 'The pull request, account or commit changed');
		case 'invalid': return report ? localize('workflow.badReport', 'Check the JSON format, turns and commits') : localize('workflow.badPr', 'Link one open pull request to each selected task');
		case 'unavailable': return report ? localize('workflow.cannotRead', 'Cannot read this file') : localize('workflow.ciOffline', 'Cannot read GitHub checks');
		default: return report ? localize('workflow.pendingReport', 'Waiting for a report') : localize('workflow.ciPending', 'Waiting for checks');
	}
}

export function reportTemplate(step: WorkflowStep): string | undefined {
	const turns = step.sourceTurns;
	const heads = step.verification?.heads ?? [];
	if (step.rule.reportCheck && heads.length === 1 && ['checking', 'retesting', 'needsIntervention'].includes(step.status)) {
		return JSON.stringify({ version: 1, headSha: heads[0], p95Ms: null }, undefined, 2);
	}
	if (!step.rule.reportFile || !turns || turns.length !== 1 + (step.rule.additionalSources?.length ?? 0)
		|| turns.some(id => !id) || heads.length !== (step.rule.ciSources?.length ?? 0)
		|| ['stale', 'reopened', 'dispatched'].includes(step.status)) return undefined;
	return JSON.stringify({ version: 1, turnIds: turns, heads, p95Ms: null }, undefined, 2);
}

export function publicationPolicy(actions: NonNullable<WorkflowStepRule['actions']>): string {
	return [actions.prGate && localize('workflow.checkPr', 'Check reviews, conflicts and base updates'), actions.requestReview && localize('workflow.autoReview', 'Ask the original reviewers to review again'), actions.push && localize('workflow.autoPush', 'Push one repair commit to the PR branch'),
	actions.merge === 'automatic' ? localize('workflow.autoMergeHint', 'Squash merge automatically with approval on this commit. Otherwise ask for confirmation.') :
		actions.merge === 'confirm' ? localize('workflow.askMerge', 'Confirm squash merge in the main conversation') : localize('workflow.noMerge', 'Leave the pull request open')].filter(Boolean).join(' · ');
}

export function workflowPrUrl(step: WorkflowStep): string | undefined {
	const a = step.actions;
	if (!a?.pr || !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(a.repository) || /\/\.{1,2}$/.test(a.repository) || !/^[1-9][0-9]*$/.test(a.number)) return undefined;
	const reviewId = a.pr.reviewIds.length === 1 ? a.pr.reviewIds[0] : undefined;
	const anchor = reviewId && /^[1-9][0-9]*$/.test(reviewId) ? '#pullrequestreview-' + reviewId : '';
	return 'https://github.com/' + a.repository + '/pull/' + a.number + anchor;
}

function prLabel(state: NonNullable<NonNullable<WorkflowStep['actions']>['pr']>['state']): string {
	switch (state) {
		case 'ready': return localize('workflow.prReady', 'No review or merge blockers');
		case 'pending': return localize('workflow.prWaiting', 'Waiting for CI and merge status');
		case 'changesRequested': return localize('workflow.prChanges', 'Changes requested on this commit');
		case 'conflict': return localize('workflow.prConflict', 'Merge conflict');
		case 'behind': return localize('workflow.prBehind', 'PR branch is behind the base');
		case 'baseChanged': return localize('workflow.prMoved', 'Base branch advanced');
		case 'reviewPending': return localize('workflow.prPending', 'Waiting for requested reviews');
		case 'awaitingReview': return localize('workflow.prAgain', 'Waiting for re-review');
		case 'reviewThreads': return localize('workflow.prThreads', 'Unresolved review threads');
		case 'draft': return localize('workflow.prDraft', 'Draft pull request');
		case 'blocked': return localize('workflow.prBlocked', 'PR cannot proceed');
		case 'baseRewritten': return localize('workflow.prRewrite', 'Base history was rewritten');
		case 'unavailable': return localize('workflow.prOffline', 'PR status unavailable');
	}
}

export function verificationLines(step: WorkflowStep): string[] {
	const { rule, verification } = step;
	const lines: string[] = [];
	if (rule.ciSources?.length) lines.push(['GitHub CI', checkLabel(verification?.ci, false), ...(verification?.heads ?? []).map(head => head.slice(0, 8))].join(' · '));
	if (rule.actions) {
		const a = step.actions;
		if (a) lines.push([a.repository + ' #' + a.number, a.branch + ' → ' + a.base].join(' · '));
		if (a?.pr) {
			const pr = a.pr;
			lines.push([prLabel(pr.state), pr.reviewIds.length && localize('workflow.prIds', 'Reviews {0}', pr.reviewIds.join(', ')),
			pr.threads && localize('workflow.prOpen', 'Open threads {0}', pr.threads)].filter(Boolean).join(' · '));
			if (pr.changesBy?.length) lines.push(localize('workflow.changesBy', 'Changes requested by {0}', pr.changesBy.join(', ')));
			if (pr.requested?.length) lines.push(localize('workflow.pendingNames', 'Requested on GitHub · {0}', pr.requested.join(', ')));
			if (pr.approvedBy?.length) lines.push(localize('workflow.approvedBy', 'Approved this commit · {0}', pr.approvedBy.join(', ')));
			if (step.reviewRequestHead) lines.push(localize('workflow.reviewHead', 'Review request · {0}', step.reviewRequestHead.slice(0, 8)));
			if (step.awaitingReviewers?.length && step.status !== 'repairing') lines.push(localize('workflow.waitingFor', 'Approval needed from {0}', step.awaitingReviewers.join(', ')));
			lines.push([a.base, [pr.previousBase?.slice(0, 8), a.baseSha.slice(0, 8)].filter(Boolean).join(' → '),
			pr.testedMerge && localize('workflow.testedMerge', 'Tested merge {0}', pr.testedMerge.slice(0, 8))].filter(Boolean).join(' · '));
		}
		lines.push([rule.actions.workflow, a?.runId && localize('workflow.runAttempt', 'Run {0} · Attempt {1}', a.runId, a.attempt),
		rule.actions.artifact, a?.artifactId && '#' + a.artifactId].filter(Boolean).join(' · '));
		lines.push(publicationPolicy(rule.actions));
		if (step.publishedHead) lines.push(localize('workflow.pushed', 'Pushed {0}', step.publishedHead.slice(0, 8)));
		if (step.mergedHead) lines.push(localize('workflow.merged', 'Merged {0}', step.mergedHead.slice(0, 8)));
	}
	const report = rule.actions?.workflow === 'blocking-ci.yml' && rule.actions.artifact === 'ash-workflow-retest' ? 'workflow/list · retest.json' : rule.actions ? 'retest.json' : rule.reportFile?.path ?? (rule.reportCheck && [rule.reportCheck.appSlug, rule.reportCheck.name].join(' / '));
	if (report) {
		const value = verification?.p95Ms;
		const file = value === undefined || value === null ? report : localize('workflow.observed', 'Measured p95 {0} ms · {1}', value, report);
		const state = rule.actions && verification?.report === 'invalid' ? localize('workflow.invalidActions', 'Check the artifact, digest, run attempt and commit')
			: rule.actions && verification?.report === 'failed' && value == null ? localize('workflow.runFailed', 'Retest workflow failed')
				: rule.reportCheck && verification?.report === 'invalid' ? localize('workflow.invalidCheck', 'Check the publisher, JSON summary and commit')
					: (rule.reportCheck || rule.actions) && verification?.report === 'unavailable' ? localize('workflow.offlineCheck', 'Cannot read the GitHub report') : checkLabel(verification?.report, true);
		lines.push([file, state].join(' · '));
	}
	if (rule.repair) lines.push(localize('workflow.repairCount', 'Automatic repairs ({0}/{1})', step.repairAttempts ?? 0, rule.repair.maxAttempts));
	return lines;
}

export function validReportPath(path: string): boolean {
	return path.endsWith('.json') && new TextEncoder().encode(path).length <= 512
		&& path.split('/').every(part => part && part !== '.' && part !== '..' && !/[\\:]/.test(part) && !Array.from(part).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127));
}
