import { renderWorkbenchMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { sanitizeHtmlToFragment } from '../../../../base/browser/domSanitize.js';
import { defaultDocsTypography } from '../../../../workbench/contrib/markdown/common/arkdownTypography.js';
import { writeWordContent } from '../../../../../../extensions/office/browser/word/api.js';

/** Generated replies are untrusted. Never fetch a URL while publishing a document. */
export function createDocsPackage(markdown: string, owner: Document): Uint8Array {
	const content = owner.createElement('article');
	if (markdown) {
		const fragment = sanitizeHtmlToFragment(renderWorkbenchMarkdown(markdown), {
			ownerDocument: owner,
			config: { allowedMediaProtocols: { override: [] }, allowedLinkProtocols: { override: ['https', 'http', 'mailto'] } },
		});
		for (const image of fragment.querySelectorAll('img')) {
			image.replaceWith(image.alt);
		}
		// Whitespace between rendered blocks must not become blank Word paragraphs.
		for (const container of [fragment, ...fragment.querySelectorAll('blockquote, li')]) {
			for (const node of [...container.childNodes]) {
				if (node.nodeType === 3 && !node.textContent?.trim()) {
					node.remove();
				}
			}
		}
		content.append(fragment);
	}
	return writeWordContent(content, defaultDocsTypography, new AbortController().signal);
}
