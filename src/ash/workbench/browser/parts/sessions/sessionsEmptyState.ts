import { h } from '../../../../base/browser/dom.js';
import { ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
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
	private toolbar?: MenuWorkbenchToolBar;
	private current?: ISessionsEmptyStateOptions;

	constructor(
		parent: HTMLElement,
		actions: ISessionsEmptyStateActions | undefined,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.container = h(parent.ownerDocument, 'div', { className: 'ash-sessions-empty-state' });
		this.message = h(parent.ownerDocument, 'div', { className: 'ash-sessions-empty-state-message' });
		this.message.setAttribute('role', 'status');
		const content = h(parent.ownerDocument, 'div', { className: 'ash-sessions-empty-state-content' }, this.message);
		this.container.append(content);
		this.container.hidden = true;
		parent.append(this.container);
		if (actions) {
			const { menuId, ariaLabel, contextKeyService } = actions;
			const createToolbar = () => {
				if (this.toolbar || !MenusRegistry.getMenuItems(menuId).length) { return; }
				const host = h(parent.ownerDocument, 'div', { className: 'ash-sessions-empty-state-actions' });
				content.append(host);
				const toolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, host, menuId, {
					ariaLabel, contextKeyService, orientation: 'vertical',
					actionViewItemProvider: (action, options) => new ButtonActionViewItem(action, { ...options, iconOnly: false }),
				} satisfies IMenuWorkbenchToolBarOptions));
				this.toolbar = toolbar;
				const update = () => { host.hidden = toolbar.getItemsLength() === 0; };
				this._register(toolbar.onDidChangeMenuItems(update));
				update();
			};
			this._register(MenusRegistry.onDidChangeMenu(event => {
				if (event.has(menuId)) { createToolbar(); }
			}));
			createToolbar();
		}
	}

	focus(): boolean {
		if (!this.current || !this.toolbar?.getItemsLength()) { return false; }
		this.toolbar.focus();
		return this.toolbar.element.contains(this.container.ownerDocument.activeElement);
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
		content.append(h(document, 'div', { className: 'ash-sessions-empty-state-title' }, title));
		if (description) {
			content.append(h(document, 'div', { className: 'ash-sessions-empty-state-description' }, description));
		}
		this.container.hidden = false;
	}

	hide(): void {
		this.current = undefined;
		this.container.hidden = true;
	}
}
