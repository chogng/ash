import type { VSBuffer } from '../../../base/common/buffer.js';
import { CancellationTokenSource } from '../../../base/common/cancellation.js';
import type { URI } from '../../../base/common/uri.js';
import type { IChannel } from '../../../base/parts/ipc/common/ipc.js';
import { maxArtifactBlockReadBytes, maxArtifactBlocksPerRead, type ArtifactBlock, type ArtifactBlockReader, type IArtifactBlockService } from '../common/artifactBlocks.js';
import { mountedArtifactPackage } from '../common/artifactFiles.js';

/** Coalesce just the concurrent requests for one package. A later camera
 * position or another working copy gets its own batch and cancellation. */
export class ArtifactBlockService implements IArtifactBlockService {
	declare readonly _serviceBrand: undefined;

	constructor(private readonly home: URI, private readonly files: IChannel) { }

	reader(packageRoot: URI, signal: AbortSignal): ArtifactBlockReader | undefined {
		const root = mountedArtifactPackage(packageRoot, this.home);
		if (!root) return undefined;
		const resource = root.toString();
		let batch: { blocks: ArtifactBlock[]; size: number; result: Promise<VSBuffer>; } | undefined;
		return (digest, size) => {
			if (size > maxArtifactBlockReadBytes) return undefined;
			if (!batch || batch.blocks.length === maxArtifactBlocksPerRead || batch.size + size > maxArtifactBlockReadBytes) {
				const blocks: ArtifactBlock[] = [];
				const result = Promise.resolve().then(async () => {
					if (batch?.blocks === blocks) batch = undefined;
					signal.throwIfAborted();
					using source = CancellationTokenSource.fromAbortSignal(signal);
					const bytes = await this.files.call<VSBuffer>('readBlocks', { resource, blocks }, source.token);
					signal.throwIfAborted();
					if (bytes.byteLength !== blocks.reduce((total, block) => total + block.size, 0)) throw new Error('Invalid artifact block response');
					return bytes;
				});
				batch = { blocks, size: 0, result };
			}
			const start = batch.size;
			batch.blocks.push({ digest, size });
			batch.size += size;
			// A cached range must not retain the entire IPC response.
			return batch.result.then(bytes => new Uint8Array(bytes.buffer.subarray(start, start + size)));
		};
	}
}
