import { localize } from '../../nls.js';
import { Emitter, type Event } from '../../base/common/event.js';
import { type IDisposable, toDisposable } from '../../base/common/lifecycle.js';
import { registerColor } from '../../platform/theme/common/colorUtils.js';
import { accentBackground, border, contrastBorder, descriptionForeground, errorForeground, foreground, selectionBackground, warningForeground } from '../../platform/theme/common/colors/baseColors.js';
import type { IColorTheme } from '../../platform/theme/common/themeService.js';

const colorOwner = 'workbench.shell';
const optionalColor = { dark: null, light: null, hcDark: null, hcLight: null };
const color = (id: string, dark: string, light: string, hcDark: string, hcLight: string, description: string): string =>
	registerColor(id, { dark, light, hcDark, hcLight }, { description, owner: colorOwner });
const alias = (id: string, value: string, description: string): string =>
	registerColor(id, { dark: value, light: value, hcDark: value, hcLight: value }, { description, owner: colorOwner });

alias('sectionHeader.foreground', descriptionForeground, 'Section header foreground.');
const workbenchBackground = color('workbench.background', '#1e1e1e', '#ffffff', '#000000', '#ffffff', 'Workbench root background.');
color('banner.background', '#263b50', '#e8f2fc', '#000000', '#ffffff', localize('banner.background', 'Background color of the window banner.'));
alias('banner.foreground', foreground, localize('banner.foreground', 'Text color of the window banner.'));
alias('banner.iconForeground', foreground, localize('banner.iconForeground', 'Icon color of the window banner.'));
color('notificationToast.errorIconForeground', '#ff7075', '#dc3545', errorForeground, errorForeground, localize('notificationToast.errorIconForeground', 'Error icon color in notification toasts.'));
color('notificationToast.warningIconForeground', '#ffb340', '#e8910c', warningForeground, warningForeground, localize('notificationToast.warningIconForeground', 'Warning icon color in notification toasts.'));
registerColor('editorGroup.border', {
	dark: border,
	light: border,
	hcDark: contrastBorder,
	hcLight: contrastBorder,
}, { description: 'Border between editor groups.', owner: colorOwner });
color('editorGroup.dropBackground', '#419bff1c', '#2677cb0f', '#00000000', '#ffffff00', localize('editorGroup.dropBackground', 'Background of the target area when dragging an editor.'));
color('editorGroup.dropHintBackground', '#1269c6', '#076acc', '#000000', '#ffffff', localize('editorGroup.dropHintBackground', 'Background of the editor group drop hint.'));
color('editorGroup.dropHintForeground', '#fafdff', '#ffffff', '#ffffff', '#000000', localize('editorGroup.dropHintForeground', 'Text and icon color of the editor group drop hint.'));
color('editor.tabBackground', '#252526', '#EEEEEE', '#000000', '#ffffff', 'Background for inactive Editor tabs.');
color('editorGroupHeader.tabsBackground', '#252526', '#F3F3F3', '#000000', '#ffffff', 'Background of the Editor tab strip.');
registerColor('tab.activeBackground', optionalColor, {
	description: localize('tab.activeBackground', 'Background of the active editor tab.'), owner: colorOwner,
});
registerColor('tab.activeForeground', optionalColor, {
	description: localize('tab.activeForeground', 'Foreground of the active editor tab.'), owner: colorOwner,
});
registerColor('modernTab.activeBackground', optionalColor, {
	description: localize('modernTab.activeBackground', 'Background of active tabs in the Modern layout.'), owner: colorOwner,
});
registerColor('modernTab.activeForeground', optionalColor, {
	description: localize('modernTab.activeForeground', 'Foreground of active tabs in the Modern layout.'), owner: colorOwner,
});
registerColor('modernEditorTab.activeBackground', optionalColor, {
	description: localize('modernEditorTab.activeBackground', 'Background of the active editor tab in the Modern layout.'), owner: colorOwner,
});
registerColor('modernEditorTab.activeForeground', optionalColor, {
	description: localize('modernEditorTab.activeForeground', 'Foreground of the active editor tab in the Modern layout.'), owner: colorOwner,
});
for (const [id, description] of [
	['tab.hoverBackground', localize('tab.hoverBackground', 'Background of an editor tab when hovered.')],
	['tab.hoverForeground', localize('tab.hoverForeground', 'Foreground of an editor tab when hovered.')],
	['modernTab.hoverBackground', localize('modernTab.hoverBackground', 'Background of hovered tabs in the Modern layout.')],
	['modernTab.hoverForeground', localize('modernTab.hoverForeground', 'Foreground of hovered tabs in the Modern layout.')],
	['modernEditorTab.inactiveBackground', localize('modernEditorTab.inactiveBackground', 'Background of inactive editor tabs in the Modern layout.')],
	['modernEditorTab.hoverBackground', localize('modernEditorTab.hoverBackground', 'Background of hovered editor tabs in the Modern layout.')],
	['modernEditorTab.hoverForeground', localize('modernEditorTab.hoverForeground', 'Foreground of hovered editor tabs in the Modern layout.')],
	['modernEditorTab.activeHoverBackground', localize('modernEditorTab.activeHoverBackground', 'Background of the active editor tab when hovered in the Modern layout.')],
	['modernEditorTab.activeActionBackground', localize('modernEditorTab.activeActionBackground', 'Background of actions on the active editor tab in the Modern layout.')],
	['modernEditorTab.activeHoverActionBackground', localize('modernEditorTab.activeHoverActionBackground', 'Background of actions on the hovered active editor tab in the Modern layout.')],
	['modernEditorTab.hoverActionBackground', localize('modernEditorTab.hoverActionBackground', 'Background of actions on a hovered editor tab in the Modern layout.')],
	['modernEditorTab.selectedActionBackground', localize('modernEditorTab.selectedActionBackground', 'Background of actions on selected editor tabs in the Modern layout.')],
	['panelTitle.connectedTabsBorder', localize('panelTitle.connectedTabsBorder', 'Outline of connected tabs in the panel.')],
	['sideBarTitle.connectedTabsBorder', localize('sideBarTitle.connectedTabsBorder', 'Outline of connected tabs in the side bars.')],
] as const) registerColor(id, optionalColor, { description, owner: colorOwner });

