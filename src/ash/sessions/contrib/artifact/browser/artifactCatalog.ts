import { RunOnceScheduler, TaskQueue } from '../../../../base/common/async.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../base/common/map.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { archivedArtifactsPrefix, archivedArtifactResources } from '../common/artifactStorage.js';
import { autorun, constObservable, observableFromEvent, observableValue, type IReader, type IObservable } from '../../../../base/common/observable.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { ArtifactIdentity } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { type IShareSource, type ShareTarget, shareCommand } from '../../share/browser/share.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { artifactUnavailable, type ArtifactDraftProvider } from '../common/artifactDraftService.js';
import type { URI } from '../../../../base/common/uri.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';

/** Catalog sources supply content and commands for the shared ArtifactCardWidget. */
export interface ArtifactCard {
	readonly shareSource?: ShareTarget;
	readonly export?: () => Promise<void>;
	readonly title: string;
	readonly kind: ChatCreationKind;
	readonly detail: string;
	/** The default frame shows the full preview. A page shows the top of a taller document. */
	readonly previewLayout?: 'frame' | 'page';
	/** Build a read-only cover only when the card is visible in the grid. */
	readonly createPreview?: (owner: Document, signal: AbortSignal) => Element | undefined | Promise<Element | undefined>;
	/** File-backed covers need a watch while the preview is cached. */
	readonly watchPreviewResource?: boolean;
	/** Only visible covers subscribe to edits that don't affect catalog metadata. */
	readonly previewVersion?: IObservable<string | number>;
	/** Ownership relative to the current user. Missing ownership stays unknown. */
	readonly owner?: 'you' | 'others';
	/** Persisted content resource; reading metadata must never materialize or save a document. */
	readonly resource?: URI;
	readonly createdAt?: number;
	readonly modifiedAt?: number;
	readonly workspaceKey?: string;
	readonly artifactResource?: string;
	/** A canvas editor uses a different URI from its preview manifest. */
	readonly editorResource?: URI;
	readonly rename?: (title: string) => Promise<void>;
	readonly duplicate?: (title: string) => Promise<void>;
	readonly delete?: () => Promise<void>;
	readonly folder?: string;
	readonly command: { readonly id: string; readonly args: readonly unknown[]; };
}

/** A public snapshot is an explicit capability independent of local export formats. */
export interface ArtifactCardOutput {
	readonly snapshot?: IShareSource;
	export(): Promise<void>;
}

type UseCardOutput = (output: ArtifactCardOutput) => Promise<void>;

/** Closed documents stay unloaded until the user requests a card action. */
export function documentCardActions(
	snapshotResource: URI | undefined, withOutput: (run: UseCardOutput) => Promise<void>,
): Pick<ArtifactCard, 'export' | 'shareSource'> {
	return {
		export: () => withOutput(output => output.export()),
		shareSource: snapshotResource && {
			resource: snapshotResource,
			withSource: run => withOutput(({ snapshot }) => {
				if (!snapshot || snapshot.resource.toString() !== snapshotResource.toString()) throw artifactUnavailable();
				return run(snapshot);
			}),
		},
	};
}

/** Keep the originating Chat binding and document alive through the entire command. */
export function draftCardActions(
	withOutput: (services: IInstantiationService, resource: URI, title: string, isCurrent: () => boolean, run: UseCardOutput) => Promise<void>,
): Pick<ArtifactDraftProvider, 'export' | 'share'> {
	return {
		export: (accessor, resource, title, isCurrent) =>
			withOutput(accessor.get(IInstantiationService), resource, title, isCurrent, output => output.export()),
		share(accessor, resource, title, isCurrent) {
			const services = accessor.get(IInstantiationService);
			return withOutput(services, resource, title, isCurrent, async ({ snapshot }) => {
				if (!snapshot || !isCurrent()) throw artifactUnavailable();
				await services.get(ICommandService).executeCommand(shareCommand.id, snapshot);
			});
		},
	};
}

