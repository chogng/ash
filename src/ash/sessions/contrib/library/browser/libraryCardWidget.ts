import type { IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import type { IAction } from '../../../../base/common/actions.js';
import { IdGenerator } from '../../../../base/common/idGenerator.js';
import { Disposable, type DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { SubmenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { type MenuId, MenusRegistry, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import './libraryCardWidget.css';

const detailIds = new IdGenerator('ash-library-card-detail-');

export function registerLibraryCardMenu(toolbar: MenuId, context: MenuId): void {
	MenusRegistry.appendMenuItem(toolbar, {
		submenu: context, title: localize2('sessions.artifacts.moreActions', 'More actions'),
		icon: Lxicon.toolBarMore, group: 'navigation', order: 1,
	});
}

interface LibraryCardMenu extends Pick<IContextMenuDelegate, 'getActionViewItem' | 'submenuClassName'> {
	readonly toolbar: MenuId;
	bind(item: HTMLElement, context: IContextKeyService, store: DisposableStore): unknown;
	getActions?(actions: readonly IAction[]): readonly IAction[];
	isAvailable?(): boolean;
}

export interface LibraryCardOptions {
	readonly title: string;
	readonly ariaLabel?: string;
	readonly detail: HTMLElement | string;
	readonly menu?: LibraryCardMenu;
	readonly onOpen: () => void;
}

/** The same entry stays mounted when its catalog switches between grid and list. */
export class LibraryCardWidget extends Disposable {
	readonly element: HTMLElement;
	readonly button: HTMLButtonElement;
	readonly illustration: HTMLElement;
	private menu?: SubmenuEntryActionViewItem;

	constructor(
		parent: HTMLElement,
		options: LibraryCardOptions,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		const doc = parent.ownerDocument;
		const { title, ariaLabel, onOpen, menu } = options;
		this.element = h(doc, 'div', { className: 'ash-library-item' });
		parent.append(this.element);
		this._register(toDisposable(() => this.element.remove()));
		this.button = this._register(new Button(this.element, {
			...defaultButtonStyles, presentation: 'secondary', label: title, title, ariaLabel: ariaLabel ?? title, onClick: onOpen,
		})).element;
		this.button.classList.add('ash-library-card');
		this.illustration = h(doc, 'span', { className: 'ash-library-illustration', attributes: { 'aria-hidden': 'true' } });
		this.button.prepend(this.illustration);
		const detail = typeof options.detail === 'string' ? h(doc, 'span', {}, options.detail) : options.detail;
		detail.classList.add('ash-library-card-detail');
		detail.id = detailIds.nextId();
		this.button.setAttribute('aria-describedby', detail.id);
		this.button.append(detail);
		if (menu) this.createToolbar(title, menu);
	}

	createCover(layout: 'frame' | 'page' = 'frame'): HTMLElement {
		const cover = h(this.element.ownerDocument, 'span', { className: 'ash-library-cover' });
		cover.dataset.layout = layout;
		this.illustration.append(cover);
		return cover;
	}

	get focusedPart(): 'card' | 'more' | undefined {
		const active = this.element.ownerDocument.activeElement;
		if (!active || !this.element.contains(active)) return undefined;
		if (active === this.button) return 'card';
		return active.closest('.ash-library-card-toolbar') ? 'more' : undefined;
	}

	focus(part: 'card' | 'more' = 'card'): void {
		if (part === 'more' && this.menu) this.menu.focus();
		else this.button.focus();
	}

	hideMenu(): void { this.menu?.hide(); }

	private createToolbar(title: string, menu: LibraryCardMenu): void {
		const { element: item, instantiation } = this;
		const contextMenus = instantiation.get(IContextMenuService);
		const context = this._register(instantiation.get(IContextKeyService).getContextKeyService(item).createScoped(item));
		const target = menu.bind(item, context, this._store);
		const toolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, item, menu.toolbar, {
			ariaLabel: title, contextKeyService: context,
			menuOptions: { arg: target, preserveEmptySubmenus: true },
			actionViewItemProvider: (action, options) => {
				if (!(action instanceof SubmenuItemAction)) return undefined;
				return this.menu = new SubmenuEntryActionViewItem(action, {
					showContextMenu: delegate => contextMenus.showContextMenu({
						...delegate, anchorAlignment: AnchorAlignment.Right, gap: 6, iconPlacement: 'leading-with-trailing-check',
						menuTarget: { element: item }, getActionViewItem: menu.getActionViewItem,
						getMenuClassName: () => 'ash-library-card-menu', submenuClassName: menu.submenuClassName,
					}),
				}, { ...options, iconOnly: true, buttonPresentation: 'secondary', buttonClassName: 'ash-library-more' },
					() => menu.getActions?.(action.actions) ?? action.actions);
			},
		} satisfies IMenuWorkbenchToolBarOptions));
		toolbar.element.classList.add('ash-library-card-toolbar');
		const updateLabel = () => this.menu?.setLabel(this.menu.action.label, localize('sessions.artifacts.more', 'More actions for {0}', title));
		updateLabel();
		this._register(toolbar.onDidChangeMenuItems(updateLabel));
		this._register(addDisposableListener(item, 'contextmenu', event => {
			if (menu.isAvailable?.() === false) return;
			stopEvent(event);
			this.menu?.show();
		}));
		this._register(addDisposableListener(item, 'keydown', event => {
			if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
			if (menu.isAvailable?.() === false) return;
			stopEvent(event);
			this.menu?.show(true);
		}));
	}
}
