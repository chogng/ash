import type { ArtifactCaller, ArtifactHostOperation, ArtifactHostResult, CreateArtifactOperation } from '../../../../platform/agentHost/common/appServerApi.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import type { ICommandService } from '../../../../platform/commands/common/commands.js';
import { localize } from '../../../../nls.js';
import { createServiceIdentifier, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IObservable } from '../../../../base/common/observable.js';

export interface ArtifactContent {
	readonly content: string;
	readonly format: string;
	readonly readOnly?: boolean;
	readonly version?: string;
	/** Tool reads can expose a compact view. Revisions and history always use the complete content. */
	inspect?(objectId?: string): string;
	page?(offset: number): Record<string, unknown>;
	commit(operation: Exclude<ArtifactHostOperation, { type: 'readBoundArtifact' | 'readBoundData' | 'createArtifact'; }>): Promise<{ content: string; version?: string; }>;
}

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
	recordBefore(content: string): Promise<void>;
	recordSaved(content: string): Promise<void>;
}

interface ArtifactDraftProvider {
	/** Keep any temporary working copy alive until the operation finishes. */
	withContent(accessor: ServicesAccessor, context: ArtifactEditContext, run: (content: ArtifactContent | undefined) => Promise<ArtifactHostResult>): Promise<ArtifactHostResult>;
	create(accessor: ServicesAccessor, content: CreateArtifactOperation['content'], title?: string, caller?: ArtifactCaller): Promise<{ resource: URI; discard(): Promise<void>; }>;
	open(commands: ICommandService, resource: URI, title: string): Promise<unknown>;
	share(accessor: ServicesAccessor, resource: URI, title: string, isCurrent: () => boolean): Promise<void>;
}

const drafts = new Map<ChatCreationKind, ArtifactDraftProvider>();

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
	readonly directory: string;
	readonly restoreCommand: string;
	readonly entryId: string;
	readonly paneClass: string;
	readonly exportFormat: { readonly name: string; readonly label: string; readonly extension: string; };
	read(file: Record<string, unknown>, snapshot?: unknown): unknown;
	/** Omit the snapshot to reuse the last committed one. Returning undefined uses the inline format. */
	prepare?(draft: ArtifactDraftModels[K]): { fields: object; snapshot?: string; committed?(): void; } | undefined;
	create(id: string, content: unknown, revision: string | undefined, save: (draft: ArtifactDraft, reason?: DraftSaveReason) => void, title?: string, createdAt?: number): ArtifactDraftModels[K];
}

const codecs = new Map<string, DraftCodec>();

export function registerDraftCodec<K extends DraftKind>(kind: K, codec: DraftCodec<K>): void {
	if (codecs.has(kind)) throw new Error(`Duplicate draft provider: ${kind}`);
	codecs.set(kind, codec);
}

export function draftCodec(kind: string): DraftCodec {
	const codec = codecs.get(kind);
	if (!codec) throw new Error(`Unknown draft type: ${kind}`);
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
	forKind(kind: DraftKind): DraftCatalog;
	create<K extends DraftKind>(kind: K, content?: ArtifactDraftModels[K]['content'], title?: string): Promise<ArtifactDraftModels[K]>;
	save(draft: ArtifactDraft): Promise<void>;
	resource(draft: ArtifactDraft): URI;
	rename(draft: ArtifactDraft, title: string): Promise<void>;
	delete(draft: ArtifactDraft): Promise<void>;
}
