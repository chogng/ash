import { IndexedDB } from '../../../../base/browser/indexedDB.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { basename } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ICanvasGrants, type CanvasLibraryChange } from '../../../../platform/artifactCatalog/common/canvasGrants.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import { requireFolder, validateFolderName, type LibraryFolder } from '../../library/browser/library.js';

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
export type SavedFile = Extract<SavedAsset, { kind: 'file'; }>;

export interface AssetFolder extends LibraryFolder {
	readonly assetIds: ReadonlySet<string>;
}

export interface AssetLibrarySnapshot<T extends SavedAsset = SavedAsset> {
	readonly assets: T[];
	readonly collections: readonly AssetFolder[];
	readonly pins: ReadonlyMap<string, string>;
}

export type ArtifactAsset = Exclude<SavedAsset, { kind: 'file'; }>;

// Managed canvases use their document ID in the editor. Files with the same name must have distinct pins.
export function assetDocumentId(resource: URI): string {
	return resource.scheme === 'ash-artifacts' ? basename(resource) : resource.toString();
}

/** Artifact pickers and chat use images and text. Other files stay in the library. */
export function artifactAssetSnapshot(snapshot: AssetLibrarySnapshot): AssetLibrarySnapshot<ArtifactAsset> {
	const assets = snapshot.assets.filter(asset => asset.kind !== 'file');
	if (assets.length === snapshot.assets.length) return { ...snapshot, assets };
	const ids = new Set(assets.map(asset => asset.id));
	const collections = snapshot.collections.map(group => ({
		...group, assetIds: new Set([...group.assetIds].filter(id => ids.has(id))),
	}));
	return { ...snapshot, assets, collections };
}

export function unfiledAssetIds(snapshot: Pick<AssetLibrarySnapshot, 'assets' | 'collections'>): Set<string> {
	const unfiled = new Set(snapshot.assets.map(asset => asset.id));
	for (const group of snapshot.collections) {
		for (const id of group.assetIds) unfiled.delete(id);
	}
	return unfiled;
}

export function matchesAssetQuery(asset: SavedAsset, query: string): boolean {
	if (!query) return true;
	return [asset.title, asset.origin?.title, asset.kind === 'text' ? asset.text : undefined]
		.some(value => !!value && value.toLocaleLowerCase().includes(query));
}

// Keep the existing IndexedDB keys for saved folders and document pins.
interface CollectionIndex {
	readonly kind: 'collections';
	readonly collections: { id: string; name: string; assetIds: Set<string>; }[];
	readonly pins: Map<string, string>;
}

export const IAssetLibraryService = createServiceIdentifier<IAssetLibraryService>('assetLibraryService');
export interface IAssetLibraryService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	snapshot(): Promise<AssetLibrarySnapshot>;
	getAsset(id: string): Promise<SavedAsset | undefined>;
	getChatDefaultCollectionId(documentId: string): Promise<string | undefined>;
	addText(text: string, title?: string, origin?: AssetOrigin, folderId?: string): Promise<void>;
	addFile(file: File, folderId?: string): Promise<void>;
	addImage(blob: Blob, title: string, origin?: AssetOrigin, folderId?: string): Promise<void>;
	createFolder(name: string, assetIds: readonly string[]): Promise<string>;
	renameFolder(id: string, name: string): Promise<void>;
	deleteFolder(id: string): Promise<void>;
	changeMembers(id: string, assetIds: readonly string[], add: boolean): Promise<void>;
	pinCollection(documentId: string, folderId: string | undefined): Promise<void>;
	update(asset: SavedAsset): Promise<void>;
	remove(id: string): Promise<void>;
}

const store = 'assets';
// Asset keys are UUIDs. Keeping the index alongside them lets an import or removal commit atomically.
const indexKey = 'collections';

/** Only explicit saves appear here. Keep the original bytes and metadata together in one
 * transaction, independently of the lifetime of a chat attachment, file or artifact. */
export class AssetLibraryService extends Disposable implements IAssetLibraryService {
	declare readonly _serviceBrand: undefined;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly name: string;
	private database?: Promise<IndexedDB>;
	private channel?: BroadcastChannel;
	private readonly grants: ICanvasGrants | undefined;

