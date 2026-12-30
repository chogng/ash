import { Lxicon } from '../../../../sdk/builtin-editor/base.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';
import { type Button, InputBox, addDisposableListener } from '../../../../sdk/builtin-editor/ui.js';
import { PdfTool, type PdfToolHost, block } from './pdfTool.js';
import { PdfToolPreview } from './pdfToolPreview.js';

/** Browse the saved source without navigating the main reader or changing its zoom. */
export abstract class PdfPreparationTool extends PdfTool {
	protected readonly preview: PdfToolPreview;
	protected readonly body: HTMLElement;
	protected readonly actions: HTMLElement;
	protected readonly pageCount: number;
	protected page: number;
	private readerPage: number;
	private readonly previous: Button;
	private readonly next: Button;
	private readonly pageInput: InputBox;

	constructor(parent: HTMLElement, host: PdfToolHost, magnify = false) {
		super(parent, host);
		this.pageCount = this.model.current!.pageCount;
		this.page = this.readerPage = host.readerPage;
		const view = block(parent, 'ash-pdf-tool-page');
		this.preview = this._register(new PdfToolPreview(view, localize('sessions.pdfPreview.tools.source', 'Source PDF')));
		const pager = block(view, 'ash-pdf-tool-actions ash-pdf-preparation-pager');
		this.previous = this.button(pager, localize('sessions.pdfPreview.previous', 'Previous page'), () => this.showPage(this.page - 1), Lxicon.chevronLeft);
		const input = block(pager, 'ash-pdf-preparation-page');
		this.pageInput = this._register(new InputBox(input, { ariaLabel: localize('sessions.pdfPreview.tools.pageInput', 'Source page'), presentation: 'form' }));
		this.pageInput.inputElement.inputMode = 'numeric';
		this.pageInput.inputElement.maxLength = 6;
		this._register(addDisposableListener(this.pageInput.inputElement, 'keydown', event => {
			if (event.isComposing || event.key !== 'Enter') { return; }
			event.preventDefault();
			event.stopPropagation();
			this.showPage(Number(this.pageInput.value));
		}));
		this._register(addDisposableListener(this.pageInput.inputElement, 'change', () => this.showPage(Number(this.pageInput.value))));
		block(pager, 'ash-pdf-tool-counter', `/ ${this.pageCount}`);
		this.next = this.button(pager, localize('sessions.pdfPreview.next', 'Next page'), () => this.showPage(this.page + 1), Lxicon.chevronRight);
		if (magnify) { this.preview.addZoomControl(pager); }
		const settings = block(parent, 'ash-pdf-tool-settings');
		this.body = block(settings, 'ash-pdf-tool-scroll');
		this.actions = block(settings, 'ash-pdf-tool-actions');
		this.renderPage();
	}

	public override activate(): void {
		if (this.readerPage !== this.host.readerPage) {
			this.readerPage = this.host.readerPage;
			this.showPage(this.readerPage);
		}
	}

	protected field(container: HTMLElement, label: string, placeholder?: string): InputBox {
		block(container, 'ash-pdf-tool-label', label);
		return this._register(new InputBox(container, { ariaLabel: label, presentation: 'form', placeholder }));
	}

	protected showPage(number: number): void {
		if (Number.isInteger(number) && number >= 1 && number <= this.pageCount && this.page !== number) {
			this.page = number;
			this.renderPage();
			this.pageChanged();
		}
		this.pageInput.value = String(this.page);
	}

	protected pageChanged(): void { }

	private renderPage(): void {
		this.previous.enabled = this.page > 1;
		this.next.enabled = this.page < this.pageCount;
		this.pageInput.value = String(this.page);
		this.preview.show(this.model, this.page);
	}
}
