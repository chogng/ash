import { registerUntitledArtifact, resolveUntitledArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { updateCreatedArtifactTitle } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { dirname, extUri } from '../../../../base/common/resources.js';
import { ArtifactVersionHistory } from './artifactVersionHistory.js';
import { getRegisteredDraftHome } from './artifactStorage.js';
import { artifactUnavailable, revisionConflict, type ArtifactEditContext, draftCodec, IArtifactDraftService, type ArtifactDraft, type ArtifactDraftModels, type DraftKind } from '../common/artifactDraftService.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid, isUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { FileKind, FileNotFoundError, IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { isArtifactName } from '../common/artifactWorkspace.js';

export async function resolveDraftForEdit<K extends DraftKind>(store: IArtifactDraftService, kind: K, context: ArtifactEditContext) {
	const catalog = store.forKind(kind);
	await catalog.ready;
	const book = [...catalog.drafts.get().values()].find((item): item is ArtifactDraftModels[K] =>
		item.kind === kind && extUri.isEqual(store.resource(item), context.resource));
	if (!book) throw artifactUnavailable();
	const version = book.version.get();
	const check = () => {
		context.signal.throwIfAborted();
		if (catalog.drafts.get().get(book.id) !== book || book.version.get() !== version) throw revisionConflict();
	};
	return {
		book, check,
		async save<T>(apply: () => void, snapshot: () => T): Promise<T> {
			check();
			await context.recordBefore(JSON.stringify(book.content));
			check();
			apply();
			const saved = snapshot();
			const archived = JSON.stringify(book.content);
			await store.save(book);
			await context.recordSaved(archived);
			return saved;
		},
	};
}

export class ArtifactDraftService extends Disposable implements IArtifactDraftService {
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

/** Each kind restores and flushes independently, even when two files have the same UUID. */
class DraftStore extends Disposable {
	private readonly home: URI;
	private readonly catalog = observableValue<ReadonlyMap<string, ArtifactDraft>>(this, new Map());
	public readonly drafts: IObservable<ReadonlyMap<string, ArtifactDraft>> = this.catalog;
	public readonly ready: Promise<void>;
	private readonly restoring = observableValue(this, true);
	public readonly isRestoring: IObservable<boolean> = this.restoring;
	private readonly writing = new Set<ArtifactDraft>();
	private readonly pending = new Set<ArtifactDraft>();
	private readonly deleting = new Set<ArtifactDraft>();
	private saving: Promise<void> | undefined;
	private readonly saveSoon = this._register(new RunOnceScheduler(() => {
		void this.flush().catch(error => {
			this.log.error('artifacts', 'Failed to save artifact drafts', error);
			if (!this.isDisposed) this.notifications.error(localize({ bundle: 'ash.artifacts', key: 'draftSaveFailed' }, 'Could not save changes. Your edits are still open in Artifacts.'));
		});
	}, 150));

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
		this.home = getRegisteredDraftHome(profiles.currentProfile.location, kind);
		this.ready = this.restore().catch(error => this.log.error('artifacts', 'Failed to load artifact drafts', error))
			.finally(() => { if (!this.isDisposed) this.restoring.set(false); });
		this._register(lifecycle.onWillShutdown(event => {
			event.join(() => this.flush(), 'Save artifact drafts', () => !this.saving && this.pending.size === 0);
		}));
		this._register(addDisposableListener(mainWindow, 'beforeunload', (event: BeforeUnloadEvent) => {
			if (!lifecycle.willShutdown && (this.saving || this.pending.size > 0)) {
				event.preventDefault();
				event.returnValue = '';
			}
		}));
	}

	private readonly queueSave = (draft: ArtifactDraft): void => {
		if (this.deleting.has(draft)) return;
		if (draft.revision === undefined && draft.isBlank && !this.writing.has(draft)) {
			this.pending.delete(draft);
			return;
		}
		this.pending.add(draft);
		this.saveSoon.schedule();
	};

	private async restore(): Promise<void> {
		const entries = await this.files.readDirectory(this.home).catch(error => {
			if (error instanceof FileNotFoundError) { return []; }
			throw error;
		});
		const restored = new Map<string, ArtifactDraft>();
		for (const entry of entries) {
			if (this.isDisposed) { return; }
			if (entry.kind !== FileKind.File || !entry.name.endsWith('.json')) { continue; }
			const id = entry.name.slice(0, -'.json'.length);
			if (!isUuid(id)) { continue; }
			try {
				const { content: raw, revision } = await this.files.readFile(entry.resource);
				const value: unknown = JSON.parse(raw);
				if (!isRecord(value) || value.kind !== this.kind
					|| value.title !== undefined && !isArtifactName(value.title)
					|| value.createdAt !== undefined && (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt) || value.createdAt < 0)) {
					throw new TypeError('Invalid artifact draft');
				}
				const codec = draftCodec(this.kind);
				const content = codec.read(value);
				if (content === undefined) continue;
				restored.set(id, codec.create(id, content, revision, this.queueSave, value.title, value.createdAt));
			} catch (error) {
				this.log.warn('artifacts', 'Could not restore artifact draft', entry.resource.toString(), error);
			}
		}
		if (!this.isDisposed) this.catalog.set(restored, undefined);
	}

	public resource(draft: ArtifactDraft): URI { return this.home.joinPathSegment(`${draft.id}.json`); }

	public async create(content?: ArtifactDraft['content'], title?: string): Promise<ArtifactDraft> {
		await this.ready;
		const draft = draftCodec(this.kind).create(generateUuid(), content, undefined, this.queueSave, title, Date.now());
		if (draft.isBlank) {
			registerUntitledArtifact(this.storage, this.resource(draft), () => {
				if (!draft.isBlank || this.pending.has(draft) || this.writing.has(draft)) return false;
				this.forget(draft);
				return true;
			});
		} else {
			await this.files.createDirectory(this.home);
			draft.revision = (await this.files.writeFile({ resource: this.resource(draft), content: this.serialize(draft) }, { create: true, overwrite: false })).revision;
		}
		this.catalog.set(new Map(this.catalog.get()).set(draft.id, draft), undefined);
		return draft;
	}

	public save(draft: ArtifactDraft): Promise<void> {
		if (this.catalog.get().get(draft.id) !== draft || this.deleting.has(draft)) throw new Error('The bound artifact is unavailable.');
		return this.flush();
	}

	private serialize(draft: ArtifactDraft): string {
		return JSON.stringify({ kind: draft.kind, ...draft.serializeContent(), title: draft.title.get(), createdAt: draft.createdAt });
	}

	public async rename(draft: ArtifactDraft, title: string): Promise<void> {
		if (this.catalog.get().get(draft.id) !== draft || this.deleting.has(draft)) return;
		draft.rename(title);
		await this.flush();
		updateCreatedArtifactTitle(this.storage, this.resource(draft), draft.title.get() ?? title);
	}

	private forget(draft: ArtifactDraft): void {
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
			if (draft.revision !== undefined) await this.files.delete(this.resource(draft), 'ignore', 'fileOrEmptyDirectory');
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
		if (this.saving) { return this.saving; }
		if (this.pending.size === 0) { return Promise.resolve(); }
		this.saving = this.writePending().finally(() => { this.writing.clear(); this.saving = undefined; });
		return this.saving;
	}

	private async writePending(): Promise<void> {
		await this.files.createDirectory(this.home);
		while (this.pending.size > 0) {
			const batch = [...this.pending].filter(draft => !this.deleting.has(draft));
			this.pending.clear();
			for (const draft of batch) this.writing.add(draft);
			const results = await Promise.allSettled(batch.map(async draft => {
				const resource = this.home.joinPathSegment(`${draft.id}.json`);
				const content = this.serialize(draft);
				try {
					const first = draft.revision === undefined;
					const result = first
						? await this.files.writeFile({ resource, content }, { create: true, overwrite: false })
						: await this.files.writeFile({ resource, content, expectedRevision: draft.revision });
					draft.revision = result.revision;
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
