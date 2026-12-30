import type { ArkdownNode, ArkdownRange } from './arkdownRuntime.js';

interface ArkdownLinkRange {
	readonly outer: ArkdownRange;
	readonly label: ArkdownRange;
	readonly url?: string;
}

/** Edit the whole existing link, even when the selection only covers part of its formatted label. */
export function arkdownTextLink(nodes: readonly ArkdownNode[], selection: ArkdownRange, source: string): ArkdownLinkRange | undefined {
	const { start, end } = selection;
	const contains = (node: ArkdownNode) => node.range.start <= start && node.range.end >= end;
	const intersects = (node: ArkdownNode) => node.range.start < end && node.range.end > start;
	let parent = nodes.find(contains);
	while (parent) {
		if (['image', 'code', 'code_block', 'raw_html', 'inline_math', 'display_math'].includes(parent.kind)) return;
		if (parent.kind === 'link') {
			if (!parent.destination || !parent.children.length || parent.children.some(child => child.kind === 'image')) return;
			const outer = parent.range;
			const label = { start: parent.children[0].range.start, end: parent.children.at(-1)!.range.end };
			if (start < label.start || end > label.end) return;
			return { outer, label, url: parent.destination };
		}
		const child = parent.children.find(contains);
		if (!child) break;
		parent = child;
	}
	if (!parent || start === end || !['paragraph', 'heading', 'table_cell', 'item', 'text', 'strong', 'emphasis', 'strikethrough', 'underline', 'highlight', 'text_color', 'comment'].includes(parent.kind)) return;
	const conflicts = (node: ArkdownNode): boolean => intersects(node) && (
		['link', 'image', 'paragraph', 'heading', 'list', 'table', 'raw_html'].includes(node.kind) ||
		node.kind !== 'text' && (node.range.start < start || node.range.end > end) || node.children.some(conflicts)
	);
	if (parent.children.some(conflicts) || !source.slice(start, end).trim()) return;
	return { outer: selection, label: selection };
}
