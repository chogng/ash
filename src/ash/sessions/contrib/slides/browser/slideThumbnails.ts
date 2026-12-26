import { addDisposableListener, h, stopEvent, svg } from '../../../../base/browser/dom.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import type { CanvasFrameNavigator } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import { CanvasMediaPreview } from '../../canvasEditor/browser/rendering/canvasMedia.js';
import { renderCanvasShape } from '../../canvasEditor/browser/rendering/canvasSvgRenderer.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';

/** Keep the focused thumbnail and scroll position stable across edits and reordering. */
export class SlideThumbnails extends Disposable {
	readonly element: HTMLElement;
	grid = false;
	private readonly media = this._register(new CanvasMediaPreview());
	private readonly items = new Map<string, { button: HTMLButtonElement; frame: CanvasShape; }>();

	constructor(owner: Document, private readonly pages: CanvasFrameNavigator, private readonly document: CanvasWorkingCopy) {
		super();
		this.element = h(owner, 'nav', { className: 'ash-slide-thumbnails' });
		this._register(addDisposableListener(this.element, 'click', event => {
			const id = (event.target as Element).closest('button')?.dataset.slideId;
			if (id) { pages.select(id); }
		}));
		this._register(addDisposableListener(this.element, 'keydown', event => {
			const frames = pages.frames;
			const index = frames.findIndex(frame => frame.id === pages.selectedId);
			const columns = this.grid ? owner.defaultView!.getComputedStyle(this.element).gridTemplateColumns.split(' ').length : 1;
			let next: number;
			switch (event.key) {
				case 'ArrowLeft': next = index - 1; break;
				case 'ArrowRight': next = index + 1; break;
				case 'ArrowUp': next = index - columns; break;
				case 'ArrowDown': next = index + columns; break;
				case 'Home': next = 0; break;
				case 'End': next = frames.length - 1; break;
				default: return;
			}
			stopEvent(event);
			const target = frames[next];
			if (target) {
				pages.select(target.id);
				this.items.get(target.id)?.button.focus({ preventScroll: true });
			}
		}));
		this._register(document.model.onDidChange(() => this.render()));
		this._register(onDidChangeLanguage(() => this.render()));
		this._register(pages.onDidChangeSelection(() => this.updateSelection()));
		this.render();
	}

	private render(): void {
		const owner = this.element.ownerDocument;
		this.element.setAttribute('aria-label', localize('sessions.artifacts.slides.thumbnails', 'Slide thumbnails'));
		const frames = this.pages.frames;
		const images = this.media.getSources(this.document.model.value, version => this.document.readMedia(version));
		const ids = new Set(frames.map(frame => frame.id));
		for (const [id, item] of this.items) {
			if (!ids.has(id)) { item.button.remove(); this.items.delete(id); }
		}
		for (const [index, frame] of frames.entries()) {
			const item = this.items.get(frame.id);
			const button = item?.button ?? h(owner, 'button', { properties: { type: 'button' } },
				h(owner, 'span'), svg(owner, 'svg', { attributes: { 'aria-hidden': 'true' } }));
			button.dataset.slideId = frame.id;
			const label = localize('sessions.artifacts.slides.number', 'Slide {0}', index + 1);
			button.setAttribute('aria-label', frame.name ? label + ' · ' + frame.name : label);
			button.firstElementChild!.textContent = String(index + 1);
			if (frame !== item?.frame) {
				const preview = button.lastElementChild!;
				preview.setAttribute('viewBox', `0 0 ${frame.width} ${frame.height}`);
				preview.replaceChildren(renderCanvasShape({ ...frame, x: 0, y: 0, rotation: 0 }, undefined, images));
				this.items.set(frame.id, { button, frame });
			}
			const current = this.element.children[index];
			if (current !== button) { this.element.insertBefore(button, current ?? null); }
		}
		this.updateSelection();
	}

	private updateSelection(): void {
		for (const [id, { button }] of this.items) {
			const active = id === this.pages.selectedId;
			button.tabIndex = active ? 0 : -1;
			if (active) { button.setAttribute('aria-current', 'page'); }
			else { button.removeAttribute('aria-current'); }
		}
		const selected = this.pages.selectedId && this.items.get(this.pages.selectedId);
		if (selected) { selected.button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }
	}
}
