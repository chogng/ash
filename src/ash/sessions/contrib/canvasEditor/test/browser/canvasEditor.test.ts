import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Event } from '../../../../../base/common/event.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { createTestEditorServices } from '../../../../../workbench/test/common/testEditorServices.js';
import { IAssetService } from '../../../../../platform/assets/common/assetService.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import { IUserDataProfileService } from '../../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { UserDataProfileService } from '../../../../../workbench/services/userDataProfile/browser/userDataProfileService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../workbench/services/notification/test/common/testNotificationService.js';
import { CanvasWorkspaceId } from '../../../canvas/common/canvasKinds.js';
import { CanvasEditorMode } from '../../common/canvasEditorModes.js';
import { CanvasWorkingCopy } from '../../browser/workingCopy/canvasWorkingCopy.js';
import { registerCanvasSource } from '../../browser/canvasEditorCommands.js';
import { canvasCardOutput, canvasExportSource } from '../../browser/controller/canvasFileActions.js';
import { CanvasEditorWidget } from '../../browser/widget/canvasEditorWidget.js';
import '../../browser/canvasEditor.contribution.js';

test('A standalone canvas gains Ash export when its importer registers and keeps public snapshots disabled', () => {
	using services = createTestEditorServices();
	using contextView = new ContextViewService(document.body);
	using notifications = new TestNotificationService();
	using commands = new CommandService(services);
	const unexpected = async (): Promise<never> => { throw new Error('Unexpected service call'); };
	services.registerInstance(IUserDataProfileService, new UserDataProfileService());
	services.registerInstance(ICommandService, commands);
	services.registerInstance(INotificationService, notifications);
	services.registerInstance(IMenuService, services.createInstance(MenuService));
	services.registerInstance(IContextViewService, contextView);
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
	assert.equal(CommandsRegistry.hasCommand('sessions.design.mode.draw'), true);
	editor.setMode(CanvasEditorMode.Motion);
	assert.equal(editor.hasProperties, true);
	assert.deepEqual(editor.propertySections, []);
	controller.model.applyEdit([{ id: generateUuid(), kind: 'rectangle', x: 0, y: 0, width: 100, height: 60, rotation: 0, fill: '#808080', opacity: 1 }]);
	const section = editor.properties.getExportSection();
	const scrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
	Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value(): void { } });
	document.body.append(section);
	try {
		const trigger = section.querySelector<HTMLElement>('[role="combobox"][aria-label="Export format"]')!;
		trigger.click();
		const listbox = document.getElementById(trigger.getAttribute('aria-controls')!)!;
		assert.deepEqual(Array.from(listbox.querySelectorAll('[role="option"]'), option => option.textContent), ['SVG', 'Ash source file (.ash)']);
		trigger.click();
	} finally {
		section.remove();
		if (scrollTo) Object.defineProperty(HTMLElement.prototype, 'scrollTo', scrollTo);
		else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
	}
});
