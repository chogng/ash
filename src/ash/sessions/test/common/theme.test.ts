import '../../../workbench/common/theme.js';
import '../../../workbench/contrib/preferences/common/settingsEditorColorRegistry.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Color } from '../../../base/common/color.js';
import { mixColor } from '../../../platform/theme/common/colorRegistry.js';
import { createColorTheme, darkColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme, lightColorTheme } from '../../../platform/theme/common/colorTheme.js';
import { border, contrastBorder, descriptionForeground, foreground, mutedForeground, widgetBorder, widgetShadow } from '../../../platform/theme/common/colors/baseColors.js';
import { dialogBackground, dialogShadow, hoverBackground, hoverShadow, textCodeBlockBackground } from '../../../platform/theme/common/colors/componentColors.js';
import { editorBackground, widgetBackground as editorWidgetBackground } from '../../../platform/theme/common/colors/editorColors.js';
import { inputBackground, inputBorder } from '../../../platform/theme/common/colors/inputColors.js';
import { menuBackground, menuForeground } from '../../../platform/theme/common/colors/menuColors.js';
import { quickInputBackground } from '../../../platform/theme/common/colors/quickpickColors.js';
import { ColorScheme } from '../../../platform/theme/common/theme.js';
import { deriveSessionsPalette, getSessionsWindowColorOverrides, sessionsConversationBackground } from '../../../workbench/contrib/sessions/common/theme.js';

function applyWindowOverrides(base = darkColorTheme, backgroundColor: 'warm' | 'cool' = 'warm') {
	const overrides = getSessionsWindowColorOverrides(base, backgroundColor);
	return createColorTheme({
		baseTheme: base,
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
	const ink = resolved.getColor(foreground)!;
	assert.equal(resolved.getColorCss(descriptionForeground), '#a5a5a4');
	assert.equal(resolved.getColorCss(mutedForeground), '#878786');
	for (const [id, opacity] of [['sessions.selectionBackground', 0.13], [border, 0.086], [inputBorder, 0.11], [widgetBorder, 0.13]] as const) {
		assert.ok(resolved.getColor(id)!.equals(ink.transparent(opacity)), id);
	}
	assert.equal(resolved.getColorCss('sessions.raisedHighlight'), Color.Format.CSS.formatHexA(Color.white.transparent(0.09), true));
	assert.equal(resolved.getColorCss(widgetShadow), Color.Format.CSS.formatHexA(Color.black.transparent(0.65), true));
	assert.equal(resolved.getColorCss(dialogShadow), Color.Format.CSS.formatHexA(Color.black.transparent(0.72), true));
	assert.equal(resolved.getColorCss(hoverShadow), Color.Format.CSS.formatHexA(Color.black.transparent(0.55), true));
	assert.equal(resolved.getColorCss('sessions.inputShadow'), '#000000');
});

test('Agent Window interaction colors preserve the stock appearance while compositing over artwork', () => {
	for (const [theme, hover, selection] of [
		[lightColorTheme, '#f2f2f2', '#d4d4d4'],
		[darkColorTheme, '#222221', '#2c2c2a'],
	] as const) {
		const resolved = applyWindowOverrides(theme);
		const background = resolved.getColor(sessionsConversationBackground)!;
		for (const [id, reference] of [['list.hoverBackground', hover], ['tabList.activeBackground', selection], ['list.activeSelectionBackground', selection]]) {
			const overlay = resolved.getColor(id)!;
			assert.ok(overlay.rgba.a > 0 && overlay.rgba.a < 1);
			const actual = mixColor(background, overlay, overlay.rgba.a).rgba;
			const expected = Color.fromHex(reference).rgba;
			for (const channel of ['r', 'g', 'b'] as const) assert.ok(Math.abs(actual[channel] - expected[channel]) <= 2, id);
		}
	}
});

test('changing either seed derives every neutral surface and explicit overrides remain authoritative', () => {
	const colors = { foreground: '#152245', 'editor.background': '#e1f6ff', 'list.hoverBackground': '#12345678', 'sessions.selectionBackground': '#abcdef40' };
	const base = createColorTheme({ ...lightColorTheme, colorOverrides: colors });
	const resolved = applyWindowOverrides(base);
	const palette = deriveSessionsPalette(Color.fromHex(colors['editor.background']), Color.fromHex(colors.foreground));
	for (const id of ['sessions.surface.background', 'sessions.raisedBackground', 'sessions.divider', 'sessions.raisedBorder', 'description.foreground', 'muted.foreground']) {
		assert.ok(resolved.getColor(id)!.equals(palette[id]), id);
	}
	assert.equal(resolved.getColorCss('list.hoverBackground'), '#12345678');
	assert.equal(resolved.getColorCss('tabList.activeBackground'), '#abcdef40');
	assert.equal(resolved.getColorCss('sessions.page.foreground'), colors.foreground);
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
	const resolved = applyWindowOverrides(customized);
	assert.equal(resolved.getColorCss(menuBackground), '#222323');
	assert.equal(resolved.getColorCss(sessionsConversationBackground), '#121314');
	assert.equal(resolved.getColorCss('sessions.surface.background'), '#202122');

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
