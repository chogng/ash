import type { URI } from '../../../base/common/uri.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

/** Reopening information; the storage owner does not interpret windows or editor state. */
export interface IBackupWorkspace {
	readonly id: string;
	readonly folders: readonly URI[];
	readonly configuration?: URI;
	readonly remoteAuthority?: string;
}

export interface IBackupContent {
	readonly resource: URI;
	readonly typeId?: string;
	readonly format: string;
	readonly content: string;
}

export interface IBackupRecord {
	readonly content: IBackupContent;
	readonly revision: string;
	readonly updatedAt: number;
}

export interface IBackupRevision {
	readonly resource: URI;
	readonly typeId?: string;
	readonly revision: string;
}

export class BackupError extends Error {
	constructor(public readonly code: 'conflict' | 'unavailable' | 'failed') {
		super(`Backup ${code}`);
		this.name = 'BackupError';
	}
}

/** Profile recovery content in the host-selected client namespace, retained across connection closure. */
export interface IBackupService {
	readonly _serviceBrand: undefined;
	getWorkspaces(): Promise<readonly IBackupWorkspace[]>;
	/** Atomically moves observed records; either scope conflicting aborts the whole transaction. */
	move(sourceWorkspaceId: string, target: IBackupWorkspace, backups: readonly IBackupRevision[]): Promise<readonly IBackupRevision[]>;
	list(workspaceId: string): Promise<readonly IBackupRecord[]>;
	/** The omitted type selects the newest record. An empty string selects the legacy untyped record. */
	read(workspaceId: string, resource: URI, typeId?: string): Promise<IBackupRecord | undefined>;
	/** Resolves after durable commit. Undefined creates a record; updates require the last observed revision. */
	store(workspace: IBackupWorkspace, content: IBackupContent, expectedRevision?: string): Promise<IBackupRecord>;
	discard(workspaceId: string, resource: URI, expectedRevision: string, typeId?: string): Promise<void>;
}

export const IBackupService = createServiceIdentifier<IBackupService>('backupService');