export interface ArtifactCatalogSource {
	readonly ready?: Promise<unknown>;
	readonly cards: IObservable<readonly ArtifactCard[]>;
	readonly activeWorkspaceKey?: IObservable<string | undefined>;
	readonly isRestoring?: IObservable<boolean>;
	readonly error?: IObservable<string | undefined>;
}

type CreateCatalogSource = (accessor: ServicesAccessor, ids?: readonly string[]) => ArtifactCatalogSource;
const artifactCatalogSources: { create: CreateCatalogSource; type?: ArtifactIdentity['type']; }[] = [];

export function registerArtifactCatalogSource(create: CreateCatalogSource, type?: ArtifactIdentity['type']): void {
	artifactCatalogSources.push({ create, type });
}

/** Pins need only the requested identities. Standalone workspaces have no pin identity. */
export function createArtifactCatalogSources(instantiation: IInstantiationService, selection?: readonly ArtifactIdentity[]): readonly ArtifactCatalogSource[] {
	const storage = instantiation.get(IStorageService);
	const archived = observableFromEvent(storage, listener => storage.onDidChangeValue(event => {
		if (event.scope === StorageScope.WORKSPACE && event.key.startsWith(archivedArtifactsPrefix)) listener(undefined);
	}), () => archivedArtifactResources(storage));
	return catalogSources(instantiation, selection).map(source => ({
		...source,
		cards: source.cards.map((cards, reader) => {
			const hidden = archived.read(reader);
			return hidden.size ? cards.filter(card => !hidden.has((card.editorResource ?? card.resource)?.toString() ?? '')) : cards;
		}),
	}));
}

/** Session deletion also needs cards hidden by a previous archive. */
export async function resolveArtifactCards(instantiation: IInstantiationService, selection: readonly ArtifactIdentity[]): Promise<readonly ArtifactCard[]> {
	const sources = catalogSources(instantiation, selection);
	await Promise.all(sources.map(source => source.ready));
	return sources.flatMap(source => source.cards.get());
}

function catalogSources(instantiation: IInstantiationService, selection?: readonly ArtifactIdentity[]): readonly ArtifactCatalogSource[] {
	return artifactCatalogSources.flatMap(({ create, type }) => {
		const ids = selection?.filter(item => item.type === type).map(item => item.id);
		return ids?.length === 0 ? [] : [instantiation.invokeFunction(create, ids)];
	});
}

/** A pinned list follows pin order and only looks up its own entries. */
export function catalogEntries<T>(entries: ReadonlyMap<string, T>, ids?: readonly string[]): T[] {
	return ids ? ids.map(id => entries.get(id)).filter(entry => entry !== undefined) : [...entries.values()];
}

export function createLibraryArtifactCatalog(services: IInstantiationService): ArtifactCatalog {
	return services.createInstance(ArtifactCatalog, createArtifactCatalogSources(services));
}

export function artifactCardId(card: ArtifactCard): string {
	return card.resource?.toString() ?? card.workspaceKey ?? `${card.kind}:${card.title}`;
}

/** Read-only catalog projection. File metadata is cached, never written on opening or browsing. */
export class ArtifactCatalog extends Disposable {
	private readonly value = observableValue<readonly ArtifactCard[]>(this, []);
	public readonly cards = this.value;
	private readonly metadata = new Map<string, { modifiedAt: number | undefined; size: number | undefined; previewVersion: ArtifactCard['previewVersion']; }>();
	private readonly previews = new LRUCache<string, { version: string | number | undefined; template: Element; }>(32);
	private readonly watches = this._register(new DisposableMap<string>());
	private readonly previewQueue = new TaskQueue();
	private readonly stale = new Map<string, 'targeted' | 'broad'>();
	private generation = 0;
	private readonly refreshSoon = this._register(new RunOnceScheduler(() => this.refresh(), 0));

	constructor(
		readonly sources: readonly ArtifactCatalogSource[],
		@IFileService private readonly files: IFileService,
	) {
		super();
		this._register(toDisposable(() => {
			this.previews.clear();
			this.previewQueue.clearPending();
		}));
		this._register(autorun(reader => this.refresh(reader)));
		this._register(files.onDidChangeFiles(event => {
			let affected = false;
			for (const card of this.value.get()) {
				if (card.resource && event.affects(card.resource)) {
					// Keep the last known date while revalidating so notifications cannot reorder the grid twice.
					const key = card.resource.toString();
					if (event.resources || !this.stale.has(key)) this.stale.set(key, event.resources ? 'targeted' : 'broad');
					affected = true;
				}
			}
			if (affected) {
				this.generation++;
				this.refreshSoon.schedule();
			}
		}));
	}

