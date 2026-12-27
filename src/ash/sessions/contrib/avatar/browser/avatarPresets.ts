import { localize2 } from '../../../../nls.js';

export const portraits = [
	['🦉', localize2('sessions.bots.owl', 'Owl')], ['🦊', localize2('sessions.bots.fox', 'Fox')],
	['🐙', localize2('sessions.bots.octopus', 'Octopus')], ['🐼', localize2('sessions.bots.panda', 'Panda')],
	['🐱', localize2('sessions.bots.cat', 'Cat')], ['🐳', localize2('sessions.bots.whale', 'Whale')],
	['🌙', localize2('sessions.bots.moon', 'Moon')], ['🪴', localize2('sessions.bots.plant', 'Plant')],
] as const;

export const collections = {
	ink: {
		label: localize2('sessions.avatar.ink', 'Inklings'),
		colors: [
			{ id: 'butter', background: '#FFDA5B', foreground: '#1B191C', label: localize2('sessions.avatar.butter', 'Butter') },
			{ id: 'periwinkle', background: '#88A5F5', foreground: '#1B191C', label: localize2('sessions.avatar.periwinkle', 'Periwinkle') },
			{ id: 'orange', background: '#FF804C', foreground: '#1B191C', label: localize2('sessions.avatar.orange', 'Orange') },
			{ id: 'mint', background: '#AACFB0', foreground: '#1B191C', label: localize2('sessions.avatar.mint', 'Mint') },
			{ id: 'pink', background: '#FFADBD', foreground: '#1B191C', label: localize2('sessions.avatar.pink', 'Pink') },
			{ id: 'sky', background: '#8BCDF1', foreground: '#1B191C', label: localize2('sessions.avatar.sky', 'Sky') },
		],
		shapes: [
			{ id: 'bloom', label: localize2('sessions.avatar.bloom', 'Bloom') },
			{ id: 'stairs', label: localize2('sessions.avatar.stairs', 'Stairs') },
			{ id: 'comet', label: localize2('sessions.avatar.comet', 'Comet') },
			{ id: 'cloud', label: localize2('sessions.avatar.cloud', 'Cloud') },
			{ id: 'glint', label: localize2('sessions.avatar.glint', 'Glint') },
			{ id: 'arch', label: localize2('sessions.avatar.arch', 'Arch') },
			{ id: 'peak', label: localize2('sessions.avatar.peak', 'Peak') },
			{ id: 'bean', label: localize2('sessions.avatar.bean', 'Bean') },
			{ id: 'splash', label: localize2('sessions.avatar.splash', 'Splash') },
			{ id: 'crown', label: localize2('sessions.avatar.crown', 'Crown') },
			{ id: 'wave', label: localize2('sessions.avatar.wave', 'Wave') },
			{ id: 'drop', label: localize2('sessions.avatar.drop', 'Drop') },
			{ id: 'bolt', label: localize2('sessions.avatar.bolt', 'Bolt') },
			{ id: 'ears', label: localize2('sessions.avatar.ears', 'Ears') },
			{ id: 'star', label: localize2('sessions.avatar.star', 'Star') },
			{ id: 'brush', label: localize2('sessions.avatar.brush', 'Brush') },
			{ id: 'pear', label: localize2('sessions.avatar.pear', 'Pear') },
			{ id: 'bow', label: localize2('sessions.avatar.bow', 'Bow') },
			{ id: 'shell', label: localize2('sessions.avatar.shell', 'Shell') },
			{ id: 'plus', label: localize2('sessions.avatar.plus', 'Plus') },
			{ id: 'bell', label: localize2('sessions.avatar.bell', 'Bell') },
			{ id: 'twins', label: localize2('sessions.avatar.twins', 'Twins') },
			{ id: 'sun', label: localize2('sessions.avatar.sun', 'Sun') },
			{ id: 'comma', label: localize2('sessions.avatar.comma', 'Comma') },
		],
	},
	paper: {
		label: localize2('sessions.avatar.paper', 'Paper Cuts'),
		colors: [
			{ id: 'cobalt', background: '#17389F', foreground: '#FFF4E3', label: localize2('sessions.avatar.cobalt', 'Cobalt') },
			{ id: 'vermilion', background: '#DD492E', foreground: '#FFF4E3', label: localize2('sessions.avatar.vermilion', 'Vermilion') },
			{ id: 'pine', background: '#135338', foreground: '#FFF4E3', label: localize2('sessions.avatar.pine', 'Pine') },
			{ id: 'saffron', background: '#FFC43B', foreground: '#1B191C', label: localize2('sessions.avatar.saffron', 'Saffron') },
			{ id: 'lilac', background: '#E5D4F1', foreground: '#1B191C', label: localize2('sessions.avatar.lilac', 'Lilac') },
			{ id: 'apricot', background: '#FFC790', foreground: '#1B191C', label: localize2('sessions.avatar.apricot', 'Apricot') },
		],
		shapes: [
			{ id: 'pinwheel', label: localize2('sessions.avatar.pinwheel', 'Pinwheel') },
			{ id: 'ribbon', label: localize2('sessions.avatar.ribbon', 'Ribbon') },
			{ id: 'flow', label: localize2('sessions.avatar.flow', 'Flow') },
			{ id: 'tulip', label: localize2('sessions.avatar.tulip', 'Tulip') },
			{ id: 'fan', label: localize2('sessions.avatar.fan', 'Fan') },
			{ id: 'leaves', label: localize2('sessions.avatar.leaves', 'Leaves') },
			{ id: 'corners', label: localize2('sessions.avatar.corners', 'Corners') },
			{ id: 'sakura', label: localize2('sessions.avatar.sakura', 'Sakura') },
			{ id: 'ridges', label: localize2('sessions.avatar.ridges', 'Ridges') },
			{ id: 'rain', label: localize2('sessions.avatar.rain', 'Rain') },
			{ id: 'bars', label: localize2('sessions.avatar.bars', 'Bars') },
			{ id: 'wings', label: localize2('sessions.avatar.wings', 'Wings') },
			{ id: 'flash', label: localize2('sessions.avatar.flash', 'Flash') },
			{ id: 'turbine', label: localize2('sessions.avatar.turbine', 'Turbine') },
			{ id: 'surf', label: localize2('sessions.avatar.surf', 'Surf') },
			{ id: 'compass', label: localize2('sessions.avatar.compass', 'Compass') },
			{ id: 'arcs', label: localize2('sessions.avatar.arcs', 'Arcs') },
			{ id: 'maple', label: localize2('sessions.avatar.maple', 'Maple') },
			{ id: 'seeds', label: localize2('sessions.avatar.seeds', 'Seeds') },
			{ id: 'flight', label: localize2('sessions.avatar.flight', 'Flight') },
			{ id: 'rosette', label: localize2('sessions.avatar.rosette', 'Rosette') },
			{ id: 'quarters', label: localize2('sessions.avatar.quarters', 'Quarters') },
			{ id: 'spiral', label: localize2('sessions.avatar.spiral', 'Spiral') },
			{ id: 'bird', label: localize2('sessions.avatar.bird', 'Bird') },
		],
	},
} as const;

