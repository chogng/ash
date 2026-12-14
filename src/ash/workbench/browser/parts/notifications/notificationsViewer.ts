import { defaultButtonStyles, defaultProgressBarStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import '../../../../base/browser/ui/progressbar/progressbar.css';
import '../../../../platform/opener/browser/link.css';
import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { appendIcon, getRegisteredIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { parseLinkedText } from '../../../../base/common/linkedText.js';
import { Separator, type IAction, type IActionRunner } from '../../../../base/common/actions.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { INotificationService, NotificationsFilter, Severity } from '../../../../platform/notification/common/notification.js';
import { getNotificationsPosition, NotificationsPosition, NotificationsSettings, type NotificationItem } from '../../../common/notifications.js';
import { ConfigureNotificationAction, runPrimaryNotificationAction } from './notificationsActions.js';

/** Renders one immutable record for either notification surface. */
export class NotificationTemplateRenderer extends Disposable {
	public readonly domNode: HTMLElement;

	constructor(
		container: HTMLElement,
		item: NotificationItem,
		presentation: 'toast' | 'center',
		actionRunner: IActionRunner,
		remove: (id: number, fromPrimaryAction?: boolean) => void,
		@IContextMenuService contextMenuService: IContextMenuService,
		@INotificationService notificationService: INotificationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IOpenerService openerService: IOpenerService,
	) {
		super();
		this.domNode = h(container.ownerDocument, 'article');
		this.domNode.className = presentation === 'toast' ? `ash-notification ash-notification-${Severity[item.severity].toLowerCase()}` : 'ash-notifications-row';
		this.domNode.dataset.notificationId = String(item.id);
		this.domNode.dataset.severity = Severity[item.severity].toLowerCase();
		// The shared alert owner announces once, including arrivals while toasts are hidden.
		this.domNode.setAttribute('role', presentation === 'center' ? 'listitem' : 'article');
		this.domNode.tabIndex = 0;
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		this._register(addDisposableListener(this.domNode, 'mousedown', event => {
			if (event.button === 1) event.preventDefault();
		}));
		this._register(addDisposableListener(this.domNode, 'auxclick', event => {
			if (event.button !== 1) return;
			event.preventDefault();
			event.stopPropagation();
			remove(item.id);
		}));
		const severity = h(container.ownerDocument, 'span');
		severity.setAttribute('role', 'img');
		const toast = presentation === 'toast';
		const infoIcon = toast ? Lxicon.infoFilled : Lxicon.info;
		const successIcon = item.success && getRegisteredIcon(Lxicon.passFilled.id, container.ownerDocument)
			? (toast ? Lxicon.passFilled : Lxicon.pass)
			: undefined;
		const severityIcons = {
			[Severity.Ignore]: infoIcon,
			[Severity.Info]: successIcon ?? infoIcon,
			[Severity.Warning]: toast ? Lxicon.warningFilled : Lxicon.warning,
			[Severity.Error]: toast ? Lxicon.errorFilled : Lxicon.error,
		};
		const severityLabels: Partial<Record<Severity, string>> = {
			[Severity.Info]: successIcon ? localize('notifications.success', 'Success') : localize('notifications.info', 'Information'),
			[Severity.Warning]: localize('notifications.warning', 'Warning'),
			[Severity.Error]: localize('notifications.error', 'Error'),
		};
		this.domNode.append(severity);
		const content = h(container.ownerDocument, 'div');
		content.className = 'ash-notification-content';
		const message = h(container.ownerDocument, 'div');
		message.className = 'ash-notification-message';
		const messageResources = this._register(new DisposableStore());
		const messageHover = this._register(getHoverDelegate().setupHover({ target: message, content: '' }));
		let previousMessage: string | undefined;
		content.append(message);
		const progress = this._register(new ProgressBar(content, defaultProgressBarStyles));

		const details = h(container.ownerDocument, 'div');
		details.className = 'ash-notification-details';
		if (item.source) {
			const source = h(container.ownerDocument, 'div');
			source.className = 'ash-notification-source';
			source.textContent = localize('notifications.source', 'Source: {0}', item.source);
			details.append(source);
		}

		this.domNode.append(content);
		const toolbarContainer = h(container.ownerDocument, 'div');
		toolbarContainer.className = 'ash-notification-toolbar';
		this.domNode.append(toolbarContainer);
		const label = localize('notifications.remove', 'Remove notification');
		const close: IAction = { id: 'notification.clear', label, tooltip: label, enabled: true, icon: Lxicon.close, run: () => remove(item.id) };
		const toolbar = this._register(new WorkbenchToolBar(toolbarContainer, contextMenuService, {
			ariaLabel: label,
			actionRunner,
			actionViewItemProvider: (action, options) => {
				if (action === close) return new NotificationCloseActionViewItem(action, item.id, presentation);
				if (action.id === 'notification.toggle') return new NotificationExpandActionViewItem(action, input.expanded);
				if (action instanceof ConfigureNotificationAction) return new DropdownMenuActionViewItem(action, () => {
					const actions: IAction[] = [];
					if (item.sourceId && item.source) {
						const source = { id: item.sourceId, label: item.source };
						const muted = notificationService.getFilter(source) === NotificationsFilter.ERROR;
						const label = muted ? localize('notifications.source.enable', "Turn On All Notifications from '{0}'", source.label) : localize('notifications.source.disable', "Turn Off Info and Warning Notifications from '{0}'", source.label);
						actions.push({ id: 'notification.toggleSource', label, tooltip: label, enabled: true, run: () => notificationService.setFilter({ ...source, filter: muted ? NotificationsFilter.OFF : NotificationsFilter.ERROR }) });
					}
					if (actions.length && secondaryActions.length) actions.push(new Separator());
					return [...actions, ...secondaryActions];
				}, contextMenuService, options);
				return undefined;
			},
		}));
		const primaryResources = this._register(new DisposableStore());
		let primaryContainer: HTMLElement | undefined;
		let previousActions: NotificationItem['actions'];
		let secondaryActions: IAction[] = [];
		let input = item;
		let configure: ConfigureNotificationAction | undefined;
		let toggle: IAction | undefined;
		const updateToolbar = (): void => {
			const actions: IAction[] = [];
			if (configure) actions.push(configure);
			const overflows = input.canCollapse && !input.expanded && message.scrollWidth > message.clientWidth;
			messageHover.update(overflows ? message.textContent ?? '' : '');
			if (input.canCollapse && (input.expanded || input.source || overflows)) {
				const label = input.expanded ? localize('notifications.collapse', 'Collapse Notification') : localize('notifications.expand', 'Expand Notification');
				const top = getNotificationsPosition(configurationService) === NotificationsPosition.TOP_RIGHT;
				const icon = input.expanded === top ? Lxicon.chevronUp : Lxicon.chevronDown;
				if (toggle?.label !== label || toggle.icon !== icon) {
					toggle = {
						id: 'notification.toggle', label, tooltip: label, icon, enabled: true,
						run: () => input.toggle(),
					};
				}
				actions.push(toggle);
			}
			if (!input.hasActiveProgress) actions.push(close);
			toolbar.setActions(actions);
		};
		this._register(addDisposableListener(this.domNode, 'dblclick', event => {
			if (event.target !== this.domNode && !message.contains(event.target as Node)) return;
			if ((event.target as HTMLElement).closest?.('a')) return;
			input.toggle();
		}));
		const ResizeObserver = container.ownerDocument.defaultView?.ResizeObserver;
		if (ResizeObserver) {
			const observer = new ResizeObserver(updateToolbar);
			observer.observe(message);
			this._register(toDisposable(() => observer.disconnect()));
		}
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(NotificationsSettings.NOTIFICATIONS_POSITION)) updateToolbar();
		}));
		// Read the contract explicitly: actions may expose getters on their prototype.
		// Buttons invoke the producer's method with its receiver and no synthetic context.
		const runnableAction = (action: IAction): IAction => ({
			id: action.id, label: action.label, tooltip: action.tooltip,
			enabled: action.enabled, checked: action.checked, icon: action.icon,
			run: () => action.run(),
		});
		const update = (current: NotificationItem): void => {
			input = current;
			toolbar.context = current;
			const severityName = Severity[current.severity].toLowerCase();
			this.domNode.dataset.severity = severityName;
			if (presentation === 'toast') this.domNode.className = `ash-notification ash-notification-${severityName}`;
			this.domNode.classList.toggle('expanded', current.expanded);
			severity.className = `ash-notification-severity ash-notification-severity-${severityName}`;
			severity.classList.toggle('ash-notification-severity-success', !!successIcon && current.severity === Severity.Info);
			severity.setAttribute('aria-label', severityLabels[current.severity] ?? '');
			severity.replaceChildren();
			appendIcon(severityIcons[current.severity], severity);
			if (previousMessage !== current.message) {
				previousMessage = current.message;
				messageResources.clear();
				message.replaceChildren();
				for (const node of parseLinkedText(current.message).nodes) {
					if (typeof node === 'string') {
						message.append(node);
						continue;
					}
					const link = h(container.ownerDocument, 'a');
					link.className = 'ash-link';
					link.href = node.href;
					link.textContent = node.label;
					if (node.title) link.title = node.title;
					messageResources.add(addDisposableListener(link, 'click', event => {
						stopEvent(event);
						void actionRunner.run({
							id: 'notification.openLink', label: node.label, tooltip: '', enabled: true,
							run: () => openerService.open(node.href, { fromUserGesture: true, allowCommands: true }),
						});
					}));
					messageResources.add(addDisposableListener(link, 'auxclick', stopEvent));
					message.append(link);
				}
			}
			progress.element.hidden = !current.hasActiveProgress;
			progress.element.setAttribute('aria-label', current.message);
			progress.value = current.progress?.total ? (current.progress.worked ?? 0) / current.progress.total : undefined;
			if (previousActions !== current.actions) {
				secondaryActions = current.actions?.secondary?.map(runnableAction) ?? [];
				configure = current.sourceId || secondaryActions.length ? new ConfigureNotificationAction(secondaryActions) : undefined;
			}
			updateToolbar();
			if (current.actions === previousActions) return;
			previousActions = current.actions;
			primaryResources.clear();
			primaryContainer?.remove();
			primaryContainer = undefined;
			if (current.actions?.primary?.length) {
				primaryContainer = h(container.ownerDocument, 'div');
				primaryContainer.className = 'ash-notification-actions';
				for (const [index, action] of current.actions.primary.entries()) {
					const button = primaryResources.add(new Button(primaryContainer, {
						...defaultButtonStyles,
						label: action.label,
						title: action.tooltip || action.label,
						presentation: index === 0 ? 'primary' : 'secondary',
						onClick: () => { void runPrimaryNotificationAction(action, actionRunner, () => remove(current.id, true)); },
					}));
					button.enabled = action.enabled;
					button.element.classList.add('ash-notification-action');
				}
				details.append(primaryContainer);
			}
			if (details.childElementCount) content.append(details);
			else details.remove();
		};
		update(item);
		this._register(item.onDidChange(update));
	}
}

/** Exposes expansion independently of the action's changing label and direction. */
class NotificationExpandActionViewItem extends ButtonActionViewItem {
	constructor(action: IAction, private readonly expanded: boolean) {
		super(action, { buttonStyles: defaultButtonStyles });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		this.button.element.setAttribute('aria-expanded', String(this.expanded));
	}
}

/** Keeps notification identity on the control owned by the action view item. */
class NotificationCloseActionViewItem extends ButtonActionViewItem {
	constructor(action: IAction, private readonly id: number, private readonly presentation: 'toast' | 'center') {
		super(action, { buttonStyles: defaultButtonStyles });
	}

	public override render(container: HTMLElement): void {
		super.render(container);
		this.button.element.classList.add(this.presentation === 'toast' ? 'ash-notification-close' : 'ash-notifications-remove');
		if (this.presentation === 'toast') {
			this.button.element.dataset.notificationClose = String(this.id);
		} else {
			this.button.element.dataset.notificationRemove = String(this.id);
		}
	}
}
