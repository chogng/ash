import type { ContextMenuAnchor, IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { ContextViewHideReason } from '../../../../../base/browser/ui/contextview/contextview.js';
import { MenuActionViewItem } from '../../../../../base/browser/ui/menu/menu.js';
import type { ResolvedKeybinding } from '../../../../../base/common/keybindings.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { Menus } from '../../../../browser/menus.js';

export interface ArtifactMenuAction extends IAction {
	readonly keybinding?: ResolvedKeybinding;
}

export interface ArtifactMenuOptions {
	readonly appearance?: 'canvas';
	readonly menuClassName?: string;
	readonly submenuClassName?: string;
	readonly getMenuActionViewItem?: IContextMenuDelegate['getActionViewItem'];
}

// Use the Agent Window menu surface for every editor, including nested menus.
export function artifactMenuPresentation(options: ArtifactMenuOptions, delegate?: Pick<IContextMenuDelegate, 'getActionViewItem' | 'submenuClassName'>) {
	const getActionViewItem: IContextMenuDelegate['getActionViewItem'] = (action: ArtifactMenuAction, view) => {
		const custom = options.getMenuActionViewItem?.(action, view) ?? delegate?.getActionViewItem?.(action, view);
		if (custom || !action.keybinding) return custom;
		return new MenuActionViewItem(action, { ...view, getKeyBinding: () => action.keybinding });
	};
	const surface = options.appearance === 'canvas' ? 'ash-canvas-editor-menu' : 'ash-artifact-menu';
	return {
		getMenuClassName: () => options.menuClassName ? surface + ' ' + options.menuClassName : surface,
		submenuClassName: delegate?.submenuClassName ?? (options.submenuClassName ? surface + ' ' + options.submenuClassName : surface),
		getActionViewItem,
		iconPlacement: 'leading-with-trailing-check' as const,
	};
}

interface ArtifactContextMenuOptions extends ArtifactMenuOptions {
	getActionsContext(): unknown;
}

interface ArtifactContextMenuRequest {
	readonly menuTarget?: IContextMenuDelegate['menuTarget'];
	readonly anchor: ContextMenuAnchor;
	readonly actions: readonly IAction[];
	readonly autoSelectFirstItem?: boolean;
	restoreFocus(): void;
}

/** Shares menu contributions and presentation lifetime, leaving selection and commands with the editor. */
export class ArtifactContextMenu extends Disposable {
	private readonly presentation = this._register(new MutableDisposable<CancellationTokenSource>());

	constructor(
		private readonly options: ArtifactContextMenuOptions,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
	) {
		super();
	}

	public show(request: ArtifactContextMenuRequest): void {
		this.hide();
		const source = new CancellationTokenSource();
		this.presentation.value = source;
		const context = this.options.getActionsContext();
		this.contextMenus.showContextMenu({
			menuId: Menus.ArtifactContext,
			contextKeyService: this.contextKeys,
			menuActionOptions: { shouldForwardArgs: true },
			getAnchor: () => request.anchor,
			getActions: () => request.actions,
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
