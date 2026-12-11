import { isCancellationError } from '../../../../base/common/errors.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { basename, extUri } from '../../../../base/common/resources.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import { createBinaryDiffEditorInput } from '../../../common/editor/diffEditorInput.js';
import { localize, localize2 } from '../../../../nls.js';
import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { Schemas } from '../../../../base/common/network.js';
import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { Action2, MenuId, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IDesktopFileDownloadService } from '../../../../platform/files/common/diskFileSystemProviderClient.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IEditorPart } from '../../../browser/parts/editor/editorPart.js';
import { resolveCommandsContext } from '../../../browser/parts/editor/editorCommandsContext.js';
import { EditorsVisibleContext, IsSessionsWindowContext, MultipleEditorsSelectedInGroupContext, ResourceSchemeContext, ResourceSetContext, WorkspaceFolderCountContext } from '../../../common/contextkeys.js';
import { IUntitledTextEditorService } from '../../../services/untitled/common/untitledTextEditorService.js';
import { UntitledTextEditorInput } from '../../../services/untitled/common/untitledTextEditorInput.js';
import { ASH_REMOTE_SCHEME, isRemoteResource } from '../../../../platform/remote/common/remote.js';
import { registerEditorToolAction } from '../../../browser/actions/editorToolActions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IsWebContext } from '../../../../platform/contextkey/common/contextkeys.js';
import { FileSystemProviderErrorCode, IFileService, toFileSystemProviderErrorCode } from '../../../../platform/files/common/files.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { COPY_PATH_COMMAND_ID, COPY_RELATIVE_PATH_COMMAND_ID, NEW_UNTITLED_FILE_COMMAND_ID, newUntitledFileTitle, OPEN_FILE_COMMAND_ID, REVEAL_IN_EXPLORER_COMMAND_ID, SAVE_FILE_COMMAND_ID, SAVE_FILE_AS_COMMAND_ID } from './fileConstants.js';
import { copyFilePath, copyRelativeFilePath, resolveFileResource, revealInExplorer } from './fileCommands.js';
import { cancelExplorerCut, CANCEL_CUT_COMMAND_ID, copyExplorerItems, COPY_FILE_COMMAND_ID, createNewFile, createNewFolder, CUT_FILE_COMMAND_ID, deleteExplorerItem, DELETE_FILE_COMMAND_ID, DOWNLOAD_COMMAND_ID, NEW_FILE_COMMAND_ID, NEW_FOLDER_COMMAND_ID, openExplorerItemToSide, OPEN_TO_SIDE_COMMAND_ID, pasteExplorerItems, PASTE_FILE_COMMAND_ID, renameExplorerItem, RENAME_FILE_COMMAND_ID } from './fileActions.js';
import { FileDownload } from './fileImportExport.js';
import { FileEditorInput } from './editors/fileEditorInput.js';
import { ExplorerFocusedContext, IExplorerService } from './files.js';
import { VIEW_ID } from '../common/files.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import type { ExplorerView } from './views/explorerView.js';
import { ADD_ROOT_FOLDER_COMMAND_ID } from '../../../browser/actions/workspaceCommands.js';
import { REMOVE_ROOT_FOLDER_COMMAND_ID } from './fileConstants.js';
import { removeRootFolder } from './fileActions.js';
import { ExplorerRootContext, ExplorerFolderContext } from '../common/files.js';
import { EnterMultiRootWorkspaceSupportContext } from '../../../common/contextkeys.js';

interface BinaryComparisonItem extends IQuickPickItem {
	readonly input: IResourceEditorInput;
}

registerAction2(class CompareBinaryEditorsAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.compareActiveFileAsBinary',
			title: localize2({ bundle: 'ash.workbench', key: 'command.CompareBinaryEditorsAction' }, 'Compare Active File as Binary With...'),
			f1: true,
		});
	}

	public override run(accessor: ServicesAccessor): void {
		const editors = accessor.get(IEditorPart);
		const modified = editors.activeInput;
		if (!modified || !isFileInput(modified)) { return; }
		const candidates = editors.editorsMru
			.map(editor => editor.input)
			.filter(input => isFileInput(input) && !extUri.isEqual(input.resource, modified.resource));
		if (candidates.length === 0) { return; }
		const picker = accessor.get(IQuickInputService).createQuickPick<BinaryComparisonItem>();
		const disposables = new DisposableStore();
		disposables.add(picker);
		picker.placeholder = localize('files.binaryComparePlaceholder', 'Select the original file to compare');
		picker.items = candidates.map(input => ({
			input,
			label: input.label ?? (basename(input.resource) || input.resource.toString()),
			detail: input.resource.toString(),
		}));
		disposables.add(picker.onDidAccept(() => {
			const item = picker.selectedItems[0];
			if (!item) return;

			picker.hide();
			void editors.openEditor(createBinaryDiffEditorInput(item.input, modified), { pinned: true });

		}));
		disposables.add(picker.onDidHide(() => disposables.dispose()));
		picker.show();
	}
});

