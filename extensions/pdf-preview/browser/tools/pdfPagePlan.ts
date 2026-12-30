import type { PdfPlanPage } from '../../../../sdk/builtin-editor/pdf.js';

export const maximumPlanPages = 2000;

export type PlannedPage = PdfPlanPage & { readonly id: number; };

interface PlanState {
	readonly pages: readonly PlannedPage[];
	readonly selection: ReadonlySet<number>;
}

/** A plan never mutates the source documents. Moving a copy preserves its instance ID. */
export class PdfPagePlan {
	private sequence = 0;
	private state: PlanState;
	private readonly past: PlanState[] = [];
	private readonly future: PlanState[] = [];

	constructor(count: number, visiblePage: number) {
		const pages = this.sourcePages(1, count);
		this.state = { pages, selection: new Set([pages[visiblePage - 1].id]) };
	}

	public get pages(): readonly PlannedPage[] { return this.state.pages; }
	public get selected(): readonly PlannedPage[] { return this.pages.filter(page => this.state.selection.has(page.id)); }
	public get canUndo(): boolean { return !!this.past.length; }
	public get canRedo(): boolean { return !!this.future.length; }

	public select(items: readonly PlannedPage[]): void {
		this.state = { ...this.state, selection: new Set(items.map(item => item.id)) };
	}

	private sourcePages(source: number, count: number): PlannedPage[] {
		return Array.from({ length: count }, (_, index) => ({ kind: 'page', id: ++this.sequence, source, page: index + 1, rotation: 0 }));
	}

	private commit(pages: readonly PlannedPage[], selection = this.state.selection): void {
		if (!pages.length || pages.length > maximumPlanPages || pages.every((page, index) => page === this.pages[index]) && pages.length === this.pages.length) { return; }
		this.past.push(this.state);
		if (this.past.length > 100) { this.past.shift(); }
		this.future.length = 0;
		this.state = { pages, selection };
	}

	public history(direction: 'undo' | 'redo'): void {
		const [from, to] = direction === 'undo' ? [this.past, this.future] : [this.future, this.past];
		const previous = from.pop();
		if (!previous) { return; }
		to.push(this.state);
		this.state = previous;
	}

	public append(sources: readonly { source: number; count: number; }[]): void {
		const added = sources.flatMap(s => this.sourcePages(s.source, s.count));
		this.commit([...this.pages, ...added], new Set(added.map(p => p.id)));
	}

	public rotate(): void {
		this.commit(this.pages.map(page => !this.state.selection.has(page.id) ? page : page.kind === 'blank'
			? { ...page, width: page.height, height: page.width }
			: { ...page, rotation: (page.rotation + 90) % 360 }));
	}

	public remove(): void {
		const next = this.pages.filter(p => !this.state.selection.has(p.id));
		if (!next.length) { return; }
		const first = this.pages.findIndex(p => this.state.selection.has(p.id));
		this.commit(next, new Set([next[Math.min(first, next.length - 1)]?.id]));
	}

	public insertBlank(width: number, height: number): void {
		const after = this.selected.at(-1);
		const index = after ? this.pages.indexOf(after) + 1 : this.pages.length;
		const blank: PlannedPage = { kind: 'blank', id: ++this.sequence, width, height };
		this.commit([...this.pages.slice(0, index), blank, ...this.pages.slice(index)], new Set([blank.id]));
	}

	public move(direction: -1 | 1): void {
		const pages = [...this.pages];
		for (let step = 0; step < pages.length - 1; step++) {
			const index = direction === -1 ? step + 1 : pages.length - 2 - step;
			const neighbor = index + direction;
			if (this.state.selection.has(pages[index].id) && !this.state.selection.has(pages[neighbor].id)) {
				[pages[index], pages[neighbor]] = [pages[neighbor], pages[index]];
			}
		}
		this.commit(pages);
	}

	public duplicate(): void {
		const last = this.selected.at(-1);
		if (last) { this.drop(this.pages.indexOf(last), this.pages.indexOf(last) + 1, true); }
	}

	/** The insertion boundary is in the old list, before any rows are removed. */
	public drop(sourceIndex: number, boundary: number, copy: boolean): void {
		const source = this.pages[sourceIndex];
		if (!source) { return; }
		const moving = this.state.selection.has(source.id) ? this.selected : [source];
		const inserted = copy ? moving.map(p => ({ ...p, id: ++this.sequence })) : moving;
		const remove = new Set(copy ? [] : moving);
		const keep = (page: PlannedPage) => !remove.has(page);
		const pages = [...this.pages.slice(0, boundary).filter(keep), ...inserted, ...this.pages.slice(boundary).filter(keep)];
		this.commit(pages, new Set(inserted.map(p => p.id)));
	}

	/** Only send sources actually used in this export. A subset may exclude the initial document. */
	public export(selectedOnly: boolean): { sources: number[]; pages: PdfPlanPage[]; } {
		const sources: number[] = [];
		const pages = (selectedOnly ? this.selected : this.pages).map((p): PdfPlanPage => {
			if (p.kind === 'blank') { return { kind: 'blank', width: p.width, height: p.height }; }
			if (!sources.includes(p.source)) { sources.push(p.source); }
			return { kind: 'page', source: sources.indexOf(p.source) + 1, page: p.page, rotation: p.rotation };
		});
		return { sources, pages };
	}
}

/** Empty means all physical pages, provided that the operation allows that many. */
export function parsePdfPages(input: string, pageCount: number, limit: number): number[] | undefined {
	if (!input.trim()) { return pageCount <= limit ? [] : undefined; }
	const pages = new Set<number>();
	for (const part of input.split(/[,\uff0c]/)) {
		const match = /^(\d+)(?:\s*[-\u2013]\s*(\d+))?$/.exec(part.trim());
		if (!match) { return; }
		const start = Number(match[1]);
		const end = Number(match[2] ?? match[1]);
		if (start < 1 || end < start || end > pageCount || end - start >= limit) { return; }
		for (let page = start; page <= end; page++) {
			pages.add(page);
			if (pages.size > limit) { return; }
		}
	}
	return [...pages];
}