export const titleBarBackground = color('titleBar.background', workbenchBackground, '#FFFFFF', '#000000', '#ffffff', 'Title bar background.');
color('modernActivityBarItem.activeBackground', '#373737', '#e6e6e6', '#000000', '#ffffff', 'Selected Activity Bar item background.');
color('modernActivityBarItem.hoverBackground', '#333333', '#f0f0f0', '#000000', '#ffffff', 'Hovered Activity Bar item background.');
color('modernActivityBarItem.activeForeground', foreground, '#1f1f1f', foreground, foreground, 'Selected Activity Bar icon foreground.');
color('titleBar.foreground', foreground, '#1f1f1f', foreground, foreground, 'Title bar foreground.');
export const titleBarActionForeground = color('titleBar.actionForeground', '#b8b8b8', '#424242', foreground, foreground, 'Title bar action foreground.');
color('titleBar.hoverBackground', '#333333', '#e5e5e5', '#333333', '#dddddd', 'Hovered title bar item background.');
registerColor('commandCenter.foreground', { dark: foreground, light: '#424242', hcDark: '#ffffff', hcLight: '#000000' }, { description: 'Command Center search text and icon.', owner: colorOwner });
registerColor('commandCenter.background', { dark: '#2b2b2b', light: '#f6f6f6', hcDark: '#000000', hcLight: '#ffffff' }, { description: 'Command Center search background.', owner: colorOwner });
registerColor('commandCenter.border', { dark: '#454545', light: '#d0d0d0', hcDark: contrastBorder, hcLight: contrastBorder }, { description: 'Command Center search border.', owner: colorOwner });
registerColor('commandCenter.hoverBackground', { dark: '#333333', light: '#ebebeb', hcDark: '#333333', hcLight: '#dddddd' }, { description: 'Hovered Command Center search background.', owner: colorOwner });
registerColor('commandCenter.activeBorder', { dark: '#888888', light: '#888888', hcDark: contrastBorder, hcLight: contrastBorder }, { description: 'Active Command Center search border.', owner: colorOwner });

