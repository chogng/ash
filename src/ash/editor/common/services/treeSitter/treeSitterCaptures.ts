import type { RelativeToken } from './treeSitterLibraryService.js';

export interface Capture {
	readonly start: number;
	readonly end: number;
	readonly name: string;
	readonly priority: number;
	readonly languageId?: string;
}

export function flattenCaptures(captures: readonly Capture[]): readonly RelativeToken[] {
	const events = captures.flatMap((capture, order) => {
		const value = { ...capture, order };
		return [{ offset: capture.start, entering: true, value }, { offset: capture.end, entering: false, value }];
	}).sort((a, b) => a.offset - b.offset);
	const active = new Set<typeof events[number]['value']>();
	const tokens: RelativeToken[] = [];
	for (let index = 0; index < events.length;) {
		const start = events[index]!.offset;
		while (index < events.length && events[index]!.offset === start) {
			const event = events[index++]!;
			if (event.entering) active.add(event.value);
			else active.delete(event.value);
		}
		const end = events[index]?.offset;
		if (end === undefined) break;
		let winner: typeof events[number]['value'] | undefined;
		let language: typeof events[number]['value'] | undefined;
		for (const capture of active) {
			if (capture.languageId && (!language || capture.priority > language.priority)) language = capture;
			if (capture.name && (!winner || capture.priority > winner.priority || (capture.priority === winner.priority && capture.order > winner.order))) winner = capture;
		}
		if (!winner && !language) continue;
		const name = winner?.name ?? 'none', languageId = language?.languageId;
		const previous = tokens.at(-1);
		if (previous && previous.end === start && previous.name === name && previous.languageId === languageId) tokens[tokens.length - 1] = { ...previous, end };
		else tokens.push({ start, end, name, languageId });
	}
	return tokens;
}
