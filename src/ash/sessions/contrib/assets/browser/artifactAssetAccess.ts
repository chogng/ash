import { mainWindow } from '../../../../base/browser/window.js';
import { canceled } from '../../../../base/common/errors.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../base/common/map.js';
import { basename } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { ArtifactCaller } from '../../../../platform/agentHost/common/appServerApi.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { ISavedAssets, artifactAssetSnapshot, type AssetCollection, type AssetLibrarySnapshot, type ArtifactAsset } from './savedAssets.js';

type ImageAsset = Extract<ArtifactAsset, { kind: 'image'; }>;
export interface ArtifactAssetReference {
	readonly id: string;
	readonly kind: 'collection' | ArtifactAsset['kind'];
	readonly name: string;
	readonly label: string;
	readonly count: number;
}

interface ArtifactAssetResult {
	readonly id: string;
	readonly kind: 'image' | 'text';
	readonly title: string;
	readonly collections: readonly string[];
	readonly text?: string;
	readonly preview?: string;
	readonly width?: number;
	readonly height?: number;
	readonly part?: number;
}

// Managed canvases use their document ID in the editor. Files with the same name must have distinct pins.
export function assetDocumentId(resource: URI): string {
	return resource.scheme === 'ash-artifacts' ? basename(resource) : resource.toString();
}

interface Target {
	readonly kind: ArtifactCaller['artifact']['kind'];
	readonly sessionId: string;
	readonly threadId: string;
	readonly bindingId?: string;
	readonly documentId?: string;
}
interface Grant extends Target {
	turnId?: string;
	readonly pin?: Pick<AssetCollection, 'id'>;
	readonly references: readonly ArtifactAssetReference[];
	readonly ids: ReadonlySet<string>;
}

export const IArtifactAssetAccess = createServiceIdentifier<IArtifactAssetAccess>('sessions.artifactAssetAccess');
export interface IArtifactAssetAccess {
	readonly onDidChange: Event<void>;
	enabled(documentId: string, collection: AssetCollection): boolean;
	toggle(documentId: string, collection: AssetCollection): Promise<void>;
	prepare(target: Target, text: string, signal: AbortSignal | undefined): Promise<string | undefined>;
	search(caller: ArtifactCaller, query: string, offset: number, signal: AbortSignal): Promise<{ items: ArtifactAssetResult[]; nextOffset?: number; }>;
	images(caller: ArtifactCaller, ids: ReadonlySet<string>): Promise<ImageAsset[]>;
}

function unavailable() {
	return new Error(localize('sessions.assets.unavailableReference', 'The assets are unavailable. Check the pinned collection or select the assets again with @.'));
}

export function artifactAssetReferences(snapshot: AssetLibrarySnapshot<ArtifactAsset>): ArtifactAssetReference[] {
	const entries = [
		...snapshot.collections.map(group => ({ id: group.id, kind: 'collection' as const, name: group.name, count: group.assetIds.size })),
		...snapshot.assets.map(asset => ({ id: asset.id, kind: asset.kind, name: asset.title, count: 1 })),
	];
	const names = new Set<string>();
	const duplicates = new Set<string>();
	const clean = (name: string) => name.replace(/[「」\r\n]/gu, ' ').trim();
	for (const { name } of entries) {
		const key = clean(name);
		if (names.has(key)) duplicates.add(key);
		names.add(key);
	}
	return entries.map(entry => {
		const name = clean(entry.name);
		let label = name;
		if (!label || duplicates.has(label)) {
			label = name + ' · ' + entry.id.slice(0, 8);
			while (names.has(label)) label += '·';
			names.add(label);
		}
		return { ...entry, label };
	});
}

