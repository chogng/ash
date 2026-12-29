import { Color } from '../../../../base/common/color.js';
import { darkColorTheme, lightColorTheme } from '../../../../platform/theme/common/colorTheme.js';
import type { ColorDefaults, ColorValue } from '../../../../platform/theme/common/colorRegistry.js';
import { mix, registerColor, transparent } from '../../../../platform/theme/common/colorUtils.js';
import { inputBackground, inputBorder, primaryButtonBackground } from '../../../../platform/theme/common/colors/inputColors.js';
import { actionBarToggledBackground, dialogBackground, dialogShadow, hoverBackground, hoverBorder, hoverShadow, tabListActiveBackground, textCodeBlockBackground, toolbarHoverBackground } from '../../../../platform/theme/common/colors/componentColors.js';
import { accentForeground, border, contrastBorder, descriptionForeground, foreground, mutedForeground, widgetBorder, widgetShadow } from '../../../../platform/theme/common/colors/baseColors.js';
import { editorBackground, widgetBackground as editorWidgetBackground } from '../../../../platform/theme/common/colors/editorColors.js';
import { menuBackground, menuForeground, menuHoverBackground } from '../../../../platform/theme/common/colors/menuColors.js';
import { quickInputBackground } from '../../../../platform/theme/common/colors/quickpickColors.js';
import { chartsBlue, chartsGreen, chartsOrange, chartsPurple, chartsRed, chartsYellow } from '../../../../platform/theme/common/colors/chartsColors.js';
import { listActiveSelectionBackground, listActiveSelectionForeground, listInactiveSelectionBackground } from '../../../../platform/theme/common/colors/listColors.js';
import { ColorScheme } from '../../../../platform/theme/common/theme.js';
import type { IColorTheme } from '../../../../platform/theme/common/themeService.js';
import { localize } from '../../../../nls.js';
import type { SessionsBackgroundColor } from '../../../services/sessions/common/configuration.js';
import type { ChatCreationKind } from '../../../services/sessions/common/session.js';

// Sessions-only colors stay here; Agent colors shared by both windows belong in workbench/common/agentsColors.ts.
export const sessionsConversationBackground = registerColor('sessions.conversation.background', {
	dark: editorBackground,
	light: '#fdfcfb',
	hcDark: editorBackground,
	hcLight: editorBackground,
}, {
	description: localize('sessions.conversation.background', 'Background of the main chat in the Sessions window.'),
	owner: 'sessions.chat',
});

registerColor('sessions.surface.background', {
	dark: 'sideBar.background', light: 'sideBar.background', hcDark: 'sideBar.background', hcLight: 'sideBar.background',
}, {
	description: localize('sessions.surface.background', 'Background of the navigation and tool surfaces over an Agent Window scene.'),
	owner: 'sessions',
});

const sessionsDivider = registerColor('sessions.divider', {
	dark: transparent(foreground, 0.14), light: transparent(foreground, 0.14), hcDark: contrastBorder, hcLight: contrastBorder,
}, {
	description: localize('sessions.divider', 'Separators between panes, headers and footers in the Agent Window.'),
	owner: 'sessions',
});

