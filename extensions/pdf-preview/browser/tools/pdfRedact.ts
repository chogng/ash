import { Lxicon } from '../../../../sdk/builtin-editor/base.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';
import type { PdfRect, PdfRedactionRegion, PdfSearchCursor, PdfSearchResult } from '../../../../sdk/builtin-editor/pdf.js';
import { type Button, InputBox, addDisposableListener, h } from '../../../../sdk/builtin-editor/ui.js';
import { PdfPreparationTool } from './pdfPreparationTool.js';
import { PdfRegionDrag, PdfRegionFields, validRegion, wholePage } from './pdfRegions.js';
import { type PdfToolHost, block } from './pdfTool.js';

const regionLimit = 1000;
interface MarkState { readonly regions: readonly PdfRedactionRegion[]; readonly index: number; }

/** Enlarge native glyph boxes before rasterization to cover antialiased edges. */
function pad(bounds: PdfRect): PdfRect {
	// A rotated line can be very tall. Base padding on the short side so
	// turning a page by 90 degrees cannot expand the mask into the next line.
	const margin = Math.max(0.002, Math.min(bounds.width, bounds.height) * 0.1);
	const x = Math.max(0, bounds.x - margin);
	const y = Math.max(0, bounds.y - margin);
	return { x, y, width: Math.min(1, bounds.x + bounds.width + margin) - x, height: Math.min(1, bounds.y + bounds.height + margin) - y };
}

export class PdfRedact extends PdfPreparationTool {
	private state: MarkState = { regions: [], index: -1 };
	private readonly past: MarkState[] = [];
	private readonly future: MarkState[] = [];
	private readonly selector: PdfRegionDrag;
	private readonly fields: PdfRegionFields;
	private readonly addByNumber: Button;
	private readonly full: Button;
	private readonly previousMark: Button;
	private readonly nextMark: Button;
	private readonly remove: Button;
	private readonly undo: Button;
	private readonly redo: Button;
	private readonly create: Button;
	private readonly count: HTMLElement;
	private readonly hint: HTMLElement;
	private searchInput?: InputBox;

	constructor(parent: HTMLElement, host: PdfToolHost) {
		super(parent, host, true);
		block(this.body, 'ash-pdf-tool-title', localize('sessions.pdfPreview.tools.markAreas', 'Mark areas to remove'));
		block(this.body, 'ash-pdf-tool-warning', localize('sessions.pdfPreview.tools.redactNotice', 'Every page becomes an image. Marked pixels are permanently blacked out. The copy loses searchable text, links, layers, attachments and PDF properties.'));
		block(this.body, 'ash-pdf-tool-description', localize('sessions.pdfPreview.tools.dragRedact', 'Drag over each private area. Check all pages, including scans and repeated text. Anything outside the marks stays visible.'));
		this.selector = this._register(new PdfRegionDrag(this.preview, pending => this.draw(pending), bounds => this.add([{ page: this.page, bounds }])));
		if (this.model.supportsSearch) { this.createSearch(); }
		this.hint = block(this.body, 'ash-pdf-tool-description');
		this.hint.setAttribute('role', 'status');
		this.hint.hidden = true;
		const manual = h(this.owner, 'details', { className: 'ash-pdf-manual-mark' });
		manual.append(h(this.owner, 'summary', { properties: { textContent: localize('sessions.pdfPreview.tools.coordinates', 'Enter an area by percentage') } }));
		this.body.append(manual);
		this.fields = this._register(new PdfRegionFields(manual, () => this.update()));
		this.fields.set({ x: 0.1, y: 0.1, width: 0.8, height: 0.1 });
		this.addByNumber = this.button(manual, localize('sessions.pdfPreview.tools.addArea', 'Mark area'), () => {
			const bounds = this.fields.bounds;
			if (bounds) { this.add([{ page: this.page, bounds }]); }
		});
		const tools = block(this.body, 'ash-pdf-tool-actions');
		this.full = this.button(tools, localize('sessions.pdfPreview.tools.markPage', 'Mark whole page'), () => this.add([{ page: this.page, bounds: wholePage }]));
		this.undo = this.button(tools, localize('sessions.pdfPreview.tools.undo', 'Undo'), () => this.history('undo'));
		this.redo = this.button(tools, localize('sessions.pdfPreview.tools.redo', 'Redo'), () => this.history('redo'));
		this.count = block(this.body, 'ash-pdf-tool-description');
		this.count.setAttribute('role', 'status');
		const navigation = block(this.body, 'ash-pdf-tool-actions');
		this.previousMark = this.button(navigation, localize('sessions.pdfPreview.tools.previousMark', 'Previous area'), () => this.select(-1), Lxicon.chevronLeft);
		this.nextMark = this.button(navigation, localize('sessions.pdfPreview.tools.nextMark', 'Next area'), () => this.select(1), Lxicon.chevronRight);
		this.remove = this.button(navigation, localize('sessions.pdfPreview.tools.removeMark', 'Remove mark'), () => {
			const { regions, index } = this.state;
			this.commit(regions.filter((_, i) => i !== index), Math.min(index, regions.length - 2));
		});
		this.create = this.button(this.actions, localize('sessions.pdfPreview.tools.create', 'Create copy'), () => {
			const { regions } = this.state;
			host.review({ kind: 'redact', regions }, [this.model], 'redacted', regions[0]?.page);
		}, undefined, true);
		this.update();
	}

