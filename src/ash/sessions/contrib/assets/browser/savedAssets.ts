import { IndexedDB } from '../../../../base/browser/indexedDB.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';

export interface AssetOrigin {
	readonly sessionId: IActiveSessionThread['session']['sessionId'];
	readonly threadId: IActiveSessionThread['threadId'];
	readonly title: string;
}

export type SavedImage = {
	readonly kind: 'image';
	readonly blob: Blob;
	readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp';
	readonly width: number;
	readonly height: number;
};

type AssetContent = SavedImage | { readonly kind: 'text'; readonly text: string; }
	| { readonly kind: 'file'; readonly blob: Blob; readonly fileName: string; };
export type SavedAsset = AssetContent & {
	readonly id: string;
	readonly title: string;
	readonly origin?: AssetOrigin;
	readonly addedAt: number;
	readonly pinned: boolean;
};

export interface AssetCollection {
	readonly id: string;
	readonly name: string;
	readonly assetIds: ReadonlySet<string>;
}

export interface AssetLibrarySnapshot<T extends SavedAsset = SavedAsset> {
	readonly assets: T[];
	readonly collections: readonly AssetCollection[];
	readonly pins: ReadonlyMap<string, string>;
}

export type ArtifactAsset = Exclude<SavedAsset, { kind: 'file'; }>;

/** Artifact pickers and grants share images and text. Other files stay in the library. */
export function artifactAssetSnapshot(snapshot: AssetLibrarySnapshot): AssetLibrarySnapshot<ArtifactAsset> {
	const assets = snapshot.assets.filter(asset => asset.kind !== 'file');
	if (assets.length === snapshot.assets.length) return { ...snapshot, assets };
	const ids = new Set(assets.map(asset => asset.id));
	const collections = snapshot.collections.map(group => ({
		...group, assetIds: new Set([...group.assetIds].filter(id => ids.has(id))),
	}));
	return { assets, collections, pins: snapshot.pins };
}

interface CollectionIndex {
	readonly kind: 'collections';
	readonly collections: { id: string; name: string; assetIds: Set<string>; }[];
	readonly pins: Map<string, string>;
}

export const ISavedAssets = createServiceIdentifier<ISavedAssets>('sessions.savedAssets');
export interface ISavedAssets {
	readonly onDidChange: Event<void>;
	snapshot(): Promise<AssetLibrarySnapshot>;
	addText(text: string, title?: string, origin?: AssetOrigin, collectionId?: string): Promise<void>;
	addFile(file: File, collectionId?: string): Promise<void>;
	addImage(blob: Blob, title: string, origin?: AssetOrigin, collectionId?: string): Promise<void>;
	createCollection(name: string, assetIds: readonly string[]): Promise<string>;
	renameCollection(id: string, name: string): Promise<void>;
	deleteCollection(id: string): Promise<void>;
	changeMembers(id: string, assetIds: readonly string[], add: boolean): Promise<void>;
	pinCollection(documentId: string, collectionId: string | undefined): Promise<void>;
	update(asset: SavedAsset): Promise<void>;
	remove(id: string): Promise<void>;
}

const store = 'assets';
// Asset keys are UUIDs. Keeping the index alongside them lets an import or removal commit atomically.
const indexKey = 'collections';

function findCollection(index: CollectionIndex, id: string) {
	const collection = index.collections.find(item => item.id === id);
	if (!collection) throw new Error(localize('sessions.assets.collectionMissing', 'This collection no longer exists. Choose another collection.'));
	return collection;
}

