import { mapCanvasSiblings } from './canvasShapes.js';
import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { canvasInput, canvasRuntime } from '../engine/canvasRuntime.js';
import type { CanvasTextMeasurer, CanvasTextShape } from './canvasText.js';
import { moveCanvasShape, type CanvasConstraint, type CanvasGrid, type CanvasShape } from './canvasDocument.js';

type Axis = 'width' | 'height';
type Frame = Extract<CanvasShape, { kind: 'frame'; }>;

/** Manual sizing takes precedence over automatic layout on the axes the user controls. */
export function withManualCanvasSize(shape: CanvasShape, axis: Axis | 'both'): CanvasShape {
	const { kind, sizing } = shape;
	if (!sizing && kind !== 'group' && kind !== 'text' && !(kind === 'frame' && shape.autoLayout)) return shape;
	const settings = {
		kind, sizing,
		...(kind === 'frame' && { autoLayout: shape.autoLayout }),
		...(kind === 'text' && { textAutoResize: shape.textAutoResize }),
		...(kind === 'group' && { contentWidth: shape.contentWidth, contentHeight: shape.contentHeight }),
	};
	const patch = canvasRuntime().manualSize(canvasInput(settings), axis === 'height' ? undefined : shape.width, axis === 'width' ? undefined : shape.height);
	return { ...shape, ...JSON.parse(patch) };
}

/** Resolve at the history boundary so canvas, hit testing, files and exports share one geometry. */
export function resolveCanvasLayout(shapes: readonly CanvasShape[], previous: readonly CanvasShape[] = [], measureText?: CanvasTextMeasurer): readonly CanvasShape[] {
	if (measureText?.batch) {
		const text: CanvasTextShape[] = [];
		const visit = (shape: CanvasShape) => {
			if (shape.kind === 'frame' || shape.kind === 'group') shape.children.forEach(visit);
			if (shape.kind === 'text' && shape.textAutoResize && shape.textAutoResize !== 'none') text.push(shape);
		};
		shapes.forEach(visit);
		if (text.length > 1) {
			const sizes = measureText.batch(text);
			const measure: CanvasTextMeasurer = (shape, width) => {
				// Constraints and fill allocations can request a different width.
				const initial = shape.textAutoResize === 'width' ? undefined : shape.width;
				return (width === initial ? sizes.get(shape) : undefined) ?? measureText(shape, width);
			};
			return layoutRoots(shapes, previous, { measureText: measure, reuse: false });
		}
	}
	return layoutRoots(shapes, previous, { measureText, reuse: false });
}

/** Only edits have a fully resolved previous tree. Opening and font refresh
 * must visit all layers even when the previous references are identical. */
export function resolveCanvasEditLayout(shapes: readonly CanvasShape[], previous: readonly CanvasShape[], measureText?: CanvasTextMeasurer, dirty?: ReadonlySet<string>): readonly CanvasShape[] {
	return layoutRoots(shapes, previous, { measureText, reuse: true, dirty });
}

interface LayoutContext {
	readonly measureText?: CanvasTextMeasurer;
	readonly reuse: boolean;
	readonly dirty?: ReadonlySet<string>;
}

const constraint = { start: 0, center: 1, end: 2, stretch: 3, scale: 4 } satisfies Record<CanvasConstraint, number>;
const alignment = { start: 0, center: 0.5, end: 1, 'space-between': -1 };

