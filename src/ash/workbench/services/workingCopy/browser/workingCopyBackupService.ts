import { Disposable } from '../../../../base/common/lifecycle.js';
import { CancellationError } from '../../../../base/common/errors.js';
import type { URI } from '../../../../base/common/uri.js';
import { IBackupService, type IBackupContent, type IBackupRecord, type IBackupWorkspace } from '../../../../platform/backup/common/backup.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { workingCopyBackupKey, type IWorkingCopyBackupService, type WorkingCopyBackup } from '../common/workingCopyBackupService.js';
import { TEXT_FILE_WORKING_COPY_TYPE_ID } from '../common/workingCopy.js';
import { IndexedDbWorkingCopyBackupService } from './indexedDbWorkingCopyBackupService.js';

const CONTENT_FORMAT = 'ash.working-copy.v1';

/** The editor owns content serialization; Rust owns its durable version and workspace catalog. */
export class WorkingCopyBackupService extends Disposable implements IWorkingCopyBackupService {
	declare readonly _serviceBrand: undefined;
	private workspaceId: string;
	private workspaceGeneration = 0;
	private readonly revisions = new Map<string, string>();
	private readonly snapshots = new WeakMap<WorkingCopyBackup, { readonly generation: number; readonly revision: string; }>();
	private readonly legacyClaims = new Map<string, string>();
	private readonly legacyConflicts = new Map<string, WorkingCopyBackup>();
	private readonly preparedResources = new Set<string>();
	private readonly resolutions = new Map<string, Promise<WorkingCopyBackup | undefined>>();
	private readonly legacy: IndexedDbWorkingCopyBackupService;
	private preparation: Promise<void> | undefined;
	private movedRevisions: { workspaceId: string; revisions: ReadonlyMap<string, string>; } | undefined;

	constructor(
		private readonly fixedWorkspace: IBackupWorkspace | undefined,
		@IBackupService private readonly backups: IBackupService,
		@IWorkspaceContextService private readonly workspaceContext: IWorkspaceContextService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.workspaceId = (fixedWorkspace ?? workspaceContext.getWorkspace()).id;
		this.legacy = this._register(new IndexedDbWorkingCopyBackupService(this.workspaceId));
	}

	async list(exclude?: ReadonlySet<string>): Promise<readonly WorkingCopyBackup[]> {
		const generation = this.workspaceGeneration;
		const workspaceId = this.workspaceId;
		await this.prepare(generation);
		this.assertCurrentWorkspace(generation);
		const records = await this.backups.list(workspaceId);
		this.assertCurrentWorkspace(generation);
		const textFiles = new Set(records.filter(record => isTypedText(record)).map(record => record.content.resource.toString()));
		const result: WorkingCopyBackup[] = [];
		for (const record of records) {
			try {
				const backup = deserialize(record);
				if (isLegacyText(backup) && textFiles.has(backup.resource.toString())) {
					this.noteDurableLegacyText(backup, record, generation);
					continue;
				}
				if (exclude?.has(workingCopyBackupKey(backup.resource, backup.typeId))) continue;
				result.push(backup);
				this.observe(backup, record, generation);
			} catch (error) {
				this.logService.error('workingCopy', `Unable to interpret backup '${workingCopyBackupKey(record.content.resource, record.content.typeId)}'`, error);
			}
		}
		return result;
	}

	resolve(resource: URI, typeId?: string): Promise<WorkingCopyBackup | undefined> {
		const key = typeId === undefined ? resource.toString() : workingCopyBackupKey(resource, typeId);
		const pending = this.resolutions.get(key);
		if (pending) {
			return pending;
		}
		const resolution = this.resolveResource(resource, typeId, this.workspaceGeneration).finally(() => {
			if (this.resolutions.get(key) === resolution) {
				this.resolutions.delete(key);
			}
		});
		this.resolutions.set(key, resolution);
		return resolution;
	}

