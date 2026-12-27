/** Native input providers already rank and filter their results for the current text. */
export interface SimpleCompletionModel<T> {
	readonly items: readonly T[];
}
