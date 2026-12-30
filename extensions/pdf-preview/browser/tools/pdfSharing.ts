import { localize } from '../../../../sdk/builtin-editor/nls.js';
import type { PdfCleanupItem, PdfPrivacyCounts } from '../../../../sdk/builtin-editor/pdf.js';
import { defaultCheckboxStyles, defaultSelectBoxStyles } from '../../../../sdk/builtin-editor/services.js';
import { type Button, Checkbox, InputBox, SelectBox } from '../../../../sdk/builtin-editor/ui.js';
import { PdfPreparationTool } from './pdfPreparationTool.js';
import { type PdfToolHost, block, requireResult } from './pdfTool.js';

export const cleanupLabels: Readonly<Record<PdfCleanupItem, string>> = {
	metadata: localize('sessions.pdfPreview.tools.metadata', 'Document properties and XMP'),
	attachments: localize('sessions.pdfPreview.tools.embeddedFiles', 'Embedded files'),
	actions: localize('sessions.pdfPreview.tools.actions', 'Scripts and automatic actions'),
	links: localize('sessions.pdfPreview.tools.links', 'Links'),
	annotations: localize('sessions.pdfPreview.tools.notes', 'All annotations'),
};

export const cleanupItems = Object.keys(cleanupLabels) as PdfCleanupItem[];

export function sizeLabel(bytes: number): string {
	return localize('sessions.pdfPreview.tools.byteCount', '{0} bytes', bytes.toLocaleString());
}

function targetSize(input: string, unit: number): number | undefined {
	const value = input.trim();
	if (!value) { return 0; }
	if (!/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(value)) { return; }
	const bytes = Math.floor(Number(value.replace(',', '.')) * unit);
	return bytes > 0 && bytes <= 64 * 1024 * 1024 ? bytes : undefined;
}

