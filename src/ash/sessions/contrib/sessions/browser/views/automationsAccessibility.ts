import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { getActiveElement } from '../../../../../base/browser/dom.js';
import { DisposableStore, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { getNLSLanguage, localize } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Extensions, type IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IAutomationService } from '../../../../../workbench/services/automation/common/automationService.js';
import type { IAutomationRun } from '../../../../../workbench/services/automation/common/automation.js';
import { automationPlanStatus, type AutomationPlanStatus, getAutomationCatalogueMessage } from './automationCataloguePresentation.js';
import { automationRunWithLocalProgress } from './automationRunProgress.js';
import { IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { ISessionProviderScopeService } from '../../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { matchesScheduledScope } from '../../../../../workbench/contrib/sessions/browser/automationsConstants.js';

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Automations,
	defaultValue: true,
	parse: value => {
		if (typeof value !== 'boolean') throw new TypeError(localize('automations.verbosityInvalid', 'Task accessibility verbosity must be a boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('automations.verbosityTitle', 'Scheduled accessibility help'),
		description: localize('automations.verbosityDescription', 'Announce keyboard help when Scheduled controls receive focus.')
	},
});

export function registerAutomationsAccessibility(): IDisposable {
	const registrations = new DisposableStore();
	for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) registrations.add(AccessibleViewRegistry.register({
		type,
		priority: 100,
		name: `sessionsAutomations${type}`,
		when: type === AccessibleViewType.Help ? ContextKeyExpr.or(ContextKeyExpr.has('sessionsAutomationsFocused'), ContextKeyExpr.has('sessionsAutomationDialogFocused')) : ContextKeyExpr.has('sessionsAutomationsFocused'),
		getProvider: accessor => {
			const automations = accessor.get(IAutomationService);
			const chat = accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) === 'chat';
			const container = accessor.get(ILayoutService).activeContainer;
			const chatWidgets = type === AccessibleViewType.View ? accessor.get(IChatWidgetService) : undefined;
			const providerScopes = type === AccessibleViewType.View ? accessor.get(ISessionProviderScopeService) : undefined;
			const focused = getActiveElement(container.ownerDocument) as HTMLElement | undefined;
			return new AccessibleContentProvider(AccessibleViewProviderId.Automations, { type }, () => type === AccessibleViewType.Help
				? localize('scheduled.help', 'Yours lists tasks created in the current mode. Open a task card to see its run history. Search by title, description, instructions, project, or directory. Filter scheduled tasks by status. Use Templates or New task to create a task in the current mode. Tab and Shift+Tab move between controls. More Actions on a task card offers Enable, Disable, Edit, Duplicate, and Delete. Edit includes an optional description. In task details, the breadcrumb menu offers Rename and Delete. Enter saves a new title and Escape cancels. Disable prevents future scheduled runs. Stop run interrupts the current run. Open a run to review its result or return to its session. Closing the window leaves enabled tasks running on their host. Use <keybinding:editor.action.accessibleView> to read tasks and run history.') + ' ' + localize('automations.hostHelp', 'When plans come from multiple hosts, each card identifies its host. Select Run on before choosing a directory or session. Changing hosts clears the previous directory and session. Only sessions from the selected host are offered.')
				+ '\n' + localize('automations.modelHelp', 'New local tasks use the model preference for new chats or Code sessions. Changing the task model leaves that preference unchanged. Models hidden in chat are also available. Open the model picker and search by name, provider or model ID. Down Arrow moves to the results. Enter selects a model.')
				: container.querySelector<HTMLElement>('.ash-automation-details:not([hidden]), .ash-automation-overview:not([hidden]) .ash-automation-templates:not([hidden])')?.innerText ?? [
					getAutomationCatalogueMessage(automations.catalogueState.get()),
					...(automations.historyState?.get() === 'error' ? [localize('automations.historyRefreshFailed', 'Could not load run history. Showing the last available history.')] : []),
					...automations.automations.get().filter(plan => matchesScheduledScope(plan.target, chat)).map(plan => {
						const state = automationPlanStatusLabel(automationPlanStatus(plan, automations.runs.get()));
						const text = plan.description ? `${plan.description}\n${plan.prompt}` : plan.prompt;
						if (plan.target.session.type === 'newChat' || plan.target.session.type === 'workflow') return localize('scheduled.planSummary', '{0} · {1} · {2}', plan.name, state, text);
						const host = automations.availableProviders.get().find(provider => provider.id === plan.target.providerId)?.label ?? localize('automations.hostOffline', 'Host unavailable');
						return localize('automations.planSummary', '{0} · {1} · {2} · {3}', localize('automations.hostedTitle', '{0} · {1}', plan.name, host), state, plan.target.directory, text);
					}),
					...automations.runs.get().filter(run => matchesScheduledScope(run.definition.target, chat)).map(run => {
						const widgets = chatWidgets!.getAllWidgets();
						const scope = widgets.length ? providerScopes!.getScopes().find(scope => scope.providerId === run.providerId) : undefined;
						const display = automationRunWithLocalProgress(run, widgets, scope);
						return `${new Date(display.startedAt ?? display.scheduledAt).toLocaleString(getNLSLanguage())} · ${automationRunStatusLabel(display.status, !!display.workflowTarget)}${display.message ? ` · ${display.message}` : ''}`;
					}),
				].filter(Boolean).join('\n'), () => focused?.focus(), AccessibilityVerbositySettingId.Automations);
		},
	}));
	return registrations;
}

export function automationPlanStatusLabel(status: AutomationPlanStatus): string {
	switch (status) {
		case 'enabled': return localize('automations.enabled', 'Enabled');
		case 'disabled': return localize('automations.disabled', 'Disabled');
		default: return automationRunStatusLabel(status);
	}
}

export function automationRunStatusLabel(status: IAutomationRun['status'], delivered = false): string {
	if (delivered) return localize('workflow.delivered', 'Delivered');
	return {
		pending: localize('automations.runStatus.pending', 'Pending'),
		running: localize('automations.runStatus.running', 'Running'),
		needsInput: localize('automations.runStatus.needsInput', 'Needs input'),
		stopping: localize('automations.runStatus.stopping', 'Stopping'),
		completed: localize('automations.runStatus.completed', 'Completed'),
		failed: localize('automations.runStatus.failed', 'Failed'),
		stopped: localize('automations.runStatus.stopped', 'Stopped'),
		skipped: localize('automations.runStatus.skipped', 'Skipped'),
	}[status];
}
