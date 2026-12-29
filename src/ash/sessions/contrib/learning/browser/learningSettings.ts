import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { LearningAction, LearningActivity, LearningSpace, LearningView } from '../../../../platform/learning/common/learningService.js';
import { IMemoriesService } from '../../../../platform/memories/common/memoriesService.js';
import { OPEN_MEMORIES_COMMAND_ID } from '../../../../workbench/contrib/memories/browser/memorySettings.js';
import { block, heading, type LearningControls, note, outcomesLabel, spaceLabel } from './learningControls.js';

function outcomeLabel(outcome: LearningActivity['outcome']): string {
	switch (outcome) {
		case 'completed': return localize('learning.completed', 'Organized');
		case 'noChanges': return localize('learning.noChanges', 'No changes needed');
		case 'noEvidence': return localize('learning.noEvidence', 'No eligible tasks');
		case 'cancelled': return localize('learning.cancelled', 'Stopped');
		case 'budgetReached': return localize('learning.budgetReached', 'The remaining daily allowance is too small. Resumes tomorrow.');
		case 'retrying': return localize('learning.retrying', 'Interrupted. Ash will retry.');
		case 'failed': return localize('learning.failure', 'Could not complete. Check the model connection and try again.');
		case 'unavailable': return localize('learning.disabled', 'Project or model unavailable');
	}
}

export function queueLabel(count: number): string {
	return count === 1 ? localize('learning.singleTask', '1 task queued') : localize('learning.queue', '{0} tasks queued', count);
}

export function hasActiveLearning(view: LearningView): boolean {
	const { policy } = view;
	return policy.organize || policy.suggestSkills || (policy.maintainMemory && view.memoryReady === true);
}

