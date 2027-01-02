import { Action2, type IAction2Options, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, type ContextKeyExpression, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { type IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IsSessionsWindowContext } from '../../../common/contextkeys.js';
import { resolveCommandsContext } from './editorCommandsContext.js';

/** Set only by editor groups that host the IDE's new tab menu. */
export const NewTabButtonVisible = new RawContextKey<boolean>('editorNewTabButtonVisible', false);

interface NewTabButtonEntry extends Pick<IAction2Options, 'id' | 'title' | 'icon'> {
	readonly order: number;
	readonly when?: ContextKeyExpression;
	open(accessor: ServicesAccessor, group: IEditorGroup, options: { readonly index: number; readonly pinned: true; }): Promise<unknown>;
}

/** Every entry appends to the group that owns the button, even when another group has focus. */
export function registerNewTabButtonAction(entry: NewTabButtonEntry): void {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: entry.id, title: entry.title, icon: entry.icon,
				menu: {
					id: MenuId.EditorTabsBarAddTab, group: 'navigation', order: entry.order,
					when: ContextKeyExpr.and(NewTabButtonVisible.isEqualTo(true), entry.when),
				},
			});
		}

		override run(accessor: ServicesAccessor, ...args: unknown[]): Promise<unknown> | undefined {
			if (accessor.get(IContextKeyService).contextMatchesRules(IsSessionsWindowContext.isEqualTo(true))) return;
			const groups = accessor.get(IEditorGroupsService);
			const target = args.length ? resolveCommandsContext(args, groups).groupedEditors[0]?.group : undefined;
			const group = groups.activateGroup(target ?? groups.activeGroup);
			return entry.open(accessor, group, { index: group.inputs.length, pinned: true });
		}
	});
}
