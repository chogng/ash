import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
export { getArtifactWorkspaceTitle } from '../../../../workbench/contrib/sessions/common/artifact/artifactWorkspaceTitle.js';
import { libraryActivityContext } from '../../library/common/library.js';
import type { IAgentWindowEntry } from '../../../../workbench/services/sessions/common/agentWindowService.js';

export const handoffArtifactToCodeCommand = 'sessions.artifacts.handoffToCode';
export const openLinkedArtifactCommand = 'sessions.artifacts.openLinked';
export const openArtifactCommands = { canvas: 'sessions.artifacts.openCanvasArtifact', sheet: 'sessions.artifacts.openSheets', data: 'sessions.artifacts.openData', docs: 'sessions.artifacts.openDocument' } as const;
export const artifactNameMaxLength = 200;

export function isArtifactName(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= artifactNameMaxLength && value === value.trim() && !/[\r\n\u0000]/u.test(value);
}

export const artifactDetailEntry = {
	agentWindowMode: 'chat',
	activityContext: libraryActivityContext,
	content: 'editor',
	sessionsVisibility: 'visible',
	editorTool: 'artifacts',
	showDetailsByDefault: false,
	focus: 'editor',
} as const satisfies Partial<IAgentWindowEntry>;

export enum ArtifactWorkspaceId {
	Design = 'design',
	Whiteboard = 'whiteboard',
	Slides = 'slides',
	Brand = 'brand',
	Sites = 'sites',
}

export type ArtifactPropertiesKind = ChatCreationKind | ArtifactWorkspaceId;

export function artifactPropertiesContainerId(kind: ArtifactPropertiesKind): string {
	return `workbench.sessions.auxiliaryBar.${kind}Properties`;
}