	private async resolveResource(resource: URI, typeId: string | undefined, generation: number): Promise<WorkingCopyBackup | undefined> {
		const workspace = this.workspace();
		await this.preparation;
		this.assertCurrentWorkspace(generation);
		const key = workingCopyBackupKey(resource, typeId);
		const [current, legacy] = await Promise.all([
			this.backups.read(workspace.id, resource, typeId),
			this.preparedResources.has(key) ? undefined : this.legacy.resolve(resource, typeId),
		]);
		this.assertCurrentWorkspace(generation);
		const untypedCurrent = current && readLegacyText(current);
		const typedText = (typeId === undefined || typeId === TEXT_FILE_WORKING_COPY_TYPE_ID) && (untypedCurrent || legacy && isLegacyText(legacy))
			? isTypedText(current) ? current : await this.backups.read(workspace.id, resource, TEXT_FILE_WORKING_COPY_TYPE_ID)
			: undefined;
		this.assertCurrentWorkspace(generation);
		let record = current;
		if (untypedCurrent && current && isTypedText(typedText)) {
			this.noteDurableLegacyText(untypedCurrent, current, generation);
			record = typedText;
		}
		if (legacy) {
			const exact = isLegacyText(legacy) && isTypedText(typedText) ? typedText
				: current && current.content.typeId === legacy.typeId ? current
					: await this.backups.read(workspace.id, resource, legacy.typeId ?? '');
			this.assertCurrentWorkspace(generation);
			const migrated = await this.migrateRecord(workspace, legacy, exact, generation);
			this.preparedResources.add(workingCopyBackupKey(resource, legacy.typeId));
			if (!record || (typeId === undefined && migrated.updatedAt > record.updatedAt)) record = migrated;
		}
		if (!record && typeId !== undefined) record = await this.backups.read(workspace.id, resource, '');
		this.assertCurrentWorkspace(generation);
		const backup = record && deserialize(record);
		if (backup && record) this.observe(backup, record, generation);
		this.preparedResources.add(key);
		return backup;
	}

	private noteDurableLegacyText(backup: WorkingCopyBackup, record: IBackupRecord, generation: number): void {
		const typedKey = workingCopyBackupKey(backup.resource, TEXT_FILE_WORKING_COPY_TYPE_ID);
		// An already observed legacy revision remains the limit of this writer's discard authority.
		if (this.legacyClaims.has(typedKey)) return;
		this.observe(backup, record, generation);
		this.legacyClaims.set(typedKey, record.revision);
	}

	private observe(backup: WorkingCopyBackup, record: IBackupRecord, generation: number): void {
		this.revisions.set(workingCopyBackupKey(backup.resource, record.content.typeId), record.revision);
		if (!backup.typeId) this.snapshots.set(backup, { generation, revision: record.revision });
	}

	claimLegacyBackup(backup: WorkingCopyBackup, typeId: string): void {
		const snapshot = this.snapshots.get(backup);
		if (snapshot && snapshot.generation === this.workspaceGeneration && this.revisions.get(workingCopyBackupKey(backup.resource)) === snapshot.revision) {
			this.legacyClaims.set(workingCopyBackupKey(backup.resource, typeId), snapshot.revision);
		}
	}

	async store(backup: WorkingCopyBackup): Promise<void> {
		const generation = this.workspaceGeneration;
		const workspace = this.workspace();
		if (!this.preparedResources.has(workingCopyBackupKey(backup.resource, backup.typeId))) {
			await this.prepare(generation);
		}
		this.assertCurrentWorkspace(generation);
		const key = workingCopyBackupKey(backup.resource, backup.typeId);
		const record = await this.backups.store(workspace, serialize(backup), this.revisions.get(key));
		this.assertCurrentWorkspace(generation);
		this.revisions.set(key, record.revision);
		await this.retireLegacy(workspace.id, backup.resource, key, generation);
	}

	async delete(resource: URI, typeId?: string): Promise<void> {
		const generation = this.workspaceGeneration;
		const workspaceId = this.workspaceId;
		if (!this.preparedResources.has(workingCopyBackupKey(resource, typeId))) {
			await this.prepare(generation);
		}
		this.assertCurrentWorkspace(generation);
		const key = workingCopyBackupKey(resource, typeId);
		await this.discardVersion(workspaceId, resource, typeId, this.revisions.get(key), generation);
		await this.retireLegacy(workspaceId, resource, key, generation);
	}

	private async retireLegacy(workspaceId: string, resource: URI, key: string, generation: number): Promise<void> {
		const revision = this.legacyClaims.get(key);
		if (!revision) return;
		await this.discardVersion(workspaceId, resource, undefined, revision, generation);
		if (this.legacyClaims.get(key) === revision) this.legacyClaims.delete(key);
	}

