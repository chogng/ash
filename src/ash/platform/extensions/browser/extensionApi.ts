import { Event } from '../../../base/common/event.js';
import { LRUCache } from '../../../base/common/map.js';
import type { IExtensionManagementService } from '../../extensionManagement/common/extensionManagementService.js';
import type { IGlobalExtensionEnablementService } from '../../extensionManagement/common/extensionManagement.js';
import type { ExtensionCatalog, ExtensionCatalogReload, ExtensionColorThemeSource, ExtensionDescriptor, ExtensionResourceRequest, IExtensionApi } from '../common/extensionApi.js';
import { normalizeExtensionCatalog, MAX_EXTENSION_RESOURCE_BYTES } from '../common/extensionApi.js';
import { readAppServerResource } from '../../agentHost/browser/appServerApi.js';
import type { IResourceApi } from '../../agentHost/common/appServerApi.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import type { UnavailableOperation } from '../../agentHost/browser/disconnectedAppServer.js';
import { localize } from '../../../nls.js';
import { ExtensionResourceLoaderService } from '../../extensionResourceLoader/browser/extensionResourceLoaderService.js';

/** No package discovery or resource fallback runs in a disconnected client. */
export function createDisconnectedExtensionApi(unavailable: UnavailableOperation): IExtensionApi {
	return {
		_serviceBrand: undefined,
		list: async () => normalizeExtensionCatalog({
			generation: 0, extensions: [], diagnostics: [{
				source: 'builtIn', subject: null, code: 'sourceUnavailable',
				message: localize('extensions.backend.unavailable', 'Connect to the App Server to load extensions.'),
			}],
		}),
		resources: new ExtensionResourceLoaderService(() => unavailable('extensions.resource')),
	};
}

/** Consumers share profile enablement while the window composition owns which packages it supports. */
export function withEnabledBuiltInExtensions(packages: IExtensionApi, enablement: IGlobalExtensionEnablementService, management?: IExtensionManagementService, supportsExtension?: (extension: ExtensionDescriptor) => boolean): IExtensionApi {
	// Descriptors are immutable catalog snapshots. Retain only derived manifest
	// metadata by identity; enablement and backend grants still refresh per read.
	const languageMetadata = new WeakMap<ExtensionDescriptor, boolean>();
	const isLanguageExtension = (extension: ExtensionDescriptor): boolean => {
		if (extension.sourceKind !== 'builtIn') return false;
		let declared = languageMetadata.get(extension);
		if (declared === undefined) {
			declared = !!JSON.parse(extension.manifestJson).ashLanguageServers;
			languageMetadata.set(extension, declared);
		}
		return declared;
	};
	let preloadProviders = false;
	let pendingProviders: Promise<Awaited<ReturnType<IExtensionManagementService['listBuiltInProviders']>> | undefined> | undefined;
	const readProviders = () => {
		if (!management) return Promise.resolve(undefined);
		if (pendingProviders) return pendingProviders;
		const operation = management.listBuiltInProviders().catch(() => undefined);
		pendingProviders = operation;
		const settled = () => { if (pendingProviders === operation) pendingProviders = undefined; };
		void operation.then(settled, settled);
		return operation;
	};
	return {
		_serviceBrand: undefined,
		onDidChange: Event.any(packages.onDidChange ?? Event.None, Event.map(enablement.onDidChangeEnablement, () => undefined), management?.onDidChangeInstalled ?? Event.None),
		list: async (reload, options) => {
			const catalogRead = packages.list(reload);
			// The last catalog is only a scheduling hint. Every result still uses the
			// current catalog and an in-flight provider read, never retained enablement.
			const providerRead = !options?.includeDisabled && preloadProviders ? readProviders() : undefined;
			const source = await catalogRead;
			// Including disabled packages must not restore contributions owned by another window.
			const catalog = supportsExtension ? { ...source, extensions: source.extensions.filter(supportsExtension) } : source;
			if (options?.includeDisabled) { return catalog; }
			const disabled = new Set(enablement.getDisabledExtensions().map(extension => extension.id));
			const languageExtensions = new Set(catalog.extensions.filter(isLanguageExtension).map(extension => extension.id));
			preloadProviders = languageExtensions.size > 0;
			// The backend owns these extensions' enablement for both syntax and executable
			// contributions. Do not mirror it in the declarative-only profile setting.
			const providers = languageExtensions.size ? await (providerRead ?? readProviders()) : undefined;
			return { ...catalog, extensions: catalog.extensions.filter(extension => languageExtensions.has(extension.id) ? providers?.providers.some(provider => provider.id === extension.id && provider.enabled) : extension.sourceKind !== 'builtIn' || !disabled.has(extension.id.toLowerCase())) };
		},
		...(packages.readColorThemeSources ? { readColorThemeSources: packages.readColorThemeSources.bind(packages) } : {}),
		resources: packages.resources,
	};
}

