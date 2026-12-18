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
import { ArtifactWorkspaceId } from '../../../artifact/common/artifactWorkspace.js';
import { CanvasEditorMode } from '../../common/config/canvasEditorConfiguration.js';
import { CanvasWorkingCopy } from '../../browser/canvasWorkingCopy.js';
import { createCanvasEditorContributionFactory } from '../../browser/canvasEditorExtensions.js';
import { CanvasEditorWidget } from '../../browser/widget/canvasEditorWidget.js';
import '../../browser/canvasEditor.contribution.js';

test('A standalone canvas offers SVG export without Code, Motion or Prototype contributions', () => {
	using services = createTestEditorServices();
	using contextView = new ContextView(document.body);
	using notifications = new TestNotificationService();
	using commands = new CommandService(services);
	const unexpected = async (): Promise<never> => { throw new Error('Unexpected service call'); };
	services.registerInstance(IUserDataProfileService, new UserDataProfileService());
	services.registerInstance(ICommandService, commands);
	services.registerInstance(INotificationService, notifications);
	services.registerInstance(IMenuService, services.createInstance(MenuService));
	services.registerInstance(IContextViewService, Object.assign(contextView, { container: document.body }));
	services.registerInstance(IContextMenuService, {
		contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None,
		showContextMenu: unexpected, hideContextMenu: () => { },
	});
	services.registerInstance(IFileDialogService, {
		pickFolderAndOpen: unexpected, pickWorkspaceAndOpen: unexpected, pickFileToSave: unexpected,
		showSaveConfirm: unexpected, showSaveDialog: unexpected, showOpenDialog: unexpected,
	});
	services.registerInstance(IDialogService, {
		onWillShowDialog: Event.None, onDidShowDialog: Event.None, showMessage: unexpected, info: unexpected,
		warn: unexpected, error: unexpected, confirm: unexpected, prompt: unexpected, input: unexpected, about: unexpected,
	});
	services.registerInstance(IAssetService, {
		getCatalog: unexpected, updateEntry: unexpected, createCollection: unexpected, deleteCollection: unexpected,
		importImage: unexpected, getVersion: unexpected, readVersion: unexpected,
	});

	using controller = services.createInstance(CanvasWorkingCopy, ArtifactWorkspaceId.Whiteboard);
	using editor = services.createInstance(CanvasEditorWidget, document, controller, createCanvasEditorContributionFactory(services));
	editor.initialize();
	assert.equal(CommandsRegistry.hasCommand('sessions.design.mode.motion'), false);
	assert.equal(CommandsRegistry.hasCommand('sessions.design.mode.code'), false);
	assert.equal(CommandsRegistry.hasCommand('sessions.design.mode.draw'), true);
	editor.setMode(CanvasEditorMode.Motion);
	editor.setMode(CanvasEditorMode.Code);
	assert.equal(editor.hasProperties, true);
	assert.deepEqual(editor.propertySections, []);
	const formats = editor.properties.getExportSection().querySelectorAll('option');
	assert.deepEqual(Array.from(formats, option => option.value), ['svg']);
});