export function renderLearningSettings(parent: HTMLElement, ui: LearningControls, services: IInstantiationService, view: LearningView, space: LearningSpace, write: (action: LearningAction) => void): void {
	const { policy, metrics, running } = view;
	const enabled = hasActiveLearning(view);
	const panel = block(parent, 'document');
	heading(panel, localize('learning.settings', 'Learning settings'));
	note(panel, localize('learning.notice', 'These settings apply only to the selected mode and project. Background learning sends excerpts of future completed tasks and relevant records to the original model. Calls count toward model usage.'));
	const section = block(panel, 'section');
	ui.toggle(section, localize('learning.recall', 'Use knowledge in conversations'),
		localize('learning.recallHelp', 'Include relevant, current pages as references, including pages connected from other projects.'), policy.recall,
		recall => write({ type: 'configure', policy: { ...policy, recall } }));
	ui.toggle(section, localize('learning.organize', 'Organize knowledge'),
		localize('learning.organizeHelp', 'Draft pages from reusable decisions, connect related ideas and review corrections. Edited pages require approval.'), policy.organize,
		organize => write({ type: 'configure', policy: { ...policy, organize } }));
	const memories = services.getOptional(IMemoriesService);
	const supported = view.memoryReady !== null;
	const ready = view.memoryReady === true;
	ui.toggle(section, localize('learning.memory', 'Update memories'),
		ready ? localize('learning.memoryHelp', 'Keep explicit preferences current. User-written memories are protected.')
			: supported ? localize('learning.memoryBlocked', 'Updates are paused. Memory requires model access, automatic reading and saving for this scope.')
				: localize('learning.noMemory', 'Memory updates require a supported project or Code profile.'),
		policy.maintainMemory, maintainMemory => write({ type: 'configure', policy: { ...policy, maintainMemory } })).enabled = ready || policy.maintainMemory;
	if (supported && space.mode === 'code' && !ready) {
		note(section, localize('learning.codePermission', 'Manage memory permissions for this scope in Code settings.'));
	}
	if (memories && supported && space.mode === 'chat') ui.button(section, localize('learning.memorySettings', 'Manage memory permissions'),
		() => void services.get(ICommandService).executeCommand(OPEN_MEMORIES_COMMAND_ID), 'quiet');
	ui.toggle(section, localize('learning.suggest', 'Suggest and improve skills'),
		localize('learning.suggestHelp', 'Test reusable methods on simulated tasks. Approval is required before a skill is enabled or updated.'), policy.suggestSkills,
		suggestSkills => write({ type: 'configure', policy: { ...policy, suggestSkills } })).enabled = policy.dailyCalls >= 5;
	if (policy.dailyCalls < 5) note(section, localize('learning.skillLimit', 'Skill comparisons need a daily limit of at least five calls.'));

	const scheduler = block(panel, 'section');
	heading(scheduler, localize('learning.schedule', 'Dreaming'));
	note(scheduler, localize('learning.scheduleHelp', 'Ash organizes queued tasks when conversations are idle. It reviews changed knowledge weekly. Manual runs use the same daily allowance.'));
	const limits = block(scheduler);
	const idle = localize('learning.idle', 'Idle time');
	const budget = localize('learning.budget', 'Daily model calls');
	const idleField = block(limits, 'field');
	note(idleField, idle, 'label');
	const values = (choices: number[], current: number) => [...new Set([...choices, current])].sort((a, b) => a - b);
	ui.picker(idleField, idle, values([5, 15, 30, 60, 120], policy.idleMinutes).map(n => ({
		value: String(n), label: localize('learning.minutes', '{0} minutes', n),
	})), String(policy.idleMinutes), value => write({ type: 'configure', policy: { ...policy, idleMinutes: Number(value) } }));
	const budgetField = block(limits, 'field');
	note(budgetField, budget, 'label');
	ui.picker(budgetField, budget, values([5, 8, 12, 20, 50], policy.dailyCalls).map(n => ({
		value: String(n), label: String(n),
	})), String(policy.dailyCalls), value => write({ type: 'configure', policy: { ...policy, dailyCalls: Number(value) } }));
	const run = block(scheduler);
	const button = ui.button(run, running ? localize('learning.stop', 'Stop') : localize('learning.run', 'Organize now'),
		() => write({ type: running ? 'cancel' : 'organize' }), 'primary');
	button.enabled = running || (enabled && view.callsToday < policy.dailyCalls);
	note(run, localize('learning.used', '{0} · Calls today {1} of {2}', queueLabel(view.queued), view.callsToday, policy.dailyCalls));

	const feedback = block(panel, 'section');
	heading(feedback, localize('learning.impact', 'Use and feedback'));
	note(feedback, localize('learning.observed', 'Tasks {0} · Helpful responses {1} · Unhelpful responses {2}', metrics.completed, metrics.up, metrics.down));
	note(feedback, localize('learning.exposure', '{0} retrieved · {1} loaded · {2} cited · {3} applied', metrics.retrieved, metrics.exposures, metrics.citations, metrics.applied));
	note(feedback, outcomesLabel(metrics, metrics.unknown));
	note(feedback, localize('learning.credit', 'Outcomes are estimates. A response rating alone does not rate each reference.'));
	if (metrics.completed || view.activity.length || view.queued || running) {
		ui.button(feedback, localize('learning.clearHistory', 'Clear learning history'), async () => {
			const result = await services.get(IDialogService).confirm({
				message: localize('learning.confirmClear', 'Clear learning history for {0}?', spaceLabel(space, view.projects)),
				detail: localize('learning.clearDetail', 'This stops the current run and removes queued tasks, response feedback, ranking history and activity. Conversations, saved pages, their sources and ratings, memories, skills and today’s usage are kept.'),
				primaryButton: localize('learning.clearHistory', 'Clear learning history'), destructive: true,
			});
			if (result.confirmed && !ui.isDisposed) write({ type: 'clearHistory' });
		}, 'danger');
	}
	const history = block(panel, 'section');
	heading(history, localize('learning.activity', 'Recent activity'));
	if (!view.activity.length) note(history, localize('learning.noActivity', 'No background runs yet.'));
	for (const activity of view.activity) {
		const row = block(history, 'check');
		note(row, outcomeLabel(activity.outcome), 'label');
		note(row, new Date(activity.time).toLocaleString());
		note(row, localize('learning.activityRow', 'Tasks {0} · Pages {1} · Memories {2} · Skills {3} · Calls {4}', activity.turns, activity.pages, activity.memories, activity.skills, activity.calls));
	}
}
