import type { ArtifactAsset, AssetLibrarySnapshot } from './assetLibraryService.js';

export interface ArtifactAssetReference {
	readonly id: string;
	readonly kind: 'collection' | ArtifactAsset['kind'];
	readonly name: string;
	readonly label: string;
	readonly count: number;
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

// Older drafts contain only a label. A label must never select a different asset with the same name.
export function hasUnboundAssetMention(text: string, ids: readonly string[]): boolean {
	return (text.match(/@「/gu)?.length ?? 0) > ids.length;
}

export function mentionedArtifactAssets(ids: readonly string[], references: readonly ArtifactAssetReference[]): { selected: ArtifactAssetReference[]; missing: boolean; } {
	if (!ids.length) return { selected: [], missing: false };
	const byId = new Map(references.map(item => [item.id, item]));
	const selected: ArtifactAssetReference[] = [];
	for (const id of new Set(ids)) {
		const item = byId.get(id);
		if (!item) return { selected: [], missing: true };
		selected.push(item);
	}
	return { selected, missing: false };
}
