import './artifactSurface.css';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import type { MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import { getFlatContextMenuActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { getArtifactShortcutItem } from './artifactContextActions.js';
import { IMenuService, type MenuId, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import type { ContextMenuAnchor, IContextMenuDelegate, IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { AnchorPosition, ContextViewHideReason } from '../../../../base/browser/ui/contextview/contextview.js';
import type { IAction } from '../../../../base/common/actions.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';

export class ArtifactMenuInput implements IAction {
	readonly tooltip = '';
	readonly enabled = true;
	constructor(
		readonly id: string, readonly label: string,
		readonly results?: (query: string) => readonly IAction[],
		readonly run: (value: string) => void = () => { },
	) { }
}

export function getArtifactMenuInputItem(action: IAction, options: MenuActionViewItemOptions): ActionViewItem | undefined {
	return action instanceof ArtifactMenuInput ? new ArtifactMenuInputViewItem(action, options) : undefined;
}

class ArtifactMenuInputViewItem extends ActionViewItem {
	private input!: InputBox;

	declare readonly action: ArtifactMenuInput;

	constructor(action: ArtifactMenuInput, private readonly options: MenuActionViewItemOptions) {
		super(action, options);
	}

	override render(container: HTMLElement): void {
		container.classList.add('ash-artifact-menu-input');
		const { action } = this;
		const { results } = action;
		const input = this.input = this._register(results
			? new SessionsSearchBox(container, action.label, { variant: 'embedded' })
			: new InputBox(container, { presentation: 'inline', inputBoxStyles: defaultInputBoxStyles, placeholder: action.label, ariaLabel: action.label }));
		if (results) this._register(input.onDidChange(() => this.options.setMenuActions?.([action, ...results(input.value.trim())])));
		this._register(addDisposableListener(input.inputElement, 'keydown', event => {
			if (!event.isComposing && ['ArrowDown', 'ArrowUp', 'Escape', 'Tab'].includes(event.key)) return;
			event.stopPropagation();
			if (event.key !== 'Enter' || event.isComposing) return;
			event.preventDefault();
			const value = input.value.trim();
			if (!value) return;
			if (results) {
				const first = results(value)[0];
				if (first?.enabled) this.runActionWithContext(first);
			} else this.runActionWithContext(action, value);
		}));
		// ActionBar attaches the row after render. A native host may focus its menu later.
		queueMicrotask(() => {
			const menu = container.closest<HTMLElement>('[role="menu"]');
			if (this.isDisposed || !menu) return;
			if (menu.matches(':focus')) input.focus();
			else this._register(addDisposableListener(menu, 'focus', () => input.focus(), { once: true }));
		});
	}

	override focus(): void { this.input.focus(); }
	override setTabbable(tabbable: boolean): void { this.input.inputElement.tabIndex = tabbable ? 0 : -1; }
}

interface ArtifactMenuOptions {
	readonly menuClassName?: string;
	readonly getCheckedActionsRepresentation?: IContextMenuDelegate['getCheckedActionsRepresentation'];
	readonly submenuClassName?: string;
	readonly getMenuActionViewItem?: IContextMenuDelegate['getActionViewItem'];
}

// Use the Agent Window menu surface for every editor, including nested menus.
export function artifactMenuPresentation(options: ArtifactMenuOptions, delegate?: Pick<IContextMenuDelegate, 'getMenuClassName' | 'getActionViewItem' | 'submenuClassName'>) {
	const getActionViewItem: IContextMenuDelegate['getActionViewItem'] = (action, view) =>
		options.getMenuActionViewItem?.(action, view) ?? delegate?.getActionViewItem?.(action, view) ?? getArtifactMenuInputItem(action, view) ?? getArtifactShortcutItem(action, view);
	const surface = 'ash-artifact-menu';
	return {
		getMenuClassName: () => [surface, options.menuClassName, delegate?.getMenuClassName?.()].filter(Boolean).join(' '),
		submenuClassName: delegate?.submenuClassName ?? (options.submenuClassName ? surface + ' ' + options.submenuClassName : surface),
		getActionViewItem,
		iconPlacement: 'leading-with-trailing-check' as const,
	};
}

export function artifactDropdownProvider(provider: IContextMenuProvider, options: ArtifactMenuOptions = {}): IContextMenuProvider {
	return {
		showContextMenu: delegate => provider.showContextMenu({
			...delegate,
			...artifactMenuPresentation(options, delegate),
			anchorPosition: AnchorPosition.Above,
			gap: delegate.gap ?? 8,
			getCheckedActionsRepresentation: options.getCheckedActionsRepresentation ?? delegate.getCheckedActionsRepresentation,
		}),
	};
}

interface ArtifactContextMenuOptions extends ArtifactMenuOptions {
	getActionsContext(): unknown;
}

type SubmenuResolver = (submenu: SubmenuItemAction) => IAction | undefined;

/** Resolve live controls in their registered positions, before joining the menu groups. */
export function getArtifactContextActions(
	menus: IMenuService, scope: IContextKeyService, id: MenuId, owner: unknown, resolve: SubmenuResolver, commandArg?: unknown,
): IAction[] {
	const groups: [string, IAction[]][] = [];
	for (const [group, items] of menus.getMenuActions(id, { args: commandArg === undefined ? [owner] : [owner, commandArg], preserveEmptySubmenus: true }, scope)) {
		const actions: IAction[] = [];
		for (const item of items) {
			if (item instanceof SubmenuItemAction) {
				const live = resolve(item);
				if (live) actions.push(live);
				else if (item.actions.length) actions.push(item);
			} else actions.push(item);
		}
		if (actions.length) groups.push([group, actions]);
	}
	return getFlatContextMenuActions(groups);
}

type ArtifactContextMenuRequest = {
	readonly menuId?: MenuId;
	readonly contextKeyService?: IContextKeyService;
	/** Extra command input captured for this menu invocation, after the originating editor. */
	readonly commandArg?: unknown;
	readonly menuTarget?: IContextMenuDelegate['menuTarget'];
	readonly anchor: ContextMenuAnchor;
	readonly autoSelectFirstItem?: boolean;
	restoreFocus(): void;
} & (
		| { readonly actions?: readonly IAction[]; readonly resolveSubmenu?: never; }
		| { readonly resolveSubmenu: SubmenuResolver; readonly actions?: never; }
	);

/** Shares menu contributions and presentation lifetime, leaving selection and commands with the editor. */
export class ArtifactContextMenu extends Disposable {
	private readonly presentation = this._register(new MutableDisposable<CancellationTokenSource>());

	constructor(
		private readonly options: ArtifactContextMenuOptions,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IMenuService private readonly menus: IMenuService,
	) {
		super();
	}

	public show(request: ArtifactContextMenuRequest): void {
		this.hide();
		const source = new CancellationTokenSource();
		this.presentation.value = source;
		const context = this.options.getActionsContext();
		const id = request.menuId ?? Menus.ArtifactContext;
		const scope = request.contextKeyService ?? this.contextKeys;
		const resolve = request.resolveSubmenu;
		this.contextMenus.showContextMenu({
			...resolve ? {
				getActions: () => getArtifactContextActions(this.menus, scope, id, context, resolve, request.commandArg),
			} : {
				menuId: id, contextKeyService: scope,
				menuActionOptions: request.commandArg === undefined ? { shouldForwardArgs: true } : { args: [context, request.commandArg] },
				getActions: () => request.actions ?? [],
			},
			getAnchor: () => request.anchor,
			autoSelectFirstItem: request.autoSelectFirstItem,
			menuTarget: request.menuTarget,
			getActionsContext: () => context,
			...artifactMenuPresentation(this.options),
			cancellationToken: source.token,
			onHide: (_didCancel, reason) => {
				const cancelled = source.token.isCancellationRequested;
				if (this.presentation.value === source) this.presentation.clear();
				// Hiding a workspace or disposing it must not take focus back from the next editor.
				if (!cancelled && !this.isDisposed && (reason === undefined || reason === ContextViewHideReason.Escape || reason === ContextViewHideReason.Programmatic)) request.restoreFocus();
			},
		});
	}

	public hide(): void {
		this.presentation.value?.cancel();
		this.presentation.clear();
	}

	protected override disposeCore(): void {
		this.hide();
		super.disposeCore();
	}
}
