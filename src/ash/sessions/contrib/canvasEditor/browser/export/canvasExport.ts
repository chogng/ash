import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IDesktopFileDownloadService } from '../../../../../platform/files/common/diskFileSystemProviderClient.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import type { IByteSource } from '../../../../../base/common/byteStream.js';
import type { IStillProcessingService } from '../../../../../platform/media/common/stillProcessing.js';
import type { URI } from '../../../../../base/common/uri.js';
import type { CanvasKind, CanvasWorkspaceId } from '../../../canvas/common/canvasKinds.js';
import type { CanvasAssetVersion, CanvasDocument, CanvasVideoSource } from '../../../canvas/common/model/canvasDocument.js';
import type { CanvasImageSource } from '../../../canvas/browser/rendering/canvasMedia.js';

export interface CanvasExportStream extends IByteSource {
	dispose(): Promise<void>;
}

/** Document access and the save command supplied by the host of an export menu. */
export interface CanvasExportTarget {
	readonly name: string;
	readonly kind: CanvasKind;
	readonly mode: CanvasWorkspaceId;
	readonly isBusy: boolean;
	readonly stillProcessor?: IStillProcessingService;
	readonly isDisposed: boolean;
	readonly model: { readonly value: CanvasDocument; };
	getEmbeddedImageSources(document?: CanvasDocument): ReadonlyMap<string, CanvasImageSource>;
	mediaSource(version: CanvasAssetVersion | CanvasVideoSource): Promise<IByteSource>;
	exportDocument(output: CanvasExport): Promise<void>;
}

export type CanvasExport = { title: string; filename: string; extension: string; } & (
	| { content: string; }
	| { render(document: CanvasDocument, signal: AbortSignal): Promise<string | Uint8Array>; }
	| { readonly pageId?: string; generate(signal: AbortSignal, report: (progress: number) => void, services: IInstantiationService, document: CanvasDocument): Promise<Uint8Array | CanvasExportStream>; isCurrent?(): boolean; }
);

/** Saves a prepared snapshot. The host serializes writes and invalidates stale snapshots. */
export class CanvasExporter extends Disposable {
	private readonly progress = this._register(new Emitter<number | undefined>());
	readonly onDidChangeProgress = this.progress.event;
	private controller?: AbortController;

	constructor(
		private readonly lifetime: AbortSignal,
		@IFileService private readonly files: IFileService,
		@IFileDialogService private readonly dialogs: IFileDialogService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IInstantiationService private readonly services: IInstantiationService,
	) { super(); }

	cancel(): void { this.controller?.abort(); }

	async save(output: CanvasExport, document: CanvasDocument, isCurrent: () => boolean): Promise<URI | undefined> {
		const valid = () => !this.lifetime.aborted && isCurrent() && (!('generate' in output) || output.isCurrent?.() !== false);
		if (!valid()) return;
		const filters = [{ name: output.extension.toUpperCase(), extensions: [output.extension] }];
		const desktop = this.services.getOptional(IDesktopFileDownloadService);
		try {
			if (desktop) {
				return await desktop.save(output.filename, async target => {
					if (!valid()) { target.cancel(); return; }
					if ('generate' in output) {
						const controller = this.controller = new AbortController();
						using onTargetCancel = target.token.onCancellationRequested(() => controller.abort());
						const signal = AbortSignal.any([controller.signal, this.lifetime]);
						const current = () => !signal.aborted && valid();
						if (!current()) { target.cancel(); return; }
						this.progress.fire(0);
						const bytes = await output.generate(signal, progress => {
							if (!current()) controller.abort();
							else this.progress.fire(progress);
						}, this.services, document);
						if (bytes instanceof Uint8Array) {
							if (!current()) { target.cancel(); return; }
							this.controller = undefined;
							this.progress.fire(undefined);
							await target.write(VSBuffer.wrap(bytes));
							await target.finish();
						} else {
							try {
								if (!current()) { target.cancel(); return; }
								for await (const chunk of bytes.stream()) {
									if (!current()) { controller.abort(); signal.throwIfAborted(); }
									await target.write(VSBuffer.wrap(chunk));
								}
								if (!current()) { controller.abort(); signal.throwIfAborted(); }
								await target.finish();
							} finally {
								await bytes.dispose();
							}
						}
					} else {
						const content = 'render' in output ? await output.render(document, this.lifetime) : output.content;
						if (!valid()) { target.cancel(); return; }
						await target.write(typeof content === 'string' ? VSBuffer.fromString(content) : VSBuffer.wrap(content));
						if (!valid()) { target.cancel(); return; }
						await target.finish();
					}
				}, { title: output.title, filters });
			}
			const resource = await this.dialogs.showSaveDialog({ title: output.title, defaultUri: this.workspace.getWorkspace().folders[0]?.uri.joinPathSegment(output.filename), filters });
			if (!resource || !valid()) return;
			if ('generate' in output) {
				const controller = this.controller = new AbortController();
				const signal = AbortSignal.any([controller.signal, this.lifetime]);
				const current = () => !signal.aborted && valid();
				if (!current()) return;
				this.progress.fire(0);
				const bytes = await output.generate(signal, progress => {
					if (!current()) controller.abort();
					else this.progress.fire(progress);
				}, this.services, document);
				if (bytes instanceof Uint8Array) {
					if (!current()) return;
					this.controller = undefined;
					this.progress.fire(undefined);
					await this.files.writeFileBytes(resource, bytes, { create: true, overwrite: true });
				} else {
					try {
						if (!current()) return;
						using cancellation = CancellationTokenSource.fromAbortSignal(signal);
						async function* chunks(source: IByteSource) {
							for await (const chunk of source.stream()) {
								if (!current()) controller.abort();
								signal.throwIfAborted();
								yield chunk;
							}
							if (!current()) controller.abort();
							signal.throwIfAborted();
						}
						await this.files.writeFileStream(resource, chunks(bytes), cancellation.token, { sizeBytes: bytes.size, overwrite: true });
					} finally {
						await bytes.dispose();
					}
				}
			} else {
				const content = 'render' in output ? await output.render(document, this.lifetime) : output.content;
				if (!valid()) return;
				if (typeof content === 'string') await this.files.writeFile({ resource, content });
				else await this.files.writeFileBytes(resource, content, { create: true, overwrite: true });
			}
			return resource;
		} catch (error) {
			if (!this.lifetime.aborted && !this.controller?.signal.aborted) throw error;
			return undefined;
		} finally {
			if (this.controller) {
				this.controller = undefined;
				this.progress.fire(undefined);
			}
		}
	}
}
