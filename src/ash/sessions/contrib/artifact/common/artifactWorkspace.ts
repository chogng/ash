import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { localize } from '../../../../nls.js';
import type { IAgentWindowEntry } from '../../../services/agentWindow/common/agentWindowService.js';

export const handoffArtifactToCodeCommand = 'sessions.artifacts.handoffToCode';
export const openLinkedArtifactCommand = 'sessions.artifacts.openLinked';
export const openArtifactCommands = { canvas: 'sessions.artifacts.openCanvasArtifact', sheet: 'sessions.artifacts.openSheets', data: 'sessions.artifacts.openData', docs: 'sessions.artifacts.openDocument' } as const;
export const artifactNameMaxLength = 200;

export function isArtifactName(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= artifactNameMaxLength && value === value.trim() && !/[\r\n\u0000]/u.test(value);
}

export const artifactDetailEntry = {
	agentWindowMode: 'chat',
	activityContext: 'sessions.activity.artifactsSelected',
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
	Prototype = 'prototype',
}

export type ArtifactPropertiesKind = ChatCreationKind | ArtifactWorkspaceId;

export function artifactPropertiesContainerId(kind: ArtifactPropertiesKind): string {
	return `workbench.sessions.auxiliaryBar.${kind}Properties`;
}

export function getArtifactWorkspaceTitle(mode: ArtifactWorkspaceId): string {
	switch (mode) {
		case ArtifactWorkspaceId.Design: return localize('sessions.artifacts.design.title', 'Design');
		case ArtifactWorkspaceId.Whiteboard: return localize('sessions.artifacts.whiteboard.title', 'Whiteboard');
		case ArtifactWorkspaceId.Slides: return localize('sessions.artifacts.slides.title', 'Slides');
		case ArtifactWorkspaceId.Brand: return localize('sessions.artifacts.brand.title', 'Brand');
		case ArtifactWorkspaceId.Sites: return localize('sessions.artifacts.sites.title', 'Sites');
		case ArtifactWorkspaceId.Prototype: return localize('sessions.artifacts.prototype.title', 'Prototype');
	}
}