	private draw(pending?: PdfRect): void {
		const { regions, index } = this.state;
		const here = regions.filter(region => region.page === this.page);
		const boxes = here.map(region => region.bounds);
		if (pending) { boxes.push(pending); }
		this.preview.setRegions(boxes, pending ? boxes.length - 1 : here.indexOf(regions[index]));
	}

	private update(): void {
		const { regions, index } = this.state;
		const hasSpace = regions.length < regionLimit;
		this.selector.enabled = this.full.enabled = hasSpace && !regions.some(mark =>
			mark.page === this.page && mark.bounds.width === 1 && mark.bounds.height === 1);
		this.addByNumber.enabled = this.full.enabled && !!this.fields.bounds;
		this.undo.enabled = this.past.length > 0;
		this.redo.enabled = this.future.length > 0;
		this.create.enabled = regions.length > 0;
		this.nextMark.enabled = this.previousMark.enabled = regions.length > 0 && (regions.length > 1 || index < 0);
		this.remove.enabled = index >= 0;
		this.count.textContent = index < 0
			? localize('sessions.pdfPreview.tools.markCount', '{0} areas marked. No area selected on this page.', regions.length)
			: localize('sessions.pdfPreview.tools.markPosition', 'Area {0} of {1} · Page {2}', index + 1, regions.length, this.page);
		this.draw();
	}

	protected override pageChanged(): void {
		this.selector.cancel();
		this.state = { regions: this.state.regions, index: this.state.regions.findIndex(mark => mark.page === this.page) };
		this.update();
	}

	private select(direction: number): void {
		const { regions, index } = this.state;
		const next = index < 0 ? direction < 0 ? regions.length - 1 : 0 : (index + direction + regions.length) % regions.length;
		this.restore({ regions, index: next });
	}

	private add(marks: readonly PdfRedactionRegion[]): void {
		const { regions } = this.state;
		if (!marks.length || marks.length + regions.length > regionLimit) { return; }
		this.commit([...regions, ...marks], regions.length);
	}

	private commit(regions: readonly PdfRedactionRegion[], index: number): void {
		this.hint.hidden = true;
		this.past.push(this.state);
		if (this.past.length > 50) { this.past.shift(); }
		this.future.length = 0;
		this.restore({ regions, index });
	}

	private restore(state: MarkState): void {
		if (state.index >= 0) { this.showPage(state.regions[state.index].page); }
		this.state = state;
		this.update();
	}

