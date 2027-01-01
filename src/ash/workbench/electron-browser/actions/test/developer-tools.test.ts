import { unusedShellCommands } from '../../../../platform/native/test/common/testShellCommands.js';
import { Event as BaseEvent } from '../../../../base/common/event.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import {
	MenuId,
	registerAction2,
} from '../../../../platform/actions/common/actions.js';
import {
	MenuService,
} from '../../../../platform/actions/common/menuService.js';
import { ContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import {
	NATIVE_HOST_GET_ACCESSIBILITY_SUPPORT_CHANNEL,
	NATIVE_HOST_PICK_FOLDER_CHANNEL,
	NATIVE_HOST_PICK_FILE_CHANNEL,
	NATIVE_HOST_SAVE_FILE_CHANNEL,
	NATIVE_HOST_UPDATE_WINDOW_CONTROLS_CHANNEL,
	NATIVE_HOST_TOGGLE_DEVELOPER_TOOLS_CHANNEL,
	NATIVE_HOST_SYNC_SYSTEM_WIDE_KEYBINDINGS_CHANNEL,
} from '../../../../platform/native/common/nativeHost.js';
import {
	nativeHostIpcRoutes,
} from '../../../../platform/native/electron-main/nativeHostIpc.js';
import {
	INativeHostService,
} from '../../../../workbench/common/services.js';
import {
	ToggleDeveloperToolsCommandId,
} from '../../../../workbench/electron-browser/actions/developerActions.js';
import { OpenFolderAction, OpenFolderCommandId } from '../../../../workbench/browser/actions/workspaceActions.js';
import '../../../../workbench/electron-browser/desktop.contribution.js';
import {
	CommandService,
} from '../../../../workbench/services/commands/common/commandService.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { OpenFolderWorkspaceSupportContext } from '../../../../workbench/common/contextkeys.js';
import { KeybindingRuleKind, KeybindingsRegistry } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { logicalKey } from '../../../../base/common/keybindings.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { createTestWorkbenchContextKeysHandler } from '../../../test/common/testWorkbenchContextKeys.js';

test('the desktop inspector shortcut follows the host development context', () => {
	using contexts = new ContextKeyService();
	const rule = KeybindingsRegistry.getKeybindings().find(rule => rule.kind === KeybindingRuleKind.Command && rule.command === ToggleDeveloperToolsCommandId);
	assert.ok(rule);
	assert.deepEqual(rule.keybinding.chords, [logicalKey('i', isMacintosh ? { primaryKey: true, altKey: true } : { primaryKey: true, shiftKey: true })]);
	assert.equal(contexts.contextMatchesRules(rule.when), false);
	{
		using development = createTestWorkbenchContextKeysHandler(contexts, { isBuilt: false });
		assert.equal(contexts.contextMatchesRules(rule.when), true);
	}
	assert.equal(contexts.contextMatchesRules(rule.when), false);
	using packaged = createTestWorkbenchContextKeysHandler(contexts, { isBuilt: true });
	assert.equal(contexts.contextMatchesRules(rule.when), false);
});

test('native host routes validate folder picking and developer tools', async () => {
	let pickedFolder: string | undefined;
	let toggles = 0;
	let savedFileOptions: unknown;
	const windowControlUpdates: unknown[] = [];
	const routes = nativeHostIpcRoutes({
		moveTerminalToWindow: async () => { throw new Error('Unexpected terminal transfer'); },
		takeTerminalTransfer: () => undefined,
		completeTerminalTransfer: () => { throw new Error('Unexpected terminal transfer completion'); },
		getAgentHostEditorState: () => { throw new Error('Unused invitation capability'); },
		updateAgentHostEditorState: () => { throw new Error('Unused invitation capability'); },
		claimAgentsWindowInvitation: () => { throw new Error('Unused invitation capability'); },
		markAgentsWindowInvitationShown: () => { throw new Error('Unused invitation capability'); },
		releaseAgentsWindowInvitation: () => { throw new Error('Unused invitation capability'); },
		getTitleBarStyle: () => 'custom',
		isAdmin: async () => false,
		...unusedShellCommands,
		performDialogOperation: () => undefined,
		pickFolder: async () => {
			pickedFolder = '/tmp/trusted-folder';
			return pickedFolder;
		},
		showOpenDialog: async () => ({ canceled: false, filePaths: ['C:\\project\\paper.md'] }),
		openWorkspace: async () => { },
		openWindow: async () => { },
		openAgentsWindow: async () => { },
		previewFile: async () => { },
		revealFile: () => { },
		showSaveDialog: async (options) => {
			savedFileOptions = options;
			return { canceled: false, filePath: 'C:\\project\\draft.txt' };
		},
		isAccessibilitySupportEnabled: () => false,
		updateWindowControls: options => { windowControlUpdates.push(options); },
		setWindowMaterial: () => 'none',
		toggleDeveloperTools: () => {
			toggles += 1;
		},
		syncSystemWideKeybindings: () => ({ failed: [] }),
	});
	const accessibilitySupport = routes.find(
		({ channel }) => channel === NATIVE_HOST_GET_ACCESSIBILITY_SUPPORT_CHANNEL,
	);
	const pickFolder = routes.find(
		({ channel }) => channel === NATIVE_HOST_PICK_FOLDER_CHANNEL,
	);
	const pickFile = routes.find(({ channel }) => channel === NATIVE_HOST_PICK_FILE_CHANNEL);
	const toggleDeveloperTools = routes.find(
		({ channel }) =>
			channel === NATIVE_HOST_TOGGLE_DEVELOPER_TOOLS_CHANNEL,
	);
	const updateWindowControls = routes.find(
		({ channel }) => channel === NATIVE_HOST_UPDATE_WINDOW_CONTROLS_CHANNEL,
	);
	const syncSystemWideKeybindings = routes.find(
		({ channel }) => channel === NATIVE_HOST_SYNC_SYSTEM_WIDE_KEYBINDINGS_CHANNEL,
	);
	const saveFile = routes.find(
		({ channel }) => channel === NATIVE_HOST_SAVE_FILE_CHANNEL,
	);
	assert.ok(accessibilitySupport);
	assert.ok(pickFolder);
	assert.ok(pickFile);
	assert.ok(updateWindowControls);
	assert.ok(toggleDeveloperTools);
	assert.ok(saveFile);
	assert.ok(syncSystemWideKeybindings);
	assert.throws(
		() => syncSystemWideKeybindings.validate([{ accelerator: 'Control+Shift+A', commandId: '', userSettingsLabel: 'ctrl+shift+a' }]),
		/Invalid system-wide keybinding/,
	);
	const systemWideBindings = syncSystemWideKeybindings.validate([{ accelerator: 'Control+Shift+A', commandId: 'workbench.action.openAgentsWindow', userSettingsLabel: 'ctrl+shift+a' }]);
	assert.deepEqual(syncSystemWideKeybindings.invoke(systemWideBindings), { failed: [] });

	assert.throws(
		() => pickFolder.validate(null),
		/does not accept parameters/,
	);
	assert.equal(await pickFolder.invoke(pickFolder.validate(undefined)), '/tmp/trusted-folder');
	assert.equal(pickedFolder, '/tmp/trusted-folder');
	assert.throws(() => pickFile.validate(null), /Invalid open dialog options/);
	assert.throws(() => pickFile.validate({ properties: ['invalid'] }), /Invalid dialog properties/);
	assert.throws(() => pickFile.validate({ properties: ['openFile'], filters: [{ name: 'Text', extensions: ['../txt'] }] }), /Invalid file filter/);
	const openOptions = { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Text', extensions: ['txt'] }] };
	assert.deepEqual(await pickFile.invoke(pickFile.validate(openOptions)), { canceled: false, filePaths: ['C:\\project\\paper.md'] });
	const packageFilters = [{ name: 'Archives', extensions: ['ash', 'tar.gz'] }];
	assert.deepEqual(pickFile.validate({ ...openOptions, properties: ['openFile', 'openDirectory', 'multiSelections'], filters: packageFilters }), { ...openOptions, properties: ['openFile', 'openDirectory', 'multiSelections'], filters: packageFilters });
	assert.deepEqual(saveFile.validate({ filters: packageFilters }), { filters: packageFilters });
	for (const extension of ['.json', 'ash/design', 'ash\\design', 'ash..json', '*.json']) {
		assert.throws(() => saveFile.validate({ filters: [{ name: 'Invalid', extensions: [extension] }] }), /Invalid file filter/);
	}
	assert.throws(
		() => saveFile.validate({ defaultPath: 42 }),
		/Invalid dialog defaultPath/,
	);
	const validatedSaveFile = saveFile.validate({ defaultPath: 'Untitled-1' });
	assert.deepEqual(await saveFile.invoke(validatedSaveFile), { canceled: false, filePath: 'C:\\project\\draft.txt' });
	assert.deepEqual(savedFileOptions, { defaultPath: 'Untitled-1' });
	assert.deepEqual(saveFile.validate({ defaultPath: 'C:\\project\\report.txt', filters: [{ name: 'Text', extensions: ['txt'] }] }), { defaultPath: 'C:\\project\\report.txt', filters: [{ name: 'Text', extensions: ['txt'] }] });
	assert.throws(
		() => accessibilitySupport.validate(null),
		/does not accept parameters/,
	);
	assert.equal(accessibilitySupport.invoke(accessibilitySupport.validate(undefined)), false);
	assert.throws(
		() => updateWindowControls.validate({ backgroundColor: 'white', foregroundColor: '#000000', backdropColor: '#00000073' }),
		/backgroundColor must be an opaque hexadecimal color/,
	);
	assert.throws(() => updateWindowControls.validate({}), /unknown fields/);
	assert.throws(() => updateWindowControls.validate({ height: 0 }), /positive integer/);
	assert.throws(() => updateWindowControls.validate({ horizontalInset: -1 }), /non-negative integer/);
	const validatedTheme = updateWindowControls.validate({
		backgroundColor: '#F3F3F3',
		foregroundColor: '#424242',
		backdropColor: '#00000073',
	});
	updateWindowControls.invoke(validatedTheme);
	assert.throws(() => updateWindowControls.validate({ dimmed: 'true' }), /boolean/);
	updateWindowControls.invoke(updateWindowControls.validate({ dimmed: true }));
	updateWindowControls.invoke(updateWindowControls.validate({ height: 44, horizontalInset: 11 }));
	assert.deepEqual(windowControlUpdates, [
		{ backgroundColor: '#f3f3f3', foregroundColor: '#424242', backdropColor: '#00000073' },
		{ dimmed: true },
		{ height: 44, horizontalInset: 11 },
	]);
	assert.throws(
		() => toggleDeveloperTools.validate(null),
		/does not accept parameters/,
	);
	toggleDeveloperTools.invoke(
		toggleDeveloperTools.validate(undefined),
	);
	assert.equal(toggles, 1);
});

test('desktop commands are available from the command palette', async () => {
	registerAction2(OpenFolderAction);
	const services = new InstantiationService();
	let toggles = 0;
	services.registerInstance(INativeHostService, {
		_serviceBrand: undefined,
		onDidSuspendOS: () => ({ dispose() { } }),
		onDidResumeOS: () => ({ dispose() { } }),
		showToast: async () => ({ supported: false, clicked: false }),
		getScreenshot: async () => { throw new Error('Unused screenshot capability'); },
		getMediaAccessStatus: async () => 'granted',
		getAppWindows: async () => { throw new Error('Unexpected application window enumeration'); },
		captureAppWindow: async () => { throw new Error('Unexpected application window capture'); },
		requestScreenCaptureAccess: async () => { throw new Error('Unexpected screen permission request'); },
		moveTerminalToWindow: async () => { throw new Error('Unexpected terminal transfer'); },
		takeTerminalTransfer: async () => undefined,
		completeTerminalTransfer: async () => { throw new Error('Unexpected terminal transfer completion'); },
		onDidRequestTerminalTransfer: () => ({ dispose() { } }),
		getAgentHostEditorState: () => { throw new Error('Unused invitation capability'); },
		updateAgentHostEditorState: () => { throw new Error('Unused invitation capability'); },
		claimAgentsWindowInvitation: () => { throw new Error('Unused invitation capability'); },
		markAgentsWindowInvitationShown: () => { throw new Error('Unused invitation capability'); },
		releaseAgentsWindowInvitation: () => { throw new Error('Unused invitation capability'); },
		onDidChangeAgentHostEditorState: () => { throw new Error('Unused invitation capability'); },
		getTitleBarStyle: async () => 'custom',
		getWindowClientSize: async () => undefined,
		onDidChangeWindowClientSize: () => ({ dispose() { } }),
		isAdmin: async () => false,
		...unusedShellCommands,
		onDidRequestOpenExternalUri: () => ({ dispose() { } }),
		openExternal: async () => { throw new Error('unused'); },
		showMessageBox: async () => { throw new Error('unused'); },
		listWindows: async () => [],
		focusWindowById: async () => { },
		focusWindow: async () => { },
		closeWindow: async () => { },
		closeOtherWindows: async () => { },
		getZoomLevel: async () => 0,
		onDidChangeZoomLevel: () => ({ dispose() { } }),
		setZoomLevel: async () => { },
		getAuxiliaryWindowInitialization: async () => { throw new Error('Unused window state'); },
		onDidChangeAuxiliaryWindowState: () => ({ dispose() { } }),
		onDidChangeWindowAlwaysOnTop: () => ({ dispose() { } }),
		isAlwaysOnTop: async () => false,
		setAlwaysOnTop: async () => { },
		performNativeTabAction: async () => { },
		openNewWindowTab: async () => { },
		pickFolder: async () => undefined,
		showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
		openWorkspace: async () => { },
		openWindow: async () => { },
		openAgentsWindow: async () => { },
		syncSystemWideKeybindings: async () => ({ failed: [] }),
		previewFile: async () => { },
		revealFile: async () => { },
		showSaveDialog: async () => ({ canceled: true, filePath: '' }),
		getOSColorScheme: async () => ({ dark: false, highContrast: false }),
		isGPUCompositingEnabled: async () => false,
		onDidChangeGPUCompositing: BaseEvent.None,
		onDidChangeColorScheme: () => ({ dispose() { } }),
		isAccessibilitySupportEnabled: async () => false,
		onDidChangeAccessibilitySupport: () => ({ dispose() { } }),
		updateWindowControls: async () => { },
		setWindowMaterial: async () => 'none',
		async toggleDeveloperTools() {
			toggles += 1;
		},
	});
	let folderOpens = 0;
	services.registerInstance(IFileDialogService, {
		_serviceBrand: undefined,
		pickFolderAndOpen: async () => { folderOpens++; },
		pickWorkspaceAndOpen: async () => { },
		pickFileToSave: async () => undefined, showOpenDialog: async () => undefined, showSaveDialog: async () => undefined, showSaveConfirm: async () => 2,
	});
	using commands = new CommandService(services);
	using contexts = new ContextKeyService();
	OpenFolderWorkspaceSupportContext.bindTo(contexts).set(true);
	const paletteActions = new MenuService(commands, contexts)
		.getMenuActions(MenuId.CommandPalette)
		.flatMap(([, actions]) => actions);

	const action = paletteActions.find(
		({ id }) => id === ToggleDeveloperToolsCommandId,
	);
	assert.equal(action?.label, 'Developer: Toggle Developer Tools');
	await action?.run();
	assert.equal(toggles, 1);
	const helpMenuActions = new MenuService(commands, contexts)
		.getMenuActions(MenuId.MenubarHelpMenu)
		.flatMap(([, actions]) => actions);
	const helpMenuAction = helpMenuActions.find(
		({ id }) => id === ToggleDeveloperToolsCommandId,
	);
	assert.equal(helpMenuAction?.label, 'Developer: Toggle Developer Tools');
	await helpMenuAction?.run();
	assert.equal(toggles, 2);

	const openFolder = paletteActions.find(
		({ id }) => id === OpenFolderCommandId,
	);
	assert.equal(openFolder?.label, 'Open Folder...');
	await openFolder?.run();
	assert.equal(folderOpens, 1);
	const fileMenuActions = new MenuService(commands, contexts)
		.getMenuActions(MenuId.MenubarFileMenu)
		.flatMap(([, actions]) => actions);
	const openFolderFromMenu = fileMenuActions.find(
		({ id }) => id === OpenFolderCommandId,
	);
	assert.equal(openFolderFromMenu?.label, 'Open Folder...');
	await openFolderFromMenu?.run();
	assert.equal(folderOpens, 2);
});
