import '../../../workbench/common/theme.js';
import '../../../workbench/contrib/preferences/common/settingsEditorColorRegistry.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Color } from '../../../base/common/color.js';
import { createColorTheme, darkColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme, lightColorTheme } from '../../../platform/theme/common/colorTheme.js';
import { border, contrastBorder, descriptionForeground, foreground, mutedForeground, widgetBorder, widgetShadow } from '../../../platform/theme/common/colors/baseColors.js';
import { dialogBackground, dialogShadow, hoverBackground, hoverShadow, textCodeBlockBackground } from '../../../platform/theme/common/colors/componentColors.js';
import { editorBackground, widgetBackground as editorWidgetBackground } from '../../../platform/theme/common/colors/editorColors.js';
import { inputBackground, inputBorder } from '../../../platform/theme/common/colors/inputColors.js';
import { menuBackground, menuForeground } from '../../../platform/theme/common/colors/menuColors.js';
import { quickInputBackground } from '../../../platform/theme/common/colors/quickpickColors.js';
import { ColorScheme } from '../../../platform/theme/common/theme.js';
import { getSessionsWindowColorOverrides, sessionsConversationBackground } from '../../../workbench/contrib/sessions/common/theme.js';

function applyWindowOverrides(base = darkColorTheme, backgroundColor: 'warm' | 'cool' = 'warm') {
	const overrides = getSessionsWindowColorOverrides(base, backgroundColor);
	return createColorTheme({
		id: base.id,
		label: base.label,
		colorScheme: base.colorScheme,
		colorOverrides: overrides,
	});
}

test('Agent Window Ash Dark layers content, sidebar, and raised surfaces without altering IDE defaults', () => {
	assert.equal(darkColorTheme.getColorCss(editorBackground), '#1e1e1e');
	assert.equal(darkColorTheme.getColorCss('sideBar.background'), '#252526');

	const resolved = applyWindowOverrides(darkColorTheme);
	assert.equal(resolved.getColorCss(editorBackground), '#0f0f0e');
	assert.equal(resolved.getColorCss(sessionsConversationBackground), '#0f0f0e');
	assert.equal(resolved.getColorCss('workbench.background'), '#0f0f0e');
	assert.equal(resolved.getColorCss('titleBar.background'), '#0f0f0e');
	assert.equal(resolved.getColorCss('auxiliaryBar.background'), '#0f0f0e');
	assert.equal(resolved.getColorCss('sideBar.background'), '#171716');
	assert.equal(resolved.getColorCss(textCodeBlockBackground), '#171716');
	for (const id of [menuBackground, quickInputBackground, dialogBackground, hoverBackground, editorWidgetBackground, inputBackground, 'sessions.raisedBackground']) {
		assert.equal(resolved.getColorCss(id), '#1f1f1e', `expected raised surface for ${id}`);
	}
	assert.equal(resolved.getColorCss(foreground), '#ececeb');
	assert.equal(resolved.getColorCss(menuForeground), '#ececeb');
	assert.equal(resolved.getColorCss(descriptionForeground), '#a6a6a3');
	assert.equal(resolved.getColorCss(mutedForeground), '#888885');
	assert.equal(resolved.getColorCss('sessions.selectionBackground'), '#2c2c2a');
	assert.equal(resolved.getColorCss(border), Color.Format.CSS.formatHexA(Color.white.transparent(0.08), true));
	assert.equal(resolved.getColorCss(inputBorder), Color.Format.CSS.formatHexA(Color.white.transparent(0.1), true));
	assert.equal(resolved.getColorCss(widgetBorder), Color.Format.CSS.formatHexA(Color.white.transparent(0.12), true));
	assert.equal(resolved.getColorCss('sessions.raisedHighlight'), Color.Format.CSS.formatHexA(Color.white.transparent(0.09), true));
	assert.equal(resolved.getColorCss(widgetShadow), Color.Format.CSS.formatHexA(Color.black.transparent(0.65), true));
	assert.equal(resolved.getColorCss(dialogShadow), Color.Format.CSS.formatHexA(Color.black.transparent(0.72), true));
	assert.equal(resolved.getColorCss(hoverShadow), Color.Format.CSS.formatHexA(Color.black.transparent(0.55), true));
	assert.equal(resolved.getColorCss('sessions.inputShadow'), '#000000');
});

