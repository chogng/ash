import type { Event } from '../../../base/common/event.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';
import type { URI } from '../../../base/common/uri.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

/** One working copy holds this reservation from open through its last write. */
export interface ArtifactWriteLease extends IDisposable {
	readonly valid: boolean;
	readonly generation?: string;
	readonly onDidLose: Event<void>;
	/** False delegates a single oversized group to the streaming file provider. */
	stageBlocks?(blocks: readonly (readonly [string, Uint8Array])[]): Promise<boolean>;
	publish?(expectedRevision: string | undefined, manifest: string, collect: readonly string[]): Promise<string>;
	collectBlocks?(expectedRevision: string, hashes: readonly string[]): Promise<void>;
	deletePackage?(expectedRevision: string): Promise<void>;
}

export interface IArtifactWriteService {
	/** Undefined means another window is editing the package. */
	acquire(resource: URI): Promise<ArtifactWriteLease | undefined>;
	readonly onDidReconnect: Event<void>;
	/** Notify an overlapping window after a background task leaves the file queue. */
	onNativeRelease?(resource: URI, listener: () => void): IDisposable;
}

export const IArtifactWriteService = createServiceIdentifier<IArtifactWriteService>('artifactWriteService');
