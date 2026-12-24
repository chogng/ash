import type { ArtifactDataEdit, ArtifactInitialContent } from '../../../../../../.build/protocol/typescript/index.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IToolData } from '../../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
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
	execute(caller: { readonly sessionId: string; readonly threadId: string; readonly turnId?: string; }, operation: ArtifactToolOperation, signal: AbortSignal): Promise<unknown>;
}

export const IArtifactTools = createServiceIdentifier<IArtifactTools>('artifactTools');

const readArtifact = 'read_bound_artifact';
const editArtifact = {
	docs: 'edit_bound_document',
	sheet: 'edit_bound_sheet',
	data: 'edit_bound_data',
	slides: 'edit_bound_canvas',
	design: 'edit_bound_canvas',
	whiteboard: 'edit_bound_canvas',
	motion: 'edit_bound_canvas',
} satisfies Record<ChatCreationKind, string>;

const createArtifact = 'create_artifact';
const readData = 'read_bound_data';
const artifactTools = [createArtifact, readArtifact, readData, ...new Set(Object.values(editArtifact))];

// Native workspace tools retain the host's directory checks, command policy, sandbox and approvals.
const sourceTools = ['read_file', 'glob', 'grep', 'shell-command'];

/** Capture a positive ceiling for bound Turns and keep these tools out of ordinary Ash Chat Turns. */
export function artifactToolScope(kind: ChatCreationKind | undefined, pending: ChatCreationKind | undefined, includeSources: boolean, catalog: Iterable<Pick<IToolData, 'id' | 'source' | 'authority' | 'category' | 'exposure'>> = []): { readonly allowed?: readonly string[]; readonly disabled?: readonly string[]; } {
	const target = kind ?? pending;
	if (!target) return { disabled: artifactTools };
	const allowed = [target === 'data' ? readData : readArtifact, editArtifact[target]];
	if (!kind) allowed.unshift(createArtifact);
	if (includeSources) {
		allowed.push(...sourceTools);
		// Only the host can assign directoryRead. MCP read-only hints alone do not grant access.
		for (const tool of catalog) {
			if (tool.source === 'mcp' && tool.exposure === 'direct' && tool.category === 'read' && tool.authority === 'directoryRead') {
				allowed.push(tool.id);
			}
		}
	}
	return { allowed, disabled: ['tool_search'] };
}
