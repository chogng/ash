import './floatingToolbar.css';
import { h } from '../../../base/browser/dom.js';
import { observeResize } from '../../../base/browser/observer.js';
import type { IToolBarResponsiveBehaviorOptions } from '../../../base/browser/ui/toolbar/toolbar.js';
import type { IAction } from '../../../base/common/actions.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { IContextKeyService } from '../../contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../contextview/browser/contextView.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { type MenuId, MenuItemAction, SubmenuItemAction } from '../common/actions.js';
import { MenuWorkbenchToolBar, WorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from './toolbar.js';

export interface IFloatingToolbarOptions extends Omit<IMenuWorkbenchToolBarOptions, 'orientation' | 'responsiveBehavior'> {
	readonly ariaLabel: string;
	/** Omit for instance actions without a registered menu. */
	readonly menuId?: MenuId;
	readonly compact?: boolean;
	/** Space reserved on each side of the host's content box. */
	readonly horizontalInset?: number;
	readonly responsiveBehavior?: Pick<IToolBarResponsiveBehaviorOptions, 'getAvailableWidth' | 'stableActionWidths' | 'overflowsLast' | 'getOverflowAction'>;
}

/** A horizontal toolbar sized to a viewport. Its owner mounts and positions the element. */
export class FloatingToolbar extends Disposable {
	readonly element: HTMLElement;
	readonly actions: WorkbenchToolBar;

	constructor(
		host: HTMLElement,
		options: IFloatingToolbarOptions,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IContextMenuService contextMenus: IContextMenuService,
	) {
		super();
		const { menuId, compact, horizontalInset = 0, responsiveBehavior, ...toolbarOptions } = options;
		const group = h(host.ownerDocument, 'div', { className: 'ash-floating-toolbar-group' });
		this.element = h(host.ownerDocument, 'div', { className: 'ash-floating-toolbar' }, group);
		this.element.classList.toggle('compact', !!compact);
		this._register(toDisposable(() => this.element.remove()));

		const controls: IMenuWorkbenchToolBarOptions = {
			iconOnly: true,
			compactIndicator: true,
			highlightToggledItems: true,
			...toolbarOptions,
			responsiveBehavior: {
				enabled: true,
				observedElement: host,
				stableActionWidths: responsiveBehavior?.stableActionWidths,
				getAvailableWidth: () => {
					const width = Math.max(0, (responsiveBehavior?.getAvailableWidth?.() ?? contentWidth(host)) - 2 * horizontalInset);
					// Overlay widgets need not be children of the viewport they fit inside.
					if (width > 0 && this.element.style.maxWidth !== width + 'px') this.element.style.maxWidth = width + 'px';
					const chrome = this.element.offsetWidth - group.offsetWidth;
					return Math.max(0, width - chrome);
				},
				overflowsLast: responsiveBehavior?.overflowsLast ?? (action => !(action instanceof MenuItemAction || action instanceof SubmenuItemAction)),
				getOverflowAction: responsiveBehavior?.getOverflowAction,
			},
		};
		if (menuId) {
			this.actions = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, group, menuId, {
				menuOptions: { shouldForwardArgs: true },
				...controls,
				contextKeyService: options.contextKeyService ?? contextKeys,
			}));
		} else {
			this.actions = this._register(new WorkbenchToolBar(group, options.contextMenuProvider ?? contextMenus, controls));
			this.actions.context = options.actionContext;
		}
	}

	/** Replace instance actions while retaining contributions from the optional menu. */
	setActions(primary: readonly IAction[], secondary: readonly IAction[] = [], trailing: readonly IAction[] = []): void {
		if (this.actions instanceof MenuWorkbenchToolBar) {
			this.actions.setAdditionalActions(primary, secondary, trailing);
		} else {
			this.actions.setActions(primary, secondary, trailing);
		}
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
