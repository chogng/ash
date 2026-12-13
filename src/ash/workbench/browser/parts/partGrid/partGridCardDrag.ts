import { addDisposableListener, h, isHTMLElement } from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { PART_GRID_TOP_STRIP_CLASS } from '../editor/partGridClass.js';
import type { PartGrid } from './partGrid.js';
import { getPartGridDropAt, showPartGridDrop } from './partGridDnd.js';

/** Only blank title chrome starts a whole-part move. Tabs retain native editor drag and drop. */
export class PartGridCardDrag extends Disposable {
	private readonly drag = this._register(new DisposableStore());

	constructor(grid: PartGrid) {
		super();
		const surface = grid.element;
		const document = surface.ownerDocument;
		this._register(addDisposableListener(surface, 'pointerdown', start => {
			const target = start.target;
			if (start.button !== 0 || !start.isPrimary || !isHTMLElement(target)
				|| !target.closest(`.${PART_GRID_TOP_STRIP_CLASS}`) || target.closest('button, input, a, .ash-tab, [role="tab"], [role="button"]')) return;
			const part = grid.createdParts.find(candidate => candidate.domNode.contains(target));
			if (!part) return;
			// Suppress the title's native group drag while this gesture owns the whole part.
			start.preventDefault();
			this.drag.clear();
			const overlay = h(document, 'div', { className: 'ash-part-grid-edge-drop' });
			overlay.setAttribute('aria-hidden', 'true');
			this.drag.add(toDisposable(() => overlay.remove()));
			let moving = false;
			this.drag.add(addDisposableListener(document, 'pointermove', event => {
				if (event.pointerId !== start.pointerId) return;
				if (!moving && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 5) return;
				moving = true;
				showPartGridDrop(surface, overlay, getPartGridDropAt(grid, event, part));
			}));
			this.drag.add(addDisposableListener(document, 'pointerup', event => {
				if (event.pointerId !== start.pointerId) return;
				this.drag.clear();
				const drop = moving && getPartGridDropAt(grid, event, part);
				if (!drop) return;
				if ('merge' in drop) void grid.mergeCell(part, drop.merge);
				else grid.moveCell(part, drop.location);
			}));
			this.drag.add(addDisposableListener(document, 'pointercancel', () => this.drag.clear()));
			this.drag.add(addDisposableListener(document.defaultView!, 'blur', () => this.drag.clear()));
			this.drag.add(addDisposableListener(document, 'keydown', event => {
				if (event.key === 'Escape') this.drag.clear();
			}));
		}));
	}
}
