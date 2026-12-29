import { expect, type Locator } from '@playwright/test';

/** Measure the actual buttons after the editor and the window styles have both loaded. */
export async function expectFloatingToolbarLayout(locator: Locator): Promise<void> {
	await expect(locator).toBeVisible();
	const layout = await locator.evaluate(element => {
		const surface = element.closest('.ash-floating-toolbar')!;
		const bar = surface.querySelector('.ash-toolbar')!;
		const buttons = [...surface.querySelectorAll<HTMLButtonElement>('button.ash-button')]
			.filter(button => button.offsetWidth > 0)
			.map(button => {
				const slot = button.parentElement!;
				const kind = slot.classList.contains('ash-split-action-dropdown') ? 'arrow'
					: slot.classList.contains('icon') && slot.classList.contains('ash-dropdown-menu-indicator-visible') ? 'menu'
						: slot.classList.contains('icon') || button.classList.contains('icon-only') ? 'icon' : 'label';
				const chevron = button.querySelector('.ash-dropdown-menu-indicator > .ash-icon');
				return {
					name: button.getAttribute('aria-label'), kind, width: button.offsetWidth, height: button.offsetHeight,
					padding: getComputedStyle(button).paddingInline,
					chevron: chevron && getComputedStyle(chevron).fontSize,
				};
			});
		const host = surface.closest('.ash-sessions-window');
		const size = parseFloat(getComputedStyle(host ?? surface.parentElement!).getPropertyValue('--ash-toolbar-actionSize'));
		return { agent: !!host, size, gap: getComputedStyle(bar).columnGap, buttons };
	});
	expect(layout.gap).toBe('2px');
	expect(layout.buttons.length).toBeGreaterThan(0);
	for (const { name, kind, width, height, padding, chevron } of layout.buttons) {
		expect(height, name ?? kind).toBe(layout.size);
		if (kind === 'icon') {
			expect(width, name ?? kind).toBe(layout.size);
			expect(padding, name ?? kind).toBe('0px');
		}
		if (kind === 'arrow') expect(width, name ?? kind).toBe(layout.agent ? 16 : 20);
		if (layout.agent && (kind === 'arrow' || kind === 'menu')) expect(chevron, name ?? kind).toBe('8px');
		if (layout.agent && kind === 'menu') expect(width, name ?? kind).toBe(42);
	}
}
