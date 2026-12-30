import { raceCancellationError, ResourceQueue, TaskQueue } from '../../../../base/common/async.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { getMediaOrTextMime } from '../../../../base/common/mime.js';
import { AbstractDisposable, Disposable } from '../../../../base/common/lifecycle.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { FileKind, FileSystemProviderErrorCode, toFileSystemProviderErrorCode, type IFileService } from '../../../../platform/files/common/files.js';
import { isProjectMaterialFilename, projectMaterialFilesKey, projectMaterialFilesScheme, type ProjectMaterialFilesDirectory } from '../../../../platform/projects/common/projectMaterialFiles.js';
import type { ProjectMaterial } from '../../../../platform/projects/common/projectService.js';
import { EditorPanes } from '../../../../workbench/browser/editor.js';
import type { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';

export function isPreviewableProjectFile(name: string): boolean {
	const resource = URI.file(name.startsWith('/') ? name : '/' + name);
	return EditorPanes.getEditorPanesForInput({ resource, contentType: getMediaOrTextMime(name) }).some(pane => pane.resourceEditor);
}

export async function openProjectFile(editors: IEditorService, resource: URI, readOnly: boolean): Promise<void> {
	if (isPreviewableProjectFile(resource.path)) {
		await editors.openEditor({ resource, showBreadcrumbs: false, readOnly: true }, {}, 'modalGroup');
		return;
	}
	await editors.openEditor({ resource, ...(readOnly && { readOnly, showBreadcrumbs: false }) });
}

export function projectMaterialId(material: ProjectMaterial): string {
	if (material.kind === 'text') return `text:${material.id}`;
	const resource = material.resource.toString();
	// Include the import size to distinguish previews from legacy path-only copies.
	return material.kind === 'file' ? JSON.stringify([resource, material.sizeBytes]) : resource;
}

export function projectMaterialFile(material: Extract<ProjectMaterial, { kind: 'file'; }>): { id: string; name: string; } {
	// The displayed project label can change independently of the source and its managed copy.
	return { id: projectMaterialId(material), name: basename(material.resource) || material.name };
}

export async function resolveProjectFileReference(files: IFileService, copies: ProjectMaterialFiles | undefined,
	material: Extract<ProjectMaterial, { kind: 'file'; }>, isCurrent: () => boolean): Promise<URI> {
	const file = projectMaterialFile(material);
	if (!copies) return material.resource;
	const stat = await files.stat(material.resource).catch(() => undefined);
	if (stat?.kind === FileKind.File) return material.resource;
	if (!isCurrent()) throw new CancellationError();
	// Keep saved copies accessible even after the matching preview extension is disabled.
	if (!isPreviewableProjectFile(file.name)) return await copies.read(file, resource => resource) ?? material.resource;
	return copies.ensure(file, undefined);
}

interface CopyActivity {
	cancellation: AbortController;
	users: number;
	removal?: Promise<void>;
}

/** Coordinates each managed URI across all material views and commands in the window. */
export class ProjectMaterialFileOperations extends Disposable {
	private readonly queue = this._register(new ResourceQueue());
	private readonly activities = new Map<string, CopyActivity>();

	constructor(private readonly files: IFileService) { super(); }

	ensure(target: URI, scope: AbortSignal, download: ((signal: AbortSignal) => Promise<Blob>) | undefined): Promise<URI> {
		return this.use(target, scope, async signal => {
			const alreadySaved = await this.isFile(target);
			signal.throwIfAborted();
			if (alreadySaved) return target;
			if (!download) throw new Error(localize('projects.localFileOffline', 'This project file is unavailable offline.'));
			const blob = await raceCancellationError(download(signal), signal);
			const bytes = new Uint8Array(await blob.arrayBuffer());
			signal.throwIfAborted();
			try {
				await this.files.writeFileBytes(target, bytes);
			} catch (error) {
				signal.throwIfAborted();
				if (toFileSystemProviderErrorCode(error as Error) !== FileSystemProviderErrorCode.FileExists || !await this.isFile(target)) throw error;
			}
			signal.throwIfAborted();
			return target;
		});
	}

	read<T>(target: URI, scope: AbortSignal, read: (resource: URI) => Promise<T> | T): Promise<T | undefined> {
		return this.use(target, scope, async signal => {
			const exists = await this.isFile(target);
			signal.throwIfAborted();
			return exists ? read(target) : undefined;
		});
	}

	remove(target: URI, purge: (resource: URI) => Promise<void>): Promise<void> {
		if (this.isDisposed) return Promise.reject(new CancellationError());
		const key = target.toString();
		const activity = this.activity(key);
		if (!activity.removal) {
			// Invalidate requests already waiting for this URI. Let an issued write finish before deleting its bytes.
			activity.removal = Promise.resolve().then(() => {
				activity.cancellation.abort(new CancellationError());
				return this.queue.queueFor(target, async () => {
					await purge(target);
					await this.files.delete(target, 'ignore', 'fileOrEmptyDirectory');
				});
			}).finally(() => {
				activity.removal = undefined;
				activity.cancellation = new AbortController();
				this.release(key, activity);
			});
		}
		return activity.removal;
	}

	private async use<T>(target: URI, scope: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
		scope.throwIfAborted();
		if (this.isDisposed) throw new CancellationError();
		const key = target.toString();
		const activity = this.activity(key);
		if (activity.removal) throw new CancellationError();
		const signal = AbortSignal.any([scope, activity.cancellation.signal]);
		activity.users++;
		const operation = this.queue.queueFor(target, async () => {
			signal.throwIfAborted();
			return run(signal);
		}).finally(() => {
			activity.users--;
			this.release(key, activity);
		});
		return raceCancellationError(operation, signal);
	}

	private activity(key: string): CopyActivity {
		let activity = this.activities.get(key);
		if (!activity) {
			activity = { cancellation: new AbortController(), users: 0 };
			this.activities.set(key, activity);
		}
		return activity;
	}

	private release(key: string, activity: CopyActivity): void {
		if (!activity.users && !activity.removal) this.activities.delete(key);
	}

	override dispose(): void {
		for (const activity of this.activities.values()) activity.cancellation.abort(new CancellationError());
		super.dispose();
	}

	private async isFile(resource: URI): Promise<boolean> {
		try {
			if ((await this.files.stat(resource)).kind === FileKind.File) return true;
			throw new Error(localize('projects.localFileConflict', 'The project file path is occupied by another item.'));
		} catch (error) {
			if (toFileSystemProviderErrorCode(error as Error) === FileSystemProviderErrorCode.FileNotFound) return false;
			throw error;
		}
	}
}

/** A caller-owned scope for downloading and accessing a project's local copies. */
export class ProjectMaterialFiles extends AbstractDisposable {
	private readonly downloads = new TaskQueue();
	private readonly controller = new AbortController();

	constructor(
		private readonly operations: ProjectMaterialFileOperations,
		private readonly directory: ProjectMaterialFilesDirectory,
		private readonly projectKey: string,
	) { super(); }

	ensure(file: { readonly id: string; readonly name: string; }, download: ((signal: AbortSignal) => Promise<Blob>) | undefined): Promise<URI> {
		return this.operations.ensure(this.resource(file), this.controller.signal, download && (signal => this.downloads.schedule(() => {
			signal.throwIfAborted();
			return raceCancellationError(download(signal), signal);
		})));
	}

	remove(file: { readonly id: string; readonly name: string; }, purge: (resource: URI) => Promise<void>): Promise<void> {
		return this.operations.remove(this.resource(file), purge);
	}

	read<T>(file: { readonly id: string; readonly name: string; }, read: (resource: URI) => Promise<T> | T): Promise<T | undefined> {
		return this.operations.read(this.resource(file), this.controller.signal, read);
	}

	private resource(file: { readonly id: string; readonly name: string; }): URI {
		// Leave room for the disk provider's atomic write suffix and preserve the file's editor type.
		const extension = /\.[a-z0-9]{1,16}$/iu.exec(file.name)?.[0] ?? '';
		const name = isProjectMaterialFilename(file.name) ? file.name : `file${extension}`;
		return URI.from({
			scheme: projectMaterialFilesScheme,
			authority: this.directory.authority,
			path: `/${projectMaterialFilesKey(this.projectKey)}/${projectMaterialFilesKey(file.id)}/${name}`,
		});
	}

	public localResource(resource: URI): URI { return URI.joinPath(this.directory.root, resource.path); }

	public existing(file: { readonly id: string; readonly name: string; }): Promise<URI | undefined> {
		return this.read(file, resource => resource);
	}

	protected override disposeCore(): void {
		this.controller.abort(new CancellationError());
		this.downloads.clearPending();
	}
}
