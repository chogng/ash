import { ITelemetryService } from '../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../platform/telemetry/common/telemetryUtils.js';
import { IHostColorSchemeService } from '../../services/themes/common/hostColorSchemeService.js';
import { BrowserHostColorSchemeService } from '../../services/themes/browser/browserHostColorSchemeService.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { ILanguageService } from '../../../editor/common/languages/language.js';
import { LanguageService } from '../../../editor/common/services/languageService.js';
import { Disposable, DisposableTracker, installDisposableTracker, toDisposable } from '../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { createColorTheme, highContrastDarkColorTheme } from '../../../platform/theme/common/colorTheme.js';
import { ColorScheme } from '../../../platform/theme/common/theme.js';
import { WorkbenchConfiguration } from '../../common/configuration.js';
import { WorkbenchThemesRegistry } from '../../common/theme.js';
import { TestConfigurationService as WorkbenchConfigurationService } from '../../services/configuration/test/common/testServices.js';
import { WorkbenchThemeService } from '../../services/themes/browser/workbenchThemeService.js';

class ThemeWindow extends Disposable {
	public readonly browser = new JSDOM('<!doctype html><body><main></main></body>');
	public readonly root = this.browser.window.document.querySelector('main')!;
	public readonly systemTheme = new TestMediaQueryList(false);
	public readonly configuration = this._register(new WorkbenchConfigurationService());
	public readonly services = this._register(new InstantiationService());
	public readonly themes: WorkbenchThemeService;

	get styles(): CSSStyleDeclaration {
		return this.browser.window.getComputedStyle(this.browser.window.document.documentElement);
	}

	constructor() {
		super();
		this._register(toDisposable(() => this.browser.window.close()));
		Object.defineProperty(this.browser.window, 'matchMedia', {
			value: (query: string) => {
				return query === '(prefers-color-scheme: dark)' ? this.systemTheme : { matches: false, addEventListener() { }, removeEventListener() { } };
			}
		});
		this.services.registerInstance(IConfigurationService, this.configuration);
		this.services.registerInstance(ITelemetryService, NullTelemetryService);
		this.services.registerInstance(ILanguageService, this._register(new LanguageService()));
		this.services.registerInstance(IHostColorSchemeService, this._register(new BrowserHostColorSchemeService(this.browser.window as unknown as Window)));
		this.themes = this._register(this.services.createInstance(WorkbenchThemeService, this.root));
		this.themes.initialize();
	}
}

test('Activity Bar badge theme colors respect profile and theme-specific overrides and reset independently', async () => {
	using window = new ThemeWindow();
	const { configuration } = window;
	const read = (): string[] => ['background', 'foreground'].map(part => window.styles.getPropertyValue(`--ash-activityBarBadge-${part}`));
	const defaults = read();
	await configuration.updateValue(WorkbenchConfiguration.colorCustomizations, {
		'badge.background': '#111111',
		'badge.foreground': '#222222',
		'activityBarBadge.background': '#123456',
		'activityBarBadge.foreground': '#fedcba',
		'[Ash Dark]': { 'activityBarBadge.background': '#654321' },
	});
	assert.deepEqual(read(), ['#123456', '#fedcba']);
	await configuration.updateValue(WorkbenchConfiguration.colorTheme, 'ash-dark');
	assert.deepEqual(read(), ['#654321', '#fedcba']);
	await configuration.updateValue(WorkbenchConfiguration.colorTheme, 'ash-light');
	assert.deepEqual(read(), ['#123456', '#fedcba']);
	await configuration.updateValue(WorkbenchConfiguration.colorCustomizations, { 'badge.background': '#111111', 'badge.foreground': '#222222' });
	assert.deepEqual(read(), defaults);
});

test('system theme follows the OS while explicit themes remain stable', async () => {
	using window = new ThemeWindow();
	const { configuration, themes, systemTheme, root } = window;
	assert.equal(themes.getColorTheme().id, 'ash-light');
	systemTheme.setMatches(true);
	assert.equal(root.getAttribute('data-color-theme'), 'ash-dark');
	await configuration.updateValue(WorkbenchConfiguration.colorTheme, 'ash-light');
	systemTheme.setMatches(false);
	systemTheme.setMatches(true);
	assert.equal(root.getAttribute('data-color-theme'), 'ash-light');
	await configuration.updateValue(WorkbenchConfiguration.colorTheme, 'system');
	assert.equal(root.getAttribute('data-color-theme'), 'ash-dark');
});

test('workbench colors follow theme changes and keep editor group borders visible in high contrast', async () => {
	using window = new ThemeWindow();
	const { configuration } = window;
	const colors = () => ({
		workbench: window.styles.getPropertyValue('--ash-workbench-background'),
		tab: window.styles.getPropertyValue('--ash-editor-tabBackground'),
		titleBar: window.styles.getPropertyValue('--ash-titleBar-background'),
		sideBar: window.styles.getPropertyValue('--ash-sideBar-background'),
		groupBorder: window.styles.getPropertyValue('--ash-editorGroup-border'),
	});
	assert.deepEqual(colors(), {
		workbench: '#ffffff', tab: '#eeeeee', titleBar: '#ffffff',
		sideBar: '#f8f8f8', groupBorder: '#e5e5e5',
	});
	await configuration.updateValue(WorkbenchConfiguration.colorTheme, 'ash-dark');
	assert.deepEqual(colors(), {
		workbench: '#1e1e1e', tab: '#252526', titleBar: '#1e1e1e',
		sideBar: '#252526', groupBorder: '#2b2b2b',
	});
	await configuration.updateValue(WorkbenchConfiguration.colorTheme, highContrastDarkColorTheme.id);
	assert.equal(colors().groupBorder, '#ffffff');
});

