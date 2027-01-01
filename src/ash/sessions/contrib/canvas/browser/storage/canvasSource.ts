import { sha256 } from '@noble/hashes/sha2.js';
import type { IByteSource } from '../../../../../base/common/byteStream.js';
import { encodeHex, VSBuffer } from '../../../../../base/common/buffer.js';
import type { ArtifactEntries, ArtifactPart, ArtifactParts } from '../../../artifact/browser/artifactArchive.js';
import { canvasModes, type CanvasKind } from '../../common/canvasKinds.js';
import type { CanvasAsset, CanvasAssetVersion, CanvasVideoSource, CanvasDocument } from '../../common/model/canvasDocument.js';
import { canvasDirectory, canvasManifestLimit, decodeCanvasPackage, encodeNativePackage, takeNativeRoot, type NativeSnapshot } from '../../common/storage/canvasPackage.js';

export function assetFiles(asset: CanvasAsset): readonly (CanvasAssetVersion | CanvasVideoSource)[] {
	return asset.versions.flatMap<CanvasAssetVersion | CanvasVideoSource>(version => version.video ? [version, version.video] : [version]);
}

interface CanvasSourceProvider {
	readonly name: string;
	readonly model: { nativeSnapshot(): NativeSnapshot; };
	loadAllPages(): Promise<void>;
	mediaSource(version: CanvasAssetVersion | CanvasVideoSource): Promise<IByteSource>;
}

/** Re-encode a full snapshot. Incremental blocks, undo history and retired media stay local. */
export async function encodeCanvasSource(copy: CanvasSourceProvider): Promise<ArtifactParts> {
	await copy.loadAllPages();
	const snapshot = copy.model.nativeSnapshot();
	using root = snapshot.root;
	const { manifest, blocks } = await encodeNativePackage(snapshot, copy.name);
	const parts = new Map<string, ArtifactPart>([['manifest.json', VSBuffer.fromString(manifest).buffer]]);
	for (const [hash, bytes] of blocks) parts.set('blocks/' + hash, bytes);
	for (const asset of snapshot.document.assets) {
		for (const version of assetFiles(asset)) {
			if (parts.has(version.path)) continue;
			parts.set(version.path, verifiedMedia(await copy.mediaSource(version), version.sha256));
		}
	}
	return parts;
}

export interface CanvasSource {
	readonly document: CanvasDocument;
	readonly media: ReadonlyMap<string, IByteSource>;
}

// Verification must finish before a staged file can be published. This includes the last chunk.
export function verifiedMedia(source: IByteSource, expected: string): IByteSource {
	return {
		size: source.size,
		async *stream() {
			const hash = sha256.create();
			try {
				for await (const chunk of source.stream()) {
					hash.update(chunk);
					yield chunk;
				}
				if (encodeHex(VSBuffer.wrap(hash.digest())) !== expected) throw new TypeError('Invalid canvas media');
			} finally {
				hash.destroy();
			}
		},
	};
}

/** Validate the graph and all references before staging any files. Media is verified as it is written. */
export async function decodeCanvasSource(kind: CanvasKind, entries: ArtifactEntries): Promise<CanvasSource> {
	const manifest = entries.get('manifest.json');
	if (!manifest || manifest.size > canvasManifestLimit) throw new TypeError('Invalid canvas manifest');
	const index = canvasDirectory(VSBuffer.wrap(await manifest.buffer()).toString());
	if (index?.schemaVersion !== 4 || index.mode !== canvasModes[kind] || index.delta || index.retired) throw new TypeError('Invalid canvas source');
	const used = new Set(['manifest.json']);
	const { document } = await decodeCanvasPackage(index, async (hash, size) => {
		const path = 'blocks/' + hash;
		const entry = entries.get(path);
		if (entry?.size !== size) throw new TypeError('Invalid canvas block');
		used.add(path);
		return entry.buffer();
	});
	takeNativeRoot(document)?.free();
	const media = new Map<string, IByteSource>();
	for (const asset of document.assets) {
		for (const version of assetFiles(asset)) {
			if (media.has(version.sha256)) continue;
			const entry = entries.get(version.path);
			if (!entry) throw new TypeError('Missing canvas media');
			used.add(version.path);
			media.set(version.sha256, verifiedMedia(entry, version.sha256));
		}
	}
	if (entries.size !== used.size) throw new TypeError('Unexpected canvas files');
	return { document, media };
}
