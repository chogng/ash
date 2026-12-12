import { Color } from '../../base/common/color.js';
import type { ColorValue } from '../../platform/theme/common/colorRegistry.js';
import { mix, registerColor, transparent } from '../../platform/theme/common/colorUtils.js';
import { primaryButtonBackground } from '../../platform/theme/common/colors/inputColors.js';
import { actionBarToggledBackground, hoverBorder, tabListActiveBackground } from '../../platform/theme/common/colors/componentColors.js';
import { accentForeground, foreground } from '../../platform/theme/common/colors/baseColors.js';
import { editorBackground } from '../../platform/theme/common/colors/editorColors.js';
import { listActiveSelectionBackground, listActiveSelectionForeground, listInactiveSelectionBackground } from '../../platform/theme/common/colors/listColors.js';
import { ColorScheme } from '../../platform/theme/common/theme.js';
import { localize } from '../../nls.js';
import type { SessionsBackgroundColor } from './configuration.js';

// Sessions-only colors stay here; Agent colors shared by both windows belong in workbench/common/agentsColors.ts.
export const sessionsConversationBackground = registerColor('sessions.conversation.background', {
	dark: editorBackground,
	light: '#fdfcfb',
	hcDark: editorBackground,
	hcLight: editorBackground,
}, {
	description: localize('sessions.conversation.background', 'Background of the main conversation in the Sessions window.'),
	owner: 'sessions.chat',
});

/** Keep shared Workbench controls on the Agent Window palette without changing IDE defaults. */
export function getSessionsWindowColorOverrides(scheme: ColorScheme, backgroundColor: SessionsBackgroundColor): Readonly<Record<string, ColorValue>> | undefined {
	if (scheme !== ColorScheme.Light && scheme !== ColorScheme.Dark) return undefined;
	const overrides: Record<string, ColorValue> = {
		[actionBarToggledBackground]: sessionsSelectionBackground,
		[tabListActiveBackground]: sessionsSelectionBackground,
		[listActiveSelectionBackground]: sessionsSelectionBackground,
		[listInactiveSelectionBackground]: sessionsSelectionBackground,
		[listActiveSelectionForeground]: foreground,
		'settings.headerForeground': scheme === ColorScheme.Light ? mix(foreground, Color.black, 0.55) : mix(foreground, Color.white, 0.75),
		'settings.itemSeparator': transparent(foreground, scheme === ColorScheme.Light ? 0.05 : 0.09),
	};
	if (scheme === ColorScheme.Light) {
		overrides[editorBackground] = sessionsConversationBackground;
		overrides['auxiliaryBar.background'] = sessionsConversationBackground;
		if (backgroundColor === 'cool') overrides[sessionsConversationBackground] = Color.white;
	}
	return overrides;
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

registerColor(
	'sessions.customize.cardNameForeground',
	{ dark: '#eeeeee', light: '#202020', hcDark: foreground, hcLight: foreground },
	{
		description: localize(
			'sessions.customize.cardNameForeground',
			'Text color of resource names in Customize cards.',
		),
		owner: 'sessions.customize',
	},
);

registerColor(
	'sessions.customize.cardDescriptionForeground',
	{ dark: '#a0a0a0', light: '#707070', hcDark: foreground, hcLight: foreground },
	{
		description: localize(
			'sessions.customize.cardDescriptionForeground',
			'Text color of descriptions in Customize cards.',
		),
		owner: 'sessions.customize',
	},
);

// Input cards keep their elevation when a theme changes the shadow of general floating widgets.
registerColor('sessions.inputShadow', {
	dark: '#00000066',
	light: '#00000029',
	hcDark: null,
	hcLight: null,
}, { description: 'Shadow around the Sessions input card.', owner: 'sessions.chat' });

registerColor('sessions.modelPicker.maximumForeground', {
	dark: '#bf9aff', light: '#8242e3', hcDark: accentForeground, hcLight: accentForeground,
}, { description: localize('sessions.modelPicker.maximumForeground', 'Text color of an emphasized model preset.'), owner: 'sessions.chat' });

registerColor('sessions.modelPicker.maximumBackground', {
	dark: '#a660ff', light: '#924ff7', hcDark: primaryButtonBackground, hcLight: primaryButtonBackground,
}, { description: localize('sessions.modelPicker.maximumBackground', 'Main fill color of an emphasized model preset.'), owner: 'sessions.chat' });

registerColor('sessions.modelPicker.maximumBackgroundAccent', {
	dark: '#7777ff', light: '#6670f7', hcDark: primaryButtonBackground, hcLight: primaryButtonBackground,
}, { description: localize('sessions.modelPicker.maximumBackgroundAccent', 'Gradient accent color of an emphasized model preset.'), owner: 'sessions.chat' });

registerColor('sessions.artifact.whiteboardIconBackground', {
	dark: mix(editorBackground, '#fff0a6', 0.28),
	light: mix(editorBackground, '#fff0a6', 0.28),
	hcDark: editorBackground,
	hcLight: editorBackground,
}, { description: 'Background of the whiteboard icon in the Agent Window.', owner: 'sessions.artifact' });
