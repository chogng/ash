import type { CanvasBounds } from '../../../common/canvasGeometry.js';
import type { WasmCanvasScene } from '../../../common/engine/wasmCanvasScene.js';
import type { CanvasShape } from '../../../common/model/canvasDocument.js';

export interface PaintArea extends CanvasBounds {
	/** Backing pixels per world unit, including zoom and device scale. */
	readonly pixels: number;
}

/** One culling query per frame, shared by the live surface and SVG targets. */
export class CanvasVisibleScene {
	protected native?: ReturnType<WasmCanvasScene['draw']>;

	constructor(protected readonly scene: WasmCanvasScene) { }

	begin(area: PaintArea | undefined): void {
		this.native = area && this.scene.draw(area);
	}

	count(parent?: CanvasShape): number | undefined {
		const native = this.native;
		if (!native) return;
		const { board, rows, siblings } = native;
		if (!board) return siblings.get(parent)?.length ?? 0;
		if (board.frame && !parent) return rows.length ? 1 : 0;
		return rows.length / 11 - board.start;
	}

	shape(i: number, parent?: CanvasShape): CanvasShape | undefined {
		const native = this.native;
		if (!native) return;
		const { board, rows, siblings, flat } = native;
		if (!board) return flat[rows[siblings.get(parent)![i]]];
		if (board.frame && !parent) return board.frame;
		return board.shape(rows[(i + board.start) * 11]);
	}
}

export type CanvasVisibleShapes = Pick<CanvasVisibleScene, 'count' | 'shape'>;