	private async discardVersion(workspaceId: string, resource: URI, typeId: string | undefined, revision: string | undefined, generation: number): Promise<void> {
		// Opening a clean editor before recovery must not remove an unobserved backup.
		if (revision === undefined) return;
		await this.backups.discard(workspaceId, resource, revision, typeId);
		this.assertCurrentWorkspace(generation);
		const key = workingCopyBackupKey(resource, typeId);
		if (this.revisions.get(key) !== revision) return;
		const legacy = this.legacyConflicts.get(key);
		if (legacy) {
			// Explicit save/revert also discards the observed older version, preventing its resurrection.
			await this.legacy.deleteIfUnchanged(legacy);
			this.assertCurrentWorkspace(generation);
			this.legacyConflicts.delete(key);
		}
		this.revisions.delete(key);
	}

	async moveBackups(target: IBackupWorkspace): Promise<void> {
		if (this.fixedWorkspace) {
			if (target.id !== this.fixedWorkspace.id) throw new Error('A fixed backup scope cannot move workspace');
			return;
		}
		if (target.id === this.workspaceId) return;
		const generation = this.workspaceGeneration;
		const sourceId = this.workspaceId;
		await this.prepare(generation);
		const source = await this.backups.list(sourceId);
		const observed = new Set(source.filter(record => this.revisions.get(workingCopyBackupKey(record.content.resource, record.content.typeId)) === record.revision).map(record => workingCopyBackupKey(record.content.resource, record.content.typeId)));
		const moved = await this.backups.move(sourceId, target, source.map(record => ({ resource: record.content.resource, revision: record.revision, ...(record.content.typeId ? { typeId: record.content.typeId } : {}) })));
		this.assertCurrentWorkspace(generation);
		// Moving bytes does not acknowledge recovery content. Retain only revisions
		// already observed by this editor; unknown formats and other writers' newer
		// source records still require explicit restoration in the destination.
		this.movedRevisions = { workspaceId: target.id, revisions: new Map(moved.filter(record => observed.has(workingCopyBackupKey(record.resource, record.typeId))).map(record => [workingCopyBackupKey(record.resource, record.typeId), record.revision])) };
	}

	switchWorkspace(workspaceId: string): void {
		this.assertNotDisposed();
		if (this.fixedWorkspace && this.fixedWorkspace.id !== workspaceId) throw new Error('A fixed backup scope cannot switch workspace');
		this.legacy.switchWorkspace(workspaceId);
		this.workspaceId = workspaceId;
		this.workspaceGeneration++;
		this.revisions.clear();
		if (this.movedRevisions?.workspaceId === workspaceId) for (const [key, revision] of this.movedRevisions.revisions) this.revisions.set(key, revision);
		this.movedRevisions = undefined;
		this.legacyConflicts.clear();
		this.legacyClaims.clear();
		this.preparedResources.clear();
		this.resolutions.clear();
		this.preparation = undefined;
	}

	private assertCurrentWorkspace(generation: number): void {
		// An issued backend write can commit after replacement; its response must not update the new scope.
		if (this.isDisposed || generation !== this.workspaceGeneration) {
			throw new CancellationError();
		}
	}

	private workspace(): IBackupWorkspace {
		const workspace = this.fixedWorkspace;
		if (workspace) return workspace;
		const current = this.workspaceContext.getWorkspace();
		if (current.id !== this.workspaceId) throw new Error('Backup workspace does not match the current workspace');
		return { id: current.id, folders: current.folders.map(folder => folder.uri), ...(current.configuration ? { configuration: current.configuration } : {}), ...(current.remoteAuthority ? { remoteAuthority: current.remoteAuthority } : {}) };
	}

	private prepare(generation: number): Promise<void> {
		this.assertCurrentWorkspace(generation);
		return this.preparation ??= this.migrate(generation).catch(error => {
			if (generation === this.workspaceGeneration) {
				this.preparation = undefined;
			}
			throw error;
		});
	}

