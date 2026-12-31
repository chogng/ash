import type { URI } from '../../../../base/common/uri.js';
import { isUUID } from '../../../../base/common/uuid.js';

export enum CanvasWorkspaceId {
	Design = 'design',
	Motion = 'motion',
	Whiteboard = 'whiteboard',
	Slides = 'slides',
}

/** The persisted layout must be readable before any workspace is registered, including in workers. */
export function isPagedCanvasMode(mode: unknown): boolean {
	return mode === CanvasWorkspaceId.Slides;
}

export enum CanvasTool {
	Select = 'select',
	Hand = 'hand',
	Rectangle = 'rectangle',
	Ellipse = 'ellipse',
	Pen = 'pen',
	Text = 'text',
}

export enum CanvasEditorMode {
	Draw = 'draw',
	Design = 'design',
	Motion = 'motion',
	Scene = 'scene',
	Code = 'code',
}

/** Document kinds retain their persisted workspace mode even when optional tools are absent. */
export const canvasModes = {
	slides: CanvasWorkspaceId.Slides,
	design: CanvasWorkspaceId.Design,
	whiteboard: CanvasWorkspaceId.Whiteboard,
	motion: CanvasWorkspaceId.Motion,
} as const;

export type CanvasKind = keyof typeof canvasModes;
export const canvasKinds = Object.keys(canvasModes) as readonly CanvasKind[];

/** Retired standalone resources keep their own URI and autosave pointer when opened in Design. */
export const legacySitesResource = 'sites';

type CanvasResource = { kind: CanvasKind; id: string; } | { mode: CanvasWorkspaceId | typeof legacySitesResource; };

// A retained workspace can switch documents without changing its working copy URI.
export function canvasDocumentResource(resource: URI, documentId: string): URI {
	return resource.with({ fragment: documentId });
}

export function parseCanvasResource(resource: URI): CanvasResource | undefined {
	if (resource.scheme !== 'ash-artifacts' || resource.authority || resource.query || resource.fragment) return undefined;
	const [root, kind, id, ...rest] = resource.path.split('/');
	if (root || !kind || rest.length) return undefined;
	if (id === undefined) {
		const mode = kind === legacySitesResource ? legacySitesResource : Object.values(CanvasWorkspaceId).find(mode => mode === kind);
		return mode && { mode };
	}
	return Object.hasOwn(canvasModes, kind) && isUUID(id) ? { kind: kind as CanvasKind, id } : undefined;
}
