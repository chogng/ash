import type { Event } from '../../../base/common/event.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';
import type { URI } from '../../../base/common/uri.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

/** One working copy holds this reservation from open through its last write. */
export interface ArtifactWriteLease extends IDisposable {
	readonly valid: boolean;
	readonly generation?: string;
	readonly onDidLose: Event<void>;
	collectBlocks?(expectedRevision: string, hashes: readonly string[]): Promise<void>;
	deletePackage?(expectedRevision: string): Promise<void>;
}

export interface IArtifactWriteService {
	/** Undefined means another window is editing the package. */
	acquire(resource: URI): Promise<ArtifactWriteLease | undefined>;
	readonly onDidReconnect: Event<void>;
}

export const IArtifactWriteService = createServiceIdentifier<IArtifactWriteService>('artifactWriteService');
