import { windowsPathForUri } from './extpath.js';
import { CharCode } from './charCode.js';
import { MarshalledId } from './marshallingIds.js';
import { Schemas } from './network.js';
import * as paths from './path.js';
import { isWindows } from './platform.js';

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;

/** Encoded remote volume, without its trailing separator. The authority identifies the connection. */
export function remoteWindowsRoot(uri: URI): string | undefined {
	if (uri.scheme !== Schemas.ashRemote) return undefined;
	return /^(?:\/[a-z](?::|%3a)|\/\/[^/]+\/[^/]+)(?=\/|$)/i.exec(uri.toEncodedComponents().path)?.[0];
}

/** URI components are decoded; `toString()` retains their encoded spelling. */
export interface UriComponents {
	readonly scheme: string;
	readonly authority?: string;
	readonly path?: string;
	readonly query?: string;
	readonly fragment?: string;
}

interface UriState extends UriComponents {
	readonly $mid: MarshalledId.Uri;
	readonly external: string;
}

function encodePath(path: string): string {
	return encodeURI(path).replaceAll('?', '%3F').replaceAll('#', '%23');
}

function encodeQuery(query: string): string {
	return encodeURI(query).replaceAll('#', '%23');
}

function encodeFragment(fragment: string): string {
	return encodeURI(fragment).replaceAll('#', '%23');
}

export function isUriComponents(value: unknown): value is UriComponents {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as UriComponents;
	return typeof candidate.scheme === 'string'
		&& (candidate.authority === undefined || typeof candidate.authority === 'string')
		&& (candidate.path === undefined || typeof candidate.path === 'string')
		&& (candidate.query === undefined || typeof candidate.query === 'string')
		&& (candidate.fragment === undefined || typeof candidate.fragment === 'string');
}

// Preserve escaped delimiters and treat malformed escapes as literal text.
function encodedPart(value: string): string {
	const encoded = value.replace(/[^\x21-\x7e]/gu, ch => encodeURIComponent(ch));
	if (!encoded.includes('%')) return encoded;
	try {
		decodeURIComponent(encoded);
		return encoded;
	} catch {
		return encoded.replace(/(?:%[a-z0-9]{2})+|%/giu, preserveInvalidEscapes);
	}
}

// Keep the prefix through the last invalid byte literal. A UTF-8 character spans at most four bytes.
function preserveInvalidEscapes(run: string): string {
	let end = run.length;
	while (end >= 3) {
		let start = end - 3;
		while (start > 0 && end - start < 12 && /[89ab]/iu.test(run[start + 1])) start -= 3;
		try {
			decodeURIComponent(run.slice(start, end));
		} catch {
			break;
		}
		end = start;
	}
	return run.slice(0, end).replaceAll('%', '%25') + run.slice(end);
}

function encodeAuthority(authority: string): string {
	return encodeURI(authority).replaceAll('%5B', '[').replaceAll('%5D', ']').replaceAll('/', '%2F').replaceAll('?', '%3F').replaceAll('#', '%23');
}

function validatePercentEncoding(value: string, component: string): void {
	try {
		decodeURIComponent(value);
	} catch (error) {
		throw new TypeError(`URI ${component} has invalid percent encoding`, {
			cause: error,
		});
	}
}

/**
 * An immutable absolute resource URI.
 *
 * Component accessors return decoded values. The encoded spelling remains
 * available through `toString()` for resource identity and transport.
 */
export class URI {
	private constructor(
		readonly scheme: string,
		private readonly encodedAuthority: string,
		private readonly encodedPath: string,
		private readonly encodedQuery: string,
		private readonly encodedFragment: string,
	) { }

	static isUri(value: unknown): value is URI {
		if (value instanceof URI) return true;
		if (!value || typeof value !== 'object') return false;
		const candidate = value as Partial<URI>;
		return typeof candidate.scheme === 'string'
			&& typeof candidate.authority === 'string'
			&& typeof candidate.path === 'string'
			&& typeof candidate.query === 'string'
			&& typeof candidate.fragment === 'string'
			&& typeof candidate.fsPath === 'string'
			&& typeof candidate.with === 'function'
			&& typeof candidate.toString === 'function';
	}

