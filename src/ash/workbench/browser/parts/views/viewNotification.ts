import './media/viewNotification.css';
import { addDisposableListener, getActiveElement, h } from '../../../../base/browser/dom.js';
import { renderAsPlaintext, renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { SeverityIcon } from '../../../../base/browser/ui/severityIcon/severityIcon.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { type IMarkdownString, isMarkdownString } from '../../../../base/common/htmlContent.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type Severity from '../../../../base/common/severity.js';
import { localize } from '../../../../nls.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';

interface IViewNotificationAction {
	readonly label: string;
	readonly ariaLabel?: string;
	run(): void | Promise<void>;
}

export interface IViewNotificationOptions {
	readonly message: string | IMarkdownString;
	readonly severity: Severity;
	readonly action?: IViewNotificationAction;
	readonly secondaryAction?: IViewNotificationAction;
	readonly dismiss?: { readonly label?: string; run(): void | Promise<void>; };
}

export type ViewNotificationActionKind = 'primary' | 'secondary' | 'dismiss';

export class ViewNotification extends Disposable {
	private readonly actionElements: Partial<Record<ViewNotificationActionKind, HTMLElement>> = {};

	constructor(
		private readonly container: HTMLElement,
		options: IViewNotificationOptions,
		@IOpenerService openerService: IOpenerService,
		@INotificationService private readonly notificationService: INotificationService,
		@IHoverService hoverService: IHoverService,
	) {
		super();
		const document = container.ownerDocument;
		const { message, severity, action, secondaryAction, dismiss } = options;
		container.classList.add('view-notification');
		container.setAttribute('aria-label', isMarkdownString(message) ? renderAsPlaintext(message) : message);
		const messageContainer = h(document, 'div', { className: 'message-container' });
		container.append(messageContainer);
		appendIcon(SeverityIcon.getIcon(severity), messageContainer);
		const messageElement = h(document, 'span', { className: 'message' });
		messageContainer.append(h(document, 'span', { className: 'message-text' }, messageElement));
		if (isMarkdownString(message)) {
			const allowCommands = typeof message.isTrusted === 'object' ? message.isTrusted.enabledCommands : !!message.isTrusted;
			this._register(renderMarkdown(message, {
				actionHandler: link => { void openerService.open(link, { allowCommands }).catch(error => this.reportError(error)); },
			}, messageElement));
		} else {
			messageElement.textContent = message;
		}

		if (action || secondaryAction) {
			const actions = h(document, 'div', { className: 'notification-actions' });
			container.append(actions);
			if (action) {
				const button = this._register(new Button(actions, {
					...defaultButtonStyles, label: action.label, ariaLabel: action.ariaLabel ?? action.label, presentation: 'primary',
				}));
				button.element.classList.add('message-action-button');
				this.registerAction('primary', button, action);
			}
			if (secondaryAction) {
				const element = h(document, 'span', {
					className: 'message-text-action',
					attributes: { role: 'button', tabindex: '0', 'aria-label': secondaryAction.ariaLabel ?? secondaryAction.label },
				}, secondaryAction.label);
				actions.append(element);
				this.registerAction('secondary', element, secondaryAction);
			}
		}
		if (dismiss) {
			const label = dismiss.label ?? localize('dismissViewNotification', 'Dismiss');
			const element = h(document, 'span', {
				className: 'dismiss-action', attributes: { role: 'button', tabindex: '0', 'aria-label': label },
			});
			appendIcon(Lxicon.close, element);
			container.append(element);
			this._register(hoverService.setupDelayedHover(element, { content: label }));
			this.registerAction('dismiss', element, dismiss);
		}
	}

	getFocusedAction(): ViewNotificationActionKind | undefined {
		const active = getActiveElement(this.container.ownerDocument);
		for (const kind of ['primary', 'secondary', 'dismiss'] as const) {
			if (this.actionElements[kind] === active) return kind;
		}
		return undefined;
	}

	focusAction(kind: ViewNotificationActionKind): void {
		this.actionElements[kind]?.focus();
	}

	private registerAction(kind: ViewNotificationActionKind, control: Button | HTMLElement, action: { run(): void | Promise<void>; }): void {
		const element = control instanceof Button ? control.element : control;
		this.actionElements[kind] = element;
		this._register(addDisposableListener(element, 'mousedown', event => event.stopPropagation()));
		this._register(addDisposableListener(element, 'click', event => {
			event.stopPropagation();
			void this.runAction(action, control instanceof Button ? control : undefined);
		}));
		this._register(addDisposableListener(element, 'keydown', event => {
			if (event.isComposing || (event.key !== 'Enter' && event.key !== ' ')) return;
			event.stopPropagation();
			if (kind !== 'primary') {
				event.preventDefault();
				void this.runAction(action);
			}
		}));
	}

	private async runAction(action: { run(): void | Promise<void>; }, button?: Button): Promise<void> {
		if (button) button.busy = true;
		try {
			const result = action.run();
			if (result) await result;
		} catch (error) {
			this.reportError(error);
		} finally {
			if (button) button.busy = false;
		}
	}

	private reportError(error: unknown): void {
		this.notificationService.error(error instanceof Error ? error : toErrorMessage(error));
	}

	protected override disposeCore(): void {
		super.disposeCore();
		this.container.replaceChildren();
		this.container.classList.remove('view-notification');
		this.container.removeAttribute('aria-label');
	}
}
