import type { ArtifactCaller, ArtifactHostOperation, ArtifactHostResult, ArtifactSheetPage, ArtifactSheetRead, CreateArtifactOperation } from '../../../../platform/agentHost/common/appServerApi.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import type { ICommandService } from '../../../../platform/commands/common/commands.js';
import { localize } from '../../../../nls.js';
import { createServiceIdentifier, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IObservable } from '../../../../base/common/observable.js';

/** A paged model can identify its complete revision without serializing every cell. */
export type ArtifactSnapshot = { readonly content: string; readonly version?: string; }
	| { readonly content?: never; readonly version: string; };

export type ArtifactContent = ArtifactSnapshot & {
	readonly format: string;
	readonly readOnly?: boolean;
	/** Tool reads can expose a compact view. History always uses the complete content. */
	inspect?(objectId?: string): string;
	page?(offset: number): Record<string, unknown>;
	sheetPage?(request: ArtifactSheetRead, revision: string): { content: string; sheet: ArtifactSheetPage; };
	commit(operation: Exclude<ArtifactHostOperation, { type: 'readBoundArtifact' | 'readBoundData' | 'createArtifact'; }>): Promise<ArtifactSnapshot>;
};

export function mismatchedEdit(): Error {
	return new Error(localize('sessions.artifacts.mismatchedToolEdit', 'This edit does not match the bound artifact type.'));
}

export function revisionConflict(): Error {
	return new Error(localize('sessions.artifacts.toolRevisionConflict', 'The bound artifact changed. Read it again before saving.'));
}

export function artifactUnavailable(): Error {
	return new Error(localize('sessions.artifacts.linkUnavailable', 'This artifact is unavailable.'));
}

export interface ArtifactEditContext {
	readonly caller?: ArtifactCaller;
	readonly resource: URI;
	readonly signal: AbortSignal;
	readonly createdThisTurn: boolean;
	/** Captures the saved baseline for a handoff independently of the model's content revision. */
	recordFileRevision?(revision: string): void;
	recordBefore(content: string): Promise<void>;
	recordSaved(content: string): Promise<void>;
}

export interface ArtifactDraftProvider {
	readonly codec?: DraftCodec;
	/** A restored draft may have a different URI from the managed file. Recheck after ready. */
	chatTarget?(accessor: ServicesAccessor, id: string): { resource: URI; } | { ready: Promise<void>; } | undefined;
	/** Keep any temporary working copy alive until the operation finishes. */
	withContent(accessor: ServicesAccessor, context: ArtifactEditContext, run: (content: ArtifactContent | undefined) => Promise<ArtifactHostResult>): Promise<ArtifactHostResult>;
	create(accessor: ServicesAccessor, content: CreateArtifactOperation['content'], title?: string, caller?: ArtifactCaller): Promise<{ resource: URI; discard(): Promise<void>; }>;
	open(commands: ICommandService, resource: URI, title: string, source?: 'chat'): Promise<unknown>;
	export(accessor: ServicesAccessor, resource: URI, title: string, isCurrent: () => boolean): Promise<void>;
	share(accessor: ServicesAccessor, resource: URI, title: string, isCurrent: () => boolean): Promise<void>;
}

const drafts = new Map<ChatCreationKind, ArtifactDraftProvider>();

export function draftChatTarget(accessor: ServicesAccessor, kind: ChatCreationKind, id: string) {
	return drafts.get(kind)?.chatTarget?.(accessor, id);
}

export function registerArtifactDraftProvider(kind: ChatCreationKind, provider: ArtifactDraftProvider): void {
	if (drafts.has(kind)) throw new Error(`Duplicate artifact draft provider: ${kind}`);
	drafts.set(kind, provider);
}

export function artifactDraftProvider(kind: ChatCreationKind): ArtifactDraftProvider {
	const provider = drafts.get(kind);
	if (!provider) throw new TypeError(localize('sessions.artifacts.invalidMode', 'Invalid Artifacts document mode.'));
	return provider;
}

/** Each draft provider declares its model alongside its file codec. */
export interface ArtifactDraftModels { }
export type DraftKind = keyof ArtifactDraftModels;
export type ArtifactDraft = ArtifactDraftModels[DraftKind];
/** A completed action changes the model. Finishing typing only expedites an outstanding save. */
export type DraftSaveReason = 'commit' | 'flush';

export interface DraftCodec<K extends DraftKind = DraftKind> {
	readonly editorId: string;
	readonly restoreCommand: string;
	readonly entryId: string;
	readonly paneClass: string;
	readonly exportFormat: { readonly name: string; readonly label: string; readonly extension: string; };
	read(file: Record<string, unknown>, snapshot?: unknown): unknown;
	/** Omit the snapshot to reuse the last committed one. Returning undefined uses the inline format. */
	prepare?(draft: ArtifactDraftModels[K]): { fields: object; snapshot?: string; committed?(): void; } | undefined;
	create(id: string, content: unknown, revision: string | undefined, save: (draft: ArtifactDraft, reason?: DraftSaveReason) => void, title?: string, createdAt?: number): ArtifactDraftModels[K];
}

export function draftCodec(kind: DraftKind): DraftCodec {
	const codec = artifactDraftProvider(kind).codec;
	if (!codec) throw new Error(`Missing draft codec: ${kind}`);
	return codec;
}

export const IArtifactDraftService = createServiceIdentifier<IArtifactDraftService>('artifactDraftService');

export interface DraftCatalog {
	readonly drafts: IObservable<ReadonlyMap<string, ArtifactDraft>>;
	readonly isRestoring: IObservable<boolean>;
	/** Enumerate the entire library on demand. */
	readonly ready: Promise<void>;
	/** Open a known draft without loading unrelated workbooks. */
	resolve(target: string | URI): Promise<ArtifactDraft | undefined>;
}

export interface IArtifactDraftService {
	readonly _serviceBrand: undefined;
	forKind(kind: DraftKind): DraftCatalog;
	create<K extends DraftKind>(kind: K, content?: ArtifactDraftModels[K]['content'], title?: string): Promise<ArtifactDraftModels[K]>;
	save(draft: ArtifactDraft): Promise<void>;
	resource(draft: ArtifactDraft): URI;
	rename(draft: ArtifactDraft, title: string): Promise<void>;
	delete(draft: ArtifactDraft): Promise<void>;
}
