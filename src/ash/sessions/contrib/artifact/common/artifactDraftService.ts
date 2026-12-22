import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IObservable } from '../../../../base/common/observable.js';

/** Each draft provider declares its model alongside its file codec. */
export interface ArtifactDraftModels { }
export type DraftKind = keyof ArtifactDraftModels;
export type ArtifactDraft = ArtifactDraftModels[DraftKind];

export interface DraftCodec<K extends DraftKind = DraftKind> {
	readonly editorId: string;
	readonly directory: string;
	readonly restoreCommand: string;
	readonly entryId: string;
	readonly paneClass: string;
	read(file: Record<string, unknown>): unknown;
	create(id: string, content: unknown, revision: string | undefined, save: (draft: ArtifactDraft) => void, title?: string, createdAt?: number): ArtifactDraftModels[K];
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
	readonly ready: Promise<void>;
}

export interface IArtifactDraftService {
	forKind(kind: DraftKind): DraftCatalog;
	create<K extends DraftKind>(kind: K, content?: ArtifactDraftModels[K]['content'], title?: string): Promise<ArtifactDraftModels[K]>;
	save(draft: ArtifactDraft): Promise<void>;
	resource(draft: ArtifactDraft): URI;
	rename(draft: ArtifactDraft, title: string): Promise<void>;
	delete(draft: ArtifactDraft): Promise<void>;
}
