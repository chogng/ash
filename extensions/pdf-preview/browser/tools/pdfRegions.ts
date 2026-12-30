import { Disposable, MutableDisposable, type IDisposable } from '../../../../sdk/builtin-editor/base.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';
import type { PdfRect } from '../../../../sdk/builtin-editor/pdf.js';
import { GlobalPointerMoveMonitor, InputBox, addDisposableListener } from '../../../../sdk/builtin-editor/ui.js';
import { block } from './pdfTool.js';
import type { PdfToolPreview } from './pdfToolPreview.js';

export const wholePage: PdfRect = { x: 0, y: 0, width: 1, height: 1 };

export function validRegion({ x, y, width, height }: PdfRect): boolean {
	return x >= 0 && y >= 0 && x < 1 && y < 1 && width > 0 && height > 0 && x + width <= 1.0000001 && y + height <= 1.0000001;
}

/** A manual rectangle is relative to the current displayed crop, including rotation. */
export class PdfRegionFields extends Disposable {
	private readonly inputs: readonly InputBox[];
	private readonly error: HTMLElement;
	private updating = false;

	constructor(parent: HTMLElement, onChange: (bounds?: PdfRect) => void) {
		super();
		const panel = block(parent, 'ash-pdf-region-fields');
		this.inputs = [
			localize('sessions.pdfPreview.tools.leftPercent', 'Left (%)'),
			localize('sessions.pdfPreview.tools.topPercent', 'Top (%)'),
			localize('sessions.pdfPreview.tools.widthPercent', 'Width (%)'),
			localize('sessions.pdfPreview.tools.heightPercent', 'Height (%)'),
		].map(label => {
			const cell = block(panel, 'ash-pdf-region-coordinate');
			block(cell, 'ash-pdf-tool-description', label);
			const input = this._register(new InputBox(cell, { ariaLabel: label, presentation: 'form' }));
			input.inputElement.inputMode = 'decimal';
			input.inputElement.maxLength = 8;
			this._register(input.onDidChange(() => {
				if (this.updating) { return; }
				onChange(this.validate());
			}));
			return input;
		});
		this.error = block(parent, 'ash-pdf-tool-description error', localize('sessions.pdfPreview.tools.invalidRegion', 'Width and height must be above zero. The area must fit inside the page.'));
		this.error.setAttribute('role', 'status');
		this.error.hidden = true;
	}

	public set(rect: PdfRect): void {
		this.updating = true;
		[rect.x, rect.y, rect.width, rect.height].forEach((fraction, i) => this.inputs[i].value = String(Math.round(fraction * 10000) / 100));
		this.updating = false;
		this.validate();
	}

	private validate(): PdfRect | undefined {
		const bounds = this.bounds;
		this.error.hidden = !!bounds;
		for (const input of this.inputs) { input.inputElement.setAttribute('aria-invalid', String(!bounds)); }
		return bounds;
	}

	public get bounds(): PdfRect | undefined {
		const [x, y, width, height] = this.inputs.map(input => {
			const value = input.value.trim();
			return /^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(value) ? Number(value.replace(',', '.')) / 100 : NaN;
		});
		const rect = { x, y, width, height };
		return validRegion(rect) ? rect : undefined;
	}
}

/** Use Ash's pointer capture and cancellation path for both crop and redaction. */
export class PdfRegionDrag extends Disposable {
	private readonly monitor = this._register(new GlobalPointerMoveMonitor());
	private readonly escape = this._register(new MutableDisposable<IDisposable>());

	constructor(
		private readonly preview: PdfToolPreview,
		private readonly render: (pending?: PdfRect) => void,
		private readonly commit: (box: PdfRect) => void,
	) {
		super();
		const sheet = preview.sheet;
		this.enabled = true;
		this._register(addDisposableListener(sheet, 'pointerdown', event => {
			if (event.button !== 0 || !event.isPrimary || this.monitor.isMonitoring() || !sheet.classList.contains('can-draw')) { return; }
			const rect = sheet.getBoundingClientRect();
			if (!rect.width || !rect.height) { return; }
			event.preventDefault();
			const box = (to: MouseEvent): PdfRect => {
				const fraction = (v: number) => Math.max(0, Math.min(1, v));
				// Round outward to the same hundredth of a percent as the fields.
				const x = Math.floor(fraction((Math.min(event.clientX, to.clientX) - rect.left) / rect.width) * 10000);
				const y = Math.floor(fraction((Math.min(event.clientY, to.clientY) - rect.top) / rect.height) * 10000);
				const right = Math.ceil(fraction((Math.max(event.clientX, to.clientX) - rect.left) / rect.width) * 10000);
				const bottom = Math.ceil(fraction((Math.max(event.clientY, to.clientY) - rect.top) / rect.height) * 10000);
				return { x: x / 10000, y: y / 10000, width: (right - x) / 10000, height: (bottom - y) / 10000 };
			};
			this.escape.value = addDisposableListener(sheet.ownerDocument, 'keydown', key => {
				if (key.key !== 'Escape') { return; }
				key.preventDefault();
				key.stopPropagation();
				this.cancel();
			}, true);
			this.monitor.startMonitoring(sheet, event.pointerId, event.buttons,
				move => this.render(box(move)),
				end => {
					this.escape.clear();
					if (end && 'clientX' in end && (end.type === 'pointerup' || end.type === 'mouseup')
						&& Math.abs(event.clientX - end.clientX) >= 2 && Math.abs(event.clientY - end.clientY) >= 2
						&& !sheet.closest('[hidden], [inert]')) {
						const bounds = box(end);
						if (validRegion(bounds)) { this.commit(bounds); }
					}
					this.render();
				}, event.pointerType);
		}));
	}

	public cancel(): void {
		this.monitor.stopMonitoring(true);
	}

	public set enabled(value: boolean) {
		this.preview.sheet.classList.toggle('can-draw', value);
		if (!value) { this.cancel(); }
	}
}
