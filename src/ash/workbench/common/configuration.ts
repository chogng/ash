import type { EditorTabsMode, EditorLabelFormat, EditorTabSizing, EditorTitleScrollbarSizing, EditorTitleScrollbarVisibility, EditorTitleScrollbarPosition } from './editor.js';
import { ThemeConfigurationSettings } from '../services/themes/common/themeConfiguration.js';
import { NotificationsPosition, NotificationsSettings } from './notifications.js';
import { localize } from '../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../platform/configuration/common/configurationRegistry.js';
import { AccessibilityConfiguration } from '../../platform/accessibility/common/accessibility.js';
import { Registry } from '../../platform/registry/common/platform.js';
import { FONT_ALIASING_SETTING, parseFontAliasing } from '../../platform/window/common/fontAliasing.js';
import { isMacintosh, isWeb, isWindows } from '../../base/common/platform.js';
import { DEFAULT_MENU_STYLE, DEFAULT_TITLE_BAR_STYLE, MenuSettings, TitleBarSetting, parseMenuStyle, parseTitleBarStyle, type MenuStyleConfiguration, type TitleBarStyleConfiguration } from '../../platform/window/common/window.js';

export type ModernUIDensity = 'default' | 'compact';
export type WorkbenchLayoutStyle = 'modern' | 'flat';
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

export const EditorCustomLabelsEnabledConfiguration = configurationRegistry.registerConfiguration<boolean>({
	key: 'workbench.editor.customLabels.enabled',
	scope: ConfigurationScope.WINDOW,
	defaultValue: true,
	schema: { type: 'boolean' },
	parse(value) {
		if (typeof value !== 'boolean') throw new TypeError('Custom editor labels must be enabled or disabled');
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('workbench.editor.customLabels.enabled.title', 'Workbench › Editor: Custom Labels'); },
		get description() { return localize('workbench.editor.customLabels.enabled.description', 'Use custom labels for files that match a configured pattern.'); },
	},
});

export const EditorCustomLabelsPatternsConfiguration = configurationRegistry.registerConfiguration<Record<string, string>>({
	key: 'workbench.editor.customLabels.patterns',
	scope: ConfigurationScope.WINDOW,
	defaultValue: {},
	schema: { type: 'object', additionalProperties: { type: 'string' } },
	parse(value) {
		if (typeof value !== 'object' || !value || Array.isArray(value) || !Object.values(value).every(template => typeof template === 'string')) {
			throw new TypeError('Custom editor labels must map file patterns to label templates');
		}
		return { ...value } as Record<string, string>;
	},
	setting: {
		valueType: 'stringMap',
		get title() { return localize('workbench.editor.customLabels.patterns.title', 'Workbench › Editor: Custom Label Patterns'); },
		get description() { return localize('workbench.editor.customLabels.patterns.description', 'Match an absolute path or a path starting with the workspace folder name. Use ${dirname}, ${filename} and ${extname} in the label. For example, **/index.ts can use ${dirname}/${filename}.${extname}.'); },
		get keyLabel() { return localize('workbench.editor.customLabels.pattern', 'File pattern'); },
		get valueLabel() { return localize('workbench.editor.customLabels.template', 'Label template'); },
		get addLabel() { return localize('workbench.editor.customLabels.add', 'Add pattern'); },
		get removeLabel() { return localize('workbench.editor.customLabels.remove', 'Remove pattern'); },
		get incompleteMessage() { return localize('workbench.editor.customLabels.incomplete', 'Enter a file pattern and a label template.'); },
		get duplicateMessage() { return localize('workbench.editor.customLabels.duplicate', 'Each file pattern must be unique.'); },
	},
});

export const EditorFocusRecentEditorAfterCloseConfiguration = configurationRegistry.registerConfiguration<boolean>({
	key: 'workbench.editor.focusRecentEditorAfterClose', scope: ConfigurationScope.WINDOW,
	schema: { type: 'boolean' }, defaultValue: true,
	parse: value => {
		if (typeof value !== 'boolean') throw new TypeError(localize('workbench.editor.focusRecentEditorAfterClose.invalid', 'Focus Recent Editor After Close must be true or false.'));
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.focusRecentEditorAfterClose.title', 'Workbench › Editor: Focus Recent Editor After Close'); },
		get description() { return localize('workbench.editor.focusRecentEditorAfterClose.description', 'Focus the most recently used editor when closing the active editor. When disabled, focus the next editor in tab order.'); },
		valueType: 'boolean',
	},
});

