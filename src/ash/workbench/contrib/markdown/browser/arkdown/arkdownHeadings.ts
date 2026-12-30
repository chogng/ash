import { generateUuid, isUUID } from '../../../../../base/common/uuid.js';
import type { ArkdownEdit, ArkdownNode, ArkdownRange } from './arkdownRuntime.js';

export interface ArkdownHeading {
	readonly start: number;
	readonly level: number;
	readonly label: string;
	readonly slug: string;
	readonly id?: string;
	readonly marker: ArkdownRange;
}

const prefix = 'ash-heading-';

function markerId(node: ArkdownNode): string | undefined {
	const [open, close] = node.children;
	if (open?.kind !== 'raw_html' || close?.kind !== 'raw_html' || close.text !== '</a>' || open.range.end !== close.range.start) return;
	const id = open.text?.match(/^<a id="(ash-heading-[\da-f-]+)">$/iu)?.[1];
	return id && isUUID(id.slice(prefix.length)) ? id : undefined;
}

/** Hide the exact empty anchor even after converting its heading back to a paragraph. */
export function headingContent(node: ArkdownNode): readonly ArkdownNode[] {
	return markerId(node) ? node.children.slice(2) : node.children;
}

function headingText(node: ArkdownNode): string {
	if (node.kind === 'raw_html') return '';
	if (node.kind === 'soft_break' || node.kind === 'hard_break') return ' ';
	return node.text ?? node.children.map(headingText).join('');
}

/** The editor and static renderer share the same ordering, duplicate handling and fragment lookup. */
export class ArkdownHeadings {
	readonly entries: readonly ArkdownHeading[];
	private readonly byFragment = new Map<string, ArkdownHeading>();
	private readonly byStart = new Map<number, ArkdownHeading>();

	constructor(nodes: readonly ArkdownNode[]) {
		const entries: ArkdownHeading[] = [];
		const counters = new Map<string, number>();
		const collect = (node: ArkdownNode): void => {
			if (node.kind !== 'heading') {
				if (node.kind !== 'table') node.children.forEach(collect);
				return;
			}
			const label = headingText(node).trim();
			if (!label) return;
			const base = label.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, '').replace(/\s+/gu, '-') || 'section';
			let count = counters.get(base) ?? 0;
			let slug = count ? base + '-' + count : base;
			while (this.byFragment.has(slug) || slug.startsWith(prefix) && isUUID(slug.slice(prefix.length))) slug = base + '-' + ++count;
			counters.set(base, count + 1);
			const marker = markerId(node);
			const id = marker && !this.byFragment.has(marker) ? marker : undefined;
			const start = node.children[0].range.start;
			const heading = { start: node.range.start, level: node.level ?? 1, label, slug, id, marker: { start, end: marker ? node.children[1].range.end : start } };
			this.byStart.set(node.range.start, heading);
			this.byFragment.set(slug, heading);
			if (id) this.byFragment.set(id, heading);
			entries.push(heading);
		};
		nodes.forEach(collect);
		this.entries = entries;
	}

	at(start: number): ArkdownHeading | undefined { return this.byStart.get(start); }

	resolve(href: string): ArkdownHeading | undefined {
		if (!href.startsWith('#')) return;
		try { return this.byFragment.get(decodeURIComponent(href.slice(1))); }
		catch { return undefined; }
	}

	/** Allocate an ID only on first use. The caller commits both edits in one undo operation. */
	prepare(href: string): { href: string; edit?: ArkdownEdit; } | undefined {
		const heading = this.resolve(href);
		if (!heading) return;
		if (heading.id) return { href: '#' + heading.id };
		const id = prefix + generateUuid();
		return { href: '#' + id, edit: { range: heading.marker, text: '<a id="' + id + '"></a>' } };
	}
}
