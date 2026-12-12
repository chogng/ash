import { attr, child, children } from './docxDocument.js';
import { color, type DocxStyles, enabled, twips } from './docxStyles.js';

const edges = ['top', 'bottom', 'left', 'right'] as const;

function width(node: Element | undefined): string | undefined {
	const unit = attr(node, 'type');
	const value = attr(node, 'w');
	if (!value || unit === 'auto' || unit === 'nil') return;
	const size = unit === 'pct' ? Number(value) / 50 : twips(value);
	if (size > 0 && Number.isFinite(size)) return unit === 'pct' ? Math.min(100, size) + '%' : size + 'px';
}

function first(nodes: (Element | undefined)[], name: string): Element | undefined {
	for (const node of nodes) {
		const value = child(node, name);
		if (value) return value;
	}
	return undefined;
}

function span(value: string | undefined, fallback = 1): number {
	const result = Number(value);
	return Number.isInteger(result) && result > 0 && result <= 1000 ? result : fallback;
}

function formatEdge(cell: HTMLTableCellElement, edge: string, border: Element | undefined, inset: Element | undefined): void {
	const kind = attr(border);
	if (border && kind && !['none', 'nil'].includes(kind)) {
		const weight = Math.min(12, Number(attr(border, 'sz') ?? 4) / 8);
		const style = kind === 'double' ? 'double' : kind === 'dotted' ? 'dotted' : kind.toLowerCase().includes('dash') ? 'dashed' : 'solid';
		cell.style.setProperty('border-' + edge, weight + 'pt ' + style + ' ' + (color(attr(border, 'color')) ?? 'black'));
	}
	if (inset) cell.style.setProperty('padding-' + edge, Math.max(0, twips(attr(inset, 'w'))) + 'px');
}

export function renderTable(doc: Document, node: Element, styles: DocxStyles, blocks: (node: Element) => HTMLElement[]): HTMLTableElement {
	const table = doc.createElement('table');
	const properties = child(node, 'tblPr');
	const chain = styles.chain(attr(child(properties, 'tblStyle'))).reverse();
	const defaults = [properties, ...chain.map(s => child(s, 'tblPr'))];
	const look = child(properties, 'tblLook');
	const rules = chain.flatMap(s => children(s, 'tblStylePr'));
	const columns = children(child(node, 'tblGrid'), 'gridCol');
	const grid = doc.createElement('colgroup');
	const widths = columns.map(col => Math.max(0, twips(attr(col, 'w'))));
	const total = widths.reduce((sum, size) => sum + size, 0);
	if (total > 0) {
		for (const size of widths) {
			const col = doc.createElement('col');
			col.style.width = 100 * size / total + '%';
			grid.append(col);
		}
		table.append(grid);
	}
	table.style.width = width(first(defaults, 'tblW')) ?? (total ? total + 'px' : '100%');
	const align = attr(first(defaults, 'jc'));
	if (align === 'center' || align === 'right') table.style.marginLeft = 'auto';
	else table.style.marginLeft = twips(attr(first(defaults, 'tblInd'), 'w')) + 'px';
	if (align === 'center') table.style.marginRight = 'auto';
	const spacing = twips(attr(first(defaults, 'tblCellSpacing'), 'w'));
	if (spacing > 0) {
		table.style.borderCollapse = 'separate';
		table.style.borderSpacing = spacing + 'px';
	}
	const merged = new Map<number, HTMLTableCellElement>();
	const rows = children(node, 'tr');
	let repeating = true;
	for (const [rowIndex, tr] of rows.entries()) {
		const row = table.insertRow();
		const rowProps = child(tr, 'trPr');
		const rowDefaults = [child(tr, 'tblPrEx'), ...defaults];
		const height = child(rowProps, 'trHeight');
		if (twips(attr(height)) > 0) row.style.height = twips(attr(height)) + 'px';
		if (enabled(child(rowProps, 'cantSplit')) || attr(height, 'hRule') === 'exact') row.dataset.keep = '';
		repeating = repeating && enabled(child(rowProps, 'tblHeader'));
		if (repeating) row.dataset.repeat = '';
		let column = span(attr(child(rowProps, 'gridBefore')), 0);
		if (column) row.insertCell().colSpan = column;
		const active = new Set<number>();
		for (const tc of children(tr, 'tc')) {
			const props = child(tc, 'tcPr');
			const count = span(attr(child(props, 'gridSpan')));
			const merge = child(props, 'vMerge');
			const previous = merged.get(column);
			if (merge) active.add(column);
			if (merge && attr(merge) !== 'restart' && previous && previous.colSpan === count) {
				previous.rowSpan++;
				column += count;
				continue;
			}
			const cell = row.insertCell();
			cell.dataset.column = String(column);
			if (merge) merged.set(column, cell);
			cell.colSpan = count;
			if (!total) cell.style.width = width(child(props, 'tcW')) ?? '';
			const matches = (key: string) => ['true', '1'].includes(attr(look, key) ?? '');
			const types = [
				rowIndex === 0 && matches('firstRow') && 'firstRow', rowIndex === rows.length - 1 && matches('lastRow') && 'lastRow',
				column === 0 && matches('firstColumn') && 'firstCol', column + count === columns.length && matches('lastColumn') && 'lastCol',
				!matches('noHBand') && ((rowIndex + Number(matches('firstRow'))) % 2 ? 'band2Horz' : 'band1Horz'),
				!matches('noVBand') && (column % 2 ? 'band2Vert' : 'band1Vert'), 'wholeTable',
			];
			const conditions = types.flatMap(type => type ? rules.filter(rule => attr(rule, 'type') === type) : []);
			const formats = [props, ...conditions.concat(chain).map(s => child(s, 'tcPr'))];
			const shading = first(formats, 'shd');
			const fill = color(attr(shading, 'fill')) ?? styles.schemeColor(attr(shading, 'themeFill'));
			if (fill) cell.style.backgroundColor = fill;
			const vertical = attr(first(formats, 'vAlign'));
			cell.style.verticalAlign = vertical === 'center' ? 'middle' : vertical === 'bottom' ? 'bottom' : 'top';
			const borders = formats.map(f => child(f, 'tcBorders'));
			const margins = [...formats.map(f => child(f, 'tcMar')), ...rowDefaults.map(f => child(f, 'tblCellMar'))];
			for (const edge of edges) {
				const outer = edge === 'top' ? !rowIndex : edge === 'bottom' ? rowIndex === rows.length - 1 : edge === 'left' ? !column : column + count >= columns.length;
				const border = first(borders, edge) ?? first(rowDefaults.map(f => child(f, 'tblBorders')), outer ? edge : edge === 'top' || edge === 'bottom' ? 'insideH' : 'insideV');
				formatEdge(cell, edge, border, first(margins, edge));
			}
			for (const entry of tc.children) if (entry !== props) cell.append(...blocks(entry));
			column += count;
		}
		for (const key of merged.keys()) if (!active.has(key)) merged.delete(key);
		const after = span(attr(child(rowProps, 'gridAfter')), 0);
		if (after) row.insertCell().colSpan = after;
	}
	return table;
}

