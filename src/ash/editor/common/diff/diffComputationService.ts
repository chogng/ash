import { type ILinesDiffComputerOptions } from './linesDiffComputer.js';

/** One immutable text document with LF line endings supplied to a diff computation. */
export interface DiffComputationDocument {
	readonly version: number;
	readonly text: string;
}

/** One version-pinned request for a presentation-independent text diff. */
export interface DiffComputationRequest {
	readonly original: DiffComputationDocument;
	readonly modified: DiffComputationDocument;
	readonly options: ILinesDiffComputerOptions;
}

export const diffWorkerChannel = { protocol: 'ash.editor.diff', version: 4 };

export const maxLiveEditLength = 16 * 1024;
export const maxLiveEdits = 128;
/** Coordinates are zero-based UTF-16 positions in the document before this edit. */
export type LiveDiffEdit = readonly [startLine: number, startColumn: number, endLine: number, endColumn: number, text: string];

/** Each comparison can be decoded independently, even if a prior request was cancelled. */
export function compactDiffRequest(request: DiffComputationRequest, statisticsOnly = false) {
	const original = request.original.text;
	const modified = request.modified.text;
	if (Math.min(original.length, modified.length) < 64 * 1024) return { request };
	const [start, suffix] = sharedLineOffsets(original, modified);
	if (!start && !suffix) return { request };
	// Keep the first shared newline in both statistics windows. This keeps
	// CRLF intact and distinguishes an empty changed line from an empty file.
	const end = statisticsOnly && suffix ? suffix - 1 : suffix;
	const modifiedWindow = { ...request.modified, text: modified.slice(start, modified.length - end) };
	if (statisticsOnly && modifiedWindow.text && start + end < original.length) {
		const originalWindow = { ...request.original, text: original.slice(start, original.length - end) };
		return { request: { ...request, original: originalWindow, modified: modifiedWindow } };
	}
	return { request: { ...request, modified: modifiedWindow }, sharedEdges: [start, end] };
}

export function changedText(before: string, after: string): [string, string] {
	const original = before.includes('\r') ? before.replace(/\r\n?/g, '\n') : before;
	const modified = after.includes('\r') ? after.replace(/\r\n?/g, '\n') : after;
	const [start, suffix] = sharedLineOffsets(original, modified);
	return [original.slice(start, original.length - suffix), modified.slice(start, modified.length - suffix)];
}

/** Compare blocks before splitting so a local edit only allocates lines near the edit. */
function sharedLineOffsets(original: string, modified: string): [number, number] {
	const limit = Math.min(original.length, modified.length);
	const block = 4096;
	let start = 0;
	while (start + block <= limit && original.slice(start, start + block) === modified.slice(start, start + block)) start += block;
	// Keep both partial lines, including an empty line at the start or end of either side.
	if (start) start = original.lastIndexOf('\n', start - 1) + 1;
	let suffix = 0;
	while (start + suffix + block <= limit
		&& original.slice(original.length - suffix - block, original.length - suffix) === modified.slice(modified.length - suffix - block, modified.length - suffix)) {
		suffix += block;
	}
	if (suffix) {
		const newline = original.indexOf('\n', original.length - suffix);
		suffix = newline < 0 ? 0 : original.length - newline;
	}
	return [start, suffix];
}

export function isIndex(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) >= 0;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}
