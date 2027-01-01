import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { ICanvasGrants, type CanvasGrantAsset } from '../../../../platform/artifactCatalog/common/canvasGrants.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../base/common/map.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { ArtifactCaller } from '../../../../platform/agentHost/common/appServerApi.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IAssetLibraryService, artifactAssetSnapshot, type AssetLibrarySnapshot, type ArtifactAsset } from './assetLibraryService.js';
import { artifactAssetReferences, hasUnboundAssetMention, mentionedArtifactAssets, type ArtifactAssetReference } from './assetReferences.js';

export type ArtifactImageAsset = Extract<ArtifactAsset, { kind: 'image'; }>;

export interface ArtifactAssetTurnTarget {
	readonly kind: ArtifactCaller['artifact']['kind'];
	readonly sessionId: string;
	readonly threadId: string;
	readonly bindingId?: string;
	readonly documentId?: string;
}

export interface ResolvedArtifactAsset {
	readonly asset: ArtifactAsset;
	readonly collections: readonly string[];
}

interface TurnAssetContext extends ArtifactAssetTurnTarget {
	turnId?: string;
	readonly pin?: string;
	readonly references: readonly ArtifactAssetReference[];
	readonly ids: ReadonlySet<string>;
}

export const IArtifactAssetContextService = createServiceIdentifier<IArtifactAssetContextService>('artifactAssetContextService');
export interface IArtifactAssetContextService {
	readonly _serviceBrand: undefined;
	prepare(target: ArtifactAssetTurnTarget, text: string, signal: AbortSignal | undefined, assetIds?: readonly string[]): Promise<string | undefined>;
	resolve(caller: ArtifactCaller): Promise<ResolvedArtifactAsset[]>;
	resolveImages(caller: ArtifactCaller, ids: ReadonlySet<string>): Promise<ArtifactImageAsset[]>;
}

function unavailable(): Error {
	return new Error(localize('sessions.assets.unavailableReference', 'The assets are unavailable. Check the pinned folder or select the assets again with @.'));
}

function resolveMembership(snapshot: AssetLibrarySnapshot, references: readonly ArtifactAssetReference[]): Map<string, string[]> {
	const ids = new Map<string, string[]>();
	for (const ref of references) {
		if (ref.kind === 'collection') {
			const collection = snapshot.collections.find(item => item.id === ref.id);
			if (collection) {
				for (const id of collection.assetIds) ids.set(id, [...ids.get(id) ?? [], collection.name]);
			}
		} else if (!ids.has(ref.id)) {
			ids.set(ref.id, []);
		}
	}
	return ids;
}

/** A larger selection remains available to the issuing window. Never issue
 * a partial grant that would change the tool's view of a collection. */
function canMirror(items: readonly ArtifactAsset[]): boolean {
	if (items.length > 256) return false;
	const encoder = new TextEncoder();
	let bytes = 0;
	for (const item of items) {
		if (item.kind === 'image' && item.blob.size > 16 * 1024 * 1024) return false;
		bytes += item.kind === 'image' ? item.blob.size : encoder.encode(item.text).length;
		if (bytes > 64 * 1024 * 1024) return false;
	}
	return true;
}

/** Tracks which library assets are bound to each artifact turn and resolves live items on tool calls. */
export class ArtifactAssetContextService extends Disposable implements IArtifactAssetContextService {
	declare readonly _serviceBrand: undefined;
	private readonly contexts = new LRUCache<string, TurnAssetContext>(64);

	private readonly grants: ICanvasGrants | undefined;
	private revision = 0;

	constructor(
		@IAssetLibraryService private readonly library: Pick<IAssetLibraryService, '_serviceBrand' | 'snapshot' | 'getChatDefaultCollectionId'> & Partial<Pick<IAssetLibraryService, 'onDidChange'>>,
		@IInstantiationService services?: IInstantiationService,
	) {
		super();
		this.grants = services?.getOptional(ICanvasGrants);
		if (library.onDidChange && this.grants) {
			this._register(library.onDidChange(() => {
				this.revision++;
			}));
		}
	}

	private revoke(grantId: string): void {
		void this.grants?.update({ type: 'revoke', grantId }).catch(() => { /* A disconnected host drops its grants. */ });
	}

	protected override disposeCore(): void {
		// Closing the issuing window must not cancel an admitted background turn.
		this.contexts.clear();
		super.disposeCore();
	}

