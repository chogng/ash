import { h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import type { IHoverService } from '../../../../../platform/hover/browser/hoverService.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import type { IAutomationDescriptor } from '../../../../services/automation/common/automation.js';
import type { IAutomationService } from '../../../../services/automation/common/automationService.js';
import { sessionIdentity, threadIdentity } from '../../../../services/sessions/common/session.js';
import { IAutomationDialogService } from '../../../chat/common/automations/automationDialogService.js';
import { IAutomationRunner } from '../../../chat/common/automations/automationRunner.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';

export function scheduledMessages(plans: readonly IAutomationDescriptor[]): Map<string, IAutomationDescriptor[]> {
	const messages = new Map<string, IAutomationDescriptor[]>();
	for (const plan of plans) {
		const { providerId, session } = plan.target;
		if (!plan.enabled || plan.kind || plan.schedule.type !== 'once' || plan.nextRunAt === null || session.type !== 'continue') continue;
		const key = JSON.stringify([sessionIdentity(providerId, session.sessionId, LOCAL_AGENT_HOST_PROVIDER_ID),
			threadIdentity(providerId, session.threadId, LOCAL_AGENT_HOST_PROVIDER_ID)]);
		const group = messages.get(key) ?? [];
		group.push(plan);
		messages.set(key, group);
	}
	for (const group of messages.values()) group.sort((a, b) => a.nextRunAt! - b.nextRunAt!);
	return messages;
}

type Operation = 'edit' | 'send' | 'cancel';

export async function manageScheduledMessage(plan: IAutomationDescriptor, operation: Operation, service: IAutomationService, instantiation: IInstantiationService): Promise<void> {
	const current = service.getAutomation(plan.id);
	const changed = localize('sessions.scheduled.changed', 'The scheduled message has changed. Check the session before trying again.');
	if (!current?.enabled || current.revision !== plan.revision || current.nextRunAt !== plan.nextRunAt || current.nextRunAt === null ||
		current.nextRunAt <= Date.now() || !service.canUpdateAutomation(plan.id)) throw new Error(changed);
	if (operation === 'edit') {
		await instantiation.get(IAutomationDialogService).showAutomationDialog({ existing: current });
		return;
	}
	const runner = operation === 'send' ? instantiation.get(IAutomationRunner) : undefined;
	if (runner && !service.canRunAutomation(plan.id)) throw new Error(changed);
	// A manual run does not consume the host's scheduled occurrence. Retire it before dispatch.
	const result = await service.updateAutomationIfUnchanged(plan.id, { enabled: false }, current);
	if (result.kind === 'conflict') throw new Error(changed);
	if (!runner) return;
	if (service.getAutomation(plan.id)?.revision !== result.automation.revision) throw new Error(changed);
	const dispatch = await runner.runOnce(result.automation).whenDispatched;
	if (dispatch.kind === 'notStarted') {
		// A lost acknowledgement can mean the host already accepted the message.
		if (dispatch.reason === 'targetUnavailable' && current.nextRunAt > Date.now()) {
			const restored = await service.updateAutomationIfUnchanged(plan.id, { enabled: true }, result.automation);
			if (restored.kind === 'updated') throw new Error(localize('sessions.scheduled.restored', 'Could not send now. The original schedule is still active.'));
		}
		throw new Error(localize('sessions.scheduled.failed', 'Sending could not be confirmed. Check the automation history before rescheduling.'));
	}
}

export class SessionScheduledRequestsCard extends Disposable {
	constructor(readonly plans: readonly IAutomationDescriptor[], row: HTMLElement, hoverService: IHoverService, service: IAutomationService, instantiation: IInstantiationService, notifications: INotificationService) {
		super();
		const document = row.ownerDocument;
		const label = localize('sessions.scheduled.title', 'Scheduled messages ({0})', plans.length);
		const indicator = this._register(new Button(row, {
			...defaultButtonStyles, label, ariaLabel: label, iconOnly: true, icon: Lxicon.clockface, size: 'small', presentation: 'secondary',
			onClick: () => hover.show(true),
		}));
		indicator.element.classList.add('ash-session-scheduled-indicator');
		this._register(toDisposable(() => indicator.element.remove()));
		const controls = this._register(new DisposableStore());
		const hover = this._register(hoverService.setupHover({
			target: indicator.element, dialogLabel: label, trapFocus: true, onDidHide: () => controls.clear(),
			content: () => {
				controls.clear();
				const card = h(document, 'section', { className: 'ash-session-scheduled-card' }, h(document, 'strong', {}, label));
				for (const plan of plans) {
					const actions = h(document, 'div', { className: 'ash-session-scheduled-actions' });
					card.append(h(document, 'div', {}, new Date(plan.nextRunAt!).toLocaleString()), h(document, 'div', { className: 'ash-session-scheduled-prompt' }, plan.prompt), actions);
					const action = (operation: Operation, label: string) => {
						const button = controls.add(new Button(actions, {
							...defaultButtonStyles, label, size: 'small', presentation: 'secondary',
							onClick: () => {
								hover.hide();
								void manageScheduledMessage(plan, operation, service, instantiation).catch(error => notifications.error(toErrorMessage(error)));
							},
						}));
						button.enabled = service.canUpdateAutomation(plan.id) && (operation !== 'send' || service.canRunAutomation(plan.id));
					};
					action('edit', localize('sessions.scheduled.edit', 'Edit'));
					action('send', localize('sessions.scheduled.sendNow', 'Send Now'));
					action('cancel', localize('sessions.scheduled.cancel', 'Cancel'));
				}
				return card;
			},
		}));
	}
}
