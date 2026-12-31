import './buttonbar.css';
import { Button, ButtonBar, ButtonWithDropdown, type IButtonBarOptions, type IButtonOptions } from '../../../base/browser/ui/button/button.js';
import { DropdownMenu } from '../../../base/browser/ui/dropdown/dropdown.js';
import { createLoadingSpinner } from '../../../base/browser/ui/loadingSpinner/loadingSpinner.js';
import { ActionRunner, Separator, SubmenuAction, type IAction } from '../../../base/common/actions.js';
import { Emitter } from '../../../base/common/event.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import { autorun, type IObservable } from '../../../base/common/observable.js';
import { localize } from '../../../nls.js';
import type { IContextKeyService } from '../../contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../contextview/browser/contextView.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../theme/browser/defaultStyles.js';
import { IMenuService, type IMenuActionOptions, type MenuId } from '../common/actions.js';
import { trackActionExecution, type IActionTelemetryOptions } from './actionbar.js';
import { getActionBarActions } from './menuEntryActionViewItem.js';
import type { IToolBarRenderOptions } from './toolbar.js';

export interface IButtonConfig {
	readonly showIcon?: boolean;
	readonly showLabel?: boolean;
	readonly isSecondary?: boolean;
	readonly customLabel?: string;
	readonly customLabelObs?: IObservable<string | undefined>;
	readonly customClass?: string;
	readonly showSpinner?: boolean;
	/** Keep the default command in a split button's menu, with its original menu label. */
	readonly includePrimaryInDropdown?: boolean;
}

export type IButtonConfigProvider = (action: IAction, index: number) => IButtonConfig | undefined;

export interface IWorkbenchButtonBarOptions extends IButtonBarOptions, IActionTelemetryOptions {
	readonly buttonConfigProvider?: IButtonConfigProvider;
	readonly small?: boolean;
	readonly disableWhileRunning?: boolean;
	readonly renderSecondaryActions?: boolean;
	readonly actionContext?: unknown;
}

/** Renders primary commands as buttons and secondary commands in a More Actions menu. */
export class WorkbenchButtonBar extends ButtonBar {
	private readonly actionIds = new WeakMap<Button | ButtonWithDropdown, string>();
	private readonly running = new Set<string>();
	private readonly runner = this._register(new ActionRunner());
	readonly onWillRun = this.runner.onWillRun;
	readonly onDidRun = this.runner.onDidRun;
	private readonly changed = this._register(new Emitter<this>());
	readonly onDidChange = this.changed.event;

	constructor(
		container: HTMLElement,
		private readonly options: IWorkbenchButtonBarOptions = {},
		@IContextMenuService private readonly menus: IContextMenuService,
	) {
		super(container, options);
		this._register(trackActionExecution(this.runner, options));
		if (options.disableWhileRunning) {
			const setBusy = (id: string, busy: boolean) => {
				if (busy) this.running.add(id);
				else this.running.delete(id);
				for (const button of this.buttons) {
					if (this.actionIds.get(button) === id) button.busy = busy;
				}
			};
			this._register(this.onWillRun(({ action }) => setBusy(action.id, true)));
			this._register(this.onDidRun(({ action }) => setBusy(action.id, false)));
		}
	}

	update(primary: readonly IAction[], secondary: readonly IAction[] = []): void {
		const focused = this.buttons.findIndex(item => item.element.contains(this.element.ownerDocument.activeElement));
		const focusedId = focused >= 0 ? this.actionIds.get(this.buttons[focused]) : undefined;
		this.clear();
		for (const item of primary) {
			if (item instanceof Separator) continue;
			if (this.options.renderSecondaryActions === false && this.buttons.length) break;
			const children = item instanceof SubmenuAction ? item.actions : undefined;
			if (children && !children.length) continue;
			this.renderButton(children?.[0] ?? item, item instanceof SubmenuAction ? item : undefined);
		}
		if (secondary.length && this.options.renderSecondaryActions !== false) {
			const more = this.addButton({
				...defaultButtonStyles, presentation: 'secondary', size: this.options.small ? 'small' : 'standard',
				label: localize('button.moreActions', 'More Actions...'), icon: Lxicon.ellipsis, iconOnly: true,
			});
			more.setTitle(more.label);
			this.buttonStore.add(new DropdownMenu(more.element, secondary, this.menus, () => ({
				actionRunner: this.runner, getActionsContext: () => this.options.actionContext, skipTelemetry: this.tracksCommands,
			})));
		}
		if (focused >= 0) {
			const index = this.buttons.findIndex(button => this.actionIds.get(button) === focusedId);
			this.focus(index >= 0 ? index : Math.min(focused, this.buttons.length - 1));
		}
		this.changed.fire(this);
	}

