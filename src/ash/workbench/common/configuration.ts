import { ThemeConfigurationSettings } from '../services/themes/common/themeConfiguration.js';
import { NotificationsPosition, NotificationsSettings } from './notifications.js';
import { localize } from '../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../platform/configuration/common/configurationRegistry.js';
import { AccessibilityConfiguration } from '../../platform/accessibility/common/accessibility.js';
import { Registry } from '../../platform/registry/common/platform.js';
import { isMacintosh, isWeb } from '../../base/common/platform.js';
import { DEFAULT_MENU_STYLE, DEFAULT_TITLE_BAR_STYLE, MenuSettings, TitleBarSetting, parseMenuStyle, parseTitleBarStyle, type MenuStyleConfiguration, type TitleBarStyleConfiguration } from '../../platform/window/common/window.js';

export type ModernUIDensity = 'default' | 'compact';
export type WorkbenchLayoutStyle = 'modern' | 'flat';
const fontAliasingModes = ['default', 'antialiased', 'none', 'auto'] as const;
type FontAliasing = typeof fontAliasingModes[number];
export type ModernUIEditorTabStyle = 'connected' | 'pill';
export const enum ActivityBarPosition {
	DEFAULT = 'default',
	TOP = 'top',
	BOTTOM = 'bottom',
	HIDDEN = 'hidden',
}
export type SideBarLocation = 'left' | 'right';
export type PanelLocation = 'left' | 'right' | 'top' | 'bottom';
export type PanelOpensMaximized = 'always' | 'never' | 'preserve';
export type SecondarySideBarDefaultVisibility = 'hidden' | 'visibleInWorkspace' | 'visible' | 'maximizedInWorkspace' | 'maximized';

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);

export const Extensions = { ConfigurationMigration: 'base.contributions.configuration.migration' };
type ConfigurationValue = { value: unknown | undefined; };
export type ConfigurationKeyValuePairs = [string, ConfigurationValue][];
export type ConfigurationMigrationFn = (value: any, valueAccessor: (key: string) => any) => ConfigurationValue | ConfigurationKeyValuePairs | Promise<ConfigurationValue | ConfigurationKeyValuePairs>;
export type ConfigurationMigration = { key: string; migrateFn: ConfigurationMigrationFn; includeApplication?: boolean; };
export interface IConfigurationMigrationRegistry {
	registerConfigurationMigrations(configurationMigrations: ConfigurationMigration[]): void;
}
const migrations: ConfigurationMigration[] = [];
Registry.add(Extensions.ConfigurationMigration, {
	registerConfigurationMigrations(entries: ConfigurationMigration[]): void { migrations.push(...entries); },
} satisfies IConfigurationMigrationRegistry);

/** Settings-file owners run these before publishing their restored configuration. */
export function getConfigurationMigrations(): readonly ConfigurationMigration[] { return migrations; }

