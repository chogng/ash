import { isSheetRows, isWorkbook, type WorkbookContent } from '../common/worksheet.js';
import { updateCreatedArtifactTitle } from '../../../common/artifactSessionBinding.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { dirname } from '../../../../base/common/resources.js';
import { ArtifactVersionHistory } from '../../artifact/browser/artifactVersionHistory.js';
import { getArtifactDraftHome } from '../../artifact/browser/artifactStorage.js';
import { WorkbookModel, type WorkbookKind } from '../common/workbookModel.js';
import { ISheetsService } from '../common/sheetsService.js';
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

/** Owns editable workbooks and their profile-wide copies. The gallery lists these same drafts. */
export class SheetsService extends Disposable implements ISheetsService {
	private readonly home: URI;
	private readonly catalog = observableValue<ReadonlyMap<string, WorkbookModel>>(this, new Map());
	public readonly drafts: IObservable<ReadonlyMap<string, WorkbookModel>> = this.catalog;
	public readonly ready: Promise<void>;
	private readonly restoring = observableValue(this, true);
	public readonly isRestoring: IObservable<boolean> = this.restoring;
	private readonly pending = new Set<WorkbookModel>();
	private readonly deleting = new Set<WorkbookModel>();
	private saving: Promise<void> | undefined;
	private readonly saveSoon = this._register(new RunOnceScheduler(() => {
		void this.flush().catch(error => {
			this.log.error('artifacts', 'Failed to save workbook drafts', error);
			if (!this.isDisposed) this.notifications.error(localize({ bundle: 'ash.artifacts', key: 'workbookSaveFailed' }, 'Could not save workbook changes. Your edits are still open in Artifacts.'));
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
		this.ready = this.restore().catch(error => this.log.error('artifacts', 'Failed to load workbook drafts', error))
			.finally(() => { if (!this.isDisposed) this.restoring.set(false); });
		this._register(lifecycle.onWillShutdown(event => {
			event.join(() => this.flush(), 'Save workbook drafts', () => !this.saving && this.pending.size === 0);
		}));
		this._register(addDisposableListener(mainWindow, 'beforeunload', (event: BeforeUnloadEvent) => {
			if (!lifecycle.willShutdown && (this.saving || this.pending.size > 0)) {
				event.preventDefault();
				event.returnValue = '';
			}
		}));
	}

	private readonly queueSave = (draft: WorkbookModel): void => {
		if (this.deleting.has(draft)) return;
		this.pending.add(draft);
		this.saveSoon.schedule();
	};

	private async restore(): Promise<void> {
		const entries = await this.files.readDirectory(this.home).catch(error => {
			if (error instanceof FileNotFoundError) { return []; }
			throw error;
		});
		const restored = new Map<string, WorkbookModel>();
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
					throw new TypeError('Invalid workbook draft');
				}
				const model = isSheetRows(value.rows) ? value.rows : value.kind === 'sheet' && isWorkbook(value.workbook) ? value.workbook : undefined;
				if (!model) throw new TypeError('Invalid workbook content');
				restored.set(id, new WorkbookModel(id, value.kind, model, revision, this.queueSave, value.title, value.createdAt));
			} catch (error) {
				this.log.warn('artifacts', 'Could not restore workbook draft', entry.resource.toString(), error);
			}
		}
		if (!this.isDisposed) this.catalog.set(restored, undefined);
	}

	public resource(draft: WorkbookModel): URI { return this.home.joinPathSegment(`${draft.id}.json`); }

	public async create(kind: WorkbookKind, content: WorkbookContent = [['']], title?: string): Promise<WorkbookModel> {
		await this.ready;
		const draft = new WorkbookModel(generateUuid(), kind, content, undefined, this.queueSave, title, Date.now());
		await this.files.createDirectory(this.home);
		draft.revision = (await this.files.writeFile({ resource: this.resource(draft), content: this.serialize(draft) }, { create: true, overwrite: false })).revision;
		this.catalog.set(new Map(this.catalog.get()).set(draft.id, draft), undefined);
		return draft;
	}

	public save(draft: WorkbookModel): Promise<void> {
		if (this.catalog.get().get(draft.id) !== draft || this.deleting.has(draft)) throw new Error('The bound workbook is unavailable.');
		return this.flush();
	}

	private serialize(draft: WorkbookModel): string {
		const content = draft.content;
		const data = Array.isArray(content) ? { rows: content } : { workbook: content };
		return JSON.stringify({ kind: draft.kind, ...data, title: draft.title.get(), createdAt: draft.createdAt });
	}

	public async rename(draft: WorkbookModel, title: string): Promise<void> {
		if (this.catalog.get().get(draft.id) !== draft || this.deleting.has(draft)) return;
		draft.rename(title);
		await this.flush();
		updateCreatedArtifactTitle(this.storage, this.resource(draft), draft.title.get() ?? title);
	}

	public async delete(draft: WorkbookModel): Promise<void> {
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
