import '../../../../../editor/test/browser/testEditorDom.js';
import '../../../../../workbench/contrib/codeEditor/common/editorConfiguration.js';
import '../../../changes/browser/changes.contribution.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { MenuId, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { SET_DIFF_VIEW_MODE_AUTOMATIC, SET_DIFF_VIEW_MODE_INLINE, SET_DIFF_VIEW_MODE_SIDE_BY_SIDE, TOGGLE_DIFF_SIDE_BY_SIDE } from '../../../../../workbench/browser/parts/editor/diffEditorCommands.js';
import { IDiffEditorCommandsService } from '../../../../../workbench/browser/parts/editor/diffEditorCommandsService.js';
import { IEditorPart } from '../../../../../workbench/browser/parts/editor/editorPart.js';
import { emptyEditorGroupsService } from '../../../../../workbench/test/common/testWorkbenchContextKeys.js';
import { IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { registerChangesEditorTitleActions } from '../../../changes/browser/changesActions.js';
import { ActiveEditorContext, SessionsCodeEditorContext } from '../../../../../workbench/common/contextkeys.js';
import { DIFF_EDITOR_ID } from '../../../../../workbench/common/editor/diffEditorInput.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import { testConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { emptyEditorServiceState } from '../../../../../workbench/test/common/testEditorService.js';
import { IDiffEditorOptionsService, SESSIONS_DIFF_VIEW_MODE, SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING } from '../../../../../workbench/services/editor/common/diffEditorOptionsService.js';
import { ConfigurationService } from '../../../../services/configuration/browser/configurationService.js';
import { SessionChangesEditor } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditor.js';
import '../../browser/diffEditor.sessions.contribution.js';

test('Changes can set the shared diff view without a mounted diff and the single-file toggle restores Automatic', async () => {
	using configuration = new (testConfigurationService(ConfigurationService))();
	const registrations = new ServiceCollection();
	for (const service of [IDiffEditorCommandsService, IDiffEditorOptionsService]) {
		const registration = getSingletonServiceDescriptors().find(([id]) => id === service);
		assert.ok(registration);
		registrations.set(...registration);
	}
	using services = new InstantiationService(registrations);
	using contexts = new ContextKeyService();
	using commands = new CommandService(services);
	const menuService = new MenuService(commands, contexts);
	const activeEditor = ActiveEditorContext.bindTo(contexts);
	const changesGroupId = 2;
	let paneId = 'test.codeEditor';
	services.registerInstance(IEditorPart, {
		get activePane() { return { id: paneId, getControl: () => undefined }; },
		activateGroup(id: number) {
			assert.equal(id, changesGroupId);
			paneId = SessionChangesEditor.ID;
		},
	} as unknown as IEditorPart);
	services.registerInstance(IEditorGroupsService, { ...emptyEditorGroupsService, activateGroup: services.get(IEditorPart).activateGroup });
	services.registerInstance(IEditorService, {
		...emptyEditorServiceState,
		openEditor: async () => undefined,
		focusActiveEditor: () => { },
	});
	services.registerInstance(IConfigurationService, configuration);

	using titleActions = registerChangesEditorTitleActions(services.get(IEditorPart));
	const diffView = (menu = MenuId.EditorTitle) => menuService.getMenuActions(menu, contexts, { arg: { groupId: changesGroupId } })
		.flatMap(([, actions]) => actions)
		.find((action): action is SubmenuItemAction => action instanceof SubmenuItemAction && action.item.submenu === MenuId.DiffEditorViewSubmenu);
	activeEditor.set(paneId);
	assert.equal(diffView(), undefined);
	activeEditor.set(SessionChangesEditor.ID);
	assert.ok(diffView());
	SessionsCodeEditorContext.bindTo(contexts).set(true);
	assert.equal(diffView(), undefined);
	const actions = diffView(Menus.SessionsEditorTitle)?.actions;
	assert.ok(actions);
	assert.deepEqual(actions.map(action => [action.id, action.enabled]), [
		[SET_DIFF_VIEW_MODE_INLINE, true],
		[SET_DIFF_VIEW_MODE_SIDE_BY_SIDE, true],
		[SET_DIFF_VIEW_MODE_AUTOMATIC, true],
	]);
	const options = services.get(IDiffEditorOptionsService);
	await configuration.updateValue(SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING, true);
	assert.equal(options.diffEditorWordWrap.get(), 'on');
	await commands.executeCommand('ash.sessions.changes.toggleWordWrap');
	assert.equal(options.diffEditorWordWrap.get(), 'off');
	await options.setEditorWordWrap('on');
	assert.equal(configuration.getValue('editor.wordWrap'), 'on');
	await configuration.updateValue('diffEditor.wordWrap', 'on');
	await options.setDiffEditorWordWrap('inherit');
	assert.equal(configuration.getValue('diffEditor.wordWrap'), 'on');
	await commands.executeCommand('ash.sessions.changes.toggleWordWrap');
	assert.equal(options.diffEditorWordWrap.get(), 'off');
	await configuration.updateValue('editor.wordWrap', 'bounded');
	await options.setEditorWordWrap('inherit');
	assert.equal(options.editorWordWrap.get(), 'inherit');
	assert.equal(configuration.getValue('editor.wordWrap'), 'bounded');
	await commands.executeCommand('workbench.action.agentSessions.toggleEditorWordWrap');
	assert.equal(configuration.getValue('editor.wordWrap'), 'off');

	await actions[1].run();
	assert.equal(paneId, SessionChangesEditor.ID);
	assert.equal(configuration.getValue(SESSIONS_DIFF_VIEW_MODE), 'sideBySide');
	await commands.executeCommand(TOGGLE_DIFF_SIDE_BY_SIDE);
	assert.equal(configuration.getValue(SESSIONS_DIFF_VIEW_MODE), 'inline');

	paneId = DIFF_EDITOR_ID;
	await commands.executeCommand(TOGGLE_DIFF_SIDE_BY_SIDE);
	assert.equal(configuration.getValue(SESSIONS_DIFF_VIEW_MODE), 'automatic');
	assert.equal(configuration.getValue('diffEditor.useInlineViewWhenSpaceIsLimited'), true);
	await commands.executeCommand(TOGGLE_DIFF_SIDE_BY_SIDE);
	assert.equal(configuration.getValue(SESSIONS_DIFF_VIEW_MODE), 'inline');
	await commands.executeCommand(TOGGLE_DIFF_SIDE_BY_SIDE);
	assert.equal(configuration.getValue(SESSIONS_DIFF_VIEW_MODE), 'automatic');
});
