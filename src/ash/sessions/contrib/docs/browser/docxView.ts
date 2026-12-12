import './docxEditorPane.css';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { changedText } from './docxDocument.js';
import { word } from './docxPackage.js';
import { DocxLayout } from './docxLayout.js';
import type { DocxWorkingCopy } from './docxWorkingCopy.js';

interface Caret {
	readonly index: number;
	readonly offset: number;
}

function textOffset(block: HTMLElement, node: Node, offset: number): number {
	const range = block.ownerDocument.createRange();
	range.selectNodeContents(block);
	range.setEnd(node, offset);
	return range.toString().length;
}

function restoreCaret(host: HTMLElement, caret: Caret): void {
	const blocks = host.querySelectorAll<HTMLElement>('p[data-index="' + caret.index + '"]');
	const block = Array.from(blocks).reverse().find(item => Number(item.dataset.start ?? 0) <= caret.offset);
	if (!block) return;
	block.focus({ preventScroll: true });
	let offset = caret.offset - Number(block.dataset.start ?? 0);
	const walker = host.ownerDocument.createTreeWalker(block, 4);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const length = node.textContent?.length ?? 0;
		if (length >= offset) {
			host.ownerDocument.getSelection()?.collapse(node, offset);
			return;
		}
		offset -= length;
	}
	host.ownerDocument.getSelection()?.collapse(block, block.childNodes.length);
}

/** The browser handles IME and caret navigation. Commit the changed interval back to the owning XML paragraph. */
export class DocxView extends Disposable {
	private composing = false;
	private caret: Caret | undefined;
	private layout = { pages: 0, approximate: false };
	private pendingBlock: HTMLElement | undefined;
	private readonly heights = new WeakMap<HTMLElement, number>();
	private readonly rendered = new WeakMap<HTMLElement, string>();

	constructor(
		private readonly host: HTMLElement,
		private readonly copy: DocxWorkingCopy,
		private readonly refresh: (layout: { pages: number; approximate: boolean; }) => void,
	) {
		super();
		this._register(copy.onDidChangeContent(() => {
			const block = this.pendingBlock;
			// The browser already laid out a single plain run. Leave the selection and IME host
			// intact when the line count is unchanged and no page boundary cuts this paragraph.
			if (block && block.isConnected && block.offsetHeight === this.heights.get(block)
				&& block.childNodes.length === 1 && block.firstElementChild?.tagName === 'SPAN'
				&& block.firstElementChild.childNodes.length === 1 && block.firstElementChild.firstChild?.nodeType === 3
				&& block.textContent === copy.document.pkg.body.getElementsByTagNameNS(word, 'p')[Number(block.dataset.index)]?.getElementsByTagNameNS(word, 't')[0]?.textContent
				&& this.host.querySelectorAll('p[data-index="' + block.dataset.index + '"]').length === 1) {
				this.rendered.set(block, block.textContent ?? '');
				this.refresh(this.layout);
				return;
			}
			this.render();
		}));
		this._register(addDisposableListener(host, 'compositionstart', () => { this.composing = true; }));
		this._register(addDisposableListener(host, 'compositionend', event => {
			this.composing = false;
			this.input(event);
		}));
		this._register(addDisposableListener(host, 'input', event => { if (!this.composing) this.input(event); }));
		this._register(addDisposableListener(host, 'beforeinput', event => {
			const input = event as InputEvent;
			if (this.composing || input.isComposing) return;
			if (input.inputType === 'insertParagraph' || input.inputType === 'insertLineBreak') {
				input.preventDefault();
				this.insert(input, '\n');
			}
			if (input.inputType === 'historyUndo' || input.inputType === 'historyRedo') {
				input.preventDefault();
				this.history(input.inputType === 'historyRedo');
			}
		}));
		this._register(addDisposableListener(host, 'paste', event => {
			event.preventDefault();
			const text = event.clipboardData?.getData('text/plain');
			if (text) this.insert(event, text.replace(/\r\n?/g, '\n'));
		}));
		this._register(addDisposableListener(host, 'drop', event => event.preventDefault()));
		this._register(addDisposableListener(host, 'keydown', event => {
			if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing) return;
			if (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y') {
				event.preventDefault();
				event.stopPropagation();
				this.history(event.shiftKey || event.key.toLowerCase() === 'y');
			}
		}, true));
		this.render();
	}

	history(redo: boolean): void {
		if (!this.copy.readonly) this.copy.update(doc => redo ? doc.redo() : doc.undo());
	}

	private insert(event: Event, text: string): void {
		const block = event.target as HTMLElement;
		const selection = this.host.ownerDocument.getSelection();
		if (!this.rendered.has(block) || !selection?.rangeCount) return;
		const range = selection.getRangeAt(0);
		if (!block.contains(range.startContainer) || !block.contains(range.endContainer)) return;
		const start = textOffset(block, range.startContainer, range.startOffset);
		const end = textOffset(block, range.endContainer, range.endOffset);
		this.commit(block, start, end, text);
	}

	private input(event: Event): void {
		const block = event.target as HTMLElement;
		const previous = this.rendered.get(block);
		const current = block.textContent ?? '';
		if (previous === undefined || !this.host.contains(block) || current === previous) return;
		const change = changedText(previous, current);
		this.pendingBlock = block;
		try { this.commit(block, change.start, change.end, change.text); }
		finally { this.pendingBlock = undefined; }
	}

	private commit(block: HTMLElement, start: number, end: number, text: string): void {
		const index = Number(block.dataset.index);
		const base = Number(block.dataset.start ?? 0);
		const lines = text.split('\n');
		this.caret = { index: index + lines.length - 1, offset: lines.length > 1 ? lines.at(-1)!.length : base + start + text.length };
		try { this.copy.update(doc => doc.replace(index, base + start, base + end, text)); }
		catch (error) { this.render(); throw error; }
		finally { this.caret = undefined; }
	}

	render(): void {
		const viewport = this.host.parentElement;
		const scroll = viewport?.scrollTop ?? 0;
		this.layout = new DocxLayout(this.host, this.copy.document, this.copy.readonly).render();
		for (const block of this.host.querySelectorAll<HTMLElement>('p[contenteditable]')) {
			this.rendered.set(block, block.textContent ?? '');
			this.heights.set(block, block.offsetHeight);
		}
		if (this.caret) restoreCaret(this.host, this.caret);
		if (viewport) viewport.scrollTop = scroll;
		this.refresh(this.layout);
	}
}
