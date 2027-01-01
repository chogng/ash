import { h, svg } from '../../../../base/browser/dom.js';
import type { GridListLayout } from '../../../../base/browser/ui/list/gridList.js';
import { localize } from '../../../../nls.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { CanvasStillView } from '../../canvas/browser/rendering/still/canvasStillView.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';

export const slideGridLayout: GridListLayout<CanvasShape> = {
	minimumColumnWidth: 200,
	// The page number and its gap precede the proportional preview.
	getHeight: (frame, width) => Math.max(20, (width - 28) * frame.height / frame.width),
};

/** Editing and presentation grids share the thumbnail, including the unloaded-page fallback. */
export function createSlideThumbnail(button: HTMLButtonElement, editor: CanvasEditorWidget, store: Pick<DisposableStore, 'add'>) {
	const owner = button.ownerDocument;
	button.classList.add('ash-slide-thumbnail');
	const number = h(owner, 'span', { className: 'ash-slide-number' });
	const preview = svg(owner, 'svg', { attributes: { 'aria-hidden': 'true' } });
	button.append(number, preview);
	const still = store.add(new CanvasStillView(preview));
	return {
		markAnchor: preview,
		update(frame: CanvasShape, index: number, previous?: CanvasShape) {
			const label = localize('sessions.artifacts.slides.number', 'Slide {0}', index + 1);
			button.setAttribute('aria-label', frame.name ? label + ' · ' + frame.name : label);
			number.textContent = String(index + 1);
			if (frame === previous && frame.kind === 'frame' && frame.sourcePage === undefined) return;
			if (frame.kind === 'frame' && frame.sourcePage !== undefined) {
				still.clear();
				preview.setAttribute('viewBox', `0 0 ${frame.width} ${frame.height}`);
				const position = svg(owner, 'text', { attributes: { x: '50%', y: '50%', 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: 'currentColor', 'font-size': String(frame.height / 4) } });
				position.textContent = String(index + 1);
				preview.replaceChildren(position);
				return;
			}
			still.showFrame(frame, editor.imageSources, 480);
		},
	};
}