/** Keep shared Workbench controls on the Agent Window palette without changing IDE defaults. */
export function getSessionsWindowColorOverrides(theme: IColorTheme, backgroundColor: SessionsBackgroundColor): Readonly<Record<string, ColorValue>> | undefined {
	const scheme = theme.colorScheme;
	if (scheme !== ColorScheme.Light && scheme !== ColorScheme.Dark) return undefined;
	const overrides: Record<string, ColorValue> = {
		[actionBarToggledBackground]: sessionsSelectionBackground,
		[tabListActiveBackground]: sessionsSelectionBackground,
		[listActiveSelectionBackground]: sessionsSelectionBackground,
		[listInactiveSelectionBackground]: sessionsSelectionBackground,
		[listActiveSelectionForeground]: foreground,
		'settings.headerForeground': pageForeground,
		'settings.itemSeparator': pageSeparator,
	};
	if (theme.defines('sideBar.border') && !theme.defines(sessionsDivider)) overrides[sessionsDivider] = 'sideBar.border';
	if (scheme === ColorScheme.Light) {
		// Window overrides run after customization. Only replace the stock Ash Light values.
		if (theme.id === lightColorTheme.id) {
			if (theme.getColorCss(foreground) === lightColorTheme.getColorCss(foreground)) {
				// Resolve the page color once so pages don't darken the window foreground again.
				overrides[foreground] = lightColorTheme.getColor(pageForeground)!;
				if (!theme.defines(pageForeground)) overrides[pageForeground] = foreground;
			}
			if (theme.defines(descriptionForeground) && !theme.defines(pageDescriptionForeground)) {
				overrides[pageDescriptionForeground] = descriptionForeground;
			}
			if (theme.getColorCss('sideBar.background') === lightColorTheme.getColorCss('sideBar.background')) {
				overrides['sideBar.background'] = backgroundColor === 'warm' ? '#f5f3f0' : '#fafafa';
			}
			if (theme.getColorCss(menuForeground) === lightColorTheme.getColorCss(menuForeground)) {
				overrides[menuForeground] = '#1a1a1a';
			}
		}
		overrides[editorBackground] = sessionsConversationBackground;
		overrides['auxiliaryBar.background'] = sessionsConversationBackground;
		if (backgroundColor === 'cool') overrides[sessionsConversationBackground] = Color.white;
	} else if (theme.id === darkColorTheme.id) {
		// Window overrides run after customization. Only replace the stock Ash Dark values.
		for (const [id, value] of Object.entries(getSessionsDarkPalette())) {
			const stock = darkColorTheme.getColorCss(id);
			if (stock !== undefined && theme.getColorCss(id) === stock) overrides[id] = value;
		}
		if (theme.defines(descriptionForeground) && !theme.defines(pageDescriptionForeground)) {
			overrides[pageDescriptionForeground] = descriptionForeground;
		}
	}
	return overrides;
}

/** Content is darkest, the sidebar one step lighter, and raised surfaces lighter again. */
function getSessionsDarkPalette(): Readonly<Record<string, ColorValue>> {
	const content = '#0f0f0e';
	const sidebar = '#171716';
	const raised = '#1f1f1e';
	const hover = transparent(Color.white, 0.08);
	return {
		[foreground]: '#ececeb',
		[descriptionForeground]: '#a6a6a3',
		[mutedForeground]: '#888885',
		[menuForeground]: '#ececeb',
		'titleBar.foreground': '#ececeb',
		'titleBar.actionForeground': '#a6a6a3',
		'statusBar.foreground': '#ececeb',
		[editorBackground]: content,
		'workbench.background': content,
		'auxiliaryBar.background': content,
		'titleBar.background': content,
		'statusBar.background': content,
		'sideBar.background': sidebar,
		'activityBar.background': sidebar,
		'panel.background': sidebar,
		'editor.tabBackground': sidebar,
		'editorGroupHeader.tabsBackground': sidebar,
		[textCodeBlockBackground]: sidebar,
		[menuBackground]: raised,
		[quickInputBackground]: raised,
		[dialogBackground]: raised,
		[hoverBackground]: raised,
		[editorWidgetBackground]: raised,
		[inputBackground]: raised,
		[sessionsRaisedBackground]: raised,
		[border]: transparent(Color.white, 0.08),
		[inputBorder]: transparent(Color.white, 0.1),
		[widgetBorder]: transparent(Color.white, 0.12),
		[widgetShadow]: transparent(Color.black, 0.65),
		[dialogShadow]: transparent(Color.black, 0.72),
		[hoverShadow]: transparent(Color.black, 0.55),
		[sessionsInputShadow]: Color.black,
		[sessionsSelectionBackground]: '#2c2c2a',
		[menuHoverBackground]: hover,
		'titleBar.hoverBackground': hover,
		[toolbarHoverBackground]: hover,
	};
}

// Sessions keeps black tooltips in every theme; the shared hover defaults belong to Workbench.
registerColor('sessions.tooltip.background', {
	dark: '#000000',
	light: '#000000',
	hcDark: '#000000',
	hcLight: '#000000',
}, { description: 'Background of tooltips in the Sessions window.', owner: 'sessions' });

