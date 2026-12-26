import { registerColor, transparent } from '../colorUtils.js';
import { localize } from '../../../../nls.js';
import { contrastBorder, focusBorder, foreground, selectionBackground, selectionForeground } from './baseColors.js';
import { listHoverBackground } from './listColors.js';

const owner = 'platform.theme.menu';
const color = (id: string, dark: string, light: string, hcDark: string, hcLight: string, description: string): string =>
	registerColor(id, { dark, light, hcDark, hcLight }, { description, owner });
const alias = (id: string, value: string, highContrastValue: string, description: string): string => registerColor(id, {
	dark: value, light: value, hcDark: highContrastValue, hcLight: highContrastValue,
}, { description, owner });

export const menuForeground = color('menu.foreground', '#cccccc', '#000000', foreground, foreground, 'Command menu item foreground.');
export const menuSelectionForeground = alias('menu.selectionForeground', foreground, selectionForeground, 'Selected menu item foreground.');
export const menuSelectionBackground = alias('menu.selectionBackground', listHoverBackground, selectionBackground, 'Selected menu item background.');
export const menuBackground = color('menu.background', '#252526', '#ffffff', '#000000', '#ffffff', 'Command menu background.');
export const menuSeparatorBackground = registerColor('menu.separatorBackground', {
	dark: transparent(foreground, 0.2), light: transparent(foreground, 0.2),
	hcDark: contrastBorder, hcLight: contrastBorder,
}, { description: 'Color of the separator between groups of menu items.', owner });
export const menuHoverBackground = color('menu.hoverBackground', '#45454b', '#e2e2e4', '#333333', '#dddddd', 'Hovered command menu item background.');

export const menuSelectionBorder = registerColor('menu.selectionBorder', { dark: null, light: null, hcDark: focusBorder, hcLight: focusBorder }, { description: localize('menu.selectionBorder.description', 'Border of the selected menu item.'), owner });