function isFileInput(input: IResourceEditorInput): boolean {
	return input.resource.scheme === Schemas.file || isRemoteResource(input.resource);
}

const agentWindow = IsSessionsWindowContext.isEqualTo(true);
const ideWindow = ContextKeyExpr.not(IsSessionsWindowContext.key);

registerAction2(class OpenFileAction extends Action2 {
	constructor() {
		super({
			id: OPEN_FILE_COMMAND_ID,
			title: localize2({ bundle: 'ash', key: 'workbench.openFile' }, 'Open File...'),
			menu: [
				{ id: MenuId.CommandPalette, when: ideWindow },
				{ id: MenuId.MenubarFileMenu, group: '1_file', order: 0 },
			],
			keybinding: { primary: Keybinding.single(logicalKey('o', { primaryKey: true })), when: ideWindow },
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const fileDialogs = accessor.get(IFileDialogService);
		const editors = accessor.get(IEditorService);
		const dialogs = accessor.getOptional(IContextKeyService)?.contextMatchesRules(IsSessionsWindowContext.isEqualTo(true))
			? accessor.get(IDialogService)
			: undefined;
		let chooseAnotherFile: boolean;
		do {
			chooseAnotherFile = false;
			const resources = await fileDialogs.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: true });
			for (const resource of resources ?? []) {
				try {
					await editors.openEditor(new FileEditorInput(resource));
				} catch (error) {
					if (!dialogs || !(error instanceof Error) || toFileSystemProviderErrorCode(error) !== FileSystemProviderErrorCode.NoPermissions) throw error;
					const { confirmed } = await dialogs.confirm({
						title: localize('files.openDeniedTitle', 'Cannot open file'),
						message: localize('files.openDeniedMessage', 'Ash does not have permission to read this file.'),
						detail: resource.scheme === Schemas.file ? resource.fsPath : resource.path,
						detailPresentation: 'resource',
						primaryButton: localize('files.openDeniedRetry', 'Choose another file…'),
						cancelButton: localize('files.openDeniedClose', 'Close'),
					});
					chooseAnotherFile = confirmed;
					break;
				}
			}
		} while (chooseAnotherFile);
	}
});

MenusRegistry.appendMenuItem(MenuId.CommandPalette, {
	command: { id: OPEN_FILE_COMMAND_ID, title: localize2('files.browseForFile', 'Browse for File...') },
	when: agentWindow,
});

registerEditorToolAction(class NewUntitledTextEditorAction extends Action2 {
	constructor() {
		const title = localize2({ bundle: 'ash', key: 'workbench.newUntitledFile' }, 'New Untitled Text Editor');
		super({
			id: NEW_UNTITLED_FILE_COMMAND_ID,
			title,
			tooltip: title,
			metadata: { description: title, title: newUntitledFileTitle() },
			icon: Lxicon.add,
			menu: [
				{ id: MenuId.CommandPalette, when: ideWindow },
				{ id: MenuId.MenubarFileMenu, group: '1_file', order: -1 },
			],
			keybinding: {
				primary: Keybinding.single(logicalKey('n', { primaryKey: true })),
			},
		});
	}

	override async run(accessor: ServicesAccessor, context?: unknown): Promise<void> {
		const editors = accessor.get(IEditorService);
		const target = context === undefined ? undefined : resolveCommandsContext([context], accessor.get(IEditorGroupsService)).groupedEditors[0]?.group;
		const untitledEditors = accessor.get(IUntitledTextEditorService);
		const untitled = await untitledEditors.resolve();
		try {
			await editors.openEditor(new UntitledTextEditorInput(untitled), { ignoreError: true }, target && { groupId: target.id });
		} catch (error) {
			untitledEditors.discardIfUnattached(untitled);
			if (!isCancellationError(error)) throw error;
		}
	}
});

