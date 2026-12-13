import { h } from '../../../base/browser/dom.js';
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
