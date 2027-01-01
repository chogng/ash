import './canvasShapePicker.css';
import type { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { addDisposableListener, h, stopEvent, svg } from '../../../../../base/browser/dom.js';
import type { ActionViewItemOptions } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnchorAlignment, AnchorPosition } from '../../../../../base/browser/ui/contextview/contextview.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import type { IAction, SubmenuAction } from '../../../../../base/common/actions.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import type { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import type { CanvasShapeDefinition } from '../canvasShapeDefinitions.js';

/** The menu remembers a shape. Only the primary button starts placement. */
export class CanvasShapeActionViewItem extends DropdownWithPrimaryActionViewItem {
	private readonly current: CanvasShapeDefinition;

	constructor(menu: SubmenuAction, views: IContextViewService, options: ActionViewItemOptions,
		definitions: readonly CanvasShapeDefinition[], active: boolean, choose: (id: string) => void) {
		const shapes = new Map(menu.actions.map(action => {
			const id = action instanceof MenuItemAction && 'shapeId' in action.item && action.item.shapeId;
			const shape = definitions.find(item => item.id === id);
			if (!shape) throw new Error(`Unknown canvas shape action: ${action.id}`);
			return [action.id, shape];
		}));
		const current = menu.actions.find(action => action.checked) ?? menu.actions[0];
		// During placement the same commands switch the active shape without inserting a shape.
		const choices = active ? menu.actions : menu.actions.map(action => ({
			id: action.id, label: action.label, tooltip: action.tooltip, icon: action.icon,
			enabled: action.enabled, checked: action.checked, run: () => choose(shapes.get(action.id)!.id),
		}));
		super({
			id: current.id, icon: current.icon ?? menu.icon, label: current.label, tooltip: current.tooltip,
			enabled: current.enabled, checked: active, run: context => current.run(context),
		}, menu, choices, {
			showContextMenu: request => showShapeGrid(views, request, menu.label, shapes),
		}, { ...options, iconOnly: true, openMenuOnVerticalArrows: true });
		this.current = shapes.get(current.id)!;
	}

	override render(container: HTMLElement): void {
		super.render(container);
		if ('path' in this.current.icon) this.primaryButton!.replaceChildren(shapeIcon(container.ownerDocument, this.current));
	}
}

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

export function shapeIcon(owner: Document, { icon }: CanvasShapeDefinition): SVGSVGElement {
	if (!('path' in icon)) throw new Error('Expected a canvas shape path');
	const size = icon.size ?? 20;
	return svg(owner, 'svg', { className: 'ash-canvas-shape-icon', attributes: { viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true' } },
		svg(owner, 'path', { attributes: { d: icon.path } }));
}

function showShapeGrid(views: IContextViewService, request: IContextMenuDelegate, label: string, shapes: ReadonlyMap<string, CanvasShapeDefinition>): void {
	const trigger = request.dropdownTrigger!;
	const owner = trigger.ownerDocument;
	const grid = h(owner, 'div', { className: 'ash-canvas-shapes', attributes: { role: 'toolbar', 'aria-label': label } });
	let selected = false;
	const { store, focus } = renderCanvasShapePicker(grid, {
		items: request.getActions(), columns: 4, navigation: 'clamp',
		createIcon: (owner, action) => shapeIcon(owner, shapes.get(action.id)!),
		onPick: action => {
			selected = true;
			const context = request.getActionsContext?.();
			views.hide();
			if (request.actionRunner) void request.actionRunner.run(action, context);
			else void action.run(context);
		},
		onCancel: () => views.hide(),
	});
	if (views.show({
		anchor: trigger.closest('.ash-split-action') ?? trigger, dropdownTrigger: trigger,
		content: grid, presentation: 'menu', closeOnTab: true,
		anchorPosition: AnchorPosition.Above, anchorAlignment: AnchorAlignment.Center, gap: 6,
		onHide: reason => { store.dispose(); request.onHide?.(!selected, reason); },
	})) {
		if (request.cancellationToken) store.add(request.cancellationToken.onCancellationRequested(() => views.hide()));
		focus();
	} else {
		store.dispose();
		request.onHide?.(true);
	}
}
