import { mapCanvasSiblings } from './canvasShapes.js';
import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { canvasInput, canvasRuntime } from '../engine/canvasRuntime.js';
import type { CanvasTextMeasurer, CanvasTextShape } from './canvasText.js';
import { moveCanvasShape, type CanvasAutoLayout, type CanvasConstraint, type CanvasGrid, type CanvasShape } from './canvasDocument.js';

type Axis = 'width' | 'height';
type Frame = Extract<CanvasShape, { kind: 'frame'; }>;
type Dimensions = Partial<Record<Axis, number>>;
const minimumSize = 0.001;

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

function layoutRoots(shapes: readonly CanvasShape[], previous: readonly CanvasShape[], context: LayoutContext): readonly CanvasShape[] {
	if (!previous.length) return mapCanvasSiblings(shapes, shape => layoutShape(shape, undefined, {}, context));
	const before = previousSiblings(previous);
	return mapCanvasSiblings(shapes, (shape, index) => {
		const old = before(shape, index);
		return context.reuse && shape === old ? shape : layoutShape(shape, old, {}, context);
	});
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

function lowerBound(shape: CanvasShape, axis: Axis): number {
	const padding = shape.kind === 'frame' ? shape.autoLayout?.padding : undefined;
	return Math.max(minimumSize, shape.sizeLimits?.[axis === 'width' ? 'minWidth' : 'minHeight'] ?? 0,
		padding ? axis === 'width' ? padding.left + padding.right : padding.top + padding.bottom : 0);
}

function limit(shape: CanvasShape, axis: Axis, value: number): number {
	return Math.max(lowerBound(shape, axis), Math.min(value, shape.sizeLimits?.[axis === 'width' ? 'maxWidth' : 'maxHeight'] ?? Infinity));
}

const constraint = { start: 0, center: 1, end: 2, stretch: 3, scale: 4 } satisfies Record<CanvasConstraint, number>;

function constrainChildren(previous: Frame, frame: Frame, children: readonly CanvasShape[]): Float64Array {
	const rows = new Float64Array(4 + children.length * 6);
	rows.set([previous.width, previous.height, frame.width, frame.height]);
	for (const [i, child] of children.entries()) {
		if (child.constraints) rows.set([child.x, child.y, child.width, child.height, constraint[child.constraints.horizontal], constraint[child.constraints.vertical]], 4 + i * 6);
	}
	canvasRuntime().constrainChildren(rows);
	return rows;
}

function positioned(child: CanvasShape, rows: Float64Array, i: number): CanvasShape {
	const moved = moveCanvasShape(child, rows[i], rows[i + 1]);
	const width = rows[i + 2], height = rows[i + 3];
	return width === moved.width && height === moved.height ? moved : { ...moved, width, height };
}

function layoutShape(input: CanvasShape, previous: CanvasShape | undefined, imposed: Dimensions, context: LayoutContext): CanvasShape {
	// A sibling's new allocation can invalidate a previously clean subtree.
	if (context.dirty && previous && !context.dirty.has(input.id) && input.width === previous.width && input.height === previous.height
		&& (imposed.width === undefined || imposed.width === input.width) && (imposed.height === undefined || imposed.height === input.height)) {
		// A fixed boundary can contain dirty descendants without needing its
		// own grid or flow solved again.
		if ('children' in input && 'children' in previous && input.children !== previous.children) {
			const children = layoutRoots(input.children, previous.children, context);
			if (children !== input.children) return { ...input, children };
		}
		return input;
	}
	if (input.kind !== 'frame' && input.kind !== 'group' && input.kind !== 'text' && !input.sizeLimits &&
		imposed.width === undefined && imposed.height === undefined && input.width >= minimumSize && input.height >= minimumSize) return input;
	const shape = layoutContents(input, previous, imposed, context);
	if (shape.kind !== 'frame' && shape.kind !== 'group') { return shape; }
	// Fixed layers must leave auto layout before they can be pinned. Paint order is canonical.
	if (!shape.children.some(child => child.scrollPosition === 'fixed')) return shape;
	const children = shape.children.map(child => shape.kind === 'frame' && shape.autoLayout && child.scrollPosition === 'fixed' && child.layoutPositioning !== 'absolute' ? { ...child, scrollPosition: 'scroll' as const } : child);
	return { ...shape, children: [...children.filter(child => child.scrollPosition !== 'fixed'), ...children.filter(child => child.scrollPosition === 'fixed')] };
}

function layoutContents(input: CanvasShape, previous: CanvasShape | undefined, imposed: Dimensions, context: LayoutContext): CanvasShape {
	const { measureText } = context;
	const width = limit(input, 'width', imposed.width ?? input.width), height = limit(input, 'height', imposed.height ?? input.height);
	const shape = width === input.width && height === input.height ? input : { ...input, width, height };
	if (shape.kind === 'group') {
		const children = layoutRoots(shape.children, previous?.kind === 'group' ? previous.children : [], context);
		return children === shape.children ? shape : { ...shape, children };
	}
	if (shape.kind === 'text' && measureText && shape.textAutoResize && shape.textAutoResize !== 'none') {
		const autoWidth = shape.textAutoResize === 'width' && imposed.width === undefined;
		const natural = measureText(shape, autoWidth ? undefined : shape.width);
		const width = autoWidth ? limit(shape, 'width', natural.width) : shape.width;
		const measured = autoWidth && width < natural.width ? measureText({ ...shape, textAutoResize: 'height' }, width) : natural;
		const height = measured.height;
		const measuredHeight = imposed.height === undefined ? limit(shape, 'height', height) : shape.height;
		return width === shape.width && measuredHeight === shape.height ? shape : { ...shape, width, height: measuredHeight };
	}
	if (shape.kind !== 'frame') { return shape; }
	const oldFrame = previous?.kind === 'frame' ? previous : undefined;
	const before = previousSiblings(oldFrame?.children ?? []);
	const layout = shape.autoLayout;
	let constraints: Float64Array | undefined;
	const freeChild = (child: CanvasShape, index: number, frame: Frame): CanvasShape => {
		const old = before(child, index);
		let resized = child;
		if (oldFrame && old && child.constraints && (oldFrame.width !== frame.width || oldFrame.height !== frame.height)) {
			constraints ??= constrainChildren(oldFrame, frame, shape.children);
			resized = positioned(child, constraints, 4 + index * 6);
		}
		// A former flow child can have an imposed size and needs a fresh measurement.
		if (context.reuse && resized === old && (!oldFrame?.autoLayout || old.layoutPositioning === 'absolute')) return resized;
		return layoutShape(resized, old, {}, context);
	};
	if (!layout) {
		const children = mapCanvasSiblings(shape.children, (child, index) => freeChild(child, index, shape));
		return children === shape.children ? shape : { ...shape, children };
	}
	const visible = shape.children.filter(inCanvasLayout);
	const measured = visible.map((child, index) => layoutShape(child, before(child, index), {}, context));
	// Each allocation starts from the input tree, not an already resized subtree: free-frame
	// constraints and animation offsets must be applied only once to the final dimensions.
	const resize = (index: number, size: Dimensions): CanvasShape => {
		const child = visible[index];
		// An unchanged fixed allocation reuses the measured subtree. Hug axes
		// and auto-resizing text can change behavior when a size is imposed.
		const fixed = (axis: Axis) => size[axis] === undefined || (size[axis] === child[axis] && (child.kind !== 'frame' || child.autoLayout?.[axis] !== 'hug'));
		if (child.kind !== 'text' && fixed('width') && fixed('height')) return measured[index];
		return layoutShape(child, before(child, index), size, context);
	};
	const result = layoutFrame(shape, layout, measured, imposed, resize);
	const resolved = new Map(result.children.map(child => [child.id, child]));
	const children = mapCanvasSiblings(shape.children, (child, index) => resolved.get(child.id) ?? (child.layoutPositioning === 'absolute' ? freeChild(child, index, result) : child));
	return children === shape.children && result.width === shape.width && result.height === shape.height ? shape : { ...result, children };
}

const alignment = { start: 0, center: 0.5, end: 1, 'space-between': -1 };

function limits(shape: CanvasShape): number[] {
	return [lowerBound(shape, 'width'), lowerBound(shape, 'height'), shape.sizeLimits?.maxWidth ?? Infinity, shape.sizeLimits?.maxHeight ?? Infinity];
}

function gridInput(grid: CanvasGrid, children: readonly CanvasShape[]): Float64Array {
	const rows = [grid.columns.length, grid.rows.length, Number(grid.autoRows), Number(grid.positioning === 'manual')];
	for (const tracks of [grid.columns, grid.rows]) {
		for (const track of tracks) rows.push(track.sizing === 'hug' ? 0 : track.sizing === 'fixed' ? track.value : -track.value);
	}
	for (const { gridCell: cell } of children) rows.push(cell?.column ?? 0, cell?.row ?? 0, cell?.columnSpan ?? 1, cell?.rowSpan ?? 1);
	return new Float64Array(rows);
}

// The solver only needs local geometry. A host callback measures nested content
// at a new allocation, with NaN denoting an axis that is still unconstrained.
function layoutFrame(shape: Frame, layout: CanvasAutoLayout, children: CanvasShape[], imposed: Dimensions, resize: (index: number, size: Dimensions) => CanvasShape): Frame {
	const { left, top, right, bottom } = layout.padding;
	const header = new Float64Array([shape.width, shape.height, ...limits(shape),
	Number(layout.width === 'hug' && imposed.width === undefined), Number(layout.height === 'hug' && imposed.height === undefined),
		left, top, right, bottom, layout.gap, layout.crossGap ?? layout.gap, Number(layout.direction === 'vertical'),
	Number(!!layout.wrap), alignment[layout.align], alignment[layout.justify]]);
	const rows = new Float64Array(children.length * 11);
	for (const [i, child] of children.entries()) {
		const sizing = child.kind === 'group' ? undefined : child.sizing;
		rows.set([child.width, child.height, ...limits(child), Number(sizing?.width === 'fill'), Number(sizing?.height === 'fill'),
		Number(child.kind === 'frame' || child.kind === 'text'), alignment[child.gridCell?.horizontal ?? 'start'], alignment[child.gridCell?.vertical ?? 'start']], i * 11);
	}
	const grid = layout.direction === 'grid' && layout.grid ? gridInput(layout.grid, children) : new Float64Array();
	const output = canvasRuntime().layoutFrame(header, rows, grid, {
		resize(index, width, height) {
			const child = resize(index, { width: Number.isNaN(width) ? undefined : width, height: Number.isNaN(height) ? undefined : height });
			children[index] = child;
			return new Float64Array([child.width, child.height]);
		}
	});
	for (let i = 0; i < children.length; i++) children[i] = positioned(children[i], output, 2 + i * 4);
	return { ...shape, width: output[0], height: output[1], children };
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
