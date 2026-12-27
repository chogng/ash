import { Lxicon } from '../../../../base/common/lxicons.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2, type ILocalizedString } from '../../../../nls.js';
import { Action2, MenusRegistry, registerAction2, type MenuId } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { entryOpenOptions, IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { libraryActivityContext, openLibraryCommand, showLibraryCommand } from '../common/library.js';
import { librarySectionRegistry, type LibraryLayout } from './library.js';

export const libraryLayoutCommands = {
	grid: { id: 'sessions.artifacts.layoutGrid', title: localize2('sessions.artifacts.layoutGrid', 'Grid view'), icon: Lxicon.layoutGrid },
	list: { id: 'sessions.artifacts.layoutList', title: localize2('sessions.artifacts.layoutList', 'List view'), icon: Lxicon.listUnordered },
};

export type LibraryToolbarContext = Record<LibraryLayout | 'filter', () => void>;

function registerToolbarCommand(id: string, key: keyof LibraryToolbarContext): void {
	CommandsRegistry.register(id, (_accessor, target) => {
		const run = (target as LibraryToolbarContext | undefined)?.[key];
		if (typeof run === 'function') run();
	});
}

export function registerLibraryActions(): void {
	CommandsRegistry.register(showLibraryCommand, (accessor, source) => {
		const options = entryOpenOptions(source);
		const activate = librarySectionRegistry.all.map(section => section.prepareOpen?.(accessor, options));
		return accessor.get(IAgentWindowService).openEntry({
			id: 'artifacts.home', agentWindowMode: 'chat', activityContext: libraryActivityContext, content: 'editor',
			showEditorTabs: false, restoreCommand: showLibraryCommand, focus: 'editor',
			editorInput: {
				resource: URI.from({ scheme: 'ash-artifacts', path: '/page' }), label: localize('sessions.library.title', 'Your library'),
				showBreadcrumbs: false, readOnly: true, capabilities: EditorInputCapabilities.CannotClose,
			},
			onDidActivateEditor: () => {
				for (const apply of activate) apply?.();
			},
		}, undefined, options);
	});

	registerAction2(class OpenLibrary extends Action2 {
		constructor() {
			super({
				id: openLibraryCommand,
				title: localize2('sessions.library.title', 'Your library'),
				icon: Lxicon.library,
				toggled: ContextKeyExpr.has(libraryActivityContext),
				menu: { id: Menus.ActivityBar, group: 'navigation', order: 45, when: ContextKeyExpr.notEquals(AgentWindowModeContext.key, 'code') },
			});
		}
		public override async run(accessor: ServicesAccessor, source?: unknown): Promise<void> {
			if (accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat') return;
			await accessor.get(ICommandService).executeCommand(showLibraryCommand, source);
		}
	});

	for (const [key, order] of [['grid', 1], ['list', 2]] as const) {
		const command = libraryLayoutCommands[key];
		registerToolbarCommand(command.id, key);
		MenusRegistry.appendMenuItem(Menus.LibraryCatalogLayout, { command, group: 'navigation', order });
	}
}

export function registerLibraryToolbarActions(menu: MenuId, filterId: string, filterTitle: ILocalizedString, layoutTitle: ILocalizedString): void {
	registerToolbarCommand(filterId, 'filter');
	MenusRegistry.appendMenuItem(menu, { command: { id: filterId, title: filterTitle, icon: Lxicon.listFilter }, group: 'navigation', order: 1 });
	MenusRegistry.appendMenuItem(menu, {
		submenu: Menus.LibraryCatalogLayout, title: layoutTitle,
		group: 'navigation', order: 3,
	});
}

export function registerLibraryItemMenu(toolbar: MenuId, context: MenuId): void {
	MenusRegistry.appendMenuItem(toolbar, {
		submenu: context, title: localize2('sessions.artifacts.moreActions', 'More actions'),
		icon: Lxicon.toolBarMore, group: 'navigation', order: 1,
	});
}
