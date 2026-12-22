import { isTableRows, isWorkbook, type TableContent } from '../common/worksheet.js';
import { updateCreatedArtifactTitle } from '../../../common/artifactSessionBinding.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { dirname } from '../../../../base/common/resources.js';
import { ArtifactVersionHistory } from '../../artifact/browser/artifactVersionHistory.js';
import { getArtifactDraftHome } from '../../artifact/browser/artifactStorage.js';
import { ArtifactTableModel, type ArtifactTableKind } from '../common/artifactTableModel.js';
import { IArtifactTableService } from '../common/artifactTableService.js';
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
import { isArtifactName } from '../../artifact/common/artifactWorkspace.js';

/** Owns editable tables and their profile-wide copies. The gallery lists these same drafts. */
export class ArtifactTableService extends Disposable implements IArtifactTableService {
	private readonly home: URI;
	private readonly catalog = observableValue<ReadonlyMap<string, ArtifactTableModel>>(this, new Map());
	public readonly drafts: IObservable<ReadonlyMap<string, ArtifactTableModel>> = this.catalog;
	public readonly ready: Promise<void>;
	private readonly restoring = observableValue(this, true);
	public readonly isRestoring: IObservable<boolean> = this.restoring;
	private readonly pending = new Set<ArtifactTableModel>();
	private readonly deleting = new Set<ArtifactTableModel>();
	private saving: Promise<void> | undefined;
	private readonly saveSoon = this._register(new RunOnceScheduler(() => {
		void this.flush().catch(error => {
			this.log.error('artifacts', 'Failed to save table drafts', error);
			if (!this.isDisposed) this.notifications.error(localize({ bundle: 'ash.artifacts', key: 'tableSaveFailed' }, 'Could not save table changes. Your edits are still open in Artifacts.'));
		});
	}, 150));

	constructor(
		@IFileService private readonly files: IFileService,
		@ILifecycleService lifecycle: ILifecycleService,
		@ILogService private readonly log: ILogService,
		@INotificationService private readonly notifications: INotificationService,
		@IUserDataProfileService profiles: IUserDataProfileService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		this.home = getArtifactDraftHome(profiles.currentProfile.location).joinPathSegment('tables');
		this.ready = this.restore().catch(error => this.log.error('artifacts', 'Failed to load table drafts', error))
			.finally(() => { if (!this.isDisposed) this.restoring.set(false); });
		this._register(lifecycle.onWillShutdown(event => {
			event.join(() => this.flush(), 'Save artifact table drafts', () => !this.saving && this.pending.size === 0);
		}));
		this._register(addDisposableListener(mainWindow, 'beforeunload', (event: BeforeUnloadEvent) => {
			if (!lifecycle.willShutdown && (this.saving || this.pending.size > 0)) {
				event.preventDefault();
				event.returnValue = '';
			}
		}));
	}

	private readonly queueSave = (draft: ArtifactTableModel): void => {
		if (this.deleting.has(draft)) return;
		this.pending.add(draft);
		this.saveSoon.schedule();
	};

	private async restore(): Promise<void> {
		const entries = await this.files.readDirectory(this.home).catch(error => {
			if (error instanceof FileNotFoundError) { return []; }
			throw error;
		});
		const restored = new Map<string, ArtifactTableModel>();
		for (const entry of entries) {
			if (this.isDisposed) { return; }
			if (entry.kind !== FileKind.File || !entry.name.endsWith('.json')) { continue; }
			const id = entry.name.slice(0, -'.json'.length);
			if (!isUuid(id)) { continue; }
			try {
				const { content, revision } = await this.files.readFile(entry.resource);
				const value: unknown = JSON.parse(content);
				if (!isRecord(value) || (value.kind !== 'sheet' && value.kind !== 'data')
					|| value.title !== undefined && !isArtifactName(value.title)
					|| value.createdAt !== undefined && (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt) || value.createdAt < 0)) {
					throw new TypeError('Invalid artifact table draft');
				}
				const model = isTableRows(value.rows) ? value.rows : value.kind === 'sheet' && isWorkbook(value.workbook) ? value.workbook : undefined;
				if (!model) throw new TypeError('Invalid artifact table content');
				restored.set(id, new ArtifactTableModel(id, value.kind, model, revision, this.queueSave, value.title, value.createdAt));
			} catch (error) {
				this.log.warn('artifacts', 'Could not restore table draft', entry.resource.toString(), error);
			}
		}
		if (!this.isDisposed) this.catalog.set(restored, undefined);
	}

	public resource(draft: ArtifactTableModel): URI { return this.home.joinPathSegment(`${draft.id}.json`); }

	public async create(kind: ArtifactTableKind, content: TableContent = [['']], title?: string): Promise<ArtifactTableModel> {
		await this.ready;
		const draft = new ArtifactTableModel(generateUuid(), kind, content, undefined, this.queueSave, title, Date.now());
		await this.files.createDirectory(this.home);
		draft.revision = (await this.files.writeFile({ resource: this.resource(draft), content: this.serialize(draft) }, { create: true, overwrite: false })).revision;
		this.catalog.set(new Map(this.catalog.get()).set(draft.id, draft), undefined);
		return draft;
	}

	public save(draft: ArtifactTableModel): Promise<void> {
		if (this.catalog.get().get(draft.id) !== draft || this.deleting.has(draft)) throw new Error('The bound table is unavailable.');
		return this.flush();
	}

	private serialize(draft: ArtifactTableModel): string {
		const content = draft.content;
		const data = Array.isArray(content) ? { rows: content } : { workbook: content };
		return JSON.stringify({ kind: draft.kind, ...data, title: draft.title.get(), createdAt: draft.createdAt });
	}

	public async rename(draft: ArtifactTableModel, title: string): Promise<void> {
		if (this.catalog.get().get(draft.id) !== draft || this.deleting.has(draft)) return;
		draft.rename(title);
		await this.flush();
		updateCreatedArtifactTitle(this.storage, this.resource(draft), draft.title.get() ?? title);
	}

	public async delete(draft: ArtifactTableModel): Promise<void> {
		if (this.catalog.get().get(draft.id) !== draft || this.deleting.has(draft)) return;
		this.deleting.add(draft);
		try {
			await this.saving?.catch(() => undefined);
			this.pending.delete(draft);
			await this.files.delete(this.home.joinPathSegment(`${draft.id}.json`), 'ignore', 'fileOrEmptyDirectory');
			const remaining = new Map(this.catalog.get());
			remaining.delete(draft.id);
			this.catalog.set(remaining, undefined);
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
		this.saving = this.writePending().finally(() => { this.saving = undefined; });
		return this.saving;
	}

	private async writePending(): Promise<void> {
		await this.files.createDirectory(this.home);
		while (this.pending.size > 0) {
			const batch = [...this.pending].filter(draft => !this.deleting.has(draft));
			this.pending.clear();
			const results = await Promise.allSettled(batch.map(async draft => {
				const resource = this.home.joinPathSegment(`${draft.id}.json`);
				const content = this.serialize(draft);
				try {
					const result = await this.files.writeFile({ resource, content, expectedRevision: draft.revision });
					draft.revision = result.revision;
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
