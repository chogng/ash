export const FONT_ALIASING_SETTING = 'workbench.fontAliasing';

/** Accept the former macOS picker values without rewriting the user's settings file. */
export function parseFontAliasing(value: unknown): boolean {
	if (typeof value === 'boolean') return value;
	if (value === 'antialiased' || value === 'auto') return true;
	if (value === 'default' || value === 'none') return false;
	throw new TypeError('Grayscale font smoothing must be on or off.');
}
