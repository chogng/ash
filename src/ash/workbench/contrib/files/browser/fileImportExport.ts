import { triggerDownload } from '../../../../base/browser/fileAccess.js';
import { basename, dirname, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { listenStream } from '../../../../base/common/stream.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../base/common/cancellation.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { IDesktopFileDownloadService } from '../../../../platform/files/common/diskFileSystemProviderClient.js';
import { FileKind, FileNotFoundError, FileSystemProviderCapabilities, type IFileEntry, IFileService } from '../../../../platform/files/common/files.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkingCopyFileService } from '../../../services/workingCopy/common/workingCopyFileService.js';
import { IFilesConfigurationService } from '../../../services/filesConfiguration/common/filesConfigurationService.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';

/** Imports a local file through the workspace provider with backpressure and cancellable progress. */
export async function importLocalFile(files: IFileService, progressService: IProgressService, target: URI, file: File, lifetime: CancellationToken): Promise<boolean> {
	using cancellation = new CancellationTokenSource(lifetime);
	try {
		await progressService.withProgress({
			location: ProgressLocation.Notification,
			title: localize('files.import.progress', 'Importing {0}', file.name),
			cancellable: true,
		}, async progress => {
			async function* chunks(): AsyncIterable<Uint8Array> {
				const reader = file.stream().getReader();
				try {
					while (true) {
						const chunk = await raceCancellationError(reader.read(), cancellation.token);
						if (chunk.done) return;
						yield chunk.value;
						progress.report({ increment: chunk.value.byteLength, total: file.size });
					}
				} finally {
					await reader.cancel().catch(() => undefined);
					reader.releaseLock();
				}
			}
			await files.importFile(target, chunks(), file.size, cancellation.token);
		}, () => cancellation.cancel());
		return true;
	} catch (error) {
		if (cancellation.token.isCancellationRequested && isCancellationError(error)) return false;
		throw error;
	}
}

export async function copyFileWithProgress(files: IFileService, progressService: IProgressService, source: URI, target: URI, lifetime: CancellationToken): Promise<boolean> {
	using cancellation = new CancellationTokenSource(lifetime);
	const nativeCopy = source.scheme === target.scheme && files.hasCapability(source, FileSystemProviderCapabilities.FileFolderCopy);
	try {
		await progressService.withProgress({
			location: ProgressLocation.Notification,
			title: localize('files.copy.progress', 'Copying {0}', basename(source)),
			cancellable: !nativeCopy,
			delay: 500,
		}, progress => files.copy(source, target, cancellation.token, (increment, total) => progress.report({ increment, total })), () => cancellation.cancel());
		return !cancellation.token.isCancellationRequested;
	} catch (error) {
		if (cancellation.token.isCancellationRequested && isCancellationError(error)) return false;
		throw error;
	}
}

/** A regular copy keeps both items, including a folder duplicated in its own parent. */
export async function availablePasteTarget(files: IFileService, directory: URI, name: string): Promise<URI> {
	const dot = name.lastIndexOf('.');
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const extension = dot > 0 ? name.slice(dot) : '';
	for (let index = 0; index < 10_000; index++) {
		const candidate = directory.joinPathSegment(index === 0 ? name : `${stem} copy${index === 1 ? '' : ` ${index}`}${extension}`);
		if (!await existingKind(files, candidate)) return candidate;
	}
	throw new Error(localize({ bundle: 'ash', key: 'files.pasteNoName' }, 'Could not find an available file name.'));
}

async function existingKind(files: IFileService, resource: URI): Promise<FileKind | undefined> {
	try { return (await files.stat(resource)).kind; }
	catch (error) { if (error instanceof FileNotFoundError) return undefined; throw error; }
}

export async function canMergeFolders(files: IFileService, source: URI, target: URI): Promise<boolean> {
	if (extUriBiasedIgnorePathCase.isEqualOrParent(source, target) || extUriBiasedIgnorePathCase.isEqualOrParent(target, source)) return false;
	return await existingKind(files, target) === FileKind.Directory && await existingKind(files, source) === FileKind.Directory;
}

export enum FolderConflictChoice {
	Merge,
	Replace,
	Cancel,
}

export async function confirmMergeOrReplace(dialogs: IDialogService, folders: readonly URI[], token?: CancellationToken): Promise<FolderConflictChoice> {
	const { result } = await dialogs.prompt<FolderConflictChoice>({
		token,
		message: folders.length === 1
			? localize('files.folderConflict', 'A folder named “{0}” already exists.', basename(folders[0]!))
			: localize('files.folderConflicts', '{0} folders already exist in the destination.', folders.length),
		detail: localize('files.mergeDetail', 'Merge keeps existing items and replaces items with the same name. Replace removes all contents of the destination folders.'),
		buttons: [
			{ label: localize('files.merge', 'Merge'), run: () => FolderConflictChoice.Merge },
			{ label: localize('files.replace', 'Replace'), run: () => FolderConflictChoice.Replace },
		],
	});
	return result ?? FolderConflictChoice.Cancel;
}

type FolderEdit =
	| { readonly kind: 'copy' | 'move'; readonly source: URI; readonly target: URI; readonly overwrite: boolean; }
	| { readonly kind: 'removeEmpty'; readonly source: URI; };

/** Only enumerate directories shared by both trees. Move cleanup follows the last child of each shared directory. */
export async function getMergeFileEdits(files: IFileService, sources: readonly URI[], target: URI, copy: boolean): Promise<FolderEdit[]> {
	const edits: FolderEdit[] = [];
	async function visit(source: URI, destination: URI, kind: FileKind): Promise<void> {
		const existing = await existingKind(files, destination);
		if (kind !== FileKind.Directory || existing !== FileKind.Directory) {
			edits.push({ kind: copy ? 'copy' : 'move', source, target: destination, overwrite: existing !== undefined });
			return;
		}
		for (const child of await files.readDirectory(source)) {
			await visit(child.resource, destination.joinPathSegment(child.name), child.kind);
		}
		if (!copy) edits.push({ kind: 'removeEmpty', source });
	}
	for (const source of sources) {
		const destination = target.joinPathSegment(basename(source));
		if (extUriBiasedIgnorePathCase.isEqualOrParent(source, destination) || extUriBiasedIgnorePathCase.isEqualOrParent(destination, source)) {
			throw new Error(localize('files.pasteIntoSelf', 'Cannot paste a folder into itself.'));
		}
		await visit(source, destination, (await files.stat(source)).kind);
	}
	return edits;
}

/** Ask once for the whole selection before transferring anything, including non-conflicting siblings. */
export async function resolveFolderConflicts(
	services: IInstantiationService, files: IFileService, items: readonly IFileEntry[], directory: URI, copy: boolean, token: CancellationToken,
): Promise<readonly IFileEntry[] | undefined> {
	const conflicts = new Set<IFileEntry>();
	for (const item of items) {
		if (item.kind === FileKind.Directory && await canMergeFolders(files, item.resource, directory.joinPathSegment(item.name))) conflicts.add(item);
	}
	if (token.isCancellationRequested) return undefined;
	if (!conflicts.size) return items;
	const sources = [...conflicts].map(item => item.resource);
	const transfer = services.createInstance(FolderTransfer);
	if (!await transfer.run(sources, directory, copy, token)) return undefined;
	return items.filter(item => !conflicts.has(item));
}

class FolderTransfer {
	constructor(
		@IFileService private readonly files: IFileService,
		@IDialogService private readonly dialogs: IDialogService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IWorkingCopyFileService private readonly workingCopies: IWorkingCopyFileService,
		@IFilesConfigurationService private readonly configuration: IFilesConfigurationService,
	) { }

	async run(sources: readonly URI[], directory: URI, copy: boolean, token: CancellationToken): Promise<boolean> {
		const choice = await confirmMergeOrReplace(this.dialogs, sources, token);
		if (choice === FolderConflictChoice.Cancel || token.isCancellationRequested) return false;
		// A decision about two directories does not authorize overwriting a file or link that appeared during the prompt.
		for (const source of sources) {
			if (!await canMergeFolders(this.files, source, directory.joinPathSegment(basename(source)))) {
				throw new Error(localize('files.folderConflictChanged', 'The folders named “{0}” changed. Check the source and destination and try again.', basename(source)));
			}
		}
		const edits: FolderEdit[] = choice === FolderConflictChoice.Merge
			? await getMergeFileEdits(this.files, sources, directory, copy)
			: sources.map(source => ({ kind: copy ? 'copy' : 'move', source, target: directory.joinPathSegment(basename(source)), overwrite: true }));
		if (token.isCancellationRequested) return false;
		for (const edit of edits) this.checkWritable(edit);
		for (const edit of edits) {
			if (token.isCancellationRequested) return false;
			this.checkWritable(edit);
			if (edit.kind === 'removeEmpty') {
				await this.files.delete(edit.source, 'error', 'fileOrEmptyDirectory');
			} else if (edit.kind === 'move') {
				if (!await this.workingCopies.move(edit.source, edit.target, () => this.transfer(edit, token))) return false;
			} else if (!await this.transfer(edit, token)) return false;
		}
		return true;
	}

	private checkWritable(edit: FolderEdit): void {
		if (edit.kind !== 'copy' && this.configuration.isReadonly(edit.source)) {
			throw new Error(localize('files.moveReadonly', 'Cannot move {0} because it is configured as read-only.', basename(edit.source)));
		}
		if (edit.kind !== 'removeEmpty' && (this.configuration.isReadonly(edit.target) || this.workingCopies.getDirty(edit.target).length)) {
			throw new Error(localize('files.protectedDestination', 'Cannot replace “{0}” because it is read-only or has unsaved changes.', basename(edit.target)));
		}
	}

	private async transfer(edit: Exclude<FolderEdit, { kind: 'removeEmpty'; }>, token: CancellationToken): Promise<boolean> {
		const { source, target, kind, overwrite } = edit;
		const root = this.workspace.getWorkspaceFolder(source);
		const rename = kind === 'move' && root && root.id === this.workspace.getWorkspaceFolder(target)?.id;
		if (token.isCancellationRequested) return false;
		// The provider's copy operation is exclusive. Keep the old entry recoverable until the new one is published.
		const backup = overwrite ? dirname(target).joinPathSegment('.ash-merge-' + generateUuid()) : undefined;
		if (backup) await this.files.rename(target, backup, 'error');
		if (token.isCancellationRequested) {
			if (backup) await this.files.rename(backup, target, 'error');
			return false;
		}
		try {
			if (rename) await this.files.rename(source, target, 'error');
			else await this.files.copy(source, target, token);
		} catch (error) {
			if (backup) await this.files.rename(backup, target, 'error');
			throw error;
		}
		if (backup) await this.files.delete(backup, 'error', 'recursive');
		if (kind === 'move' && !rename) {
			if (token.isCancellationRequested) return false;
			this.checkWritable(edit);
			await this.files.delete(source, 'error', 'recursive');
		}
		return true;
	}
}

/** Downloads the exact bytes of one workspace file. */
export class FileDownload {
	constructor(
		@IFileService private readonly fileService: IFileService,
		@IProgressService private readonly progressService: IProgressService,
	) { }

	public async download(resource: URI, ownerDocument: Document, desktop?: IDesktopFileDownloadService): Promise<void> {
		const name = basename(resource);
		if (!desktop) {
			const { bytes } = await this.fileService.readFileBytes(resource);
			triggerDownload(new Blob([new Uint8Array(bytes)]), name, ownerDocument);
			return;
		}
		await desktop.save(name, target => this.progressService.withProgress({
			location: ProgressLocation.Notification,
			title: localize('files.download.progress', 'Downloading {0}', name),
			cancellable: true,
		}, async progress => {
			const { value, sizeBytes } = await this.fileService.readFileStream(resource, {}, target.token);
			try {
				await new Promise<void>((resolve, reject) => listenStream(value, {
					onData: data => {
						value.pause();
						void target.write(data).then(() => {
							progress.report({ increment: data.byteLength, total: sizeBytes });
							value.resume();
						}).catch(reject);
					},
					onEnd: resolve,
					onError: reject,
				}, target.token));
				await target.finish();
			} finally {
				value.destroy();
			}
		}, target.cancel));
	}
}
