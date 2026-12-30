import { DisposableStore, LRUCache, Lxicon, basename, isCancellationError, toDisposable } from '../../../../sdk/builtin-editor/base.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';
import { defaultCheckboxStyles, defaultListStyles } from '../../../../sdk/builtin-editor/services.js';
import { type Button, Checkbox, List, addDisposableListener, h } from '../../../../sdk/builtin-editor/ui.js';
import type { PdfDocumentModel } from '../pdfDocumentModel.js';
import { PdfPagePlan, type PlannedPage, maximumPlanPages } from './pdfPagePlan.js';
import { PdfTool, type PdfToolHost, block } from './pdfTool.js';
import { PdfToolPreview } from './pdfToolPreview.js';

export class PdfOrganizer extends PdfTool {
	private readonly documents: PdfDocumentModel[] = [this.model];
	private readonly extras = this._register(new DisposableStore());
	private readonly thumbnails = new LRUCache<string, Blob>(64);
	private readonly rows = new Map<HTMLElement, DisposableStore>();
	private readonly preview: PdfToolPreview;
	private readonly summary: HTMLElement;
	private readonly list: List<PlannedPage>;
	private plan: PdfPagePlan;
	private readonly includeAttachments: Checkbox;
	private readonly up: Button;
	private readonly down: Button;
	private readonly remove: Button;
	private readonly rotate: Button;
	private readonly duplicate: Button;
	private readonly blank: Button;
	private readonly undo: Button;
	private readonly redo: Button;
	private readonly reset: Button;
	private readonly extract: Button;
	private readonly create: Button;
	private readonly add: Button;
	private selectionSync = false;