registerAction2(class SaveActiveEditorAction extends Action2 {
	constructor() {
		super({
			id: SAVE_FILE_COMMAND_ID,
			title: localize2({ bundle: 'ash', key: 'workbench.save' }, 'Save'),
			tooltip: localize2({ bundle: 'ash', key: 'workbench.save' }, 'Save'),
			f1: true,
			menu: {
				id: MenuId.MenubarFileMenu,
				when: EditorsVisibleContext.isEqualTo(true),
				group: '3_save',
				order: 1,
			},
			keybinding: {
				primary: Keybinding.single(logicalKey('s', { primaryKey: true })),
			},
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IEditorPart).saveActiveEditor();
	}
});

registerAction2(class SaveActiveEditorAsAction extends Action2 {
	constructor() {
		super({
			id: SAVE_FILE_AS_COMMAND_ID,
			title: localize2('files.saveAs', 'Save As...'),
			f1: true,
			precondition: EditorsVisibleContext.isEqualTo(true),
			menu: { id: MenuId.MenubarFileMenu, group: '3_save', order: 2 },
			keybinding: { primary: Keybinding.single(logicalKey('s', { primaryKey: true, shiftKey: true })) },
		});
	}

	public override async run(accessor: ServicesAccessor): Promise<void> {
		const group = accessor.get(IEditorGroupsService).activeGroup;
		const input = group.activeInput;
		if (input) {
			await accessor.get(IEditorService).save({ editor: input, groupId: group.id }, { saveAs: true });
		}
	}
});

const fileResourceWhen = ContextKeyExpr.or(
	ResourceSchemeContext.isEqualTo(Schemas.file),
	ResourceSchemeContext.isEqualTo(ASH_REMOTE_SCHEME),
);

registerAction2(class RevealInExplorerAction extends Action2 {
	constructor() {
		super({
			id: REVEAL_IN_EXPLORER_COMMAND_ID,
			title: localize2({ bundle: 'ash', key: 'files.revealInExplorer' }, 'Reveal in Explorer View'),
			precondition: ContextKeyExpr.and(fileResourceWhen, ContextKeyExpr.not(MultipleEditorsSelectedInGroupContext.key)),
			menu: {
				id: MenuId.EditorTitleContext,
				group: '2_files',
				order: 30,
			},
		});
	}

	override run(accessor: ServicesAccessor, resource?: unknown): Promise<void> {
		return revealInExplorer(accessor, resource);
	}
});

const selectedFileWhen = ContextKeyExpr.has('ashExplorerIsFile');
const canCreateWhen = ContextKeyExpr.has('ashExplorerCanCreate');
const selectedResourceWhen = ContextKeyExpr.and(ContextKeyExpr.has('ashExplorerHasResource'), fileResourceWhen);
const canModifyWhen = ContextKeyExpr.has('ashExplorerCanModify');
const explorerShortcutWhen = ContextKeyExpr.and(ExplorerFocusedContext.isEqualTo(true), canModifyWhen);
const downloadWhen = ContextKeyExpr.and(selectedFileWhen, ContextKeyExpr.or(IsWebContext.isEqualTo(true), ResourceSchemeContext.isEqualTo(ASH_REMOTE_SCHEME)));

const explorerTitleWhen = ContextKeyExpr.equals('view', VIEW_ID);
for (const action of [
	{
		id: 'workbench.files.action.createFileFromExplorer',
		commandId: NEW_FILE_COMMAND_ID,
		title: localize2({ bundle: 'ash', key: 'workbench.newFile' }, 'New File...'),
		icon: Lxicon.newFile,
		order: 10,
	},
	{
		id: 'workbench.files.action.createFolderFromExplorer',
		commandId: NEW_FOLDER_COMMAND_ID,
		title: localize2({ bundle: 'ash', key: 'files.newFolder' }, 'New Folder...'),
		icon: Lxicon.newFolder,
		order: 20,
	},
]) {
	CommandsRegistry.register(action.id, accessor => accessor.get(ICommandService).executeCommand(action.commandId));
	MenusRegistry.appendMenuItem(MenuId.for('ViewTitle'), {
		command: { id: action.id, title: action.title, icon: action.icon },
		when: explorerTitleWhen,
		group: 'navigation',
		order: action.order,
	});
}

registerEditorToolAction(class RefreshExplorerAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.files.action.refreshFilesExplorer',
			title: localize2('files.refreshExplorer', 'Refresh Explorer'),
			icon: Lxicon.refresh,
			f1: true,
			menu: { id: MenuId.for('ViewTitle'), group: 'navigation', when: explorerTitleWhen, order: 30 },
		});
	}

	public override async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IViewsService).openView(VIEW_ID);
		await accessor.get(IExplorerService).refresh();
	}
});

