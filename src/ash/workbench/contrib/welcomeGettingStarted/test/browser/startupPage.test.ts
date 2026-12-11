import { emptyEditorServiceState } from '../../../../test/common/testEditorService.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { formatNlsMessage, resetNlsResolver, setNlsResolver } from '../../../../../nls.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { StorageScope, type IStorageService } from '../../../../../platform/storage/common/storage.js';
import { TestWorkspaceService } from '../../../../services/configuration/test/common/testServices.js';
import type { EditorOpenOptions, IEditorService } from '../../../../services/editor/common/editorService.js';
import { productLanguagePackCatalogs } from '../../../../services/localization/common/localizationCatalogs.js';
import { AgentSessionsWelcomeInput } from '../../../welcomeAgentSessions/browser/agentSessionsWelcomeInput.js';
import { isGettingStartedInput } from '../../browser/gettingStartedInput.js';
import { StartupEditorConfigurationKey, StartupPageRunnerContribution } from '../../browser/startupPage.js';
import '../../browser/gettingStarted.contribution.js';

const emptyStorage = { get: () => undefined } as unknown as IStorageService;

test('Startup editor setting opens Welcome only when the selected workspace permits it', async () => {
	using configuration = new InMemoryConfigurationService();
	const setting = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfiguration(StartupEditorConfigurationKey);
	assert.equal(setting?.defaultValue, 'agentSessionsWelcomePage');
	await configuration.updateValue(StartupEditorConfigurationKey, 'welcomePage');
	assert.deepEqual(setting?.setting?.valueType, 'select');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	try {
		setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
		assert.equal(setting?.setting?.title, '启动时的编辑器');
		assert.equal(setting?.setting?.options?.[3]?.label, '仅空工作台显示欢迎页');
	} finally {
		resetNlsResolver();
	}
	const opened: IResourceEditorInput[] = [];
	const editor = {
		...emptyEditorServiceState,
		onDidActiveEditorChange: Event.None,
		onDidVisibleEditorsChange: Event.None,
		get activeEditor() { return opened.at(-1); },
		get visibleEditors() { return opened; },
		async openEditor(input: IResourceEditorInput, options?: EditorOpenOptions) {
			assert.equal(options?.onlyWhenEmpty, true);
			if (opened.length === 0) opened.push(input);
		},
		focusActiveEditor() { },
	} satisfies IEditorService;
	using workspace = new TestWorkspaceService({ id: 'empty', folders: [] });
	using runner = new StartupPageRunnerContribution(configuration, editor, workspace, emptyStorage);
	await runner.onWorkspaceRestored();
	assert.equal(opened.length, 1);
	assert.equal(isGettingStartedInput(opened[0]!), true);
	await runner.onWorkspaceRestored();
	assert.equal(opened.length, 1);

	opened.length = 0;
	workspace.updateWorkspace({ id: 'folder', folders: [{ id: 'folder', uri: URI.file('/folder'), name: 'folder', index: 0 }] });
	await runner.onWorkspaceRestored();
	assert.equal(opened.length, 1);
	assert.equal(isGettingStartedInput(opened[0]!), true);

	opened.length = 0;
	await configuration.updateValue(StartupEditorConfigurationKey, 'none');
	await runner.onWorkspaceRestored();
	assert.equal(opened.length, 0);

	await configuration.updateValue(StartupEditorConfigurationKey, 'welcomePageInEmptyWorkbench');
	workspace.updateWorkspace({ id: 'folder', folders: [{ id: 'folder', uri: URI.file('/folder'), name: 'folder', index: 0 }] });
	await runner.onWorkspaceRestored();
	assert.equal(opened.length, 0);
	await configuration.updateValue(StartupEditorConfigurationKey, 'welcomePage');
	await runner.onWorkspaceRestored();
	assert.equal(opened.length, 1);
	opened.length = 0;
	await configuration.updateValue(StartupEditorConfigurationKey, 'welcomePageInEmptyWorkbench');
	workspace.updateWorkspace({ id: 'empty-again', folders: [] });
	await runner.onWorkspaceRestored();
	assert.equal(opened.length, 1);
});

test('Welcome waits for restored editors and accepts only implemented startup modes', async () => {
	using configuration = new InMemoryConfigurationService();
	await assert.rejects(configuration.updateValue(StartupEditorConfigurationKey, 'readme'), /Unknown startup editor/);
	const opened: IResourceEditorInput[] = [{ resource: URI.file('/restored.txt') }];
	const editor = {
		...emptyEditorServiceState,
		onDidActiveEditorChange: Event.None,
		onDidVisibleEditorsChange: Event.None,
		get activeEditor() { return opened.at(-1); },
		get visibleEditors() { return opened; },
		async openEditor(input: IResourceEditorInput, options?: EditorOpenOptions) {
			assert.equal(options?.onlyWhenEmpty, true);
			if (opened.length === 0) opened.push(input);
		},
		focusActiveEditor() { },
	} satisfies IEditorService;
	using workspace = new TestWorkspaceService({ id: 'folder', folders: [{ id: 'folder', uri: URI.file('/folder'), name: 'folder', index: 0 }] });
	using runner = new StartupPageRunnerContribution(configuration, editor, workspace, emptyStorage);
	await runner.onWorkspaceRestored();
	assert.equal(opened.length, 1);
	assert.equal(isGettingStartedInput(opened[0]!), false);
});

test('A workspace draft handoff opens Agent Welcome once even when the normal startup page is disabled', async () => {
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(StartupEditorConfigurationKey, 'none');
	const folder = URI.file('/target');
	using workspace = new TestWorkspaceService({ id: 'folder', folders: [{ id: 'folder', uri: folder, name: 'target', index: 0 }] });
	const opened: IResourceEditorInput[] = [{ resource: URI.file('/restored.txt') }];
	const editor: IEditorService = {
		...emptyEditorServiceState,
		onDidActiveEditorChange: Event.None,
		onDidVisibleEditorsChange: Event.None,
		get activeEditor() { return opened.at(-1); },
		get visibleEditors() { return opened; },
		async openEditor(input, options) {
			assert.equal(options?.onlyWhenEmpty, undefined);
			opened.push(input);
		},
		focusActiveEditor() { },
	};
	const storage = {
		get(key: string, scope: StorageScope) {
			assert.equal(scope, StorageScope.APPLICATION);
			return key === `chat.welcomeViewPrefill:${folder.toString()}` ? 'pending handoff' : undefined;
		},
	} as unknown as IStorageService;
	using runner = new StartupPageRunnerContribution(configuration, editor, workspace, storage);
	await runner.onWorkspaceRestored();
	assert.equal(opened.length, 2);
	assert.ok(opened.at(-1) instanceof AgentSessionsWelcomeInput);
});
