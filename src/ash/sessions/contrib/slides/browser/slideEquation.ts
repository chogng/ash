import { readEquationPreview } from '../../../../../../extensions/office/browser/powerPoint/api.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import type { SlideBounds } from './slideDrawing.js';

export function equationPreview(bytes: Uint8Array, bounds: SlideBounds): CanvasShape | undefined {
	const elements = readEquationPreview(bytes, bounds);
	if (!elements) return undefined;
	const children: CanvasShape[] = elements.map(element => ({
		...element, id: generateUuid(), rotation: 0, fill: '#000000',
		...(element.kind === 'text' && { fontFamily: 'Times New Roman' }),
	}));
	return {
		...bounds, id: generateUuid(), kind: 'group', children, fill: '#00000000',
		contentWidth: bounds.width, contentHeight: bounds.height,
	};
}