	/** Serialize cache misses so several large Word packages never inflate together. */
	async getPreview(card: ArtifactCard, owner: Document, signal: AbortSignal): Promise<Element | undefined> {
		if (!card.createPreview || signal.aborted || this.isDisposed) return undefined;
		const key = artifactCardId(card);
		const version = card.previewVersion?.get();
		const canceled = () => signal.aborted || this.isDisposed || card.previewVersion?.get() !== version;
		const cached = () => {
			const entry = this.previews.get(key);
			return entry && entry.version === version ? owner.importNode(entry.template, true) : undefined;
		};
		return cached() ?? this.previewQueue.scheduleSkipIfCleared(async () => {
			if (canceled()) return undefined;
			const existing = cached();
			if (existing) return existing;
			const template = await card.createPreview?.(owner, signal);
			if (!template || canceled()) return undefined;
			if (card.watchPreviewResource && card.resource && !this.watches.has(key)) {
				try {
					this.watches.set(key, this.files.watch(card.resource));
				} catch {
					// A provider without watches can still supply a one-off preview.
					return template;
				}
			}
			this.previews.set(key, { version, template });
			this.releaseUnusedWatches();
			return owner.importNode(template, true);
		});
	}

	private releaseUnusedWatches(): void {
		for (const [key] of this.watches) {
			if (!this.previews.has(key)) this.watches.deleteAndDispose(key);
		}
	}

	private refresh(reader?: IReader): void {
		const generation = ++this.generation;
		const cards = this.sources.flatMap(source => source.cards.read(reader));
		const resources = new Map(cards.flatMap(card => card.resource ? [[card.resource.toString(), card.resource] as const] : []));
		const present = new Set(cards.map(artifactCardId));
		for (const key of this.previews.keys()) if (!present.has(key)) this.previews.delete(key);
		this.releaseUnusedWatches();
		for (const key of this.metadata.keys()) if (!resources.has(key)) this.metadata.delete(key);
		for (const key of this.stale.keys()) if (!resources.has(key)) this.stale.delete(key);
		const publish = () => {
			const next = cards.map(card => {
				const metadata = card.resource && this.metadata.get(card.resource.toString());
				return {
					...card, modifiedAt: metadata?.modifiedAt ?? card.modifiedAt,
					previewVersion: card.previewVersion ?? (card.createPreview ? metadata?.previewVersion : undefined),
				};
			});
			// Editor visibility and broad file notifications can refresh an otherwise unchanged catalog.
			if (!structuralEquals(this.value.get(), next)) this.value.set(next, undefined);
		};
		publish();
		const missing = [...resources].filter(([key]) => !this.metadata.has(key) || this.stale.has(key));
		if (!missing.length) return;
		void Promise.all(missing.map(async ([key, resource]) => {
			// A missing or inaccessible timestamp does not make the artifact itself unavailable.
			try {
				return [key, await this.files.stat(resource)] as const;
			} catch {
				return [key, undefined] as const;
			}
		})).then(results => {
			if (this.isDisposed || generation !== this.generation) return;
			for (const [key, stat] of results) {
				const previous = this.metadata.get(key);
				const modifiedAt = stat?.modifiedAtMillis;
				const size = stat?.sizeBytes;
				// Targeted writes can preserve timestamps. A broad refresh alone needn't discard every cover.
				const changed = this.stale.has(key) && (this.stale.get(key) === 'targeted' || modifiedAt === undefined
					|| previous?.modifiedAt !== modifiedAt || previous?.size !== size);
				this.metadata.set(key, { modifiedAt, size, previewVersion: changed ? constObservable(generation) : previous?.previewVersion });
				this.stale.delete(key);
			}
			publish();
		});
	}
}
