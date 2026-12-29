export interface MatchingEdges {
	prefix: number;
	suffix: number;
}

export function linesEqual(a: string, b: string, trim: boolean): boolean {
	return a === b || trim && a.trim() === b.trim();
}

/** The full window needs no temporary copy of the line array. */
export function joinLines(lines: string[], start: number, end: number): string {
	return (start === 0 && end === lines.length ? lines : lines.slice(start, end)).join('\n');
}
