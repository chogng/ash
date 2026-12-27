import type { HomeEffectAnimation, HomeEffectBounds, HomeEffectLayer, HomeEffectScene } from '@ash/sdk';
import { HomeEffectTileCache } from './homeEffectGrid.js';
import { createLayerRenderer } from './homeEffectLayers.js';

function visible(bounds: HomeEffectBounds, width: number, height: number, mask: HomeEffectBounds): boolean {
	const { x, y } = bounds;
	const right = x + bounds.width, bottom = y + bounds.height;
	return right > 0 && bottom > 0 && x < width && y < height
		&& (x < mask.x || y < mask.y || right > mask.x + mask.width || bottom > mask.y + mask.height);
}

/** Separate thresholds keep resizing near the boundary from swapping canvases every frame. */
export function useWebGL(count: number, active: boolean): boolean {
	return active ? count > 384 : count >= 512;
}

export function createHomeEffectScene<T>(scene: HomeEffectScene<T>): HomeEffectAnimation<readonly HomeEffectLayer[]> {
	const grid = scene.grid && new HomeEffectTileCache(scene.grid);
	const layers: HomeEffectLayer[] = [];
	let dense = false;
	return {
		update(frame) {
			const { width, height, composer } = frame.layout;
			const { x = 0, y = 0 } = scene.origin?.(frame) ?? {};
			if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError('Invalid home effect origin');
			const viewport = grid?.view(width, height, x, y) ?? { width, height, x, y };
			const result = scene.update({ ...frame, viewport, tiles: grid?.visible(viewport) ?? [] });
			layers.length = 0;
			let dots = 0, coordinates = 0;
			for (const layer of result.layers) {
				const { bounds, points, kind } = layer;
				if (!points.length || bounds && !visible(bounds, width, height, composer)) continue;
				if (kind === 'dots') {
					if (points.length % 4) continue;
					dots += points.length / 4;
				} else if (kind === 'triangle' ? points.length !== 6 : kind !== 'area' || points.length < 8 || points.length % 2) continue;
				// Bound submitted work even when a custom effect ignores the simulation budget.
				coordinates += points.length;
				if (layers.length === 128 || coordinates > 65536) break;
				layers.push(layer);
			}
			dense = useWebGL(result.particleCount ?? dots, dense);
			const preferWebGL2 = dense || !!(scene.accelerateOnHighRefresh && frame.highRefresh);
			return { state: layers, preferWebGL2, handles: result.handles, moving: result.moving };
		},
		draw2D(ctx, layers) {
			for (const { kind, color, points } of layers) {
				ctx.fillStyle = color;
				if (kind === 'dots') {
					for (let i = 0; i < points.length; i += 4) {
						ctx.globalAlpha = points[i + 3];
						ctx.beginPath();
						ctx.arc(points[i], points[i + 1], points[i + 2], 0, Math.PI * 2);
						ctx.fill();
					}
					ctx.globalAlpha = 1;
				} else {
					ctx.beginPath();
					for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
					ctx.fill();
				}
			}
		},
		createWebGL2: createLayerRenderer,
		dispose() {
			try { grid?.dispose(); }
			finally { scene.dispose?.(); }
		},
	};
}
