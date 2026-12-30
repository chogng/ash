import '../../../workbench/contrib/codeEditor/common/editorConfiguration.js';
import '../../../workbench/contrib/terminal/common/terminalConfiguration.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { resetNlsResolver, setNlsResolver } from '../../../nls.js';
import { ConfigurationTarget } from '../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../platform/registry/common/platform.js';
import { LocalizationConfiguration } from '../../../workbench/services/localization/common/locale.js';
import { SESSIONS_DIFF_HIGHLIGHT_WORDS, SESSIONS_DIFF_IGNORE_WHITESPACE } from '../../../workbench/services/sessions/common/editorConfiguration.js';
import { SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING, SESSIONS_DIFF_VIEW_MODE, SESSIONS_EDITOR_WORD_WRAP_SETTING } from '../../../workbench/services/editor/common/diffEditorOptionsService.js';
import { SessionsConfiguration } from '../../../workbench/services/sessions/common/configuration.js';
import { WorkbenchConfiguration } from '../../../workbench/common/configuration.js';
import { TestConfigurationFiles, TestConfigurationService as WorkbenchConfigurationService, testConfigurationService } from '../../../workbench/services/configuration/test/common/testServices.js';
import { productLanguagePackCatalogs } from '../../../workbench/services/localization/common/localizationCatalogs.js';

test('Sessions settings keep their values while their labels belong to the Sessions page', () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN');
	assert.ok(chinese);
	setNlsResolver((bundle, key, fallback) => chinese.bundles[bundle]?.[key] ?? fallback);
	try {
		const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		const inputLayout = registry.getConfiguration(SessionsConfiguration.chatInputLayout)?.setting;
		assert.ok(inputLayout?.valueType === 'select');
		assert.equal(inputLayout.title, 'Chat 输入框布局');
		assert.deepEqual(inputLayout?.options, [{ value: 'auto', label: '自动' }, { value: 'compact', label: '单行' }, { value: 'stacked', label: '分层' }]);
		assert.equal(chinese.bundles.ash?.['sessions.settings.title'], '设置');
		const motion = registry.getConfiguration(SessionsConfiguration.reduceMotion)?.setting;
		assert.ok(motion?.valueType === 'select');
		const settings = chinese.bundles['ash.settings']!;
		assert.equal(motion.title, settings['reduceMotion.title']);
		assert.equal(motion.description, '');
		assert.deepEqual(motion.options, [
			{ value: 'auto', label: settings['reduceMotion.auto'] },
			{ value: 'on', label: settings['reduceMotion.reduced'] },
			{ value: 'off', label: settings['reduceMotion.full'] },
		]);
		const diffView = registry.getConfiguration(SESSIONS_DIFF_VIEW_MODE)?.setting;
		assert.ok(diffView?.valueType === 'select');
		assert.equal(diffView.title, '差异视图');
		assert.deepEqual(diffView.options.map(option => option.label), ['自动', '行内', '并排']);
		for (const key of [SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING, SESSIONS_EDITOR_WORD_WRAP_SETTING]) {
			const wrap = registry.getConfiguration(key)?.setting;
			assert.ok(wrap?.valueType === 'select');
			assert.deepEqual(wrap.options.map(option => option.value), [false, true, 'inherit']);
		}
		const terminalLocation = registry.getConfiguration('terminal.integrated.defaultLocation')?.setting;
		assert.ok(terminalLocation?.valueType === 'select');
		assert.equal(terminalLocation.title, '终端默认位置');
		assert.deepEqual(terminalLocation.options, [{ value: 'view', label: '面板' }, { value: 'editor', label: '编辑器标签页' }]);
		for (const [key, label] of Object.entries({
			'sessions.settings.section.basics': '基础',
			'sessions.settings.section.assistant': '助手',
			'sessions.settings.desktopApp': '桌面应用',
			'sessions.settings.appearance': '外观',
			'sessions.settings.agents': '智能体',
			'sessions.settings.section.tools': '工具',
			'sessions.settings.computerUse': '电脑操控',
			'sessions.settings.section.coding': '编码',
			'sessions.settings.hooks': '钩子',
			'sessions.settings.browser': '浏览器',
			'windowMode.code': 'Code',
			'sessions.settings.environment': '环境',
		})) {
			assert.equal(chinese.bundles.ash?.[key], label);
		}
	} finally {
		resetNlsResolver();
	}
});

test('Agent Window uses a fixed sidebar layout', () => {
	const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
	assert.ok(!registry.getConfiguration('sessions.activityBar.location'));
});

