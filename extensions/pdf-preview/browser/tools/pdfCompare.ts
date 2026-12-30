import { Lxicon, MutableDisposable, basename } from '../../../../sdk/builtin-editor/base.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';
import type { PdfComparison } from '../../../../sdk/builtin-editor/pdf.js';
import { defaultCheckboxStyles } from '../../../../sdk/builtin-editor/services.js';
import { type Button, Checkbox } from '../../../../sdk/builtin-editor/ui.js';
import type { PdfDocumentModel } from '../pdfDocumentModel.js';
import { type PdfToolHost, PdfTool, block, requireResult } from './pdfTool.js';
import { PdfToolPreview } from './pdfToolPreview.js';

/** Compare aligned page pairs. Insertions and deletions have only one preview. */
export class PdfCompare extends PdfTool {
	private readonly other = this._register(new MutableDisposable<PdfDocumentModel>());
	private readonly original: PdfToolPreview;
	private readonly revision: PdfToolPreview;
	private readonly leftLabel: HTMLElement;
	private readonly rightLabel: HTMLElement;
	private readonly summary: HTMLElement;
	private readonly edits: HTMLElement;
	private readonly previous: Button;
	private readonly next: Button;
	private readonly clear: Button;
	private readonly counter: HTMLElement;
	private readonly highlights: Checkbox;
	private readonly batches: PdfComparison[] = [];
	private batch = 0;
	private index = 0;

	constructor(parent: HTMLElement, host: PdfToolHost) {
		super(parent, host);
		const actions = block(parent, 'ash-pdf-tool-actions ash-pdf-compare-navigation');
		this.button(actions, localize('sessions.pdfPreview.tools.choose', 'Choose a PDF to compare'), () => this.choose());
		this.clear = this.button(actions, localize('sessions.pdfPreview.tools.clearComparison', 'Clear comparison'), () => this.reset());
		this.highlights = this._register(new Checkbox(actions, {
			...defaultCheckboxStyles, checked: true,
			label: localize('sessions.pdfPreview.tools.markChanges', 'Highlight changes'), onChange: () => this.show(),
		}));
		this.previous = this.button(actions, localize('sessions.pdfPreview.tools.previousChange', 'Previous change'), () => this.navigate(-1), Lxicon.chevronLeft);
		this.counter = block(actions, 'ash-pdf-tool-counter');
		this.next = this.button(actions, localize('sessions.pdfPreview.tools.nextChange', 'Next change'), () => this.navigate(1), Lxicon.chevronRight);
		this.previous.enabled = this.next.enabled = false;
		this.summary = block(parent, 'ash-pdf-compare-summary');
		this.summary.setAttribute('role', 'status');
		const pages = block(parent, 'ash-pdf-compare-pages');
		const left = block(pages, 'ash-pdf-tool-page');
		const right = block(pages, 'ash-pdf-tool-page');
		this.original = this._register(new PdfToolPreview(left, localize('sessions.pdfPreview.tools.before', 'Original PDF')));
		this.revision = this._register(new PdfToolPreview(right, localize('sessions.pdfPreview.tools.after', 'Revised PDF')));
		this.leftLabel = block(left, 'ash-pdf-tool-counter');
		this.rightLabel = block(right, 'ash-pdf-tool-counter');
		this.edits = block(parent, 'ash-pdf-compare-edits ash-pdf-tool-scroll');
		this.edits.setAttribute('aria-live', 'polite');
		this.show();
	}

	public override get additionalSources(): number { return this.other.value ? 1 : 0; }

	private reset(): void {
		this.batches.length = this.index = this.batch = 0;
		this.other.clear();
		this.show();
	}

	private choose(): void {
		this.host.run(localize('sessions.pdfPreview.tools.comparing', 'Matching pages and checking text and images…'), async signal => {
			const [resource] = await this.host.pick(false);
			if (!resource) { return; }
			const revision = await this.host.open(resource, signal);
			try {
				const first = await this.compare(revision, 0, signal);
				this.other.value = revision;
				this.batches.splice(0, this.batches.length, first);
				this.index = this.batch = 0;
				this.show();
			} finally { if (this.other.value !== revision) { revision.dispose(); } }
		});
	}

