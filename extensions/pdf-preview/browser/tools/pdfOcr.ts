import { localize } from '../../../../sdk/builtin-editor/nls.js';
import type { PdfOcrLanguage } from '../../../../sdk/builtin-editor/pdf.js';
import { defaultCheckboxStyles, defaultSelectBoxStyles } from '../../../../sdk/builtin-editor/services.js';
import { Checkbox, InputBox, SelectBox } from '../../../../sdk/builtin-editor/ui.js';
import { parsePdfPages } from './pdfPagePlan.js';
import { PdfTool, type PdfToolHost, block } from './pdfTool.js';
import { PdfToolPreview } from './pdfToolPreview.js';

export class PdfOcr extends PdfTool {
	constructor(parent: HTMLElement, host: PdfToolHost) {
		super(parent, host);
		const { pageCount } = this.model.current!;
		const page = host.readerPage;
		const view = block(parent, 'ash-pdf-tool-page');
		const preview = this._register(new PdfToolPreview(view, localize('sessions.pdfPreview.tools.source', 'Source PDF')));
		const counter = block(view, 'ash-pdf-tool-counter');
		const settings = block(parent, 'ash-pdf-tool-settings');
		const body = block(settings, 'ash-pdf-tool-scroll');
		block(body, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.recognize', 'Recognize scanned text'));
		block(body, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.layer', 'Add a searchable text layer. The page image stays the same. Pages with existing text are skipped.'));
		const languageLabel = localize('sessions.pdfPreview.tools.language', 'Recognition language');
		block(body, 'ash-pdf-tool-label', languageLabel);
		let language: PdfOcrLanguage = 'chi_sim+eng';
		const languages = this._register(new SelectBox(body, {
			ariaLabel: languageLabel, presentation: 'field', selectedValue: language, options: [
				{ value: 'chi_sim+eng', label: localize('sessions.pdfPreview.tools.bilingual', 'Simplified Chinese and English') },
				{ value: 'eng', label: localize('sessions.pdfPreview.tools.english', 'English') },
				{ value: 'chi_sim', label: localize('sessions.pdfPreview.tools.chinese', 'Simplified Chinese') },
			],
		}, defaultSelectBoxStyles));
		this._register(languages.onDidSelect(e => { language = e.value as PdfOcrLanguage; }));
		const pagesLabel = localize('sessions.pdfPreview.tools.range', 'Pages to recognize');
		block(body, 'ash-pdf-tool-label', pagesLabel);
		const range = this._register(new InputBox(body, {
			ariaLabel: pagesLabel, presentation: 'form',
			placeholder: localize('sessions.pdfPreview.tools.all', 'All pages'),
		}));
		range.inputElement.maxLength = 800;
		range.value = pageCount <= 100 ? '' : String(page);
		const hint = block(body, 'ash-pdf-tool-description');
		const mixed = this._register(new Checkbox(body, {
			...defaultCheckboxStyles,
			label: localize('sessions.pdfPreview.tools.mixed', 'Include scans with a small amount of text'),
		}));
		block(body, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.mixedHint', 'Use this for a scanned page with a typed header or page number. Existing words stay in place.'));
		const actions = block(settings, 'ash-pdf-tool-actions');
		const create = this.button(actions, localize('sessions.pdfPreview.tools.create', 'Create copy'), () => {
			const pages = parsePdfPages(range.value, pageCount, 100);
			if (pages) { host.review({ kind: 'makeSearchable', language, pages, includeMixed: mixed.checked }, [this.model], 'searchable', pages[0] ?? 1); }
		}, undefined, true);
		const update = () => {
			const pages = parsePdfPages(range.value, pageCount, 100);
			create.enabled = !!pages;
			range.inputElement.setAttribute('aria-invalid', String(!pages));
			hint.classList.toggle('error', !pages);
			hint.textContent = pages
				? localize('sessions.pdfPreview.tools.rangeHint', '{0} pages selected. Enter up to 100 pages, for example 1–3, 5.', pages.length || pageCount)
				: localize('sessions.pdfPreview.tools.badRange', 'Choose up to 100 pages between 1 and {0}.', pageCount);
			if (pages) {
				const number = pages[0] ?? page;
				preview.show(this.model, number);
				counter.textContent = `${number} / ${pageCount}`;
			}
		};
		this._register(range.onDidChange(update));
		update();
	}
}
