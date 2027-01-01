import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { isUUID } from '../../../base/common/uuid.js';
import { APP_SERVER_SERVER_REQUESTS, type ArtifactStorageRequestParams, type ArtifactStorageResult } from '../../../../../.build/protocol/typescript/index.js';
import type { AppServerProtocolClient } from '../../agentHost/common/appServerProtocolClient.js';
import { StorageScope, StorageTarget } from '../../storage/common/storage.js';
import type { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { artifactBindingKey, parseArtifactBindings } from '../common/artifactBindings.js';
import type { ArtifactFilesChannel } from './artifactFilesChannel.js';

type SavedStorage = Pick<IApplicationStorageMainService, 'getItemsIfExists'>;

/** Resolve the durable selection at the time each operation reaches the
 * publication queue. A window-only draft never enters this namespace. */
async function resolveBinding(storage: SavedStorage, target: ArtifactStorageRequestParams) {
	const { sessionId, threadId, kind, bindingId } = target;
	const key = artifactBindingKey(sessionId, threadId);
	const snapshot = await storage.getItemsIfExists({ scope: StorageScope.WORKSPACE, id: 'sessions' });
	const entry = snapshot?.entries[key];
	if (!entry || entry.target !== StorageTarget.MACHINE) return undefined;
	const matches = parseArtifactBindings(entry.value, key, (value): value is string => typeof value === 'string')
		.filter(binding => binding.bindingId === bindingId);
	if (matches.length !== 1 || matches[0].kind !== kind) return undefined;
	const { resource } = matches[0];
	const id = resource.path.split('/').at(-1);
	if (!id || !isUUID(id) || resource.toString() !== 'ash-artifacts:/' + kind + '/' + id) return undefined;
	return { id, kind };
}

/** A fresh owner is allocated for every connection. Cleanup for an old
 * connection cannot release a newer generation after a daemon restart. */
export class AppServerArtifactStorage extends Disposable {
	private owner = Symbol();
	private lifetime = new AbortController();
	private closing: Promise<void> = Promise.resolve();

	constructor(client: AppServerProtocolClient, private readonly files: ArtifactFilesChannel, private readonly storage: SavedStorage) {
		super();
		this._register(client.onStateChange(state => {
			if (state === 'stopped' || state === 'crashed') this.retire();
		}));
		this._register(client.registerRequestHandler(APP_SERVER_SERVER_REQUESTS['artifactStorage/request'], (params, context) => this.request(params, context.signal)));
		this._register(client.registerRequestHandler(APP_SERVER_SERVER_REQUESTS['artifactStorage/release'], async claim => {
			await files.releaseNative(this.owner, claim);
			return null;
		}));
		this._register(toDisposable(() => this.retire()));
	}

	request(target: ArtifactStorageRequestParams, signal: AbortSignal): Promise<ArtifactStorageResult> {
		this.assertNotDisposed();
		if (!target.turnId && target.action.type !== 'locate') return Promise.resolve({ type: 'unavailable' });
		return this.files.nativeOperation(this.owner, () => resolveBinding(this.storage, target), target.action, AbortSignal.any([signal, this.lifetime.signal]));
	}

	private retire(): void {
		this.lifetime.abort();
		this.closing = this.files.releaseNative(this.owner);
		this.owner = Symbol();
		this.lifetime = new AbortController();
	}

	async close(): Promise<void> {
		this.dispose();
		await this.closing;
	}
}
