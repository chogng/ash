import type { Event } from '../../../../../base/common/event.js';
import type { IDisposable } from '../../../../../base/common/lifecycle.js';
import type { ArtifactCanvasEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import type { CanvasPoint } from '../canvasGeometry.js';

/** The working copy owns one committed document. Its local version never replaces the artifact digest. */
export interface ICanvasDocument extends IDisposable {
	readonly version: string;
	readonly serialized: string;
	readonly canUndo: boolean;
	readonly canRedo: boolean;
	readonly onDidChange: Event<'edit' | 'replace'>;
	undo(base: string): void;
	redo(base: string): void;
}

export function freezeCanvasDocument(document: ICanvasDocument) {
	return { version: document.version, content: document.serialized } as const;
}

/** Comparison surface for the first editor and bound-tool operations. No host I/O or authorization. */
export interface ICanvasDocumentEngine extends ICanvasDocument {
	translate(base: string, id: string, worldDelta: CanvasPoint): void;
	apply(base: string, edits: readonly ArtifactCanvasEdit[]): void;
}