export class PdfCompress extends PdfPreparationTool {
	constructor(parent: HTMLElement, host: PdfToolHost) {
		super(parent, host);
		const body = this.body;
		block(body, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.shrink', 'Reduce file size'));
		const size = this.model.current!.fileSize;
		if (size > 0) { block(body, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.originalBytes', 'Original size {0}', sizeLabel(size))); }
		const label = localize('sessions.pdfPreview.tools.target', 'Target size');
		block(body, 'ash-pdf-tool-label', label);
		const row = block(body, 'ash-pdf-size-row');
		const target = this._register(new InputBox(row, {
			presentation: 'form', ariaLabel: label, placeholder: localize('sessions.pdfPreview.tools.automatic', 'Automatic'),
		}));
		target.inputElement.inputMode = 'decimal';
		target.inputElement.maxLength = 14;
		let unit = 1024 * 1024;
		const units = this._register(new SelectBox(row, {
			ariaLabel: localize('sessions.pdfPreview.tools.sizeUnit', 'Size unit'), presentation: 'field', selectedValue: 'MiB',
			options: ['MiB', 'KiB', 'B'].map(value => ({ value, label: value })),
		}, defaultSelectBoxStyles));
		const hint = block(body, 'ash-pdf-tool-description');
		const lossy = this._register(new Checkbox(body, {
			...defaultCheckboxStyles,
			label: localize('sessions.pdfPreview.tools.lossy', 'Allow lower image quality'),
		}));
		block(body, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.losslessHint', 'Lossless compression runs first. Smaller images can blur fine print. Text stays searchable.'));
		block(body, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.bestSize', 'If the target is out of reach, the preview shows the smallest verified result. The copy never exceeds the original size.'));
		const create = this.button(this.actions, localize('sessions.pdfPreview.tools.create', 'Create copy'), () => {
			const targetBytes = targetSize(target.value, unit);
			if (targetBytes !== undefined) {
				host.review({ kind: 'compress', targetBytes, allowLossy: lossy.checked }, [this.model], 'compressed', this.page);
			}
		}, undefined, true);
		const update = () => {
			const bytes = targetSize(target.value, unit);
			create.enabled = bytes !== undefined;
			target.inputElement.setAttribute('aria-invalid', String(!create.enabled));
			hint.classList.toggle('error', !create.enabled);
			hint.textContent = bytes === undefined ? localize('sessions.pdfPreview.tools.sizeError', 'Enter a size between 1 byte and 64 MiB.')
				: bytes ? localize('sessions.pdfPreview.tools.maxBytes', 'Maximum {0}', sizeLabel(bytes))
					: localize('sessions.pdfPreview.tools.sizeHint', 'Leave blank to compress without a size target.');
		};
		this._register(target.onDidChange(update));
		this._register(units.onDidSelect(e => { unit = e.value === 'MiB' ? 1024 * 1024 : e.value === 'KiB' ? 1024 : 1; update(); }));
		update();
	}
}

export class PdfSanitize extends PdfPreparationTool {
	private readonly options = new Map<PdfCleanupItem, { box: Checkbox; count: HTMLElement; }>();
	private readonly status: HTMLElement;
	private readonly create: Button;
	private ready = false;

	constructor(parent: HTMLElement, host: PdfToolHost) {
		super(parent, host);
		block(this.body, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.removeData', 'Remove hidden information'));
		block(this.body, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.indicators', 'Counts show PDF structures. A single file or link can appear in several places.'));
		this.status = block(this.body, 'ash-pdf-tool-description');
		this.status.setAttribute('role', 'status');
		for (const key of cleanupItems) {
			const row = block(this.body, 'ash-pdf-cleanup-row');
			const box = this._register(new Checkbox(row, {
				...defaultCheckboxStyles, label: cleanupLabels[key],
				checked: key !== 'links' && key !== 'annotations', onChange: () => this.update(),
			}));
			box.enabled = false;
			const count = block(row, 'ash-pdf-tool-counter');
			this.options.set(key, { box, count });
		}
		block(this.body, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.linkedData', 'Removing annotations also removes link and file annotations. Removing embedded files keeps ordinary notes.'));
		block(this.body, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.cleanupLimit', 'Page content and image metadata may still contain private information. Use Redact for visible text or images.'));
		this.button(this.actions, localize('sessions.pdfPreview.tools.inspect', 'Scan again'), () => this.inspect());
		this.create = this.button(this.actions, localize('sessions.pdfPreview.tools.create', 'Create copy'), () => {
			host.review({ kind: 'sanitize', remove: this.selected() }, [this.model], 'cleaned', this.page);
		}, undefined, true);
		this.update();
	}

	public override activate(): void {
		super.activate();
		if (!this.ready) { this.inspect(); }
	}

	private inspect(): void {
		this.ready = false;
		this.status.textContent = '';
		this.update();
		this.host.run(localize('sessions.pdfPreview.tools.scanning', 'Checking PDF structures…'), async signal => {
			const { result } = await this.model.processPdf({ kind: 'inspectPrivacy' }, [], signal);
			const { privacy, blockedBy } = requireResult(result, 'privacy');
			this.ready = blockedBy.length === 0;
			this.showCounts(privacy);
			this.status.classList.toggle('error', !this.ready);
			this.status.textContent = !this.ready
				? localize('sessions.pdfPreview.tools.protectedCopy', 'This PDF contains a form, a signature or a restriction. Cleanup is unavailable.')
				: Object.values(privacy).some(Boolean) ? '' : localize('sessions.pdfPreview.tools.noneDetected', 'No matching structures found.');
			this.update();
		});
	}

	private showCounts(privacy: PdfPrivacyCounts): void {
		for (const [key, { count }] of this.options) {
			count.textContent = String(privacy[key]);
			count.setAttribute('aria-label', localize('sessions.pdfPreview.tools.structureCount', '{0} found for {1}', privacy[key], cleanupLabels[key]));
		}
	}

	private selected(): PdfCleanupItem[] {
		return cleanupItems.filter(key => this.options.get(key)!.box.checked);
	}

	private update(): void {
		for (const { box } of this.options.values()) { box.enabled = this.ready; }
		this.create.enabled = this.ready && this.selected().length > 0;
	}
}
