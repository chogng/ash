import { localize } from '../../../../nls.js';
import type { CanvasShape } from '../common/model/canvasDocument.js';
import type { CanvasBlendMode } from '../common/model/canvasPaint.js';
import type { CanvasEffect } from '../common/model/canvasEffects.js';

export function canvasShapeLabel(shape: CanvasShape): string {
	const labels = {
		rectangle: localize('sessions.design.rectangle', 'Rectangle'),
		ellipse: localize('sessions.design.ellipse', 'Ellipse'),
		text: localize('sessions.design.text', 'Text'),
		path: localize('sessions.design.path', 'Bézier path'),
		group: localize('sessions.design.group', 'Group'),
		frame: localize('sessions.design.frame', 'Frame'),
		image: localize('sessions.design.image', 'Image'),
	};
	return shape.name || labels[shape.kind];
}

export function describeCanvasShape(shape: CanvasShape, index: number): string {
	return localize('sessions.design.shapeDescription', '{0}. {1}: X {2}, Y {3}, width {4}, height {5}, rotation {6} degrees, fill {7}', index + 1, canvasShapeLabel(shape), shape.x, shape.y, shape.width, shape.height, shape.rotation, shape.fill);
}

export function canvasBlendLabel(mode: CanvasBlendMode | 'pass-through'): string {
	const labels = {
		'pass-through': localize('sessions.design.blendPass', 'Pass through'),
		normal: localize('sessions.design.blendNormal', 'Normal'),
		darken: localize('sessions.design.blendDarken', 'Darken'),
		multiply: localize('sessions.design.blendMultiply', 'Multiply'),
		'plus-darker': localize('sessions.design.blendPlusDarker', 'Plus darker'),
		'color-burn': localize('sessions.design.blendBurn', 'Color burn'),
		lighten: localize('sessions.design.blendLighten', 'Lighten'),
		screen: localize('sessions.design.blendScreen', 'Screen'),
		'plus-lighter': localize('sessions.design.blendPlusLighter', 'Plus lighter'),
		'color-dodge': localize('sessions.design.blendDodge', 'Color dodge'),
		overlay: localize('sessions.design.blendOverlay', 'Overlay'),
		'soft-light': localize('sessions.design.blendSoft', 'Soft light'),
		'hard-light': localize('sessions.design.blendHard', 'Hard light'),
		difference: localize('sessions.design.blendDifference', 'Difference'),
		exclusion: localize('sessions.design.blendExclusion', 'Exclusion'),
		hue: localize('sessions.design.blendHue', 'Hue'),
		saturation: localize('sessions.design.blendSaturation', 'Saturation'),
		color: localize('sessions.design.blendColor', 'Color'),
		luminosity: localize('sessions.design.blendLuminosity', 'Luminosity'),
	};
	return labels[mode];
}

export function canvasEffectTypeLabel(type: CanvasEffect['type']): string {
	return {
		'drop-shadow': localize('sessions.design.effectDropShadow', 'Drop shadow'),
		'inner-shadow': localize('sessions.design.effectInnerShadow', 'Inner shadow'),
		'layer-blur': localize('sessions.design.effectLayerBlur', 'Layer blur'),
		'background-blur': localize('sessions.design.effectBackgroundBlur', 'Background blur'),
	}[type];
}

export function describeCanvasEffect(effect: CanvasEffect): string {
	const details = [canvasEffectTypeLabel(effect.type)];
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
