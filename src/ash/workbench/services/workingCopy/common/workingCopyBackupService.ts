import { Disposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { type URI } from '../../../../base/common/uri.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IBackupWorkspace } from '../../../../platform/backup/common/backup.js';

export interface WorkingCopyBackup {
	readonly resource: URI;
	readonly kind: 'text' | 'structuredDocument';
	/** Older drafts store their content format without the working-copy domain. */
	readonly typeId?: string;
	readonly content: string;
	readonly updatedAt: number;
	readonly languageId?: string;
	readonly contentType?: string;
	readonly label?: string;
}

/** Durable, workspace-scoped crash backups for dirty working copies. */
export interface IWorkingCopyBackupService extends IDisposable {
	readonly _serviceBrand: undefined;
	/** The caller can exclude backup identities already being recovered by an editor. */
	list(exclude?: ReadonlySet<string>): Promise<readonly WorkingCopyBackup[]>;
	/** A typed restore prefers its own record and may recover a legacy untyped draft. */
	resolve(resource: URI, typeId?: string): Promise<WorkingCopyBackup | undefined>;
	/** Records the typed owner that successfully recovered a previously untyped draft. */
	claimLegacyBackup?(backup: WorkingCopyBackup, typeId: string): void;
	store(backup: WorkingCopyBackup): Promise<void>;
	/** Discards one identity. Omitting its type discards the legacy record. */
	delete(resource: URI, typeId?: string): Promise<void>;
	/** Desktop entry copies recovery durably before retiring the old scope. Producers must be paused. */
	moveBackups?(target: IBackupWorkspace): Promise<void>;
	/** Selects a recovery scope without discarding the previous workspace's durable backups. */
	switchWorkspace(workspaceId: string): void;
}

export const IWorkingCopyBackupService = createServiceIdentifier<IWorkingCopyBackupService>('workingCopyBackupService');

/** Keeps recovery semantics intact in an ephemeral Workbench host. */
export class InMemoryWorkingCopyBackupService extends Disposable implements IWorkingCopyBackupService {
	declare readonly _serviceBrand: undefined;
	private readonly workspaces = new Map<string, Map<string, WorkingCopyBackup>>();
	private readonly legacyClaims = new Map<string, WorkingCopyBackup>();
	constructor(private workspaceId: string) { super(); }
	private get backups(): Map<string, WorkingCopyBackup> {
		this.assertNotDisposed();
		let backups = this.workspaces.get(this.workspaceId);
		if (!backups) this.workspaces.set(this.workspaceId, backups = new Map());
		return backups;
	}
	async list(exclude?: ReadonlySet<string>): Promise<readonly WorkingCopyBackup[]> {
		return [...this.backups.values()].filter(backup => !exclude?.has(workingCopyBackupKey(backup.resource, backup.typeId))).map(backup => ({ ...backup }));
	}
	async resolve(resource: URI, typeId?: string): Promise<WorkingCopyBackup | undefined> {
		const backup = typeId === undefined
			? newestWorkingCopyBackup([...this.backups.values()].filter(backup => backup.resource.toString() === resource.toString()))
			: this.backups.get(workingCopyBackupKey(resource, typeId)) ?? this.backups.get(workingCopyBackupKey(resource));
		return backup && { ...backup };
	}
	claimLegacyBackup(backup: WorkingCopyBackup, typeId: string): void {
		const legacy = this.backups.get(workingCopyBackupKey(backup.resource));
		if (!backup.typeId && legacy?.content === backup.content && legacy.updatedAt === backup.updatedAt) {
			this.legacyClaims.set(workingCopyBackupKey(backup.resource, typeId), legacy);
		}
	}

	async store(backup: WorkingCopyBackup): Promise<void> {
		const key = workingCopyBackupKey(backup.resource, backup.typeId);
		this.backups.set(key, { ...backup });
		this.retireLegacy(backup.resource, key);
	}

	async delete(resource: URI, typeId?: string): Promise<void> {
		const key = workingCopyBackupKey(resource, typeId);
		this.backups.delete(key);
		this.retireLegacy(resource, key);
	}

	private retireLegacy(resource: URI, key: string): void {
		const legacy = this.legacyClaims.get(key);
		const legacyKey = workingCopyBackupKey(resource);
		if (legacy && this.backups.get(legacyKey) === legacy) this.backups.delete(legacyKey);
		this.legacyClaims.delete(key);
	}

	switchWorkspace(workspaceId: string): void {
		this.assertNotDisposed();
		this.legacyClaims.clear();
		this.workspaceId = workspaceId;
	}
	protected override disposeCore(): void { this.workspaces.clear(); super.disposeCore(); }
}

export function workingCopyBackupKey(resource: URI, typeId?: string): string {
	return JSON.stringify([resource.toString(), typeId ?? '']);
}

function newestWorkingCopyBackup(backups: readonly WorkingCopyBackup[]): WorkingCopyBackup | undefined {
	return backups.reduce<WorkingCopyBackup | undefined>((latest, backup) => !latest || backup.updatedAt > latest.updatedAt ? backup : latest, undefined);
}
