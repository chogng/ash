import { Emitter } from '../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { posix } from '../../../base/common/path.js';
import { ExtUri, extUri, ResourcePathCasing } from '../../../base/common/resources.js';
import { remoteWindowsRoot, URI } from '../../../base/common/uri.js';
import { FileSystemProviderCapabilities, IFileService } from '../../files/common/files.js';
import { InstantiationType, registerSingleton } from '../../instantiation/common/extensions.js';
import { IUriIdentityService } from './uriIdentity.js';

/** Owns canonical spelling; storage access and open-model lifetimes remain with their providers and consumers. */
export class UriIdentityService extends Disposable implements IUriIdentityService {
	declare readonly _serviceBrand: undefined;
	private readonly canonicalUris = new Map<string, URI>();
	public readonly extUri: ExtUri;
	private readonly identityChanged = this._register(new Emitter<void>());
	public readonly onDidChangeIdentity = this.identityChanged.event;

	constructor(@IFileService private readonly files: IFileService) {
		super();
		const extUri = this.extUri = new ProviderExtUri(files);
		this._register(toDisposable(() => this.canonicalUris.clear()));
		const invalidate = ({ scheme }: { readonly scheme: string; }): void => {
			extUri.invalidateComparisonKeys();
			for (const [key, uri] of this.canonicalUris) {
				if (uri.scheme === scheme) this.canonicalUris.delete(key);
			}
			this.identityChanged.fire();
		};
		this._register(files.onDidChangeFileSystemProviderRegistrations(invalidate));
		this._register(files.onDidChangeFileSystemProviderCapabilities(invalidate));
		this._register(files.onDidChangeFileSystemProviderPathIdentity(invalidate));
	}

	public retainUri(uri: URI): IDisposable {
		this.assertNotDisposed();
		return this.files.retainPathIdentity(uri);
	}

	public resolveCanonicalUri(uri: URI, signal?: AbortSignal): URI | Promise<URI> {
		this.assertNotDisposed();
		if (!this.files.hasProvider(uri)) return uri;
		const normalized = normalizeResource(uri);
		const lifetime = this.retainUri(normalized);
		try {
			const pending = this.files.resolvePathIdentity(normalized, signal);
			// Uniform and virtual providers preserve the editor's synchronous open/cancel ordering.
			if (pending) {
				return pending.then(() => this.asCanonicalUri(normalized)).finally(() => lifetime.dispose());
			}
			const canonical = this.intern(normalized);
			lifetime.dispose();
			return canonical;
		} catch (error) {
			lifetime.dispose();
			throw error;
		}
	}

	public asCanonicalUri(uri: URI): URI {
		this.assertNotDisposed();
		if (!this.files.hasProvider(uri)) return uri;
		return this.intern(normalizeResource(uri));
	}

	private intern(normalized: URI): URI {
		const key = this.extUri.getComparisonKeyIgnoringFragment(normalized);
		const existing = this.canonicalUris.get(key);
		if (existing) {
			this.canonicalUris.delete(key);
			this.canonicalUris.set(key, existing);
			if (existing === normalized) return existing;
			const { fragment } = normalized.toEncodedComponents();
			if (existing.toEncodedComponents().fragment === fragment) return existing;
			return URI.parse(existing.toString().split('#', 1)[0] + (fragment ? `#${fragment}` : ''));
		}
		this.canonicalUris.set(key, normalized);
		// Bound transient identities. Consumers must keep their own open resources alive independently of this cache.
		if (this.canonicalUris.size > 4096) this.canonicalUris.delete(this.canonicalUris.keys().next().value!);
		return normalized;
	}
}

function normalizeResource(uri: URI): URI {
	// Normalize encoded segments only. A remote UNC volume starts with two significant slashes.
	const { path } = uri.toEncodedComponents();
	if (!path || remoteWindowsRoot(uri)) return uri;
	const normalized = posix.normalize(path);
	return path === normalized ? uri : uri.withEncodedPath(normalized);
}

class ProviderExtUri extends ExtUri {
	private comparisonKeys = new WeakMap<URI, { full?: string; withoutFragment?: string; }>();

	constructor(private readonly files: IFileService) {
		super(uri => files.hasProvider(uri) && !files.hasCapability(uri, FileSystemProviderCapabilities.PathCaseSensitive) ? ResourcePathCasing.Insensitive : ResourcePathCasing.Sensitive);
	}

	public override getComparisonKey(uri: URI): string {
		const cached = this.comparisonKeys.get(uri);
		if (cached?.full !== undefined) return cached.full;
		const identity = this.files.getPathIdentity(uri);
		const key = identity ? extUri.getComparisonKey(identity.comparisonResource) : super.getComparisonKey(uri);
		this.comparisonKeys.set(uri, { ...cached, full: key });
		return key;
	}

	public override getComparisonKeyIgnoringFragment(uri: URI): string {
		const cached = this.comparisonKeys.get(uri);
		if (cached?.withoutFragment !== undefined) return cached.withoutFragment;
		const identity = this.files.getPathIdentity(uri);
		const key = identity ? extUri.getComparisonKeyIgnoringFragment(identity.comparisonResource) : super.getComparisonKeyIgnoringFragment(uri);
		this.comparisonKeys.set(uri, { ...cached, withoutFragment: key });
		return key;
	}

	public invalidateComparisonKeys(): void {
		// URI objects are immutable, but provider replacement, casing and path
		// rules can change their comparison identity. Weak keys do not retain tabs.
		this.comparisonKeys = new WeakMap();
	}

	public override isEqualOrParent(base: URI, parent: URI, ignoreFragment = false): boolean {
		const identity = this.files.getPathIdentity(base);
		return identity ? extUri.isEqualOrParent(identity.comparisonResource, this.files.getPathIdentity(parent)?.comparisonResource ?? parent, ignoreFragment) : super.isEqualOrParent(base, parent, ignoreFragment);
	}
}

registerSingleton(IUriIdentityService, UriIdentityService, InstantiationType.Delayed);
