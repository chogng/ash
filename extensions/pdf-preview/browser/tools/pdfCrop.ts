import { localize } from '../../../../sdk/builtin-editor/nls.js';
import type { PdfRect } from '../../../../sdk/builtin-editor/pdf.js';
import { defaultCheckboxStyles } from '../../../../sdk/builtin-editor/services.js';
import { type Button, Checkbox, type InputBox } from '../../../../sdk/builtin-editor/ui.js';
import { maximumPlanPages, parsePdfPages } from './pdfPagePlan.js';
import { PdfPreparationTool } from './pdfPreparationTool.js';
import { PdfRegionDrag, PdfRegionFields } from './pdfRegions.js';
import { type PdfToolHost, block } from './pdfTool.js';

const sampleLimit = 12;

/** Include both endpoints and distribute the other samples across the selection. */
function samplePages(pages: readonly number[]): readonly number[] {
	if (pages.length <= sampleLimit) { return pages; }
	return Array.from({ length: sampleLimit }, (_, i) => pages[Math.round(i * (pages.length - 1) / (sampleLimit - 1))]);
}

export class PdfCrop extends PdfPreparationTool {
	private readonly range: InputBox;
	private readonly hint: HTMLElement;
	private readonly mode: Checkbox;
	private readonly auto: HTMLElement;
	private readonly padding: InputBox;
	private readonly manual: HTMLElement;
	private readonly fields: PdfRegionFields;
	private readonly selector: PdfRegionDrag;
	private readonly overlap: Button;
	private readonly samples: HTMLElement;
	private readonly create: Button;
	private readonly invalid: HTMLElement;
	private overlaid = false;

	constructor(parent: HTMLElement, host: PdfToolHost) {
		super(parent, host, true);
		block(this.body, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.cropMargins', 'Trim page margins'));
		this.range = this.field(this.body, localize('sessions.pdfPreview.tools.cropRange', 'Pages to crop'), localize('sessions.pdfPreview.tools.all', 'All pages'));
		this.range.inputElement.maxLength = 10000;
		this.hint = block(this.body, 'ash-pdf-tool-description');
		this.mode = this._register(new Checkbox(this.body, {
			...defaultCheckboxStyles, checked: true,
			label: localize('sessions.pdfPreview.tools.detect', 'Detect margins on each page'), onChange: () => this.update(),
		}));
		this.auto = block(this.body, 'ash-pdf-tool-group');
		this.padding = this.field(this.auto, localize('sessions.pdfPreview.tools.padding', 'Padding (points)'));
		this.padding.inputElement.inputMode = 'numeric';
		this.padding.inputElement.maxLength = 3;
		this.padding.value = '6';
		block(this.auto, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.white', 'Blank pages keep their size. Check faint marks and colored backgrounds in the output preview.'));
		this.manual = block(this.body, 'ash-pdf-tool-group');
		block(this.manual, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.dragCrop', 'Drag to keep an area or enter percentages from the top left. The same proportions apply to each selected page.'));
		this.fields = this._register(new PdfRegionFields(this.manual, () => this.update()));
		this.fields.set({ x: 0.05, y: 0.05, width: 0.9, height: 0.9 });
		this.selector = this._register(new PdfRegionDrag(this.preview, pending => this.draw(pending), bounds => {
			this.fields.set(bounds);
			this.update();
		}));
		this.invalid = block(this.auto, 'ash-pdf-tool-description error', localize('sessions.pdfPreview.tools.invalidPadding', 'Enter a whole number from 0 to 144.'));
		this.invalid.setAttribute('role', 'status');
		this.overlap = this.button(this.body, localize('sessions.pdfPreview.tools.overlap', 'Compare margins'), () => this.toggleOverlap());
		this.samples = block(this.body, 'ash-pdf-tool-description');
		this.samples.setAttribute('role', 'status');
		block(this.body, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.recoverable', 'Cropping only changes the visible area. Hidden content can be recovered.'));
		this.create = this.button(this.actions, localize('sessions.pdfPreview.tools.create', 'Create copy'), () => {
			const pages = this.selection();
			if (!pages || !this.create.enabled) { return; }
			host.review({ kind: 'crop', pages, bounds: this.mode.checked ? null : this.fields.bounds!, padding: this.mode.checked ? Number(this.padding.value) : 0 },
				[this.model], 'cropped', pages[0] ?? this.page);
		}, undefined, true);
		this._register(this.range.onDidChange(() => {
			this.clearSamples();
			const pages = this.selection();
			if (pages?.length && !pages.includes(this.page)) { this.showPage(pages[0]); }
			this.update();
		}));
		this._register(this.padding.onDidChange(() => this.update()));
		this.update();
	}

	private selection(): number[] | undefined { return parsePdfPages(this.range.value, this.pageCount, maximumPlanPages); }

	public override deactivate(): void { this.selector.cancel(); }

	protected override pageChanged(): void {
		this.selector.cancel();
		this.clearSamples();
		this.update();
	}

	private draw(pending?: PdfRect): void {
		const bounds = pending ?? this.fields.bounds;
		const pages = this.selection();
		this.preview.setRegions(!this.mode.checked && bounds && pages && (!pages.length || pages.includes(this.page)) ? [bounds] : []);
	}

	private update(): void {
		const pages = this.selection();
		const selected = !!pages && (!pages.length || pages.includes(this.page));
		const total = pages?.length || this.pageCount;
		const auto = this.mode.checked;
		this.range.inputElement.setAttribute('aria-invalid', String(!pages));
		this.hint.classList.toggle('error', !pages);
		this.hint.textContent = !pages ? localize('sessions.pdfPreview.tools.invalidPages', 'Enter page numbers from 1 to {0}, for example 1–3, 5.', this.pageCount)
			: !selected ? localize('sessions.pdfPreview.tools.unselected', 'This page is outside the selection. It will stay unchanged.')
				: localize('sessions.pdfPreview.tools.cropCount', '{0} pages selected. All selected pages will be checked.', total);
		this.auto.hidden = !auto;
		this.manual.hidden = auto;
		this.selector.enabled = !auto && selected;
		this.overlap.enabled = selected && total > 1;
		const validPadding = /^\d{1,3}$/.test(this.padding.value) && Number(this.padding.value) <= 144;
		this.padding.inputElement.setAttribute('aria-invalid', String(!validPadding));
		this.invalid.hidden = validPadding;
		this.create.enabled = !!pages && (auto ? validPadding : !!this.fields.bounds);
		this.draw();
	}

	private clearSamples(): void {
		this.overlaid = false;
		this.preview.clearOverlap();
		this.overlap.label = localize('sessions.pdfPreview.tools.overlap', 'Compare margins');
		this.samples.textContent = '';
	}

	private toggleOverlap(): void {
		if (this.overlaid) { this.clearSamples(); return; }
		const selection = this.selection();
		if (!selection) { return; }
		const pages = selection.length ? selection : Array.from({ length: this.pageCount }, (_, i) => i + 1);
		const sample = samplePages(pages);
		this.host.run(localize('sessions.pdfPreview.tools.loadingSamples', 'Rendering a sample of the selected pages…'), async signal => {
			await this.preview.overlap(this.model, sample, signal);
			signal.throwIfAborted();
			this.overlaid = true;
			this.overlap.label = localize('sessions.pdfPreview.tools.singlePage', 'Show one page');
			this.samples.textContent = localize('sessions.pdfPreview.tools.sampled', 'Showing {0} of {1} pages overlaid to fit. Sampled pages include {2}.', sample.length, pages.length, sample.join(', '));
		});
	}
}
