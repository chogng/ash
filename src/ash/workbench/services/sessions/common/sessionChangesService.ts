import type { URI } from '../../../../base/common/uri.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { IMultiDiffEditorOptions } from '../../../../editor/common/multiDiffEditor.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { EditorOpenTarget } from '../../editor/common/editorService.js';
import type { IEditorGroup } from '../../editor/common/editorGroupsService.js';
import type { TurnChangeSetSummary } from '../../../../platform/agentHost/common/agentTurnChanges.js';
import type { ISessionChangeset, ISessionFileChange } from './session.js';

export interface ISessionChangesEditorOptions extends IMultiDiffEditorOptions {
	readonly changesetSelection?:
	| {
		readonly kind: 'id';
		readonly id: string | undefined;
		readonly repositoryId?: string;
		/** An optional path within the selected repository and its conversation checkpoint. */
		readonly path?: string;
		readonly revision?: string;
	}
	| { readonly kind: 'turn'; readonly turnId: string; }
	| { readonly kind: 'transient'; readonly changeset: ISessionChangeset; };
}

export interface SessionCommitCandidate {
	readonly path: string;
	readonly summary: TurnChangeSetSummary;
	readonly turnNumber: number;
}

/** Owns Changes editor identity, opening preferences and reconstructable tab decoration. */
export interface ISessionChangesService {
	readonly _serviceBrand: undefined;
	getChangesEditorResource(sessionResource: URI): URI;
	getSessionResource(editorResource: URI): URI | undefined;
	openChangesEditor(sessionResource: URI, options?: ISessionChangesEditorOptions, group?: EditorOpenTarget): Promise<IEditorGroup | undefined>;
	resolveChangeset(sessionResource: URI, id: string): Promise<ISessionChangeset>;
	resolveCommitCandidates(sessionResource: URI, visibleFiles: readonly URI[], signal?: AbortSignal): Promise<readonly SessionCommitCandidate[]>;
	previewCommit(sessionResource: URI, candidates: readonly SessionCommitCandidate[], token: CancellationToken): Promise<void>;
	previewSelectedFiles(sessionResource: URI, token: CancellationToken, files: readonly ISessionFileChange[]): Promise<void>;
	setChangesCount(editorResource: URI, count: number | undefined): void;
}

export const ISessionChangesService = createServiceIdentifier<ISessionChangesService>('sessionChangesService');