registerColor('sessions.tooltip.foreground', {
	dark: '#ffffff',
	light: '#ffffff',
	hcDark: '#ffffff',
	hcLight: '#ffffff',
}, { description: 'Text color of tooltips in the Sessions window.', owner: 'sessions' });

registerColor('sessions.tooltip.border', {
	dark: hoverBorder,
	light: hoverBorder,
	hcDark: '#ffffff',
	hcLight: '#ffffff',
}, { description: 'Border of tooltips in the Sessions window.', owner: 'sessions' });

export const sessionsAccentGlow = registerColor('sessions.accentGlow', {
	dark: transparent(primaryButtonBackground, 0.16),
	light: transparent(primaryButtonBackground, 0.16),
	hcDark: null,
	hcLight: null,
}, { description: 'Glow around the sessions title bar accent.', owner: 'sessions.titlebar', needsTransparency: true });

// Sessions keeps navigation foregrounds stable; hover and selection change the background.
registerColor('sessions.activityBar.foreground', {
	dark: '#ffffff',
	light: '#000000',
	hcDark: '#ffffff',
	hcLight: '#000000',
}, { description: 'Activity Bar icon and label color in the Sessions window.', owner: 'sessions.activitybar' });

// Retain the legacy inactive color registration for existing product themes.
registerColor('sessions.activityBar.inactiveForeground', {
	dark: '#999999',
	light: '#808080',
	hcDark: '#ffffff',
	hcLight: '#000000',
}, { description: 'Unselected Activity Bar icon color in the Sessions window.', owner: 'sessions.activitybar' });

const sessionsSelectionBackground = registerColor('sessions.selectionBackground', {
	dark: '#414141',
	light: '#d4d4d4',
	hcDark: '#333333',
	hcLight: '#dddddd',
}, { description: 'Selected item background in the Sessions window.', owner: 'sessions' });

registerColor('sessions.checkbox.checkedBackground', {
	dark: '#257de0', light: '#257de0', hcDark: foreground, hcLight: foreground,
}, { description: 'Background of checked boxes in the Agent Window.', owner: 'sessions' });

registerColor('sessions.checkbox.checkedHoverBackground', {
	dark: '#2370cd', light: '#2370cd', hcDark: foreground, hcLight: foreground,
}, { description: 'Background of hovered checked boxes in the Agent Window.', owner: 'sessions' });

// Mix before CSS serialization, which rounds a 2.5% alpha to 3%.
registerColor('sessions.settings.searchBackground', {
	dark: mix('sideBar.background', Color.white, 0.04),
	light: mix('sideBar.background', Color.black, 0.025),
	hcDark: inputBackground,
	hcLight: inputBackground,
}, { description: 'Background of the search field in the Agent Window.', owner: 'sessions' });

registerColor('sessions.settings.searchHoverBackground', {
	dark: mix('sideBar.background', Color.white, 0.06),
	light: mix('sideBar.background', Color.black, 0.04),
	hcDark: inputBackground,
	hcLight: inputBackground,
}, { description: 'Background of the hovered search field in the Agent Window.', owner: 'sessions' });

const pageForeground = registerColor('sessions.page.foreground', {
	dark: mix(foreground, Color.white, 0.75),
	light: mix(foreground, Color.black, 0.56),
	hcDark: foreground,
	hcLight: foreground,
}, {
	description: localize('sessions.page.foreground', 'Text color of headings, labels and body text on Agent Window pages.'),
	owner: 'sessions',
});

const pageDescription = mix(descriptionForeground, mutedForeground, 0.75);
const pageDescriptionForeground = registerColor('sessions.page.descriptionForeground', {
	dark: pageDescription,
	light: pageDescription,
	hcDark: descriptionForeground,
	hcLight: descriptionForeground,
}, {
	description: localize('sessions.page.descriptionForeground', 'Text color of descriptions on Agent Window pages.'),
	owner: 'sessions',
});