function headerClone(header: HTMLTableRowElement): HTMLTableRowElement {
	const clone = header.cloneNode(true) as HTMLTableRowElement;
	clone.dataset.repeated = '';
	// Only the first occurrence owns an editable position and any footnote references.
	for (const element of clone.querySelectorAll('[data-index], [data-note]')) {
		for (const name of ['contenteditable', 'role', 'aria-label', 'data-index', 'data-note']) element.removeAttribute(name);
	}
	return clone;
}

/** Cut between rows. Carry the grid and open vertical merges forward without copying paragraph identities. */
export function splitTable(table: HTMLTableElement, bottom: number, split: (block: HTMLElement, bottom: number) => HTMLElement | undefined): HTMLTableElement | undefined {
	const rows = Array.from(table.rows);
	const cut = rows.findIndex(row => row.getBoundingClientRect().bottom > bottom + 0.5);
	const headers = rows.filter(row => row.hasAttribute('data-repeat'));
	if (cut < headers.length || cut < 0) return;
	const row = rows[cut];
	const canSplit = !row.hasAttribute('data-keep') && row.getBoundingClientRect().top < bottom
		&& Array.from(row.cells).every(cell => cell.rowSpan === 1) && !table.querySelector('[rowspan]');
	let continuation: HTMLTableRowElement | undefined;
	if (canSplit && !row.style.height) {
		// Plan all cell cuts before moving blocks so one cell cannot change another's measured height.
		const plans = Array.from(row.cells, cell => {
			const blocks = Array.from(cell.children) as HTMLElement[];
			const at = blocks.findIndex(block => block.getBoundingClientRect().bottom > bottom + 0.5);
			return { cell, head: at === -1 ? blocks.length : at, tail: at === -1 ? [] : blocks.slice(at) };
		});
		for (const plan of plans) {
			const first = plan.tail[0];
			if (first?.hasAttribute('data-splittable') && !first.hasAttribute('data-keep')) {
				const fragment = split(first, bottom);
				if (fragment) { plan.tail[0] = fragment; plan.head++; }
			}
		}
		if (plans.some(p => p.head) && plans.some(p => p.tail.length)) {
			continuation = row.cloneNode(false) as HTMLTableRowElement;
			for (const { cell, tail } of plans) {
				const fragment = cell.cloneNode(false) as HTMLTableCellElement;
				fragment.append(...tail);
				continuation.append(fragment);
			}
		}
	}
	const start = cut + Number(!!continuation);
	if (start <= headers.length) return;
	const rest = table.cloneNode(false) as HTMLTableElement;
	const grid = table.querySelector(':scope > colgroup');
	if (grid) rest.append(grid.cloneNode(true));
	const body = rest.createTBody();
	body.append(...headers.map(headerClone));
	if (continuation) body.append(continuation);
	const next = rows[start];
	if (next && !continuation) {
		for (let i = 0; i < start; i++) {
			for (const cell of rows[i].cells) {
				if (i + cell.rowSpan <= start) continue;
				const carry = cell.cloneNode(false) as HTMLTableCellElement;
				carry.rowSpan = cell.rowSpan - (start - i);
				cell.rowSpan = start - i;
				const before = Array.from(next.cells).find(c => Number(c.dataset.column) > Number(cell.dataset.column));
				next.insertBefore(carry, before ?? null);
			}
		}
	}
	body.append(...rows.slice(start));
	return rest;
}
