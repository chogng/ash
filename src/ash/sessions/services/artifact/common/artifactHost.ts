import type { ArtifactCaller, ArtifactHostOperation, ArtifactHostResult, DesignSystemOperation } from '../../../../platform/agentHost/common/appServerApi.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export const IDesignSystemTools = createServiceIdentifier<IDesignSystemTools>('designSystemTools');
export interface IDesignSystemTools {
	readonly _serviceBrand: undefined;
	execute(caller: ArtifactCaller, operation: DesignSystemOperation, signal: AbortSignal): Promise<unknown>;
}

export interface IArtifactHost {
	readonly _serviceBrand: undefined;
	designSystems?(caller: ArtifactCaller, operation: DesignSystemOperation, signal: AbortSignal): Promise<unknown>;
	searchArtifactAssets?(caller: ArtifactCaller, query: string, offset: number, signal: AbortSignal): Promise<unknown>;
	execute(caller: ArtifactCaller, operation: ArtifactHostOperation, signal: AbortSignal, recordFileRevision?: (revision: string) => void): Promise<ArtifactHostResult>;
}

export const IArtifactHost = createServiceIdentifier<IArtifactHost>('artifactHost');
