import type { IContextMenuProvider } from '../../../base/browser/contextmenu.js';
import { h } from '../../../base/browser/dom.js';
import type { ActionViewItemOptions } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnchorAlignment } from '../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem, type DropdownMenuActions } from '../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { ScrollableElement } from '../../../base/browser/ui/scrollbar/scrollableElement.js';
import type { IAction } from '../../../base/common/actions.js';
import './catalogPage.css';

function createPageHeader(document: Document, label: string) {
	const title = h(document, 'h1', { className: 'ash-sessions-page-title' }, label);
	const toolbar = h(document, 'div', { className: 'ash-catalog-toolbar' });
	const header = h(document, 'header', { className: 'ash-catalog-header' }, title, toolbar);
	return { header, title, toolbar };
}

/** A fixed header and the scrolling body align independently to the same column. */
export function createCatalogPage(parent: HTMLElement, label: string, headerPosition: 'fixed' | 'scroll' = 'scroll') {
	const { header, title, toolbar } = createPageHeader(parent.ownerDocument, label);
	const column = h(parent.ownerDocument, 'div', { className: 'ash-catalog-column ash-catalog-content' });
	if (headerPosition === 'fixed') {
		header.classList.add('ash-catalog-content');
		parent.append(header);
	} else {
		column.append(header);
	}
	const scroll = new ScrollableElement(parent, { direction: 'vertical', tabIndex: -1 });
	scroll.element.classList.add('ash-catalog-scroll');
	scroll.append(column);
	return { scroll, column, header, title, toolbar };
}

/** Anchor a catalog toolbar menu to the right edge of its trigger. */
export function createCatalogDropdown(action: IAction, items: DropdownMenuActions, menus: IContextMenuProvider, options: ActionViewItemOptions): DropdownMenuActionViewItem {
	return new DropdownMenuActionViewItem(action, items, {
		showContextMenu: delegate => menus.showContextMenu({ ...delegate, anchorAlignment: AnchorAlignment.Right, gap: 8 }),
	}, { ...options, compactIndicator: true, menuWidth: 'content' });
}