export const EditorCloseEmptyGroupsConfiguration = configurationRegistry.registerConfiguration<boolean>({
	key: 'workbench.editor.closeEmptyGroups', scope: ConfigurationScope.WINDOW,
	schema: { type: 'boolean' }, defaultValue: true,
	parse: value => {
		if (typeof value !== 'boolean') throw new TypeError(localize('workbench.editor.closeEmptyGroups.invalid', 'Close Empty Groups must be true or false.'));
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.closeEmptyGroups.title', 'Workbench › Editor: Close Empty Groups'); },
		get description() { return localize('workbench.editor.closeEmptyGroups.description', 'Close an editor group when its last tab closes and omit empty groups from saved sessions. The last editor group stays open.'); },
		valueType: 'boolean',
	},
});

export const EditorOpenSideBySideDirectionConfiguration = configurationRegistry.registerConfiguration<'right' | 'down'>({
	key: 'workbench.editor.openSideBySideDirection', scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['right', 'down'] }, defaultValue: 'right',
	parse: value => {
		if (value !== 'right' && value !== 'down') throw new TypeError(localize('workbench.editor.openSideBySideDirection.invalid', 'Editor split direction must be right or down.'));
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.openSideBySideDirection.title', 'Workbench › Editor: Open Side by Side Direction'); },
		get description() { return localize('workbench.editor.openSideBySideDirection.description', 'Controls whether editors open side by side to the right or below.'); },
		valueType: 'select',
		get options() {
			return [
				{ value: 'right' as const, label: localize('workbench.editor.openSideBySideDirection.right', 'Right') },
				{ value: 'down' as const, label: localize('workbench.editor.openSideBySideDirection.down', 'Down') },
			];
		},
	},
});

export const EditorTabSizingConfiguration = configurationRegistry.registerConfiguration<EditorTabSizing>({
	key: 'workbench.editor.tabSizing',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['fit', 'shrink', 'fixed'] },
	defaultValue: 'fit',
	parse: value => {
		if (value !== 'fit' && value !== 'shrink' && value !== 'fixed') {
			throw new TypeError(localize('workbench.editor.tabSizing.invalid', 'Invalid editor tab sizing. Use fit, shrink, or fixed.'));
		}
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.tabSizing.title', 'Workbench › Editor: Tab Sizing'); },
		get description() { return localize('workbench.editor.tabSizing.description', 'Controls the width of editor tabs when multiple tabs are shown. Fit shows full labels; Shrink reduces widths when space is limited; Fixed gives tabs equal widths.'); },
		valueType: 'select',
		get options() {
			return [
				{ value: 'fit' as const, label: localize('workbench.editor.tabSizing.fit', 'Fit') },
				{ value: 'shrink' as const, label: localize('workbench.editor.tabSizing.shrink', 'Shrink') },
				{ value: 'fixed' as const, label: localize('workbench.editor.tabSizing.fixed', 'Fixed') },
			];
		},
	},
});

export const EditorTabSizingFixedMinWidthConfiguration = configurationRegistry.registerConfiguration<number>({
	key: 'workbench.editor.tabSizingFixedMinWidth',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'number', minimum: 38 },
	defaultValue: 50,
	parse: value => {
		if (typeof value !== 'number' || !Number.isFinite(value) || value < 38) {
			throw new TypeError(localize('workbench.editor.tabSizingFixedMinWidth.invalid', 'Minimum tab width must be a finite number of at least 38 pixels.'));
		}
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.tabSizingFixedMinWidth.title', 'Workbench › Editor: Tab Sizing Fixed Min Width'); },
		get description() { return localize('workbench.editor.tabSizingFixedMinWidth.description', 'Controls the minimum width in pixels of tabs when Tab Sizing is Fixed.'); },
		valueType: 'number', minimum: 38, maximum: Number.MAX_VALUE,
	},
});

