import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';

/** Document kinds retain their persisted workspace mode even when optional tools are absent. */
export const canvasModes = {
	slides: ArtifactWorkspaceId.Slides,
	design: ArtifactWorkspaceId.Design,
	whiteboard: ArtifactWorkspaceId.Whiteboard,
	motion: ArtifactWorkspaceId.Design,
} as const;

export type CanvasKind = keyof typeof canvasModes;
