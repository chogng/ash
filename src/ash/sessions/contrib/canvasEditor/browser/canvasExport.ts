import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { basename } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import type { CanvasDocument } from '../common/model/canvasDocument.js';
import type { IByteSource } from '../../../../base/common/byteStream.js';
import type { CanvasExportStream, CanvasWorkingCopy } from './canvasWorkingCopy.js';

export type CanvasExport = { title: string; filename: string; extension: string; } & (
	| { content: string; }
	| { render(document: CanvasDocument): Promise<string | Uint8Array>; }
	| { readonly pageId?: string; generate(signal: AbortSignal, report: (progress: number) => void, services: IInstantiationService): Promise<Uint8Array | CanvasExportStream>; isCurrent?(): boolean; }
);

/** One export at a time under the working copy's file operation guard. */
export class CanvasExporter extends Disposable {
	private readonly progress = this._register(new Emitter<number | undefined>());
	readonly onDidChangeProgress = this.progress.event;
	private controller?: AbortController;

	constructor(
		private readonly copy: CanvasWorkingCopy,
		private readonly lifetime: AbortSignal,
		@IFileService private readonly files: IFileService,
		@IFileDialogService private readonly dialogs: IFileDialogService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IInstantiationService private readonly services: IInstantiationService,
	) { super(); }

	cancel(): void { this.controller?.abort(); }

	async save(output: CanvasExport, currentDocument: () => boolean): Promise<void> {
		const generate = 'generate' in output ? output : undefined;
		try {
			if (generate?.pageId) {
				if (!await this.copy.loadPage(generate.pageId)) return;
			} else {
				await this.copy.loadAllPages();
			}
			if (!currentDocument()) return;
			const document = this.copy.model.value;
			const resource = await this.dialogs.showSaveDialog({ title: output.title, defaultUri: this.workspace.getWorkspace().folders[0]?.uri.joinPathSegment(output.filename), filters: [{ name: output.extension.toUpperCase(), extensions: [output.extension] }] });
			if (!resource || !currentDocument()) return;
			if ('generate' in output) {
				const controller = this.controller = new AbortController();
				const signal = AbortSignal.any([controller.signal, this.lifetime]);
				const current = () => !signal.aborted && this.copy.model.value === document && generate?.isCurrent?.() !== false;
				if (!current()) return;
				this.progress.fire(0);
				const bytes = await output.generate(signal, progress => {
					if (!current()) controller.abort();
					else this.progress.fire(progress);
				}, this.services);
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
				const content = 'render' in output ? await output.render(document) : output.content;
				if (!currentDocument()) return;
				if (typeof content === 'string') await this.files.writeFile({ resource, content });
				else await this.files.writeFileBytes(resource, content, { create: true, overwrite: true });
			}
			if (!this.lifetime.aborted) this.copy.report(localize('sessions.design.exported', 'Exported {0}', basename(resource)));
		} catch (error) {
			if (!this.lifetime.aborted && !this.controller?.signal.aborted) throw error;
		} finally {
			if (this.controller) {
				this.controller = undefined;
				this.progress.fire(undefined);
			}
		}
	}
}
