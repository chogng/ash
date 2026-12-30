import { Disposable, DisposableStore, Lxicon, MutableDisposable, type URI, basename, isCancellationError, toDisposable } from '../../../../sdk/builtin-editor/base.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';
import type { PdfProcessedCopy, PdfProcessOperation } from '../../../../sdk/builtin-editor/pdf.js';
import { IContextMenuService, IFileDialogService, IInstantiationService } from '../../../../sdk/builtin-editor/services.js';
import { type Button, TabList, type TabListItem, addDisposableListener, getActiveElement, h } from '../../../../sdk/builtin-editor/ui.js';
import { PdfDocumentModel } from '../pdfDocumentModel.js';
import { PdfCompare } from './pdfCompare.js';
import { PdfForm } from './pdfForm.js';
import { PdfOrganizer } from './pdfOrganizer.js';
import { PdfOcr } from './pdfOcr.js';
import { PdfCompress, PdfSanitize, cleanupItems, cleanupLabels, sizeLabel } from './pdfSharing.js';
import { PdfCrop } from './pdfCrop.js';
import { PdfRedact } from './pdfRedact.js';
import { type PdfTool, type PdfToolHost, block, requireResult, toolButton } from './pdfTool.js';
import { PdfToolPreview } from './pdfToolPreview.js';
import './media/pdfTools.css';

const preparation = { compress: PdfCompress, crop: PdfCrop, redact: PdfRedact, sanitize: PdfSanitize };
const panels = { organize: PdfOrganizer, compare: PdfCompare, form: PdfForm, ocr: PdfOcr, ...preparation };
type Mode = keyof typeof panels;
let nextId = 0;

/** One workspace per open editor. Hiding tools keeps the plan and pending form values. */
export class PdfTools extends Disposable implements PdfToolHost {
	readonly element: HTMLElement;
	public readerPage = 1;
	private readonly tabs: TabList<Mode>;
	private readonly tabItems: TabListItem<Mode>[];
	private readonly body: HTMLElement;
	private readonly controls: HTMLElement;
	private readonly message: HTMLElement;
	private readonly cancel: Button;
	private readonly sections = new Map<Mode, { panel: HTMLElement; tool: PdfTool; }>();
	private readonly preview = this._register(new MutableDisposable<DisposableStore>());
	private readonly previewPanel: HTMLElement;
	private active: Mode = 'organize';
	private running?: AbortController;

	constructor(
		parent: HTMLElement,
		public readonly model: PdfDocumentModel,
		private readonly close: () => void,
		@IFileDialogService private readonly dialogs: IFileDialogService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextMenuService menus: IContextMenuService,
	) {
		super();
		const doc = parent.ownerDocument;
		const label = localize('sessions.pdfPreview.tools.title', 'PDF tools');
		const prefix = `ash-pdf-tools-${++nextId}`;
		this.element = h(doc, 'section', { className: 'ash-pdf-tools', attributes: { 'aria-label': label } });
		parent.append(this.element);
		this._register(toDisposable(() => {
			this.running?.abort();
			this.element.remove();
		}));
		const header = block(this.element, 'ash-pdf-tools-header');
		this.controls = block(header, 'ash-pdf-tools-tabs');
		this.tabs = this._register(new TabList<Mode>(this.controls, {
			ariaLabel: label, presentation: 'underline', overflowMenu: { provider: menus, resizeTargets: [header] }, onActivate: mode => this.select(mode),
		}));
		const titles = {
			organize: localize('sessions.pdfPreview.tools.organize', 'Organize pages'),
			compare: localize('sessions.pdfPreview.tools.compare', 'Compare'),
			form: localize('sessions.pdfPreview.tools.form', 'Fill form'),
			ocr: localize('sessions.pdfPreview.tools.ocr', 'Searchable PDF'),
			compress: localize('sessions.pdfPreview.tools.compress', 'Compress'),
			crop: localize('sessions.pdfPreview.tools.crop', 'Crop'),
			redact: localize('sessions.pdfPreview.tools.redact', 'Redact'),
			sanitize: localize('sessions.pdfPreview.tools.sanitize', 'Clean up'),
		};
		this.tabItems = (Object.keys(panels) as Mode[]).filter(id => this.model.supportsPreparation || !(id in preparation))
			.map(id => ({ id, value: id, tabId: `${prefix}-${id}-tab`, panelId: `${prefix}-${id}`, label: titles[id] }));
		this._register(toolButton(header, localize('sessions.pdfPreview.tools.close', 'Close PDF tools'), () => this.dismiss(), Lxicon.close));
		this.body = block(this.element, 'ash-pdf-tools-body');
		this.previewPanel = block(this.element, 'ash-pdf-tool-panel ash-pdf-tool-review');
		this.previewPanel.hidden = true;
		const footer = block(this.element, 'ash-pdf-tools-footer');
		this.message = block(footer, 'ash-pdf-tools-status');
		this.message.setAttribute('role', 'status');
		this.cancel = this._register(toolButton(footer, localize('sessions.pdfPreview.tools.cancel', 'Cancel'), () => this.running?.abort()));
		this.cancel.element.hidden = true;
		this._register(addDisposableListener(this.element, 'keydown', event => {
			if (event.isComposing || event.defaultPrevented || event.key !== 'Escape') { return; }
			event.preventDefault();
			event.stopPropagation();
			if (this.running) { this.running.abort(); }
			else if (this.preview.value) { this.back(); }
			else { this.dismiss(); }
		}));
		this.element.hidden = true;
	}

