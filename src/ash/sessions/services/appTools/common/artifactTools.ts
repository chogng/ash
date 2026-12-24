import type { ArtifactDataEdit, ArtifactInitialContent } from '../../../../../../.build/protocol/typescript/index.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { ArtifactIntent } from '../../../../platform/agentHost/common/agent.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';

export type { ArtifactDataEdit, ArtifactDataQuery, ArtifactDataWidget, ArtifactDataFilter, ArtifactInitialContent } from '../../../../../../.build/protocol/typescript/index.js';

export type ArtifactDocumentEdit =
	| { readonly type: 'append'; readonly text: string; }
	| { readonly type: 'replace'; readonly old: string; readonly text: string; };

export type ArtifactSheetEdit =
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

export type CreateArtifactOperation = { readonly type: 'createArtifact'; readonly kind: ChatCreationKind; readonly title: string; readonly content: ArtifactInitialContent; };

export type ArtifactToolOperation =
	| CreateArtifactOperation
	| { readonly type: 'readBoundArtifact'; }
	| { readonly type: 'readBoundData'; readonly offset: number; }
	| { readonly type: 'editBoundData'; readonly revision: string; readonly edits: readonly ArtifactDataEdit[]; }
	| { readonly type: 'editBoundDocument'; readonly revision: string; readonly edits: readonly ArtifactDocumentEdit[]; }
	| { readonly type: 'editBoundSheet'; readonly revision: string; readonly edits: readonly ArtifactSheetEdit[]; }
	| { readonly type: 'editBoundCanvas'; readonly revision: string; readonly edits: readonly ArtifactCanvasEdit[]; };

export interface IArtifactTools {
	execute(caller: { readonly sessionId: string; readonly threadId: string; readonly turnId: string; readonly artifact: Exclude<ArtifactIntent, { type: 'external'; }>; }, operation: ArtifactToolOperation, signal: AbortSignal): Promise<unknown>;
}

export const IArtifactTools = createServiceIdentifier<IArtifactTools>('artifactTools');
