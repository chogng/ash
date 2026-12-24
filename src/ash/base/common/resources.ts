import { posix } from './path.js';
import { isMacintosh, isWindows } from './platform.js';
import { remoteWindowsRoot, URI } from './uri.js';

/** Metadata carried in a data URI before its content. */
export namespace DataUri {
	export const META_DATA_LABEL = 'label';
	export const META_DATA_MIME = 'mime';

	export function parseMetaData(resource: URI): Map<string, string> {
		const path = resource.toEncodedComponents().path;
		const comma = path.indexOf(',');
		const header = comma === -1 ? path : path.slice(0, comma);
		const [mime, ...parameters] = header.split(';');
		const metadata = new Map<string, string>();
		if (mime) {
			metadata.set(META_DATA_MIME, mime);
		}
		for (const parameter of parameters) {
			const separator = parameter.indexOf(':');
			if (separator > 0 && separator < parameter.length - 1) {
				metadata.set(parameter.slice(0, separator), decodeURIComponent(parameter.slice(separator + 1)));
			}
		}
		return metadata;
	}
}

/** Path comparison behavior selected for a resource. */
export enum ResourcePathCasing {
	Sensitive = 'sensitive',
	Insensitive = 'insensitive',
}

/**
 * URI identity operations shared across resource consumers.
 *
 * Implementations must return stable comparison keys for the same URI.
 */
export interface IExtUri {
	dirname(uri: URI): URI;
	normalizePath(uri: URI): URI;
	getComparisonKey(uri: URI): string;
	getComparisonKeyIgnoringFragment(uri: URI): string;
	isEqual(left: URI | undefined, right: URI | undefined): boolean;
	isEqualOrParent(base: URI, parentCandidate: URI, ignoreFragment?: boolean): boolean;
	isEqualIgnoringFragment(
		left: URI | undefined,
		right: URI | undefined,
	): boolean;
	ignorePathCasing(uri: URI): boolean;
}

/** Selects path comparison semantics for a URI. */
export type ResourcePathCasingProvider = (
	uri: URI,
) => ResourcePathCasing;

const UNRESERVED_CHARACTER = /^[A-Za-z\d\-._~]$/;

function normalizePercentEncoding(value: string): string {
	return value.replace(/%([0-9a-f]{2})/gi, (_match, hexadecimal: string) => {
		const character = String.fromCharCode(Number.parseInt(hexadecimal, 16));
		return UNRESERVED_CHARACTER.test(character)
			? character
			: `%${hexadecimal.toUpperCase()}`;
	});
}

function comparisonPath(path: string, ignoreCase: boolean): string {
	if (!ignoreCase) {
		return normalizePercentEncoding(path);
	}
	return path.split('/').map(segment => encodeURIComponent(decodeURIComponent(segment).toLowerCase())).join('/');
}

function keyPart(value: string): string {
	return `${value.length}:${value}`;
}

/**
 * Implements URI comparison with caller-selected path casing semantics.
 */
export class ExtUri implements IExtUri {
	private readonly pathCasing: ResourcePathCasingProvider;

	constructor(pathCasing: ResourcePathCasingProvider) {
		this.pathCasing = pathCasing;
	}

	dirname(uri: URI): URI {
		const path = uri.toEncodedComponents().path.replace(/\/+$/u, '');
		if (!path) {
			return uri;
		}
		if (uri.scheme === 'file' && !uri.authority && /^\/[a-z]:$/i.test(path)) {
			return uri.withEncodedPath(`${path}/`);
		}
		const separator = path.lastIndexOf('/');
		const parent = separator <= 0 ? '/' : path.slice(0, separator);
		const volume = remoteWindowsRoot(uri);
		if (volume && parent.length <= volume.length) {
			return uri.withEncodedPath(volume.startsWith('//') ? volume : `${volume}/`);
		}
		if (isWindows && uri.scheme === 'file' && uri.authority) {
			// A UNC share is a filesystem root; its parent cannot escape to the server.
			const shareSeparator = path.indexOf('/', 1);
			const shareRoot = shareSeparator === -1 ? path : path.slice(0, shareSeparator);
			if (parent === '/' || parent === shareRoot) {
				return uri.withEncodedPath(`${shareRoot}/`);
			}
		}
		return uri.withEncodedPath(uri.scheme === 'file' && !uri.authority && /^\/[a-z]:$/i.test(parent) ? `${parent}/` : parent);
	}

