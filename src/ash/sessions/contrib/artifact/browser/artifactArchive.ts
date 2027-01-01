import { openZip, type ZipSource } from '../../../../base/browser/zip.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import type { IByteSource } from '../../../../base/common/byteStream.js';
import { createZipStream } from '../../../../base/common/zip.js';
import type { IArchiveEntry } from '../../../../platform/artifactCatalog/browser/artifactArchiveService.js';

const descriptor = 'artifact.json';

export type ArtifactPart = Uint8Array | IByteSource;
export type ArtifactParts = ReadonlyMap<string, ArtifactPart>;
export type ArtifactEntries = ReadonlyMap<string, IArchiveEntry>;

/** Artifacts owns the envelope. Each contributor owns all paths inside its payload. */
export function artifactArchiveFiles(kind: string, parts: ArtifactParts) {
	const header = VSBuffer.fromString(JSON.stringify({ version: 1, kind })).buffer;
	const files: { path: string; contents: ArtifactPart; }[] = [{ path: descriptor, contents: header }];
	for (const [path, contents] of parts) files.push({ path, contents });
	return files;
}

export function createArtifactArchive(kind: string, parts: ArtifactParts): IByteSource {
	return createZipStream(artifactArchiveFiles(kind, parts));
}

export async function openArtifactArchive(source: ZipSource, signal: AbortSignal) {
	// Ash stores its parts verbatim. Guard external Deflate repacks against excessive amplification.
	const entries = await openZip(source, signal, { maxExpansionRatio: 100 });
	return readArtifactDirectory(entries);
}

export async function readArtifactDirectory(entries: Map<string, IArchiveEntry>) {
	const header = entries.get(descriptor);
	if (!header || header.size > 1024) throw new TypeError('Invalid Ash file');
	const info = JSON.parse(VSBuffer.wrap(await header.buffer()).toString());
	if (info?.version !== 1 || typeof info.kind !== 'string') throw new TypeError('Unsupported Ash file');
	entries.delete(descriptor);
	return { kind: info.kind as string, entries };
}