export type AvatarStyle = keyof typeof collections;

export interface AvatarPreset {
	readonly style: AvatarStyle;
	readonly shape: number;
	readonly color: number;
}

// Storage uses stable names. Only the sprite sheets depend on the order of the shapes above.
export function avatarId({ style, shape, color }: AvatarPreset): string {
	const collection = collections[style];
	return `${style}:${collection.shapes[shape].id}:${collection.colors[color].id}`;
}

export function avatarPreset(value: string | undefined): AvatarPreset | undefined {
	if (!value || value.length > 64) return undefined;
	const [style, name, background, extra] = value.split(':');
	if (extra !== undefined || style !== 'ink' && style !== 'paper') return undefined;
	const collection = collections[style];
	const shape = collection.shapes.findIndex(candidate => candidate.id === name);
	const color = collection.colors.findIndex(candidate => candidate.id === background);
	return shape < 0 || color < 0 ? undefined : { style, shape, color };
}

export function paintPreset(element: HTMLElement, preset: AvatarPreset): void {
	const { style, shape, color } = preset;
	const palette = collections[style].colors[color];
	element.dataset.avatar = avatarId(preset);
	element.className = 'ash-avatar-art ' + style;
	element.style.backgroundColor = palette.background;
	element.style.color = palette.background;
	const glyph = element.ownerDocument.createElement('span');
	// Six columns, four rows. Both sheets leave the circular background transparent.
	const position = `${shape % 6 * 20}% ${Math.floor(shape / 6) * 100 / 3}%`;
	if (style === 'ink') {
		glyph.style.backgroundPosition = position;
	} else {
		glyph.style.maskPosition = position;
		glyph.style.backgroundColor = palette.foreground;
	}
	element.replaceChildren(glyph);
}
