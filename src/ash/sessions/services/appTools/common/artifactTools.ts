import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';

export type ArtifactDocumentEdit =
	| { readonly type: 'provider'; readonly name: string; readonly input: string; }
	| { readonly type: 'append'; readonly text: string; }
	| { readonly type: 'replace'; readonly old: string; readonly text: string; };

export type ArtifactTableEdit =
	| { readonly type: 'cells'; readonly row: number; readonly column: number; readonly rows: readonly (readonly string[])[]; }
	| { readonly type: 'deleteRows'; readonly row: number; readonly count: number; }
	| { readonly type: 'deleteColumns'; readonly column: number; readonly count: number; };

interface CanvasBounds { readonly x: number; readonly y: number; readonly width: number; readonly height: number; }
type CanvasShape = { readonly bounds: CanvasBounds; readonly fill: string; } & (
	{ readonly kind: 'rectangle' | 'ellipse'; }
	| { readonly kind: 'frame'; readonly clip: boolean; }
	| { readonly kind: 'text'; readonly text: string; readonly font: number; }
);

type CanvasFields = { readonly [K in keyof CanvasBounds]?: number | null; } & {
	readonly rotation?: number | null;
	readonly fill?: string | null;
	readonly text?: string | null;
	readonly font?: number | null;
};

interface CanvasKeyframe {
	readonly offset: number;
	readonly x: number;
	readonly y: number;
	readonly rotation: number;
	readonly opacity: number;
}

export type ArtifactCanvasEdit =
	| { readonly type: 'add'; readonly id: string; readonly parent?: string | null; readonly shape: CanvasShape; }
	| { readonly type: 'update'; readonly id: string; readonly fields: CanvasFields; }
	| { readonly type: 'remove'; readonly id: string; }
	| { readonly type: 'motion'; readonly id: string; readonly duration?: number | null; readonly repeat?: boolean | null; readonly keyframes?: readonly CanvasKeyframe[] | null; }
	| { readonly type: 'clearMotion'; readonly id: string; };

export type ArtifactToolOperation =
	| { readonly type: 'readBoundArtifact'; }
	| { readonly type: 'editBoundDocument'; readonly revision: string; readonly edits: readonly ArtifactDocumentEdit[]; }
	| { readonly type: 'editBoundTable'; readonly revision: string; readonly edits: readonly ArtifactTableEdit[]; }
	| { readonly type: 'editBoundCanvas'; readonly revision: string; readonly edits: readonly ArtifactCanvasEdit[]; };

export interface IArtifactTools {
	execute(caller: { readonly sessionId: string; readonly threadId: string; }, operation: ArtifactToolOperation, signal: AbortSignal): Promise<unknown>;
}

export const IArtifactTools = createServiceIdentifier<IArtifactTools>('artifactTools');

const readArtifact = 'read_bound_artifact';
const editArtifact = {
	docs: 'edit_bound_document',
	sheet: 'edit_bound_table',
	data: 'edit_bound_table',
	slides: 'edit_bound_canvas',
	design: 'edit_bound_canvas',
	whiteboard: 'edit_bound_canvas',
	motion: 'edit_bound_canvas',
} satisfies Record<ChatCreationKind, string>;

const artifactTools = [readArtifact, ...new Set(Object.values(editArtifact))];

/** Capture a positive ceiling for bound Turns and keep these tools out of ordinary Ash Chat Turns. */
export function artifactToolScope(kind: ChatCreationKind | undefined): { readonly allowed?: readonly string[]; readonly disabled?: readonly string[]; } {
	return kind ? { allowed: [readArtifact, editArtifact[kind]], disabled: ['tool_search'] } : { disabled: artifactTools };
}