	private async compare(revision: PdfDocumentModel, offset: number, signal: AbortSignal): Promise<PdfComparison> {
		const { result } = await this.model.processPdf({ kind: 'compare', offset }, [revision], signal);
		return requireResult(result, 'comparison');
	}

	private navigate(direction: -1 | 1): void {
		const batch = this.batches[this.batch];
		const next = this.index + direction;
		if (next < 0 && this.batch) {
			this.index = this.batches[--this.batch].changes.length - 1;
		} else if (next >= batch.changes.length && batch.nextOffset !== null) {
			if (!this.batches[this.batch + 1]) {
				const offset = batch.nextOffset;
				this.host.run(localize('sessions.pdfPreview.tools.moreChanges', 'Loading more changes…'), async signal => {
					this.batches.push(await this.compare(this.other.value!, offset, signal));
					this.navigate(1);
				});
				return;
			}
			this.batch++;
			this.index = 0;
		} else if (next >= 0 && next < batch.changes.length) { this.index = next; }
		this.show();
	}

	private show(): void {
		const result = this.batches[this.batch];
		const change = result?.changes[this.index];
		const before = change ? change.beforePage : result ? 1 : this.host.readerPage;
		const after = change ? change.afterPage : result ? 1 : null;
		const regions = change && this.highlights.checked ? change.regions : [];
		const display = (preview: PdfToolPreview, label: HTMLElement, model: PdfDocumentModel | undefined, page: number | null) => {
			if (model && page !== null) {
				preview.show(model, page, regions);
				label.textContent = localize('sessions.pdfPreview.tools.comparedPage', '{0} · Page {1}', basename(model.resource), page);
				label.title = label.textContent;
			} else {
				preview.clear(model ? localize('sessions.pdfPreview.tools.noPeer', 'No matching page') : localize('sessions.pdfPreview.tools.revision', 'Choose the revised PDF'));
				label.textContent = '';
			}
		};
		display(this.original, this.leftLabel, this.model, before);
		display(this.revision, this.rightLabel, this.other.value, after);
		this.clear.element.hidden = !result;
		this.edits.replaceChildren();
		if (!result) {
			this.previous.enabled = this.next.enabled = false;
			this.counter.textContent = '';
			this.summary.textContent = localize('sessions.pdfPreview.tools.compareHint', 'Compare the text and appearance of two saved PDFs. Inserted pages are matched before comparison.');
			return;
		}
		const total = result.changed + result.added + result.removed;
		const position = (this.batches[this.batch - 1]?.nextOffset ?? 0) + this.index;
		this.counter.textContent = total ? `${position + 1} / ${total}` : '0 / 0';
		this.previous.enabled = position > 0;
		this.next.enabled = position + 1 < total;
		this.summary.textContent = total
			? localize('sessions.pdfPreview.tools.summary', '{0} changed · {1} added · {2} removed · {3} unchanged', result.changed, result.added, result.removed, result.unchanged)
			: localize('sessions.pdfPreview.tools.noDifferences', 'No differences found in the extracted text or rendered pages.');
		for (const warning of result.warnings) { block(this.edits, 'ash-pdf-tool-warning', warning); }
		if (!change) { return; }
		const title = !before ? localize('sessions.pdfPreview.tools.added', 'Page added') : !after ? localize('sessions.pdfPreview.tools.removed', 'Page removed')
			: [change.textChanged && localize('sessions.pdfPreview.tools.textChange', 'Text changed'),
			change.sizeChanged && localize('sessions.pdfPreview.tools.sizeChange', 'Page size changed'),
			change.visualChanged && localize('sessions.pdfPreview.tools.pixelChange', 'Appearance changed')].filter(Boolean).join(' · ');
		block(this.edits, 'ash-pdf-tool-label', title);
		for (const edit of change.textEdits) {
			const pair = block(this.edits, 'ash-pdf-diff-pair');
			block(pair, 'ash-pdf-diff-old', edit.before ? `− ${edit.before}` : '');
			block(pair, 'ash-pdf-diff-new', edit.after ? `+ ${edit.after}` : '');
		}
		if (change.detailTruncated) { block(this.edits, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.partial', 'Only some text changes are shown. Check both pages.')); }
		this.edits.scrollTop = 0;
	}
}
