import type { URI } from '../../../../base/common/uri.js';
import type { LanguageWorkspaceEditEntry, LanguageTextDocumentEdit } from '../../../../editor/common/languages.js';
import { FileKind, FileNotFoundError, FileOperationNotSupportedError, FileRevisionConflictError, type IFileService } from '../../../../platform/files/common/files.js';
import { WorkspaceEditConflictError } from '../../../../editor/browser/services/bulkEditService.js';
import type { WorkingCopyFileOperation, WorkingCopyFileOperationRunner } from '../../../services/workingCopy/common/workingCopyFileService.js';
import type { IWorkingCopy } from '../../../services/workingCopy/common/workingCopy.js';
import { localize } from '../../../../nls.js';

interface FileOperation {
	readonly entry: Exclude<LanguageWorkspaceEditEntry, LanguageTextDocumentEdit>;
	readonly applies: boolean;
	readonly sourceBefore?: string;
	readonly sourceRevision?: string;
	readonly sourceBytes?: Uint8Array;
	readonly targetBefore?: string;
	readonly targetBytes?: Uint8Array;
	readonly binaryCreate?: { readonly contents: Uint8Array; readonly before?: Uint8Array; };
}

export function sameFileBytes(actual: Uint8Array, expected: Uint8Array): boolean {
	return actual.length === expected.length && actual.every((byte, index) => byte === expected[index]);
}

/** File steps use serialized contents so their inverse preserves BOM and line endings. */
export class BulkFileEdits {
	private readonly sourceCopies: readonly WeakRef<IWorkingCopy>[];

	constructor(
		private readonly operation: FileOperation,
		private readonly files: IFileService,
		private readonly inverses: ((execute?: WorkingCopyFileOperationRunner) => Promise<void>)[],
		private readonly execute: WorkingCopyFileOperationRunner,
		sourceCopies: readonly IWorkingCopy[],
	) {
		this.sourceCopies = sourceCopies.map(copy => new WeakRef(copy));
	}

