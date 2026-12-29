import type { IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { appendDropdownIndicator } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import type { IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { IdGenerator } from '../../../../base/common/idGenerator.js';
import { Disposable, type DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { SubmenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { SubmenuItemAction, type MenuId } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles, defaultCheckboxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { ILibrarySectionHost } from './library.js';
import { libraryLayoutCommands, type LibraryToolbarContext } from './libraryActions.js';
import './media/library.css';

/** Present the registered layout commands as a single, keyboard-navigable toolbar item. */
class LibraryLayoutActionViewItem extends ActionViewItem {
	private control!: SegmentedControl<string>;

	constructor(private readonly layout: SubmenuItemAction, options: ActionViewItemOptions, private readonly panel: HTMLElement, private readonly selection: ILibrarySectionHost['layout']) {
		super(layout, options);
	}

	override render(container: HTMLElement): void {
		const actions = this.layout.actions;
		this.control = this._register(new SegmentedControl(container, {
			ariaLabel: this.layout.label, ariaControls: this.panel.id, presentation: 'icon', inToolbar: true,
			items: actions.map(({ id, label, icon, enabled }) => ({ id, label, icon, disabled: !enabled })),
			selectedId: libraryLayoutCommands[this.selection.get()].id,
			onActivate: id => this.runActionWithContext(actions.find(item => item.id === id)!),
		}));
		this._register(autorun(reader => this.control.setSelection(libraryLayoutCommands[this.selection.read(reader)].id)));
	}

	override focus(): void { this.control.focus(); }
	override setTabbable(tabbable: boolean): void { this.control.setTabbable(tabbable); }
}

class LibraryFilterActionViewItem extends DropdownMenuActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('ash-catalog-filter');
	}
}

export function createLibraryMenuButton(parent: HTMLElement, label: string): Button {
	const trigger = new Button(parent, { ...defaultButtonStyles, presentation: 'primary', label });
	const indicator = h(parent.ownerDocument, 'span', { className: 'ash-dropdown-menu-indicator' });
	appendDropdownIndicator(indicator, { compactIndicator: true });
	trigger.element.append(indicator);
	return trigger;
}

interface LibraryToolbarOptions {
	readonly menu: MenuId;
	readonly filterId: string;
	readonly ariaLabel: string;
	readonly activeLabel: string;
	readonly buttonClassName: string;
	readonly actions: () => readonly IAction[];
}

/** Each section supplies its own filters. The toolbar keeps their visual and accessible state in sync. */
export class LibraryToolbar extends Disposable {
	private readonly toolbar: MenuWorkbenchToolBar;
	private filter!: LibraryFilterActionViewItem;

	constructor(
		parent: HTMLElement, panel: HTMLElement, layout: ILibrarySectionHost['layout'],
		private readonly options: LibraryToolbarOptions,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const menus = instantiation.get(IContextMenuService);
		const target: LibraryToolbarContext = {
			grid: () => layout.set('grid'),
			list: () => layout.set('list'),
			filter: () => this.filter.show(true),
		};
		this.toolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, parent, options.menu, {
			ariaLabel: options.ariaLabel,
			menuOptions: { arg: target },
			actionViewItemProvider: (action, itemOptions) => {
				if (action instanceof SubmenuItemAction && action.item.submenu === Menus.LibraryCatalogLayout) {
					return new LibraryLayoutActionViewItem(action, itemOptions, panel, layout);
				}
				if (action.id !== options.filterId) return undefined;
				return this.filter = new LibraryFilterActionViewItem(action, options.actions, {
					showContextMenu: delegate => menus.showContextMenu({
						...delegate, iconPlacement: 'trailing', getCheckedActionsRepresentation: () => 'radio',
					}),
				}, { ...itemOptions, iconOnly: true, buttonClassName: options.buttonClassName });
			},
		} satisfies IMenuWorkbenchToolBarOptions));
		this.toolbar.element.classList.add('ash-catalog-filters');
		this._register(this.toolbar.onDidChangeMenuItems(() => this.updateLabel()));
	}

	setFiltered(filtered: boolean): void {
		if (this.toolbar.element.classList.contains('filtered') === filtered) return;
		this.toolbar.element.classList.toggle('filtered', filtered);
		this.updateLabel();
	}

	private updateLabel(): void {
		const label = this.filter.action.label;
		this.filter.setLabel(label, this.toolbar.element.classList.contains('filtered') ? this.options.activeLabel : label);
	}

	hide(): void { this.filter.hide(); }
}