	public get visible(): boolean { return !this.element.hidden; }

	public show(readerPage: number): void {
		this.readerPage = readerPage;
		this.element.hidden = false;
		this.select(this.active);
		this.focus();
	}

	public dismiss(): void {
		this.running?.abort();
		this.sections.get(this.active)?.tool.deactivate();
		this.back();
		this.element.hidden = true;
		this.close();
	}

	public focus(): void {
		if (this.running) { this.cancel.focus(); }
		else if (this.preview.value) { this.previewPanel.querySelector('button')?.focus(); }
		else { this.tabs.focusSelected(); }
	}

	public history(direction: 'undo' | 'redo'): boolean {
		return !this.running && !this.preview.value && !!this.sections.get(this.active)?.tool.history(direction);
	}

	private select(mode: Mode): void {
		if (this.running || this.preview.value) { return; }
		if (mode !== this.active) { this.sections.get(this.active)?.tool.deactivate(); }
		this.active = mode;
		this.report('');
		this.tabs.setTabs(this.tabItems, mode);
		if (!this.sections.has(mode)) {
			const panel = block(this.body, `ash-pdf-tool-panel ash-pdf-tool-${mode}`);
			const item = this.tabItems.find(tab => tab.id === mode)!;
			panel.id = item.panelId!;
			panel.setAttribute('role', 'tabpanel');
			panel.setAttribute('aria-labelledby', item.tabId);
			const tool = this._register(new panels[mode](panel, this));
			this.sections.set(mode, { panel, tool });
		}
		for (const [id, section] of this.sections) { section.panel.hidden = id !== mode; }
		this.sections.get(mode)!.tool.activate();
	}

	public report(message: string, error = false): void {
		this.message.classList.toggle('error', error);
		this.message.textContent = message;
	}

	public run(message: string, task: (signal: AbortSignal) => Promise<void>): void {
		if (this.running) { return; }
		const request = this.running = new AbortController();
		const focus = getActiveElement(this.element.ownerDocument) as HTMLElement | null;
		this.report(message);
		this.cancel.element.hidden = false;
		this.body.inert = this.controls.inert = this.previewPanel.inert = true;
		this.body.setAttribute('aria-busy', 'true');
		this.cancel.focus();
		void task(request.signal).then(() => {
			if (this.message.textContent === message) { this.report(''); }
		}, error => {
			if (!request.signal.aborted && !isCancellationError(error)) {
				this.report(error instanceof Error ? error.message : String(error), true);
			} else { this.report(localize('sessions.pdfPreview.tools.cancelled', 'Operation cancelled.')); }
		}).finally(() => {
			this.running = undefined;
			if (this.isDisposed) { return; }
			const restore = this.visible && getActiveElement(this.element.ownerDocument) === this.cancel.element;
			this.body.inert = this.controls.inert = !!this.preview.value;
			this.previewPanel.inert = false;
			this.body.removeAttribute('aria-busy');
			this.cancel.element.hidden = true;
			if (restore) {
				if (focus?.isConnected && focus.getClientRects().length) { focus.focus({ preventScroll: true }); }
				else { this.focus(); }
			}
		});
	}

	public async pick(many: boolean): Promise<readonly URI[]> {
		return await this.dialogs.showOpenDialog({
			title: many ? localize('sessions.pdfPreview.tools.add', 'Add PDFs') : localize('sessions.pdfPreview.tools.choose', 'Choose a PDF to compare'),
			canSelectFiles: true, canSelectFolders: false, canSelectMany: many,
			filters: [{ name: 'PDF', extensions: ['pdf'] }],
		}) ?? [];
	}