registerEditorToolAction(class CollapseExplorerFoldersAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.files.action.collapseExplorerFolders',
			title: localize2('files.collapseExplorerFolders', 'Collapse Folders in Explorer'),
			icon: Lxicon.collapseAll,
			f1: true,
			menu: { id: MenuId.for('ViewTitle'), group: 'navigation', when: explorerTitleWhen, order: 40 },
		});
	}

	public override run(accessor: ServicesAccessor): void {
		accessor.get(IViewsService).getViewWithId<ExplorerView>(VIEW_ID)?.collapseAll();
	}
});

CommandsRegistry.registerMany([
	{ id: REMOVE_ROOT_FOLDER_COMMAND_ID, handler: removeRootFolder },
	{ id: NEW_FILE_COMMAND_ID, handler: createNewFile },
	{ id: NEW_FOLDER_COMMAND_ID, handler: createNewFolder },
	{ id: OPEN_TO_SIDE_COMMAND_ID, handler: openExplorerItemToSide },
	{
		id: DOWNLOAD_COMMAND_ID, handler: (accessor, resource) => {
			const source = resolveFileResource(accessor, resource);
			const desktop = isRemoteResource(source) ? accessor.getOptional(IDesktopFileDownloadService) : undefined;
			return accessor.get(IInstantiationService).createInstance(FileDownload).download(source, document, desktop);
		}
	},
	{ id: COPY_PATH_COMMAND_ID, handler: copyFilePath },
	{ id: COPY_RELATIVE_PATH_COMMAND_ID, handler: copyRelativeFilePath },
	{ id: RENAME_FILE_COMMAND_ID, handler: renameExplorerItem },
	{ id: DELETE_FILE_COMMAND_ID, handler: deleteExplorerItem },
	{ id: CUT_FILE_COMMAND_ID, handler: accessor => copyExplorerItems(accessor, true) },
	{ id: COPY_FILE_COMMAND_ID, handler: accessor => copyExplorerItems(accessor, false) },
	{ id: PASTE_FILE_COMMAND_ID, handler: pasteExplorerItems },
	{ id: CANCEL_CUT_COMMAND_ID, handler: cancelExplorerCut },
]);

MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: ADD_ROOT_FOLDER_COMMAND_ID, title: localize2('workspace.addFolder', 'Add Folder to Workspace...') },
	when: ContextKeyExpr.and(ExplorerRootContext.isEqualTo(true), EnterMultiRootWorkspaceSupportContext.isEqualTo(true)),
	group: '2_workspace', order: 10,
});
MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: REMOVE_ROOT_FOLDER_COMMAND_ID, title: localize2('workspace.removeFolder', 'Remove Folder from Workspace...') },
	when: ContextKeyExpr.and(ExplorerRootContext.isEqualTo(true), ExplorerFolderContext.isEqualTo(true), EnterMultiRootWorkspaceSupportContext.isEqualTo(true), ContextKeyExpr.notEquals(WorkspaceFolderCountContext.key, 0)),
	group: '2_workspace', order: 30,
});

const workspaceAvailable = ContextKeyExpr.notEquals(WorkspaceFolderCountContext.key, 0);
MenusRegistry.appendMenuItems([
	{
		id: MenuId.CommandPalette,
		item: {
			command: { id: NEW_FILE_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'workbench.newFile' }, 'New File...') },
			when: ContextKeyExpr.and(ideWindow, workspaceAvailable),
		},
	},
	{
		id: MenuId.CommandPalette,
		item: {
			command: { id: NEW_FILE_COMMAND_ID, title: localize2('files.createWorkspaceFile', 'Create File in Workspace...') },
			when: ContextKeyExpr.and(agentWindow, workspaceAvailable),
		},
	},
]);
MenusRegistry.appendMenuItem(MenuId.CommandPalette, { command: { id: NEW_FOLDER_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'files.newFolder' }, 'New Folder...') }, when: ContextKeyExpr.notEquals(WorkspaceFolderCountContext.key, 0) });
MenusRegistry.appendMenuItem(MenuId.CommandPalette, { command: { id: COPY_PATH_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'workbench.copyPath' }, 'Copy Path') }, when: fileResourceWhen });
MenusRegistry.appendMenuItem(MenuId.CommandPalette, { command: { id: COPY_RELATIVE_PATH_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'workbench.copyRelativePath' }, 'Copy Relative Path') }, when: fileResourceWhen });

