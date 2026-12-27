import { h, svg } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { IndexRail } from '../../../../workbench/contrib/indexRail/browser/indexRail.js';
import type { CanvasFrameNavigator } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import { type CanvasImageSource, CanvasMediaPreview } from '../../canvasEditor/browser/rendering/canvasMedia.js';
import { renderCanvasShape } from '../../canvasEditor/browser/rendering/canvasSvgRenderer.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';

export class SlideThumbnails extends Disposable {
	private readonly rail: IndexRail<CanvasShape>;

	constructor(private readonly host: HTMLElement, pages: CanvasFrameNavigator, document: CanvasWorkingCopy, onActivate: () => void) {
		super();
		const owner = host.ownerDocument;
		const navigation = h(owner, 'div', { className: 'ash-slide-navigation' });
		host.prepend(navigation);
		this._register(toDisposable(() => navigation.remove()));
		const media = this._register(new CanvasMediaPreview());
		let images: ReadonlyMap<string, CanvasImageSource> | undefined;
		this.rail = this._register(new IndexRail<CanvasShape>(navigation, {
			get label() { return localize('sessions.artifacts.slides.thumbnails', 'Slide thumbnails'); },
			listClassName: 'ash-slide-thumbnails',
			placement: 'overlay',
			ariaCurrent: 'page',
			selectOnNavigate: true,
			steps: {
				previous: localize('sessions.artifacts.previousPage', 'Previous page'),
				next: localize('sessions.artifacts.nextPage', 'Next page'),
			},
			getId: frame => frame.id,
			onSelect: (id, source) => {
				pages.select(id);
				if (source === 'activate') onActivate();
			},
			createItem: ({ button }) => {
				const number = h(owner, 'span');
				const preview = svg(owner, 'svg', { attributes: { 'aria-hidden': 'true' } });
				button.append(number, preview);
				return {
					update(frame, index, previous) {
						const label = localize('sessions.artifacts.slides.number', 'Slide {0}', index + 1);
						button.setAttribute('aria-label', frame.name ? label + ' · ' + frame.name : label);
						number.textContent = String(index + 1);
						if (frame === previous) return;
						images ??= media.getSources(document.model.value, version => document.readMedia(version));
						preview.setAttribute('viewBox', `0 0 ${frame.width} ${frame.height}`);
						preview.replaceChildren(renderCanvasShape({ ...frame, x: 0, y: 0, rotation: 0 }, undefined, images));
					},
				};
			},
		}));
		const render = () => {
			images = undefined;
			this.rail.setItems(pages.frames);
		};
		this._register(document.model.onDidChange(render));
		this._register(onDidChangeLanguage(render));
		this._register(pages.onDidChangeSelection(() => this.rail.setActive(pages.selectedId)));
		render();
		this.rail.setActive(pages.selectedId);
	}

	setLayout(inline: boolean, visible: boolean): void {
		// The same grid fits one column in the sidebar and multiple columns in Grid view.
		this.rail.setInlineHost(inline ? this.host : undefined, {
			minimumColumnWidth: 200,
			// The page number and its gap precede the proportional preview.
			getHeight: (frame, width) => Math.max(20, (width - 28) * frame.height / frame.width),
		});
		if (!inline && !visible) this.rail.close();
	}
}