	/** Splits a URI into components without resolving dot segments or removing user information. */
	static parse(value: string, strict = false): URI {
		const match = /^(?:([^:/?#]+):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/su.exec(value);
		if (!match || (!match[1] && strict)) throw new TypeError('URI scheme is missing');
		const scheme = match[1] || 'file';
		if (!/^[\w][\w+.-]*$/u.test(scheme)) throw new TypeError('Invalid URI scheme');
		const authority = encodedPart(match[2] ?? '');
		let path = encodedPart(match[3]);
		if ((scheme === 'file' || scheme === 'http' || scheme === 'https') && !path.startsWith('/')) path = '/' + path;
		if (!authority && /^(?:\/|%2f){2}/iu.test(path)) throw new TypeError('URI path without an authority must not start with //');
		return new URI(scheme, authority, path, encodedPart(match[4] ?? ''), encodedPart(match[5] ?? ''));
	}

	/**
	 * Creates a `file:` URI from an absolute filesystem path using the current OS separator rules.
	 */
	static file(path: string): URI {
		if (path.length === 0) {
			throw new TypeError('File path must not be empty');
		}

		// Native canonicalization can return a Windows verbatim drive or UNC path.
		// A file URL uses the same drive or share identity without the namespace prefix.
		const normalized = isWindows ? windowsPathForUri(path)?.replaceAll('\\', '/') : path;
		if (normalized === undefined) throw new TypeError('Unsupported Windows path namespace');
		const drivePath = WINDOWS_DRIVE_PATH.test(normalized);
		if (normalized.startsWith('//')) {
			const withoutPrefix = normalized.replace(/^\/+/, '');
			const separator = withoutPrefix.indexOf('/');
			const authority = separator < 0
				? withoutPrefix
				: withoutPrefix.slice(0, separator);
			const resourcePath = separator < 0 ? '/' : withoutPrefix.slice(separator);
			if (!authority) {
				throw new TypeError(`UNC path must contain a host: ${path}`);
			}
			const url = new URL(`file://${authority}/`);
			url.pathname = encodePath(resourcePath);
			return URI.parse(url.href);
		}

		if (!normalized.startsWith('/') && !drivePath) {
			throw new TypeError(`File path must be absolute: ${path}`);
		}

		const resourcePath = drivePath
			? `/${normalized}`
			: normalized;
		const url = new URL('file:///');
		url.pathname = encodePath(resourcePath);
		return URI.parse(url.href);
	}

	get authority(): string {
		return decodeURIComponent(this.encodedAuthority);
	}

	get path(): string {
		return decodeURIComponent(this.encodedPath);
	}

	get query(): string {
		return decodeURIComponent(this.encodedQuery);
	}

	get fragment(): string {
		return decodeURIComponent(this.encodedFragment);
	}

	/** Encoded components used when the original URI spelling determines identity. */
	toEncodedComponents(): Required<UriComponents> {
		return {
			scheme: this.scheme,
			authority: this.encodedAuthority,
			path: this.encodedPath,
			query: this.encodedQuery,
			fragment: this.encodedFragment,
		};
	}

	/**
	 * Returns the decoded native path represented by a `file:` URI.
	 */
	get fsPath(): string {
		if (this.scheme !== 'file') {
			throw new TypeError(`URI scheme is not file: ${this.scheme}`);
		}
		if (this.authority.includes('@')) throw new TypeError('File paths must not contain credentials');
		return uriToFsPath(this);
	}

	/** Creates a URI from decoded components. */
	static from(components: UriComponents, strict = false): URI {
		if (components.authority && components.path && !components.path.startsWith('/')) {
			throw new TypeError('URI paths with an authority must start with /');
		}
		if (!components.authority && components.path?.startsWith('//')) {
			throw new TypeError('URI path without an authority must not start with //');
		}
		if (strict && !components.scheme) throw new TypeError('URI scheme is missing');
		const scheme = components.scheme || 'file';
		const path = (scheme === 'file' && !components.path?.startsWith('/')) ? `/${components.path ?? ''}` : components.path ?? '';
		let value = `${scheme}:`;
		if (components.authority || scheme === 'file') {
			value += '//' + encodeAuthority(components.authority ?? '');
		}
		value += encodePath(path);
		if (components.query) {
			value += `?${encodeQuery(components.query)}`;
		}
		if (components.fragment) {
			value += `#${encodeFragment(components.fragment)}`;
		}
		return URI.parse(value, true);
	}

	/** Restores a URI serialized by `toJSON`. */
	static revive(data: UriComponents | URI): URI;
	static revive(data: UriComponents | URI | undefined): URI | undefined;
	static revive(data: UriComponents | URI | null): URI | null;
	static revive(data: UriComponents | URI | undefined | null): URI | undefined | null;
	static revive(data: UriComponents | URI | undefined | null): URI | undefined | null {
		if (!data || data instanceof URI) {
			return data;
		}
		if ('external' in data && typeof data.external === 'string') {
			return URI.parse(data.external);
		}
		return URI.from(data);
	}

	/** Returns a URI with the specified decoded components changed. */
	with(change: { scheme?: string; authority?: string | null; path?: string | null; query?: string | null; fragment?: string | null; }): URI {
		const scheme = change.scheme === undefined ? this.scheme : change.scheme;
		const authority = change.authority === undefined ? this.authority : change.authority ?? '';
		const path = change.path === undefined ? this.path : change.path ?? '';
		const query = change.query === undefined ? this.query : change.query ?? '';
		const fragment = change.fragment === undefined ? this.fragment : change.fragment ?? '';
		if (scheme === this.scheme && authority === this.authority && path === this.path && query === this.query && fragment === this.fragment) return this;
		if (authority && path && !path.startsWith('/')) throw new TypeError('URI paths with an authority must start with /');

		const encoded = this.toEncodedComponents();
		let value = `${scheme}:`;
		if (authority || scheme === 'file') value += '//' + (change.authority === undefined ? this.encodedAuthority : encodeAuthority(authority));
		value += change.path === undefined ? encoded.path : encodePath(path);
		if (query) value += `?${change.query === undefined ? encoded.query : encodeQuery(query)}`;
		if (fragment) value += `#${change.fragment === undefined ? encoded.fragment : encodeFragment(fragment)}`;
		return URI.parse(value);
	}

	/** Joins path fragments while preserving the other URI components. */
	static joinPath(uri: URI, ...fragments: string[]): URI {
		if (!uri.path) {
			throw new TypeError(`URI has no path: ${uri.toString()}`);
		}
		const remoteRoot = remoteWindowsRoot(uri);
		const windowsFile = remoteRoot !== undefined || (isWindows && uri.scheme === 'file');
		const encodedFragments = fragments.map(fragment => {
			const path = windowsFile ? fragment.replaceAll('\\', '/') : fragment;
			return path.split('/').map(encodeURIComponent).join('/');
		});
		if (!windowsFile) {
			return uri.withEncodedPath(paths.joinPath(uri.encodedPath, ...encodedFragments));
		}

		// A drive or UNC share is the filesystem root; '..' must not remove that URI segment.
		const firstSegment = uri.encodedPath.split('/')[1] ?? '';
		const root = remoteRoot ?? (firstSegment && (uri.authority || /^[A-Za-z]:$/.test(decodeURIComponent(firstSegment))) ? `/${firstSegment}` : '');
		const path = paths.joinPath(uri.encodedPath.slice(root.length) || '/', ...encodedFragments);
		if (remoteRoot && path === '/' && remoteRoot.startsWith('//')) return uri.withEncodedPath(remoteRoot);
		const lastFragment = encodedFragments.filter(fragment => fragment.length > 0).at(-1) ?? uri.encodedPath;
		const joinedPath = path === '/' || lastFragment.endsWith('/') ? path : path.replace(/\/$/u, '');
		return uri.withEncodedPath(`${root}${joinedPath}`);
	}

	/** Changes the encoded path without merging escaped separators with path boundaries. */
	withEncodedPath(path: string): URI {
		validatePercentEncoding(path, 'path');
		if (this.authority && path && !path.startsWith('/')) throw new TypeError('URI paths with an authority must start with /');
		if (!this.authority && /^(?:\/|%2f){2}/iu.test(path)) throw new TypeError('URI path without an authority must not start with //');
		return new URI(this.scheme, this.encodedAuthority, encodedPart(path), this.encodedQuery, this.encodedFragment);
	}

	/** Appends one decoded child name to a hierarchical URI. */
	joinPathSegment(name: string): URI {
		if (name && name !== '.' && name !== '..') {
			// Preserve the encoded parent, including a remote UNC path's leading double slash.
			const parent = this.encodedPath;
			return this.withEncodedPath(`${parent}${parent.endsWith('/') ? '' : '/'}${encodeURIComponent(name)}`);
		}
		if (remoteWindowsRoot(this) || (name && isWindows && this.scheme === 'file')) {
			return URI.joinPath(this, name);
		}
		return this.withEncodedPath(paths.joinPath(this.encodedPath, name));
	}

	toString(skipEncoding = false): string {
		const path = skipEncoding ? this.path.replaceAll('?', '%3F').replaceAll('#', '%23') : this.encodedPath;
		const query = skipEncoding ? this.query.replaceAll('#', '%23') : this.encodedQuery;
		const fragment = skipEncoding ? this.fragment : this.encodedFragment;
		const authority = this.encodedAuthority || this.scheme === 'file' ? '//' + (skipEncoding ? this.authority : this.encodedAuthority) : '';
		return this.scheme + ':' + authority + path + (query ? '?' + query : '') + (fragment ? '#' + fragment : '');
	}

	toJSON(): UriComponents {
		const state: UriState = {
			$mid: MarshalledId.Uri,
			external: this.toString(),
			scheme: this.scheme,
			authority: this.authority,
			path: this.path,
			query: this.query,
			fragment: this.fragment,
		};
		return state;
	}
}

/** Converts a file URI to a path for the current operating system. */
function uriToFsPath(uri: URI): string {
	const path = uri.path;
	if (uri.authority) {
		const uncPath = `//${uri.authority}${path}`;
		return isWindows ? uncPath.replaceAll('/', '\\') : uncPath;
	}

	const hasDriveLetter = path.length >= 3
		&& path.charCodeAt(0) === CharCode.Slash
		&& ((path.charCodeAt(1) >= CharCode.A && path.charCodeAt(1) <= CharCode.Z)
			|| (path.charCodeAt(1) >= CharCode.a && path.charCodeAt(1) <= CharCode.z))
		&& path.charCodeAt(2) === CharCode.Colon;
	if (!hasDriveLetter) {
		return isWindows ? path.replaceAll('/', '\\') : path;
	}
	const filePath = `${path[1].toLowerCase()}${path.slice(2)}`;
	return isWindows ? filePath.replaceAll('/', '\\') : filePath;
}
