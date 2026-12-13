/** Insertion order also defines the reference indices in a saved grid. */
export const partGridEdges = ['left', 'right', 'top', 'bottom'] as const;
export type PartGridEdge = typeof partGridEdges[number];

export interface IPartGridCellState<T> {
	readonly edge: PartGridEdge;
	readonly reference?: number;
	readonly size: number;
	readonly editors: T;
}
