import { isRecord } from '../../../base/common/types.js';

// A package can name visible elements. Page script, arbitrary attributes, form
// values and browser storage are never part of the extension contract.
const selectorKeys = ['identity', 'signedOut', 'navigation', 'collection', 'user', 'assistant', 'userText', 'assistantText', 'editor', 'submit', 'stop', 'busy'] as const;
export interface BrowserPageRules {
	readonly origin: string;
	readonly selectors: Readonly<Record<typeof selectorKeys[number], string>>;
}

export type BrowserPageCommand =
	| { readonly type: 'watch'; readonly binding: string; readonly rules: BrowserPageRules; }
	| { readonly type: 'submit'; readonly binding: string; readonly path: string; readonly request: string; readonly text: string; }
	| { readonly type: 'cancel'; readonly binding: string; readonly request: string; };

export interface BrowserPageSnapshot {
	readonly path: string;
	readonly title: string;
	readonly identity: string;
	readonly ready: boolean;
	readonly busy: boolean;
	readonly draft: boolean;
	readonly links: readonly { path: string; title: string; collection: boolean; }[];
	readonly messages: readonly { id: string; role: 'user' | 'assistant'; text: string; }[];
}

export type BrowserPageUpdate =
	| { type: 'snapshot'; binding: string; snapshot: BrowserPageSnapshot; }
	| { type: 'failed'; binding: string; request: string; }
	| { type: 'inactive'; binding: string; };

function string(value: unknown, max: number): value is string {
	return typeof value === 'string' && value.length <= max && !value.includes('\0');
}

export function isPagePath(value: unknown): value is string {
	return string(value, 1024) && /^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]*$/u.test(value);
}

function validSelector(value: unknown): boolean {
	// Limit selectors to bounded lists of simple tag, class, id and exact data markers.
	// In particular, a declaration cannot use value predicates, :has or nested queries.
	if (!string(value, 512)) return false;
	const selectors = value.split(',');
	return selectors.length <= 8 && selectors.every(part => {
		const words = part.trim().split(/\s+/u);
		return words.length <= 4 && words.every(word =>
			/^(?:[a-zA-Z][a-zA-Z0-9-]*)?(?:[.#][a-zA-Z_][\w-]*|\[data-[\w-]+(?:="[\w-]+")?\])$/u.test(word)
			|| /^[a-zA-Z][a-zA-Z0-9-]*$/u.test(word));
	});
}

export function pageRules(value: unknown): BrowserPageRules {
	if (!isRecord(value) || !string(value.origin, 2048) || !isRecord(value.selectors)) throw new TypeError('Invalid page binding');
	const url = new URL(value.origin);
	if (url.protocol !== 'https:' || url.origin !== value.origin || url.port || !url.hostname.includes('.')
		|| !/^[a-z0-9.-]+\.[a-z]+$/u.test(url.hostname)) throw new TypeError('Invalid page origin');
	const selectors = value.selectors;
	if (Object.keys(selectors).length !== selectorKeys.length || !selectorKeys.every(key => Object.hasOwn(selectors, key) && validSelector(selectors[key]))) {
		throw new TypeError('Invalid page selector');
	}
	return { origin: url.origin, selectors: selectors as BrowserPageRules['selectors'] };
}

function id(value: unknown): value is string {
	return typeof value === 'string' && /^[a-f0-9-]{36}$/u.test(value);
}

export function pageCommand(value: unknown): BrowserPageCommand {
	if (isRecord(value) && id(value.binding)) {
		const { binding, type, request, path, text } = value;
		if (type === 'watch') return { type, binding, rules: pageRules(value.rules) };
		if (id(request)) {
			if (type === 'cancel') return { type, binding, request };
			if (type === 'submit' && isPagePath(path) && string(text, 131072) && text.trim()) return { type, binding, path, request, text };
		}
	}
	throw new TypeError('Invalid browser page command');
}

export function isPageUpdate(value: unknown): value is BrowserPageUpdate {
	if (!isRecord(value) || !id(value.binding)) return false;
	if (value.type === 'failed') return id(value.request);
	if (value.type === 'inactive') return true;
	const page = value.snapshot;
	return value.type === 'snapshot' && isRecord(page) && isPagePath(page.path) && string(page.title, 4096)
		&& string(page.identity, 512) && !!page.identity.trim() && typeof page.ready === 'boolean' && typeof page.busy === 'boolean' && typeof page.draft === 'boolean'
		&& Array.isArray(page.links) && page.links.length <= 4096 && page.links.every(item => isRecord(item) && isPagePath(item.path)
			&& string(item.title, 4096) && typeof item.collection === 'boolean')
		&& Array.isArray(page.messages) && page.messages.length <= 4096 && page.messages.every(item => isRecord(item)
			&& string(item.id, 512) && (item.role === 'user' || item.role === 'assistant') && string(item.text, 262144))
		&& JSON.stringify(page).length <= 1048576;
}