function layoutRoots(shapes: readonly CanvasShape[], previous: readonly CanvasShape[], context: LayoutContext): readonly CanvasShape[] {
	const flat: CanvasShape[] = [], rows: number[] = [], layouts: number[] = [];
	// Layout-independent leaves have no input or output row. Preserve all
	// sibling slots when native allocation or paint order can address them.
	function write(siblings: readonly CanvasShape[], old: readonly CanvasShape[], flow: boolean, wasFlow: boolean) {
		const complete = flow || siblings.some(child => child.scrollPosition === 'fixed');
		const lookup = previousSiblings(old);
		for (let index = 0; index < siblings.length; index++) {
			const child = siblings[index];
			if (!complete && !child.constraints && !child.sizeLimits && child.width >= 0.001 && child.height >= 0.001
				&& !('children' in child) && child.kind !== 'text') continue;
			const before = lookup(child, index);
			const same = context.reuse && before === child;
			if (!complete && same && !wasFlow && !child.constraints) continue;
			const start = layouts.length;
			const layout = child.kind === 'frame' ? child.autoLayout : undefined;
			if (layout) {
				const { left, top, right, bottom } = layout.padding;
				layouts.push(+(layout.width === 'hug'), +(layout.height === 'hug'), left, top, right, bottom,
					layout.gap, layout.crossGap ?? layout.gap, +(layout.direction === 'vertical'), +!!layout.wrap, alignment[layout.align], alignment[layout.justify]);
				if (layout.direction === 'grid' && layout.grid) layouts.push(...gridInput(layout.grid, []));
			}
			const flags = (child.kind === 'frame' ? 1 : child.kind === 'text' ? 2 : 0)
				| (context.measureText && child.kind === 'text' ? child.textAutoResize === 'width' ? 4 : child.textAutoResize === 'height' ? 8 : 0 : 0)
				| (child.layoutPositioning === 'absolute' ? 16 : 0) | (child.visible === false ? 32 : 0)
				| (child.scrollPosition === 'fixed' ? 64 : 0) | (same ? 128 : 0)
				| (context.dirty && before && !context.dirty.has(child.id) ? 256 : 0)
				| (wasFlow && before?.layoutPositioning !== 'absolute' ? 512 : 0);
			const offset = rows.length;
			const { x, y, width, height, sizeLimits: limits, constraints, gridCell: cell } = child;
			const sizing = child.kind === 'group' ? undefined : child.sizing;
			flat.push(child);
			rows.push(0, flags, before?.width ?? 0, before?.height ?? 0, x, y, width, height,
				limits?.minWidth ?? 0, limits?.minHeight ?? 0, limits?.maxWidth ?? Infinity, limits?.maxHeight ?? Infinity,
				constraints ? constraint[constraints.horizontal] : -1, constraints ? constraint[constraints.vertical] : -1,
				+(sizing?.width === 'fill'), +(sizing?.height === 'fill'), alignment[cell?.horizontal ?? 'start'], alignment[cell?.vertical ?? 'start'],
				cell?.column ?? 0, cell?.row ?? 0, cell?.columnSpan ?? 1, cell?.rowSpan ?? 1, start, layouts.length - start);
			if ('children' in child) {
				const parent = before?.kind === child.kind && 'children' in before ? before : undefined;
				write(child.children, parent?.children ?? [], !!layout, parent?.kind === 'frame' && !!parent.autoLayout);
			}
			rows[offset] = flat.length;
		}
	}
	write(shapes, previous, false, false);
	if (!flat.length) return shapes;
	const result = canvasRuntime().layoutTree(Float64Array.from(rows), Float64Array.from(layouts), {
		measure(index, width, height, auto, wrap) {
			const source = flat[index] as CanvasTextShape;
			const text = wrap ? { ...source, width, height, textAutoResize: 'height' as const }
				: source.width === width && source.height === height ? source : { ...source, width, height };
			const size = context.measureText!(text, auto ? undefined : width);
			return Float64Array.of(size.width, size.height);
		}
	});
	let cursor = 0;
	function project(siblings: readonly CanvasShape[]): readonly CanvasShape[] {
		let ordered: CanvasShape[] | undefined;
		const mapped = mapCanvasSiblings(siblings, input => {
			if (input !== flat[cursor]) return input;
			const slot = cursor++, i = slot * 6;
			let shape = moveCanvasShape(input, result[i], result[i + 1]);
			const width = result[i + 2], height = result[i + 3];
			if (shape.width !== width || shape.height !== height) shape = { ...shape, width, height };
			if (result[i + 4]) shape = { ...shape, scrollPosition: 'scroll' };
			if ('children' in shape && cursor < rows[slot * 24]) {
				const children = project(shape.children);
				if (children !== shape.children) shape = { ...shape, children };
			}
			const ordinal = result[i + 5];
			if (ordinal >= 0) {
				ordered ??= [];
				ordered[ordinal] = shape;
			}
			return shape;
		});
		return ordered ?? mapped;
	}
	return project(shapes);
}

// Most edits retain paint order. Build an ID lookup only after a move or insertion.
function previousSiblings(previous: readonly CanvasShape[]) {
	let byId: Map<string, CanvasShape> | undefined;
	return (shape: CanvasShape, index: number) => {
		if (previous[index]?.id === shape.id) return previous[index];
		byId ??= new Map(previous.map(item => [item.id, item]));
		return byId.get(shape.id);
	};
}

function gridInput(grid: CanvasGrid, children: readonly CanvasShape[]): Float64Array {
	const rows = [grid.columns.length, grid.rows.length, Number(grid.autoRows), Number(grid.positioning === 'manual')];
	for (const tracks of [grid.columns, grid.rows]) {
		for (const track of tracks) rows.push(track.sizing === 'hug' ? 0 : track.sizing === 'fixed' ? track.value : -track.value);
	}
	for (const { gridCell: cell } of children) rows.push(cell?.column ?? 0, cell?.row ?? 0, cell?.columnSpan ?? 1, cell?.rowSpan ?? 1);
	return new Float64Array(rows);
}

/** Shared with HTML export; positions are zero-based, spans include occupied gaps. */
export function inCanvasLayout(child: CanvasShape): boolean {
	return child.visible !== false && child.layoutPositioning !== 'absolute';
}

/** The inspector and HTML export use the same placements as the measured layout. */
export const canvasGridLayout = new WeakCachedFunction((frame: Frame) => {
	const grid = frame.autoLayout?.grid;
	if (!grid) return undefined;
	const children = frame.children.filter(inCanvasLayout);
	const result = canvasRuntime().gridCells(gridInput(grid, children));
	const rows = Array.from({ length: result[0] }, (_, index) => grid.rows[index] ?? { sizing: 'fill', value: 1 } as const);
	const cells = new Map(children.map((child, index) => {
		const i = index * 4 + 1;
		return [child.id, { column: result[i], row: result[i + 1], columnSpan: result[i + 2], rowSpan: result[i + 3] }];
	}));
	return { rows, cells };
});
