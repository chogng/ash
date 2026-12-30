import { isUUID } from '../../../../../base/common/uuid.js';
import { isArtifactWebLink } from '../../../artifact/common/artifactWebLink.js';
import type { CanvasShape } from './canvasDocument.js';
import type { InteractionStep } from './canvasInteractions.js';

export const relativePages = ['next', 'previous', 'first', 'last'] as const;
export type RelativePage = typeof relativePages[number];

export function isRelativePage(value: unknown): value is RelativePage {
	return relativePages.some(page => page === value);
}

export function frameHref(id: string): string { return '#frame-' + id; }
export function relativePageHref(page: RelativePage): string { return '#slide-' + page; }

export function frameIdFromHref(href: string): string | undefined {
	return href.startsWith('#frame-') && isUUID(href.slice(7)) ? href.slice(7) : undefined;
}

function relativePageFromHref(href: string): RelativePage | undefined {
	const page = href.startsWith('#slide-') && href.slice(7);
	return isRelativePage(page) ? page : undefined;
}

/** Text runs store a local fragment. Object links use native prototype actions. */
export function canvasLinkAction(href: string): Pick<InteractionStep, 'action' | 'destination' | 'relative' | 'url'> | undefined {
	if (isArtifactWebLink(href)) return { action: 'url', url: href };
	const destination = frameIdFromHref(href);
	if (destination) return { action: 'navigate', destination };
	const relative = relativePageFromHref(href);
	if (relative) return { action: 'navigate', relative };
	return undefined;
}

export function canvasLinkHref(step: InteractionStep): string | undefined {
	if (step.action === 'url' && isArtifactWebLink(step.url)) return step.url;
	if (step.action !== 'navigate') return undefined;
	if (step.destination) return frameHref(step.destination);
	if (step.relative) return relativePageHref(step.relative);
	return undefined;
}

export function canvasLinkFrames(shapes: readonly CanvasShape[]) {
	return shapes.filter((shape): shape is Extract<CanvasShape, { kind: 'frame'; }> =>
		shape.kind === 'frame' && !shape.component && shape.visible !== false && shape.opacity !== 0);
}

/** Relative references are resolved against the current visible order at activation or export. */
export function resolveCanvasPage<T extends { readonly id: string; }>(frames: readonly T[], source: string | undefined, href: string): T | undefined {
	const id = frameIdFromHref(href);
	if (id) return frames.find(frame => frame.id === id);
	const relative = relativePageFromHref(href);
	if (!relative) return undefined;
	const index = frames.findIndex(frame => frame.id === source);
	if (index < 0) return undefined;
	switch (relative) {
		case 'next': return frames[index + 1];
		case 'previous': return frames[index - 1];
		case 'first': return frames[0];
		case 'last': return frames.at(-1);
	}
}
