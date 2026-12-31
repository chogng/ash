import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import type { IAction } from '../../../../base/common/actions.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import type { IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { createActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import { MenusRegistry, SubmenuItemAction, type MenuId } from '../../../../platform/actions/common/actions.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { shareCommand } from '../../share/browser/share.js';

export const canShareArtifact = new RawContextKey<boolean>('sessions.artifacts.canShare', false);
export const sharingArtifact = new RawContextKey<boolean>('sessions.artifacts.sharing', false);

export function registerArtifactShareAction(): void {
	MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, {
		command: { ...shareCommand, precondition: sharingArtifact.isEqualTo(false) },
		group: 'navigation', order: 80, when: canShareArtifact.isEqualTo(true),
	});
}

/** Contributed workspace commands precede the editor's tool groups. */
export const artifactFloatingToolbarOptions = {
	primaryGroup: (group: string) => group === 'navigation' || group.startsWith('navigation_'),
	useSeparatorsInPrimaryActions: true,
};

/** Keep the full command menu in overflow even when the toolbar shows a split button or a custom picker. */
export function textToolbarOptions(
	provider: IContextMenuProvider, target: object,
	control: (menu: MenuId) => IAction | undefined,
	customView?: IFloatingToolbarOptions['actionViewItemProvider'],
): Partial<IFloatingToolbarOptions> {
	return {
		toolbarOptions: artifactFloatingToolbarOptions,
		actionContext: target,
		menuOptions: { shouldForwardArgs: true, preserveEmptySubmenus: true },
		contextMenuProvider: provider,
		horizontalInset: 8,
		responsiveBehavior: {
			overflowsLast: action => action instanceof SubmenuItemAction &&
				(action.item.submenu === Menus.ArtifactTextColor || action.item.submenu === Menus.ArtifactTextStyle),
			getOverflowAction: action => action instanceof SubmenuItemAction ? control(action.item.submenu) ?? action : action,
		},
		actionViewItemProvider: (item, options) => {
			const iconOptions = { ...options, iconOnly: true };
			if (!(item instanceof SubmenuItemAction)) return createActionViewItem(item, provider, iconOptions);
			const id = item.item.submenu;
			const action = control(id) ?? item;
			const custom = customView?.(action, options);
			if (custom) return custom;
			if (id === Menus.ArtifactTextList) {
				const primary = item.actions.find(child => child.checked) ?? item.actions[0];
				if (primary) return new DropdownWithPrimaryActionViewItem(primary, item, item.actions, provider, iconOptions);
			}
			if (id === Menus.ArtifactTextAlignment) {
				const current = item.actions.find(child => child.checked);
				const menu = new ToolBarMenu(item.id, item.label, item.actions, current?.icon ?? item.icon);
				return new DropdownMenuActionViewItem(menu, menu.actions, provider, { ...options, iconOnly: true, indicator: 'visible', compactIndicator: true });
			}
			if (action instanceof ToolBarMenu) {
				return new DropdownMenuActionViewItem(action, action.actions, provider, { ...options, iconOnly: true, indicator: 'visible', compactIndicator: true });
			}
			return createActionViewItem(item, provider, iconOptions);
		},
	};
}