const pageSeparator = registerColor('sessions.page.separator', {
	dark: transparent(foreground, 0.09),
	light: transparent(foreground, 0.085),
	hcDark: contrastBorder,
	hcLight: contrastBorder,
}, {
	description: localize('sessions.page.separator', 'Color of dividers between items on Agent Window pages.'),
	owner: 'sessions',
});

// Input cards keep their elevation when a theme changes the shadow of general floating widgets.
const sessionsInputShadow = registerColor('sessions.inputShadow', {
	dark: '#00000066',
	light: '#00000029',
	hcDark: null,
	hcLight: null,
}, { description: 'Shadow around the Sessions input card.', owner: 'sessions.chat' });

export const sessionsRaisedBackground = registerColor('sessions.raisedBackground', {
	dark: inputBackground,
	light: inputBackground,
	hcDark: inputBackground,
	hcLight: inputBackground,
}, {
	description: localize('sessions.raisedBackground', 'Background of the input card and other raised surfaces in the Agent Window.'),
	owner: 'sessions',
});

registerColor('sessions.raisedBorder', {
	dark: transparent(foreground, 0.2), light: transparent(foreground, 0.2), hcDark: contrastBorder, hcLight: contrastBorder,
}, {
	description: localize('sessions.raisedBorder', 'Border of the input card and other raised surfaces in the Agent Window.'),
	owner: 'sessions',
});

// Dark surfaces read as raised through a lit top edge; light and high contrast themes rely on borders.
registerColor('sessions.raisedHighlight', {
	dark: transparent(Color.white, 0.09),
	light: null,
	hcDark: null,
	hcLight: null,
}, {
	description: localize('sessions.raisedHighlight', 'Highlight along the top edge of raised surfaces in the Agent Window.'),
	owner: 'sessions',
	needsTransparency: true,
});

registerColor('sessions.modelPicker.maximumForeground', {
	dark: '#bf9aff', light: '#8242e3', hcDark: accentForeground, hcLight: accentForeground,
}, { description: localize('sessions.modelPicker.maximumForeground', 'Text color of an emphasized model preset.'), owner: 'sessions.chat' });

registerColor('sessions.modelPicker.maximumBackground', {
	dark: '#a660ff', light: '#924ff7', hcDark: primaryButtonBackground, hcLight: primaryButtonBackground,
}, { description: localize('sessions.modelPicker.maximumBackground', 'Main fill color of an emphasized model preset.'), owner: 'sessions.chat' });

registerColor('sessions.modelPicker.maximumBackgroundAccent', {
	dark: '#7777ff', light: '#6670f7', hcDark: primaryButtonBackground, hcLight: primaryButtonBackground,
}, { description: localize('sessions.modelPicker.maximumBackgroundAccent', 'Gradient accent color of an emphasized model preset.'), owner: 'sessions.chat' });

// Each artifact type can be customized without recoloring charts or file icons.
function registerArtifactColor(kind: ChatCreationKind, base: ColorValue, overrides: Partial<ColorDefaults> = {}): void {
	registerColor(`sessions.artifact.${kind}IconForeground`, {
		dark: base, light: base, hcDark: base, hcLight: base, ...overrides,
	}, { description: `Foreground of the ${kind} artifact icon in the Agent Window.`, owner: 'sessions.artifact' });
}

// The high-contrast dark chart palette uses yellow for both blue and yellow.
registerArtifactColor('docs', chartsBlue, { hcDark: '#75bcff' });
registerArtifactColor('slides', chartsOrange);
registerArtifactColor('design', chartsPurple);
registerArtifactColor('sheet', chartsGreen, { light: mix(chartsGreen, chartsBlue, 0.25) });
registerArtifactColor('whiteboard', chartsYellow);
registerArtifactColor('data', chartsRed);
registerArtifactColor('motion', mix(chartsBlue, chartsGreen, 0.5), { hcDark: '#64e8e4', hcLight: '#005854' });

registerColor('sessions.artifact.whiteboardIconBackground', {
	dark: mix(editorBackground, '#fff0a6', 0.28),
	light: mix(editorBackground, '#fff0a6', 0.28),
	hcDark: editorBackground,
	hcLight: editorBackground,
}, { description: 'Background of the whiteboard icon in the Agent Window.', owner: 'sessions.artifact' });