	/** Normalizes filesystem segments without decoding escaped separators or crossing a volume root. */
	normalizePath(uri: URI): URI {
		const path = uri.toEncodedComponents().path;
		if (!path.startsWith('/') || !/\/(?:\.|%2e){1,2}(?:\/|$)|\/\//iu.test(path)) return uri;
		const root = remoteWindowsRoot(uri) ?? (uri.scheme === 'file' && isWindows
			? (uri.authority ? /^\/[^/]+/u : /^\/[a-z](?::|%3a)(?=\/|$)/iu).exec(path)?.[0] ?? ''
			: '');
		if (root === path) return uri;
		const relative = path.slice(root.length).replace(/(?:^|\/)(?:\.|%2e){1,2}(?=\/|$)/giu, segment => decodeURIComponent(segment));
		const normalized = root + posix.normalize(relative);
		return normalized === path ? uri : uri.withEncodedPath(normalized);
	}

	getComparisonKey(uri: URI): string {
		return this.createComparisonKey(uri, true);
	}

	getComparisonKeyIgnoringFragment(uri: URI): string {
		return this.createComparisonKey(uri, false);
	}

	isEqual(left: URI | undefined, right: URI | undefined): boolean {
		if (left === right) return true;
		if (!left || !right) return false;
		return this.getComparisonKey(left) === this.getComparisonKey(right);
	}

	isEqualOrParent(base: URI, parentCandidate: URI, ignoreFragment = false): boolean {
		const baseEncoded = this.normalizePath(base).toEncodedComponents();
		const parentEncoded = this.normalizePath(parentCandidate).toEncodedComponents();
		if (base.scheme.toLowerCase() !== parentCandidate.scheme.toLowerCase() || base.authority.toLowerCase() !== parentCandidate.authority.toLowerCase()) {
			return false;
		}
		if (parentEncoded.path === '/' && remoteWindowsRoot(base)) return false;
		if (normalizePercentEncoding(baseEncoded.query) !== normalizePercentEncoding(parentEncoded.query)) {
			return false;
		}
		if (!ignoreFragment && normalizePercentEncoding(baseEncoded.fragment) !== normalizePercentEncoding(parentEncoded.fragment)) {
			return false;
		}

		const ignoreCase = this.ignorePathCasing(base);
		const path = comparisonPath(baseEncoded.path, ignoreCase).replace(/\/+$/u, '') || '/';
		const parent = comparisonPath(parentEncoded.path, ignoreCase).replace(/\/+$/u, '') || '/';
		return path === parent || path.startsWith(parent === '/' ? parent : `${parent}/`);
	}

	isEqualIgnoringFragment(
		left: URI | undefined,
		right: URI | undefined,
	): boolean {
		if (left === right) return true;
		if (!left || !right) return false;
		return this.getComparisonKeyIgnoringFragment(left)
			=== this.getComparisonKeyIgnoringFragment(right);
	}

	ignorePathCasing(uri: URI): boolean {
		return this.pathCasing(uri) === ResourcePathCasing.Insensitive;
	}

	private createComparisonKey(uri: URI, includeFragment: boolean): string {
		const encoded = uri.toEncodedComponents();
		const path = comparisonPath(encoded.path, this.ignorePathCasing(uri));
		const fragment = includeFragment
			? normalizePercentEncoding(encoded.fragment)
			: '';

		return [
			keyPart(uri.scheme.toLowerCase()),
			keyPart(uri.authority.toLowerCase()),
			keyPart(path),
			keyPart(normalizePercentEncoding(encoded.query)),
			keyPart(fragment),
		].join('');
	}
}

/** URI identity that preserves path casing. */
export const extUri = new ExtUri(() => ResourcePathCasing.Sensitive);

export const dirname = extUri.dirname.bind(extUri);

/** Returns the decoded final path segment without treating escaped slashes as separators. */
export function basename(uri: URI): string {
	const path = uri.toEncodedComponents().path.replace(/\/+$/u, '');
	return decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
}

/** Returns a display name for resources with or without a path segment. */
export function basenameOrAuthority(uri: URI): string {
	return basename(uri) || uri.authority || uri.toString();
}

/**
 * URI identity biased toward the current native file-system path casing.
 *
 * Remote providers should supply an `ExtUri` matching their own semantics.
 */
export const extUriBiasedIgnorePathCase = new ExtUri((uri) => {
	if (
		uri.scheme === 'file'
		&& (isWindows || isMacintosh)
	) {
		return ResourcePathCasing.Insensitive;
	}
	return ResourcePathCasing.Sensitive;
});

/** URI identity that ignores path casing for every scheme. */
export const extUriIgnorePathCase = new ExtUri(
	() => ResourcePathCasing.Insensitive,
);
