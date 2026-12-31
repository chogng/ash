import { h } from '../../../../base/browser/dom.js';
import { ButtonBarAlignment } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { MenuWorkbenchButtonBar } from '../../../../platform/actions/browser/buttonbar.js';
import { MenusRegistry, type MenuId } from '../../../../platform/actions/common/actions.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import './media/sessionsEmptyState.css';

export interface ISessionsEmptyStateOptions {
	readonly icon?: Icon;
	readonly title: string;
	readonly description?: string;
}

interface ISessionsEmptyStateActions {
	readonly menuId: MenuId;
	readonly ariaLabel: string;
	readonly contextKeyService: IContextKeyService;
}

export class SessionsEmptyState extends Disposable {
	private readonly container: HTMLElement;
	private readonly message: HTMLElement;
	private buttons?: MenuWorkbenchButtonBar;
	private current?: ISessionsEmptyStateOptions;

	constructor(
		parent: HTMLElement,
		actions: ISessionsEmptyStateActions | undefined,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.container = h(parent.ownerDocument, 'div', { className: 'ash-session-empty-state' });
		this.message = h(parent.ownerDocument, 'div', { className: 'ash-session-empty-state-message' });
		this.message.setAttribute('role', 'status');
		const content = h(parent.ownerDocument, 'div', { className: 'ash-session-empty-state-content' }, this.message);
		this.container.append(content);
		this.container.hidden = true;
		parent.append(this.container);
		if (actions) {
			const { menuId, ariaLabel, contextKeyService } = actions;
			const createButtons = () => {
				if (this.buttons || !MenusRegistry.getMenuItems(menuId).length) { return; }
				const host = h(parent.ownerDocument, 'div', {
					className: 'ash-session-empty-state-actions', attributes: { role: 'group', 'aria-label': ariaLabel },
				});
				content.append(host);
				const bar = this.buttons = this._register(instantiation.createInstance(MenuWorkbenchButtonBar, host, menuId, {
					contextKeyService, alignment: ButtonBarAlignment.Vertical,
				}));
				const update = () => { host.hidden = bar.buttons.length === 0; };
				this._register(bar.onDidChange(update));
				update();
			};
			this._register(MenusRegistry.onDidChangeMenu(event => {
				if (event.has(menuId)) { createButtons(); }
			}));
			createButtons();
		}
	}

	focus(): boolean {
		return !!this.current && !!this.buttons?.focus();
	}

	get accessibleContent(): string | undefined {
		return this.current && [this.current.title, this.current.description].filter(Boolean).join('\n');
	}

	show(options: ISessionsEmptyStateOptions): void {
		const { icon, title, description } = options;
		if (this.current && this.current.icon === icon && this.current.title === title && this.current.description === description) {
			return;
		}
		this.current = options;
		const document = this.container.ownerDocument;
		const content = this.message;
		content.replaceChildren();
		if (icon) { appendIcon(icon, content); }
		content.append(h(document, 'div', { className: 'ash-session-empty-state-title' }, title));
		if (description) {
			content.append(h(document, 'div', { className: 'ash-session-empty-state-description' }, description));
		}
		this.container.hidden = false;
	}

	hide(): void {
		this.current = undefined;
		this.container.hidden = true;
	}
}
