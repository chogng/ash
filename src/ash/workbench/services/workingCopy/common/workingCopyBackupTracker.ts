import { IWorkingCopyBackupService, workingCopyBackupKey } from './workingCopyBackupService.js';
import { SequencerByKey } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import { TEXT_FILE_WORKING_COPY_TYPE_ID, type IWorkingCopy } from './workingCopy.js';
import { IWorkingCopyService } from './workingCopyService.js';
import type { WorkingCopyBackup } from './workingCopyBackupService.js';
import { IWorkingCopyEditorService } from './workingCopyEditorService.js';

interface RestoreWorkingCopyOptions {
	readonly openEditor: (input: IResourceEditorInput) => Promise<IWorkingCopy | undefined>;
	readonly canRestore?: () => boolean;
}

export const IWorkingCopyBackupRestorer = createDecorator<IWorkingCopyBackupRestorer>('workingCopyBackupRestorer');

export interface IWorkingCopyBackupRestorer {
	readonly _serviceBrand: undefined;
	findWorkingCopy(backup: WorkingCopyBackup): IWorkingCopy | undefined;
	restoreBackup(backup: WorkingCopyBackup, options: RestoreWorkingCopyOptions): Promise<boolean>;
	restoreWorkingCopy(backup: WorkingCopyBackup, copy: IWorkingCopy, canRestore?: () => boolean): Promise<boolean>;
}

/** Restores into a live owner first, opening an editor only when a draft has no live copy. */
export class WorkingCopyBackupRestorer extends Disposable implements IWorkingCopyBackupRestorer {
	declare readonly _serviceBrand: undefined;
	private readonly restores = new SequencerByKey<string>();

	constructor(
		@IWorkingCopyService private readonly copies: IWorkingCopyService,
		@IWorkingCopyEditorService private readonly editors: IWorkingCopyEditorService,
		@IUriIdentityService private readonly identity: IUriIdentityService,
		@IWorkingCopyBackupService private readonly backups: IWorkingCopyBackupService,
	) { super(); }

	findWorkingCopy(backup: WorkingCopyBackup): IWorkingCopy | undefined {
		if (backup.typeId !== undefined) {
			const copy = this.copies.get({ resource: backup.resource, typeId: backup.typeId });
			return copy && matchesWorkingCopyBackup(backup, copy) ? copy : undefined;
		}
		const matching = this.copies.get(backup.resource).filter(copy => matchesWorkingCopyBackup(backup, copy));
		return matching.find(copy => copy.isDirty) ?? matching[0];
	}

	restoreBackup(backup: WorkingCopyBackup, options: RestoreWorkingCopyOptions): Promise<boolean> {
		return this.restores.queue(workingCopyBackupKey(this.identity.asCanonicalUri(backup.resource), backup.typeId), async () => {
			if (this.isDisposed || options.canRestore?.() === false) return false;
			let copy = this.findWorkingCopy(backup);
			if (!copy) {
				const handler = this.editors.getHandler(backup);
				if (!handler) return false;
				const input = await handler.createEditor(backup);
				if (this.isDisposed || options.canRestore?.() === false || this.editors.getHandler(backup) !== handler) return false;
				copy = await options.openEditor(input);
				if (this.editors.getHandler(backup) !== handler) return false;
			}
			return this.applyBackup(backup, copy, options.canRestore);
		});
	}

	restoreWorkingCopy(backup: WorkingCopyBackup, copy: IWorkingCopy, canRestore?: () => boolean): Promise<boolean> {
		return this.restores.queue(workingCopyBackupKey(this.identity.asCanonicalUri(backup.resource), backup.typeId), () => this.applyBackup(backup, copy, canRestore));
	}

	private async applyBackup(backup: WorkingCopyBackup, copy: IWorkingCopy | undefined, canRestore: (() => boolean) | undefined): Promise<boolean> {
		if (this.isDisposed || canRestore?.() === false || !copy || !matchesWorkingCopyBackup(backup, copy)) return false;
		if (!copy.isDirty) {
			await copy.restoreBackup(backup.content);
			if (!backup.typeId) this.backups.claimLegacyBackup?.(backup, copy.typeId);
		} else if (!backup.typeId && copy.backup() === backup.content) {
			this.backups.claimLegacyBackup?.(backup, copy.typeId);
		}
		return true;
	}
}

export function matchesWorkingCopyBackup(backup: WorkingCopyBackup, copy: IWorkingCopy): boolean {
	if (copy.backupKind !== backup.kind) return false;
	if (backup.typeId !== undefined) return copy.typeId === backup.typeId;
	// Older structured drafts used the format as their only domain discriminator.
	return backup.contentType === undefined || backup.contentType === copy.backupContentType
		|| (backup.kind === 'text' && copy.typeId === TEXT_FILE_WORKING_COPY_TYPE_ID && backup.contentType.startsWith('text/'));
}

registerSingleton(IWorkingCopyBackupRestorer, WorkingCopyBackupRestorer, InstantiationType.Delayed);