	public async open(resource: URI, signal: AbortSignal, initialBytes?: Uint8Array): Promise<PdfDocumentModel> {
		signal.throwIfAborted();
		this.checkCapacity();
		const model = this.instantiation.createInstance(PdfDocumentModel, { resource, initialBytes });
		try {
			await model.open();
			signal.throwIfAborted();
			await model.render(1, undefined, { dimension: 256, signal });
			signal.throwIfAborted();
			return model;
		} catch (error) {
			model.dispose();
			throw error;
		}
	}

	/** Leave a slot for the transient output on connections holding a comparison and a page plan. */
	private checkCapacity(): void {
		let documents = 1;
		for (const { tool } of this.sections.values()) { documents += tool.additionalSources; }
		if (documents >= 8) {
			throw new Error(localize('sessions.pdfPreview.tools.capacity', 'Clear the comparison or reset the page plan to free a PDF slot.'));
		}
	}

	public review(operation: PdfProcessOperation, sources: readonly PdfDocumentModel[], suffix: string, startPage = 1): void {
		this.run(localize('sessions.pdfPreview.tools.preparing', 'Creating and checking a new PDF…'), async signal => {
			this.checkCapacity();
			const { result, check } = await sources[0].processPdf(operation, sources.slice(1), signal);
			const copy = requireResult(result, 'copy', operation.kind in preparation);
			const document = await this.open(this.model.resource, signal, copy.bytes);
			// The reopened preview independently identifies the bytes the user will save.
			const first = document.current;
			if (!first || first.sha256 !== copy.sha256 || first.pageCount !== copy.pageCount) {
				document.dispose();
				throw new Error(localize('sessions.pdfPreview.tools.invalid', 'The PDF extension returned an unexpected result.'));
			}
			const store = this.preview.value = new DisposableStore();
			store.add(document);
			this.body.hidden = true;
			this.previewPanel.hidden = false;
			const pageView = block(this.previewPanel, 'ash-pdf-tool-page');
			const page = store.add(new PdfToolPreview(pageView, localize('sessions.pdfPreview.tools.preview', 'Output preview')));
			const pager = block(pageView, 'ash-pdf-tool-actions');
			let current = Math.min(startPage, copy.pageCount);
			const previous = store.add(toolButton(pager, localize('sessions.pdfPreview.previous', 'Previous page'), () => show(current - 1), Lxicon.chevronLeft));
			const counter = block(pager, 'ash-pdf-tool-counter');
			const next = store.add(toolButton(pager, localize('sessions.pdfPreview.next', 'Next page'), () => show(current + 1), Lxicon.chevronRight));
			if (operation.kind in preparation) { page.addZoomControl(pager); }
			const show = (number: number) => {
				current = number;
				previous.enabled = number > 1;
				next.enabled = number < copy.pageCount;
				counter.textContent = `${number} / ${copy.pageCount}`;
				page.show(document, number);
			};
			show(current);
			const details = block(this.previewPanel, 'ash-pdf-tool-settings');
			block(details, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.review', 'Review the new PDF'));
			block(details, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.pageTotal', '{0} pages · {1} KB', copy.pageCount, Math.ceil(copy.bytes.length / 1024)));
			const items = block(details, 'ash-pdf-tool-scroll');
			this.verification(items, copy.verification, store, show);
			const buttons = block(details, 'ash-pdf-tool-actions');
			store.add(toolButton(buttons, localize('sessions.pdfPreview.tools.back', 'Back'), () => this.back()));
			store.add(toolButton(buttons, localize('sessions.pdfPreview.tools.save', 'Save copy…'), () => this.run(
				localize('sessions.pdfPreview.tools.saving', 'Saving a new PDF…'), async saveSignal => {
					const target = await this.model.saveProcessedCopy(copy.bytes, suffix, check, saveSignal);
					if (!target) { return; }
					this.back();
					this.report(localize('sessions.pdfPreview.tools.saved', 'Saved {0}. The original PDF is unchanged.', basename(target)));
				},
			), undefined, true));
		});
	}

	private verification(parent: HTMLElement, verification: PdfProcessedCopy['verification'], store: DisposableStore, show: (page: number) => void): void {
		const { warnings, filledFields, skippedFields, ocrPages, skippedPages } = verification;
		block(parent, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.separate', 'Save to a new filename to keep the source PDFs unchanged.'));
		const { compression, crop, redaction, cleanup } = verification;
		if (compression) {
			const { inputBytes, outputBytes, targetBytes, attempts, images } = compression;
			const percent = Math.floor((inputBytes - outputBytes) * 1000 / inputBytes) / 10;
			block(parent, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.sizeResult', '{0} → {1}', sizeLabel(inputBytes), sizeLabel(outputBytes)));
			block(parent, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.savings', 'Saved {0} ({1}%). Attempts {2} · Repacked images {3}', sizeLabel(inputBytes - outputBytes), percent, attempts, images));
			if (targetBytes) {
				if (outputBytes <= targetBytes) {
					block(parent, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.targetMet', 'Target met ({0}).', sizeLabel(targetBytes)));
				} else {
					block(parent, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.targetMiss', 'Target missed by {0}. This copy is larger than the requested {1}.', sizeLabel(outputBytes - targetBytes), sizeLabel(targetBytes)));
				}
			}
			if (inputBytes === outputBytes) {
				block(parent, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.sameSize', 'No smaller verified PDF was found. The new file is identical to the original.'));
			}
			if (compression.lossy) {
				block(parent, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.lossyResult', 'Image quality was reduced. Review small print before sharing.'));
			}
		}
		if (crop) {
			block(parent, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.cropResult', 'Cropped {0} of {1} selected pages', crop.changed, crop.selected));
			if (crop.blank.length) {
				block(parent, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.blankSkipped', 'Blank pages left unchanged ({0})', crop.blank.join(', ')));
			}
			block(parent, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.recoverable', 'Cropping only changes the visible area. Hidden content can be recovered.'));
		}
		if (redaction) {
			block(parent, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.redacted', 'Removed {0} areas on {1} pages', redaction.regions, redaction.pages.length));
			block(parent, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.imageOnly', 'Every page is now an image. Check the visible content on all pages before sharing.'));
			for (const number of redaction.pages) {
				store.add(toolButton(parent, localize('sessions.pdfPreview.tools.checkPage', 'Review page {0}', number), () => show(number)));
			}
		}
		if (cleanup) {
			block(parent, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.cleanupResult', 'Structures before and after cleanup'));
			for (const item of cleanupItems) {
				const row = block(parent, 'ash-pdf-cleanup-row');
				block(row, 'ash-pdf-tool-description', cleanupLabels[item]);
				block(row, 'ash-pdf-tool-counter', `${cleanup.before[item]} → ${cleanup.after[item]}`);
			}
			block(parent, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.cleanupLimit', 'Page content and image metadata may still contain private information. Use Redact for visible text or images.'));
		}
		for (const warning of warnings) {
			if (!coveredByReport(warning, verification)) { block(parent, 'ash-pdf-tool-warning', warning); }
		}
		if (filledFields.length) {
			block(parent, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.filled', 'Filled fields ({0})', filledFields.length));
			block(parent, 'ash-pdf-tool-description', filledFields.join(', '));
		}
		for (const field of skippedFields) { block(parent, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.skippedField', 'Skipped {0} ({1})', field.name, field.reason)); }
		if (ocrPages.length) {
			block(parent, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.recognized', 'Recognized pages ({0})', ocrPages.length));
			block(parent, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.confidence', 'Check names and numbers. OCR confidence is an estimate.'));
		}
		for (const p of ocrPages) {
			store.add(toolButton(parent, localize('sessions.pdfPreview.tools.words', 'Page {0} · {1} words · {2}% confidence', p.page, p.words, Math.round(p.confidence)), () => show(p.page)));
		}
		for (const p of skippedPages) {
			const reason = p.reason === 'existing_text' ? localize('sessions.pdfPreview.tools.textPresent', 'Existing text') : localize('sessions.pdfPreview.tools.noWords', 'No new words');
			store.add(toolButton(parent, localize('sessions.pdfPreview.tools.pageSkipped', 'Page {0} unchanged · {1}', p.page, reason), () => show(p.page)));
		}
	}

	private back(): void {
		if (!this.preview.value) { return; }
		this.preview.clear();
		this.previewPanel.replaceChildren();
		this.previewPanel.hidden = true;
		this.body.hidden = false;
		this.controls.inert = this.body.inert = !!this.running;
		this.report('');
		if (!this.running) { this.focus(); }
	}
}

/** Known package notices have localized, structured equivalents. Keep unfamiliar warnings. */
function coveredByReport(warning: string, proof: PdfProcessedCopy['verification']): boolean {
	switch (warning) {
		case 'The requested size could not be reached.':
		case 'Image quality was reduced. Review small print before sharing.':
		case 'No smaller verified PDF was found. The new file is identical to the original.': return !!proof.compression;
		case 'Cropping only changes the visible area. Hidden content can be recovered.': return !!proof.crop;
		case 'All pages are images. Text, links, layers, metadata and attachments were discarded. Check all visible content outside the marked areas.': return !!proof.redaction;
		case 'Cleanup only removes selected PDF structures. Page content and image metadata can still disclose information.': return !!proof.cleanup;
		default: return false;
	}
}
