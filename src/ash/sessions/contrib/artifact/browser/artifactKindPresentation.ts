import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { ArtifactWorkspaceId, getArtifactWorkspaceTitle } from '../common/artifactWorkspace.js';
import './artifactKindPresentation.css';

// At 40px the Agent Window font selects the creation artwork for these glyphs.
export const creationIcons: Record<ChatCreationKind, Icon> = {
	docs: Lxicon.file,
	slides: Lxicon.slides,
	design: Lxicon.design,
	sheet: Lxicon.sheets,
	whiteboard: Lxicon.whiteboard,
	data: Lxicon.database,
	motion: Lxicon.motion,
};

export function getArtifactTitle(kind: ChatCreationKind | 'project'): string {
	switch (kind) {
		case 'project': return localize({ bundle: 'ash.sessions', key: 'sessions.projects.kind' }, 'Project');
		case 'docs': return localize('sessions.artifacts.docs', 'Docs');
		case 'slides': return getArtifactWorkspaceTitle(ArtifactWorkspaceId.Slides);
		case 'design': return getArtifactWorkspaceTitle(ArtifactWorkspaceId.Design);
		case 'sheet': return localize('sessions.artifacts.sheet', 'Sheet');
		case 'whiteboard': return getArtifactWorkspaceTitle(ArtifactWorkspaceId.Whiteboard);
		case 'data': return localize('sessions.artifacts.data', 'Data');
		case 'motion': return localize('sessions.design.motionMode', 'Motion');
	}
}

export function appendArtifactIcon(kind: ChatCreationKind | 'project', container: HTMLElement): void {
	appendIcon(kind === 'project' ? Lxicon.code : creationIcons[kind], container).classList.add('ash-artifact-kind-icon');
}