test('remote status item hover follows the status item foreground override', () => {
	const theme = createColorTheme({
		id: 'status-hover-override', label: 'Status Hover Override', colorScheme: ColorScheme.Dark,
		colorOverrides: { 'statusBarItem.hoverForeground': '#123456' },
	});
	assert.equal(theme.getColorCss('statusBarItem.remoteHoverForeground'), '#123456');
});

test('editor group border follows the high contrast border override', () => {
	const theme = createColorTheme({
		id: 'contrast-border-override', label: 'Contrast Border Override', colorScheme: ColorScheme.HighContrastDark,
		colorOverrides: { contrastBorder: '#abcdef' },
	});
	assert.equal(theme.getColorCss('editorGroup.border'), '#abcdef');
});

test('dynamic theme registration and replacement update the active window without a refresh caller', async () => {
	using window = new ThemeWindow();
	const { configuration, themes, root } = window;
	await configuration.updateValue(WorkbenchConfiguration.colorTheme, 'extension-demo-dark');
	assert.equal(themes.getColorTheme().id, 'ash-light');
	using registration = WorkbenchThemesRegistry.registerColorThemes([
		createColorTheme({ id: 'extension-demo-dark', label: 'Demo Dark', colorScheme: ColorScheme.Dark }),
	]);
	assert.equal(root.getAttribute('data-color-theme'), 'extension-demo-dark');
	let changes = 0;
	using listener = themes.onDidColorThemeChange(() => changes++);
	registration.replace([createColorTheme({
		id: 'extension-demo-dark', label: 'Updated', colorScheme: ColorScheme.HighContrastDark,
		colorOverrides: { 'editor.background': '#123456' },
	})]);
	assert.deepEqual([themes.getColorTheme().label, root.getAttribute('data-color-scheme'), window.styles.getPropertyValue('--ash-editor-background'), changes],
		['Updated', ColorScheme.HighContrastDark, '#123456', 1]);
	registration.dispose();
	assert.equal(root.getAttribute('data-color-theme'), 'ash-light');
	assert.equal(configuration.getValue(WorkbenchConfiguration.colorTheme), 'extension-demo-dark');
});

test('unrelated registrations do not notify colors or file icons and disposal releases window resources', async () => {
	const tracker = new DisposableTracker();
	using tracking = installDisposableTracker(tracker);
	{
		using window = new ThemeWindow();
		const { themes, root, configuration, systemTheme } = window;
		let colors = 0;
		let icons = 0;
		using colorListener = themes.onDidColorThemeChange(() => colors++);
		using iconListener = themes.onDidChangeResourceIcons(() => icons++);
		using registration = WorkbenchThemesRegistry.registerColorTheme(createColorTheme({
			id: 'unrelated-high-contrast', label: 'Unrelated High Contrast', colorScheme: ColorScheme.HighContrastDark,
		}));
		assert.deepEqual([colors, icons], [0, 0]);
		await configuration.updateValue(WorkbenchConfiguration.colorTheme, highContrastDarkColorTheme.id);
		assert.deepEqual([colors, icons, root.getAttribute('data-color-scheme')], [1, 1, ColorScheme.HighContrastDark]);
		themes.dispose();
		assert.equal(systemTheme.listenerCount, 1);
		assert.equal(root.getAttribute('data-color-theme'), null);
		assert.equal(window.styles.getPropertyValue('--ash-editor-background'), '');
		systemTheme.setMatches(true);
		await configuration.updateValue(WorkbenchConfiguration.colorTheme, 'ash-dark');
		assert.deepEqual([colors, icons], [1, 1]);
		window.dispose();
		assert.equal(systemTheme.listenerCount, 0);
	}
	tracker.assertNoLeaks();
});

test('workbench theme creation rejects a missing configuration registration', () => {
	using services = new InstantiationService();
	const dom = new JSDOM('<!doctype html><body></body>');
	using browser = toDisposable(() => dom.window.close());
	assert.throws(() => services.createInstance(WorkbenchThemeService, dom.window.document.body), /configurationService/);
});

class TestMediaQueryList {
	private readonly listeners = new Set<() => void>();
	constructor(public matches: boolean) { }
	public get listenerCount(): number { return this.listeners.size; }
	public addEventListener(type: string, listener: () => void): void {
		if (type === 'change') { this.listeners.add(listener); }
	}
	public removeEventListener(type: string, listener: () => void): void {
		if (type === 'change') { this.listeners.delete(listener); }
	}
	public setMatches(matches: boolean): void {
		if (matches === this.matches) { return; }
		this.matches = matches;
		for (const listener of this.listeners) { listener(); }
	}
}

test('automatic appearance uses preferred themes and explicit selection remains available', async () => {
	using window = new ThemeWindow();
	const { configuration, themes, systemTheme } = window;
	await configuration.updateValue('workbench.preferredDarkColorTheme', 'ash-high-contrast-dark');
	await configuration.updateValue('window.autoDetectColorScheme', true);
	systemTheme.setMatches(true);
	assert.equal(themes.getColorTheme().id, 'ash-high-contrast-dark');
	await themes.setColorTheme('ash-dark', 'themePicker');
	assert.equal(configuration.getValue('workbench.preferredDarkColorTheme'), 'ash-dark');
	assert.equal(themes.getColorTheme().id, 'ash-dark');
	systemTheme.setMatches(false);
	assert.equal(themes.getColorTheme().id, 'ash-light');
	await configuration.updateValue('window.autoDetectColorScheme', false);
	await configuration.updateValue('workbench.colorTheme', 'ash-light');
	systemTheme.setMatches(true);
	assert.equal(themes.getColorTheme().id, 'ash-light');
});
