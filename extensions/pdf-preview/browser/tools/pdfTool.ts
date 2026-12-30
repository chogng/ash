import { Disposable, type Icon, type URI } from '../../../../sdk/builtin-editor/base.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';
import type { PdfProcessOperation, PdfProcessResult } from '../../../../sdk/builtin-editor/pdf.js';
import { defaultButtonStyles } from '../../../../sdk/builtin-editor/services.js';
import { Button, h } from '../../../../sdk/builtin-editor/ui.js';
import type { PdfDocumentModel } from '../pdfDocumentModel.js';

export interface PdfToolHost {
	readonly model: PdfDocumentModel;
	/** Visible page at entry, independent of the last rendered neighboring page. */
	readonly readerPage: number;
	run(message: string, task: (signal: AbortSignal) => Promise<void>): void;
	report(message: string, error?: boolean): void;
	pick(many: boolean): Promise<readonly URI[]>;
	open(resource: URI, signal: AbortSignal): Promise<PdfDocumentModel>;
	review(operation: PdfProcessOperation, sources: readonly PdfDocumentModel[], suffix: string, startPage?: number): void;
}

export function requireResult<T extends PdfProcessResult['kind']>(value: PdfProcessResult, kind: T, preparation = false): Extract<PdfProcessResult, { kind: T; }> {
	if (value.kind === 'unavailable') {
		if (preparation || kind === 'privacy') {
			throw new Error(localize('sessions.pdfPreview.tools.preparationUnavailable', 'Install or enable Ash PDF 0.5.0 or later and allow this operation in extension permissions.'));
		}
		throw new Error(localize('sessions.pdfPreview.tools.unavailable', 'Install or enable Ash PDF 0.4.0 or later and allow this operation in extension permissions.'));
	}
	if (value.kind === 'rejected') { throw new Error(value.message); }
	if (value.kind !== kind) { throw new Error(localize('sessions.pdfPreview.tools.invalid', 'The PDF extension returned an unexpected result.')); }
	return value as Extract<PdfProcessResult, { kind: T; }>;
}

export function toolButton(parent: HTMLElement, label: string, onClick: () => void, icon?: Icon, primary = false): Button {
	return new Button(parent, { ...defaultButtonStyles, label, icon, iconOnly: !!icon, title: icon ? label : undefined, presentation: primary ? 'primary' : 'secondary', onClick });
}

export function block(parent: HTMLElement, className: string, text = ''): HTMLElement {
	const node = h(parent.ownerDocument, 'div', { className, properties: { textContent: text } });
	parent.append(node);
	return node;
}

export abstract class PdfTool extends Disposable {
	protected readonly owner: Document;
	protected readonly model: PdfDocumentModel;

	constructor(protected readonly parent: HTMLElement, protected readonly host: PdfToolHost) {
		super();
		this.owner = parent.ownerDocument;
		this.model = host.model;
	}

	protected button(parent: HTMLElement, label: string, onClick: () => void, icon?: Icon, primary = false): Button {
		return this._register(toolButton(parent, label, onClick, icon, primary));
	}

	public activate(): void { }
	public deactivate(): void { }
	public get additionalSources(): number { return 0; }
	public history(_direction: 'undo' | 'redo'): boolean { return false; }
}
