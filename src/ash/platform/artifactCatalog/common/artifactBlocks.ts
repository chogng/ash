import type { URI } from '../../../base/common/uri.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export const maxArtifactBlocksPerRead = 16;
export const maxArtifactBlockReadBytes = 8 * 1024 * 1024;

export interface ArtifactBlock {
	readonly digest: string;
	readonly size: number;
}

/** Undefined delegates unsupported mounts and oversized blocks to the file provider. */
export type ArtifactBlockReader = (digest: string, size: number) => Promise<Uint8Array> | undefined;

export const IArtifactBlockService = createServiceIdentifier<IArtifactBlockService>('artifactBlockService');
export interface IArtifactBlockService {
	readonly _serviceBrand: undefined;
	reader(packageRoot: URI, signal: AbortSignal): ArtifactBlockReader | undefined;
}
