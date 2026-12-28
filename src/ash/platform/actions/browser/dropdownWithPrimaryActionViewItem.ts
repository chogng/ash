import { defaultButtonStyles } from '../../theme/browser/defaultStyles.js';
import '../../../base/browser/ui/dropdown/dropdown.css';
import type { IContextMenuProvider } from '../../../base/browser/contextmenu.js';
import { addDisposableListener, stopEvent, h } from '../../../base/browser/dom.js';
import { observeElementSize } from '../../../base/browser/observer.js';
import { ActionViewItem, ButtonActionViewItem, type ActionViewItemOptions } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import { DropdownMenuActionViewItem, type DropdownMenuActions } from '../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import type { IAction, IActionRunner } from '../../../base/common/actions.js';
import { Emitter } from '../../../base/common/event.js';
import { DisposableStore, MutableDisposable } from '../../../base/common/lifecycle.js';
import { assertDefined } from '../../../base/common/types.js';
import { MenuItemAction } from '../common/actions.js';
import { MenuEntryActionViewItem } from './menuEntryActionViewItem.js';

export interface IDropdownWithPrimaryActionViewItemOptions extends ActionViewItemOptions {
	/** Compose an existing primary trigger whose host owns activation, focus and horizontal navigation. */
	readonly primaryButton?: HTMLButtonElement;
	/** Paint the selected state on the split action, respecting separate button surfaces. */
	readonly highlightChecked?: boolean;
	/** Draw the shared hover background on two separate rounded surfaces. */
	readonly separateButtons?: boolean;
	/** Allow Up and Down on the primary button to open the menu in a horizontal toolbar. */
	readonly openMenuOnVerticalArrows?: boolean;
}

/**
 * Presents one primary action and its related menu as a single split action.
 *
 * The primary trigger runs the supplied action. The compact dropdown trigger
 * opens the related menu, and left/right navigation moves between both parts
 * before the containing ActionBar resumes navigation between items.
 */
export class DropdownWithPrimaryActionViewItem extends ActionViewItem {
	private readonly primaryItem?: ButtonActionViewItem;
	private readonly dropdownItem = this._register(new MutableDisposable<DropdownMenuActionViewItem>());
	private readonly dropdownVisibilityListener = this._register(new MutableDisposable());
	private readonly dropdownRenderStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly changeDropdownVisibilityEmitter = this._register(new Emitter<boolean>());
	override readonly onDidChangeDropdownVisibility = this.changeDropdownVisibilityEmitter.event;
	private readonly enabledChanged = this._register(new Emitter<void>());
	override readonly onDidChangeEnabled = this.enabledChanged.event;
	private readonly contextMenuProvider: IContextMenuProvider;
	private readonly viewItemOptions: IDropdownWithPrimaryActionViewItemOptions;
	protected primaryButton: HTMLButtonElement | undefined;
	private dropdownButton: HTMLButtonElement | undefined;
	private dropdownContainer: HTMLElement | undefined;
	private dropdownVisible = false;
	private tabbable = true;

	override get actionRunner(): IActionRunner | undefined {
		return super.actionRunner;
	}

	override set actionRunner(runner: IActionRunner | undefined) {
		super.actionRunner = runner;
		if (this.primaryItem) this.primaryItem.actionRunner = runner;
		if (this.dropdownItem.value) this.dropdownItem.value.actionRunner = runner;
	}

	override setActionContext(context: unknown): void {
		super.setActionContext(context);
		this.primaryItem?.setActionContext(context);
		this.dropdownItem.value?.setActionContext(context);
	}

	constructor(
		primaryAction: IAction,
		dropdownAction: IAction,
		dropdownActions: DropdownMenuActions,
		contextMenuProvider: IContextMenuProvider,
		options: IDropdownWithPrimaryActionViewItemOptions = {},
	) {
		const viewItemOptions = {
			buttonStyles: defaultButtonStyles,
			...options
		};
		super(primaryAction, viewItemOptions);
		this.contextMenuProvider = contextMenuProvider;
		this.viewItemOptions = viewItemOptions;
		if (!options.primaryButton) {
			this.primaryItem = this._register(primaryAction instanceof MenuItemAction
				? new MenuEntryActionViewItem(primaryAction, viewItemOptions)
				: new ButtonActionViewItem(primaryAction, viewItemOptions));
		}
		this.setDropdownItem(dropdownAction, dropdownActions);
	}