// Completion inserts a delimited name so spaces, punctuation and adjacent CJK text survive a draft restore.
export function mentionedArtifactAssets(text: string, references: readonly ArtifactAssetReference[]) {
	const selected = new Set<ArtifactAssetReference>();
	if (!text.includes('@')) return { selected: [], missing: false };
	const labels = new Map(references.map(item => [item.label, item]));
	let missing = false;
	let end = 0;
	for (const match of text.matchAll(/@「([^」]*)」|@/gu)) {
		if (match.index < end) continue;
		if (match[1] !== undefined) {
			const item = labels.get(match[1]);
			if (item) selected.add(item);
			else missing = true;
			continue;
		}
		if (text[match.index + 1] === '「') { missing = true; continue; }
		if (match.index && /[\w.+-]/u.test(text[match.index - 1])) continue;
		const rest = text.slice(match.index + 1);
		let best: ArtifactAssetReference | undefined;
		for (const item of references) {
			if (item.label.length <= (best?.label.length ?? 0) || !rest.startsWith(item.label)) continue;
			if (rest.length === item.label.length || /[\s，。！？、,.!?()（）]/u.test(rest[item.label.length])) best = item;
		}
		if (best) {
			selected.add(best);
			end = match.index + 1 + best.label.length;
		}
	}
	return { selected: [...selected], missing };
}

function members(snapshot: AssetLibrarySnapshot, references: readonly ArtifactAssetReference[]) {
	const ids = new Map<string, string[]>();
	for (const ref of references) {
		if (ref.kind === 'collection') {
			const collection = snapshot.collections.find(item => item.id === ref.id);
			if (collection) for (const id of collection.assetIds) ids.set(id, [...ids.get(id) ?? [], collection.name]);
		} else if (!ids.has(ref.id)) ids.set(ref.id, []);
	}
	return ids;
}

/** Only an opaque reference crosses the turn boundary. Resolve membership again on every tool call. */
export class ArtifactAssetAccess extends Disposable implements IArtifactAssetAccess {
	private readonly enabledPins = new Map<string, Pick<AssetCollection, 'id'>>();
	private readonly grants = new LRUCache<string, Grant>(64);
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;

	constructor(@ISavedAssets private readonly library: Pick<ISavedAssets, 'snapshot' | 'onDidChange'>, @IDialogService private readonly dialogs: Pick<IDialogService, 'confirm'>) {
		super();
		this._register(library.onDidChange(() => {
			if (this.enabledPins.size) void this.library.snapshot().then(snapshot => {
				for (const [id, pin] of this.enabledPins) {
					if (snapshot.pins.get(id) !== pin.id) this.enabledPins.delete(id);
				}
				this.changed.fire();
			}, () => { this.enabledPins.clear(); this.changed.fire(); });
		}));
	}

	enabled(documentId: string, collection: AssetCollection) {
		return this.enabledPins.get(documentId)?.id === collection.id;
	}

	async toggle(documentId: string, collection: AssetCollection) {
		if (this.enabled(documentId, collection)) {
			this.enabledPins.delete(documentId);
		} else {
			const result = await this.dialogs.confirm({
				message: localize('sessions.assets.enableQuestion', 'Let Ash use “{0}” in this artifact?', collection.name),
				detail: localize('sessions.assets.enableDetail', 'While this window is open, Ash can send matching titles, text and image previews from the pinned collection to the model. Pause access at any time.'),
				primaryButton: localize('sessions.assets.allow', 'Allow access'),
			});
			if (!result.confirmed || (await this.library.snapshot()).pins.get(documentId) !== collection.id) return;
			// Each approval has its own lifetime. Re-enabling a pin must not revive earlier grants.
			this.enabledPins.set(documentId, { id: collection.id });
		}
		this.changed.fire();
	}

