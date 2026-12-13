import '../../../workbench/contrib/codeEditor/common/editorConfiguration.js';
import '../../../workbench/contrib/terminal/common/terminalConfiguration.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { resetNlsResolver, setNlsResolver } from '../../../nls.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../platform/registry/common/platform.js';
import { SESSIONS_DIFF_VIEW_MODE, SESSIONS_DIFF_WORD_WRAP, SESSIONS_EDITOR_WORD_WRAP } from '../../services/configuration/common/editorConfiguration.js';
import { SessionsConfiguration } from '../../common/configuration.js';
import { ActivityBarPosition, WorkbenchConfiguration } from '../../../workbench/common/configuration.js';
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
		assert.deepEqual(inputLayout?.options, [{ value: 'compact', label: '单行' }, { value: 'stacked', label: '分层' }]);
		assert.equal(chinese.bundles.ash?.['sessions.settings.title'], '设置');
		const motion = registry.getConfiguration(SessionsConfiguration.reduceMotion)?.setting;
		assert.ok(motion?.valueType === 'select');
		assert.equal(motion.description, '减少不必要的动画效果。');
		assert.deepEqual(motion.options.map(option => option.label), ['系统', '开启', '关闭']);
		const diffView = registry.getConfiguration(SESSIONS_DIFF_VIEW_MODE)?.setting;
		assert.ok(diffView?.valueType === 'select');
		assert.equal(diffView.title, '差异视图');
		assert.deepEqual(diffView.options.map(option => option.label), ['自动', '行内', '并排']);
		for (const key of [SESSIONS_DIFF_WORD_WRAP, SESSIONS_EDITOR_WORD_WRAP]) {
			assert.equal(registry.getConfiguration(key)?.setting?.valueType, 'boolean');
		}
		const terminalLocation = registry.getConfiguration('terminal.integrated.defaultLocation')?.setting;
		assert.ok(terminalLocation?.valueType === 'select');
		assert.equal(terminalLocation.title, '终端默认位置');
		assert.deepEqual(terminalLocation.options, [{ value: 'view', label: '面板' }, { value: 'editor', label: '编辑器标签页' }]);
		for (const [key, label] of Object.entries({
			'sessions.settings.section.basics': '基础',
			'sessions.settings.section.assistant': '助手',
			'sessions.settings.general': '通用',
			'sessions.settings.account': '账号',
			'sessions.settings.appearance': '外观',
			'sessions.settings.agents': '智能体',
			'sessions.settings.section.tools': '工具',
			'sessions.settings.computerUse': '电脑操控',
			'sessions.settings.section.coding': '编码',
			'sessions.settings.hooks': '钩子',
			'sessions.settings.browser': '浏览器',
			'sessions.settings.codeIntelligence': '代码智能',
			'sessions.settings.environment': '环境',
		})) {
			assert.equal(chinese.bundles.ash?.[key], label);
		}
	} finally {
		resetNlsResolver();
	}
});

test('Navigation Dock setting offers three localized positions', () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN');
	assert.ok(chinese);
	setNlsResolver((bundle, key, fallback) => chinese.bundles[bundle]?.[key] ?? fallback);
	try {
		const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		const dock = registry.getConfiguration(SessionsConfiguration.activityBarLocation)!;
		assert.throws(() => dock.parse('bottom'), TypeError);
		const setting = dock.setting;
		assert.ok(setting?.valueType === 'select');
		assert.equal(setting.title, '侧边导航坞');
		assert.equal(setting.description, '浮动时，导航坞在空间充足时显示在窗口外，否则贴在窗口内侧左边。');
		assert.deepEqual(setting.options, [
			{ value: 'auto', label: '浮动' },
			{ value: 'default', label: '侧边' },
			{ value: 'top', label: '顶部' },
		]);
	} finally {
		resetNlsResolver();
	}
});

test('Navigation Dock persists three positions and maps retired Sessions values', async () => {
	const configuration = new WorkbenchConfigurationService();
	try {
		assert.equal(configuration.getValue(SessionsConfiguration.activityBarLocation), 'auto');
		await configuration.updateValue(WorkbenchConfiguration.activityBarLocation, ActivityBarPosition.TOP);
		for (const location of [ActivityBarPosition.DEFAULT, ActivityBarPosition.TOP, 'auto'] as const) {
			await configuration.updateValue(SessionsConfiguration.activityBarLocation, location);
			assert.equal(configuration.getValue(SessionsConfiguration.activityBarLocation), location);
			assert.equal(JSON.parse((await configuration.read()).source)[SessionsConfiguration.activityBarLocation], location === 'auto' ? undefined : location);
		}
		assert.deepEqual(JSON.parse((await configuration.read()).source), {
			[WorkbenchConfiguration.activityBarLocation]: 'top',
		});
		for (const [previous, current] of [['left', ActivityBarPosition.DEFAULT], ['right', ActivityBarPosition.DEFAULT], ['windowEdge', 'auto'], ['hidden', 'auto']] as const) {
			const saved = await configuration.read();
			await configuration.write(JSON.stringify({
				[WorkbenchConfiguration.activityBarLocation]: 'hidden',
				[SessionsConfiguration.activityBarLocation]: previous,
			}), saved.revision);
			assert.equal(configuration.getValue(WorkbenchConfiguration.activityBarLocation), ActivityBarPosition.HIDDEN);
			assert.equal(configuration.getValue(SessionsConfiguration.activityBarLocation), current);
		}
	} finally {
		configuration.dispose();
	}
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
	const changes: string[] = [];
	using listener = sessions.onDidChangeConfiguration(event => {
		for (const key of ['diffEditor.renderSideBySide', 'diffEditor.wordWrap', 'editor.wordWrap']) {
			if (event.affectsConfiguration(key, { overrideIdentifier: 'typescript' })) changes.push(key);
		}
	});
	for (const configuration of [sessions, workbench]) {
		await configuration.updateValue(SESSIONS_DIFF_VIEW_MODE, 'inline');
		await configuration.updateValue(SESSIONS_DIFF_WORD_WRAP, true);
		await configuration.updateValue(SESSIONS_EDITOR_WORD_WRAP, true);
	}
	assert.deepEqual(changes, ['diffEditor.renderSideBySide', 'diffEditor.wordWrap', 'editor.wordWrap']);
	assert.equal(sessions.getValue('diffEditor.renderSideBySide'), false);
	assert.equal(sessions.getValue('diffEditor.wordWrap'), 'on');
	assert.equal(sessions.getValue('editor.wordWrap'), 'on');
	assert.equal(workbench.getValue('diffEditor.renderSideBySide'), true);
	assert.equal(workbench.getValue('diffEditor.wordWrap'), 'on');
	await sessions.updateValue(SESSIONS_DIFF_WORD_WRAP, false);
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

test('Chat input layout defaults to stacked, persists in the profile and rejects invalid values', async () => {
	using files = new TestConfigurationFiles();
	using configuration = new WorkbenchConfigurationService({ files });
	const key = SessionsConfiguration.chatInputLayout;
	assert.equal(configuration.getValue(key), 'stacked');
	await configuration.updateValue(key, 'compact');
	using reopened = new WorkbenchConfigurationService({ files });
	await reopened.reloadConfiguration();
	assert.equal(reopened.getValue(key), 'compact');
	await assert.rejects(configuration.updateValue(key, 'wide'), /Choose Single line or Stacked/);
	assert.equal(configuration.getValue(key), 'compact');
	await configuration.updateValue(key, undefined);
	await reopened.reloadConfiguration();
	assert.equal(reopened.getValue(key), 'stacked');
});