	async prepare(target: ArtifactAssetTurnTarget, text: string, signal: AbortSignal | undefined, assetIds: readonly string[] = []): Promise<string | undefined> {
		signal?.throwIfAborted();
		if (hasUnboundAssetMention(text, assetIds)) throw unavailable();
		const revision = this.revision;
		let pin: string | undefined;
		let snapshot: AssetLibrarySnapshot<ArtifactAsset>;
		try {
			if (!assetIds.length) {
				if (!target.documentId) return undefined;
				pin = await this.library.getChatDefaultCollectionId(target.documentId);
				signal?.throwIfAborted();
				if (!pin) return undefined;
			}
			snapshot = artifactAssetSnapshot(await this.library.snapshot());
		} catch (error) {
			signal?.throwIfAborted();
			if (isCancellationError(error)) throw error;
			// An optional chat default must not prevent an ordinary message from being sent.
			if (!assetIds.length) return undefined;
			throw unavailable();
		}
		signal?.throwIfAborted();
		const references = artifactAssetReferences(snapshot);
		const { selected, missing } = mentionedArtifactAssets(assetIds, references);
		if (missing) throw unavailable();
		if (pin) {
			if (!target.documentId || snapshot.pins.get(target.documentId) !== pin) return undefined;
			const ref = references.find(item => item.kind === 'collection' && item.id === pin);
			if (!ref) return undefined;
			selected.push(ref);
		}
		const membership = resolveMembership(snapshot, selected);
		const ids = new Set(membership.keys());
		if (!ids.size) {
			if (!pin) throw unavailable();
			return undefined;
		}
		const contextId = generateUuid();
		const { kind, sessionId, threadId, bindingId, documentId } = target;
		if (this.grants?.available && bindingId && documentId && isUUID(documentId) && ['design', 'slides', 'motion', 'whiteboard'].includes(kind)) {
			const direct = new Set(selected.filter(item => item.kind !== 'collection').map(item => item.id));
			const entries: CanvasGrantAsset[] = [];
			const items = snapshot.assets.filter(item => ids.has(item.id)).sort((a, b) => Number(direct.has(b.id)) - Number(direct.has(a.id)));
			if (canMirror(items)) {
				for (const asset of items) {
					const info = { id: asset.id, title: asset.title, collections: membership.get(asset.id)! };
					entries.push(asset.kind === 'image'
						? { ...info, kind: 'image', base64: encodeBase64(VSBuffer.wrap(new Uint8Array(await asset.blob.arrayBuffer()))) }
						: { ...info, kind: 'text', text: asset.text });
					signal?.throwIfAborted();
				}
				const source = { collections: selected.filter(item => item.kind === 'collection').map(item => item.id), pinned: !!pin };
				try {
					await this.grants.update({ type: 'assets', grantId: contextId, target: { sessionId, threadId, kind, bindingId, documentId }, entries, source });
					signal?.throwIfAborted();
					if (revision !== this.revision) throw unavailable();
				} catch (error) {
					this.revoke(contextId);
					signal?.throwIfAborted();
					if (isCancellationError(error)) throw error;
					throw unavailable();
				}
			}
		}
		this.contexts.set(contextId, { ...target, pin, references: selected, ids });
		return contextId;
	}

	async resolve({ artifact, sessionId, threadId, turnId }: ArtifactCaller): Promise<ResolvedArtifactAsset[]> {
		const contextId = artifact.assetGrant;
		if (!contextId) throw unavailable();
		const context = this.contexts.get(contextId);
		if (!context || artifact.kind !== context.kind || sessionId !== context.sessionId || threadId !== context.threadId
			|| (artifact.type === 'bound' ? artifact.origin !== 'chat' || artifact.bindingId !== context.bindingId : context.bindingId !== undefined)
			|| (context.turnId !== undefined && context.turnId !== turnId)) throw unavailable();
		context.turnId = turnId;
		const snapshot = artifactAssetSnapshot(await this.library.snapshot());
		if (context.pin && (!context.documentId || snapshot.pins.get(context.documentId) !== context.pin)) {
			this.contexts.delete(contextId);
			throw unavailable();
		}
		const membership = resolveMembership(snapshot, context.references);
		const direct = new Set(context.references.filter(ref => ref.kind !== 'collection').map(ref => ref.id));
		return snapshot.assets.filter(item => context.ids.has(item.id) && membership.has(item.id))
			.sort((a, b) => Number(direct.has(b.id)) - Number(direct.has(a.id)))
			.map(asset => ({ asset, collections: membership.get(asset.id)! }));
	}

	async resolveImages(caller: ArtifactCaller, ids: ReadonlySet<string>): Promise<ArtifactImageAsset[]> {
		const images = (await this.resolve(caller))
			.map(item => item.asset)
			.filter((item): item is ArtifactImageAsset => item.kind === 'image' && ids.has(item.id));
		if (images.length !== ids.size) throw unavailable();
		return images;
	}
}
