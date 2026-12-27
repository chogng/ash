import { localize } from '../../../../nls.js';
import type { CanvasShape } from '../common/model/canvasDocument.js';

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