export function createLibraryMessage(doc: Document, text = ''): HTMLElement {
	return h(doc, 'p', { className: 'ash-library-message', attributes: { role: 'status' } }, text);
}

const detailIds = new IdGenerator('ash-library-card-detail-');

export interface LibraryItemMenu extends Pick<IContextMenuDelegate, 'getActionViewItem' | 'submenuClassName'> {
	readonly toolbar: MenuId;
	bind(item: HTMLElement, context: IContextKeyService, store: DisposableStore): unknown;
	getActions?(actions: readonly IAction[]): readonly IAction[];
}

export interface LibraryItemOptions {
	readonly title: string;
	readonly ariaLabel?: string;
	readonly icon?: Icon;
	readonly detail: HTMLElement | string;
	readonly describeByDetail?: boolean;
	readonly selection?: {
		readonly ariaLabel: string;
		readonly checked: boolean;
		isSelecting(): boolean;
		onChange(checked: boolean): void;
	};
	readonly menu?: LibraryItemMenu;
	readonly onOpen: () => void;
}

type LibraryItemPart = 'card' | 'more' | 'selection';

interface LibraryFolderSlot {
	readonly fallback: HTMLElement;
	readonly preview: HTMLElement;
}

/** The same entry presents a grid card or a list row without replacing its controls. */
export class LibraryItem extends Disposable {
	readonly element: HTMLElement;
	readonly button: HTMLButtonElement;
	readonly toolbarPresentation = 'inline-action';
	private readonly open: Button;
	private readonly checkbox?: Checkbox;
	private leading?: HTMLElement;
	private readonly menu?: LibraryItemToolbar;

	constructor(
		parent: HTMLElement,
		options: LibraryItemOptions,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const doc = parent.ownerDocument;
		const { title, ariaLabel, icon, onOpen, menu, selection } = options;
		this.element = h(doc, 'div', { className: 'ash-library-item ash-action-row' });
		parent.append(this.element);
		this._register(toDisposable(() => this.element.remove()));
		this.open = this._register(new Button(this.element, {
			...defaultButtonStyles, label: title, title, ariaLabel: ariaLabel ?? title,
			onClick: () => {
				if (this.checkbox && selection?.isSelecting()) this.checkbox.input.click();
				else onOpen();
			},
		}));
		this.button = this.open.element;
		this.button.classList.add('ash-library-card');
		if (icon) appendIcon(icon, this.illustration);
		const detail = typeof options.detail === 'string' ? h(doc, 'span', {}, options.detail) : options.detail;
		detail.classList.add('ash-library-card-detail');
		if (options.describeByDetail !== false) {
			detail.id = detailIds.nextId();
			this.button.setAttribute('aria-describedby', detail.id);
		}
		this.button.append(detail);
		if (selection) {
			this.checkbox = this._register(new Checkbox(this.element, {
				...defaultCheckboxStyles, ariaLabel: selection.ariaLabel, checked: selection.checked, onChange: selection.onChange,
			}));
		}
		if (menu) {
			this.menu = this._register(instantiation.createInstance(LibraryItemToolbar, this.element, title, menu));
			this.menu.element.classList.add('ash-library-card-toolbar');
		}
	}

	setTitle(title: string): void {
		if (this.open.label === title) return;
		this.open.label = title;
		this.open.setTitle(title);
		this.button.ariaLabel = title;
	}

	get illustration(): HTMLElement {
		if (!this.leading) {
			this.leading = h(this.button.ownerDocument, 'span', { className: 'ash-library-illustration', attributes: { 'aria-hidden': 'true' } });
			this.button.prepend(this.leading);
		}
		return this.leading;
	}

