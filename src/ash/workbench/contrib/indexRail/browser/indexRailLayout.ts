/** Limit the number of marks without removing items from the list. */
export function groupIndexRailItems<T>(items: readonly T[], budget: number): readonly (readonly T[])[] {
	const count = Math.min(items.length, Math.max(1, budget));
	return Array.from({ length: count }, (_, index) =>
		items.slice(Math.floor(index * items.length / count), Math.floor((index + 1) * items.length / count)));
}
