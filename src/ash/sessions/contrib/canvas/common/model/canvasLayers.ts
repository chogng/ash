import { LRUCachedFunction } from '../../../../../base/common/cache.js';
import type { CanvasShape } from './canvasDocument.js';
import { NativeBoard, NativeLeaf } from './canvasNativeBoard.js';
import { canvasShapeNames, layerName } from './canvasShapes.js';

export interface CanvasLayer {
	readonly id: string;
	readonly kind: CanvasShape['kind'];
	readonly label: string;
	readonly scrollPosition?: CanvasShape['scrollPosition'];
}

interface LayerNode {
	readonly element: CanvasLayer;
	readonly children?: readonly LayerNode[];
}

/** Front to back, with stable rows across translations. Never decode path geometry to build the tree. */
export function createCanvasLayerQuery() {
	return new LRUCachedFunction<readonly CanvasShape[], readonly LayerNode[]>({
		getCacheKey: shapes => NativeBoard.get(shapes)?.leaves ?? shapes,
	}, shapes => {
		const board = NativeBoard.get(shapes);
		const layers = (items: readonly (CanvasShape | NativeLeaf)[]): LayerNode[] => {
			const result: LayerNode[] = [];
			for (let i = items.length - 1; i >= 0; --i) {
				const item = items[i];
				const { id, kind } = item;
				if (item instanceof NativeLeaf) {
					result.push({ element: { id, kind, label: canvasShapeNames[kind].value } });
				} else {
					const element = { id, kind, label: layerName(item), scrollPosition: item.scrollPosition };
					if (item.kind === 'frame' || item.kind === 'group') result.push({ element, children: layers(board?.leaves ?? item.children) });
					else result.push({ element });
				}
			}
			return result;
		};
		return layers(board && !board.frame ? board.leaves : shapes);
	});
}
