import type { IContextMenuProvider } from '../../../base/browser/contextmenu.js';
import { h } from '../../../base/browser/dom.js';
import type { ActionViewItemOptions } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnchorAlignment } from '../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem, type DropdownMenuActions } from '../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import type { IAction } from '../../../base/common/actions.js';
import './catalogPage.css';

/** Measure the editor frame before native scrollbars take space. Custom views scroll inside the column. */
export function createCatalogPage(frame: HTMLElement, label: string, scrollport: HTMLElement | 'overlay') {
	const document = frame.ownerDocument;
	frame.classList.add('ash-catalog-frame');
	if (scrollport !== 'overlay') scrollport.classList.add('ash-catalog-scroll');
	const title = h(document, 'h1', { className: 'ash-sessions-page-title' }, label);
	const toolbar = h(document, 'div', { className: 'ash-catalog-toolbar' });
	const header = h(document, 'header', { className: 'ash-catalog-header' }, title, toolbar);
	const column = h(document, 'div', { className: 'ash-catalog-column' }, header);
	return { column, header, title, toolbar };
}

/** Anchor a catalog toolbar menu to the right edge of its trigger. */
export function createCatalogDropdown(action: IAction, items: DropdownMenuActions, menus: IContextMenuProvider, options: ActionViewItemOptions): DropdownMenuActionViewItem {
	return new DropdownMenuActionViewItem(action, items, {
		showContextMenu: delegate => menus.showContextMenu({ ...delegate, anchorAlignment: AnchorAlignment.Right, gap: 8 }),
	}, { ...options, compactIndicator: true, menuWidth: 'content' });
}