test('Agent Window Ash Dark preserves user color customizations and third-party dark themes', () => {
	const customized = createColorTheme({
		id: darkColorTheme.id,
		label: darkColorTheme.label,
		colorScheme: ColorScheme.Dark,
		colorOverrides: {
			[editorBackground]: '#121314',
			'sideBar.background': '#202122',
			[descriptionForeground]: '#9098a0',
		},
	});
	const overrides = getSessionsWindowColorOverrides(customized, 'warm')!;
	assert.equal(overrides[editorBackground], undefined);
	assert.equal(overrides['sideBar.background'], undefined);
	assert.equal(overrides[descriptionForeground], undefined);
	assert.equal(overrides['sessions.page.descriptionForeground'], descriptionForeground);
	assert.equal(overrides[menuBackground], '#1f1f1e');

	const thirdParty = createColorTheme({
		id: 'custom-dark-theme',
		label: 'Custom Dark',
		colorScheme: ColorScheme.Dark,
	});
	const thirdPartyOverrides = getSessionsWindowColorOverrides(thirdParty, 'warm')!;
	assert.equal(thirdPartyOverrides[editorBackground], undefined);
	assert.equal(thirdPartyOverrides['sideBar.background'], undefined);
	assert.equal(thirdPartyOverrides[menuBackground], undefined);
});

test('Raised highlight stays off in light and high contrast themes', () => {
	assert.equal(getSessionsWindowColorOverrides(highContrastDarkColorTheme, 'warm'), undefined);
	assert.equal(getSessionsWindowColorOverrides(highContrastLightColorTheme, 'warm'), undefined);
	assert.equal(highContrastDarkColorTheme.getColor('sessions.raisedHighlight'), undefined);
	assert.equal(highContrastLightColorTheme.getColor('sessions.raisedHighlight'), undefined);

	const light = applyWindowOverrides(lightColorTheme, 'warm');
	assert.equal(light.getColor('sessions.raisedHighlight'), undefined);
	assert.equal(light.getColorCss(sessionsConversationBackground), '#fdfcfb');
	assert.equal(light.getColorCss('sideBar.background'), '#f5f3f0');
	assert.equal(applyWindowOverrides(lightColorTheme, 'cool').getColorCss('sideBar.background'), '#fafafa');
});

test('Agent Window dividers and raised borders resolve from the window foreground and respect explicit theme colors', () => {
	for (const theme of [applyWindowOverrides(lightColorTheme), applyWindowOverrides(darkColorTheme)]) {
		assert.equal(theme.getColorCss('sessions.surface.background'), theme.getColorCss('sideBar.background'));
		const ink = theme.getColor(foreground)!;
		assert.ok(theme.getColor('sessions.divider')!.equals(ink.transparent(0.14)));
		assert.ok(theme.getColor('sessions.raisedBorder')!.equals(ink.transparent(0.2)));
	}
	for (const theme of [highContrastLightColorTheme, highContrastDarkColorTheme]) {
		assert.equal(theme.getColorCss('sessions.divider'), theme.getColorCss(contrastBorder));
		assert.equal(theme.getColorCss('sessions.raisedBorder'), theme.getColorCss(contrastBorder));
	}
	const custom = createColorTheme({
		...lightColorTheme,
		colorOverrides: { 'sideBar.border': '#123456', 'sessions.divider': '#654321' },
	});
	assert.equal(getSessionsWindowColorOverrides(custom, 'warm')!['sessions.divider'], undefined);
});
