import type { ArtifactCaller, ArtifactHostOperation, ArtifactHostResult } from '../../../../platform/agentHost/common/appServerApi.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export interface IArtifactHost {
	searchSlideAssets?(caller: ArtifactCaller, query: string, offset: number, signal: AbortSignal): Promise<unknown>;
	execute(caller: ArtifactCaller, operation: ArtifactHostOperation, signal: AbortSignal): Promise<ArtifactHostResult>;
}

export const IArtifactHost = createServiceIdentifier<IArtifactHost>('artifactHost');
