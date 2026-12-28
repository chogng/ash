import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import type { IAction } from '../../../../base/common/actions.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions, type WorkbenchDialogHost } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { SessionsSidebarCustomizationContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import type { AgentWindowMode } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import './media/sidebarDialog.css';

interface NavigationLayout {
	readonly items: readonly IAction[];
	pinned(id: string): boolean;
	setPinned(action: IAction, value: boolean): void;
	move(id: string, target: string, after: boolean): void;
	reset(): void;
}

export async function showSidebarDialog(owner: HTMLElement, initialMode: AgentWindowMode, contexts: IContextKeyService, resolve: (mode: AgentWindowMode) => NavigationLayout, hostService?: WorkbenchDialogHost): Promise<{ mode: AgentWindowMode; id: string; } | undefined> {
	using lifetime = new DisposableStore();
	const rows = lifetime.add(new DisposableStore());
	const document = owner.ownerDocument;
	const body = h(document, 'div', { className: 'ash-sidebar-customization' });
	const list = h(document, 'div', { className: 'ash-sidebar-items' });
	const hint = h(document, 'div', { className: 'ash-sidebar-hint' });
	hint.textContent = localize('sessions.sidebar.hint', 'Drag or use Alt+Up and Alt+Down to reorder. Pin items to show them in the sidebar.');
	const context = lifetime.add(contexts.createScoped(body));
	context.createKey('sessionsActivityBarFocused', true);
	SessionsSidebarCustomizationContext.bindTo(context).set(true);
	let mode = initialMode;
	let selected: string | undefined;
	let dragged: string | undefined;
	const selector = lifetime.add(new SegmentedControl<AgentWindowMode>(body, {
		ariaLabel: localize('sessions.sidebar.mode', 'Sidebar layout'),
		selectedId: mode,
		items: [{ id: 'chat', label: localize('sessions.sidebar.chat', 'Chat') }, { id: 'code', label: localize('sessions.sidebar.code', 'Code') }],
		onActivate: id => {
			mode = id;
			selector.setSelection(id);
			render();
		},
	}));
	body.append(hint, list);
	const dialog = lifetime.add(new Dialog(owner, localize('sessions.sidebar.title', 'Customize Sidebar'), [], createWorkbenchDialogOptions({
		layout: 'form', extraClasses: ['ash-sidebar-dialog', 'ash-dialog-scroll-body'], closeOnBackdropClick: true, disableDefaultAction: true,
		renderBody: container => {
			const scroll = lifetime.add(new ScrollableElement(container, { direction: 'vertical', tabIndex: -1 }));
			scroll.contentElement.append(body);
		},
		renderFooter: container => {
			lifetime.add(new Button(container, {
				...defaultButtonStyles, presentation: 'secondary', label: localize('sessions.sidebar.reset', 'Restore Default Layout'),
				onClick: () => {
					resolve(mode).reset();
					render();
					status(localize('sessions.sidebar.restored', 'Default sidebar layout restored.'));
				},
			}));
		},
	}, hostService)));

	function render(focusId?: string, focusPin = false): void {
		dragged = undefined;
		rows.clear();
		list.replaceChildren();
		const layout = resolve(mode);
		const move = (id: string, target: string, after: boolean, pin: boolean): void => {
			layout.move(id, target, after);
			render(id, pin);
			const { items } = resolve(mode);
			const index = items.findIndex(item => item.id === id);
			if (index >= 0) status(localize('sessions.activity.moved', '{0}, position {1} of {2}', items[index]!.label, index + 1, items.length));
		};
		layout.items.forEach((action, index) => {
			const row = h(document, 'div', { className: 'ash-sidebar-item' });
			row.dataset.actionId = action.id;
			row.draggable = true;
			list.append(row);
			const handle = h(document, 'span', { className: 'ash-sidebar-drag', attributes: { 'aria-hidden': 'true' } });
			appendIcon(Lxicon.menuLarge, handle);
			row.append(handle);
			const open = rows.add(new Button(row, {
				...defaultButtonStyles, label: action.label, icon: action.icon, presentation: 'secondary',
				onClick: () => { selected = action.id; void dialog.requestClose(); },
			}));
			open.enabled = action.enabled;
			const pinned = layout.pinned(action.id);
			const label = pinned ? localize('sessions.activity.unpinItem', 'Unpin {0} from Sidebar', action.label)
				: localize('sessions.activity.pin', 'Pin {0} to Sidebar', action.label);
			const pin = rows.add(new Button(row, {
				...defaultButtonStyles, label: '', iconOnly: true, icon: pinned ? Lxicon.pinFilled : Lxicon.pin, title: label,
				onClick: () => { layout.setPinned(action, !pinned); render(action.id, true); },
			}));
			pin.element.setAttribute('aria-label', label);
			pin.element.setAttribute('aria-pressed', String(pinned));
			pin.element.classList.toggle('unpinned', !pinned);
			if (action.id === focusId) (focusPin || !action.enabled ? pin : open).element.focus();
			rows.add(addDisposableListener(row, 'keydown', event => {
				if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
				event.preventDefault();
				event.stopPropagation();
				const after = event.key === 'ArrowDown';
				const target = layout.items[index + (after ? 1 : -1)];
				if (target) move(action.id, target.id, after, event.target === pin.element);
			}));
			const below = (event: DragEvent) => event.clientY > row.getBoundingClientRect().top + row.offsetHeight / 2;
			rows.add(addDisposableListener(row, 'dragstart', event => {
				dragged = action.id;
				event.dataTransfer!.effectAllowed = 'move';
				event.dataTransfer!.setData('text/plain', action.id);
			}));
			rows.add(addDisposableListener(row, 'dragover', event => {
				if (!dragged || dragged === action.id) return;
				event.preventDefault();
				row.dataset.drop = below(event) ? 'after' : 'before';
			}));
			rows.add(addDisposableListener(row, 'dragleave', () => delete row.dataset.drop));
			rows.add(addDisposableListener(row, 'dragend', () => {
				dragged = undefined;
				for (const item of list.querySelectorAll<HTMLElement>('[data-drop]')) delete item.dataset.drop;
			}));
			rows.add(addDisposableListener(row, 'drop', event => {
				if (!dragged || dragged === action.id) return;
				event.preventDefault();
				event.stopPropagation();
				move(dragged, action.id, below(event), false);
			}));
		});
	}
	render();
	await dialog.show();
	return selected ? { mode, id: selected } : undefined;
}
