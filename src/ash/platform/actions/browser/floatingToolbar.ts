import './floatingToolbar.css';
import { h } from '../../../base/browser/dom.js';
import { observeResize } from '../../../base/browser/observer.js';
import type { IToolBarResponsiveBehaviorOptions } from '../../../base/browser/ui/toolbar/toolbar.js';
import type { IAction } from '../../../base/common/actions.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { IContextKeyService } from '../../contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { type MenuId, MenuItemAction, SubmenuItemAction } from '../common/actions.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from './toolbar.js';

export interface IFloatingToolbarOptions extends Omit<IMenuWorkbenchToolBarOptions, 'orientation' | 'responsiveBehavior'> {
	readonly ariaLabel: string;
	readonly menuId: MenuId;
	/** Space reserved on each side of the host's content box. */
	readonly horizontalInset?: number;
	readonly responsiveBehavior?: Omit<IToolBarResponsiveBehaviorOptions, 'enabled' | 'observedElement'>;
}

/** A horizontal toolbar sized to a viewport. Its owner mounts and positions the element. */
export class FloatingToolbar extends Disposable {
	readonly element: HTMLElement;
	readonly actions: MenuWorkbenchToolBar;

	constructor(
		host: HTMLElement,
		options: IFloatingToolbarOptions,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService contextKeys: IContextKeyService,
	) {
		super();
		const { menuId, horizontalInset = 0, responsiveBehavior, ...toolbarOptions } = options;
		const group = h(host.ownerDocument, 'div', { className: 'ash-floating-toolbar-group' });
		this.element = h(host.ownerDocument, 'div', { className: 'ash-floating-toolbar' }, group);
		this._register(toDisposable(() => this.element.remove()));

		this.actions = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, group, menuId, {
			menuOptions: { shouldForwardArgs: true },
			iconOnly: true,
			compactIndicator: true,
			highlightToggledItems: true,
			...toolbarOptions,
			contextKeyService: options.contextKeyService ?? contextKeys,
			responsiveBehavior: {
				enabled: true,
				observedElement: host,
				...responsiveBehavior,
				getAvailableWidth: () => {
					const width = Math.max(0, (responsiveBehavior?.getAvailableWidth?.() ?? contentWidth(host)) - 2 * horizontalInset);
					// Overlay widgets need not be children of the viewport they fit inside.
					if (width > 0 && this.element.style.maxWidth !== width + 'px') this.element.style.maxWidth = width + 'px';
					const chrome = this.element.offsetWidth - group.offsetWidth;
					return Math.max(0, width - chrome);
				},
				overflowsLast: responsiveBehavior?.overflowsLast ?? (action => !(action instanceof MenuItemAction || action instanceof SubmenuItemAction)),
			},
		} satisfies IMenuWorkbenchToolBarOptions));
	}

	/** Replace instance actions while retaining the menu's contributions. */
	setActions(primary: readonly IAction[], secondary: readonly IAction[] = [], trailing: readonly IAction[] = []): void {
		this.actions.setAdditionalActions(primary, secondary, trailing);
	}

	/** Reserve space for a control that stays visible when actions overflow. */
	prependControl(control: HTMLElement): void {
		this.element.prepend(control);
		this._register(observeResize(control, () => this.actions.relayout()));
	}
}

function contentWidth(host: HTMLElement): number {
	const styles = host.ownerDocument.defaultView!.getComputedStyle(host);
	return host.clientWidth - (parseFloat(styles.paddingLeft) || 0) - (parseFloat(styles.paddingRight) || 0);
}
