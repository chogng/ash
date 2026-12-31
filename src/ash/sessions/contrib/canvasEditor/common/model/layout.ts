import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { canvasInput, canvasRuntime } from '../engine/canvasRuntime.js';
import type { CanvasTextMeasurer, CanvasTextShape } from './canvasText.js';
import { moveCanvasShape, type CanvasAutoLayout, type CanvasConstraint, type CanvasGrid, type CanvasGridTrack, type CanvasShape } from './canvasDocument.js';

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
export function resolveCanvasEditLayout(shapes: readonly CanvasShape[], previous: readonly CanvasShape[], measureText?: CanvasTextMeasurer): readonly CanvasShape[] {
	return layoutRoots(shapes, previous, { measureText, reuse: true });
}

interface LayoutContext {
	readonly measureText?: CanvasTextMeasurer;
	readonly reuse: boolean;
}

function layoutRoots(shapes: readonly CanvasShape[], previous: readonly CanvasShape[], context: LayoutContext): readonly CanvasShape[] {
	const before = previousSiblings(previous);
	return layoutSiblings(shapes, (shape, index) => {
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

function layoutSiblings(shapes: readonly CanvasShape[], resolve: (shape: CanvasShape, index: number) => CanvasShape): readonly CanvasShape[] {
	let changed: CanvasShape[] | undefined;
	for (let i = 0; i < shapes.length; i++) {
		const next = resolve(shapes[i], i);
		if (next !== shapes[i]) changed ??= shapes.slice(0, i);
		changed?.push(next);
	}
	return changed ?? shapes;
}

function lowerBound(shape: CanvasShape, axis: Axis): number {
	const padding = shape.kind === 'frame' ? shape.autoLayout?.padding : undefined;
	return Math.max(minimumSize, shape.sizeLimits?.[axis === 'width' ? 'minWidth' : 'minHeight'] ?? 0,
		padding ? axis === 'width' ? padding.left + padding.right : padding.top + padding.bottom : 0);
}

function limit(shape: CanvasShape, axis: Axis, value: number): number {
	return Math.max(lowerBound(shape, axis), Math.min(value, shape.sizeLimits?.[axis === 'width' ? 'maxWidth' : 'maxHeight'] ?? Infinity));
}

function constrain(position: number, size: number, oldSize: number, newSize: number, mode: CanvasConstraint): [number, number] {
	const delta = newSize - oldSize;
	switch (mode) {
		case 'center': return [position + delta / 2, size];
		case 'end': return [position + delta, size];
		case 'stretch': return [position, Math.max(minimumSize, size + delta)];
		case 'scale': return [position * newSize / oldSize, Math.max(minimumSize, size * newSize / oldSize)];
		default: return [position, size];
	}
}

function layoutShape(input: CanvasShape, previous: CanvasShape | undefined, imposed: Dimensions, context: LayoutContext): CanvasShape {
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
	const freeChild = (child: CanvasShape, index: number, frame: Frame): CanvasShape => {
		const old = before(child, index);
		let resized = child;
		if (oldFrame && old && (oldFrame.width !== frame.width || oldFrame.height !== frame.height)) {
			const [x, width] = constrain(child.x, child.width, oldFrame.width, frame.width, child.constraints?.horizontal ?? 'start');
			const [y, height] = constrain(child.y, child.height, oldFrame.height, frame.height, child.constraints?.vertical ?? 'start');
			const moved = moveCanvasShape(child, x, y);
			resized = width === moved.width && height === moved.height ? moved : { ...moved, width, height };
		}
		// A former flow child can have an imposed size and needs a fresh measurement.
		if (context.reuse && resized === old && (!oldFrame?.autoLayout || old.layoutPositioning === 'absolute')) return resized;
		return layoutShape(resized, old, {}, context);
	};
	if (!layout) {
		const children = layoutSiblings(shape.children, (child, index) => freeChild(child, index, shape));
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
	const result = layout.direction === 'grid' && layout.grid
		? layoutGrid({ ...shape, children: visible }, layout, layout.grid, measured, imposed, resize)
		: layoutFlow({ ...shape, children: visible }, layout, measured, imposed, resize);
	const resolved = new Map(result.children.map(child => [child.id, child]));
	const children = layoutSiblings(shape.children, (child, index) => resolved.get(child.id) ?? (child.layoutPositioning === 'absolute' ? freeChild(child, index, result) : child));
	return children === shape.children && result.width === shape.width && result.height === shape.height ? shape : { ...result, children };
}

function offset(alignment: 'start' | 'center' | 'end' | 'space-between', available: number): number {
	return alignment === 'center' ? available / 2 : alignment === 'end' ? available : 0;
}

/** Equal fill shares are reallocated when a sibling reaches a minimum or maximum. */
function allocateFill(children: readonly CanvasShape[], axis: Axis, available: number): Map<CanvasShape, number> {
	const result = new Map<CanvasShape, number>();
	let pending = [...children];
	while (pending.length) {
		const share = available / pending.length;
		const total = pending.reduce((sum, child) => sum + limit(child, axis, share), 0);
		const frozen = pending.filter(child => total > available ? limit(child, axis, share) > share : limit(child, axis, share) < share);
		if (!frozen.length) {
			for (const child of pending) { result.set(child, limit(child, axis, share)); }
			break;
		}
		for (const child of frozen) { const size = limit(child, axis, share); result.set(child, size); available -= size; }
		pending = pending.filter(child => !result.has(child));
	}
	return result;
}

function layoutFlow(shape: Frame, layout: CanvasAutoLayout, measured: readonly CanvasShape[], imposed: Dimensions, resize: (index: number, size: Dimensions) => CanvasShape): Frame {
	const horizontal = layout.direction === 'horizontal';
	const main: Axis = horizontal ? 'width' : 'height';
	const cross: Axis = horizontal ? 'height' : 'width';
	const pad = layout.padding;
	const mainStart = horizontal ? pad.left : pad.top;
	const crossStart = horizontal ? pad.top : pad.left;
	const mainPadding = horizontal ? pad.left + pad.right : pad.top + pad.bottom;
	const crossPadding = horizontal ? pad.top + pad.bottom : pad.left + pad.right;
	const dimensions = { width: shape.width, height: shape.height };
	const hug = (axis: Axis): boolean => layout[axis] === 'hug' && imposed[axis] === undefined;
	const fills = (child: CanvasShape, axis: Axis): boolean => child.kind !== 'group' && child.sizing?.[axis] === 'fill' && !hug(axis);
	const allocations: Dimensions[] = measured.map(() => ({}));
	if (!layout.wrap && !hug(cross)) {
		measured = measured.map((child, index) => {
			if (!fills(child, cross)) { return child; }
			allocations[index][cross] = dimensions[cross] - crossPadding;
			return resize(index, allocations[index]);
		});
	}
	const naturalMain = measured.reduce((sum, child) => sum + child[main], 0) + Math.max(0, measured.length - 1) * layout.gap + mainPadding;
	if (hug(main)) { dimensions[main] = limit(shape, main, naturalMain); }
	const availableMain = Math.max(0, dimensions[main] - mainPadding);
	// Fill items wrap using their minimum, not their previous allocated width. This keeps
	// line breaking stable across repeated edits and allows them to share each new line.
	const lines: number[][] = [];
	let used = 0;
	for (let index = 0; index < measured.length; index++) {
		const basis = fills(measured[index], main) ? lowerBound(measured[index], main) : measured[index][main];
		let line = lines.at(-1);
		if (!line || (layout.wrap && line.length > 0 && used + layout.gap + basis > availableMain + 1e-9)) { line = []; lines.push(line); used = 0; }
		used += (line.length ? layout.gap : 0) + basis;
		line.push(index);
	}
	const children = [...measured];
	for (const line of lines) {
		const filling = line.map(index => measured[index]).filter(child => fills(child, main));
		const fixed = line.reduce((sum, index) => sum + (fills(measured[index], main) ? 0 : measured[index][main]), 0);
		const allocated = allocateFill(filling, main, availableMain - fixed - Math.max(0, line.length - 1) * layout.gap);
		for (const index of line) {
			const size = allocated.get(measured[index]);
			if (size !== undefined) { allocations[index][main] = size; children[index] = resize(index, allocations[index]); }
		}
	}
	const crossGap = layout.crossGap ?? layout.gap;
	const lineSizes = lines.map(line => Math.max(0, ...line.map(index => children[index][cross])));
	const naturalCross = lineSizes.reduce((sum, size) => sum + size, 0) + Math.max(0, lines.length - 1) * crossGap + crossPadding;
	if (hug(cross)) { dimensions[cross] = limit(shape, cross, naturalCross); }
	// No-wrap has one line spanning the content box. Wrapped lines retain their content
	// size, with the complete line stack aligned inside the frame (CSS align-content).
	if (!layout.wrap && lineSizes.length) { lineSizes[0] = dimensions[cross] - crossPadding; }
	let crossCursor = crossStart + (layout.wrap ? offset(layout.align, dimensions[cross] - naturalCross) : 0);
	for (const [lineIndex, line] of lines.entries()) {
		for (const index of line) {
			if (layout.wrap && fills(children[index], cross)) { allocations[index][cross] = lineSizes[lineIndex]; children[index] = resize(index, allocations[index]); }
		}
		const remaining = Math.max(0, availableMain - Math.max(0, line.length - 1) * layout.gap - line.reduce((sum, index) => sum + children[index][main], 0));
		let cursor = mainStart + offset(layout.justify, remaining);
		const gap = layout.gap + (layout.justify === 'space-between' && line.length > 1 ? remaining / (line.length - 1) : 0);
		for (const index of line) {
			const child = children[index];
			const crossPosition = crossCursor + offset(layout.align, lineSizes[lineIndex] - child[cross]);
			children[index] = moveCanvasShape(child, horizontal ? cursor : crossPosition, horizontal ? crossPosition : cursor);
			cursor += child[main] + gap;
		}
		crossCursor += lineSizes[lineIndex] + crossGap;
	}
	return { ...shape, ...dimensions, children };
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
	const { cells, rows } = placeGridCells(children, grid);
	return { rows, cells: new Map(children.map((child, index) => [child.id, cells[index]])) };
});

function placeGridCells(children: readonly CanvasShape[], grid: CanvasGrid) {
	const columns = grid.columns.length;
	const occupied = new Map<number, Set<number>>();
	let rowCount = grid.autoRows ? 0 : grid.rows.length;
	let cursor = 0;
	const cells = children.map(child => {
		const columnSpan = Math.min(columns, child.gridCell?.columnSpan ?? 1);
		const rowSpan = child.gridCell?.rowSpan ?? 1;
		const manual = grid.positioning === 'manual' && (child.gridCell?.column !== undefined || child.gridCell?.row !== undefined);
		let cell = manual ? ((child.gridCell?.row ?? 1) - 1) * columns + Math.min(columns - columnSpan, (child.gridCell?.column ?? 1) - 1) : cursor;
		const fits = (): boolean => {
			if (cell % columns + columnSpan > columns) { return false; }
			for (let row = Math.floor(cell / columns); row < Math.floor(cell / columns) + rowSpan; row++) {
				for (let column = cell % columns; column < cell % columns + columnSpan; column++) { if (occupied.get(row)?.has(column)) { return false; } }
			}
			return true;
		};
		while (!fits()) { cell++; }
		const row = Math.floor(cell / columns); const column = cell % columns;
		for (let y = row; y < row + rowSpan; y++) {
			let cells = occupied.get(y);
			if (!cells) { cells = new Set(); occupied.set(y, cells); }
			for (let x = column; x < column + columnSpan; x++) { cells.add(x); }
		}
		if (!manual) { cursor = cell + columnSpan; }
		rowCount = Math.max(rowCount, row + rowSpan);
		return { column, row, columnSpan, rowSpan };
	});
	const rows = Array.from({ length: rowCount }, (_, index) => grid.rows[index] ?? { sizing: 'fill', value: 1 } as const);
	return { cells, rows };
}

function trackSizes(tracks: readonly CanvasGridTrack[], contributions: readonly { start: number; span: number; size: number; }[], gap: number, available?: number): number[] {
	const sizes = tracks.map(track => track.sizing === 'fixed' ? track.value : 0);
	// Single-cell contributions establish track minima before spanning items distribute
	// their remaining content over flexible tracks. Fixed tracks never grow implicitly.
	for (const item of [...contributions].sort((a, b) => a.span - b.span)) {
		const indices = Array.from({ length: item.span }, (_, index) => item.start + index);
		const extra = item.size - (item.span - 1) * gap - indices.reduce((sum, index) => sum + sizes[index], 0);
		const flexible = indices.filter(index => tracks[index].sizing !== 'fixed');
		if (extra > 0 && flexible.length) { for (const index of flexible) { sizes[index] += extra / flexible.length; } }
	}
	const fractions = tracks.reduce((sum, track) => sum + (track.sizing === 'fill' ? track.value : 0), 0);
	if (fractions) {
		const fraction = available === undefined
			? tracks.reduce((max, track, index) => track.sizing === 'fill' ? Math.max(max, sizes[index] / track.value) : max, 0)
			: Math.max(0, available - Math.max(0, tracks.length - 1) * gap - tracks.reduce((sum, track, index) => sum + (track.sizing === 'fill' ? 0 : sizes[index]), 0)) / fractions;
		for (const [index, track] of tracks.entries()) { if (track.sizing === 'fill') { sizes[index] = fraction * track.value; } }
	}
	return sizes;
}

function layoutGrid(shape: Frame, layout: CanvasAutoLayout, grid: CanvasGrid, measured: readonly CanvasShape[], imposed: Dimensions, resize: (index: number, size: Dimensions) => CanvasShape): Frame {
	const { cells, rows } = placeGridCells(measured, grid);
	const pad = layout.padding;
	const rowGap = layout.crossGap ?? layout.gap;
	const dimensions = { width: shape.width, height: shape.height };
	const children = [...measured];
	const sizes = (axis: Axis, tracks: readonly CanvasGridTrack[], gap: number, padding: number): number[] => {
		const contributions = cells.map((cell, index) => ({ start: axis === 'width' ? cell.column : cell.row, span: axis === 'width' ? cell.columnSpan : cell.rowSpan, size: children[index][axis] }));
		if (layout[axis] === 'hug' && imposed[axis] === undefined) {
			const natural = trackSizes(tracks, contributions, gap);
			dimensions[axis] = limit(shape, axis, natural.reduce((sum, size) => sum + size, 0) + Math.max(0, tracks.length - 1) * gap + padding);
		}
		return trackSizes(tracks, contributions, gap, dimensions[axis] - padding);
	};
	const spanSize = (tracks: readonly number[], start: number, span: number, gap: number): number => tracks.slice(start, start + span).reduce((sum, size) => sum + size, 0) + (span - 1) * gap;
	const tracks: Record<Axis, number[]> = { width: [], height: [] };
	const allocated: Dimensions[] = children.map(() => ({}));
	// Resolve the definite dimension first, so nested horizontal or vertical wrapping
	// can report its new content size before the other dimension hugs it.
	const axes: Axis[] = layout.width === 'hug' && imposed.width === undefined && (layout.height === 'fixed' || imposed.height !== undefined) ? ['height', 'width'] : ['width', 'height'];
	for (const axis of axes) {
		const horizontal = axis === 'width';
		const gap = horizontal ? layout.gap : rowGap;
		tracks[axis] = sizes(axis, horizontal ? grid.columns : rows, gap, horizontal ? pad.left + pad.right : pad.top + pad.bottom);
		for (const [index, cell] of cells.entries()) {
			if (children[index].kind !== 'group' && children[index].sizing?.[axis] === 'fill') {
				allocated[index][axis] = spanSize(tracks[axis], horizontal ? cell.column : cell.row, horizontal ? cell.columnSpan : cell.rowSpan, gap);
				children[index] = resize(index, allocated[index]);
			}
		}
	}
	const columns = tracks.width, heights = tracks.height;
	const offsets = (sizes: readonly number[]) => {
		let total = 0;
		return sizes.map(size => { const start = total; total += size; return start; });
	};
	const lefts = offsets(columns), tops = offsets(heights);
	for (const [index, cell] of cells.entries()) {
		const width = spanSize(columns, cell.column, cell.columnSpan, layout.gap);
		const height = spanSize(heights, cell.row, cell.rowSpan, rowGap);
		const child = children[index];
		const x = pad.left + lefts[cell.column] + cell.column * layout.gap + offset(child.gridCell?.horizontal ?? 'start', width - child.width);
		const y = pad.top + tops[cell.row] + cell.row * rowGap + offset(child.gridCell?.vertical ?? 'start', height - child.height);
		children[index] = moveCanvasShape(child, x, y);
	}
	return { ...shape, ...dimensions, children };
}