export const EditorTabSizingFixedMaxWidthConfiguration = configurationRegistry.registerConfiguration<number>({
	key: 'workbench.editor.tabSizingFixedMaxWidth',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'number', minimum: 38 },
	defaultValue: 160,
	parse: value => {
		if (typeof value !== 'number' || !Number.isFinite(value) || value < 38) {
			throw new TypeError(localize('workbench.editor.tabSizingFixedMaxWidth.invalid', 'Maximum tab width must be a finite number of at least 38 pixels.'));
		}
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.tabSizingFixedMaxWidth.title', 'Workbench › Editor: Tab Sizing Fixed Max Width'); },
		get description() { return localize('workbench.editor.tabSizingFixedMaxWidth.description', 'Controls the maximum width in pixels of tabs when Tab Sizing is Fixed.'); },
		valueType: 'number', minimum: 38, maximum: Number.MAX_VALUE,
	},
});

export const EditorLabelFormatConfiguration = configurationRegistry.registerConfiguration<EditorLabelFormat>({
	key: 'workbench.editor.labelFormat',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['default', 'short', 'medium', 'long'] },
	defaultValue: 'default',
	parse: value => {
		if (value !== 'default' && value !== 'short' && value !== 'medium' && value !== 'long') {
			throw new TypeError(localize('workbench.editor.labelFormat.invalid', 'Invalid editor label format. Use default, short, medium, or long.'));
		}
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.labelFormat.title', 'Workbench › Editor: Label Format'); },
		get description() { return localize('workbench.editor.labelFormat.description', 'Controls directory information in editor tabs. Default only adds distinguishing paths when files have the same name in one editor group.'); },
		valueType: 'select',
		get options() {
			return [
				{ value: 'default' as const, label: localize('workbench.editor.labelFormat.default', 'Default') },
				{ value: 'short' as const, label: localize('workbench.editor.labelFormat.short', 'Parent Directory') },
				{ value: 'medium' as const, label: localize('workbench.editor.labelFormat.medium', 'Relative Path') },
				{ value: 'long' as const, label: localize('workbench.editor.labelFormat.long', 'Absolute Path') },
			];
		},
	},
});

export const EditorTitleScrollbarSizingConfiguration = configurationRegistry.registerConfiguration<EditorTitleScrollbarSizing>({
	key: 'workbench.editor.titleScrollbarSizing',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['default', 'large'] },
	defaultValue: 'default',
	parse: value => value === 'large' ? 'large' : 'default',
	setting: {
		get title() { return localize('workbench.editor.titleScrollbarSizing.title', 'Workbench › Editor: Title Scrollbar Sizing'); },
		get description() { return localize('workbench.editor.titleScrollbarSizing.description', 'Controls the size of the scrollbars for editor tabs and breadcrumbs.'); },
		valueType: 'select',
		get options() {
			return [
				{ value: 'default' as const, label: localize('workbench.editor.titleScrollbarSizing.default', 'Default') },
				{ value: 'large' as const, label: localize('workbench.editor.titleScrollbarSizing.large', 'Large') },
			];
		},
	},
});

export const EditorTitleScrollbarVisibilityConfiguration = configurationRegistry.registerConfiguration<EditorTitleScrollbarVisibility>({
	key: 'workbench.editor.titleScrollbarVisibility',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['auto', 'visible', 'hidden'] },
	defaultValue: 'auto',
	parse: value => value === 'visible' || value === 'hidden' ? value : 'auto',
	setting: {
		get title() { return localize('workbench.editor.titleScrollbarVisibility.title', 'Workbench › Editor: Title Scrollbar Visibility'); },
		get description() { return localize('workbench.editor.titleScrollbarVisibility.description', 'Controls when scrollbars for editor tabs and breadcrumbs are visible.'); },
		valueType: 'select',
		get options() {
			return [
				{ value: 'auto' as const, label: localize('workbench.editor.titleScrollbarVisibility.auto', 'Auto') },
				{ value: 'visible' as const, label: localize('workbench.editor.titleScrollbarVisibility.visible', 'Visible') },
				{ value: 'hidden' as const, label: localize('workbench.editor.titleScrollbarVisibility.hidden', 'Hidden') },
			];
		},
	},
});

