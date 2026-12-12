import { isRecord } from '../../../base/common/types.js';

export const WORD_APPLICATION_CHANNEL = 'ash:native-host:word-application';

interface WordChange {
	readonly start: number;
	readonly end: number;
	readonly text: string;
}

export type WordRequest =
	| { readonly action: 'connect'; }
	| { readonly action: 'read' | 'disconnect'; readonly id: string; }
	| { readonly action: 'edit'; readonly id: string; readonly expected: string; readonly changes: readonly WordChange[]; };

export type WordResult =
	| { readonly kind: 'document'; readonly id: string; readonly name: string; }
	| { readonly kind: 'text'; readonly content: string; }
	| { readonly kind: 'applied' | 'disconnected' | 'unavailable' | 'conflict' | 'protected' | 'tooLarge' | 'busy' | 'failed' | 'inactive'; };

const limit = 512 * 1024;

export function validateWordRequest(value: unknown): WordRequest {
	const invalid = () => new TypeError('Invalid Word application request');
	if (!isRecord(value)) { throw invalid(); }
	const { action, id, expected, changes } = value;
	if (action === 'connect') { return { action }; }
	if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/u.test(id)) { throw invalid(); }
	if (action === 'disconnect' || action === 'read') { return { action, id }; }
	if (action !== 'edit' || typeof expected !== 'string' || expected.length > limit
		|| !Array.isArray(changes) || !changes.length || changes.length > 100) { throw invalid(); }
	let previousStart = -1;
	let previousEnd = 0;
	let size = expected.length;
	return {
		action, id, expected, changes: changes.map(change => {
			if (!isRecord(change)) { throw invalid(); }
			const { start, end, text } = change;
			if (typeof start !== 'number' || typeof end !== 'number' || !Number.isInteger(start) || !Number.isInteger(end)
				|| start <= previousStart || start < previousEnd || end < start || end > expected.length
				|| (start === end && end !== expected.length) || /[\r\n\u0000-\u0008]/u.test(expected.slice(start, end))
				|| typeof text !== 'string' || /[\u0000-\u0008\u000b-\u001f]/u.test(text)) { throw invalid(); }
			previousStart = start;
			previousEnd = end;
			size += text.length - (end - start);
			if (size > limit) { throw invalid(); }
			return { start, end, text };
		}),
	};
}

export function validateWordResult(value: unknown): WordResult {
	if (isRecord(value)) {
		const { kind, name, id, content } = value;
		switch (kind) {
			case 'document':
				if (typeof id === 'string' && /^[a-f0-9-]{36}$/u.test(id) && typeof name === 'string' && name.length && name.length <= 512) {
					return { kind, id, name };
				}
				break;
			case 'text':
				if (typeof content === 'string' && content.length <= limit) { return { kind, content }; }
				break;
			case 'applied': case 'disconnected': case 'unavailable': case 'conflict':
			case 'protected': case 'tooLarge': case 'busy': case 'failed': case 'inactive':
				return { kind };
		}
	}
	throw new TypeError('Invalid Word application response');
}
