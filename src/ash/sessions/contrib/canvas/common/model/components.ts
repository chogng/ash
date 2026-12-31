import { canvasRuntime } from '../engine/canvasRuntime.js';
import { structuralEquals } from '../../../../../base/common/equals.js';
import type { CanvasTextMeasurer } from './canvasText.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { getCanvasOverrideValue, canvasFieldDifferences, copyCanvasOverride, type CanvasOverride, type CanvasShape } from './canvasDocument.js';
import { ComponentGraph } from './componentGraph.js';
import { canvasStyleFields, getCanvasProperty, type CanvasBindableProperty } from './canvasResources.js';
import { resolveCanvasLayout } from './layout.js';

type Frame = Extract<CanvasShape, { kind: 'frame'; }>;
interface Patch {
	readonly mainX: number | null;
	readonly previous: number | null;
	readonly id: string | null;
	readonly fresh: boolean;
	readonly sourceId: string | null;
	readonly instance: string | null;
	readonly overrides: CanvasOverride[] | null;
	readonly copy: CanvasOverride[];
	readonly clear: string[];
	readonly remove: string[];
	readonly children: number[] | null;
	readonly layout: number | null;
}

/** Only names and small binding maps cross the boundary. Geometry, effects and text stay in the host. */
export function recordCanvasEdit(shape: CanvasShape, old: CanvasShape, inherited: boolean): CanvasShape {
	const bindings = shape.bindings === old.bindings ? shape.bindings : undefined;
	const styleBindings = shape.styleBindings === old.styleBindings ? shape.styleBindings : undefined;
	const overrides = inherited && shape.overrides === old.overrides ? shape.overrides ?? [] : undefined;
	if (!bindings && !styleBindings && !overrides) return shape;
	const properties = bindings && (Object.keys(bindings) as CanvasBindableProperty[]).filter(key =>
		!structuralEquals(getCanvasProperty(shape, key), getCanvasProperty(old, key)));
	const fields = overrides || styleBindings ? canvasFieldDifferences(shape, old) : undefined;
	if (!properties?.length && !fields?.length) return shape;
	const input = { type: 'edit', kind: shape.kind, overrides, bindings, styleBindings, styles: styleBindings && canvasStyleFields, properties, fields };
	const patch = canvasRuntime().layerCommand(JSON.stringify(input));
	return patch === '{}' ? shape : { ...shape, ...JSON.parse(patch) };
}

class ComponentProjection extends ComponentGraph {
	constructor(sources: readonly CanvasShape[] = [], private readonly measureText?: CanvasTextMeasurer, lookup?: (id: string) => CanvasShape | undefined) {
		super(sources, lookup);
	}

	changes(first: number, second: number): string[] {
		return [...canvasFieldDifferences(this.layers[first], this.layers[second])];
	}

	equal(first: number, second: number, field: CanvasOverride): boolean {
		return structuralEquals(getCanvasOverrideValue(this.layers[first], field), getCanvasOverrideValue(this.layers[second], field));
	}

	apply(slot: number, input: string): number {
		const patch: Patch = JSON.parse(input);
		const source = this.layers[slot];
		let next = { ...source };
		for (const key of patch.remove) Reflect.deleteProperty(next, key);
		if (patch.fresh || patch.id) Reflect.set(next, 'id', patch.id ?? generateUuid());
		if (patch.mainX !== null) {
			Reflect.set(next, 'component', { kind: 'main' });
			Reflect.set(next, 'x', patch.mainX);
		}
		if (patch.sourceId) Reflect.set(next, 'sourceId', patch.sourceId);
		if (patch.instance) Reflect.set(next, 'instance', { componentId: patch.instance });
		if (patch.overrides) Reflect.set(next, 'overrides', patch.overrides);
		if (patch.previous !== null) {
			for (const key of patch.copy) copyCanvasOverride(next, this.layers[patch.previous], key);
		}
		for (const field of patch.clear) {
			const [group, key] = field.split(':');
			const values = Reflect.get(next, group);
			if (values && Object.hasOwn(values, key)) {
				const copy = { ...values };
				Reflect.deleteProperty(copy, key);
				Reflect.set(next, group, copy);
			}
		}
		if (patch.children) Reflect.set(next, 'children', patch.children.map(i => this.layers[i]));
		if (patch.layout !== null) {
			const base = this.layers[patch.layout];
			const previous = patch.previous === null ? base : { ...next, width: base.width, height: base.height };
			next = resolveCanvasLayout([next], [previous], this.measureText)[0];
		}
		return this.slot(next);
	}

	project(shapes: readonly CanvasShape[], operation: object): CanvasShape[] {
		try {
			return Array.from(canvasRuntime().projectComponents(this, Uint32Array.from(shapes, this.slot), JSON.stringify(operation)), index => this.layers[index]);
		} catch (error) {
			if (error instanceof Error && error.message === 'componentCycle') throw new TypeError(localize('sessions.design.componentCycle', 'A component cannot contain an instance of itself.'));
			throw error;
		}
	}
}

export function resolveCanvasComponents(shapes: readonly CanvasShape[], libraryShapes: readonly CanvasShape[] = [], measureText?: CanvasTextMeasurer): readonly CanvasShape[] {
	return new ComponentProjection([...shapes, ...libraryShapes], measureText).project(shapes, { type: 'resolve', styles: canvasStyleFields });
}

export function remapCanvasInstance(instance: Frame, source: Frame, previousSource?: Frame, variant = false): Frame {
	const host = new ComponentProjection();
	return host.project([instance], { type: 'remap', target: host.slot(source), previous: previousSource && host.slot(previousSource), variant })[0] as Frame;
}

export function detachCanvasInstance(shape: Frame, shapes: readonly CanvasShape[]): Frame {
	return new ComponentProjection(shapes).project([shape], { type: 'detach' })[0] as Frame;
}

export function resetCanvasOverrides(shape: CanvasShape, field?: CanvasOverride): CanvasShape {
	return new ComponentProjection().project([shape], { type: 'reset', field })[0];
}

export function canvasComponentLinkChecks(shapes: readonly CanvasShape[], forbidden?: string, lookup?: (id: string) => CanvasShape | undefined): Uint8Array {
	const host = new ComponentProjection(lookup ? [] : shapes, undefined, lookup);
	return canvasRuntime().componentLinkChecks(host, Uint32Array.from(shapes, host.slot), forbidden);
}

export function pushCanvasOverrides(instance: Frame, main: Frame): CanvasShape {
	const host = new ComponentProjection();
	return host.project([instance], { type: 'push', target: host.slot(main) })[0];
}

export function restoreCanvasMain(instance: Frame, lookup: (id: string) => CanvasShape | undefined): CanvasShape {
	const host = new ComponentProjection([], undefined, lookup);
	return host.project([instance], { type: 'restore', id: instance.instance!.componentId, x: instance.x, width: instance.width })[0];
}

export function cloneCanvasVariant(main: Frame): Frame {
	return new ComponentProjection().project([main], { type: 'clone' })[0] as Frame;
}
