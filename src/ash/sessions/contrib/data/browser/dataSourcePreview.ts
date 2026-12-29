import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { DataModel } from '../common/dataModel.js';
import { labels } from './dataLabels.js';

const pageRows = 100;
const pageColumns = 32;

/** Show original values without applying dashboard filters or evaluating formulas. */
export class DataSourcePreview extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly controls = this._register(new DisposableStore());
	private row = 0;
	private column = 0;

	constructor(private readonly doc: Document, private readonly source: DataModel, private readonly renderComment?: (header: HTMLElement, lifetime: DisposableStore) => void) {
		super();
		this.domNode = h(doc, 'section', { className: 'ash-data-source-preview', attributes: { 'aria-label': labels.source, tabindex: '0' } });
		this._register(toDisposable(() => this.domNode.remove()));
		this._register(autorun(reader => {
			source.version.read(reader);
			this.row = this.column = 0;
			this.render();
		}));
	}

	private render(): void {
		const { source, doc, domNode } = this;
		this.controls.clear();
		domNode.replaceChildren();
		const header = h(doc, 'div', { className: 'ash-data-summary' });
		for (const axis of ['row', 'column'] as const) {
			const count = axis === 'row' ? source.rows.length : source.columnCount;
			const size = axis === 'row' ? pageRows : pageColumns;
			const label = axis === 'row' ? labels.rows : labels.columns;
			const start = this[axis];
			const group = h(doc, 'div', { className: 'ash-data-pages' });
			const button = (delta: number) => {
				if (count <= size) return;
				const back = delta < 0;
				this.controls.add(new Button(group, {
					...defaultButtonStyles, label: label + ' ' + (back ? labels.previousPage : labels.next),
					iconOnly: true, icon: back ? Lxicon.arrowLeft : Lxicon.arrowRight, presentation: 'quiet',
					enabled: back ? start > 0 : start + size < count,
					onClick: () => {
						this[axis] += delta * size;
						this.render();
						domNode.focus();
					},
				}));
			};
			button(-1);
			group.append(h(doc, 'span', {}, label + ' ' + (count <= size ? count : (start + 1) + '–' + Math.min(start + size, count) + ' / ' + count)));
			button(1);
			header.append(group);
		}
		this.renderComment?.(header, this.controls);
		const table = h(doc, 'table', { attributes: { 'aria-label': labels.source } });
		for (const [index, values] of this.visibleRows().entries()) {
			const row = table.insertRow();
			for (const value of values) {
				row.append(index === 0 && source.analysis.header
					? h(doc, 'th', { attributes: { scope: 'col' } }, value) : h(doc, 'td', {}, value));
			}
		}
		domNode.append(header, table);
		domNode.scrollTop = domNode.scrollLeft = 0;
	}

	private visibleRows() {
		const page = this.source.rows.slice(this.row, this.row + pageRows);
		if (this.row > 0 && this.source.analysis.header) page.unshift(this.source.rows[0]);
		return page.map(row => row.slice(this.column, this.column + pageColumns));
	}

	public getAccessibleContent(): string {
		return this.visibleRows().map(row => row.join('\t')).join('\n');
	}
}
