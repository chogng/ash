import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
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

export function artifactPropertiesContainerId(kind: ChatCreationKind): string {
	return `workbench.sessions.auxiliaryBar.${kind}Properties`;
}
