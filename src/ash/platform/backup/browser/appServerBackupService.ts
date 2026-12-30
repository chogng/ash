import { URI } from '../../../base/common/uri.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { AppServerRemoteError } from '../../agentHost/common/appServerError.js';
import { APP_SERVER_METHODS, type BackupListPageResult, type BackupRecordDto } from '../../../../../.build/protocol/typescript/index.js';
import { BackupError, type IBackupContent, type IBackupRecord, type IBackupService, type IBackupWorkspace, type IBackupRevision } from '../common/backup.js';

/** Uses the renderer's existing connection; backups survive that connection's lifetime. */
export class AppServerBackupService implements IBackupService {
	declare readonly _serviceBrand: undefined;
	constructor(private readonly client: AppServerProtocolClient, private readonly clientId: string) { }

	async getWorkspaces(): Promise<readonly IBackupWorkspace[]> {
		await this.client.whenReady();
		const result = await this.client.request(APP_SERVER_METHODS['backup/workspaces'], { clientId: this.clientId }).catch(explain);
		return result.workspaces.map(workspace => ({ id: workspace.id, folders: workspace.folders.map(folder => URI.parse(folder)), ...(workspace.configuration ? { configuration: URI.parse(workspace.configuration) } : {}), ...(workspace.remoteAuthority ? { remoteAuthority: workspace.remoteAuthority } : {}) }));
	}

	async list(workspaceId: string): Promise<readonly IBackupRecord[]> {
		const backups: IBackupRecord[] = [];
		let afterResource: string | null = null;
		let afterTypeId: string | undefined;
		do {
			await this.client.whenReady();
			const result: BackupListPageResult = await this.client.request(APP_SERVER_METHODS['backup/listPage'], { clientId: this.clientId, workspaceId, afterResource, ...(afterTypeId !== undefined ? { afterTypeId } : {}) }).catch(async error => {
				// Older servers expose only the original list contract.
				if (afterResource === null && error instanceof AppServerRemoteError && error.code === -32601) {
					const legacy = await this.client.request(APP_SERVER_METHODS['backup/list'], { clientId: this.clientId, workspaceId }).catch(explain);
					return { ...legacy, nextResource: null };
				}
				return explain(error);
			});
			backups.push(...result.backups.map(revive));
			if (result.nextResource !== null) {
				const last = result.backups.at(-1)?.content;
				if ((result.nextResource === afterResource && result.nextTypeId === afterTypeId)
					|| last?.resource !== result.nextResource
					|| (result.nextTypeId !== undefined && (last.typeId ?? '') !== result.nextTypeId)) throw new BackupError('failed');
			}
			afterResource = result.nextResource;
			afterTypeId = result.nextTypeId;
		} while (afterResource !== null);
		return backups;
	}

	async read(workspaceId: string, resource: URI, typeId?: string): Promise<IBackupRecord | undefined> {
		await this.client.whenReady();
		const key = resource.toString();
		const { backup } = await this.client.request(APP_SERVER_METHODS['backup/read'], { clientId: this.clientId, workspaceId, resource: key, ...(typeId !== undefined ? { typeId } : {}) }).catch(explain);
		if (backup && (backup.content.resource !== key || (typeId !== undefined && (backup.content.typeId ?? '') !== typeId))) {
			throw new BackupError('failed');
		}
		return backup ? revive(backup) : undefined;
	}

	async store(workspace: IBackupWorkspace, content: IBackupContent, expectedRevision?: string): Promise<IBackupRecord> {
		// Development replacement can overlap window shutdown. Wait before sending;
		// a write whose reply was lost must still fail rather than be replayed.
		await this.client.whenReady();
		return revive(await this.client.request(APP_SERVER_METHODS['backup/write'], {
			clientId: this.clientId,
			workspace: { id: workspace.id, folders: workspace.folders.map(folder => folder.toString()), configuration: workspace.configuration?.toString() ?? null, remoteAuthority: workspace.remoteAuthority ?? null },
			content: { ...content, resource: content.resource.toString() }, expectedRevision: expectedRevision ?? null,
		}).catch(explain));
	}

	async move(sourceWorkspaceId: string, workspace: IBackupWorkspace, backups: readonly IBackupRevision[]): Promise<readonly IBackupRevision[]> {
		await this.client.whenReady();
		const result = await this.client.request(APP_SERVER_METHODS['backup/move'], {
			clientId: this.clientId, sourceWorkspaceId,
			workspace: { id: workspace.id, folders: workspace.folders.map(folder => folder.toString()), configuration: workspace.configuration?.toString() ?? null, remoteAuthority: workspace.remoteAuthority ?? null },
			backups: backups.map(backup => ({ resource: backup.resource.toString(), revision: backup.revision, ...(backup.typeId ? { typeId: backup.typeId } : {}) })),
		}).catch(explain);
		return result.backups.map(backup => ({ resource: URI.parse(backup.resource), revision: backup.revision, ...(backup.typeId ? { typeId: backup.typeId } : {}) }));
	}

	async discard(workspaceId: string, resource: URI, expectedRevision: string, typeId?: string): Promise<void> {
		await this.client.whenReady();
		await this.client.request(APP_SERVER_METHODS['backup/discard'], { clientId: this.clientId, workspaceId, resource: resource.toString(), expectedRevision, ...(typeId ? { typeId } : {}) }).catch(explain);
	}
}

function revive(record: BackupRecordDto): IBackupRecord {
	return { ...record, content: { ...record.content, resource: URI.parse(record.content.resource) } };
}

function explain(error: unknown): never {
	if (error instanceof AppServerRemoteError) {
		switch (error.errorName) {
			case 'BackupRevisionConflict': throw new BackupError('conflict');
			case 'BackupUnavailable': throw new BackupError('unavailable');
			case 'BackupOperationFailed': throw new BackupError('failed');
		}
	}
	throw error;
}
