import { DisposableStore, Lxicon } from '../../../../sdk/builtin-editor/base.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';
import type { PdfFormField, PdfProcessResult } from '../../../../sdk/builtin-editor/pdf.js';
import { defaultCheckboxStyles, defaultSelectBoxStyles } from '../../../../sdk/builtin-editor/services.js';
import { type Button, Checkbox, InputBox, SelectBox, addDisposableListener } from '../../../../sdk/builtin-editor/ui.js';
import { PdfTool, type PdfToolHost, block, requireResult, toolButton } from './pdfTool.js';
import { PdfToolPreview } from './pdfToolPreview.js';

type FieldBatch = Extract<PdfProcessResult, { kind: 'fields'; }>;

export class PdfForm extends PdfTool {
	private readonly view: PdfToolPreview;
	private readonly page: HTMLElement;
	private readonly list: HTMLElement;
	private readonly heading: HTMLElement;
	private readonly changes: HTMLElement;
	private readonly next: Button;
	private readonly previous: Button;
	private readonly reload: Button;
	private readonly reset: Button;
	private readonly create: Button;
	private readonly rows = this._register(new DisposableStore());
	private readonly drafts = new Map<string, { field: PdfFormField; value: string; }>();
	private readonly batches: FieldBatch[] = [];
	private batch = 0;

