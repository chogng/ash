import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import type { Button, IButtonOptions } from '../../../../base/browser/ui/button/button.js';
import { ContextViewHideReason } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import type { IAction } from '../../../../base/common/actions.js';
import type { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';

/** A dropdown action rendered as a Sessions title. The owner supplies the current target's actions. */
export class TitleMenuActionViewItem extends DropdownMenuActionViewItem {
	private host?: HTMLElement;

	constructor(action: IAction, getActions: () => readonly IAction[], contextMenus: IContextMenuService) {
		super(action, getActions, {
			showContextMenu: delegate => contextMenus.showContextMenu({
				...delegate,
				iconPlacement: 'leading-with-trailing-check',
				onHide: (cancelled, reason) => {
					delegate.onHide?.(cancelled, reason);
					if (reason === ContextViewHideReason.Escape && this.host?.isConnected) this.focus();
				},
			}),
		}, { buttonStyles: defaultButtonStyles, buttonPresentation: 'quiet', iconOnly: true });
	}

	protected override createButton(container: HTMLElement, options: IButtonOptions): Button {
		this.host = container;
		const button = super.createButton(container, options);
		this._register(addDisposableListener(button.element, 'keydown', event => {
			if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
			stopEvent(event);
			this.show(true);
		}));
		return button;
	}
}
