import { localize } from '../../../../nls.js';
import type { CanvasPageLayout } from '../../canvasEditor/browser/rendering/canvasHtmlRenderer.js';
import { canvasObjectLink, isCanvasLinkFrame, relativePages } from '../../canvasEditor/common/model/canvasInteractions.js';

export const slidesPages: CanvasPageLayout = {
	objectLink: shape => canvasObjectLink(shape)?.href,
	relativeLinks: relativePages,
	isPage: isCanvasLinkFrame,
	description: count => localize('sessions.share.slides', 'Slides ({0}) · Speaker notes excluded', count),
	page: (_frame, index) => ({
		label: localize('sessions.artifacts.slides.number', 'Slide {0}', index + 1),
		slug: 'slide-' + (index + 1),
	}),
	navigation(current, target, count, label) {
		if (target === current) return { text: `${current + 1} / ${count}` };
		if (Math.abs(current - target) !== 1) return undefined;
		return { text: label, rel: target < current ? 'prev' : 'next' };
	},
};
