import { localize } from '../../../../../nls.js';

export function getArtifactWorkspaceTitle(mode: 'design' | 'whiteboard' | 'slides' | 'brand'): string {
	switch (mode) {
		case 'design': return localize('sessions.artifacts.design.title', 'Design');
		case 'whiteboard': return localize('sessions.artifacts.whiteboard.title', 'Whiteboard');
		case 'slides': return localize('sessions.artifacts.slides.title', 'Slides');
		case 'brand': return localize('sessions.artifacts.brand.title', 'Brand');
	}
}
