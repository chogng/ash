import { localize } from '../../../../../nls.js';

export function getArtifactWorkspaceTitle(mode: 'design' | 'whiteboard' | 'slides' | 'brand' | 'sites' | 'prototype'): string {
	switch (mode) {
		case 'design': return localize('sessions.artifacts.design.title', 'Design');
		case 'whiteboard': return localize('sessions.artifacts.whiteboard.title', 'Whiteboard');
		case 'slides': return localize('sessions.artifacts.slides.title', 'Slides');
		case 'brand': return localize('sessions.artifacts.brand.title', 'Brand');
		case 'sites': return localize('sessions.artifacts.sites.title', 'Sites');
		case 'prototype': return localize('sessions.artifacts.prototype.title', 'Prototype');
	}
}
