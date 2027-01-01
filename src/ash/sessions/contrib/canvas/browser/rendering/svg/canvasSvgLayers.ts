import type { WasmCanvasScene } from '../../../common/engine/wasmCanvasScene.js';
import type { CanvasShape } from '../../../common/model/canvasDocument.js';
import { NativeLeaf } from '../../../common/model/canvasNativeBoard.js';
import { CanvasPathLayers } from './canvasPathLayers.js';
import { CanvasVisibleScene, type PaintArea } from '../live/canvasVisibleScene.js';

/** Live surfaces retain interaction targets. Only SVG fallback paints path batches. */
export class CanvasSvgLayers extends CanvasVisibleScene {
	private paths?: CanvasPathLayers;
	rasterized = false;

	constructor(private readonly document: Document, scene: WasmCanvasScene) { super(scene); }

	prepare(area: PaintArea, rasterized: boolean): void {
		this.rasterized = rasterized;
		if (rasterized || !this.native) {
			this.paths = undefined;
			return;
		}
		this.paths ??= new CanvasPathLayers(this.document, this.scene);
		this.paths.begin(area, this.native);
	}

	batch(start: number, parent?: Extract<CanvasShape, { kind: 'frame' | 'group'; }>) {
		return this.paths?.batch(start, parent);
	}

	end(): void { this.paths?.end(); }

	omit(shape: CanvasShape, siblingCount: number): boolean {
		if (!this.rasterized) return false;
		if (shape.visible === false || shape.opacity === 0) return true;
		// Dense vector boards hit-test in the scene. Keep containers, text,
		// media and interactive targets. Previews always rebuild their full SVG.
		if (shape.kind !== 'rectangle' && shape.kind !== 'ellipse' && shape.kind !== 'path') return false;
		return shape.kind === 'path' && !!NativeLeaf.get(shape)
			|| siblingCount > 256 && !shape.interactions?.length && !shape.motion;
	}
}
