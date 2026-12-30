import { renderMarkdown } from '../../../../../../base/browser/markdownRenderer.js';
import type { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import type { UserInputPreview } from '../../../../../../platform/agentHost/common/agent.js';
import { createServiceIdentifier } from '../../../../../../platform/instantiation/common/instantiation.js';

/** Windows opt in to local, read-only renderers. Unknown previews fall back to the option text. */
export class ChatQuestionPreviews extends Map<string, (value: string, document: Document, lifetime: DisposableStore) => HTMLElement | undefined> {
	declare readonly _serviceBrand: undefined;
}
export const IChatQuestionPreviews = createServiceIdentifier<ChatQuestionPreviews>('chatQuestionPreviews');

export function renderQuestionPreview(preview: UserInputPreview, document: Document, lifetime: DisposableStore, renderers?: Pick<ChatQuestionPreviews, 'get'>): HTMLElement | undefined {
	if (preview.kind !== 'markdown') return renderers?.get(preview.kind)?.(preview.value, document, lifetime);
	// A preview is part of a button. No links, media, commands or nested controls.
	return lifetime.add(renderMarkdown({ value: preview.value }, {
		ownerDocument: document,
		sanitizerConfig: {
			allowedTags: { override: ['p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'ul', 'ol', 'li', 'blockquote'] },
			allowedAttributes: { override: [] },
			remoteImageIsAllowed: () => false,
		},
	})).element;
}
