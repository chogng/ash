import { h } from '../../../../base/browser/dom.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnchorAlignment, AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { Menu } from '../../../../base/browser/ui/menu/menu.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Event } from '../../../../base/common/event.js';
import { combinedDisposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IActionViewItemService, type IActionViewItemFactory } from '../../../../platform/actions/browser/actionViewItemService.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { MenuItemAction } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService, type IManagedHover } from '../../../../platform/hover/browser/hoverService.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles, defaultKeybindingLabelStyles, defaultMenuStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IEditorPartsService } from '../../../../workbench/browser/parts/editor/editorParts.js';
import { EditorPartMultipleEditorGroupsContext } from '../../../../workbench/common/contextkeys.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { TOGGLE_SESSION_PART_COMMAND_ID, TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { SessionsEditorPageHasConversationContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import { IAgentWorkbenchLayoutService, type SidePanePosition } from '../../../browser/workbench.js';
import { START_ARTIFACT_CHAT_COMMAND_ID } from '../../../common/sessionCommands.js';
import { ISessionEditorWorkingSetService } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { BaseLayoutController } from './baseSessionLayoutController.js';
import { DesktopLayoutController } from './desktopLayoutController.js';

registerSingleton(ISessionEditorWorkingSetService, DesktopLayoutController, InstantiationType.Delayed);

registerWorkbenchContribution('sessions.contrib.sidePaneLayout', WorkbenchPhase.BlockRestore, accessor => {
	const items = accessor.get(IActionViewItemService);
	const editor = accessor.get(IEditorPartsService).mainPart;
	const context = accessor.get(IContextKeyService).getContextKeyService(editor.domNode);
	const createItem: IActionViewItemFactory = (action, options, services) =>
		action instanceof MenuItemAction ? new SidePaneLayoutActionViewItem(action, options, services) : undefined;

	// Split groups own their maximize buttons, so the panel menu moves to the titlebar toggle.
	const useToggle = ContextKeyExpr.and(EditorPartMultipleEditorGroupsContext.isEqualTo(true), ContextKeyExpr.not(SessionsEditorPageHasConversationContext.key))!;
	const keys = useToggle.keys();
	const onDidChange: Event<void> = listener => context.onDidChangeContext(event => {
		if (event.affectsSome(keys)) listener();
	});
	return combinedDisposable(
		BaseLayoutController.registerSidePaneToggleAction(),
		items.register(Menus.TitleBarSidePane, START_ARTIFACT_CHAT_COMMAND_ID, (action, options) =>
			action instanceof MenuItemAction ? new MenuEntryActionViewItem(action, { ...options, iconOnly: false, buttonPresentation: 'quiet' }) : undefined),
		items.register(Menus.SessionsEditorHeaderLayout, TOGGLE_SESSION_PART_COMMAND_ID, createItem),
		items.register(Menus.TitleBarSidePane, TOGGLE_SIDE_PANEL_COMMAND_ID, (action, options, services, windowId) =>
			action.checked && context.contextMatchesRules(useToggle) ? createItem(action, options, services, windowId) : undefined, onDidChange),
	);
});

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
			getActionClassName: action => action.id === 'sessions.layout.move.top' ? 'ash-side-pane-move-up' : undefined,
			highlightToggledItems: true,
			presentation: 'inherit-foreground',
			hoverAnchorPosition: AnchorPosition.Above,
		}));
		this.toolbar.setActions(this.moves.actions);
	}

	override focus(): void {
		this.toolbar.focus(this.moves.actions.findIndex(action => action.checked));
	}
	override setTabbable(tabbable: boolean): void { this.toolbar.setFocusable(tabbable); }
}

/** The layout menu follows an existing panel button without changing its click action. */
class SidePaneLayoutActionViewItem extends MenuEntryActionViewItem {
	private hover!: IManagedHover;
	private menu: Menu | undefined;

	constructor(action: MenuItemAction, options: ActionViewItemOptions, private readonly services: IInstantiationService) {
		super(action, options);
	}

	protected override setupTooltip(): void {
		if (this.hover) return;
		this.hover = this._register(this.services.get(IHoverService).setupHover({
			target: this.button.element,
			content: token => this.createMenu(token),
			menu: { focus: () => this.menu?.focusFirst() },
			anchorAlignment: AnchorAlignment.Right,
			anchorPosition: AnchorPosition.Below,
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
		const toggleLabel = this.action.id !== TOGGLE_SESSION_PART_COMMAND_ID
			? (expanded ? localize('sessions.layout.restoreSidePane', 'Restore Side Panel Size') : localize('sessions.layout.maximizeSidePane', 'Maximize Side Panel'))
			: (expanded ? localize('sessions.layout.collapse', 'Collapse') : localize('sessions.layout.expand', 'Expand'));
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
			id: TOGGLE_SESSION_PART_COMMAND_ID,
			label: toggleLabel, icon: expanded ? Lxicon.minimize : Lxicon.maximize,
			tooltip: '', enabled: true, run: pick(() => this.services.get(ICommandService).executeCommand(TOGGLE_SESSION_PART_COMMAND_ID)),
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
			getKeyBinding: action => this.services.get(IKeybindingService).lookupKeybinding(action.id),
			actionViewItemProvider: action => action === moves ? new MoveToolbarItem(moves, this.services.get(IContextMenuService)) : undefined,
		}, defaultMenuStyles));
		const content = menu.domNode;
		resources.add(menu.onDidCancel(() => this.hover.hide()));
		resources.add(token.onCancellationRequested(() => {
			this.menu = undefined;
			resources.dispose();
		}));
		return content;
	}
}
