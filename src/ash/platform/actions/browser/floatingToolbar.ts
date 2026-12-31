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

/** Navigation groups stay on the surface. Other groups go to More Actions. */
export const floatingToolbarOptions = {
	primaryGroup: (group: string) => group === 'navigation' || group.startsWith('navigation_'),
	useSeparatorsInPrimaryActions: true,
};

export interface IFloatingToolbarOptions extends Omit<IMenuWorkbenchToolBarOptions, 'orientation' | 'responsiveBehavior'> {
	readonly ariaLabel: string;
	readonly menuId: MenuId;
	/** Mount at the bottom of a column or over the first grid cell. Omit for an independently anchored widget. */
	readonly position?: 'bottom-center';
	/** Extra space reserved on each side of an independently anchored widget. */
	readonly horizontalInset?: number;
	readonly responsiveBehavior?: Omit<IToolBarResponsiveBehaviorOptions, 'enabled' | 'observedElement'>;
}

/** A menu-backed surface with optional viewport-relative placement. */
export class FloatingToolbar extends Disposable {
	/** Layout boundary for adjacent content such as speaker notes. */
	readonly root: HTMLElement;
	readonly element: HTMLElement;
	readonly actions: MenuWorkbenchToolBar;

	constructor(
		host: HTMLElement,
		options: IFloatingToolbarOptions,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService contextKeys: IContextKeyService,
	) {
		super();
		const { menuId, position, horizontalInset = 0, responsiveBehavior, ...toolbarOptions } = options;
		const group = h(host.ownerDocument, 'div', { className: 'ash-floating-toolbar-group' });
		this.element = h(host.ownerDocument, 'div', { className: 'ash-floating-toolbar' }, group);
		this.root = this.element;
		if (position === 'bottom-center') {
			this.root = h(host.ownerDocument, 'div', { className: 'ash-floating-toolbar-bottom' }, this.element);
			host.classList.add('ash-floating-toolbar-host');
			this._register(toDisposable(() => host.classList.remove('ash-floating-toolbar-host')));
			host.append(this.root);
		}
		this._register(toDisposable(() => this.root.remove()));
		const viewport = position ? this.root : host;

		this.actions = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, group, menuId, {
			menuOptions: { shouldForwardArgs: true },
			toolbarOptions: position ? floatingToolbarOptions : undefined,
			iconOnly: true,
			compactIndicator: true,
			highlightToggledItems: true,
			...toolbarOptions,
			contextKeyService: options.contextKeyService ?? contextKeys,
			responsiveBehavior: {
				enabled: true,
				observedElement: viewport,
				...responsiveBehavior,
				getAvailableWidth: () => {
					const width = Math.max(0, (responsiveBehavior?.getAvailableWidth?.() ?? contentWidth(viewport)) - 2 * horizontalInset);
					// Overlay widgets need not be children of the viewport they fit inside.
					if (!position && width > 0 && this.element.style.maxWidth !== width + 'px') this.element.style.maxWidth = width + 'px';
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
