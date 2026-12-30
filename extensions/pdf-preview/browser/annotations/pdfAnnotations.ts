import { Disposable, DisposableStore } from '../../../../sdk/builtin-editor/base.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';
import { type PdfAnnotation, type PdfAnnotationEdit } from '../../../../sdk/builtin-editor/pdf.js';
import { defaultButtonStyles } from '../../../../sdk/builtin-editor/services.js';
import { Button, InputBox, ScrollableElement, h } from '../../../../sdk/builtin-editor/ui.js';
import './media/pdfAnnotations.css';

export function isReviewAnnotation(annotation: PdfAnnotation): boolean {
	// PDFium includes document navigation links in the page's annotation array.
	return annotation.kind !== 'Link';
}

export class PdfAnnotations extends Disposable {
	private readonly note: HTMLTextAreaElement;
	private readonly annotations: HTMLElement;
	private readonly scrollable: ScrollableElement;
	private readonly rows = this._register(new DisposableStore());

	constructor(container: HTMLElement, private readonly applyEdit: (edit: PdfAnnotationEdit) => void) {
		super();
		const document = container.ownerDocument;
		this.annotations = h(document, 'div');
		this.scrollable = this._register(new ScrollableElement(container, { direction: 'vertical', vertical: 'auto', tabIndex: -1 }));
		this.scrollable.contentElement.classList.add('ash-sessions-pdf-annotations');
		this.note = this._register(this.createNote(this.scrollable.contentElement)).inputElement;
		this.scrollable.append(this.annotations);
	}

	private createNote(container: HTMLElement): InputBox<true> {
		const field = new InputBox(container, {
			flexibleHeight: true, presentation: 'form', multiline: { sizing: 'auto' },
			ariaLabel: localize('sessions.pdfPreview.noteText', 'Annotation text'),
		});
		field.inputElement.maxLength = 8192;
		return field;
	}

	get noteText(): string { return this.note.value; }

	setNoteEnabled(enabled: boolean): void {
		this.note.disabled = !enabled;
	}

	layout(): void {
		this.scrollable.layout();
	}

	clear(): void {
		this.rows.clear();
		this.annotations.replaceChildren();
		this.note.value = '';
	}

	setAnnotations(annotations: readonly PdfAnnotation[], restriction?: string): void {
		const document = this.annotations.ownerDocument;
		this.rows.clear();
		this.annotations.replaceChildren();
		if (restriction) {
			this.annotations.append(h(document, 'p', { properties: { textContent: restriction } }));
		}
		for (const annotation of annotations.filter(isReviewAnnotation)) {
			const item = h(document, 'div', { className: 'ash-sessions-pdf-annotation' });
			item.append(h(document, 'p', { properties: { textContent: `${annotation.kind}${annotation.author ? ` · ${annotation.author}` : ''}` } }));
			const contents = this.rows.add(this.createNote(item));
			contents.value = annotation.contents;
			if (restriction) {
				contents.inputElement.readOnly = true;
				this.annotations.append(item);
				continue;
			}
			for (const [label, edit] of [
				[localize('sessions.pdfPreview.updateAnnotation', 'Update'), () => ({ kind: 'update' as const, index: annotation.index, contents: contents.value })],
				[localize('sessions.pdfPreview.deleteAnnotation', 'Delete'), () => ({ kind: 'delete' as const, index: annotation.index })],
			] as const) {
				this.rows.add(new Button(item, { ...defaultButtonStyles, presentation: 'secondary', label, onClick: () => this.applyEdit(edit()) }));
			}
			this.annotations.append(item);
		}
	}
}