	private async migrate(generation: number): Promise<void> {
		const workspace = this.workspace();
		// Let already-issued point reads finish their own migration. Later point
		// reads join this preparation before looking up their resource.
		if (this.resolutions.size) {
			await Promise.allSettled(this.resolutions.values());
			this.assertCurrentWorkspace(generation);
		}
		const legacy = (await this.legacy.list()).filter(backup => !this.preparedResources.has(workingCopyBackupKey(backup.resource, backup.typeId)));
		this.assertCurrentWorkspace(generation);
		// The durable catalog is only needed to reconcile drafts that still need migration.
		if (legacy.length === 0) return;

		const records = await this.backups.list(workspace.id);
		this.assertCurrentWorkspace(generation);
		const existing = new Map(records.map(record => [workingCopyBackupKey(record.content.resource, record.content.typeId), record]));
		for (const backup of legacy) {
			const key = workingCopyBackupKey(backup.resource, backup.typeId);
			const typedText = isLegacyText(backup) ? existing.get(workingCopyBackupKey(backup.resource, TEXT_FILE_WORKING_COPY_TYPE_ID)) : undefined;
			const record = await this.migrateRecord(workspace, backup, isTypedText(typedText) ? typedText : existing.get(key), generation);
			this.assertCurrentWorkspace(generation);
			this.preparedResources.add(key);
			const durableKey = workingCopyBackupKey(backup.resource, record.content.typeId);
			if (!this.legacyConflicts.has(durableKey)) {
				this.revisions.set(durableKey, record.revision);
			}
		}
	}

	private async migrateRecord(workspace: IBackupWorkspace, backup: WorkingCopyBackup, stored: IBackupRecord | undefined, generation: number): Promise<IBackupRecord> {
		const content = serialize(backup);
		// A different durable backup belongs to a newer writer. Retain the old source for inspection.
		if (stored && (stored.content.format !== content.format || stored.content.content !== content.content)) {
			this.legacyConflicts.set(workingCopyBackupKey(backup.resource, stored.content.typeId), backup);
			return stored;
		}
		const record = stored ?? await this.backups.store(workspace, content);
		this.assertCurrentWorkspace(generation);
		await this.legacy.deleteIfUnchanged(backup);
		return record;
	}
}

function isLegacyText(backup: WorkingCopyBackup): boolean {
	return !backup.typeId && backup.kind === 'text' && (backup.contentType === undefined || backup.contentType.startsWith('text/'));
}

function isTypedText(record: IBackupRecord | undefined): record is IBackupRecord {
	return record?.content.typeId === TEXT_FILE_WORKING_COPY_TYPE_ID && record.content.format === CONTENT_FORMAT;
}

function readLegacyText(record: IBackupRecord): WorkingCopyBackup | undefined {
	if (record.content.typeId || record.content.format !== CONTENT_FORMAT) return undefined;
	try {
		const backup = deserialize(record);
		return isLegacyText(backup) ? backup : undefined;
	} catch {
		return undefined;
	}
}

function serialize(backup: WorkingCopyBackup): IBackupContent {
	return { resource: backup.resource, ...(backup.typeId ? { typeId: backup.typeId } : {}), format: CONTENT_FORMAT, content: JSON.stringify({ kind: backup.kind, content: backup.content, ...(backup.typeId ? { typeId: backup.typeId } : {}), ...(backup.languageId !== undefined ? { languageId: backup.languageId } : {}), ...(backup.contentType !== undefined ? { contentType: backup.contentType } : {}), ...(backup.label !== undefined ? { label: backup.label } : {}) }) };
}

function deserialize(record: IBackupRecord): WorkingCopyBackup {
	if (record.content.format !== CONTENT_FORMAT) throw new Error(`Unsupported working-copy backup format: ${record.content.format}`);
	const payload: unknown = JSON.parse(record.content.content);
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid working-copy backup');
	const value = payload as Record<string, unknown>;
	if ((value.kind !== 'text' && value.kind !== 'structuredDocument') || typeof value.content !== 'string'
		|| ['typeId', 'languageId', 'contentType', 'label'].some(key => value[key] !== undefined && typeof value[key] !== 'string')) throw new Error('Invalid working-copy backup content');
	return {
		resource: record.content.resource, kind: value.kind, content: value.content, updatedAt: record.updatedAt,
		...(record.content.typeId ? { typeId: record.content.typeId } : typeof value.typeId === 'string' && value.typeId ? { typeId: value.typeId } : {}),
		...(typeof value.languageId === 'string' ? { languageId: value.languageId } : {}),
		...(typeof value.contentType === 'string' ? { contentType: value.contentType } : {}),
		...(typeof value.label === 'string' ? { label: value.label } : {}),
	};
}
