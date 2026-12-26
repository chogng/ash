import type { TreeKeyboardNavigationLabelProvider } from '../../../../../base/browser/ui/tree/tree.js';
import { SessionsListRenderedRows } from './sessionsListRenderedRows.js';

function fold(text: string): string {
	const lower = text.toLowerCase();
	// Keep marks outside the combining diacritics block, including vowel signs in other scripts.
	return /[^\x00-\x7f]/.test(lower)
		? lower.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').normalize('NFC').replace(/ς/g, 'σ')
		: lower;
}

/** Query words may match different fields of the same conversation, in any order. */
export class SessionsListSearchQuery {
	private readonly words: readonly string[];

	constructor(pattern: string) {
		this.words = Array.from(new Set(fold(pattern).split(/\s+/u).filter(Boolean)));
	}

	matches(title: string, description?: string): boolean {
		if (!this.words.length) return true;
		const text = fold(description ? title + ' ' + description : title);
		return this.words.every(word => text.includes(word));
	}
}

export class SessionsListSearchFilter implements TreeKeyboardNavigationLabelProvider<HTMLElement> {
	constructor(private readonly fields: (element: HTMLElement) => string) {}

	getKeyboardNavigationLabel(element: HTMLElement): string {
		return SessionsListRenderedRows.getRowLabel(element);
	}

	createFindMatcher(pattern: string): (element: HTMLElement) => boolean {
		const query = new SessionsListSearchQuery(pattern);
		return element => element.dataset.item !== undefined && query.matches(this.getKeyboardNavigationLabel(element), this.fields(element));
	}
}