MenusRegistry.appendMenuItem(MenuId.EditorTitleContext, {
	command: { id: COPY_PATH_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'workbench.copyPath' }, 'Copy Path'), precondition: fileResourceWhen },
	group: '2_files',
	order: 10,
});
MenusRegistry.appendMenuItem(MenuId.EditorTitleContext, {
	command: { id: COPY_RELATIVE_PATH_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'workbench.copyRelativePath' }, 'Copy Relative Path'), precondition: fileResourceWhen },
	group: '2_files',
	order: 20,
});

for (const id of [MenuId.ChatInputResourceAttachmentContext, MenuId.ChatInputSymbolAttachmentContext]) {
	MenusRegistry.appendMenuItem(id, {
		command: { id: OPEN_TO_SIDE_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'files.openToSide' }, 'Open to the Side') },
		when: ContextKeyExpr.and(ResourceSetContext.isEqualTo(true), ExplorerFolderContext.isEqualTo(false)),
		group: 'navigation', order: 10,
	});
	MenusRegistry.appendMenuItem(id, {
		command: { id: REVEAL_IN_EXPLORER_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'files.revealInExplorer' }, 'Reveal in Explorer View') },
		when: fileResourceWhen, group: 'navigation', order: 20,
	});
	MenusRegistry.appendMenuItem(id, {
		command: { id: COPY_PATH_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'workbench.copyPath' }, 'Copy Path') },
		when: fileResourceWhen, group: '1_cutcopypaste', order: 10,
	});
	MenusRegistry.appendMenuItem(id, {
		command: { id: COPY_RELATIVE_PATH_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'workbench.copyRelativePath' }, 'Copy Relative Path') },
		when: fileResourceWhen, group: '1_cutcopypaste', order: 20,
	});
}

MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: NEW_FILE_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'workbench.newFile' }, 'New File...') },
	when: canCreateWhen,
	group: 'navigation',
	order: 4,
});
MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: NEW_FOLDER_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'files.newFolder' }, 'New Folder...') },
	when: canCreateWhen,
	group: 'navigation',
	order: 6,
});
MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: OPEN_TO_SIDE_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'files.openToSide' }, 'Open to the Side') },
	when: selectedFileWhen,
	group: 'navigation',
	order: 10,
});
MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: DOWNLOAD_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'workbench.downloadFile' }, 'Download File...') },
	when: downloadWhen,
	group: '5b_importexport',
	order: 10,
});
MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: CUT_FILE_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'files.cut' }, 'Cut') },
	when: canModifyWhen,
	group: '5_cutcopypaste', order: 8,
});
MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: COPY_FILE_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'files.copy' }, 'Copy') },
	when: canModifyWhen,
	group: '5_cutcopypaste', order: 10,
});
MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: PASTE_FILE_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'files.paste' }, 'Paste') },
	when: canCreateWhen,
	group: '5_cutcopypaste', order: 20,
});
MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: COPY_PATH_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'workbench.copyPath' }, 'Copy Path') },
	when: selectedResourceWhen,
	group: '6_copypath',
	order: 10,
});
MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: COPY_RELATIVE_PATH_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'workbench.copyRelativePath' }, 'Copy Relative Path') },
	when: selectedResourceWhen,
	group: '6_copypath',
	order: 20,
});
MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: RENAME_FILE_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'files.rename' }, 'Rename'), precondition: canModifyWhen },
	when: canModifyWhen,
	group: '7_modification',
	order: 10,
});
MenusRegistry.appendMenuItem(MenuId.ExplorerContext, {
	command: { id: DELETE_FILE_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'files.deletePermanently' }, 'Delete Permanently'), precondition: canModifyWhen },
	when: canModifyWhen,
	group: '7_modification',
	order: 20,
});

