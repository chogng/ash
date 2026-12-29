import type { ContextMenuAnchor, IContextMenuDelegate, IContextMenuProvider } from '../../../../../base/browser/contextmenu.js';
import { AnchorPosition, ContextViewHideReason } from '../../../../../base/browser/ui/contextview/contextview.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';

export interface ArtifactMenuOptions {
	readonly menuClassName?: string;
	readonly getCheckedActionsRepresentation?: IContextMenuDelegate['getCheckedActionsRepresentation'];
	readonly submenuClassName?: string;
	readonly getMenuActionViewItem?: IContextMenuDelegate['getActionViewItem'];
}

// Use the Agent Window menu surface for every editor, including nested menus.
export function artifactMenuPresentation(options: ArtifactMenuOptions, delegate?: Pick<IContextMenuDelegate, 'getMenuClassName' | 'getActionViewItem' | 'submenuClassName'>) {
	const getActionViewItem: IContextMenuDelegate['getActionViewItem'] = (action, view) =>
		options.getMenuActionViewItem?.(action, view) ?? delegate?.getActionViewItem?.(action, view);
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