/** Typed configuration keys owned by the workbench layer. */
export const WorkbenchConfiguration = Object.freeze({
	...AccessibilityConfiguration,
	notificationsPosition: configurationRegistry.registerConfiguration<NotificationsPosition>({
		key: NotificationsSettings.NOTIFICATIONS_POSITION, defaultValue: NotificationsPosition.BOTTOM_RIGHT, scope: ConfigurationScope.WINDOW,
		schema: { type: 'string', enum: [NotificationsPosition.BOTTOM_RIGHT, NotificationsPosition.BOTTOM_LEFT, NotificationsPosition.TOP_RIGHT] },
		parse(value: unknown): NotificationsPosition {
			if (value === NotificationsPosition.BOTTOM_RIGHT || value === NotificationsPosition.BOTTOM_LEFT || value === NotificationsPosition.TOP_RIGHT) { return value; }
			throw new TypeError(localize('notifications.position.invalid', 'Notification position must be bottom-right, bottom-left, or top-right.'));
		},
		setting: {
			valueType: 'select',
			get title() { return localize('notifications.position.title', 'Notifications: Position'); },
			get description() { return localize('notifications.position.description', 'Controls the position of notification toasts and the notification center.'); },
			get options() {
				return [
					{ value: NotificationsPosition.BOTTOM_RIGHT, label: localize('notifications.position.bottomRight', 'Bottom Right') },
					{ value: NotificationsPosition.BOTTOM_LEFT, label: localize('notifications.position.bottomLeft', 'Bottom Left') },
					{ value: NotificationsPosition.TOP_RIGHT, label: localize('notifications.position.topRight', 'Top Right') },
				];
			},
		},
	}),
	notificationsShowInTitleBar: configurationRegistry.registerConfiguration<boolean>({
		key: NotificationsSettings.NOTIFICATIONS_BUTTON, defaultValue: true, scope: ConfigurationScope.WINDOW,
		schema: { type: 'boolean' },
		parse(value: unknown): boolean {
			if (typeof value === 'boolean') { return value; }
			throw new TypeError(localize('notifications.showInTitleBar.invalid', 'Notification button visibility must be true or false.'));
		},
		setting: {
			valueType: 'boolean',
			get title() { return localize('notifications.showInTitleBar.title', 'Notifications: Show in Title Bar'); },
			get description() { return localize('notifications.showInTitleBar.description', 'Show the Notifications button in the title bar when notifications are positioned at the top right.'); },
		},
	}),
	alwaysShowHeaderActions: configurationRegistry.registerConfiguration<boolean>({
		key: 'workbench.view.alwaysShowHeaderActions',
		defaultValue: false,
		scope: ConfigurationScope.WINDOW,
		schema: { type: 'boolean' },
		parse(value: unknown): boolean {
			if (typeof value !== 'boolean') {
				throw new TypeError(localize('workbench.view.alwaysShowHeaderActions.invalid', 'View header action visibility must be true or false.'));
			}
			return value;
		},
		setting: {
			valueType: 'boolean',
			get title() { return localize('workbench.view.alwaysShowHeaderActions.title', 'View: Always Show Header Actions'); },
			get description() { return localize('workbench.view.alwaysShowHeaderActions.description', 'Keep view header actions visible while a view is expanded. When disabled, actions appear on hover or focus unless the view keeps them visible.'); },
		},
	}),
	settingsEditor: configurationRegistry.registerConfiguration<'ui' | 'json'>({
		key: 'workbench.settings.editor', defaultValue: 'ui', scope: ConfigurationScope.WINDOW,
		schema: { type: 'string', enum: ['ui', 'json'] },
		parse(value: unknown): 'ui' | 'json' {
			if (value !== 'ui' && value !== 'json') throw new TypeError(localize({ bundle: 'ash.settings', key: 'editor.invalid' }, 'Settings editor must be ui or json.'));
			return value;
		},
		setting: {
			valueType: 'select',
			get title() { return localize({ bundle: 'ash.settings', key: 'editor.title' }, 'Default settings editor'); },
			get description() { return localize({ bundle: 'ash.settings', key: 'editor.description' }, 'Choose how Settings opens by default. Switching between UI and JSON for a single visit does not change this preference.'); },
			get options() {
				return [
					{ value: 'ui', label: localize({ bundle: 'ash.settings', key: 'editor.ui' }, 'UI') },
					{ value: 'json', label: localize({ bundle: 'ash.settings', key: 'editor.json' }, 'JSON') },
				] as const;
			},
		},
	}),
	statusBarVisible: configurationRegistry.registerConfiguration<boolean>({
		key: 'workbench.statusBar.visible', defaultValue: true, scope: ConfigurationScope.WINDOW,
		parse: value => { if (typeof value !== 'boolean') throw new TypeError('Status bar visibility must be a boolean'); return value; },
		setting: { valueType: 'boolean', title: localize('workbench.statusBarVisibleTitle', 'Status Bar Visibility'), description: localize('workbench.statusBarVisibleDescription', 'Show the status bar in editor windows.') },
	}),
	windowTitle: configurationRegistry.registerConfiguration<string>({
		key: 'window.title',
		agentsWindow: { default: '${appName}', readOnly: true },
		defaultValue: '${dirty}${activeEditorShort}${separator}${rootName}${separator}${appName}',
		scope: ConfigurationScope.WINDOW,
		schema: { type: 'string' },
		parse(value: unknown): string {
			if (typeof value === 'string') {
				return value;
			}
			throw new TypeError(localize('window.title.invalid', 'Window title must be text.'));
		},
		setting: {
			valueType: 'text',
			get title() { return localize('window.title.title', 'Window Title'); },
			get description() { return localize('window.title.description', 'Build the title with ${activeEditorShort}, ${activeEditorMedium}, ${activeEditorLong}, ${activeFolderShort}, ${activeFolderMedium}, ${activeFolderLong}, ${folderName}, ${folderPath}, ${rootName}, ${rootPath}, ${appName}, ${dirty}, and ${separator}. Registered context variables are also supported.'); },
			get placeholder() { return localize('window.title.placeholder', 'Title template'); },
		},
	}),
	windowTitleSeparator: configurationRegistry.registerConfiguration<string>({
		key: 'window.titleSeparator',
		defaultValue: ' — ',
		scope: ConfigurationScope.WINDOW,
		schema: { type: 'string' },
		parse(value: unknown): string {
			if (typeof value === 'string') {
				return value;
			}
			throw new TypeError(localize('window.titleSeparator.invalid', 'Window title separator must be text.'));
		},
		setting: {
			valueType: 'text',
			get title() { return localize('window.titleSeparator.title', 'Window Title Separator'); },
			get description() { return localize('window.titleSeparator.description', 'Text inserted by ${separator} between non-empty title values.'); },
			get placeholder() { return localize('window.titleSeparator.placeholder', 'Title separator'); },
		},
	}),
	...(!isWeb ? {
		menuStyle: configurationRegistry.registerConfiguration<MenuStyleConfiguration>({
			key: MenuSettings.MenuStyle,
			defaultValue: DEFAULT_MENU_STYLE,
			parse: parseMenuStyle,
			setting: {
				valueType: 'select',
				get title() { return localize('window.menuStyle.title', 'Menu Style'); },
				get description() { return localize('window.menuStyle.description', 'Choose the context menu style. On Windows and Linux, system menus require a system title bar and changes take effect after restart.'); },
				get options() {
					return [
						{ value: 'custom', label: localize('window.menuStyle.custom', 'Custom') },
						{ value: 'system', label: localize('window.menuStyle.system', 'System') },
						{ value: 'inherit', label: localize('window.menuStyle.inherit', 'Follow title bar') },
					] as const;
				},
			},
		}),
		titleBarStyle: configurationRegistry.registerConfiguration<TitleBarStyleConfiguration>({
			key: TitleBarSetting.TitleBarStyle,
			defaultValue: DEFAULT_TITLE_BAR_STYLE,
			parse: parseTitleBarStyle,
			setting: {
				valueType: 'select',
				get title() { return localize('window.titleBarStyle.title', 'Title Bar Style'); },
				get description() { return localize('window.titleBarStyle.description', 'Choose the window frame style. Changes take effect after restart. The compact application menu remains in Ash’s command bar.'); },
				get options() {
					return [
						{ value: 'custom', label: localize('window.titleBarStyle.custom', 'Custom') },
						{ value: 'system', label: localize('window.titleBarStyle.system', 'System') },
					] as const;
				},
			},
		}),
	} : {}),
	...ThemeConfigurationSettings,
	modernUI: configurationRegistry.registerConfiguration<boolean>({
		key: 'workbench.experimental.modernUI', defaultValue: true, scope: ConfigurationScope.WINDOW,
		schema: { type: 'boolean' },
		parse(value) {
			if (typeof value === 'boolean') return value;
			throw new TypeError(localize('modernUI.invalid', 'Modern UI must be on or off.'));
		},
		setting: {
			valueType: 'boolean',
			get title() { return localize('modernUI.title', 'Modern UI'); },
			get description() { return localize('modernUI.description', 'Show floating side bars and panels with rounded corners in editor windows. The Agents window keeps its own layout.'); },
		},
	}),
	modernUIDensity: configurationRegistry.registerConfiguration<ModernUIDensity>({
		key: 'window.density.layout', defaultValue: 'default', scope: ConfigurationScope.WINDOW,
		schema: { type: 'string', enum: ['default', 'compact'] },
		parse(value) {
			if (value === 'default' || value === 'compact') return value;
			throw new TypeError(localize('modernUI.density.invalid', 'Choose Default or Compact layout density.'));
		},
		setting: {
			valueType: 'select',
			get title() { return localize('modernUI.density.title', 'Layout Density'); },
			get description() { return localize('modernUI.density.description', 'Compact removes gaps between Modern UI panels and shortens the title bar in the Agents window.'); },
			get options() {
				return [
					{ value: 'default', label: localize('modernUI.density.default', 'Default') },
					{ value: 'compact', label: localize('modernUI.density.compact', 'Compact') },
				] as const;
			},
		},
	}),
	modernUIUppercaseViewHeaders: configurationRegistry.registerConfiguration<boolean>({
		key: 'workbench.experimental.modernUIUppercaseViewHeaders', defaultValue: false, scope: ConfigurationScope.WINDOW,
		schema: { type: 'boolean' },
		parse(value) {
			if (typeof value === 'boolean') return value;
			throw new TypeError(localize('modernUI.uppercase.invalid', 'Uppercase view headers must be on or off.'));
		},
		setting: {
			valueType: 'boolean',
			get title() { return localize('modernUI.uppercase.title', 'Uppercase View Headers'); },
			get description() { return localize('modernUI.uppercase.description', 'Capitalize view headers, side bar titles and panel tabs when Modern UI is on.'); },
		},
	}),
	fontAliasing: configurationRegistry.registerConfiguration<FontAliasing>({
		key: 'workbench.fontAliasing',
		defaultValue: 'antialiased',
		scope: ConfigurationScope.WINDOW,
		schema: { type: 'string', enum: [...fontAliasingModes] },
		parse(value: unknown): FontAliasing {
			const mode = fontAliasingModes.find(mode => mode === value);
			if (mode) return mode;
			throw new TypeError(localize('workbench.fontAliasing.invalid', 'Choose a font smoothing mode.'));
		},
		setting: {
			included: isMacintosh,
			valueType: 'select',
			get title() { return localize('workbench.fontAliasing.title', 'macOS font smoothing'); },
			get description() { return localize('workbench.fontAliasing.description', 'Applies to the interface and editor. Automatic uses grayscale antialiasing on high-density displays and the system default on other displays.'); },
			get options() {
				return [
					{ value: 'default', label: localize('workbench.fontAliasing.default', 'System default') },
					{ value: 'antialiased', label: localize('workbench.fontAliasing.antialiased', 'Grayscale') },
					{ value: 'none', label: localize('workbench.fontAliasing.none', 'Off') },
					{ value: 'auto', label: localize('workbench.fontAliasing.auto', 'Automatic') },
				] as const;
			},
		},
	}),
	modernUIFrostedGlass: configurationRegistry.registerConfiguration<boolean>({
		key: 'workbench.modernUIFrostedGlass', defaultValue: true, scope: ConfigurationScope.APPLICATION,
		schema: { type: 'boolean' },
		parse(value) {
			if (typeof value === 'boolean') return value;
			throw new TypeError(localize('glass.invalid', 'Frosted glass must be on or off.'));
		},
		setting: {
			included: !isWeb, valueType: 'boolean',
			get title() { return localize('glass.title', 'Frosted Glass'); },
			get description() { return localize('glass.description', 'Blur the background of menus and pop-ups in Agents and Modern editor windows. High contrast and reduced transparency keep backgrounds solid.'); },
		},
	}),
	modernUIFrostedGlassOpacity: configurationRegistry.registerConfiguration<number>({
		key: 'workbench.modernUIFrostedGlassOpacity', defaultValue: 80, scope: ConfigurationScope.APPLICATION,
		schema: { type: 'number', minimum: 50, maximum: 100 },
		parse(value) {
			if (typeof value === 'number' && Number.isFinite(value)) return Math.max(50, Math.min(100, value));
			throw new TypeError(localize('glass.opacity.invalid', 'Enter an opacity between 50 and 100.'));
		},
		setting: {
			included: !isWeb, valueType: 'number', minimum: 50, maximum: 100, control: 'percentageSlider',
			get title() { return localize('glass.opacity.title', 'Frosted Glass Opacity'); },
			get description() { return localize('glass.opacity.description', 'Set the background opacity of frosted pop-ups. Lower values reveal more of the content behind them.'); },
		},
	}),
	modernUIEditorTabStyle: configurationRegistry.registerConfiguration<ModernUIEditorTabStyle>({
		key: 'workbench.experimental.modernUIEditorTabStyle',
		defaultValue: 'connected',
		scope: ConfigurationScope.WINDOW,
		schema: { type: 'string', enum: ['connected', 'pill'] },
		parse(value: unknown): ModernUIEditorTabStyle {
			if (value === 'connected' || value === 'pill') return value;
			throw new TypeError(localize('workbench.editor.tabStyle.invalid', 'Invalid editor tab style. Use connected or pill.'));
		},
		setting: {
			valueType: 'select',
			get title() { return localize('workbench.editor.tabStyle.title', 'Editor Tab Style'); },
			get description() { return localize('workbench.editor.tabStyle.description', 'Choose full-height connected tabs or separate rounded tabs. Applies in the Agents window and in editor windows when {0} is on.', '`#workbench.experimental.modernUI#`'); },
			get options() {
				return [
					{ value: 'connected', label: localize('workbench.editor.tabStyle.connected', 'Connected') },
					{ value: 'pill', label: localize('workbench.editor.tabStyle.pill', 'Pill') },
				] as const;
			},
		},
	}),
	activityBarLocation: configurationRegistry.registerConfiguration<ActivityBarPosition>({
		key: 'workbench.activityBar.location',
		agentsWindow: { default: ActivityBarPosition.DEFAULT, readOnly: true },
		defaultValue: ActivityBarPosition.DEFAULT,
		parse(value: unknown): ActivityBarPosition {
			if (value === ActivityBarPosition.DEFAULT) return ActivityBarPosition.DEFAULT;
			if (value === ActivityBarPosition.TOP) return ActivityBarPosition.TOP;
			if (value === ActivityBarPosition.BOTTOM) return ActivityBarPosition.BOTTOM;
			if (value === ActivityBarPosition.HIDDEN) return ActivityBarPosition.HIDDEN;
			throw new TypeError(`Unknown Activity Bar location: ${String(value)}`);
		},
		setting: {
			valueType: 'select',
			get title() { return localize('workbench.activityBar.location.title', 'Activity Bar Position'); },
			get description() { return localize('workbench.activityBar.location.description', 'Choose where the Activity Bar appears.'); },
			get options() {
				return [
					{ value: ActivityBarPosition.DEFAULT, label: localize('workbench.activityBar.location.side', 'Side') },
					{ value: ActivityBarPosition.TOP, label: localize('workbench.activityBar.location.top', 'Top') },
					{ value: ActivityBarPosition.BOTTOM, label: localize('workbench.activityBar.location.bottom', 'Bottom') },
					{ value: ActivityBarPosition.HIDDEN, label: localize('workbench.activityBar.location.hidden', 'Hidden') },
				] as const;
			},
		},
	}),
	activityBarAutoHide: configurationRegistry.registerConfiguration<boolean>({
		key: 'workbench.activityBar.autoHide',
		defaultValue: false,
		scope: ConfigurationScope.WINDOW,
		agentsWindow: { default: false, readOnly: true },
		schema: { type: 'boolean' },
		parse(value: unknown): boolean {
			if (typeof value === 'boolean') return value;
			throw new TypeError(localize('workbench.activityBar.autoHide.invalid', 'Activity Bar auto hide must be true or false.'));
		},
		setting: {
			valueType: 'boolean',
			get title() { return localize('workbench.activityBar.autoHide.title', 'Auto Hide Activity Bar'); },
			get description() { return localize('workbench.activityBar.autoHide.description', 'Hide a side bar view switcher when at most one container there has active views. Applies to the secondary side bar at any Activity Bar location and to the primary side bar at the top or bottom.'); },
		},
	}),
	activityBarBadges: configurationRegistry.registerConfiguration<boolean>({
		key: 'workbench.activityBar.badges',
		defaultValue: true,
		scope: ConfigurationScope.APPLICATION,
		schema: { type: 'boolean' },
		parse(value: unknown): boolean {
			if (typeof value === 'boolean') return value;
			throw new TypeError(localize('workbench.activityBar.badges.invalid', 'Activity Bar badges must be true or false.'));
		},
		setting: {
			valueType: 'boolean',
			get title() { return localize('workbench.activityBar.badges.title', 'Activity Bar Badges'); },
			get description() { return localize('workbench.activityBar.badges.description', 'Show badges on Activity Bar icons. Turning this off preserves each icon’s Show Badge or Hide Badge choice.'); },
		},
	}),
	activityBarCompact: configurationRegistry.registerConfiguration<boolean>({
		key: 'workbench.activityBar.compact',
		agentsWindow: { default: false, readOnly: true },
		defaultValue: false,
		parse(value: unknown): boolean {
			if (typeof value === 'boolean') return value;
			throw new TypeError(`Invalid Activity Bar compact value: ${String(value)}`);
		},
		setting: {
			valueType: 'boolean',
			get title() { return localize('workbench.activityBar.compact.title', 'Compact Activity Bar'); },
			get description() { return localize('workbench.activityBar.compact.description', 'Use smaller Activity Bar items when the bar is on the side.'); },
		},
	}),
	secondarySideBarDefaultVisibility: configurationRegistry.registerConfiguration<SecondarySideBarDefaultVisibility>({
		key: 'workbench.secondarySideBar.defaultVisibility', defaultValue: 'visibleInWorkspace', scope: ConfigurationScope.WINDOW,
		agentsWindow: { default: 'visibleInWorkspace', readOnly: true },
		schema: { type: 'string', enum: ['hidden', 'visibleInWorkspace', 'visible', 'maximizedInWorkspace', 'maximized'] },
		parse(value: unknown): SecondarySideBarDefaultVisibility {
			if (value === 'hidden' || value === 'visibleInWorkspace' || value === 'visible' || value === 'maximizedInWorkspace' || value === 'maximized') return value;
			throw new TypeError(localize('workbench.secondarySideBar.defaultVisibility.invalid', 'Invalid default secondary side bar visibility.'));
		},
		setting: {
			valueType: 'select',
			get title() { return localize('workbench.secondarySideBar.defaultVisibility.title', 'Default Secondary Side Bar Visibility'); },
			get description() { return localize('workbench.secondarySideBar.defaultVisibility.description', 'Choose whether the secondary side bar is visible or maximized when opening a workspace or empty window for the first time.'); },
			get options() {
				return [
					{ value: 'hidden', label: localize('workbench.secondarySideBar.defaultVisibility.hidden', 'Hidden') },
					{ value: 'visibleInWorkspace', label: localize('workbench.secondarySideBar.defaultVisibility.visibleInWorkspace', 'Visible in Workspace') },
					{ value: 'visible', label: localize('workbench.secondarySideBar.defaultVisibility.visible', 'Visible') },
					{ value: 'maximizedInWorkspace', label: localize('workbench.secondarySideBar.defaultVisibility.maximizedInWorkspace', 'Maximized in Workspace') },
					{ value: 'maximized', label: localize('workbench.secondarySideBar.defaultVisibility.maximized', 'Maximized') },
				] as const;
			},
		},
	}),
	secondarySideBarForceMaximized: configurationRegistry.registerConfiguration<boolean>({
		key: 'workbench.secondarySideBar.forceMaximized', defaultValue: false, scope: ConfigurationScope.WINDOW,
		agentsWindow: { default: false, readOnly: true },
		schema: { type: 'boolean' },
		parse(value: unknown): boolean {
			if (typeof value === 'boolean') return value;
			throw new TypeError(localize('workbench.secondarySideBar.forceMaximized.invalid', 'Secondary side bar maximization must be true or false.'));
		},
		setting: {
			valueType: 'boolean',
			get title() { return localize('workbench.secondarySideBar.forceMaximized.title', 'Maximize Secondary Side Bar on Startup'); },
			get description() { return localize('workbench.secondarySideBar.forceMaximized.description', 'Maximize the secondary side bar when opening the window, overriding saved layout state.'); },
		},
	}),
	panelOpensMaximized: configurationRegistry.registerConfiguration<PanelOpensMaximized>({
		key: 'workbench.panel.opensMaximized', defaultValue: 'preserve', scope: ConfigurationScope.WINDOW,
		agentsWindow: { default: 'never', readOnly: true },
		schema: { type: 'string', enum: ['always', 'never', 'preserve'] },
		parse(value: unknown): PanelOpensMaximized {
			if (value === 'always' || value === 'never' || value === 'preserve') return value;
			throw new TypeError(localize('workbench.panel.opensMaximized.invalid', 'Panel maximization must be always, never, or preserve.'));
		},
		setting: {
			valueType: 'select',
			get title() { return localize('workbench.panel.opensMaximized.title', 'Panel Opens Maximized'); },
			get description() { return localize('workbench.panel.opensMaximized.description', 'Choose whether the panel opens maximized or restores its last maximized state.'); },
			get options() {
				return [
					{ value: 'always', label: localize('workbench.panel.opensMaximized.always', 'Always') },
					{ value: 'never', label: localize('workbench.panel.opensMaximized.never', 'Never') },
					{ value: 'preserve', label: localize('workbench.panel.opensMaximized.preserve', 'Preserve') },
				] as const;
			},
		},
	}),
	panelDefaultLocation: configurationRegistry.registerConfiguration<PanelLocation>({
		key: 'workbench.panel.defaultLocation', defaultValue: 'bottom', scope: ConfigurationScope.WINDOW,
		agentsWindow: { default: 'bottom', readOnly: true },
		schema: { type: 'string', enum: ['left', 'right', 'top', 'bottom'] },
		parse(value: unknown): PanelLocation {
			if (value === 'left' || value === 'right' || value === 'top' || value === 'bottom') return value;
			throw new TypeError(localize('workbench.panel.defaultLocation.invalid', 'Panel location must be left, right, top, or bottom.'));
		},
		setting: {
			valueType: 'select',
			get title() { return localize('workbench.panel.defaultLocation.title', 'Default Panel Position'); },
			get description() { return localize('workbench.panel.defaultLocation.description', 'Choose where the panel opens in a new workspace. Existing workspaces retain their saved panel position.'); },
			get options() {
				return [
					{ value: 'left', label: localize('workbench.panel.defaultLocation.left', 'Left') },
					{ value: 'right', label: localize('workbench.panel.defaultLocation.right', 'Right') },
					{ value: 'top', label: localize('workbench.panel.defaultLocation.top', 'Top') },
					{ value: 'bottom', label: localize('workbench.panel.defaultLocation.bottom', 'Bottom') },
				] as const;
			},
		},
	}),
	sideBarLocation: configurationRegistry.registerConfiguration<SideBarLocation>({
		key: 'workbench.sideBar.location',
		agentsWindow: { default: 'left', readOnly: true },
		defaultValue: 'left',
		parse(value: unknown): SideBarLocation {
			if (value === 'left' || value === 'right') return value;
			throw new TypeError(`Unknown primary side bar location: ${String(value)}`);
		},
		setting: {
			valueType: 'select',
			get title() { return localize('workbench.sideBar.location.title', 'Primary Side Bar Position'); },
			get description() { return localize('workbench.sideBar.location.description', 'Choose which side contains the primary side bar.'); },
			get options() {
				return [
					{ value: 'left', label: localize('workbench.sideBar.location.left', 'Left') },
					{ value: 'right', label: localize('workbench.sideBar.location.right', 'Right') },
				] as const;
			},
		},
	}),
});

const legacyLayoutStyle = 'workbench.layoutStyle';
Registry.as<IConfigurationMigrationRegistry>(Extensions.ConfigurationMigration).registerConfigurationMigrations([{
	key: legacyLayoutStyle,
	migrateFn(value, read) {
		if (value !== 'modern' && value !== 'flat') return [];
		const changes: ConfigurationKeyValuePairs = [];
		if (read(WorkbenchConfiguration.modernUI) === undefined) {
			changes.push([WorkbenchConfiguration.modernUI, { value: value === 'modern' }]);
		}
		changes.push([legacyLayoutStyle, { value: undefined }]);
		return changes;
	},
}]);
