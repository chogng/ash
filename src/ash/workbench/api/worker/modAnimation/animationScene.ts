import type { ModAnimation, ModAnimationBounds, ModAnimationLayer, ModAnimationLayout, ModAnimationScene } from '@ash/sdk';
import { AnimationTileCache } from './animationTileCache.js';
import { createWebGL2LayerRenderer, drawLayers2D } from './animationLayerRenderer.js';

function visible(bounds: ModAnimationBounds, width: number, height: number, mask?: ModAnimationBounds): boolean {
	const { x, y } = bounds;
	const right = x + bounds.width, bottom = y + bounds.height;
	return right > 0 && bottom > 0 && x < width && y < height
		&& (!mask || x < mask.x || y < mask.y || right > mask.x + mask.width || bottom > mask.y + mask.height);
}

/** Separate thresholds keep resizing near the boundary from swapping canvases every frame. */
export function useWebGL(count: number, active: boolean): boolean {
	return active ? count > 384 : count >= 512;
}

export function createAnimationScene<T, Layout extends ModAnimationLayout = ModAnimationLayout>(scene: ModAnimationScene<T, Layout>): ModAnimation<readonly ModAnimationLayer[], Layout> {
	const grid = scene.grid && new AnimationTileCache(scene.grid);
	const layers: ModAnimationLayer[] = [];
	let dense = false;
	return {
		update(frame) {
			const { width, height } = frame.layout;
			const { x = 0, y = 0 } = scene.origin?.(frame) ?? {};
			if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError('Invalid animation origin');
			const viewport = grid?.view(width, height, x, y) ?? { width, height, x, y };
			const result = scene.update({ ...frame, viewport, tiles: grid?.visible(viewport) ?? [] });
			layers.length = 0;
			let dots = 0, coordinates = 0;
			for (const layer of result.layers) {
				const { bounds, points, kind } = layer;
				if (!points.length || bounds && !visible(bounds, width, height, frame.mask)) continue;
				if (kind === 'dots') {
					if (points.length % 4) continue;
					dots += points.length / 4;
				} else if (kind === 'triangle' ? points.length !== 6 : kind !== 'area' || points.length < 8 || points.length % 2) continue;
				// Bound submitted work even when a custom animation ignores the simulation budget.
				coordinates += points.length;
				if (layers.length === 128 || coordinates > 65536) break;
				layers.push(layer);
			}
			dense = useWebGL(result.particleCount ?? dots, dense);
			const preferWebGL2 = dense || !!(scene.accelerateOnHighRefresh && frame.highRefresh);
			return { state: layers, preferWebGL2, handles: result.handles, moving: result.moving };
		},
		draw2D: drawLayers2D,
		createWebGL2: createWebGL2LayerRenderer,
		dispose() {
			try { grid?.dispose(); }
			finally { scene.dispose?.(); }
		},
	};
}
