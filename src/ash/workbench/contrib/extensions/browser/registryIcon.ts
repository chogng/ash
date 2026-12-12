import './media/registryIcon.css';

// The static SVG profile permits only hex colors, none, and the implicit black fill.
// Keep colored artwork intact and let CSS switch dark monochrome marks with the theme.
export function setRegistryIcon(image: HTMLImageElement, src: string): void {
	const svg = atob(src.slice(src.indexOf(',') + 1));
	const colors = new Set(svg.toLowerCase().match(/#[0-9a-f]+/gu));
	const [ink] = colors;
	image.classList.toggle('ash-dark-ink-icon', !ink || (colors.size === 1 && /^#(?:[012]{3}|(?:[012][0-9a-f]){3})$/u.test(ink)));
	image.src = src;
}