	constructor(parent: HTMLElement, host: PdfToolHost) {
		super(parent, host);
		const { pageCount } = this.model.current!;
		this.plan = new PdfPagePlan(Math.min(pageCount, maximumPlanPages), Math.min(host.readerPage, maximumPlanPages));
		const commands = block(parent, 'ash-pdf-tool-actions ash-pdf-plan-commands');
		this.add = this.button(commands, localize('sessions.pdfPreview.tools.add', 'Add PDFs'), () => this.addPdfs());
		this.blank = this.button(commands, localize('sessions.pdfPreview.tools.blank', 'Insert blank page'), () => this.addBlank());
		this.up = this.button(commands, localize('sessions.pdfPreview.tools.up', 'Move up'), () => this.change(() => this.plan.move(-1)), Lxicon.arrowUp);
		this.down = this.button(commands, localize('sessions.pdfPreview.tools.down', 'Move down'), () => this.change(() => this.plan.move(1)), Lxicon.arrowDown);
		this.rotate = this.button(commands, localize('sessions.pdfPreview.tools.rotate', 'Rotate 90° clockwise'), () => this.change(() => this.plan.rotate()), Lxicon.refresh);
		this.duplicate = this.button(commands, localize('sessions.pdfPreview.tools.duplicate', 'Duplicate pages'), () => this.change(() => this.plan.duplicate()), Lxicon.copy);
		this.remove = this.button(commands, localize('sessions.pdfPreview.tools.remove', 'Remove pages'), () => this.change(() => this.plan.remove()), Lxicon.trash);
		this.undo = this.button(commands, localize('sessions.pdfPreview.tools.undo', 'Undo'), () => this.history('undo'));
		this.redo = this.button(commands, localize('sessions.pdfPreview.tools.redo', 'Redo'), () => this.history('redo'));
		this.reset = this.button(commands, localize('sessions.pdfPreview.tools.resetPlan', 'Reset plan'), () => this.resetPlan());
		const content = block(parent, 'ash-pdf-plan-content');
		this.list = this._register(new List<PlannedPage>(content, {
			ariaLabel: localize('sessions.pdfPreview.tools.order', 'Output page order'),
			domFocusable: true, styles: defaultListStyles, multipleSelectionSupport: true,
			loopNavigation: false, keyboardNavigation: true, focusOnMouseMove: false,
			getId: item => String(item.id), getHeight: () => 100,
			accessibilityProvider: { getAriaLabel: item => this.label(item, this.plan.pages.indexOf(item)) },
			renderItem: (item, index, row) => this.render(item, index, row),
			onDidRemoveRow: row => this.release(row),
			reorder: {
				getDragHandle: index => this.list.row(index)?.firstElementChild as HTMLElement | undefined,
				createDragPreview: handle => handle.cloneNode(true) as HTMLElement,
				onReorder: (source, target, position, copy) => {
					if (copy && !this.duplicate.enabled) { return; }
					this.change(() => this.plan.drop(source, target + (position === 'after' ? 1 : 0), copy));
				},
			},
		}));
		this.list.domNode.classList.add('ash-pdf-plan-list');
		this._register(toDisposable(() => { for (const row of this.rows.keys()) { this.release(row); } }));
		const pageArea = block(content, 'ash-pdf-tool-page');
		this.preview = this._register(new PdfToolPreview(pageArea, localize('sessions.pdfPreview.tools.selected', 'Selected page')));
		this.summary = block(pageArea, 'ash-pdf-tool-counter');
		this.summary.setAttribute('role', 'status');
		this._register(this.list.onDidChangeSelection(({ items }) => {
			if (!this.selectionSync) { this.plan.select(items); this.update(); }
		}));
		this._register(addDisposableListener(this.list.element, 'keydown', event => {
			if (event.isComposing) { return; }
			const action = event.key === 'Delete' ? this.remove
				: event.altKey && event.key === 'ArrowUp' ? this.up
					: event.altKey && event.key === 'ArrowDown' ? this.down : undefined;
			if (action) { event.preventDefault(); event.stopImmediatePropagation(); action.element.click(); }
		}, true));
		const footer = block(parent, 'ash-pdf-plan-footer');
		const hints = block(footer, 'ash-pdf-plan-options');
		this.includeAttachments = this._register(new Checkbox(hints, {
			...defaultCheckboxStyles, label: localize('sessions.pdfPreview.tools.attachments', 'Include all attachments from the selected PDFs'),
		}));
		block(hints, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.move', 'Drag to reorder or use Alt+Up and Alt+Down. Shift selects a range.'));
		const outputs = block(footer, 'ash-pdf-tool-actions');
		this.extract = this.button(outputs, localize('sessions.pdfPreview.tools.extract', 'Extract selection'), () => this.export(true));
		this.create = this.button(outputs, localize('sessions.pdfPreview.tools.create', 'Create copy'), () => this.export(false), undefined, true);
		if (pageCount > maximumPlanPages) {
			parent.replaceChildren();
			block(parent, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.limit', 'Organizing is limited to {0} pages per copy.', maximumPlanPages));
		} else { this.change(() => undefined); }
	}

	public override get additionalSources(): number { return this.documents.length - 1; }

	private resetPlan(): void {
		const { pageCount } = this.model.current!;
		this.includeAttachments.checked = false;
		this.thumbnails.clear();
		this.documents.length = 1;
		this.change(() => { this.plan = new PdfPagePlan(pageCount, this.host.readerPage); });
		this.extras.clear();
	}

	public override history(direction: 'undo' | 'redo'): boolean {
		this.change(() => this.plan.history(direction));
		return true;
	}

	private change(update: () => void): void {
		update();
		this.selectionSync = true;
		try {
			this.list.items = this.plan.pages;
			const ids = new Set(this.plan.selected.map(p => p.id));
			const selected = this.plan.pages.flatMap((p, index) => ids.has(p.id) ? [index] : []);
			this.list.setSelection(selected);
			this.list.setActiveIndex(selected[0] ?? -1);
		} finally { this.selectionSync = false; }
		this.update();
	}

	private update(): void {
		const pages = this.plan.pages;
		const selected = this.plan.selected;
		const first = selected[0];
		this.add.enabled = pages.length < maximumPlanPages && this.documents.length < 7;
		this.blank.enabled = pages.length < maximumPlanPages;
		this.remove.enabled = !!first && selected.length < pages.length;
		this.rotate.enabled = !!first;
		this.up.enabled = !!first && selected.some((p, index) => pages[index] !== p);
		this.down.enabled = !!first && selected.some((p, index) => pages[pages.length - selected.length + index] !== p);
		this.duplicate.enabled = !!first && selected.length + pages.length <= maximumPlanPages;
		this.undo.enabled = this.plan.canUndo;
		this.redo.enabled = this.plan.canRedo;
		this.reset.enabled = this.plan.canUndo || this.plan.canRedo || this.documents.length > 1;
		this.extract.enabled = selected.some(p => p.kind === 'page');
		this.create.enabled = pages.some(p => p.kind === 'page');
		this.summary.textContent = localize('sessions.pdfPreview.tools.planCount', '{0} selected · {1} pages', selected.length, pages.length);
		if (!first) { this.preview.clear(); }
		else if (first.kind === 'blank') { this.preview.blank(first.width, first.height); }
		else { this.preview.show(this.documents[first.source - 1], first.page, [], first.rotation); }
	}

	private label(item: PlannedPage, index: number): string {
		return item.kind === 'blank' ? localize('sessions.pdfPreview.tools.blankLabel', '{0} · Blank page', index + 1)
			: localize('sessions.pdfPreview.tools.originalLabel', '{0} · {1} · Page {2} · {3}°', index + 1, basename(this.documents[item.source - 1].resource), item.page, item.rotation);
	}

	private render(item: PlannedPage, index: number, row: HTMLDivElement): HTMLElement {
		this.release(row);
		const element = h(this.owner, 'div', { className: 'ash-pdf-plan-page' });
		block(element, 'ash-pdf-plan-index', String(index + 1));
		const preview = block(element, 'ash-pdf-plan-thumb');
		const details = block(element, 'ash-pdf-plan-details');
		if (item.kind === 'blank') {
			block(preview, 'ash-pdf-plan-blank').style.aspectRatio = `${item.width} / ${item.height}`;
			block(details, 'ash-pdf-plan-name', localize('sessions.pdfPreview.tools.empty', 'Blank page'));
			block(details, 'ash-pdf-tool-description', `${item.width} × ${item.height} pt`);
		} else {
			const source = this.documents[item.source - 1];
			const name = basename(source.resource);
			block(details, 'ash-pdf-plan-name', name).title = name;
			block(details, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.sourcePage', 'Page {0} · {1}°', item.page, item.rotation));
			const node = h(this.owner, 'img', { properties: { alt: '', draggable: false } });
			node.style.transform = `rotate(${item.rotation}deg)`;
			preview.append(node);
			const store = new DisposableStore();
			this.rows.set(row, store);
			const request = new AbortController();
			store.add(toDisposable(() => request.abort()));
			const key = `${item.source}/${item.page}`;
			const paint = (blob: Blob) => {
				if (request.signal.aborted) { return; }
				const url = URL.createObjectURL(blob);
				node.src = url;
				store.add(toDisposable(() => URL.revokeObjectURL(url)));
			};
			const cached = this.thumbnails.get(key);
			if (cached) { paint(cached); }
			else {
				void source.renderThumbnail(item.page, request.signal).then(image => {
					if (request.signal.aborted) { return; }
					const blob = new Blob([image.bytes.slice()], { type: 'image/png' });
					this.thumbnails.set(key, blob);
					paint(blob);
				}, error => {
					if (!request.signal.aborted && !isCancellationError(error)) { node.alt = localize('sessions.pdfPreview.tools.noThumbnail', 'Preview unavailable'); }
				});
			}
		}
		return element;
	}

	private release(row: HTMLElement): void {
		this.rows.get(row)?.dispose();
		this.rows.delete(row);
	}

	private addPdfs(): void {
		this.host.run(localize('sessions.pdfPreview.tools.adding', 'Opening PDFs…'), async signal => {
			const resources = await this.host.pick(true);
			if (!resources.length) { return; }
			if (this.documents.length + resources.length > 7) {
				throw new Error(localize('sessions.pdfPreview.tools.sourcesLimit', 'The reader can organize up to seven source PDFs at once.'));
			}
			const pending: PdfDocumentModel[] = [];
			try {
				for (const resource of resources) { pending.push(await this.host.open(resource, signal)); }
				const sources = pending.map((source, index) => ({ source: this.documents.length + index + 1, count: source.current!.pageCount }));
				if (this.plan.pages.length + sources.reduce((count, s) => count + s.count, 0) > maximumPlanPages) {
					throw new Error(localize('sessions.pdfPreview.tools.limit', 'Organizing is limited to {0} pages per copy.', maximumPlanPages));
				}
				for (const document of pending.splice(0)) { this.documents.push(this.extras.add(document)); }
				this.change(() => this.plan.append(sources));
			} finally {
				for (const document of pending) { document.dispose(); }
			}
		});
	}

	private addBlank(): void {
		const item = this.plan.selected.at(-1);
		if (item?.kind === 'blank') { this.change(() => this.plan.insertBlank(item.width, item.height)); return; }
		this.host.run(localize('sessions.pdfPreview.tools.sizing', 'Reading page size…'), async signal => {
			const source = item ? this.documents[item.source - 1] : this.model;
			const { widthPoints, heightPoints } = await source.renderThumbnail(item?.page ?? 1, signal);
			signal.throwIfAborted();
			const w = Math.max(1, Math.round(widthPoints));
			const h = Math.max(1, Math.round(heightPoints));
			const sideways = item && item.rotation % 180 !== 0;
			this.change(() => this.plan.insertBlank(sideways ? h : w, sideways ? w : h));
		});
	}

	private export(selectedOnly: boolean): void {
		const { sources, pages } = this.plan.export(selectedOnly);
		if (!sources.length) { return; }
		this.host.review({ kind: 'organize', pages, attachments: this.includeAttachments.checked ? 'preserve' : 'omit' },
			sources.map(source => this.documents[source - 1]), selectedOnly ? 'selection' : 'organized');
	}
}
