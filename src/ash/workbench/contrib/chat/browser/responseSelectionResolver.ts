import type { ChatListItemRenderer } from './widget/chatListRenderer.js';

export const chatTextInputSelector = 'textarea, [role="textbox"], [contenteditable="true"]';
export const chatSelectionInputSelector = `input, ${chatTextInputSelector}, .stanza-editor`;

export function getTranscriptSelection(transcript: Element): Selection | undefined {
	const selection = transcript.ownerDocument.getSelection();
	if (!selection || selection.isCollapsed || !selection.rangeCount) return undefined;
	for (let index = 0; index < selection.rangeCount; index++) {
		if (!transcript.contains(selection.getRangeAt(index).commonAncestorContainer)) return undefined;
	}
	return selection;
}

export function getSelectedMarkdown(row: ChatListItemRenderer | undefined, ranges: readonly Range[]): HTMLElement | undefined {
	const markdown = row?.markdownPart?.domNode;
	const reasoning = row?.thinkingPart?.domNode;
	if (markdown && (!row?.toolGroupPart || row.toolGroupPart.expanded) && (!reasoning || reasoning.open) && ranges.every(range => markdown.contains(range.commonAncestorContainer))
		&& !Array.from(markdown.querySelectorAll(chatSelectionInputSelector)).some(input => ranges.some(range => range.intersectsNode(input)))) {
		return markdown;
	}
}

/** Resolves a nonempty native selection within a single rendered reply or open reasoning block. */
export function resolveResponseSelection(range: Range, text: string, getRow: (node: Node) => ChatListItemRenderer | undefined) {
	if (!text.trim()) return undefined;
	const row = getRow(range.startContainer);
	if (!row || row.item.type !== 'agentMessage' && row.item.type !== 'reasoning' && !row.item.toolGroup?.reasoning) return undefined;
	const body = getSelectedMarkdown(row, [range]);
	if (!body) return undefined;
	return { row: row.element, body, turnId: row.item.sideChatTurnId };
}