const sideBarBackground = color('sideBar.background', '#252526', '#F8F8F8', '#000000', '#ffffff', 'Primary side bar background.');
alias('sideBarStickyScroll.background', sideBarBackground, localize('sideBarStickyScroll.background', 'Background of sticky scroll in the side bar.'));
registerColor('sideBar.border', {
	dark: null,
	light: null,
	hcDark: contrastBorder,
	hcLight: contrastBorder,
}, { description: 'Border separating side bars from the main content.', owner: colorOwner });
registerColor('modernSideBar.background', optionalColor, {
	description: localize('modernSideBar.background', 'Background of both side bars in the Modern layout.'), owner: colorOwner,
});
registerColor('modernSideBar.foreground', optionalColor, {
	description: localize('modernSideBar.foreground', 'Foreground of both side bars in the Modern layout.'), owner: colorOwner,
});
registerColor('modernSideBar.border', optionalColor, {
	description: localize('modernSideBar.border', 'Border of both side bars in the Modern layout.'), owner: colorOwner,
});
alias('activityBar.background', sideBarBackground, 'Activity Bar background.');
color('activityBarBadge.background', accentBackground, accentBackground, '#000000', '#ffffff', 'Background color of Activity Bar notification badges.');
color('activityBarBadge.foreground', '#ffffff', '#ffffff', foreground, foreground, 'Text color of Activity Bar notification badges.');
alias('auxiliaryBar.background', sideBarBackground, 'Auxiliary side bar background.');
alias('panel.border', 'editorGroup.border', localize('panel.border', 'Border separating the panel from the editor area.'));
export const PANEL_BACKGROUND = alias('panel.background', sideBarBackground, 'Panel background.');
const emptyExplorerOpenFolderBackground = registerColor('files.emptyExplorerOpenFolderBackground', {
	dark: accentBackground, light: accentBackground,
	hcDark: selectionBackground, hcLight: selectionBackground,
}, { description: 'Background for the Empty Explorer Open Folder action.', owner: 'files.presentation' });
registerColor('files.emptyExplorerOpenFolderHoverBackground', {
	dark: emptyExplorerOpenFolderBackground, light: emptyExplorerOpenFolderBackground,
	hcDark: emptyExplorerOpenFolderBackground, hcLight: emptyExplorerOpenFolderBackground,
}, { description: 'Hovered background for the Empty Explorer Open Folder action.', owner: 'files.presentation' });
color('compositeBar.foreground', '#ffffff', '#1f1f1f', foreground, foreground, 'Active composite bar foreground.');
color('compositeBar.inactiveForeground', '#858585', '#616161', foreground, foreground, 'Inactive composite bar foreground.');

const statusBarForeground = color('statusBar.foreground', foreground, '#1f1f1f', foreground, foreground, 'Status bar foreground.');
color('statusBar.background', workbenchBackground, '#FFFFFF', '#000000', '#ffffff', 'Status bar background.');
const statusBarItemHoverForeground = alias('statusBarItem.hoverForeground', statusBarForeground, 'Hovered status bar item foreground.');
const statusBarItemHoverBackground = color(
	'statusBarItem.hoverBackground', '#5a5d5e50', '#5a5d5e29', '#333333', '#dddddd', 'Hovered status bar item background.',
);
alias('statusBarItem.compactHoverBackground', statusBarItemHoverBackground, 'Overlay for the hovered member of a compact status bar group.');
color('statusBarItem.activeBackground', '#37373d', '#dcdcdc', '#333333', '#dddddd', 'Pressed status bar item background.');
color('statusBarItem.remoteForeground', '#FFFFFF', '#FFFFFF', foreground, foreground, 'Remote status bar item foreground.');
alias('statusBarItem.remoteBackground', accentBackground, 'Remote status bar item background.');
alias('statusBarItem.remoteHoverForeground', statusBarItemHoverForeground, 'Hovered remote status bar item foreground.');
alias('statusBarItem.remoteHoverBackground', statusBarItemHoverBackground, 'Hovered remote status bar item background.');

/** Configuration value that delegates the active theme to the operating system. */
export const SystemColorThemePreference = 'system';