	override render(container: HTMLElement): void {
		if (this.primaryButton || this.dropdownButton) {
			throw new Error(`Action view item is already rendered: ${this.action.id}`);
		}
		container.classList.add('ash-dropdown-with-primary-action-view-item', 'ash-split-action');
		container.classList.toggle('separated', this.viewItemOptions.separateButtons === true);
		container.classList.toggle('primary', this.viewItemOptions.buttonPresentation === 'primary');
		container.classList.toggle('disabled', !this.action.enabled);
		if (this.viewItemOptions.highlightChecked) {
			container.classList.add('highlight-checked');
			const updateChecked = () => container.classList.toggle('checked', this.action.checked === true);
			updateChecked();
			if (this.action.onDidChange) this._register(this.action.onDidChange(updateChecked));
		}

		const primaryContainer = h(container.ownerDocument, 'div');
		primaryContainer.className = 'ash-dropdown-with-primary-primary ash-split-action-primary';
		primaryContainer.classList.toggle('icon', this.action.icon !== undefined);
		if (this.viewItemOptions.primaryButton) primaryContainer.append(this.viewItemOptions.primaryButton);
		else this.primaryItem!.render(primaryContainer);
		const primaryButton = primaryContainer.querySelector<HTMLButtonElement>('button');
		assertDefined(primaryButton, `Primary action button was not rendered: ${this.action.id}`);
		this.primaryButton = primaryButton;

		const dropdownContainer = h(container.ownerDocument, 'div');
		dropdownContainer.className = 'ash-dropdown-with-primary-dropdown ash-split-action-dropdown';
		this.dropdownContainer = dropdownContainer;
		this.renderDropdownItem();

		container.append(primaryContainer, dropdownContainer);
		if (!this.viewItemOptions.primaryButton) {
			this._register(addDisposableListener(container, 'focusin', () => this.setTabbable(this.tabbable)));
		}
		this._register(this.onDidChangeDropdownVisibility((visible) => {
			container.classList.toggle('active', visible);
		}));

		this._register(addDisposableListener(primaryButton, 'keydown', (event) => {
			if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			const dropdownButton = this.dropdownButton;
			if (!dropdownButton || dropdownButton.disabled) return;
			if (this.viewItemOptions.openMenuOnVerticalArrows && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
				stopEvent(event);
				this.dropdownItem.value?.show(true);
				return;
			}
			if (event.key !== 'ArrowRight' || this.viewItemOptions.primaryButton) return;
			stopEvent(event);
			dropdownButton.focus();
		}));
	}

	override isEnabled(): boolean {
		const primaryEnabled = this.primaryButton ? !this.primaryButton.disabled : this.action.enabled;
		return primaryEnabled || this.dropdownItem.value?.isEnabled() === true;
	}

	override focus(fromRight = false): void {
		if ((fromRight || this.primaryButton?.disabled) && !this.dropdownButton?.disabled) {
			this.dropdownButton?.focus();
			return;
		}
		this.primaryButton?.focus();
	}

	override blur(): void {
		this.primaryButton?.blur();
		this.dropdownButton?.blur();
	}

	override setTabbable(tabbable: boolean): void {
		this.tabbable = tabbable;
		const useDropdown = this.primaryButton?.disabled === true || (!this.dropdownButton?.disabled && this.dropdownButton?.matches(':focus') === true);
		this.primaryItem?.setTabbable(tabbable && !useDropdown);
		this.dropdownItem.value?.setTabbable(tabbable && useDropdown && !this.dropdownButton?.disabled);
	}

	setFocusable(focusable: boolean): void {
		this.setTabbable(focusable);
	}

	update(dropdownAction: IAction, dropdownActions: DropdownMenuActions): void {
		this.setDropdownItem(dropdownAction, dropdownActions);
		if (this.dropdownContainer) this.renderDropdownItem();
		this.enabledChanged.fire();
	}

	showDropdown(): void {
		this.dropdownItem.value?.show();
	}

	override hideDropdown(): void {
		this.dropdownItem.value?.hide();
	}

	private setDropdownItem(dropdownAction: IAction, dropdownActions: DropdownMenuActions): void {
		if (this.dropdownVisible) {
			this.dropdownVisible = false;
			this.changeDropdownVisibilityEmitter.fire(false);
		}
		this.dropdownVisibilityListener.clear();
		const item = new DropdownMenuActionViewItem(
			dropdownAction,
			dropdownActions,
			this.contextMenuProvider,
			{ ...this.viewItemOptions, compactIndicator: true },
		);
		this.dropdownItem.value = item;
		item.actionRunner = this.actionRunner;
		item.setActionContext(this.actionContext);
		this.dropdownVisibilityListener.value = item.onDidChangeVisibility((visible) => {
			this.dropdownVisible = visible;
			this.changeDropdownVisibilityEmitter.fire(visible);
		});
	}

	private renderDropdownItem(): void {
		const container = this.dropdownContainer;
		const item = this.dropdownItem.value;
		assertDefined(container, `Dropdown container is not rendered: ${this.action.id}`);
		assertDefined(item, `Dropdown action view item is not available: ${this.action.id}`);
		container.replaceChildren();
		item.render(container);
		const dropdownButton = container.querySelector<HTMLButtonElement>('button');
		assertDefined(dropdownButton, `Dropdown action button was not rendered: ${this.action.id}`);
		this.dropdownButton = dropdownButton;
		dropdownButton.setAttribute('aria-label', dropdownActionLabel(item.action));
		item.setTabbable(false);

		const renderStore = new DisposableStore();
		if (item.action.onDidChange) {
			renderStore.add(item.action.onDidChange(event => {
				if (!event || event.enabled !== undefined) this.enabledChanged.fire();
			}));
		}
		renderStore.add(addDisposableListener(dropdownButton, 'keydown', (event) => {
			if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			const primaryButton = this.primaryButton;
			if (event.key !== 'ArrowLeft' || !primaryButton || primaryButton.disabled) return;
			stopEvent(event);
			primaryButton.focus();
		}));
		if (this.viewItemOptions.buttonPresentation === 'primary') {
			const primaryButton = this.primaryButton;
			assertDefined(primaryButton, `Primary action button is not available: ${this.action.id}`);
			renderStore.add(observeElementSize(primaryButton, size => {
				if (size.height > 0) {
					dropdownButton.style.width = `${size.height}px`;
				}
			}));
		}
		this.dropdownRenderStore.value = renderStore;
	}
}

function dropdownActionLabel(action: IAction): string {
	return action.label || action.tooltip;
}
