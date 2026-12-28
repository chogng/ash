import { Separator, type IAction } from '../../../../../base/common/actions.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import type { IAutomationDialogService } from '../../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import type { IAutomationDescriptor } from '../../../../../workbench/services/automation/common/automation.js';
import type { IAutomationService } from '../../../../../workbench/services/automation/common/automationService.js';

// Run notifications already use the unadorned provider-scoped run ID as the view state.
const prefix = 'scheduled:';

export function scheduledTaskState(id: string): string {
	return prefix + id;
}

export function scheduledTaskId(state: string): string | undefined {
	return state.startsWith(prefix) ? state.slice(prefix.length) : undefined;
}

/** Recents, task cards and title bar actions all operate on the same provider record. */
export function scheduledTaskMenu(plan: IAutomationDescriptor, automations: IAutomationService, dialogs: IAutomationDialogService, options: {
	readonly pending: ReadonlySet<string>;
	readonly rename?: () => void;
	perform(key: string, operation: () => Promise<unknown>): void;
	onDeleted(id: string): void;
}): IAction[] {
	const { id } = plan;
	const idle = !options.pending.has(id);
	const canUpdate = idle && automations.canUpdateAutomation(id);
	const remove: IAction = {
		id: 'scheduled.delete', label: localize('automations.delete', 'Delete'), tooltip: '', icon: Lxicon.trash, destructive: true,
		enabled: idle && automations.canDeleteAutomation(id),
		run: () => {
			if (!automations.canDeleteAutomation(id)) return;
			options.perform(id, async () => {
				await automations.deleteAutomation(id);
				options.onDeleted(id);
			});
		},
	};
	if (options.rename) {
		return [
			{ id: 'scheduled.rename', label: localize('sessions.list.rename', 'Rename'), tooltip: '', enabled: canUpdate, run: options.rename },
			remove,
		];
	}
	const toggle: IAction = {
		id: 'scheduled.toggle', label: plan.enabled ? localize('automations.disable', 'Disable') : localize('automations.enable', 'Enable'),
		tooltip: '', enabled: canUpdate, icon: plan.enabled ? Lxicon.clockPause : Lxicon.clockface,
		run: () => {
			if (automations.canUpdateAutomation(id)) options.perform(id, () => automations.updateAutomation(id, { enabled: !plan.enabled }));
		},
	};
	if (plan.kind) return [toggle];
	const edit = (duplicate: boolean) => {
		const current = automations.getAutomation(id);
		if (!current || current.kind) return;
		if (duplicate) {
			options.perform('duplicate:' + id, () => dialogs.showAutomationDialog({
				initialValues: {
					name: localize('automations.copyName', '{0} copy', current.name), description: current.description, prompt: current.prompt,
					target: current.target, schedule: current.schedule, enabled: false,
				},
			}));
		} else {
			options.perform('edit:' + id, () => dialogs.showAutomationDialog({ existing: current }));
		}
	};
	return Separator.join([toggle], [
		{
			id: 'scheduled.edit', label: localize('scheduled.editAction', 'Edit'), tooltip: '', icon: Lxicon.edit,
			enabled: canUpdate && !options.pending.has('edit:' + id), run: () => edit(false),
		},
		{
			id: 'scheduled.duplicate', label: localize('automations.duplicate', 'Duplicate'), tooltip: '', icon: Lxicon.copyLarge,
			enabled: idle && automations.canCreateAutomation(plan.target.providerId) && !options.pending.has('duplicate:' + id),
			run: () => edit(true),
		},
		remove,
	]);
}
