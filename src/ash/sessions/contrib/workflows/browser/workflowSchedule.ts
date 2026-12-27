import { localize } from '../../../../nls.js';
import type { WorkflowDestination } from '../../../../platform/workflows/common/workflowService.js';

export const workflowIssueOptions = [
	{ label: localize('workflow.devQueue', 'Development · Queue'), template: 'development', mode: 'queue' },
	{ label: localize('workflow.devBacklog', 'Development · Backlog'), template: 'development', mode: 'backlog' },
	{ label: localize('workflow.maintenanceQueue', 'Maintenance · Queue'), template: 'maintenance', mode: 'queue' },
	{ label: localize('workflow.maintenanceBacklog', 'Maintenance · Backlog'), template: 'maintenance', mode: 'backlog' },
] as const;

export function workflowScheduleLabel(destination: WorkflowDestination | null): string {
	if (!destination) return localize('workflow.wake', 'Wake main conversation');
	if (destination.type === 'issue') {
		const option = workflowIssueOptions.find(item => item.mode === destination.mode && item.template === destination.template);
		return [localize('workflow.issue', 'Local Symphony issue'), option?.label].filter(Boolean).join(' · ');
	}
	return localize('workflow.team', 'Team task');
}