	createPreview(): HTMLElement {
		const preview = h(this.button.ownerDocument, 'span', { className: 'ash-library-preview', attributes: { 'aria-hidden': 'true' } });
		this.button.append(preview);
		return preview;
	}

	createCover(layout: 'frame' | 'page' | 'full' = 'frame'): HTMLElement {
		const cover = h(this.element.ownerDocument, 'span', { className: 'ash-library-cover' });
		cover.dataset.layout = layout;
		this.illustration.append(cover);
		return cover;
	}

	/** Consume only the first four members in display order. Empty slots stay visible. */
	createFolderCover<T>(members: Iterable<T>, render: (slot: LibraryFolderSlot, member: T) => void): void {
		const cover = this.createCover('full');
		cover.classList.add('ash-library-folder-cover');
		const doc = cover.ownerDocument;
		const slots = Array.from({ length: 4 }, () => h(doc, 'span', { className: 'ash-library-folder-slot' }));
		cover.append(...slots);
		let index = 0;
		for (const member of members) {
			const slot = slots[index++];
			const preview = h(doc, 'span', { className: 'ash-library-folder-preview' });
			render({ fallback: slot, preview }, member);
			slot.append(preview);
			if (index === slots.length) break;
		}
	}

	get focusedPart(): LibraryItemPart | undefined {
		const active = this.element.ownerDocument.activeElement;
		if (!active || !this.element.contains(active)) return undefined;
		if (active === this.button) return 'card';
		if (active === this.checkbox?.input) return 'selection';
		return active.closest('.ash-library-card-toolbar') ? 'more' : undefined;
	}

	focus(part: LibraryItemPart = 'card'): void {
		if (part === 'more' && this.menu) this.menu.focus();
		else if (part === 'selection' && this.checkbox) this.checkbox.focus();
		else this.button.focus();
	}

	hideMenu(): void { this.menu?.hide(); }
}

/** A shared More menu for library entries and the current folder heading. */
export class LibraryItemToolbar extends Disposable {
	readonly element: HTMLElement;
	private menu?: SubmenuEntryActionViewItem;

	constructor(
		item: HTMLElement, title: string, menu: LibraryItemMenu,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const contextMenus = instantiation.get(IContextMenuService);
		const context = this._register(instantiation.get(IContextKeyService).getContextKeyService(item).createScoped(item));
		const target = menu.bind(item, context, this._store);
		const toolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, item, menu.toolbar, {
			ariaLabel: title, contextKeyService: context, presentation: 'inline-action',
			menuOptions: { arg: target, preserveEmptySubmenus: true },
			actionViewItemProvider: (action, options) => {
				if (!(action instanceof SubmenuItemAction)) return undefined;
				return this.menu = new SubmenuEntryActionViewItem(action, {
					showContextMenu: delegate => contextMenus.showContextMenu({
						...delegate, anchorAlignment: AnchorAlignment.Right, gap: 6, iconPlacement: 'leading-with-trailing-check',
						menuTarget: { element: item }, getActionViewItem: menu.getActionViewItem,
						getMenuClassName: () => 'ash-library-card-menu', submenuClassName: menu.submenuClassName,
					}),
				}, { ...options, iconOnly: true, buttonClassName: 'ash-library-more' },
					() => menu.getActions?.(action.actions) ?? action.actions);
			},
		} satisfies IMenuWorkbenchToolBarOptions));
		this.element = toolbar.element;
		const updateLabel = () => this.menu?.setLabel(this.menu.action.label, localize('sessions.artifacts.more', 'More actions for {0}', title));
		updateLabel();
		this._register(toolbar.onDidChangeMenuItems(updateLabel));
		this._register(addDisposableListener(item, 'contextmenu', event => {
			if (item.closest('.ash-library-items.selecting')) return;
			stopEvent(event);
			this.menu?.show();
		}));
		this._register(addDisposableListener(item, 'keydown', event => {
			if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
			if (item.closest('.ash-library-items.selecting')) return;
			stopEvent(event);
			this.menu?.show(true);
		}));
	}

	focus(): void { this.menu?.focus(); }
	hide(): void { this.menu?.hide(); }
}
