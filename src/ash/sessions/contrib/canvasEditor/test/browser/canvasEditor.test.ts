import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Event } from '../../../../../base/common/event.js';
import { createTestEditorServices } from '../../../../../workbench/test/common/testEditorServices.js';
import { IAssetService } from '../../../../../platform/assets/common/assetService.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ContextView } from '../../../../../base/browser/ui/contextview/contextview.js';
import { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import { IUserDataProfileService } from '../../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { UserDataProfileService } from '../../../../../workbench/services/userDataProfile/browser/userDataProfileService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../workbench/services/notification/test/common/testNotificationService.js';
import { CanvasWorkspaceId } from '../../../canvas/common/canvasKinds.js';
import { CanvasEditorMode } from '../../common/canvasEditorModes.js';
import { CanvasWorkingCopy } from '../../browser/canvasWorkingCopy.js';
import { registerCanvasSource } from '../../browser/canvasEditorCommands.js';
import { canvasCardOutput, canvasExportSource } from '../../browser/controller/canvasFileActions.js';
import { CanvasEditorWidget } from '../../browser/widget/canvasEditorWidget.js';
import '../../browser/canvasEditor.contribution.js';

test('A standalone canvas gains Ash export when its importer registers and keeps public snapshots disabled', () => {
	using services = createTestEditorServices();
	using contextView = new ContextView(document.body);
	using notifications = new TestNotificationService();
	using commands = new CommandService(services);
	const unexpected = async (): Promise<never> => { throw new Error('Unexpected service call'); };
	services.registerInstance(IUserDataProfileService, new UserDataProfileService());
	services.registerInstance(ICommandService, commands);
	services.registerInstance(INotificationService, notifications);
	services.registerInstance(IMenuService, services.createInstance(MenuService));
	services.registerInstance(IContextViewService, Object.assign(contextView, { _serviceBrand: undefined, container: document.body }));
	services.registerInstance(IContextMenuService, {
		_serviceBrand: undefined,
		contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None,
		showContextMenu: unexpected, hideContextMenu: () => { },
	});
	services.registerInstance(IFileDialogService, {
		_serviceBrand: undefined,
		pickFolderAndOpen: unexpected, pickWorkspaceAndOpen: unexpected, pickFileToSave: unexpected,
		showSaveConfirm: unexpected, showSaveDialog: unexpected, showOpenDialog: unexpected,
	});
	services.registerInstance(IDialogService, {
		_serviceBrand: undefined,
		onWillShowDialog: Event.None, onDidShowDialog: Event.None, info: unexpected,
		warn: unexpected, error: unexpected, confirm: unexpected, prompt: unexpected, input: unexpected, about: unexpected,
	});
	services.registerInstance(IAssetService, {
		_serviceBrand: undefined,
		getCatalog: unexpected, updateEntry: unexpected, createCollection: unexpected, deleteCollection: unexpected,
		importImage: unexpected, getVersion: unexpected, readVersion: unexpected,
	});

	using controller = services.createInstance(CanvasWorkingCopy, CanvasWorkspaceId.Whiteboard);
	assert.deepEqual(canvasExportSource(controller).formats.map(format => format.property?.value), ['svg']);
	registerCanvasSource(CanvasWorkspaceId.Whiteboard);
	assert.equal(canvasCardOutput(services, controller).snapshot, undefined);
	using editor = services.createInstance(CanvasEditorWidget, document, controller);
	editor.initialize();
	assert.equal(CommandsRegistry.hasCommand('sessions.design.mode.motion'), false);
	assert.equal(CommandsRegistry.hasCommand('sessions.design.mode.code'), false);
	assert.equal(CommandsRegistry.hasCommand('sessions.design.mode.draw'), true);
	editor.setMode(CanvasEditorMode.Motion);
	editor.setMode(CanvasEditorMode.Code);
	assert.equal(editor.hasProperties, true);
	assert.deepEqual(editor.propertySections, []);
	const formats = editor.properties.getExportSection().querySelectorAll('option');
	assert.deepEqual(Array.from(formats, option => option.value), ['svg', 'ash']);
});