	async prepare(target: Target, text: string, signal: AbortSignal | undefined) {
		const pin = target.documentId ? this.enabledPins.get(target.documentId) : undefined;
		if (!pin && !text.includes('@')) return undefined;
		const snapshot = artifactAssetSnapshot(await this.library.snapshot());
		signal?.throwIfAborted();
		const references = artifactAssetReferences(snapshot);
		const { selected, missing } = mentionedArtifactAssets(text, references);
		if (missing) throw unavailable();
		const explicit = selected.length > 0;
		if (!explicit) {
			if (!pin || !target.documentId || snapshot.pins.get(target.documentId) !== pin.id) return undefined;
			const ref = references.find(item => item.kind === 'collection' && item.id === pin.id);
			if (!ref) return undefined;
			selected.push(ref);
		}
		const ids = new Set(members(snapshot, selected).keys());
		if (!ids.size) {
			if (explicit) throw unavailable();
			return undefined;
		}
		if (explicit) {
			const result = await this.dialogs.confirm({
				message: localize('sessions.assets.shareQuestion', 'Use the mentioned assets for this message?'),
				detail: localize('sessions.assets.shareDetail', 'Ash can send matching titles, text and image previews to the model from {0} ({1} assets). This selection replaces the pinned collection for this message.', selected.map(item => item.label).join(', '), ids.size),
				primaryButton: localize('sessions.assets.shareOnce', 'Use once'),
			});
			if (!result.confirmed) throw canceled();
		}
		signal?.throwIfAborted();
		const key = generateUuid();
		this.grants.set(key, { ...target, pin: explicit ? undefined : pin, references: selected, ids });
		return key;
	}

	private async resolve({ artifact, sessionId, threadId, turnId }: ArtifactCaller) {
		const grant = artifact.assetGrant && this.grants.get(artifact.assetGrant);
		if (!grant || artifact.kind !== grant.kind || sessionId !== grant.sessionId || threadId !== grant.threadId
			|| (artifact.type === 'bound' ? artifact.origin !== 'chat' || artifact.bindingId !== grant.bindingId : grant.bindingId !== undefined)
			|| (grant.turnId !== undefined && grant.turnId !== turnId)) throw unavailable();
		grant.turnId = turnId;
		const snapshot = artifactAssetSnapshot(await this.library.snapshot());
		if (grant.pin && (!grant.documentId || this.enabledPins.get(grant.documentId) !== grant.pin || snapshot.pins.get(grant.documentId) !== grant.pin.id)) throw unavailable();
		const membership = members(snapshot, grant.references);
		const direct = new Set(grant.references.filter(ref => ref.kind !== 'collection').map(ref => ref.id));
		return snapshot.assets.filter(item => grant.ids.has(item.id) && membership.has(item.id))
			.sort((a, b) => Number(direct.has(b.id)) - Number(direct.has(a.id)))
			.map(asset => ({ asset, collections: membership.get(asset.id)! }));
	}

	async images(caller: ArtifactCaller, ids: ReadonlySet<string>) {
		const images = (await this.resolve(caller)).map(item => item.asset).filter((item): item is ImageAsset => item.kind === 'image' && ids.has(item.id));
		if (images.length !== ids.size) throw unavailable();
		return images;
	}

	async search(caller: ArtifactCaller, query: string, offset: number, signal: AbortSignal) {
		const needle = query.trim().toLowerCase();
		const entries = await this.resolve(caller);
		signal.throwIfAborted();
		const items: ArtifactAssetResult[] = [];
		let index = 0;
		for (const { asset, collections } of entries) {
			if (needle && ![asset.title, ...collections, asset.kind === 'text' ? asset.text : ''].some(value => value.toLowerCase().includes(needle))) continue;
			const info = { id: asset.id, kind: asset.kind, title: asset.title, collections };
			const parts = asset.kind === 'text' ? asset.text.match(/[\s\S]{1,4000}/gu) ?? [] : [''];
			for (const [part, text] of parts.entries()) {
				if (index++ < offset) continue;
				if (items.length === 4) return { items, nextOffset: offset + items.length };
				items.push(asset.kind === 'image'
					? { ...info, width: asset.width, height: asset.height, preview: await thumbnail(asset.blob) }
					: { ...info, text, ...(parts.length > 1 && { part: part + 1 }) });
				signal.throwIfAborted();
			}
		}
		return { items, nextOffset: undefined };
	}
}

async function thumbnail(blob: Blob) {
	const bitmap = await mainWindow.createImageBitmap(blob);
	try {
		const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
		const canvas = mainWindow.document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const context = canvas.getContext('2d');
		if (!context) throw unavailable();
		context.fillStyle = '#ffffff';
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return canvas.toDataURL('image/jpeg', 0.75);
	} finally { bitmap.close(); }
}
