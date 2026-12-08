import type { IColorTheme } from '../../../../platform/theme/common/themeService.js';

/** Paints one opaque surface even when the theme authors a translucent override. */
export function updateSidebarBackground(container: HTMLElement, theme: IColorTheme | undefined): void {
	const background = theme?.getColor('modernSideBar.background');
	const base = theme?.getColor('sideBar.background');
	const property = '--ash-modern-sideBar-surface';
	if (background) {
		container.style.setProperty(property, (base ? background.makeOpaque(base) : background).toString());
	} else {
		container.style.removeProperty(property);
	}
}
