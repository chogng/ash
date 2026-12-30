import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import type { ChatCreationKind } from '../../../../services/sessions/common/session.js';
import './artifactKindPresentation.css';

export const creationIcons: Record<ChatCreationKind, Icon> = {
	docs: Lxicon.docsLarge,
	slides: Lxicon.slidesLarge,
	design: Lxicon.designLarge,
	sheet: Lxicon.sheetLarge,
	whiteboard: Lxicon.whiteboardLarge,
	data: Lxicon.dataLarge,
	motion: Lxicon.motionLarge,
};

export function getArtifactTitle(kind: ChatCreationKind | 'project'): string {
	switch (kind) {
		case 'project': return localize({ bundle: 'ash.sessions', key: 'sessions.projects.kind' }, 'Project');
		case 'docs': return localize('sessions.artifacts.docs', 'Docs');
		case 'slides': return localize('sessions.artifacts.slides.title', 'Slides');
		case 'design': return localize('sessions.artifacts.design.title', 'Design');
		case 'whiteboard': return localize('sessions.artifacts.whiteboard.title', 'Whiteboard');
		case 'sheet': return localize('sessions.artifacts.sheets', 'Sheets');
		case 'data': return localize('sessions.artifacts.data', 'Data');
		case 'motion': return localize('sessions.design.motionMode', 'Motion');
	}
}

export function getArtifactIcon(kind: ChatCreationKind | 'project'): Icon {
	return kind === 'project' ? Lxicon.code : creationIcons[kind];
}

export function appendArtifactIcon(kind: ChatCreationKind | 'project', container: HTMLElement): void {
	appendIcon(getArtifactIcon(kind), container).classList.add('ash-artifact-kind-icon');
}
