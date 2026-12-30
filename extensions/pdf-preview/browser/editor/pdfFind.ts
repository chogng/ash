import { Disposable, Emitter, type IDisposable, RunOnceScheduler, toDisposable } from '../../../../sdk/builtin-editor/base.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';
import { type PdfDestination, type PdfRect, type PdfSearchCursor } from '../../../../sdk/builtin-editor/pdf.js';
import { type IInstantiationService } from '../../../../sdk/builtin-editor/services.js';
import { type IFindInputState, SimpleFindWidget, h } from '../../../../sdk/builtin-editor/ui.js';
import type { PdfDocumentModel } from '../pdfDocumentModel.js';
import './media/pdfFind.css';

interface PdfFindHost {
	model(): PdfDocumentModel | undefined;
	page(): number;
	reveal(target: PdfDestination, signal: AbortSignal): void;
	focusPage(): void;
}

const matchLimit = 10_000;
const maxDecorations = 256;

/** Only the active editor holds results. Each mounted page owns a transient, non-interactive layer. */
export class PdfFind extends Disposable {
	private widget: SimpleFindWidget | undefined;
	private readonly changed = this._register(new Emitter<number | undefined>());
	private readonly schedule = this._register(new RunOnceScheduler(() => void this.search(), 160));
	private options: IFindInputState = { matchCase: false, wholeWord: false, isRegex: false };
	private readonly matches: PdfDestination[] = [];
	private readonly byPage = new Map<number, PdfDestination[]>();
	private readonly clipped = new Set<number>();
	private readonly possibleScans = new Set<number>();
	private index = -1;
	private beforeAnchor = 0;
	private running: AbortController | undefined;
	private navigation: AbortController | undefined;
	private citation: PdfDestination | undefined;
	private limited = false;

	constructor(private readonly container: HTMLElement, private readonly host: PdfFindHost, private readonly instantiation: IInstantiationService) {
		super();
		this._register(toDisposable(() => this.cancel()));
	}

	private createWidget(): SimpleFindWidget {
		const label = localize('sessions.pdfPreview.find', 'Find in PDF');
		const widget = this._register(this.instantiation.createInstance(SimpleFindWidget, this.container, {
			label, placeholder: label,
			previousLabel: localize('sessions.pdfPreview.findPrevious', 'Previous match'),
			nextLabel: localize('sessions.pdfPreview.findNext', 'Next match'),
			closeLabel: localize('sessions.pdfPreview.findClose', 'Close Find'),
			optionLabels: {
				matchCase: localize('sessions.pdfPreview.matchCase', 'Match case'),
				wholeWord: localize('sessions.pdfPreview.wholeWord', 'Whole word'),
				isRegex: localize('sessions.pdfPreview.regex', 'Regular expression'),
			},
			onToggle: (key: keyof IFindInputState) => {
				this.options = { ...this.options, [key]: !this.options[key] };
				widget.setOptions(this.options);
				this.refresh();
			},
			onInput: () => this.refresh(),
			onNavigate: (previous: boolean) => this.navigate(previous),
			onClose: () => this.close(true),
		}));
		widget.getDomNode().classList.add('ash-pdf-find');
		widget.getFindInputDomNode().maxLength = 512;
		return widget;
	}

	public get visible(): boolean { return !!this.widget && !this.widget.getDomNode().hidden; }
	public get active(): boolean { return this.visible || !!this.citation; }

	public show(selection?: string): void {
		const refresh = !this.visible || !!selection;
		this.widget ??= this.createWidget();
		this.widget.getDomNode().hidden = false;
		if (selection) { this.widget.inputValue = selection.trim().slice(0, 512); }
		this.widget.focusFindBox();
		if (refresh) { this.refresh(); }
	}

	public close(focus = false): void {
		if (this.widget) { this.widget.getDomNode().hidden = true; }
		this.reset();
		if (focus) { this.host.focusPage(); }
	}

	public clearInput(): void {
		this.close();
		if (this.widget) { this.widget.inputValue = ''; }
	}

	public cite(target: PdfDestination): void {
		this.close();
		this.citation = target;
		this.reveal(target);
	}

	private cancel(): void {
		this.schedule.cancel();
		this.running?.abort();
		this.running = undefined;
		this.navigation?.abort();
		this.navigation = undefined;
	}

	private reset(): void {
		this.cancel();
		this.citation = undefined;
		this.index = -1;
		this.beforeAnchor = 0;
		this.limited = false;
		this.matches.length = 0;
		this.byPage.clear();
		this.clipped.clear();
		this.possibleScans.clear();
		this.changed.fire(undefined);
	}

	public refresh(): void {
		this.reset();
		if (!this.widget || !this.visible || this.widget.isComposing) { return; }
		const query = this.widget.inputValue;
		if (!query.trim()) { this.status(''); return; }
		this.status(localize('sessions.pdfPreview.findSearching', 'Searching…'));
		this.schedule.schedule();
	}