test('Agent Window profile preferences survive a workspace switch during both save and reset', async () => {
	const { ConfigurationService } = await import('../../services/configuration/browser/configurationService.js');
	const SessionsConfigurationService = testConfigurationService(ConfigurationService);
	using sessions = new SessionsConfigurationService();
	await sessions.initialize(sessions.fileService);
	const preferences = [
		[SessionsConfiguration.detailsPosition, 'left'],
		[SessionsConfiguration.layoutScope, 'chat-shared'],
		[LocalizationConfiguration.locale, 'zh-CN'],
		[SessionsConfiguration.showSessionActivityBar, true],
		[SessionsConfiguration.sessionActivityBarFixedColumn, true],
		[SESSIONS_DIFF_VIEW_MODE, 'inline'],
		[SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING, true],
		[SESSIONS_DIFF_IGNORE_WHITESPACE, false],
		[SESSIONS_DIFF_HIGHLIGHT_WORDS, false],
		['terminal.integrated.cursorBlinking', true],
	] as const;
	for (const [key, value] of preferences) {
		const save = sessions.updateValue(key, value);
		sessions.updateWorkspace({ id: 'save-' + key });
		await save;
		assert.equal(sessions.inspect(key).userLocalValue, value, key);
		const reset = sessions.updateValue(key, undefined);
		sessions.updateWorkspace({ id: 'reset-' + key });
		await reset;
		assert.equal(sessions.inspect(key).userLocalValue, undefined, key);
	}
});

test('Agent Window saves concurrent profile edits in order without losing a later reset', async () => {
	const { ConfigurationService } = await import('../../services/configuration/browser/configurationService.js');
	const SessionsConfigurationService = testConfigurationService(ConfigurationService);
	using sessions = new SessionsConfigurationService();
	await sessions.initialize(sessions.fileService);
	await Promise.all([
		sessions.updateValue(SessionsConfiguration.detailsPosition, 'left', ConfigurationTarget.USER_LOCAL),
		sessions.updateValue(SessionsConfiguration.backgroundColor, 'cool', ConfigurationTarget.USER_LOCAL),
		sessions.updateValue(SessionsConfiguration.reduceMotion, 'on'),
		sessions.updateValue(SessionsConfiguration.reduceMotion, undefined),
	]);
	assert.deepEqual(JSON.parse((await sessions.read()).source), {
		[SessionsConfiguration.detailsPosition]: 'left',
		[SessionsConfiguration.backgroundColor]: 'cool',
	});
});

test('Agent Window motion preferences stay independent of IDE preferences', async () => {
	const { ConfigurationService } = await import('../../services/configuration/browser/configurationService.js');
	const SessionsConfigurationService = testConfigurationService(ConfigurationService);
	using files = new TestConfigurationFiles();
	using sessions = new SessionsConfigurationService({ files });
	using workbench = new WorkbenchConfigurationService({ files });
	await workbench.updateValue('workbench.reduceMotion', 'off');
	await sessions.reloadConfiguration();
	assert.equal(sessions.getValue('workbench.reduceMotion'), 'auto');
	await sessions.updateValue(SessionsConfiguration.reduceMotion, 'on');
	assert.equal(sessions.getValue('workbench.reduceMotion'), 'on');
	await workbench.reloadConfiguration();
	assert.equal(workbench.getValue('workbench.reduceMotion'), 'off');
	await sessions.updateValue(SessionsConfiguration.reduceMotion, undefined);
	assert.equal(sessions.getValue('workbench.reduceMotion'), 'auto');
});