/** One caller-owned set of selectable themes that can be atomically replaced. */
export interface WorkbenchThemeRegistration extends IDisposable {
	replace(themes: readonly IColorTheme[]): void;
}

/**
 * Registry of complete color themes that can be selected by the workbench.
 *
 * Theme contributions must provide every color required by `IColorTheme`.
 */
export class WorkbenchThemeRegistry {
	private readonly _onDidChange = new Emitter<readonly IColorTheme[]>();
	private readonly themes = new Map<string, { readonly owner: object; readonly theme: IColorTheme; }>();

	readonly onDidChange: Event<readonly IColorTheme[]> = this._onDidChange.event;

	constructor(initialThemes: readonly IColorTheme[] = []) {
		const owner = Object.freeze({});
		this.validateReplacement(owner, initialThemes);
		for (const theme of initialThemes) this.themes.set(theme.id, { owner, theme });
	}

	registerColorTheme(theme: IColorTheme): IDisposable {
		return this.registerColorThemes([theme]);
	}

	registerColorThemes(themes: readonly IColorTheme[]): WorkbenchThemeRegistration {
		const owner = Object.freeze({});
		this.validateReplacement(owner, themes);
		this.replace(owner, themes);
		let disposed = false;
		const registration = toDisposable(() => {
			if (disposed) return;
			disposed = true;
			if (this.deleteOwner(owner)) this.publish();
		}) as WorkbenchThemeRegistration;
		registration.replace = replacement => {
			if (disposed) throw new ReferenceError('Workbench theme registration is already disposed');
			this.validateReplacement(owner, replacement);
			this.replace(owner, replacement);
		};
		return registration;
	}

	getColorTheme(id: string): IColorTheme | undefined {
		return this.themes.get(id)?.theme;
	}

	getColorThemes(): readonly IColorTheme[] {
		return Object.freeze([...this.themes.values()].map(entry => entry.theme));
	}

	private validateReplacement(owner: object, themes: readonly IColorTheme[]): void {
		if (!Array.isArray(themes)) throw new TypeError('Workbench color themes must be an array');
		const ids = new Set<string>();
		for (const theme of themes) {
			if (typeof theme !== 'object' || theme === null || !theme.id.trim()) throw new TypeError('Workbench color theme ID must not be empty');
			if (ids.has(theme.id)) throw new Error(`Workbench color theme is already registered: ${theme.id}`);
			ids.add(theme.id);
			const existing = this.themes.get(theme.id);
			if (existing && existing.owner !== owner) throw new Error(`Workbench color theme is already registered: ${theme.id}`);
		}
	}

	private replace(owner: object, themes: readonly IColorTheme[]): void {
		const changed = this.deleteOwner(owner) || themes.length > 0;
		for (const theme of themes) this.themes.set(theme.id, { owner, theme });
		if (changed) this.publish();
	}

	private deleteOwner(owner: object): boolean {
		let changed = false;
		for (const [id, entry] of this.themes) {
			if (entry.owner !== owner) continue;
			this.themes.delete(id);
			changed = true;
		}
		return changed;
	}

	private publish(): void {
		this._onDidChange.fire(this.getColorThemes());
	}
}

/** Color themes contributed by loaded extension and user resources. */
export const WorkbenchThemesRegistry = new WorkbenchThemeRegistry();

/** Theme preference used before persisted configuration has been loaded. */
export const defaultWorkbenchColorThemePreference =
	SystemColorThemePreference;

/** Resolves a validated theme identifier for a workbench window. */
export function getWorkbenchColorTheme(id: string): IColorTheme {
	const theme = WorkbenchThemesRegistry.getColorTheme(id);
	if (!theme) throw new Error(`Unknown workbench color theme: ${id}`);
	return theme;
}

/** Resolves a persisted theme preference against the current system scheme. */
export function resolveWorkbenchColorTheme(
	preference: string,
	systemPrefersDark: boolean,
): IColorTheme {
	if (preference === SystemColorThemePreference) {
		return getWorkbenchColorTheme(systemPrefersDark ? 'ash-dark' : 'ash-light');
	}
	return getWorkbenchColorTheme(preference);
}
