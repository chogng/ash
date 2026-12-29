import type { CanvasPoint, CanvasBounds } from './canvasGeometry.js';

/** Viewport and world coordinates use CSS pixels; display density does not change the document. */
export class CanvasViewport {
	public scale = 1;
	public panX = 0;
	public panY = 0;
	public zoomLimits = { min: 0.2, max: 4 };

	public toWorld(point: CanvasPoint): CanvasPoint {
		return { x: (point.x - this.panX) / this.scale, y: (point.y - this.panY) / this.scale };
	}

	public panBy(x: number, y: number): void {
		this.panX += x;
		this.panY += y;
	}

	public clampZoom(scale: number): number {
		return Math.min(this.zoomLimits.max, Math.max(this.zoomLimits.min, scale));
	}

	public zoomAt(point: CanvasPoint, factor: number): void {
		const nextScale = this.clampZoom(this.scale * factor);
		const world = this.toWorld(point);
		this.panX = point.x - world.x * nextScale;
		this.panY = point.y - world.y * nextScale;
		this.scale = nextScale;
	}

	public reset(): void {
		this.scale = 1;
		this.panX = 0;
		this.panY = 0;
	}

	public static fitScale(bounds: CanvasBounds, width: number, height: number, padding: CanvasPoint): number {
		return Math.min((width - 2 * padding.x) / bounds.width, (height - 2 * padding.y) / bounds.height);
	}

	/** Centers content in the usable area; callers own the insets occupied by their editor controls. */
	public fitBounds(bounds: CanvasBounds, width: number, height: number, padding: CanvasPoint, limits = { min: 0.2, max: 1 }): void {
		this.scale = Math.max(limits.min, Math.min(limits.max, CanvasViewport.fitScale(bounds, width, height, padding)));
		this.panX = width / 2 - (bounds.x + bounds.width / 2) * this.scale;
		this.panY = height / 2 - (bounds.y + bounds.height / 2) * this.scale;
	}
}
