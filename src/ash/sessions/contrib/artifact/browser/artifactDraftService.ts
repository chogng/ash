import { registerUntitledArtifact, resolveUntitledArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { updateCreatedArtifactTitle } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { basename, dirname, extUri } from '../../../../base/common/resources.js';
import { ArtifactVersionHistory, invalidVersion, versionConflict, type ArtifactVersionTarget } from './artifactVersionHistory.js';
import { artifactDraftHome } from '../common/artifactStorage.js';
import { artifactUnavailable, revisionConflict, type ArtifactEditContext, draftCodec, IArtifactDraftService, type ArtifactDraft, type ArtifactDraftModels, type DraftCatalog, type DraftKind, type DraftSaveReason } from '../common/artifactDraftService.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { FileKind, FileNotFoundError, IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { isArtifactName } from '../common/artifactWorkspace.js';

function draftRevisionCheck(catalog: DraftCatalog, draft: ArtifactDraft, conflict: () => Error, signal?: AbortSignal) {
	const version = draft.version.get();
	return () => {
		signal?.throwIfAborted();
		if (catalog.drafts.get().get(draft.id) !== draft || draft.version.get() !== version) throw conflict();
	};
}

/** A restore applies only to the live instance and revision captured when the dialog opened. */
export function draftVersions<T>(
	store: IArtifactDraftService, draft: ArtifactDraft & { readonly content: T; restore(value: T): void; },
	isContent: (value: unknown) => value is T, lines: (value: T) => string[],
): ArtifactVersionTarget {
	function parse(content: string): T {
		const value: unknown = JSON.parse(content);
		if (!isContent(value)) throw invalidVersion();
		return value;
	}
	return {
		resource: store.resource(draft),
		lines: content => lines(parse(content)),
		capture() {
			const check = draftRevisionCheck(store.forKind(draft.kind), draft, versionConflict);
			return {
				content: JSON.stringify(draft.content), check, save: () => store.save(draft),
				async restore(content) {
					const value = parse(content);
					check();
					draft.restore(value);
					await store.save(draft);
				},
			};
		},
	};
}

export function versionRows(rows: readonly (readonly string[])[]): string[] {
	return rows.map(row => row.map(cell => JSON.stringify(cell)).join('  |  '));
}

export async function resolveDraftForEdit<K extends DraftKind>(
	store: IArtifactDraftService, kind: K, context: ArtifactEditContext,
	read: (book: ArtifactDraftModels[K]) => { content?: unknown; version: string; },
) {
	const catalog = store.forKind(kind);
	const draft = await catalog.resolve(context.resource);
	if (!draft || draft.kind !== kind) throw artifactUnavailable();
	const book = draft as ArtifactDraftModels[K];
	const check = draftRevisionCheck(catalog, book, revisionConflict, context.signal);
	const capture = () => {
		const { content, version } = read(book);
		const snapshot = content === undefined ? { version } : { content: JSON.stringify(content), version };
		// Materialize the complete workbook only when recording an edit.
		const archive = () => {
			const full = book.content;
			return full === content && snapshot.content !== undefined ? snapshot.content : JSON.stringify(full);
		};
		return { snapshot, archive };
	};
	const before = capture();
	return {
		book, check, snapshot: before.snapshot,
		async save(apply: () => void) {
			check();
			await context.recordBefore(before.archive());
			check();
			apply();
			const saved = capture();
			const archived = saved.archive();
			await store.save(book);
			await context.recordSaved(archived);
			return saved.snapshot;
		},
	};
}

export class ArtifactDraftService extends Disposable implements IArtifactDraftService {
	declare readonly _serviceBrand: undefined;
	private readonly stores = new Map<DraftKind, DraftStore>();

	constructor(@IInstantiationService private readonly instantiation: IInstantiationService) { super(); }

	public forKind(kind: DraftKind): DraftStore {
		let store = this.stores.get(kind);
		if (!store) {
			store = this._register(this.instantiation.createInstance(DraftStore, kind));
			this.stores.set(kind, store);
		}
		return store;
	}

	public create<K extends DraftKind>(kind: K, content?: ArtifactDraftModels[K]['content'], title?: string): Promise<ArtifactDraftModels[K]>;
	public create(kind: DraftKind, content?: ArtifactDraft['content'], title?: string): Promise<ArtifactDraft> {
		return this.forKind(kind).create(content, title);
	}

	public resource(draft: ArtifactDraft): URI { return this.forKind(draft.kind).resource(draft); }
	public save(draft: ArtifactDraft): Promise<void> { return this.forKind(draft.kind).save(draft); }
	public rename(draft: ArtifactDraft, title: string): Promise<void> { return this.forKind(draft.kind).rename(draft, title); }
	public delete(draft: ArtifactDraft): Promise<void> { return this.forKind(draft.kind).delete(draft); }
}

interface SnapshotRef { readonly id: string; readonly revision: string; }

/** Each kind restores and flushes independently, even when two files have the same UUID. */
class DraftStore extends Disposable {
	private readonly home: URI;
	private readonly catalog = observableValue<ReadonlyMap<string, ArtifactDraft>>(this, new Map());
	public readonly drafts: IObservable<ReadonlyMap<string, ArtifactDraft>> = this.catalog;
	private restoration?: Promise<void>;
	private readonly loading = new Map<string, Promise<ArtifactDraft | undefined>>();
	private readonly staged = new Map<string, ArtifactDraft>();
	private readonly restoring = observableValue(this, false);
	public readonly isRestoring: IObservable<boolean> = this.restoring;
	private readonly snapshots = new WeakMap<ArtifactDraft, SnapshotRef>();
	private readonly writing = new Set<ArtifactDraft>();
	private readonly pending = new Set<ArtifactDraft>();
	private readonly deleting = new Set<ArtifactDraft>();
	private saving: Promise<void> | undefined;
	private readonly autoSave = () => {
		void this.flush().catch(error => {
			this.log.error('artifacts', 'Failed to save artifact drafts', error);
			if (!this.isDisposed) this.notifications.error(localize({ bundle: 'ash.artifacts', key: 'draftSaveFailed' }, 'Could not save changes. Your edits are still open in Artifacts.'));
		});
	};
	private readonly saveSoon = this._register(new RunOnceScheduler(this.autoSave, 150));
	private readonly saveBy = this._register(new RunOnceScheduler(this.autoSave, 1000));

	constructor(
		private readonly kind: DraftKind,
		@IFileService private readonly files: IFileService,
		@ILifecycleService lifecycle: ILifecycleService,
		@ILogService private readonly log: ILogService,
		@INotificationService private readonly notifications: INotificationService,
		@IUserDataProfileService profiles: IUserDataProfileService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		this.home = artifactDraftHome(profiles.currentProfile.location, kind);
		const hasPendingWrites = () => !!this.saving || this.pending.size > 0;
		if (lifecycle.registerWindowReuseBlocker) {
			this._register(lifecycle.registerWindowReuseBlocker(() => this.restoring.get() || hasPendingWrites()));
		}
		this._register(lifecycle.onWillShutdown(event => {
			event.join(() => this.flush(), 'Save artifact drafts', () => !hasPendingWrites());
		}));
		this._register(addDisposableListener(mainWindow, 'beforeunload', (event: BeforeUnloadEvent) => {
			if (!lifecycle.willShutdown && hasPendingWrites()) {
				event.preventDefault();
				event.returnValue = '';
			}
		}));
	}

	private readonly queueSave = (draft: ArtifactDraft, reason?: DraftSaveReason): void => {
		if (this.deleting.has(draft) || reason === 'flush' && !this.pending.has(draft)) return;
		if (draft.revision === undefined && draft.isBlank && !this.writing.has(draft)) {
			this.pending.delete(draft);
			return;
		}
		this.pending.add(draft);
		// Yield to the current input handler and worker submission. A later
		// keystroke cannot postpone a committed edit or starve a long typing run.
		if (reason) this.saveBy.schedule(0);
		else {
			this.saveSoon.schedule();
			if (this.kind === 'sheet' && !this.saveBy.isScheduled()) this.saveBy.schedule();
		}
	};

	public get ready(): Promise<void> {
		if (!this.restoration) {
			this.restoration = this.restore().catch(error => this.log.error('artifacts', 'Failed to load artifact drafts', error))
				.finally(() => { if (!this.isDisposed) this.restoring.set(false); });
			this.restoring.set(true);
		}
		return this.restoration;
	}

	/** Direct opens and a simultaneous library restore must share one model
	 * and revision. Only construct paths from validated, profile-local IDs. */
	public async resolve(target: string | URI): Promise<ArtifactDraft | undefined> {
		const id = typeof target === 'string' ? target : basename(target).replace(/\.json$/u, '');
		if (!isUUID(id) || typeof target !== 'string' && !extUri.isEqual(target, this.home.joinPathSegment(id + '.json'))) return;
		const current = this.catalog.get().get(id);
		if (current || this.restoration && !this.restoring.get() && !this.loading.has(id)) return current;
		const draft = await this.load(id);
		if (!draft || this.isDisposed) return;
		if (this.staged.delete(id)) this.catalog.set(new Map(this.catalog.get()).set(id, draft), undefined);
		return this.catalog.get().get(id);
	}

	private async load(id: string): Promise<ArtifactDraft | undefined> {
		const draft = this.catalog.get().get(id) ?? this.staged.get(id);
		if (draft) return draft;
		let loading = this.loading.get(id);
		if (!loading) {
			const resource = this.home.joinPathSegment(id + '.json');
			loading = this.readDraft(id, resource).then(value => {
				// Keep the identity available until either caller publishes it.
				if (value && !this.isDisposed) this.staged.set(id, value);
				return value;
			}).catch(error => {
				if (!(error instanceof FileNotFoundError)) this.log.warn('artifacts', 'Could not restore artifact draft', resource.toString(), error);
				return undefined;
			}).finally(() => this.loading.delete(id));
			this.loading.set(id, loading);
		}
		return loading;
	}

	private async restore(): Promise<void> {
		const entries = await this.files.readDirectory(this.home).catch(error => {
			if (error instanceof FileNotFoundError) { return []; }
			throw error;
		});
		for (const entry of entries) {
			if (this.isDisposed) { return; }
			if (entry.kind !== FileKind.File || !entry.name.endsWith('.json')) { continue; }
			const id = entry.name.slice(0, -'.json'.length);
			if (!isUUID(id)) { continue; }
			await this.load(id);
		}
		if (!this.isDisposed) this.catalog.set(new Map([...this.staged, ...this.catalog.get()]), undefined);
		this.staged.clear();
	}

	private snapshotResource(id: string, snapshot: string): URI {
		return this.home.joinPathSegment(`${id}.${snapshot}.snapshot`);
	}

	private async readDraft(id: string, resource: URI, retry = true): Promise<ArtifactDraft | undefined> {
		const { content: raw, revision } = await this.files.readFile(resource);
		const value: unknown = JSON.parse(raw);
		if (!isRecord(value) || value.kind !== this.kind
			|| value.title !== undefined && !isArtifactName(value.title)
			|| value.createdAt !== undefined && (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt) || value.createdAt < 0)) {
			throw new TypeError('Invalid artifact draft');
		}
		const codec = draftCodec(this.kind);
		let ref: SnapshotRef | undefined;
		let snapshot: unknown;
		if (value.snapshot !== undefined) {
			const item = value.snapshot;
			if (!codec.prepare || !isRecord(item) || item.version !== 1 || typeof item.id !== 'string' || !isUUID(item.id)
				|| typeof item.revision !== 'string') throw new TypeError('Invalid draft snapshot reference');
			ref = { id: item.id, revision: item.revision };
			try {
				const file = await this.files.readFile(this.snapshotResource(id, ref.id));
				if (file.revision !== ref.revision) throw revisionConflict();
				snapshot = JSON.parse(file.content);
			} catch (error) {
				// A concurrent save may have retired this snapshot between the two reads.
				if (retry && error instanceof FileNotFoundError) return this.readDraft(id, resource, false);
				throw error;
			}
		}
		const content = codec.read(value, snapshot);
		if (content === undefined) return undefined;
		const draft = codec.create(id, content, revision, this.queueSave, value.title, value.createdAt);
		if (ref) this.snapshots.set(draft, ref);
		return draft;
	}

	public resource(draft: ArtifactDraft): URI { return this.home.joinPathSegment(`${draft.id}.json`); }

	public async create(content?: ArtifactDraft['content'], title?: string): Promise<ArtifactDraft> {
		// A new UUID needs no catalog scan. A concurrent restore merges its
		// staged drafts with the live catalog, preserving newly created models.
		const draft = draftCodec(this.kind).create(generateUuid(), content, undefined, this.queueSave, title, Date.now());
		if (draft.isBlank) {
			const canDiscard = () => draft.isBlank && !this.pending.has(draft) && !this.writing.has(draft);
			registerUntitledArtifact(this.storage, this.resource(draft), () => {
				if (!canDiscard()) return false;
				this.forget(draft);
				return true;
			}, () => canDiscard() && !draft.version.get() && !draft.title.get());
		} else {
			await this.files.createDirectory(this.home);
			await this.writeDraft(draft);
		}
		this.catalog.set(new Map(this.catalog.get()).set(draft.id, draft), undefined);
		return draft;
	}

	public save(draft: ArtifactDraft): Promise<void> {
		if (this.catalog.get().get(draft.id) !== draft || this.deleting.has(draft)) throw new Error('The bound artifact is unavailable.');
		return this.flush();
	}

	private serialize(draft: ArtifactDraft) {
		const prepared = draftCodec(this.kind).prepare?.(draft);
		const header = JSON.stringify({ kind: draft.kind, ...(prepared?.fields ?? draft.serializeContent()), title: draft.title.get(), createdAt: draft.createdAt });
		return { header, prepared };
	}

	private async retire(id: string, ref: SnapshotRef): Promise<void> {
		await this.files.deleteFileIfUnchanged(this.snapshotResource(id, ref.id), ref.revision)
			.catch(error => this.log.warn('artifacts', 'Could not retire draft snapshot', error));
	}

	/** Publish immutable rows first. The revision-checked head is the only commit
	 * point. No other writer can refer to this writer's unpublished UUID. */
	private async writeDraft(draft: ArtifactDraft): Promise<void> {
		const resource = this.resource(draft);
		const previous = this.snapshots.get(draft);
		const { header, prepared } = this.serialize(draft);
		let next = prepared ? previous : undefined;
		if (prepared?.snapshot !== undefined) {
			const id = generateUuid();
			const result = await this.files.writeFile({ resource: this.snapshotResource(draft.id, id), content: prepared.snapshot }, { create: true, overwrite: false });
			next = { id, revision: result.revision };
		}
		if (prepared && !next) throw new Error('Draft snapshot is missing');
		// The header was frozen before awaiting I/O. Add the acknowledged revision
		// without serializing live model objects a second time.
		const body = next ? header.slice(0, -1) + ',"snapshot":' + JSON.stringify({ version: 1, ...next }) + '}' : header;
		try {
			const result = draft.revision === undefined
				? await this.files.writeFile({ resource, content: body }, { create: true, overwrite: false })
				: await this.files.writeFile({ resource, content: body, expectedRevision: draft.revision });
			draft.revision = result.revision;
		} catch (error) {
			if (next && next !== previous) {
				// A lost acknowledgement must not delete rows already published.
				const current = await this.files.readFile(resource).catch(e => e instanceof FileNotFoundError ? null : undefined);
				if (current === null || current && !current.content.includes(next.id)) await this.retire(draft.id, next);
			}
			throw error;
		}
		if (next) this.snapshots.set(draft, next);
		else this.snapshots.delete(draft);
		prepared?.committed?.();
		if (previous && previous !== next) await this.retire(draft.id, previous);
	}

	public async rename(draft: ArtifactDraft, title: string): Promise<void> {
		if (this.catalog.get().get(draft.id) !== draft || this.deleting.has(draft)) return;
		draft.rename(title);
		await this.flush();
		updateCreatedArtifactTitle(this.storage, this.resource(draft), draft.title.get() ?? title);
	}

	private forget(draft: ArtifactDraft): void {
		this.staged.delete(draft.id);
		const remaining = new Map(this.catalog.get());
		remaining.delete(draft.id);
		this.catalog.set(remaining, undefined);
	}

	public async delete(draft: ArtifactDraft): Promise<void> {
		if (this.catalog.get().get(draft.id) !== draft || this.deleting.has(draft)) return;
		this.deleting.add(draft);
		try {
			await this.saving?.catch(() => undefined);
			this.pending.delete(draft);
			if (draft.revision !== undefined) {
				const ref = this.snapshots.get(draft);
				if (draftCodec(this.kind).prepare) {
					await this.files.deleteFileIfUnchanged(this.resource(draft), draft.revision).catch(error => {
						if (!(error instanceof FileNotFoundError)) throw error;
					});
					if (ref) await this.retire(draft.id, ref);
				} else await this.files.delete(this.resource(draft), 'ignore', 'fileOrEmptyDirectory');
			}
			this.forget(draft);
			resolveUntitledArtifact(this.storage, this.resource(draft), false);
			await new ArtifactVersionHistory(this.files, dirname(this.home), this.resource(draft)).remove().catch(error => this.log.warn(error));
		} catch (error) {
			this.deleting.delete(draft);
			this.queueSave(draft);
			throw error;
		} finally {
			this.deleting.delete(draft);
		}
	}

	private flush(): Promise<void> {
		this.saveSoon.cancel();
		this.saveBy.cancel();
		if (this.saving) { return this.saving; }
		if (this.pending.size === 0) { return Promise.resolve(); }
		this.saving = this.writePending().finally(() => { this.writing.clear(); this.saving = undefined; });
		return this.saving;
	}

	private async writePending(): Promise<void> {
		if ([...this.pending].some(draft => draft.revision === undefined)) await this.files.createDirectory(this.home);
		while (this.pending.size > 0) {
			// Edits made during a write are already drained by this loop.
			this.saveSoon.cancel();
			this.saveBy.cancel();
			const batch = [...this.pending].filter(draft => !this.deleting.has(draft));
			this.pending.clear();
			for (const draft of batch) this.writing.add(draft);
			const results = await Promise.allSettled(batch.map(async draft => {
				const resource = this.resource(draft);
				try {
					const first = draft.revision === undefined;
					await this.writeDraft(draft);
					if (first) {
						resolveUntitledArtifact(this.storage, resource, true);
						this.catalog.set(new Map(this.catalog.get()), undefined);
					}
				} catch (error) {
					this.pending.add(draft);
					throw error;
				}
			}));
			const failure = results.find(result => result.status === 'rejected');
			if (failure) { throw failure.reason; }
		}
	}
}
