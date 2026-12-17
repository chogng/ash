import { localize } from '../../../../../nls.js';
import type { IAutomationDescriptor, IAutomationRun } from '../../../../../workbench/services/automation/common/automation.js';
import type { AutomationCatalogueState } from '../../../../../workbench/services/automation/common/automationService.js';

export type AutomationPlanStatus = 'enabled' | 'disabled' | 'running' | 'completed' | 'failed';

export function automationPlanStatus(plan: IAutomationDescriptor, runs: readonly IAutomationRun[]): AutomationPlanStatus {
	// Manual and recurring runs can be active even when there is no next deadline.
	if (runs.some(run => run.automationId === plan.id && run.status === 'running')) return 'running';
	if (!plan.enabled) return 'disabled';
	const { schedule } = plan;
	if ('range' in schedule && schedule.range?.endsOn && plan.nextRunAt === null) return 'completed';
	if (schedule.type !== 'once' || plan.nextRunAt !== null) return 'enabled';
	// History is newest first. Include retries after the deadline, never early manual runs or older revisions.
	const latest = runs.find(run => run.automationId === plan.id && run.revision === plan.revision && run.scheduledAt >= schedule.at);
	switch (latest?.status) {
		case 'completed':
		case 'failed': return latest.status;
		default: return 'enabled';
	}
}

export function getAutomationCatalogueMessage(state: AutomationCatalogueState): string {
	switch (state) {
		case 'loading': return localize('scheduled.loading', 'Loading scheduled tasks…');
		case 'error': return localize('scheduled.loadFailed', 'Could not load scheduled tasks.');
		case 'unavailable': return localize('automations.unavailable', 'The execution host is unavailable. Saved results may be out of date.');
		case 'ready': return '';
	}
}