function collectionName(index: CollectionIndex, name: string, except?: string): string {
	name = name.trim();
	if (!name) throw new Error(localize('sessions.assets.enterName', 'Enter a collection name.'));
	if (index.collections.some(item => item.id !== except && item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
		throw new Error(localize('sessions.assets.duplicate', 'A collection with that name already exists. Choose another name.'));
	}
	return name;
}

/** Only explicit saves appear here. Keep the original bytes and metadata together in one
 * transaction, independently of the lifetime of a chat attachment, file or artifact. */
export class SavedAssets extends Disposable implements ISavedAssets {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly name: string;
	private database?: Promise<IndexedDB>;
	private channel?: BroadcastChannel;

	constructor(@IUserDataProfileService profiles: IUserDataProfileService) {
		super();
		this.name = 'ash.library.' + profiles.currentProfile.id;
		this._register(toDisposable(() => {
			this.channel?.close();
			void this.database?.then(db => db.close(), () => { });
		}));
	}

	private open(): Promise<IndexedDB> {
		if (!this.database) {
			if (typeof BroadcastChannel !== 'undefined' && !this.channel) {
				this.channel = new BroadcastChannel(this.name);
				this.channel.onmessage = () => this.changed.fire();
			}
			this.database = IndexedDB.create(this.name, 2, [store]).catch(error => {
				this.database = undefined;
				throw error;
			});
		}
		return this.database;
	}

	async snapshot(): Promise<AssetLibrarySnapshot> {
		const db = await this.open();
		const entries = await db.runInTransaction<(SavedAsset | CollectionIndex)[]>(store, 'readonly', data => data.getAll());
		const index = entries.find(entry => entry.kind === 'collections');
		const assets = entries.filter(entry => entry.kind !== 'collections');
		assets.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.addedAt - a.addedAt);
		return { assets, collections: index?.collections ?? [], pins: index?.pins ?? new Map() };
	}

	// Read and mutate inside one live transaction so simultaneous windows never replace each other's memberships.
	private async write(change: (index: CollectionIndex, data: IDBObjectStore) => void): Promise<void> {
		const db = await this.open();
		let failure: unknown;
		try {
			await db.runInTransaction(store, 'readwrite', data => {
				const request: IDBRequest<CollectionIndex | undefined> = data.get(indexKey);
				request.onsuccess = () => {
					try {
						const index = request.result ?? { kind: 'collections', collections: [], pins: new Map() };
						change(index, data);
						data.put(index, indexKey);
					} catch (error) {
						failure = error;
						data.transaction.abort();
					}
				};
				return request;
			});
		} catch (error) {
			throw failure ?? error;
		}
		if (!this.isDisposed) {
			this.changed.fire();
			this.channel?.postMessage(null);
		}
	}

	async createCollection(name: string, assetIds: readonly string[]): Promise<string> {
		const id = generateUuid();
		await this.write(index => index.collections.push({ id, name: collectionName(index, name), assetIds: new Set(assetIds) }));
		return id;
	}

	renameCollection(id: string, name: string): Promise<void> {
		return this.write(index => { findCollection(index, id).name = collectionName(index, name, id); });
	}

	deleteCollection(id: string): Promise<void> {
		return this.write(index => {
			const collection = findCollection(index, id);
			index.collections.splice(index.collections.indexOf(collection), 1);
			for (const [document, pinned] of index.pins) {
				if (pinned === id) index.pins.delete(document);
			}
		});
	}

	changeMembers(id: string, assetIds: readonly string[], add: boolean): Promise<void> {
		return this.write(index => {
			const collection = findCollection(index, id);
			for (const asset of assetIds) {
				if (add) collection.assetIds.add(asset);
				else collection.assetIds.delete(asset);
			}
		});
	}

	pinCollection(documentId: string, collectionId: string | undefined): Promise<void> {
		return this.write(index => {
			if (collectionId) index.pins.set(documentId, findCollection(index, collectionId).id);
			else index.pins.delete(documentId);
		});
	}

	private add(asset: SavedAsset, collectionId?: string): Promise<void> {
		return this.write((index, data) => {
			if (collectionId) findCollection(index, collectionId).assetIds.add(asset.id);
			data.add(asset, asset.id);
		});
	}

	async addText(text: string, title?: string, origin?: AssetOrigin, collectionId?: string): Promise<void> {
		text = text.trim();
		if (!text) throw new Error(localize('sessions.assets.emptyText', 'Enter some text to save.'));
		await this.add({
			id: generateUuid(), kind: 'text', text, title: title?.trim() || Array.from(text.split(/\r?\n/u)[0]).slice(0, 48).join(''),
			pinned: false, addedAt: Date.now(), origin,
		}, collectionId);
	}

	async addFile(file: File, collectionId?: string): Promise<void> {
		const image = await this.readImage(file);
		const content: AssetContent = image ?? { kind: 'file', blob: file.slice(0, file.size, file.type), fileName: file.name };
		await this.add({
			...content, id: generateUuid(), title: file.name.slice(0, 200) || localize('sessions.assets.file', 'File'),
			pinned: false, addedAt: Date.now(),
		}, collectionId);
	}

	async addImage(blob: Blob, title: string, origin?: AssetOrigin, collectionId?: string): Promise<void> {
		const image = await this.readImage(blob);
		if (!image) throw new Error(localize('sessions.assets.invalidImage', 'Choose a valid PNG, JPEG or WebP image.'));
		await this.add({
			...image, id: generateUuid(), title: title.trim().slice(0, 200) || localize('sessions.assets.image', 'Image'), pinned: false, addedAt: Date.now(), origin,
		}, collectionId);
	}

	private async readImage(blob: Blob): Promise<SavedImage | undefined> {
		// Inspect the bytes rather than trusting a file extension or a pasted MIME label.
		const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
		const signature = String.fromCharCode(...bytes);
		const mediaType = signature.startsWith('\x89PNG\r\n\x1a\n') ? 'image/png'
			: signature.startsWith('\xff\xd8\xff') ? 'image/jpeg'
				: signature.startsWith('RIFF') && signature.endsWith('WEBP') ? 'image/webp' : undefined;
		if (!mediaType) return undefined;
		const bitmap = await createImageBitmap(blob).catch(() => undefined);
		if (!bitmap) throw new Error(localize('sessions.assets.invalidImage', 'Choose a valid PNG, JPEG or WebP image.'));
		const { width, height } = bitmap;
		bitmap.close();
		return { kind: 'image', blob: blob.slice(0, blob.size, mediaType), mediaType, width, height };
	}

	update(asset: SavedAsset): Promise<void> {
		return this.write((_, data) => data.put(asset, asset.id));
	}

	remove(id: string): Promise<void> {
		return this.write((index, data) => {
			data.delete(id);
			for (const collection of index.collections) collection.assetIds.delete(id);
		});
	}
}
