import { localize } from '../../../../nls.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { editableMotionLayers, type MotionFrame } from './motion.js';
import { cityPalette } from './motionExplainer.js';
import { motionTemplates } from './motionTemplates.js';

export function filmPalettes(): readonly { name: string; colors: readonly string[]; }[] {
	return [
		{ name: localize('sessions.motion.cityPark', 'City park'), colors: cityPalette },
		{ name: localize('sessions.motion.pacific', 'Pacific'), colors: ['#eff5f3', '#143856', '#1974ce', '#f5c86c', '#9cced3', '#448b9c'] },
		{ name: localize('sessions.motion.afterDark', 'After dark'), colors: ['#172434', '#f7f0db', '#f17a43', '#f4bb64', '#577389', '#8abbb0'] },
		{ name: localize('sessions.motion.cherry', 'Cherry'), colors: ['#fff2ef', '#501330', '#d24366', '#ffb568', '#e3c6d2', '#a95676'] },
	];
}

/** Repaint linked fills as a single edit. Preserve illustrations' extra detail colors, transparency and media. */
export function paletteChanges(frames: readonly MotionFrame[], palette: readonly string[]): CanvasShape[] {
	const targets = frames.flatMap(editableMotionLayers).filter(layer => layer.kind !== 'group' && layer.kind !== 'image'
		&& !layer.fills?.length && !layer.bindings?.fill && !layer.styleBindings?.fill && layer.fill.length === 7);
	const roles = new Map<string, number>();
	for (const { colors } of [...motionTemplates(), ...filmPalettes()]) {
		colors.forEach((color, index) => roles.set(color, index));
	}
	// For user-authored artwork assign the background and type first, then the remaining accents in paint order.
	if (!targets.some(layer => roles.has(layer.fill.toLowerCase()))) {
		roles.clear();
		const ordered = [...targets.filter(layer => layer.kind === 'frame').slice(0, 1),
		...targets.filter(layer => layer.kind === 'text').slice(0, 1), ...targets];
		for (const layer of ordered) {
			const color = layer.fill.toLowerCase();
			if (!roles.has(color) && roles.size < palette.length) roles.set(color, roles.size);
		}
	}
	return targets.flatMap(layer => {
		const role = roles.get(layer.fill.toLowerCase());
		const fill = role === undefined ? undefined : palette[role];
		return fill && fill !== layer.fill.toLowerCase() ? [{ ...layer, fill }] : [];
	});
}
