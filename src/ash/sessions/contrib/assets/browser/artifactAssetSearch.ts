import { mainWindow } from '../../../../base/browser/window.js';
import { localize } from '../../../../nls.js';
import type { ArtifactCaller } from '../../../../platform/agentHost/common/appServerApi.js';
import type { IArtifactAssetContextService, ResolvedArtifactAsset } from './artifactAssetContextService.js';

export interface ArtifactAssetSearchResult {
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

export async function searchArtifactAssets(
	contextService: Pick<IArtifactAssetContextService, 'resolve'>,
	caller: ArtifactCaller,
	query: string,
	offset: number,
	signal: AbortSignal,
): Promise<{ items: ArtifactAssetSearchResult[]; nextOffset?: number; }> {
	const entries = await contextService.resolve(caller);
	return searchArtifactAssetEntries(entries, query, offset, signal);
}

export async function searchArtifactAssetEntries(
	entries: readonly ResolvedArtifactAsset[],
	query: string,
	offset: number,
	signal: AbortSignal,
): Promise<{ items: ArtifactAssetSearchResult[]; nextOffset?: number; }> {
	signal.throwIfAborted();
	const needle = query.trim().toLowerCase();
	const items: ArtifactAssetSearchResult[] = [];
	let index = 0;
	for (const { asset, collections } of entries) {
		if (needle && ![asset.title, ...collections, asset.kind === 'text' ? asset.text : ''].some(value => value.toLowerCase().includes(needle))) continue;
		const info = { id: asset.id, kind: asset.kind, title: asset.title, collections };
		const parts = asset.kind === 'text' ? asset.text.match(/[\s\S]{1,4000}/gu) ?? [] : [''];
		for (const [part, text] of parts.entries()) {
			if (index++ < offset) continue;
			if (items.length === 4) return { items, nextOffset: offset + items.length };
			items.push(asset.kind === 'image'
				? { ...info, width: asset.width, height: asset.height, preview: await createAssetThumbnail(asset.blob) }
				: { ...info, text, ...(parts.length > 1 && { part: part + 1 }) });
			signal.throwIfAborted();
		}
	}
	return { items, nextOffset: undefined };
}

async function createAssetThumbnail(blob: Blob): Promise<string> {
	const bitmap = await mainWindow.createImageBitmap(blob);
	try {
		const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
		const canvas = mainWindow.document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const context = canvas.getContext('2d');
		if (!context) {
			throw new Error(localize('sessions.assets.unavailableReference', 'The assets are unavailable. Check the pinned collection or select the assets again with @.'));
		}
		context.fillStyle = '#ffffff';
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return canvas.toDataURL('image/jpeg', 0.75);
	} finally {
		bitmap.close();
	}
}
