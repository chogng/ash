import type { IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, h, stopEvent, svg } from '../../../../base/browser/dom.js';
import type { ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment, AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import type { IAction } from '../../../../base/common/actions.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import type { SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import type { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { shapeIconPath, type SlideShape } from './slideShapes.js';

function shapeIcon(owner: Document, action: IAction): SVGSVGElement {
	const kind = action.id.split('.').at(-1) as SlideShape;
	return svg(owner, 'svg', { className: 'ash-slide-shape-icon', attributes: { viewBox: '0 0 20 20', 'aria-hidden': 'true' } },
		svg(owner, 'path', { attributes: { d: shapeIconPath(kind) } }));
}

/** Keep the toolbar's split-button navigation and dismissal, replacing just the list with a grid. */
export class SlideShapePicker extends DropdownWithPrimaryActionViewItem {
	constructor(menu: SubmenuItemAction, active: boolean, options: ActionViewItemOptions, views: IContextViewService) {
		const current = menu.actions.find(action => action.checked) ?? menu.actions[0];
		super({
			id: current.id, icon: menu.icon, label: current.label, tooltip: current.tooltip,
			enabled: current.enabled, checked: active, run: context => current.run(context),
		}, menu, menu.actions, {
			showContextMenu: request => showGrid(views, request, menu.label),
		}, { ...options, iconOnly: true, separateButtons: true, openMenuOnVerticalArrows: true });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		this.primaryButton!.replaceChildren(shapeIcon(container.ownerDocument, this.action));
	}
}

function showGrid(views: IContextViewService, request: IContextMenuDelegate, label: string): void {
	const trigger = request.dropdownTrigger!;
	const owner = trigger.ownerDocument;
	const grid = h(owner, 'div', { className: 'ash-slide-shapes', attributes: { role: 'toolbar', 'aria-label': label } });
	const store = new DisposableStore();
	const actions = request.getActions();
	let selected = false;
	let index = Math.max(0, actions.findIndex(action => action.checked));
	const buttons = actions.map((action, i) => {
		const button = store.add(new Button(grid, {
			label: '', iconOnly: true, ariaLabel: action.label, checked: action.checked, enabled: action.enabled,
			hoverGroupId: 'slides.shapes',
			onClick: () => {
				selected = true;
				views.hide();
				if (request.actionRunner) { void request.actionRunner.run(action, request.getActionsContext?.()); }
				else { void action.run(request.getActionsContext?.()); }
			},
		}));
		button.setTitle(action.tooltip, action.id);
		button.element.append(shapeIcon(owner, action));
		button.element.tabIndex = i === index ? 0 : -1;
		return button.element;
	});
	store.add(addDisposableListener(grid, 'keydown', event => {
		const columns = 4;
		const last = buttons.length - 1;
		const next = new Map([
			['ArrowLeft', index - 1], ['ArrowRight', index + 1], ['ArrowUp', index - columns],
			['ArrowDown', Math.min(index + columns, last)], ['Home', 0], ['End', last],
		]).get(event.key);
		if (next === undefined) { return; }
		stopEvent(event);
		if (next < 0 || next > last) { return; }
		buttons[index].tabIndex = -1;
		index = next;
		buttons[index].tabIndex = 0;
		buttons[index].focus();
	}));
	if (views.show({
		anchor: trigger.closest('.ash-split-action') ?? trigger, dropdownTrigger: trigger,
		content: grid, presentation: 'menu', closeOnTab: true,
		anchorPosition: AnchorPosition.Above, anchorAlignment: AnchorAlignment.Center, gap: 6,
		onHide: reason => { store.dispose(); request.onHide?.(!selected, reason); },
	})) {
		if (request.cancellationToken) store.add(request.cancellationToken.onCancellationRequested(() => views.hide()));
		buttons[index].focus();
	} else {
		store.dispose();
		request.onHide?.(true);
	}
}
