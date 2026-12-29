import './canvasShapePicker.css';
import { addDisposableListener, stopEvent } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';

type ShapeItem = Pick<IAction, 'id' | 'label' | 'tooltip' | 'enabled' | 'checked' | 'icon'>;

interface CanvasShapePickerOptions<T extends ShapeItem> {
	readonly items: readonly T[];
	readonly columns: number;
	readonly navigation: 'clamp' | 'wrap';
	createIcon(owner: Document, item: T): SVGElement;
	onPick(item: T): void;
	onCancel(): void;
}

/** The caller owns the popup and the original action context. */
export function renderCanvasShapePicker<T extends ShapeItem>(container: HTMLElement, options: CanvasShapePickerOptions<T>) {
	const store = new DisposableStore();
	const { items, columns } = options;
	container.classList.add('ash-canvas-shape-picker');
	container.style.gridTemplateColumns = `repeat(${columns}, var(--ash-toolbar-actionSize))`;
	const buttons = items.map(item => {
		const button = store.add(new Button(container, {
			label: '', icon: item.icon, iconOnly: true, ariaLabel: item.label, checked: item.checked, enabled: item.enabled,
			hoverGroupId: 'canvas.shapes', onClick: () => options.onPick(item),
		}));
		button.setTitle(item.tooltip || item.label, item.id);
		if (!item.icon) button.element.append(options.createIcon(container.ownerDocument, item));
		button.element.tabIndex = -1;
		return button.element;
	});
	function setCurrent(index: number): void {
		for (const [i, button] of buttons.entries()) button.tabIndex = i === index ? 0 : -1;
	}
	const checked = items.findIndex(item => item.checked && item.enabled);
	setCurrent(checked < 0 ? items.findIndex(item => item.enabled) : checked);
	store.add(addDisposableListener(container, 'keydown', event => {
		if (event.key === 'Escape') {
			stopEvent(event);
			options.onCancel();
			return;
		}
		const index = buttons.findIndex(button => button === event.target);
		if (index < 0) return;
		const last = buttons.length - 1;
		const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns, Home: -index, End: last - index };
		if (!Object.hasOwn(steps, event.key)) return;
		stopEvent(event);
		const next = index + steps[event.key];
		const destination = options.navigation === 'wrap'
			? ((next % buttons.length) + buttons.length) % buttons.length
			: event.key === 'ArrowDown' ? Math.min(next, last) : next;
		if (!items[destination]?.enabled) return;
		setCurrent(destination);
		buttons[destination].focus();
	}));
	return { store, focus: () => buttons.find(button => button.tabIndex === 0)?.focus() };
}