	constructor(parent: HTMLElement, host: PdfToolHost) {
		super(parent, host);
		const preview = block(parent, 'ash-pdf-tool-page');
		this.view = this._register(new PdfToolPreview(preview, localize('sessions.pdfPreview.tools.formPage', 'Original form page')));
		this.page = block(preview, 'ash-pdf-tool-counter');
		const settings = block(parent, 'ash-pdf-tool-settings');
		const navigation = block(settings, 'ash-pdf-tool-actions');
		this.heading = block(navigation, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.fields', 'Form fields'));
		this.previous = this.button(navigation, localize('sessions.pdfPreview.tools.previousFields', 'Previous fields'), () => this.show(this.batch - 1), Lxicon.chevronLeft);
		this.next = this.button(navigation, localize('sessions.pdfPreview.tools.nextFields', 'Next fields'), () => this.show(this.batch + 1), Lxicon.chevronRight);
		this.reload = this.button(navigation, localize('sessions.pdfPreview.tools.load', 'Load fields'), () => this.show(0));
		this.list = block(settings, 'ash-pdf-tool-scroll ash-pdf-form-list');
		this.changes = block(settings, 'ash-pdf-tool-description');
		this.changes.setAttribute('role', 'status');
		const actions = block(settings, 'ash-pdf-tool-actions');
		this.reset = this.button(actions, localize('sessions.pdfPreview.tools.reset', 'Reset changes'), () => {
			this.drafts.clear();
			this.show(this.batch);
		});
		this.create = this.button(actions, localize('sessions.pdfPreview.tools.create', 'Create copy'), () => {
			const fields = [...this.drafts].map(([name, { value }]) => ({ name, value }));
			const first = this.drafts.values().next().value?.field.locations[0];
			this.host.review({ kind: 'fillForm', fields }, [this.model], 'filled', first?.page);
		}, undefined, true);
		this.previous.enabled = this.next.enabled = false;
		this.update();
		this.view.show(this.model, host.readerPage);
	}

	public override activate(): void { if (!this.batches.length) { this.show(0); } }

	private show(index: number): void {
		const batch = this.batches[index];
		if (!batch) {
			const offset = index ? this.batches[index - 1].nextOffset : 0;
			if (offset === null) { return; }
			this.host.run(localize('sessions.pdfPreview.tools.readingFields', 'Reading form fields…'), async signal => {
				const { result } = await this.model.processPdf({ kind: 'formFields', offset }, [], signal);
				this.batches.push(requireResult(result, 'fields'));
				this.show(index);
			});
			return;
		}
		this.batch = index;
		this.previous.enabled = index > 0;
		this.next.enabled = batch.nextOffset !== null;
		this.reload.element.hidden = true;
		this.previous.element.hidden = this.next.element.hidden = !index && !batch.nextOffset;
		this.rows.clear();
		this.list.replaceChildren();
		const start = this.batches[index - 1]?.nextOffset ?? 0;
		this.heading.textContent = batch.fieldCount
			? localize('sessions.pdfPreview.tools.fieldCount', 'Fields {0}–{1} of {2}', start + 1, start + batch.fields.length, batch.fieldCount)
			: localize('sessions.pdfPreview.tools.fields', 'Form fields');
		if (batch.blockedBy.length) {
			block(this.list, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.restricted', 'This form is signed, protected or uses XFA. It can only be reviewed.'));
		} else if (!batch.fields.length) {
			block(this.list, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.noFields', 'This PDF has no interactive form fields.'));
		}
		for (const field of batch.fields) { this.field(field); }
		const first = batch.fields.find(field => field.locations.length);
		if (first) { this.locate(first, 0); }
		this.list.scrollTop = 0;
		this.update();
	}

	private locate(field: PdfFormField, index: number): void {
		const location = field.locations[index];
		if (!location) { return; }
		this.view.show(this.model, location.page, [location.bounds]);
		this.page.textContent = localize('sessions.pdfPreview.tools.fieldPage', 'Original · Page {0}', location.page);
	}

	private field(field: PdfFormField): void {
		const row = block(this.list, 'ash-pdf-form-field');
		const head = block(row, 'ash-pdf-form-heading');
		const label = field.label || field.name || localize('sessions.pdfPreview.tools.unnamed', 'Unnamed field');
		block(head, 'ash-pdf-tool-label', field.required ? localize('sessions.pdfPreview.tools.required', '{0} (required)', label) : label);
		if (field.locations.length) {
			let index = 0;
			const jump = this.rows.add(toolButton(head, localize('sessions.pdfPreview.tools.locate', 'Show field on page {0}', field.locations[0].page), () => {
				this.locate(field, index);
				index = (index + 1) % field.locations.length;
				jump.label = localize('sessions.pdfPreview.tools.locate', 'Show field on page {0}', field.locations[index].page);
			}));
			this.rows.add(addDisposableListener(row, 'focusin', () => this.locate(field, 0)));
		}
		if (field.label && field.name !== field.label) { block(row, 'ash-pdf-tool-description', field.name); }
		if (field.reason) {
			const message = field.kind === 'signature' ? localize('sessions.pdfPreview.tools.signature', 'Signature field · unchanged')
				: field.reason === 'read_only' ? localize('sessions.pdfPreview.tools.readOnly', 'Read only')
					: localize('sessions.pdfPreview.tools.unsupported', 'Unavailable for filling');
			block(row, 'ash-pdf-tool-description', field.value ? `${message} · ${field.value}` : message);
			return;
		}
		const current = this.drafts.get(field.name)?.value ?? field.value;
		const change = (value: string) => {
			if (value === field.value) { this.drafts.delete(field.name); }
			else { this.drafts.set(field.name, { field, value }); }
			row.classList.toggle('changed', this.drafts.has(field.name));
			this.update();
		};
		row.classList.toggle('changed', this.drafts.has(field.name));
		if (field.kind === 'text') {
			const input = this.rows.add(field.multiline
				? new InputBox(row, { ariaLabel: label, presentation: 'form', flexibleHeight: true, multiline: { sizing: 'auto' } })
				: new InputBox(row, { ariaLabel: label, presentation: 'form' }));
			input.inputElement.maxLength = field.maxLength;
			input.inputElement.required = field.required;
			input.value = current;
			this.rows.add(input.onDidChange(change));
		} else if (field.kind === 'checkbox' && field.options.length === 2) {
			const on = field.options.find(option => option.value !== '/Off')!;
			this.rows.add(new Checkbox(row, { ...defaultCheckboxStyles, ariaLabel: label, label: on.label, checked: current === on.value, onChange: checked => change(checked ? on.value : '/Off') }));
		} else {
			const options = field.options.some(option => option.value === current) ? field.options
				: [{ label: current || localize('sessions.pdfPreview.tools.chooseOption', 'Choose a value'), value: current, disabled: true }, ...field.options];
			const choice = this.rows.add(new SelectBox(row, { ariaLabel: label, options, selectedValue: current, presentation: 'field' }, defaultSelectBoxStyles));
			this.rows.add(choice.onDidSelect(event => change(event.value)));
		}
	}

	private update(): void {
		const missing = [...this.drafts.values()].some(({ field, value }) => field.required && (!value.trim() || (field.kind === 'checkbox' || field.kind === 'radio') && value === '/Off'));
		this.changes.textContent = missing ? localize('sessions.pdfPreview.tools.requiredMissing', 'A required field cannot be cleared.')
			: this.drafts.size > 500 ? localize('sessions.pdfPreview.tools.tooManyFields', 'Fill at most 500 fields per copy.')
				: localize('sessions.pdfPreview.tools.edits', '{0} fields changed', this.drafts.size);
		this.reset.enabled = this.drafts.size > 0;
		this.create.enabled = this.drafts.size > 0 && this.drafts.size <= 500 && !missing;
	}
}
