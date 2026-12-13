import { h } from '../../../base/browser/dom.js';
import './catalogPage.css';

/** The host owns scrolling. Place filters before the trailing action group in the toolbar. */
export function createCatalogPage(document: Document, label: string) {
	const title = h(document, 'h1', { className: 'ash-sessions-page-title' }, label);
	const toolbar = h(document, 'div', { className: 'ash-catalog-toolbar' });
	const header = h(document, 'header', { className: 'ash-catalog-header' }, title, toolbar);
	const column = h(document, 'div', { className: 'ash-catalog-column' }, header);
	return { column, header, title, toolbar };
}