	constructor(@IUserDataProfileService profiles: IUserDataProfileService, @IInstantiationService services?: IInstantiationService) {
		super();
		this.grants = services?.getOptional(ICanvasGrants);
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

	async getAsset(id: string): Promise<SavedAsset | undefined> {
		if (id === indexKey) return undefined;
		const db = await this.open();
		return db.runInTransaction<SavedAsset | undefined>(store, 'readonly', data => data.get(id));
	}

	async getChatDefaultCollectionId(documentId: string): Promise<string | undefined> {
		const db = await this.open();
		const index = await db.runInTransaction<CollectionIndex | undefined>(store, 'readonly', data => data.get(indexKey));
		return index?.pins.get(documentId);
	}

	// Read and mutate inside one live transaction so simultaneous windows never replace each other's memberships.
	private async write(change: (index: CollectionIndex, data: IDBObjectStore) => void, invalidate?: CanvasLibraryChange): Promise<void> {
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
		// The issuing window can already be gone. Invalidate by selection at the
		// profile owner, including in-flight turns that hold a decoded snapshot.
		if (invalidate) await this.grants?.update({ type: 'invalidate', change: invalidate });
	}

	async createFolder(name: string, assetIds: readonly string[]): Promise<string> {
		const id = generateUuid();
		await this.write(index => index.collections.push({ id, name: validateFolderName(index.collections, name), assetIds: new Set(assetIds) }));
		return id;
	}

	renameFolder(id: string, name: string): Promise<void> {
		return this.write(index => { requireFolder(index.collections, id).name = validateFolderName(index.collections, name, id); }, { type: 'collection', id });
	}

	deleteFolder(id: string): Promise<void> {
		return this.write(index => {
			const collection = requireFolder(index.collections, id);
			index.collections.splice(index.collections.indexOf(collection), 1);
			for (const [document, pinned] of index.pins) {
				if (pinned === id) index.pins.delete(document);
			}
		}, { type: 'collection', id });
	}

	changeMembers(id: string, assetIds: readonly string[], add: boolean): Promise<void> {
		return this.write(index => {
			const collection = requireFolder(index.collections, id);
			for (const asset of assetIds) {
				if (add) collection.assetIds.add(asset);
				else collection.assetIds.delete(asset);
			}
		}, add ? undefined : { type: 'collection', id });
	}

	pinCollection(documentId: string, folderId: string | undefined): Promise<void> {
		return this.write(index => {
			if (folderId) index.pins.set(documentId, requireFolder(index.collections, folderId).id);
			else index.pins.delete(documentId);
		}, { type: 'pin', documentId });
	}

	private add(asset: SavedAsset, folderId?: string): Promise<void> {
		return this.write((index, data) => {
			if (folderId) requireFolder(index.collections, folderId).assetIds.add(asset.id);
			data.add(asset, asset.id);
		});
	}

	async addText(text: string, title?: string, origin?: AssetOrigin, folderId?: string): Promise<void> {
		text = text.trim();
		if (!text) throw new Error(localize('sessions.assets.emptyText', 'Enter some text to save.'));
		await this.add({
			id: generateUuid(), kind: 'text', text, title: title?.trim() || Array.from(text.split(/\r?\n/u)[0]).slice(0, 48).join(''),
			pinned: false, addedAt: Date.now(), origin,
		}, folderId);
	}

	async addFile(file: File, folderId?: string): Promise<void> {
		const image = await readAssetImage(file);
		const content: AssetContent = image ?? { kind: 'file', blob: file.slice(0, file.size, file.type), fileName: file.name };
		await this.add({
			...content, id: generateUuid(), title: file.name.slice(0, 200) || localize('sessions.assets.file', 'File'),
			pinned: false, addedAt: Date.now(),
		}, folderId);
	}

	async addImage(blob: Blob, title: string, origin?: AssetOrigin, folderId?: string): Promise<void> {
		const image = await readAssetImage(blob);
		if (!image) throw new Error(localize('sessions.assets.invalidImage', 'Choose a valid PNG, JPEG or WebP image.'));
		await this.add({
			...image, id: generateUuid(), title: title.trim().slice(0, 200) || localize('sessions.assets.image', 'Image'), pinned: false, addedAt: Date.now(), origin,
		}, folderId);
	}

	update(asset: SavedAsset): Promise<void> {
		return this.write((_, data) => data.put(asset, asset.id), { type: 'asset', id: asset.id });
	}

	remove(id: string): Promise<void> {
		return this.write((index, data) => {
			data.delete(id);
			for (const collection of index.collections) collection.assetIds.delete(id);
		}, { type: 'asset', id });
	}
}

export async function readAssetImage(source: Blob | Uint8Array): Promise<SavedImage | undefined> {
	// Inspect the bytes rather than trusting a file extension or a pasted MIME label.
	const bytes = ArrayBuffer.isView(source) ? source.subarray(0, 12) : new Uint8Array(await source.slice(0, 12).arrayBuffer());
	const signature = String.fromCharCode(...bytes);
	const mediaType = signature.startsWith('\x89PNG\r\n\x1a\n') ? 'image/png'
		: signature.startsWith('\xff\xd8\xff') ? 'image/jpeg'
			: signature.startsWith('RIFF') && signature.endsWith('WEBP') ? 'image/webp' : undefined;
	if (!mediaType) return undefined;
	const blob = ArrayBuffer.isView(source) ? new Blob([VSBuffer.wrap(source).buffer], { type: mediaType }) : source;
	const bitmap = await createImageBitmap(blob).catch(() => undefined);
	if (!bitmap) throw new Error(localize('sessions.assets.invalidImage', 'Choose a valid PNG, JPEG or WebP image.'));
	const { width, height } = bitmap;
	bitmap.close();
	return { kind: 'image', blob: blob.slice(0, blob.size, mediaType), mediaType, width, height };
}
