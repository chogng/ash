import { canvasRuntime } from '../engine/canvasRuntime.js';
import { localize } from '../../../../../nls.js';
import { flattenCanvasShapes } from './canvasShapes.js';
import type { CanvasShape } from './canvasDocument.js';

/** Slot handles last for one synchronous resolution. The host keeps immutable
 * payloads and layout measurements local, including lazily decoded paths. */
export class ComponentGraph {
	private readonly slots = new Map<CanvasShape, number>();
	protected readonly layers: CanvasShape[] = [];
	private readonly objects: Map<string, CanvasShape>;

	constructor(sources: readonly CanvasShape[] = [], private readonly lookup?: (id: string) => CanvasShape | undefined) {
		this.objects = new Map(flattenCanvasShapes(sources).map(shape => [shape.id, shape]));
	}

	slot = (shape: CanvasShape): number => {
		let slot = this.slots.get(shape);
		if (slot === undefined) {
			slot = this.layers.push(shape) - 1;
			this.slots.set(shape, slot);
		}
		return slot;
	};

	find(id: string): number | undefined {
		const shape = this.objects.get(id) ?? this.lookup?.(id);
		return shape && this.slot(shape);
	}

	read(slot: number): string {
		const shape = this.layers[slot];
		const { id, kind, name, sourceId, overrides } = shape;
		return JSON.stringify({
			id, kind, name, sourceId, overrides, component: shape.kind === 'frame' ? shape.component : undefined, hasOverrides: !!overrides, main: shape.kind === 'frame' && shape.component?.kind === 'main',
			instance: shape.kind === 'frame' ? shape.instance?.componentId : undefined, children: 'children' in shape ? shape.children.map(this.slot) : undefined
		});
	}
}

export function validateCanvasComponents(shapes: readonly CanvasShape[]): void {
	const host = new ComponentGraph(shapes);
	if (!canvasRuntime().validComponents(host, Uint32Array.from(shapes, host.slot))) {
		throw new TypeError(localize('sessions.design.invalidComponent', 'Invalid component or instance'));
	}
}
