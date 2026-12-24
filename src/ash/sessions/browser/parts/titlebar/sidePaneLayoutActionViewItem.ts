import { addDisposableListener, h, isNode } from '../../../../base/browser/dom.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnchorAlignment, AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { Menu } from '../../../../base/browser/ui/menu/menu.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import type { MenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService, type IManagedHover } from '../../../../platform/hover/browser/hoverService.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles, defaultKeybindingLabelStyles, defaultMenuStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IEditorPartsService } from '../../../../workbench/browser/parts/editor/editorParts.js';
import { IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { IAgentWorkbenchLayoutService, type SidePanePosition } from '../../workbench.js';
import type { EditorParts } from '../editorParts.js';

/** The whole toolbar occupies one stop in the menu's vertical navigation. */
class MoveToolbarItem extends ActionViewItem {
	private toolbar!: WorkbenchToolBar;

	constructor(private readonly moves: SubmenuAction, private readonly contextMenus: IContextMenuService) {
		super(moves);
	}

	override render(container: HTMLElement): void {
		const heading = h(container.ownerDocument, 'div', { className: 'ash-side-pane-move-label' });
		heading.textContent = this.moves.label;
		container.append(heading);
		this.toolbar = this._register(new WorkbenchToolBar(container, this.contextMenus, {
			ariaLabel: this.moves.label,
			highlightToggledItems: true,
			presentation: 'inherit-foreground',
			hoverAnchorPosition: AnchorPosition.Above,
		}));
		this.toolbar.setActions(this.moves.actions);
		// Leave activation to the focused toolbar button, not the enclosing menu row.
		this._register(addDisposableListener(this.toolbar.element, 'keydown', event => {
			if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
		}));
	}

	override focus(): void {
		// Menu focuses a row on mouse movement. Focusing the checked action instead
		// would show its keyboard hint over a different button under the pointer.
		if (this.toolbar.element.closest('.ash-menu.pointer-navigation')) {
			const hovered = this.toolbar.element.querySelector<HTMLElement>('button:hover');
			const action = hovered && this.toolbar.getItemAction(hovered);
			if (action) this.toolbar.focus(this.moves.actions.indexOf(action));
			return;
		}
		this.toolbar.focus(this.moves.actions.findIndex(action => action.checked));
	}
	override setTabbable(tabbable: boolean): void { this.toolbar.setFocusable(tabbable); }
}

/** Click expands the pane. Hover and Down Arrow expose the other layout choices. */
export class SidePaneLayoutActionViewItem extends MenuEntryActionViewItem {
	private hover!: IManagedHover;
	private menu: Menu | undefined;

	constructor(action: MenuItemAction, options: ActionViewItemOptions, private readonly services: IInstantiationService) {
		super(action, options);
	}

	protected override setupTooltip(): void {
		// The layout menu replaces the button's text hover.
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const button = this.button.element;
		button.setAttribute('aria-haspopup', 'menu');
		button.setAttribute('aria-expanded', 'false');
		this.hover = this._register(this.services.get(IHoverService).setupHover({
			target: button,
			content: token => this.createMenu(token),
			menu: { focus: () => this.menu?.focusFirst() },
			anchorAlignment: AnchorAlignment.Right,
			anchorPosition: AnchorPosition.Below,
		}));
		this._register(addDisposableListener(button, 'keydown', event => {
			if (event.key !== 'ArrowDown' && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
			event.preventDefault();
			event.stopPropagation();
			this.hover.show(true);
		}));
		this._register(addDisposableListener(button, 'contextmenu', event => {
			event.preventDefault();
			event.stopPropagation();
			this.hover.show(true);
		}));
	}

	protected override runAction(event?: MouseEvent | KeyboardEvent): unknown {
		this.hover.hide();
		return super.runAction(event);
	}

	private createMenu(token: CancellationToken): HTMLElement | undefined {
		const button = this.button.element;
		if (!button.isConnected || !this.action.enabled) return;
		const layout = this.services.get(IAgentWorkbenchLayoutService);
		const editors = this.services.get(IEditorPartsService) as EditorParts;
		const group = editors.sidePaneGroup;
		const expanded = !layout.isPartAvailable('sessions');
		const positions = [
			['left', localize('sessions.layout.moveLeft', 'Move to left'), Lxicon.layoutSidebarLeft],
			['right', localize('sessions.layout.moveRight', 'Move to right'), Lxicon.layoutSidebarRight],
			['top', localize('sessions.layout.moveTop', 'Move to top'), Lxicon.layoutPanel],
			['bottom', localize('sessions.layout.moveBottom', 'Move to bottom'), Lxicon.layoutPanel],
		] as const;
		const pick = (run: () => unknown) => async () => {
			this.hover.hide();
			try { await run(); }
			catch (error) { this.services.get(INotificationService).error(String(error)); }
		};
		const move = (position: SidePanePosition) => {
			layout.setSidePanePosition(position);
			if (expanded) return this.services.get(IAgentWindowService).setConversationVisible(true, { preserveFocus: true });
		};
		const edges: IAction[] = positions.map(([position, label, icon]) => ({
			id: 'sessions.layout.move.' + position, label, icon, tooltip: label, enabled: true,
			checked: !expanded && position === layout.sidePanePosition, run: pick(() => move(position)),
		}));
		const moves = new SubmenuAction('sessions.layout.moveTo', localize('sessions.layout.moveTo', 'Move to'), edges);
		const actions = Separator.join([moves], [{
			id: this.action.id,
			label: expanded ? localize('sessions.layout.collapse', 'Collapse') : localize('sessions.layout.expand', 'Expand'),
			icon: this.action.icon, tooltip: '', enabled: true, run: pick(() => this.runAction()),
		}], group ? [{
			id: 'sessions.layout.moveToWindow', label: localize('sessions.layout.moveToWindow', 'Move to new window'),
			icon: Lxicon.openInWindow, tooltip: '', enabled: true,
			run: pick(() => this.services.get(IChatWindowService).moveEditorGroup(group,
				() => layout.isSidePaneVisible() && editors.sidePaneGroup === group)),
		}] : []);

		const resources = new DisposableStore();
		const document = button.ownerDocument;
		const menu = this.menu = resources.add(new Menu(h(document, 'div'), actions, {
			ariaLabel: localize({ bundle: 'ash', key: 'sessions.layout.sidePane' }, 'Side panel'),
			className: 'ash-side-pane-layout-menu',
			iconPlacement: 'leading-with-trailing-check',
			buttonStyles: defaultButtonStyles,
			keybindingLabelStyles: defaultKeybindingLabelStyles,
			getKeyBinding: action => action.id === this.action.id ? this.services.get(IKeybindingService).lookupKeybinding(action.id) : undefined,
			actionViewItemProvider: action => action === moves ? new MoveToolbarItem(moves, this.services.get(IContextMenuService)) : undefined,
		}, defaultMenuStyles));
		const content = menu.domNode;
		resources.add(addDisposableListener(content, 'keydown', event => {
			if (event.key === 'Tab') this.hover.hide();
		}, true));
		resources.add(menu.onDidCancel(() => this.hover.hide()));
		resources.add(addDisposableListener(document, 'focusin', event => {
			if (isNode(event.target) && !content.contains(event.target) && !button.contains(event.target)) this.hover.hide();
		}));
		resources.add(token.onCancellationRequested(() => {
			this.menu = undefined;
			resources.dispose();
		}));
		return content;
	}
}