export const EditorTitleScrollbarPositionConfiguration = configurationRegistry.registerConfiguration<EditorTitleScrollbarPosition>({
	key: 'workbench.editor.titleScrollbarPosition',
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'string', enum: ['auto', 'top', 'bottom'] },
	defaultValue: 'auto',
	parse: value => value === 'top' || value === 'bottom' ? value : 'auto',
	setting: {
		get title() { return localize('workbench.editor.titleScrollbarPosition.title', 'Workbench › Editor: Tab Scrollbar Position'); },
		get description() { return localize('workbench.editor.titleScrollbarPosition.description', 'Positions the horizontal scrollbar for editor tabs. Follow Layout places it at the top in Modern and at the bottom in Flat.'); },
		valueType: 'select',
		get options() {
			return [
				{ value: 'auto' as const, label: localize('workbench.editor.titleScrollbarPosition.auto', 'Follow Layout') },
				{ value: 'top' as const, label: localize('workbench.editor.titleScrollbarPosition.top', 'Top') },
				{ value: 'bottom' as const, label: localize('workbench.editor.titleScrollbarPosition.bottom', 'Bottom') },
			];
		},
	},
});

export const EditorTabsModeConfiguration = configurationRegistry.registerConfiguration<EditorTabsMode>({
	key: 'workbench.editor.showTabs',
	defaultValue: 'multiple',
	parse: value => value === 'single' || value === 'none' ? value : 'multiple',
	setting: {
		title: 'Workbench › Editor: Show Tabs',
		description: 'Controls whether editor groups show all tabs, only the active tab, or no tabs.',
		valueType: 'select',
		options: [
			{ value: 'multiple', label: 'Multiple' },
			{ value: 'single', label: 'Single' },
			{ value: 'none', label: 'None' },
		],
	},
});

export const EditorNewTabButtonConfiguration = configurationRegistry.registerConfiguration<boolean>({
	key: 'workbench.editor.newTabButton',
	defaultValue: false,
	scope: ConfigurationScope.WINDOW,
	schema: { type: 'boolean' },
	agentsWindow: { default: false, readOnly: true },
	parse(value): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('workbench.editor.newTabButton.invalid', 'New Tab Button must be true or false.'));
		return value;
	},
	setting: {
		get title() { return localize('workbench.editor.newTabButton.title', 'Workbench › Editor: New Tab Button'); },
		get description() { return localize('workbench.editor.newTabButton.description', 'Show a button after the editor tabs to create a new tab when multiple tabs are enabled.'); },
		valueType: 'boolean',
	},
});

export const EditorShowIconsConfiguration = configurationRegistry.registerConfiguration<boolean>({
	key: 'workbench.editor.showIcons',
	defaultValue: true,
	parse: value => typeof value === 'boolean' ? value : true,
	setting: {
		get title() { return localize('workbench.editor.showIcons.title', 'Workbench › Editor: Show Icons'); },
		get description() { return localize('workbench.editor.showIcons.description', 'Show file icons in editor tabs.'); },
		valueType: 'boolean',
	},
});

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
	fontAliasing: configurationRegistry.registerConfiguration<boolean>({
		key: FONT_ALIASING_SETTING,
		defaultValue: isMacintosh,
		scope: ConfigurationScope.APPLICATION,
		schema: { type: 'boolean' },
		parse: parseFontAliasing,
		setting: {
			included: isMacintosh || (isWindows && !isWeb),
			valueType: 'boolean',
			get title() { return localize('workbench.fontAliasing.title', 'Grayscale font smoothing'); },
			get description() {
				return isWindows
					? localize('workbench.fontAliasing.windows', 'Applies to the interface, editor, and terminal after restarting Ash.')
					: localize('workbench.fontAliasing.description', 'Applies to the interface, editor, and terminal.');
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
			included: !isWeb, valueType: 'number', minimum: 50, maximum: 100, control: 'percentage',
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
			get description() { return localize('workbench.editor.tabStyle.description', 'Choose full-height connected tabs or separate rounded tabs. Applies in editor windows when {0} is on.', '`#workbench.experimental.modernUI#`'); },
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
const legacyNewTabButton = 'workbench.editor.experimental.newTabButton';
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
}, {
	key: legacyNewTabButton,
	migrateFn(value, read) {
		if (typeof value !== 'boolean') return [];
		const changes: ConfigurationKeyValuePairs = [];
		if (read(EditorNewTabButtonConfiguration) === undefined) {
			changes.push([EditorNewTabButtonConfiguration, { value }]);
		}
		changes.push([legacyNewTabButton, { value: undefined }]);
		return changes;
	},
}]);
