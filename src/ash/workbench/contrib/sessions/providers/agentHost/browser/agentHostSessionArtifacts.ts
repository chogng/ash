import { SessionArtifactType, type ISessionArtifact } from '../../../../../../platform/agentHost/common/sessionArtifacts.js';
import type { ArtifactResource } from '../../../../../../platform/artifactCatalog/common/artifactCatalog.js';

/** Adapts published references without retaining document content or another catalog. */
export function agentHostSessionArtifacts(files: readonly ArtifactResource[]): readonly ISessionArtifact[] {
	return files.map(file => ({
		id: file.id,
		chat: file.source.threadId,
		itemId: file.source.itemId,
		type: SessionArtifactType.File,
		label: file.title,
		isArtifact: true,
		uri: file.resource.toString(),
	}));
}
