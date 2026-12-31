import { canvasBlendLabel, canvasPaints, type CanvasBlendMode } from './canvasPaint.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../../nls.js';
import type { CanvasShape } from './canvasDocument.js';

/** Positions use the unrotated layer's normalized coordinates and may lie outside its bounds. */
interface CanvasProgressiveBlur {
	readonly startBlur: number;
	readonly start: { readonly x: number; readonly y: number; };
	readonly end: { readonly x: number; readonly y: number; };
}

export type CanvasEffect = {
	readonly id: string;
	readonly visible?: boolean;
} & ({
	readonly type: 'drop-shadow' | 'inner-shadow';
	readonly x: number;
	readonly y: number;
	readonly blur: number;
	readonly spread?: number;
	readonly color: string;
	readonly blendMode?: CanvasBlendMode;
	/** Drop shadows normally exclude the layer's interior, even when its paint is translucent. */
	readonly showBehind?: boolean;
} | {
	readonly type: 'layer-blur' | 'background-blur';
	/** End radius in progressive mode, or the uniform radius otherwise. */
	readonly blur: number;
	readonly progressive?: CanvasProgressiveBlur;
});

/** The object form is retained for files created before effect stacks were introduced. */

export type CanvasEffects = readonly CanvasEffect[] | {
	readonly x: number;
	readonly y: number;
	readonly blur: number;
	readonly color: string;
};

export function canvasEffects(
	shape: { readonly id: string; readonly effects?: CanvasEffects; }): readonly CanvasEffect[] {
	const effects = shape.effects;
	if (!effects) {
		return [];
	}
	if ('x' in effects) {
		return [{ ...effects, id: shape.id, type: 'drop-shadow', showBehind: true }];
	}
	return effects;
}

export function createCanvasEffect(
	type: CanvasEffect['type']): CanvasEffect {
	const id = generateUuid();
	return type === 'drop-shadow' || type === 'inner-shadow'
		? { id, type, x: 0, y: 4, blur: 4, spread: 0, color: '#00000040' }
		: { id, type, blur: 4 };
}

export function canAddCanvasEffect(
	effects: readonly CanvasEffect[],
	type: CanvasEffect['type']): boolean {
	return effects.filter(effect => effect.type === type).length < (type === 'drop-shadow' || type === 'inner-shadow' ? 8 : 1);
}

export function canvasEffectMaxBlur(effect: CanvasEffect): number {
	return Math.max(effect.blur, 'progressive' in effect ? effect.progressive?.startBlur ?? 0 : 0);
}

export function supportsCanvasShadowSpread(
	shape: CanvasShape): boolean {
	if (shape.kind === 'rectangle' || shape.kind === 'ellipse') {
		return true;
	}
	if (shape.kind !== 'frame' || !shape.clip) {
		return false;
	}
	return canvasPaints(shape).some(paint => {
		if (paint.visible === false) {
			return false;
		}
		const colors = paint.type === 'solid' ? [paint.color] : paint.stops.map(stop => stop.color);
		return colors.some(color => parseInt(color.slice(7) || 'ff', 16) / 255 * (paint.opacity ?? 1) >= .01);
	});
}

/** A conservative symmetric inset, including nested effects, keeps filters and exports unclipped. */

export function canvasEffectPadding(
	shape: CanvasShape): number {
	const effects = canvasEffects(shape).filter(effect => effect.visible !== false);
	const shadow = Math.max(0, ...effects.map(effect => {
		if (effect.type !== 'drop-shadow') {
			return 0;
		}
		const spread = supportsCanvasShadowSpread(shape) ? effect.spread ?? 0 : 0;
		return Math.max(Math.abs(effect.x), Math.abs(effect.y)) + effect.blur * 2 + Math.max(0, spread);
	}));
	const layerBlur = effects.find(effect => effect.type === 'layer-blur');
	const blur = layerBlur ? canvasEffectMaxBlur(layerBlur) : 0;
	let children = 0;
	if (shape.kind === 'group' || shape.kind === 'frame' && !shape.clip) {
		children = shape.children.reduce((max, child) => Math.max(max, canvasEffectPadding(child)), 0);
		if (shape.kind === 'group') {
			children *= Math.max(shape.width / shape.contentWidth, shape.height / shape.contentHeight);
		}
	}
	return (shadow + blur * 2 + children) * (Math.abs(Math.cos(shape.rotation * Math.PI / 180)) + Math.abs(Math.sin(shape.rotation * Math.PI / 180)));
}

export const canvasEffectNames = {
	'drop-shadow': localize2('sessions.design.effectDropShadow', 'Drop shadow'),
	'inner-shadow': localize2('sessions.design.effectInnerShadow', 'Inner shadow'),
	'layer-blur': localize2('sessions.design.effectLayerBlur', 'Layer blur'),
	'background-blur': localize2('sessions.design.effectBackgroundBlur', 'Background blur'),
} satisfies Record<CanvasEffect['type'], unknown>;
export const canvasEffectTypes = Object.keys(canvasEffectNames) as readonly CanvasEffect['type'][];

export function describeCanvasEffect(effect: CanvasEffect): string {
	const details = [canvasEffectNames[effect.type].value];
	if (effect.visible === false) {
		details.push(localize('sessions.design.hidden', 'Hidden'));
	}
	if (effect.type === 'drop-shadow' || effect.type === 'inner-shadow') {
		details.push(localize('sessions.design.shadowReview', 'Shadow: X {0}, Y {1}, blur {2}, color {3}', effect.x, effect.y, effect.blur, effect.color));
		details.push(localize('sessions.design.effectSpreadReview', 'Spread: {0}', effect.spread ?? 0), canvasBlendLabel(effect.blendMode ?? 'normal'));
		if (effect.type === 'drop-shadow' && effect.showBehind) {
			details.push(localize('sessions.design.effectShowBehind', 'Show shadow behind transparent areas'));
		}
	} else if ('progressive' in effect && effect.progressive) {
		const { startBlur, start, end } = effect.progressive;
		details.push(localize(
			'sessions.design.blurProgressiveReview',
			'Progressive blur: {0} to {1}; start ({2}%, {3}%); end ({4}%, {5}%)',
			startBlur, effect.blur, start.x * 100, start.y * 100, end.x * 100, end.y * 100
		));
	} else {
		details.push(localize('sessions.design.effectBlurReview', 'Blur: {0}', effect.blur));
	}
	return details.join(', ');
}