KeybindingsRegistry.registerKeybindingRule({
	command: RENAME_FILE_COMMAND_ID,
	keybinding: Keybinding.single(logicalKey(isMacintosh ? 'Enter' : 'F2')),
	when: explorerShortcutWhen,
	priority: KeybindingWeight.WorkbenchContrib + 10,
});
KeybindingsRegistry.registerKeybindingRule({
	command: DELETE_FILE_COMMAND_ID,
	keybinding: isMacintosh
		? Keybinding.single(logicalKey('Backspace', { primaryKey: true, altKey: true }))
		: Keybinding.single(logicalKey('Delete', { shiftKey: true })),
	when: explorerShortcutWhen,
	priority: KeybindingWeight.WorkbenchContrib + 10,
});
KeybindingsRegistry.registerKeybindingRule({ command: CUT_FILE_COMMAND_ID, keybinding: Keybinding.single(logicalKey('x', { primaryKey: true })), when: explorerShortcutWhen, priority: KeybindingWeight.WorkbenchContrib + 10 });
KeybindingsRegistry.registerKeybindingRule({ command: COPY_FILE_COMMAND_ID, keybinding: Keybinding.single(logicalKey('c', { primaryKey: true })), when: explorerShortcutWhen, priority: KeybindingWeight.WorkbenchContrib + 10 });
// Let the tree receive the browser paste event, including files copied in the system file manager.
KeybindingsRegistry.registerKeybindingPassThrough({ command: PASTE_FILE_COMMAND_ID, keybinding: Keybinding.single(logicalKey('v', { primaryKey: true })), when: ContextKeyExpr.and(ExplorerFocusedContext.isEqualTo(true), canCreateWhen), priority: KeybindingWeight.WorkbenchContrib + 10 });
if (isMacintosh) {
	KeybindingsRegistry.registerKeybindingPassThrough({ command: PASTE_FILE_COMMAND_ID, keybinding: Keybinding.single(logicalKey('v', { primaryKey: true, altKey: true })), when: ContextKeyExpr.and(ExplorerFocusedContext.isEqualTo(true), canCreateWhen), priority: KeybindingWeight.WorkbenchContrib + 10 });
}
KeybindingsRegistry.registerKeybindingRule({ command: CANCEL_CUT_COMMAND_ID, keybinding: Keybinding.single(logicalKey('Escape')), when: ContextKeyExpr.and(ExplorerFocusedContext.isEqualTo(true), ContextKeyExpr.has('ashExplorerHasCutFiles')), priority: KeybindingWeight.WorkbenchContrib + 10 });

KeybindingsRegistry.registerKeybindingRule({
	command: OPEN_TO_SIDE_COMMAND_ID,
	keybinding: Keybinding.single(logicalKey('Enter', isMacintosh ? { ctrlKey: true } : { primaryKey: true })),
	when: ExplorerFocusedContext.isEqualTo(true),
	priority: KeybindingWeight.WorkbenchContrib,
});

const copyPathKey = logicalKey('c', isWindows ? { shiftKey: true, altKey: true } : { primaryKey: true, altKey: true });
const copyRelativePathKey = logicalKey('c', { primaryKey: true, shiftKey: true, altKey: !isWindows });
const pathChordPrefix = logicalKey('k', { primaryKey: true });
for (const editorFocused of [false, true]) {
	KeybindingsRegistry.registerKeybindingRule({
		command: COPY_PATH_COMMAND_ID,
		keybinding: editorFocused && !isWindows
			? Keybinding.chord(pathChordPrefix, copyPathKey)
			: Keybinding.single(copyPathKey),
		when: editorFocused ? ContextKeyExpr.has(EditorContextKeys.focus.key) : ContextKeyExpr.not(EditorContextKeys.focus.key),
		priority: KeybindingWeight.WorkbenchContrib,
	});
	KeybindingsRegistry.registerKeybindingRule({
		command: COPY_RELATIVE_PATH_COMMAND_ID,
		keybinding: editorFocused || isWindows
			? Keybinding.chord(pathChordPrefix, copyRelativePathKey)
			: Keybinding.single(copyRelativePathKey),
		when: editorFocused ? ContextKeyExpr.has(EditorContextKeys.focus.key) : ContextKeyExpr.not(EditorContextKeys.focus.key),
		priority: KeybindingWeight.WorkbenchContrib,
	});
}
