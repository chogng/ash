export type SceneCoverage = 'content' | 'window';

export function isSceneCoverage(value: unknown): value is SceneCoverage {
	return value === 'content' || value === 'window';
}

/** Declarative artwork shared by scene contributions and assistant previews. */
export interface ModArtwork {
	readonly palette: readonly string[];
	readonly effect: 'gradient' | 'aurora' | 'mist' | 'dusk' | 'ocean';
	readonly particles: 'snow' | 'rain' | 'petals' | 'stars' | 'fireflies' | 'none';
	readonly speed: 'slow' | 'gentle' | 'lively';
	readonly motif?: readonly string[];
	readonly layers?: readonly ModPathLayer[];
}

/** An absolute M/L/Q/C/Z path in a 1200 by 720 view box. Travel is in percent of the view box. */
export interface ModPathLayer {
	readonly path: string;
	readonly fill: string;
	readonly opacity?: number;
	readonly motion?: { readonly x: number; readonly y: number; readonly periodMs: number; };
}

// Accept only explicit absolute commands. No markup, style, references or external resources.
function validPath(path: unknown): boolean {
	if (typeof path !== 'string' || path.length > 1024 || !path.startsWith('M')) return false;
	const tokens = path.trim().split(/[\s,]+/);
	const arity = new Map([['M', 2], ['L', 2], ['Q', 4], ['C', 6], ['Z', 0]]);
	let cursor = 0;
	while (cursor < tokens.length) {
		const count = arity.get(tokens[cursor++]);
		if (count === undefined) return false;
		for (let i = 0; i < count; i++) {
			const value = tokens[cursor++];
			if (!value || !/^-?\d{1,4}(?:\.\d{1,2})?$/.test(value) || Math.abs(Number(value)) > 2400) return false;
		}
	}
	return tokens.length > 3;
}

function only(value: unknown, fields: string[]): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => fields.includes(key));
}

function color(value: unknown): value is string {
	return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function layer(value: unknown): value is ModPathLayer {
	if (!only(value, ['path', 'fill', 'opacity', 'motion']) || !validPath(value.path) || !color(value.fill)) return false;
	const { opacity, motion } = value;
	if (opacity !== undefined && !(typeof opacity === 'number' && opacity >= 0 && opacity <= 1)) return false;
	return motion === undefined || only(motion, ['x', 'y', 'periodMs'])
		&& typeof motion.x === 'number' && Math.abs(motion.x) <= 30
		&& typeof motion.y === 'number' && Math.abs(motion.y) <= 30
		&& typeof motion.periodMs === 'number' && Number.isInteger(motion.periodMs) && motion.periodMs >= 10000 && motion.periodMs <= 300000;
}

export function parseModArtwork(input: unknown): ModArtwork | undefined {
	if (!only(input, ['palette', 'effect', 'particles', 'speed', 'motif', 'layers'])) return undefined;
	const { palette, effect, particles, speed, motif, layers } = input as Partial<ModArtwork>;
	if (!Array.isArray(palette) || palette.length !== 4 || !palette.every(color)
		|| !effect || !['gradient', 'aurora', 'mist', 'dusk', 'ocean'].includes(effect)
		|| !particles || !['snow', 'rain', 'petals', 'stars', 'fireflies', 'none'].includes(particles)
		|| !speed || !['slow', 'gentle', 'lively'].includes(speed)) return undefined;
	if (motif !== undefined && (!Array.isArray(motif) || motif.length < 3 || motif.length > 12
		|| !motif.every(row => typeof row === 'string' && /^[.0-3]{3,12}$/.test(row) && row.length === motif[0].length))) return undefined;
	if (layers !== undefined && (!Array.isArray(layers) || layers.length > 6 || !layers.every(layer))) return undefined;
	return Object.freeze({
		palette: Object.freeze([...palette]), effect, particles, speed,
		motif: motif && Object.freeze([...motif]),
		layers: layers && Object.freeze(layers.map(item => Object.freeze({
			path: item.path, fill: item.fill, opacity: item.opacity, motion: item.motion && Object.freeze({ ...item.motion }),
		}))),
	});
}
