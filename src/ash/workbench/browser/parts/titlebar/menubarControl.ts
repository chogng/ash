import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles, defaultKeybindingLabelStyles, defaultMenuStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import './media/menubarControl.css';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { MenuBar, type IMenuBarOptions } from '../../../../base/browser/ui/menu/menubar.js';
import { HorizontalDirection, VerticalDirection } from '../../../../base/browser/ui/menu/menu.js';
import { ActionRunner, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Disposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { getWindowIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { type IMenu, IMenuService, MenuId } from '../../../../platform/actions/common/actions.js';
import { localize, ILocalizationService } from '../../../services/localization/common/localizationService.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';

export interface IMenubarControl extends IDisposable {
	readonly domNode: HTMLElement | undefined;
}

interface MenubarOptions {
	readonly presentation?: 'application-menu' | 'actions-only';
	readonly applicationMenuId?: MenuId;
	readonly titlebarMenuId?: MenuId;
}

/** Adapts the Base MenuBar to the containing toolbar's action and Tab lifecycle. */
class ApplicationMenuActionViewItem extends ActionViewItem {
	private container: HTMLElement | undefined;
	private tabbable = true;

	constructor(action: IAction, private readonly options: IMenuBarOptions, private readonly menu: IMenu) {
		super(action);
		this._register(menu);
	}

	override render(container: HTMLElement): void {
		this.container = container;
		let categories: SubmenuAction[] | undefined;
		let ariaLabel = this.action.label;
		const menubar = this._register(new MenuBar(container, {
			...this.options,
			ariaLabel,
			getCompactMenuActions: () => categories ??= this.menu.getActions()
				.flatMap(([, actions]) => actions.filter(action => action instanceof SubmenuAction)),
		}, defaultMenuStyles));
		this._register(this.menu.onDidChange(event => {
			// Resolve the latest command tree only when the compact menu is requested.
			if (categories) {
				categories = undefined;
				this.close();
			}
			if (event.isStructuralChange && ariaLabel !== this.action.label) {
				ariaLabel = this.action.label;
				menubar.update({ ariaLabel });
				this.setTabbable(this.tabbable);
			}
		}));
		this.setTabbable(this.tabbable);
	}

	open(): void { this.button?.click(); }
	close(): void {
		if (this.button?.getAttribute('aria-expanded') === 'true') this.button.click();
	}
	override focus(): void { this.button?.focus(); }
	override setTabbable(tabbable: boolean): void {
		this.tabbable = tabbable;
		if (this.button) this.button.tabIndex = tabbable ? 0 : -1;
	}

	private get button(): HTMLButtonElement | undefined {
		return this.container?.querySelector<HTMLButtonElement>('.ash-menubar-menu-button:not([hidden])') ?? undefined;
	}
}

/** Workbench contributions supply one menu tree; Base MenuBar owns its interaction. */
export class BrowserMenubarControl extends Disposable implements IMenubarControl {
	private readonly toolbar: MenuWorkbenchToolBar;
	private readonly presentation: 'application-menu' | 'actions-only';
	private readonly applicationMenuAction: IAction;
	private applicationMenuHidden = false;
	private menuItem: ApplicationMenuActionViewItem | undefined;
	readonly domNode: HTMLElement;

	constructor(
		container: HTMLElement,
		options: MenubarOptions,
		@IMenuService menuService: IMenuService,

		@ILocalizationService localizationService: ILocalizationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IKeybindingService keybindingService: IKeybindingService,
		@INotificationService notifications: INotificationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		const applicationMenuLabel = () => localize(localizationService, { bundle: 'ash.regions', key: 'applicationMenu' }, 'Application menu');
		const runner = this._register(new ActionRunner());
		this._register(runner.onDidRun(event => {
			if (!this.isDisposed && event.error !== undefined) notifications.error(toErrorMessage(event.error));
		}));
		this.presentation = options.presentation ?? 'application-menu';
		const contextViewService = instantiationService.getOptional(IContextViewService);
		const action: IAction = this.applicationMenuAction = {
			id: 'ash.applicationMenu',
			get label() { return applicationMenuLabel(); },
			get tooltip() { return applicationMenuLabel(); },
			icon: getWindowIcon(container.ownerDocument, Lxicon.menu, Lxicon.menuLarge), enabled: true,
			run: () => this.menuItem?.open(),
		};
		this.toolbar = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, container, options.titlebarMenuId ?? MenuId.TitleBarLeft, {
			contextKeyService,
			ariaLabel: localize(localizationService, { bundle: 'ash.regions', key: 'titleBarLeftActions' }, 'Title bar left actions'),
			presentation: 'inherit-foreground',
			highlightToggledItems: false,
			leadingActions: this.presentation === 'actions-only' ? [] : [action],
			actionViewItemProvider: candidate => {
				if (candidate !== action) return undefined;
				const item = new ApplicationMenuActionViewItem(action, {
					buttonStyles: defaultButtonStyles,
					keybindingLabelStyles: defaultKeybindingLabelStyles,
					contextViewContainer: contextViewService?.container,
					iconPlacement: contextViewService?.menuIconPlacement,
					enableMnemonics: true, actionRunner: runner,
					getKeybinding: candidate => keybindingService.lookupKeybinding(candidate.id),
					compactMode: { horizontal: HorizontalDirection.Right, vertical: VerticalDirection.Below },
				}, menuService.createMenu(options.applicationMenuId ?? MenuId.MenubarMainMenu, contextKeyService, { emitEventsForSubmenuChanges: true }));
				this.menuItem = item;
				return item;
			},
		} satisfies IMenuWorkbenchToolBarOptions));
		this.domNode = this.toolbar.element;
		this.domNode.classList.add('ash-titlebar-left-actions');
		this._register(this.toolbar.onDidChangeMenuItems(() => this.menuItem?.close()));
	}

	setApplicationMenuHidden(hidden: boolean): void {
		if (this.presentation === 'actions-only' || this.applicationMenuHidden === hidden) return;
		this.applicationMenuHidden = hidden;
		this.menuItem?.close();
		if (hidden) this.menuItem = undefined;
		this.toolbar.setLeadingActions(hidden ? [] : [this.applicationMenuAction]);
	}

	setTrailingActions(actions: readonly IAction[]): void {
		this.menuItem?.close();
		this.toolbar.setTrailingActions(actions);
	}
}
