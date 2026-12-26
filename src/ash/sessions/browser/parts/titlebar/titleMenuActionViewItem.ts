import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import type { Button, IButtonOptions } from '../../../../base/browser/ui/button/button.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import type { IAction } from '../../../../base/common/actions.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';

export function setupRenameTitleHover(title: HTMLElement, getTooltip?: () => string | undefined) {
	title.classList.add('ash-editable-title');
	return getHoverDelegate().setupDelayedHover(title, () => {
		const name = title.textContent ?? '';
		if (!title.classList.contains('editable')) return { content: getTooltip?.() ?? name };
		const hint = localize('sessions.titlebar.renameHint', 'Double-click to rename');
		return { content: title.scrollWidth > title.clientWidth ? `${name}\n${hint}` : hint };
	});
}

/** A dropdown action rendered as a Sessions title. The owner supplies the current target's actions. */
export class TitleMenuActionViewItem extends DropdownMenuActionViewItem {
	constructor(action: IAction, getActions: () => readonly IAction[], contextMenus: IContextMenuProvider) {
		super(action, getActions, {
			showContextMenu: delegate => contextMenus.showContextMenu({
				...delegate,
				iconPlacement: 'leading-with-trailing-check',
			}),
		}, { buttonStyles: defaultButtonStyles, buttonPresentation: 'quiet', iconOnly: true });
	}

	protected override createButton(container: HTMLElement, options: IButtonOptions): Button {
		const button = super.createButton(container, options);
		this._register(addDisposableListener(button.element, 'keydown', event => {
			if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
			stopEvent(event);
			this.show(true);
		}));
		return button;
	}
}