	private async search(): Promise<void> {
		const model = this.host.model();
		if (!model || !this.widget || !this.visible) { return; }
		const controller = this.running = new AbortController();
		const { signal } = controller;
		const query = this.widget.inputValue;
		const anchor = this.host.page();
		// Search from the reading position first. A dense prefix must not exhaust
		// the result budget before the reader's current page has been searched.
		let cursor: PdfSearchCursor | null = { page: anchor, offset: 0 };
		let wrapped = false;
		let digest: string | undefined;
		try {
			while (cursor) {
				const batch = await model.search({ query, ...this.options, cursor }, signal);
				if (signal.aborted) { return; }
				if (batch.invalidPattern) {
					this.running = undefined;
					this.status(localize('sessions.pdfPreview.findInvalid', 'Invalid or overly complex pattern.'), true);
					return;
				}
				digest ??= batch.sha256;
				if (digest !== batch.sha256 || (batch.next && (batch.next.page < cursor.page ||
					(batch.next.page === cursor.page && batch.next.offset <= cursor.offset)))) {
					throw new Error('PDF search revision or continuation changed');
				}
				for (const n of batch.truncatedPages) { this.clipped.add(n); }
				for (const n of batch.emptyPages) { this.possibleScans.add(n); }
				for (const n of batch.sparseImagePages ?? []) { this.possibleScans.add(n); }
				const changed = new Set<number>();
				for (const { page, bounds } of batch.matches) {
					if (wrapped && page >= anchor) { break; }
					if (this.matches.length === matchLimit) {
						this.limited = true;
						break;
					}
					const hit = { page, bounds };
					this.matches.push(hit);
					if (wrapped) { this.beforeAnchor++; }
					let list = this.byPage.get(page);
					if (!list) { this.byPage.set(page, list = []); }
					list.push(hit);
					changed.add(page);
				}
				cursor = this.limited ? null : batch.next;
				if (wrapped && cursor && cursor.page >= anchor) { cursor = null; }
				if (!cursor && !this.limited && !wrapped && anchor > 1) {
					wrapped = true;
					cursor = { page: 1, offset: 0 };
				}
				if (!cursor) { this.running = undefined; }
				for (const page of changed) { this.changed.fire(page); }
				if (this.index < 0 && this.matches.length) { this.select(0); }
				this.updateStatus();
			}
		} catch {
			if (signal.aborted) { return; }
			this.reset();
			this.status(localize('sessions.pdfPreview.findFailed', 'Could not search this PDF. Try again.'), true);
		}
	}

	public navigate(previous: boolean): void {
		if (this.widget?.isComposing) { return; }
		if (!this.visible) { this.show(); return; }
		if (this.schedule.isScheduled()) { this.schedule.flush(); return; }
		const count = this.matches.length;
		if (!count) { return; }
		this.select(this.index < 0 ? (previous ? count - 1 : 0) : (this.index + (previous ? -1 : 1) + count) % count);
		this.updateStatus();
	}

	private select(index: number): void {
		const old = this.matches[this.index];
		this.index = index;
		const hit = this.matches[index]!;
		if (old && old.page !== hit.page) { this.changed.fire(old.page); }
		this.reveal(hit);
	}

	private reveal(hit: PdfDestination): void {
		this.navigation?.abort();
		this.navigation = new AbortController();
		this.changed.fire(hit.page);
		this.host.reveal(hit, this.navigation.signal);
	}

	private updateStatus(): void {
		const count = this.matches.length;
		if (this.running && this.index < 0) {
			this.status(localize('sessions.pdfPreview.findSearching', 'Searching…'));
			return;
		}
		// Matches are stored in navigation order. Report their physical document order.
		let result = count ? localize('sessions.pdfPreview.findCount', '{0} of {1}', (this.index + this.beforeAnchor) % count + 1, count)
			: localize('sessions.pdfPreview.findNone', 'No matches');
		if (this.running) { result = localize('sessions.pdfPreview.findPartial', '{0} · searching…', result); }
		if (this.limited) { result = localize('sessions.pdfPreview.findLimit', '{0} · result limit reached', result); }
		if (!this.running && this.clipped.size) { result = localize('sessions.pdfPreview.findClipped', '{0} · partial text on {1} pages', result, this.clipped.size); }
		if (!this.running && this.possibleScans.size) {
			const sample: number[] = [];
			for (const page of this.possibleScans) {
				sample.push(page);
				if (sample.length === 3) { break; }
			}
			const pages = sample.join(', ') + (this.possibleScans.size > sample.length ? '…' : '');
			result = this.possibleScans.size === 1
				? localize('sessions.pdfPreview.findOcrPage', '{0} · page {1} may need OCR', result, pages)
				: localize('sessions.pdfPreview.findOcr', '{0} · {1} pages may need OCR ({2})', result, this.possibleScans.size, pages);
		}
		this.status(result);
	}

	private status(message: string, invalid = false): void {
		this.widget?.setResult(message, { hasMatches: !!this.matches.length, invalid, detail: invalid || message.length > 24 });
	}

	/** Remount when a virtual page acquires a full raster or recycles its DOM. */
	public attach(parent: HTMLElement, page: number): IDisposable {
		let layer: HTMLElement | undefined;
		const paint = (number?: number) => {
			if (number !== undefined && number !== page) { return; }
			layer?.remove();
			layer = undefined;
			const active = this.citation ?? this.matches[this.index];
			const hits = this.byPage.get(page);
			if (active?.page !== page && !hits) { return; }
			const document = parent.ownerDocument;
			layer = h(document, 'div', { className: 'ash-pdf-find-matches', attributes: { 'aria-hidden': 'true' } });
			const draw = (rect: PdfRect, current: boolean) => {
				const item = h(document, 'div', { className: current ? 'current' : '' });
				item.style.left = `${rect.x * 100}%`;
				item.style.top = `${rect.y * 100}%`;
				item.style.width = `${rect.width * 100}%`;
				item.style.height = `${rect.height * 100}%`;
				layer!.append(item);
			};
			// Bound DOM work on dense pages. Always paint the selected match.
			if (hits) {
				other: for (const hit of hits) {
					if (hit === active) { continue; }
					for (const rect of hit.bounds) {
						if (layer.childElementCount >= maxDecorations) { break other; }
						draw(rect, false);
					}
				}
			}
			if (active?.page === page) { for (const rect of active.bounds) { draw(rect, true); } }
			parent.append(layer);
		};
		paint();
		const listener = this.changed.event(paint);
		return toDisposable(() => { listener.dispose(); layer?.remove(); });
	}
}
