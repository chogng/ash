import { ActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import type { IAction } from '../../../../../base/common/actions.js';
import type { ColorPicker } from '../../../../../base/browser/ui/colorPicker/colorPicker.js';
import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { observeResize } from '../../../../../base/browser/observer.js';
import { FloatingToolbar, type IFloatingToolbarOptions } from '../../../../../platform/actions/browser/floatingToolbar.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { canvasBounds, type CanvasFrame } from '../../../canvas/common/canvasGeometry.js';
import type { ICanvasEditor } from '../canvasEditorBrowser.js';

export interface ICanvasSelectionToolbarOptions extends IFloatingToolbarOptions {
	readonly className: string;
	readonly gap: number;
	restoreFocus?(): void;
}

/** A toolbar anchored to the selected world bounds, outside the canvas pointer surface. */
export class CanvasSelectionToolbar extends FloatingToolbar {
	private frame?: CanvasFrame;
	private readonly gap: number;

	constructor(
		private readonly editor: ICanvasEditor,
		{ className, gap, restoreFocus, ...options }: ICanvasSelectionToolbarOptions,
		@IInstantiationService services: IInstantiationService,
	) {
		const host = editor.domNode.querySelector<HTMLElement>('.ash-canvas-page-fit') ?? editor.canvasDomNode;
		super(host, options, services, editor.contextKeys);
		this.gap = gap;
		this.element.classList.add('ash-canvas-selection-toolbar', className);
		this._register(observeResize([this.element, host], () => { if (this.frame) this.show(this.frame); }));
		this._register(addDisposableListener(this.element, 'keydown', event => {
			if (event.key !== 'Escape' || event.defaultPrevented) return;
			event.preventDefault();
			if (restoreFocus) restoreFocus();
			else editor.focus();
		}));
	}

	hide(): void {
		this.frame = undefined;
		this.actions.hideDropdown();
		this.element.remove();
	}

	show(shape: CanvasFrame): void {
		this.frame = shape;
		const { gap } = this;
		const { canvasDomNode, viewport: { scale, panX, panY } } = this.editor;
		if (canvasDomNode.classList.contains('moving')) return;
		const bar = this.element;
		const bounds = canvasBounds([shape]);
		const top = panY + bounds.y * scale, bottom = top + bounds.height * scale;
		const area = this.editor.getSelectionArea();
		if (!area) { bar.hidden = true; return; }
		const mounting = !bar.parentNode || bar.hidden;
		if (!bar.parentNode) canvasDomNode.after(bar);
		bar.hidden = bottom < area.top || top > area.bottom || panX + bounds.x * scale > area.right || panX + (bounds.x + bounds.width) * scale < area.left;
		if (bar.hidden) return;
		if (mounting) this.actions.relayout();
		const center = panX + (shape.x + shape.width / 2) * scale;
		const left = center - bar.offsetWidth / 2;
		const lastTop = area.bottom - bar.offsetHeight - gap;
		let preferred = bottom + gap <= lastTop ? bottom + gap : top - bar.offsetHeight - gap;
		// Page furniture may occupy the preferred row.
		if (area.avoid && preferred < area.avoid.bottom + gap && preferred + bar.offsetHeight > area.avoid.top - gap) {
			const above = area.avoid.top - bar.offsetHeight - gap;
			preferred = above >= area.top + gap ? above : area.avoid.bottom + gap;
		}
		bar.style.left = Math.round(Math.max(area.left + 8, Math.min(left, area.right - bar.offsetWidth - 8))) + 'px';
		bar.style.top = Math.round(Math.max(area.top + gap, Math.min(preferred, lastTop))) + 'px';
	}
}

export class CanvasColorItem extends ActionViewItem {
	constructor(action: IAction, private readonly picker: ColorPicker) { super(action); }
	override render(container: HTMLElement): void { container.append(this.picker.domNode); }
	override setTabbable(tabbable: boolean): void { this.picker.domNode.querySelector('button')!.tabIndex = tabbable ? 0 : -1; }
	override focus(): void { this.picker.focus(); }
}