	public override history(direction: 'undo' | 'redo'): boolean {
		const [from, to] = direction === 'undo' ? [this.past, this.future] : [this.future, this.past];
		const state = from.pop();
		if (state) {
			this.hint.hidden = true;
			to.push(this.state);
			this.restore(state);
		}
		return true;
	}

	public override deactivate(): void {
		this.selector.cancel();
		if (this.searchInput) { this.searchInput.value = ''; }
	}

	private createSearch(): void {
		const row = block(this.body, 'ash-pdf-redact-search');
		const label = localize('sessions.pdfPreview.tools.findSensitive', 'Find text to mark');
		const input = this.searchInput = this._register(new InputBox(row, { ariaLabel: label, placeholder: label, presentation: 'form' }));
		input.inputElement.maxLength = 512;
		input.inputElement.autocomplete = 'off';
		input.inputElement.spellcheck = false;
		const submit = () => {
			const query = input.value;
			if (!query.trim()) { return; }
			input.value = '';
			this.hint.hidden = true;
			this.host.run(localize('sessions.pdfPreview.tools.locating', 'Locating text on all pages…'), signal => this.markText(query, signal));
		};
		const find = this.button(row, localize('sessions.pdfPreview.tools.markAll', 'Mark matches'), submit);
		find.enabled = false;
		this._register(input.onDidChange(value => find.enabled = !!value.trim()));
		this._register(addDisposableListener(input.inputElement, 'keydown', event => {
			if (event.key !== 'Enter' || event.isComposing) { return; }
			event.preventDefault();
			event.stopPropagation();
			submit();
		}));
	}

	/** No partial batch, search term or text excerpt enters the extension or undo history. */
	private async markText(query: string, signal: AbortSignal): Promise<void> {
		const source = this.model.current!.sha256;
		const check = async () => {
			if (await this.model.verifyCitation(source, signal) !== 'match') {
				throw new Error(localize('sessions.pdfPreview.tools.changed', 'A source PDF changed. Reopen it before continuing.'));
			}
		};
		await check();
		let cursor: PdfSearchCursor | null = { page: 1, offset: 0 };
		const marks: PdfRedactionRegion[] = [];
		const scans = new Set<number>();
		let matches = 0;
		while (cursor) {
			const result: PdfSearchResult = await this.model.search({ query, matchCase: false, wholeWord: false, isRegex: false, cursor }, signal);
			signal.throwIfAborted();
			const { next } = result;
			if (result.sha256 !== source || result.pageCount !== this.pageCount || result.invalidPattern || result.truncatedPages.length ||
				(next && (next.page < cursor.page || (next.page === cursor.page && next.offset <= cursor.offset)))) {
				throw incomplete();
			}
			for (const page of [...result.emptyPages, ...result.sparseImagePages ?? []]) { scans.add(page); }
			for (const match of result.matches) {
				if (match.page < 1 || match.page > this.pageCount || match.boundsTruncated || !match.bounds.length || !match.bounds.every(validRegion)) {
					throw incomplete();
				}
				if (marks.length + this.state.regions.length + match.bounds.length > regionLimit) {
					throw new Error(localize('sessions.pdfPreview.tools.tooManyMarks', 'The copy allows up to 1,000 areas. No search marks were added. Try a more specific phrase.'));
				}
				matches++;
				for (const rect of match.bounds) { marks.push({ page: match.page, bounds: pad(rect) }); }
			}
			cursor = next;
		}
		await check();
		signal.throwIfAborted();
		this.add(marks);
		this.hint.hidden = false;
		this.hint.classList.toggle('ash-pdf-tool-warning', scans.size > 0);
		this.hint.textContent = localize('sessions.pdfPreview.tools.foundMarks', 'Found {0} text matches. Review every area and check images manually.', matches)
			+ (scans.size ? ' ' + localize('sessions.pdfPreview.tools.scanWarning', '{0} pages may have little or no searchable text.', scans.size) : '');
	}
}

function incomplete(): Error {
	return new Error(localize('sessions.pdfPreview.tools.incompleteMarks', 'Some text could not be located reliably. No search marks were added. Mark those areas manually.'));
}
