import type { IDimension } from '../../../../base/browser/dom.js';
import type { IPositionedRectangle } from '../../../../base/browser/geometry.js';
import type { SashPresentation } from '../../../../base/browser/ui/sash/sash.js';

export interface IGridEdgeInsets {
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
	readonly left: number;
}

export const NO_GRID_EDGE_INSETS: IGridEdgeInsets = {
	top: 0,
	right: 0,
	bottom: 0,
	left: 0,
};

/** Bounds are relative to the grid. Odd gaps give the trailing edge the spare pixel. */
export function getGridEdgeInsets(grid: IDimension, bounds: IPositionedRectangle, gap: number): IGridEdgeInsets {
	if (!gap) return NO_GRID_EDGE_INSETS;
	const before = Math.floor(gap / 2);
	const after = gap - before;
	return {
		top: bounds.top > 0 ? before : 0,
		right: bounds.left + bounds.width < grid.width ? after : 0,
		bottom: bounds.top + bounds.height < grid.height ? after : 0,
		left: bounds.left > 0 ? before : 0,
	};
}

/** GridView propagates presentation to its own split nodes, leaving nested content grids alone. */
export function gridGapSashPresentation(gap: number): SashPresentation {
	return gap > 0 ? { type: 'inset', gap } : undefined;
}
