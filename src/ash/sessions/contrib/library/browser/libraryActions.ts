import { Lxicon } from '../../../../base/common/lxicons.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2, type ILocalizedString } from '../../../../nls.js';
import { Action2, MenusRegistry, registerAction2, type MenuId } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { entryOpenOptions, IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { libraryActivityContext, openLibraryCommand, showLibraryCommand } from '../common/library.js';
import { libraryEditorEntry, librarySectionRegistry, type LibraryLayout } from './library.js';

export const libraryLayoutCommands = {
	grid: { id: 'sessions.artifacts.layoutGrid', title: localize2('sessions.artifacts.layoutGrid', 'Grid view'), icon: Lxicon.layoutGrid },
	list: { id: 'sessions.artifacts.layoutList', title: localize2('sessions.artifacts.layoutList', 'List view'), icon: Lxicon.listUnordered },
};

export type LibraryToolbarContext = Record<LibraryLayout | 'filter', () => void>;
export type LibraryFolderActions = Record<'rename' | 'delete', () => Promise<void>>;

export const newFolderLabel = localize('sessions.library.newFolder', 'New folder');

/** Move to can submit a search term directly. Invalid names stay editable in the same form. */
export async function promptFolderName<T>(
	dialogs: IDialogService, submit: (name: string) => T | Promise<T>,
	options: { rename?: string; query?: string; disposed?: () => boolean; } = {},
): Promise<T | undefined> {
	const rename = options.rename !== undefined;
	let value = options.rename ?? options.query ?? '';
	let detail: string | undefined;
	while (!options.disposed?.()) {
		if (!options.query || detail) {
			const result = await dialogs.input({
				message: rename ? localize('sessions.library.renameFolderTitle', 'Rename folder') : newFolderLabel,
				detail, inputs: [{ placeholder: localize('sessions.library.folderName', 'Folder name'), value }],
				primaryButton: rename ? localize('sessions.library.save', 'Save') : localize('sessions.library.create', 'Create'),
			});
			if (!result.confirmed || options.disposed?.()) return;
			value = result.values?.[0]?.trim() ?? '';
		}
		try {
			return await submit(value);
		} catch (error) {
			detail = error instanceof Error ? error.message : String(error);
		}
	}
}

function registerToolbarCommand(id: string, key: keyof LibraryToolbarContext): void {
	CommandsRegistry.register(id, (_accessor, target) => {
		const run = (target as LibraryToolbarContext | undefined)?.[key];
		if (typeof run === 'function') run();
	});
}

export function registerLibraryActions(): void {
	registerLibraryItemMenu(Menus.LibraryFolderToolbar, Menus.LibraryFolderContext);
	const folderCommands = {
		rename: { id: 'sessions.library.renameFolder', title: localize2('sessions.library.renameFolder', 'Rename folder…'), icon: Lxicon.edit },
		delete: { id: 'sessions.library.deleteFolder', title: localize2('sessions.library.deleteFolder', 'Delete folder…'), icon: Lxicon.trash },
	};
	for (const key of ['rename', 'delete'] as const) {
		const command = folderCommands[key];
		CommandsRegistry.register(command.id, (_accessor, target) => (target as LibraryFolderActions | undefined)?.[key]?.());
		MenusRegistry.appendMenuItem(Menus.LibraryFolderContext, { command, group: key === 'rename' ? '1_edit' : '2_delete', order: 1 });
	}

	CommandsRegistry.register(showLibraryCommand, (accessor, source) => {
		const options = entryOpenOptions(source);
		const activate = librarySectionRegistry.all.map(section => section.prepareOpen?.(accessor, options));
		return accessor.get(IAgentWindowService).openEntry({
			...libraryEditorEntry, id: 'artifacts.home', showEditorTabs: false,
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