	private get tracksCommands(): boolean {
		return !!(this.options.telemetrySource && this.options.telemetryService);
	}

	private renderButton(action: IAction, submenu?: SubmenuAction): void {
		const children = submenu?.actions;
		const index = this.buttons.length;
		const config = this.options.buttonConfigProvider?.(action, index);
		const options: IButtonOptions = {
			...defaultButtonStyles,
			label: config?.customLabel ?? action.label,
			iconOnly: config?.showLabel === false,
			size: this.options.small ? 'small' : 'standard',
			presentation: (config?.isSecondary ?? index > 0) ? 'secondary' : 'primary',
		};
		const control = children && children.length > 1 ? this.addButtonWithDropdown({
			...options, contextMenuProvider: this.menus, actionRunner: this.runner, actionContext: this.options.actionContext,
			skipTelemetry: this.tracksCommands,
			actions: config?.includePrimaryInDropdown ? children : children.slice(1),
			addPrimaryActionToDropdown: false,
		}) : this.addButton(options);
		this.actionIds.set(control, action.id);
		control.busy = this.running.has(action.id);
		const button = control instanceof Button ? control : control.primaryButton;
		if (config?.customClass) button.element.classList.add(config.customClass);
		const spinner = config?.showSpinner ? createLoadingSpinner(this.element.ownerDocument) : undefined;
		spinner?.classList.add('ash-button-leading-spinner');
		if (config?.showIcon || spinner) button.element.classList.add('ash-button-with-leading-icon');
		const customLabel = config?.customLabelObs;
		const sync = (value?: string) => {
			const label = value ?? config?.customLabel ?? action.label;
			button.label = label;
			button.icon = config?.showIcon && !spinner ? action.icon : undefined;
			button.setTitle(action.tooltip || label, action.id, action.keybinding);
			button.checked = action.checked;
			button.enabled = submenu?.enabled !== false && action.enabled;
			if (control instanceof ButtonWithDropdown) {
				control.dropdownButton.enabled = submenu?.enabled !== false && !!children?.some((child, i) => (i > 0 || config?.includePrimaryInDropdown) && child.enabled);
			}
			if (spinner) button.element.prepend(spinner);
		};
		if (customLabel) {
			this.buttonStore.add(autorun(reader => sync(customLabel.read(reader))));
		} else sync();
		for (const item of children ?? [action]) {
			if (item.onDidChange) this.buttonStore.add(item.onDidChange(() => sync(customLabel?.get())));
		}
		this.buttonStore.add(control.onDidClick(() => {
			if (button.enabled && !control.busy) void this.runner.run(action, this.options.actionContext);
		}));
	}
}

export interface IMenuWorkbenchButtonBarOptions extends IWorkbenchButtonBarOptions {
	readonly menuOptions?: IMenuActionOptions;
	readonly toolbarOptions?: IToolBarRenderOptions;
	readonly contextKeyService?: IContextKeyService;
}

/** Keeps a button group synchronized with the contributions in one menu scope. */
export class MenuWorkbenchButtonBar extends WorkbenchButtonBar {
	constructor(
		container: HTMLElement,
		menuId: MenuId,
		options: IMenuWorkbenchButtonBarOptions | undefined,
		@IMenuService menuService: IMenuService,
		@IContextMenuService menus: IContextMenuService,
		@IInstantiationService services: IInstantiationService,
	) {
		super(container, {
			...options,
			telemetryService: options?.telemetryService ?? (options?.telemetrySource ? services.getOptional(ITelemetryService) : undefined),
		}, menus);
		const menu = this._register(menuService.createMenu(menuId, options?.contextKeyService, { emitEventsForSubmenuChanges: true }));
		const layout = options?.toolbarOptions;
		const update = () => {
			const { primary, secondary } = getActionBarActions(menu.getActions(options?.menuOptions), layout?.primaryGroup, layout?.shouldInlineSubmenu);
			super.update(primary, secondary);
		};
		this._register(menu.onDidChange(update));
		update();
	}

	override update(): never {
		throw new Error('MenuWorkbenchButtonBar actions are owned by its MenuId');
	}
}