/** Adapts the single Rust catalog and fences resource handles across connection incarnations. */
export function createAppServerExtensionApi(connection: AppServerProtocolClient, resourceApi: IResourceApi): IExtensionApi {
	let published: { connectionGeneration: number; backendGeneration: number; catalog: ExtensionCatalog; } | undefined;
	let generation = 0;
	let pending: { readonly reload: ExtensionCatalogReload; readonly promise: Promise<ExtensionCatalog>; } | undefined;
	// Small immutable resources are shared by theme, declaration and executable loaders.
	// Bound retained bytes to 64 × 128 KiB; large browser bundles remain uncached.
	const resources = new LRUCache<string, Promise<Uint8Array>>(64);
	// The early color theme and the full contribution catalog share the same read.
	const colorThemes = new LRUCache<string, Promise<readonly ExtensionColorThemeSource[] | undefined>>(8);
	const retired = () => new Error(localize('extensions.resources.retired', 'Extension resource generation has retired.'));
	const resourceSnapshot = (request: ExtensionResourceRequest) => {
		const snapshot = published;
		if (!snapshot || request.generation !== snapshot.catalog.generation || snapshot.connectionGeneration !== resourceApi.connectionGeneration) { throw retired(); }
		return snapshot;
	};
	const assertCurrent = (snapshot: NonNullable<typeof published>) => {
		if (published !== snapshot || snapshot.connectionGeneration !== resourceApi.connectionGeneration) { throw retired(); }
	};
	return {
		_serviceBrand: undefined,
		// An interrupted activation must retry against the newly initialized catalog.
		onDidChange: (listener, thisArgs) => connection.onStateChange(state => {
			if (state === 'ready') { listener.call(thisArgs); }
		}),
		list(reload) {
			// Workbench startup has several consumers of one immutable catalog. Share
			// cached reads instead of serializing duplicate scans past the RPC deadline.
			if (pending && (reload === 'cached' || pending.reload === 'refresh')) return pending.promise;
			const load = async () => {
				const incarnation = resourceApi.connectionGeneration;
				const previous = published?.connectionGeneration === incarnation ? published : undefined;
				const reply = await appServerRequest(connection, 'extensions/list', {
					reload, knownGeneration: reload === 'cached' ? previous?.backendGeneration ?? null : null,
				});
				if (incarnation !== resourceApi.connectionGeneration) { throw retired(); }
				if (reply.status === 'unchanged') {
					if (!previous || reload !== 'cached' || previous.backendGeneration !== reply.generation) { throw retired(); }
					return previous.catalog;
				}
				const catalog = normalizeExtensionCatalog(reply);
				if (published?.connectionGeneration === incarnation && published.backendGeneration === catalog.generation) { return published.catalog; }
				const exposed = Object.freeze({ ...catalog, generation: ++generation });
				resources.clear();
				colorThemes.clear();
				published = { connectionGeneration: incarnation, backendGeneration: catalog.generation, catalog: exposed };
				return exposed;
			};
			// A refresh still follows an in-flight cached read, but duplicate callers
			// share the queued result above. Start idle work before yielding so the
			// backend can load the catalog while the Workbench is being constructed.
			const next = pending ? pending.promise.then(load, load) : load();
			const operation = { reload, promise: next };
			pending = operation;
			const settled = () => { if (pending === operation) pending = undefined; };
			void next.then(settled, settled);
			return next;
		},
		async readColorThemeSources(request) {
			const snapshot = resourceSnapshot(request);
			const key = `${request.extensionId}\0${request.path}`;
			let operation = colorThemes.get(key);
			if (!operation) {
				const current = appServerRequest(connection, 'extensions/colorTheme/read', { ...request, generation: snapshot.backendGeneration })
					.then(({ sources }) => sources === null ? undefined : Object.freeze(sources.map(source => Object.freeze(source))));
				colorThemes.set(key, current);
				void current.catch(() => { if (colorThemes.peek(key) === current) colorThemes.delete(key); });
				operation = current;
			}
			const sources = await operation;
			assertCurrent(snapshot);
			return sources;
		},
		resources: new ExtensionResourceLoaderService(async request => {
			const snapshot = resourceSnapshot(request);
			const key = `${request.extensionId}\0${request.path}`;
			let operation = resources.get(key);
			if (!operation) {
				operation = readExtensionResource(connection, resourceApi, { ...request, generation: snapshot.backendGeneration });
				resources.set(key, operation);
				const current = operation;
				const forget = () => { if (resources.peek(key) === current) resources.delete(key); };
				void operation.then(bytes => { if (bytes.byteLength > 128 * 1024) forget(); }, forget);
			}
			const bytes = await operation;
			assertCurrent(snapshot);
			// Callers may edit their buffer; the verified cached bytes remain private.
			return Uint8Array.from(bytes);
		}),
	};
}

async function readExtensionResource(connection: AppServerProtocolClient, resourceApi: IResourceApi, request: ExtensionResourceRequest): Promise<Uint8Array> {
	const incarnation = resourceApi.connectionGeneration;
	const opened = await appServerRequest(connection, 'extensions/resource/open', request);
	return readAppServerResource(resourceApi, opened.resource, MAX_EXTENSION_RESOURCE_BYTES, undefined, incarnation);
}