	public async apply(): Promise<readonly URI[]> {
		const operation = this.operation;
		if (!operation.applies) {
			return [];
		}
		const entry = operation.entry;
		switch (entry.kind) {
			case 'create': {
				if (operation.binaryCreate) {
					const { contents, before } = operation.binaryCreate;
					const revision = before && await this.assertFileBytes(entry.resource, before);
					await this.files.writeFileBytes(entry.resource, contents, { create: !before, overwrite: !!before, expectedRevision: revision });
					this.inverses.push(async execute => {
						if (before) {
							const revision = await this.assertFileBytes(entry.resource, contents);
							await this.files.writeFileBytes(entry.resource, before, { create: false, overwrite: true, expectedRevision: revision });
						} else {
							await this.deleteCreated(entry.resource, execute, () => this.assertFileBytes(entry.resource, contents));
						}
					});
					return [entry.resource];
				}
				await this.files.createFile(entry.resource, entry.existing);
				let written = '';
				this.inverses.push(async execute => {
					if (operation.targetBefore === undefined) {
						await this.deleteCreated(entry.resource, execute, () => this.assertFileText(entry.resource, written));
					} else {
						await this.assertFileText(entry.resource, written);
						await this.files.writeFile({ resource: entry.resource, content: operation.targetBefore });
					}
				});
				if (entry.contents !== undefined) {
					const empty = await this.files.readFile(entry.resource);
					await this.files.writeFile({ resource: entry.resource, content: entry.contents, expectedRevision: empty.revision });
					written = entry.contents;
				}
				return [entry.resource];
			}
			case 'rename': {
				// Preflight already skipped ignored targets. A new collision invalidates this transaction.
				await this.run(this.execute, { operation: 'move', source: entry.source, target: entry.target }, async () => {
					await this.assertFileState(entry.source, operation.sourceBefore, operation.sourceBytes);
					await this.assertFileState(entry.target, operation.targetBefore, operation.targetBytes);
					await this.files.rename(entry.source, entry.target, entry.existing === 'ignore' ? 'error' : entry.existing);
				});
				this.inverses.push(async execute => {
					// A later delete may have left the original editor in place at the undo target.
					const preserveTargetCopies = this.sourceCopies.map(reference => reference.deref()).filter(copy => copy !== undefined);
					await this.run(execute, { operation: 'move', source: entry.target, target: entry.source, preserveTargetCopies }, async () => {
						await this.assertFileState(entry.target, operation.sourceBefore, operation.sourceBytes);
						await this.assertFileText(entry.source, undefined);
						await this.files.rename(entry.target, entry.source, 'error');
						if (operation.targetBytes || operation.targetBefore !== undefined) {
							await this.files.writeFileBytes(entry.target, operation.targetBytes ?? new TextEncoder().encode(operation.targetBefore));
						}
					});
				});
				return [entry.source, entry.target];
			}
			case 'delete': {
				const bytes = operation.sourceBytes ?? new TextEncoder().encode(operation.sourceBefore);
				const applied = await this.execute({ operation: 'delete', resource: entry.resource }, async () => {
					try {
						// Earlier steps may have created this version. Bind it to a provider
						// revision after verifying that it matches the preflight contents.
						const revision = operation.sourceRevision ?? await this.assertFileBytes(entry.resource, bytes);
						await this.files.deleteFileIfUnchanged(entry.resource, revision);
					} catch (error) {
						if (entry.missing === 'ignore' && error instanceof FileNotFoundError) {
							return false;
						}
						if (error instanceof FileRevisionConflictError || error instanceof WorkspaceEditConflictError) {
							throw new WorkspaceEditConflictError(
								localize('bulkEdit.deleteConflict', 'The file changed before it could be deleted: {0}', entry.resource.path),
								{ cause: error },
							);
						}
						if (error instanceof FileOperationNotSupportedError) {
							throw new Error(
								localize('bulkEdit.deleteUnavailable', 'The file provider cannot safely delete this file as part of a workspace edit: {0}', entry.resource.path),
								{ cause: error },
							);
						}
						throw error;
					}
					return true;
				});
				if (!applied) return [];
				this.inverses.push(async execute => {
					await this.run(execute, { operation: 'create', resource: entry.resource }, async () => {
						await this.files.writeFileBytes(entry.resource, bytes);
					});
				});
				return [entry.resource];
			}
		}
	}

	private deleteCreated(resource: URI, execute: WorkingCopyFileOperationRunner | undefined, assertUnchanged: () => Promise<unknown>): Promise<void> {
		return this.run(execute, { operation: 'delete', resource }, async () => {
			await assertUnchanged();
			await this.files.delete(resource, 'ignore', 'fileOrEmptyDirectory');
		});
	}

	private async run(execute: WorkingCopyFileOperationRunner | undefined, operation: WorkingCopyFileOperation, apply: () => Promise<void>): Promise<void> {
		if (execute) {
			await execute(operation, async () => {
				await apply();
				return true;
			});
		} else {
			await apply();
		}
	}

	private async assertFileState(resource: URI, text: string | undefined, bytes: Uint8Array | undefined): Promise<void> {
		if (bytes) await this.assertFileBytes(resource, bytes);
		else await this.assertFileText(resource, text);
	}

	private async assertFileBytes(resource: URI, expected: Uint8Array): Promise<string> {
		const actual = await this.files.readFileBytes(resource);
		if (!sameFileBytes(actual.bytes, expected)) {
			throw new WorkspaceEditConflictError(`Workspace edit target '${resource.toString()}' changed before replacement`);
		}
		return actual.revision;
	}

	private async assertFileText(resource: URI, expected: string | undefined): Promise<void> {
		let actual: string | undefined;
		try {
			if ((await this.files.stat(resource)).kind !== FileKind.File) {
				throw new WorkspaceEditConflictError(`Workspace edit target '${resource.toString()}' is no longer a regular file`);
			}
			actual = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode((await this.files.readFileBytes(resource)).bytes);
		} catch (error) {
			if (!(error instanceof FileNotFoundError)) {
				throw error;
			}
		}
		if (actual !== expected) {
			throw new WorkspaceEditConflictError(`Workspace edit target '${resource.toString()}' changed before replacement`);
		}
	}
}