test('Agents Window editor preferences are independent of workbench settings', async () => {
	const { ConfigurationService } = await import('../../services/configuration/browser/configurationService.js');
	const SessionsConfigurationService = testConfigurationService(ConfigurationService);
	using sessions = new SessionsConfigurationService();
	using workbench = new WorkbenchConfigurationService();
	assert.equal(sessions.getValue('diffEditor.experimental.reviewPreview'), true);
	assert.equal(workbench.getValue('diffEditor.experimental.reviewPreview'), false);
	await sessions.updateValue('diffEditor.experimental.reviewPreview', false);
	assert.equal(sessions.getValue('diffEditor.experimental.reviewPreview'), false);
	for (const configuration of [sessions, workbench]) {
		await configuration.updateValue('diffEditor.renderSideBySide', true);
		await configuration.updateValue('diffEditor.wordWrap', 'on');
		await configuration.updateValue('editor.wordWrap', 'on');
		await configuration.updateValue('diffEditor.useInlineViewWhenSpaceIsLimited', false);
	}
	assert.equal(sessions.getValue('diffEditor.renderSideBySide'), true);
	assert.equal(sessions.getValue(SESSIONS_DIFF_VIEW_MODE), 'automatic');
	assert.equal(sessions.getValue('diffEditor.useInlineViewWhenSpaceIsLimited'), true);
	assert.equal(sessions.getValue('diffEditor.wordWrap'), 'off');
	assert.equal(sessions.getValue('editor.wordWrap'), 'off');
	for (const [key, override] of [['diffEditor.ignoreTrimWhitespace', SESSIONS_DIFF_IGNORE_WHITESPACE], ['diffEditor.showInlineChanges', SESSIONS_DIFF_HIGHLIGHT_WORDS]]) {
		await sessions.updateValue(key, false);
		assert.equal(sessions.getValue(key), false);
		await sessions.updateValue(override, true);
		assert.equal(sessions.getValue(key, { overrideIdentifier: 'typescript' }), true);
		assert.equal(sessions.getValue(key), true);
	}
	const changes: string[] = [];
	using listener = sessions.onDidChangeConfiguration(event => {
		for (const key of ['diffEditor.renderSideBySide', 'diffEditor.wordWrap', 'editor.wordWrap']) {
			if (event.affectsConfiguration(key, { overrideIdentifier: 'typescript' })) changes.push(key);
		}
	});
	for (const configuration of [sessions, workbench]) {
		await configuration.updateValue(SESSIONS_DIFF_VIEW_MODE, 'inline');
		await configuration.updateValue(SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING, true);
		await configuration.updateValue(SESSIONS_EDITOR_WORD_WRAP_SETTING, true);
	}
	assert.deepEqual(changes, ['diffEditor.renderSideBySide', 'diffEditor.wordWrap', 'editor.wordWrap']);
	assert.equal(sessions.getValue('diffEditor.renderSideBySide'), false);
	assert.equal(sessions.getValue('diffEditor.wordWrap'), 'on');
	assert.equal(sessions.getValue('editor.wordWrap'), 'on');
	assert.equal(workbench.getValue('diffEditor.renderSideBySide'), true);
	assert.equal(workbench.getValue('diffEditor.wordWrap'), 'on');
	await sessions.updateValue(SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING, false);
	assert.equal(sessions.getValue('diffEditor.wordWrap'), 'off');
	assert.equal(sessions.getValue('editor.wordWrap'), 'on');
	assert.equal(workbench.getValue('diffEditor.wordWrap'), 'on');
	await sessions.updateValue(SESSIONS_DIFF_VIEW_MODE, 'automatic');
	assert.equal(sessions.getValue('diffEditor.renderSideBySide'), true);
});

test('Agent Window and the IDE share the terminal default location and other terminal settings', async () => {
	const { ConfigurationService } = await import('../../services/configuration/browser/configurationService.js');
	const SessionsConfigurationService = testConfigurationService(ConfigurationService);
	using files = new TestConfigurationFiles();
	using sessions = new SessionsConfigurationService({ files });
	using workbench = new WorkbenchConfigurationService({ files });
	const location = 'terminal.integrated.defaultLocation';
	const defaultProfile = 'terminal.integrated.defaultProfile.osx';
	const fontSize = 'terminal.integrated.fontSize';
	assert.equal(sessions.getValue(location), 'view');
	await sessions.updateValue(location, 'editor');
	await workbench.reloadConfiguration();
	assert.equal(workbench.getValue(location), 'editor');
	await workbench.updateValue(defaultProfile, 'IDE profile');
	await workbench.updateValue(fontSize, 21);
	const saved = await workbench.read();
	await workbench.write(JSON.stringify({
		...JSON.parse(saved.source),
		'sessions.terminal.fontSize': 17,
	}), saved.revision);
	await sessions.reloadConfiguration();
	assert.equal(sessions.getValue(location), 'editor');
	assert.equal(sessions.inspect(location).userLocalValue, 'editor');
	assert.equal(sessions.getValue(defaultProfile), 'IDE profile');
	assert.equal(sessions.getValue<{ fontSize: number; }>('terminal.integrated').fontSize, 21);
	assert.equal(sessions.inspect(fontSize).userLocalValue, 21);
	assert.deepEqual(JSON.parse((await sessions.read()).source), {
		[location]: 'editor',
		[defaultProfile]: 'IDE profile',
		[fontSize]: 21,
		'sessions.terminal.fontSize': 17,
	});
	await workbench.updateValue(location, 'view');
	await sessions.reloadConfiguration();
	assert.equal(sessions.getValue(location), 'view');
});

test('Chat input layout defaults to automatic and preserves explicit layout preferences', async () => {
	using files = new TestConfigurationFiles();
	using configuration = new WorkbenchConfigurationService({ files });
	const key = SessionsConfiguration.chatInputLayout;
	assert.equal(configuration.getValue(key), 'auto');
	await configuration.updateValue(key, 'compact');
	using reopened = new WorkbenchConfigurationService({ files });
	await reopened.reloadConfiguration();
	assert.equal(reopened.getValue(key), 'compact');
	await assert.rejects(configuration.updateValue(key, 'wide'), /Choose Automatic, Single line or Stacked/);
	assert.equal(configuration.getValue(key), 'compact');
	await configuration.updateValue(key, 'stacked');
	await reopened.reloadConfiguration();
	assert.equal(reopened.getValue(key), 'stacked');
	await configuration.updateValue(key, undefined);
	await reopened.reloadConfiguration();
	assert.equal(reopened.getValue(key), 'auto');
});
