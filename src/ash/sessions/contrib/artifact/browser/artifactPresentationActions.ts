import { SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { IAction2Options } from '../../../../platform/actions/common/actions.js';
import type { ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';

/** The editor registers its own command and resolves the originating pane. */
export function artifactPresentationAction({ when, ...command }: Omit<IAction2Options, 'menu'> & {
	readonly when: ContextKeyExpression | undefined;
}): IAction2Options {
	return {
		icon: Lxicon.play, ...command,
		menu: { id: Menus.ArtifactEditorToolbar, group: 'navigation', order: 2, when },
	};
}

/** Optional choices for the primary command, resolved against this pane when the menu opens. */
export interface ArtifactPresentationMenu {
	readonly commandId: string;
	readonly id: string;
	readonly label: string;
	getActions(): readonly IAction[];
}

export function artifactPresentationDropdown(action: IAction, menu: ArtifactPresentationMenu): SubmenuAction {
	return new SubmenuAction(menu.id, menu.label, [], action.icon, async () => menu.getActions(), action.enabled);
}
