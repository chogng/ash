import { Disposable, Emitter, Event, URI, VSBuffer, assert, basename, decodeBase64, encodeBase64, extname, findLast, isValidBasename, structuralEquals, toDisposable } from '../../../sdk/builtin-editor/base.js';
import { localize } from '../../../sdk/builtin-editor/nls.js';
import { type IPdfDocument, IPdfService, type PdfAnnotationEdit, type PdfOutlineEntry, type PdfPage, type PdfRasterImage, type PdfRasterRegion, type PdfRegionRaster, type PdfSearchRequest, type PdfSearchResult } from '../../../sdk/builtin-editor/pdf.js';
import { FileRevisionConflictError, FileSystemProviderErrorCode, IFileDialogService, IFileService, toFileSystemProviderErrorCode } from '../../../sdk/builtin-editor/services.js';
import { type IResourceEditorInput, type ISaveOptions } from '../../../sdk/builtin-editor/workbench.js';
import { type IWorkingCopy } from '../../../sdk/builtin-editor/workingCopies.js';
import type { PdfProcessOperation, PdfProcessResult } from '../../../sdk/builtin-editor/pdf.js';

export interface IPdfEditorInput extends IResourceEditorInput {
	/** Present the reader while its source and first page load. */
	readonly backgroundLoad?: { readonly prepareSource?: (signal: AbortSignal) => Promise<void>; };
}

/** Other panes can paint the same edit on a matching base without another native render. */
export interface PdfAnnotationPatch {
	readonly previousVersion: number;
	readonly page: PdfPage;
	readonly image: Promise<Uint8Array>;
}

interface PdfEdit { readonly page: number; readonly edit: PdfAnnotationEdit; readonly dimension?: number; }
interface PdfSourceAnnotation { readonly kind: 'source'; readonly index: number; readonly contents?: string; }
interface PdfPageAnnotationSource { readonly annotations: readonly PdfSourceAnnotation[]; readonly truncated: boolean; }
type PdfAnnotationValue = PdfSourceAnnotation | (Exclude<PdfAnnotationEdit, { kind: 'delete' | 'update'; }> & { readonly contents: string; });

interface PdfCheckpoint { readonly source: Uint8Array; readonly editCount: number; }
interface PdfRebuild { readonly document: IPdfDocument; readonly page: PdfPage; readonly checkpoint: PdfCheckpoint | undefined; }
interface PdfBackup {
	readonly source: Uint8Array;
	readonly edits: PdfEdit[];
	readonly revision?: string;
	readonly savedEdits?: readonly PdfEdit[];
	readonly copyOnly: boolean;
}

const backupVersion = 2;
const maxBackupEdits = 1000;
const maxPdfBytes = 64 * 1024 * 1024;
const maxResidentOriginalBytes = 1024 * 1024;

/** Owns the editor's draft, undo history and file revision; the native session is a derived snapshot. */
export class PdfDocumentModel extends Disposable implements IWorkingCopy {
	static readonly WORKING_COPY_TYPE_ID = 'pdf';
	public readonly typeId = PdfDocumentModel.WORKING_COPY_TYPE_ID;
	public readonly backupKind = 'structuredDocument';
	public readonly backupContentType = 'application/pdf';
	public get backupLabel(): string | undefined { return this.input.label; }
	private readonly changed = this._register(new Emitter<number | PdfAnnotationPatch | 'state' | 'reset'>());
	/** A page edit invalidates that page only. A new source invalidates all page pixels. */
	public readonly onDidChangeDocument = this.changed.event;
	public readonly onDidChangeContent = Event.map(this.changed.event, () => undefined);
	private readonly reverted = this._register(new Emitter<void>());
	public readonly onDidRevert = this.reverted.event;
	public readonly onDidChangeDirty = this.onDidChangeContent;
	public readonly onDidChangeExternalChange = this.onDidChangeContent;
	private readonly lifetime = new AbortController();
	private document: IPdfDocument | undefined;
	private rasterPrefetch: AbortController | undefined;
	private pendingEdits = 0;
	private source: Uint8Array | undefined;
	private fileRevision: string | undefined;
	private sourceFileReadOnly = false;
	private sourceUnavailable = false;
	private edits: PdfEdit[] = [];
	private undone: PdfEdit[] = [];
	private savedEdits: readonly PdfEdit[] | undefined = [];
	// Only edited pages need an annotation baseline, independent of their raster size or cache lifetime.
	private sourceAnnotations = new Map<number, PdfPageAnnotationSource>();
	private readonly dirtyPages = new Set<number>();
	// The worker supplies appearance bounds even for imported ink and rotated annotations.
	private readonly historyStates = new WeakMap<PdfEdit, { version: number; region?: PdfRasterRegion; }>();
	private nextVersion = 0;
	private readonly pageVersions = new Map<number, number>();
	private checkpoint: PdfCheckpoint | undefined;
	private failedRecovery: { readonly content: string; readonly error: unknown; } | undefined;
	private pending: Promise<unknown> = Promise.resolve();
	public current: PdfPage | undefined;
	public hasExternalChange = false;

	constructor(
		private readonly input: IPdfEditorInput,
		@IFileService private readonly files: IFileService,
		@IPdfService private readonly pdf: IPdfService,
		@IFileDialogService private readonly dialogs: Pick<IFileDialogService, '_serviceBrand' | 'showSaveDialog'>,
	) {
		super();
		this._register(toDisposable(() => { this.lifetime.abort(); this.document?.dispose(); }));
	}

	public get resource(): URI { return this.input.resource; }
	public get isDirty(): boolean {
		// A backup without a saved history still represents an unsaved draft.
		return this.failedRecovery !== undefined || this.savedEdits === undefined || this.dirtyPages.size > 0;
	}
	public get canUndo(): boolean { return this.edits.length > 0; }
	public get canRedo(): boolean { return this.undone.length > 0; }
	public get savesCopy(): boolean { return this.sourceFileReadOnly || this.sourceUnavailable || this.input.initialBytes !== undefined; }
	public get recoveryError(): unknown { return this.failedRecovery?.error; }
	public get maximumRegionDimension(): number | undefined { return this.document?.maximumRegionDimension; }
	public get supportsSearch(): boolean { return !!this.document?.supportsSearch; }
	public get supportsProcessing(): boolean { return !!this.document?.supportsProcessing; }
	public get supportsPreparation(): boolean { return !!this.document?.supportsPreparation; }

	/** Capture all input identities up front. Long extension work leaves the page-render queue free. */
	public async processPdf(
		operation: PdfProcessOperation, additional: readonly PdfDocumentModel[], signal: AbortSignal,
	): Promise<{ result: PdfProcessResult; check: () => Promise<void>; }> {
		const sources = [this, ...additional].map(model => ({ model, sha256: model.current?.sha256, document: model.document }));
		const lifetime = AbortSignal.any([signal, ...sources.map(({ model }) => model.lifetime.signal)]);
		const check = async () => {
			for (const { model, sha256, document } of sources) {
				lifetime.throwIfAborted();
				if (model.isDirty) { throw new Error(localize('sessions.pdfPreview.tools.saveFirst', 'Save the PDF changes before using this tool.')); }
				if (!sha256 || !document || document.isStale || model.document !== document || await model.verifyCitation(sha256, lifetime) !== 'match') {
					throw new Error(localize('sessions.pdfPreview.tools.changed', 'A source PDF changed. Reopen it before continuing.'));
				}
			}
			lifetime.throwIfAborted();
		};
		await check();
		const primary = sources[0].document;
		if (!primary?.process || !primary.supportsProcessing) { return { result: { kind: 'unavailable' }, check }; }
		const result = await primary.process(operation, sources.slice(1).map(s => s.document!), lifetime);
		await check();
		return { result, check };
	}

	/** Processing never replaces this working copy or grants overwrite access to an existing file. */
	public async saveProcessedCopy(bytes: Uint8Array, suffix: string, check: () => Promise<void>, signal: AbortSignal): Promise<URI | undefined> {
		const stem = basename(this.resource).replace(/\.pdf$/i, '');
		const target = await this.dialogs.showSaveDialog({
			title: localize('sessions.pdfPreview.saveCopy', 'Save a copy'),
			defaultUri: URI.file(`/${isValidBasename(stem) ? stem : 'document'}-${suffix}.pdf`),
			filters: [{ name: 'PDF', extensions: ['pdf'] }],
		});
		if (!target) { return; }
		if (extname(target.path).toLowerCase() !== '.pdf') {
			throw new Error(localize('sessions.pdfPreview.tools.extension', 'Choose a new file with a .pdf extension.'));
		}
		await check();
		signal.throwIfAborted();
		await this.files.writeFileBytes(target, bytes, { create: true, overwrite: false }, signal);
		return target;
	}

	/** A saved-file citation must agree with both the working document and the current file. */
	public verifyCitation(sha256: string, signal: AbortSignal): Promise<'match' | 'draft' | 'differentVersion' | 'externalChange'> {
		return this.serialize(async () => {
			const operation = AbortSignal.any([this.lifetime.signal, signal]);
			operation.throwIfAborted();
			if (this.isDirty) { return 'draft'; }
			if (this.hasExternalChange || this.sourceUnavailable) { return 'externalChange'; }
			if (this.current?.sha256 !== sha256) { return 'differentVersion'; }
			if (this.input.initialBytes) { return 'match'; }
			const revision = await this.pdf.snapshotRevision?.(
				async owner => this.files.openReadSnapshot?.(this.resource, owner, operation), operation,
			) ?? (await this.files.readFileBytes(this.resource, { size: maxPdfBytes })).revision;
			operation.throwIfAborted();
			return revision === this.fileRevision ? 'match' : 'externalChange';
		});
	}
	public annotationVersion(page: number): number { return this.pageVersions.get(page) ?? 0; }

	public open(readBackup?: () => Promise<string | undefined>): Promise<void> {
		return this.serialize(async () => {
			const signal = this.lifetime.signal;
			try {
				if (!this.input.initialBytes) {
					const prepareSource = this.input.backgroundLoad?.prepareSource;
					if (prepareSource) {
						await prepareSource(signal);
						signal.throwIfAborted();
					}
					const stat = await this.files.stat(this.resource);
					if (stat.sizeBytes > maxPdfBytes) { throw new Error(localize('sessions.pdfPreview.tooLarge', 'PDFs larger than 64 MiB cannot be opened.')); }
					this.sourceFileReadOnly = stat.readonly;
				}
				const { document, revision, source } = await this.openFile(signal);
				this.document = document;
				this.source = source;
				this.fileRevision = revision;
			} catch (error) {
				signal.throwIfAborted();
				const code = error instanceof Error ? toFileSystemProviderErrorCode(error) : undefined;
				if (!readBackup || (code !== FileSystemProviderErrorCode.FileNotFound && code !== FileSystemProviderErrorCode.Unavailable)) throw error;
				const content = await readBackup();
				if (content === undefined) throw error;
				const backup = parseBackup(content);
				// Response bytes can disappear with the conversation row or renderer.
				// The draft can still be reopened without acquiring a writable origin.
				if (!backup.copyOnly) throw error;
				await this.applyBackup(backup);
				this.sourceUnavailable = true;
				this.changed.fire('reset');
			}
		});
	}

	private async openFile(signal: AbortSignal): Promise<{ document: IPdfDocument; revision?: string; source?: Uint8Array; }> {
		if (this.input.initialBytes) {
			const source = this.input.initialBytes;
			return { document: await this.pdf.open(source, signal), source };
		}
		const snapshot = await this.pdf.openSnapshot?.(
			async owner => this.files.openReadSnapshot?.(this.resource, owner, signal), signal,
		);
		if (snapshot) { return snapshot; }
		const file = await this.files.readFileBytes(this.resource, { size: maxPdfBytes });
		signal.throwIfAborted();
		const document = await this.pdf.open(file.bytes, signal);
		return { document, revision: file.revision, source: file.bytes.byteLength <= maxResidentOriginalBytes ? file.bytes : undefined };
	}

	public render(number: number, edit?: PdfAnnotationEdit, preview?: { readonly dimension: number; readonly signal?: AbortSignal; readonly base?: PdfPage; }): Promise<{ page: PdfPage; bytes: Uint8Array; }> {
		return this.serialize(async () => {
			if (edit && this.failedRecovery) { throw this.failedRecovery.error; }
			const signal = preview?.signal && !edit ? AbortSignal.any([this.lifetime.signal, preview.signal]) : this.lifetime.signal;
			const checkpoint = edit ? await this.checkpointForNextEdit(signal) : undefined;
			let pendingEdit = edit;
			return this.withDocument(signal, async document => {
				// The first edit captures uncached original bytes for undo and recovery.
				const source = pendingEdit && !this.source
					? await document.export(this.current ?? await document.page(number, 1600, signal), signal)
					: this.source;
				const version = this.pageVersions.get(number) ?? 0;
				const applied = pendingEdit;
				if (applied && !this.sourceAnnotations.has(number)) {
					const base = preview?.base;
					const known = base?.page === number && base.annotationVersion === version ? base : this.current;
					const original = known?.page === number ? known : await document.page(number, 256, signal);
					this.sourceAnnotations.set(number, sourceAnnotations(original));
				}
				const dimension = preview?.dimension ?? 1600;
				const rendered = await document.page(number, dimension, signal, pendingEdit, preview?.base);
				const page = { ...rendered, annotationVersion: applied ? ++this.nextVersion : version };
				if (pendingEdit) {
					this.current = page;
					this.source = source;
					this.checkpoint = checkpoint;
					const entry = { page: number, edit: pendingEdit, ...(dimension === 1600 ? {} : { dimension }) };
					this.edits.push(entry);
					this.historyStates.set(entry, { version: page.annotationVersion, region: page.imageRegion });
					this.pageVersions.set(number, page.annotationVersion);
					this.updatePageDirty(number);
					// Recovery will replay this edit if the connection drops while reading its image.
					pendingEdit = undefined;
					this.undone = [];
				}
				const image = document.image(page, signal);
				if (applied) {
					this.changed.fire(page.imageRegion ? { previousVersion: version, page, image } : number);
				}
				const bytes = await image;
				signal.throwIfAborted();
				this.current = page;
				return { page, bytes };
			});
		}, edit ? 'edit' : 'read');
	}

	private updatePageDirty(number: number): void {
		if (!this.savedEdits) { return; }
		const saved = this.savedEdits.filter(entry => entry.page === number);
		const current = this.edits.filter(entry => entry.page === number);
		const source = this.sourceAnnotations.get(number)!;
		const savedAnnotations = editedAnnotations(source, saved);
		const currentAnnotations = editedAnnotations(source, current);
		const matches = savedAnnotations && currentAnnotations
			? structuralEquals(savedAnnotations, currentAnnotations) : structuralEquals(saved, current);
		if (matches) {
			this.dirtyPages.delete(number);
		} else {
			this.dirtyPages.add(number);
		}
	}

	/** Yield the native document to viewport and edit requests between search batches. */
	public search(request: PdfSearchRequest, signal: AbortSignal): Promise<PdfSearchResult> {
		return this.serialize(async () => {
			const operation = AbortSignal.any([this.lifetime.signal, signal]);
			return this.withDocument(operation, async document => {
				if (!document.search || !document.supportsSearch) { throw new Error(localize('sessions.pdfPreview.searchUnavailable', 'PDF search is unavailable on this connection.')); }
				return document.search(request, operation);
			});
		});
	}

	public readOutline(signal: AbortSignal): Promise<readonly PdfOutlineEntry[]> {
		return this.serialize(async () => {
			const operation = AbortSignal.any([this.lifetime.signal, signal]);
			operation.throwIfAborted();
			return this.document ? this.withDocument(operation, async document => document.outline?.(operation) ?? []) : [];
		});
	}

	public renderRegion(page: number, dimension: number, region: PdfRasterRegion, signal: AbortSignal, expectedVersion?: number): Promise<PdfRegionRaster | undefined> {
		return this.serialize(async () => {
			const operation = AbortSignal.any([this.lifetime.signal, signal]);
			operation.throwIfAborted();
			// A split editor may have committed another edit while these crops were queued.
			if (expectedVersion !== undefined && (this.pageVersions.get(page) ?? 0) !== expectedVersion) { return; }
			return this.document && this.withDocument(operation, async document => document.renderRegion?.(page, dimension, region, operation));
		});
	}

	public get supportsRegionPrefetch(): boolean { return this.pendingEdits === 0 && !!this.document?.supportsRegionPrefetch; }
	public get supportsPagePrefetch(): boolean { return this.pendingEdits === 0 && !!this.document?.supportsPagePrefetch; }

	/** Reads the current snapshot without joining the editing queue or replacing a stale document. */
	public async prefetchRaster(page: number, dimension: number, signal: AbortSignal, region?: PdfRasterRegion): Promise<PdfRasterImage | undefined> {
		const document = this.document;
		if (!(region ? this.supportsRegionPrefetch : this.supportsPagePrefetch) || !document || document.isStale || this.rasterPrefetch) { return; }
		const version = this.annotationVersion(page);
		const request = this.rasterPrefetch = new AbortController();
		const operation = AbortSignal.any([this.lifetime.signal, request.signal, signal]);
		try {
			const pixels = await document.prefetchRaster?.(page, dimension, operation, region);
			operation.throwIfAborted();
			if (this.document === document && this.annotationVersion(page) === version) { return pixels; }
		} finally {
			this.rasterPrefetch = undefined;
		}
	}

	/** Renders the working snapshot without changing the page used by editing and saving. */
	public renderThumbnail(number: number, signal: AbortSignal): Promise<PdfRasterImage & { bytes: Uint8Array; }>;
	public renderThumbnail(number: number, signal: AbortSignal, dimension: number | undefined): Promise<PdfRasterImage>;
	public renderThumbnail(number: number, signal: AbortSignal, dimension = 256): Promise<PdfRasterImage> {
		return this.serialize(async () => {
			const operation = AbortSignal.any([this.lifetime.signal, signal]);
			return this.withDocument(operation, async document => {
				// The larger moving preview can use the primary worker's local raster
				// without competing with sharp page prefetches on the second worker.
				const local = dimension > 256 ? await document.localPagePreview?.(number, dimension, operation) : undefined;
				if (local) { return local; }
				const page = await (document.pageImage?.(number, dimension, operation) ?? document.page(number, dimension, operation));
				const { width, height, widthPoints, heightPoints } = page;
				return { width, height, widthPoints, heightPoints, bytes: await document.image(page, operation) };
			});
		});
	}

	public undo(): Promise<number | PdfAnnotationPatch | undefined> {
		return this.serialize(async () => {
			const entry = this.edits.at(-1);
			if (!entry) { return; }
			if (this.failedRecovery) { throw this.failedRecovery.error; }
			// Restore the original PDF appearance stream, including imported annotations whose
			// fonts, ink paths or blend modes cannot be reconstructed from display metadata.
			const document = this.document;
			let restored: PdfPage | undefined;
			if (document?.canRestorePrevious && !document.isStale) {
				try {
					restored = await document.page(entry.page, entry.dimension ?? 1600, this.lifetime.signal, undefined, undefined, { kind: 'undo' });
				} catch (error) {
					if (!document.isStale || this.lifetime.signal.aborted) { throw error; }
				}
			}
			if (!restored) {
				this.install(await this.rebuild(this.originalSource(), this.edits.slice(0, -1), { checkpoint: this.checkpoint, target: entry }));
				restored = this.current!;
			} else if (this.checkpoint && this.checkpoint.editCount >= this.edits.length) {
				this.checkpoint = undefined;
			}
			this.edits.pop();
			this.undone.push(entry);
			const preceding = findLast(this.edits, edit => edit.page === entry.page);
			return this.publishHistory(entry, restored, preceding ? this.historyStates.get(preceding)!.version : 0);
		}, 'edit');
	}

	public redo(): Promise<number | PdfAnnotationPatch | undefined> {
		return this.serialize(async () => {
			const entry = this.undone.at(-1);
			if (!entry) { return; }
			if (this.failedRecovery) { throw this.failedRecovery.error; }
			const signal = this.lifetime.signal;
			const checkpoint = await this.checkpointForNextEdit(signal);
			const page = await this.withDocument(signal, document => document.page(entry.page, entry.dimension ?? 1600, signal, entry.edit, this.current));
			this.checkpoint = checkpoint;
			this.undone.pop();
			this.edits.push(entry);
			const state = this.historyStates.get(entry)!;
			state.region = page.imageRegion ?? state.region;
			return this.publishHistory(entry, page, state.version);
		}, 'edit');
	}

	private async publishHistory(entry: PdfEdit, rendered: PdfPage, annotationVersion: number): Promise<number | PdfAnnotationPatch> {
		const previousVersion = this.pageVersions.get(entry.page) ?? 0;
		this.pageVersions.set(entry.page, annotationVersion);
		const page = this.current = { ...rendered, annotationVersion };
		this.updatePageDirty(entry.page);
		if (!page.imageRegion) {
			this.changed.fire(entry.page);
			return entry.page;
		}
		const image = this.document!.image(page, this.lifetime.signal);
		const patch = { previousVersion, page, image };
		this.changed.fire(patch);
		// Keep the native image in the serial queue until every pane can use its bytes.
		await image.catch(() => undefined);
		return patch;
	}

	public save(signal: AbortSignal, _options?: ISaveOptions): Promise<void> {
		return this.serialize(async () => {
			if (!this.current || !this.isDirty) { return; }
			// A failed replay leaves the previously opened native snapshot in place.
			if (this.failedRecovery) { throw this.failedRecovery.error; }
			const operation = AbortSignal.any([signal, this.lifetime.signal]);
			operation.throwIfAborted();
			const target = this.savesCopy ? await this.pickCopyTarget() : this.resource;
			if (!target) { return; }
			operation.throwIfAborted();
			const bytes = await this.exportDocument(operation);
			try {
				const options = this.savesCopy ? { create: true, overwrite: false }
					: { create: false, overwrite: true, expectedRevision: this.fileRevision };
				const result = await this.files.writeFileBytes(target, bytes, options, operation);
				if (!this.savesCopy) this.fileRevision = result.revision;
				this.savedEdits = this.edits.slice();
				this.dirtyPages.clear();
				this.hasExternalChange = false; this.changed.fire('state');
			} catch (error) {
				if (error instanceof FileRevisionConflictError) { this.hasExternalChange = true; this.changed.fire('state'); }
				throw error;
			}
		});
	}

	private pickCopyTarget(): Promise<URI | undefined> {
		const name = basename(this.resource);
		const filename = !isValidBasename(name) ? 'document.pdf' : extname(name).toLowerCase() === '.pdf' ? name : `${name}.pdf`;
		return this.dialogs.showSaveDialog({
			title: localize('sessions.pdfPreview.saveCopy', 'Save a copy'),
			defaultUri: URI.file(`/${filename}`),
		});
	}

	public saveAs(resource: URI, signal: AbortSignal): Promise<void> {
		return this.serialize(async () => {
			if (!this.current) { return; }
			if (this.failedRecovery) { throw this.failedRecovery.error; }
			const operation = AbortSignal.any([signal, this.lifetime.signal]);
			const bytes = await this.exportDocument(operation);
			await this.files.writeFileBytes(resource, bytes, { create: true, overwrite: false }, operation);
		});
	}

	/** The final pane is closing. Unregistration must delete the draft's crash backup. */
	public discardChangesForClose(): void {
		this.lifetime.abort();
		this.edits = [];
		this.undone = [];
		this.dirtyPages.clear();
		this.failedRecovery = undefined;
		this.savedEdits = [];
		this.changed.fire('state');
	}

	public revert(signal: AbortSignal): Promise<void> {
		return this.serialize(async () => {
			signal.throwIfAborted();
			// A response can release its provider entry while the editor is still open.
			if (this.savesCopy && this.source && (this.sourceUnavailable || !this.failedRecovery)) {
				const saved = this.savedEdits ?? [];
				this.install(await this.rebuild(this.source, saved));
				this.edits = saved.slice();
				this.restorePageVersions();
				this.savedEdits = saved;
				this.dirtyPages.clear();
				this.undone = [];
				this.failedRecovery = undefined;
				this.reverted.fire();
				this.changed.fire('reset');
				return;
			}
			const operationSignal = AbortSignal.any([signal, this.lifetime.signal]);
			const { document, revision, source } = await this.openFile(operationSignal);
			try {
				const page = await document.page(this.current?.page ?? 1, 1600, operationSignal);
				this.install({ document, page, checkpoint: undefined });
				this.source = source; this.fileRevision = revision;
				this.edits = []; this.undone = []; this.savedEdits = [];
				this.sourceAnnotations.clear(); this.dirtyPages.clear(); this.pageVersions.clear();
				this.failedRecovery = undefined;
				this.hasExternalChange = false;
				this.reverted.fire();
				this.changed.fire('reset');
			} catch (error) { document.dispose(); throw error; }
		}, 'edit');
	}

	public backup(): string {
		// Keep the original recovery data available if replay or checkpoint export failed.
		if (this.failedRecovery) return this.failedRecovery.content;
		const editCount = this.checkpoint?.editCount ?? 0;
		const edits = this.edits.slice(editCount);
		assert(edits.length <= maxBackupEdits, 'PDF backup requires a checkpoint before exceeding its edit limit');
		// A clean working copy may have reached the save point along a different undo branch.
		const saved = this.isDirty ? this.savedEdits : this.edits;
		// A save before the checkpoint or on a different branch cannot be reached by replay from this source.
		const savedEdits = saved && saved.length >= editCount && saved.length - editCount <= maxBackupEdits
			&& structuralEquals(saved.slice(0, editCount), this.edits.slice(0, editCount)) ? saved.slice(editCount) : undefined;
		const source = this.checkpoint?.source ?? this.originalSource();
		const bytes = source.buffer instanceof ArrayBuffer ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : source.slice();
		return JSON.stringify({
			version: backupVersion,
			source: encodeBase64(VSBuffer.wrap(bytes)),
			edits,
			revision: this.fileRevision,
			savedEdits,
			copyOnly: this.savesCopy || undefined,
		});
	}

	private originalSource(): Uint8Array {
		assert(this.source, 'PDF edit history requires its original snapshot');
		return this.source;
	}

	public restoreBackup(content: string): Promise<void> {
		const backup = parseBackup(content);
		return this.serialize(async () => {
			if (this.isDirty) return;
			try {
				await this.applyBackup(backup);
			} catch (error) {
				this.failedRecovery = { content, error };
			}
			this.changed.fire('reset');
		}).catch(() => undefined);
	}

	private async applyBackup({ source, edits, revision, savedEdits }: PdfBackup): Promise<void> {
		const pages = new Set([...edits, ...(savedEdits ?? [])].map(entry => entry.page));
		const originals = new Map<number, PdfPageAnnotationSource>();
		this.install(await this.rebuild(source, edits, {
			beforeReplay: async document => {
				// Both histories address annotations in the backup source, which may be a checkpoint.
				for (const number of pages) {
					originals.set(number, sourceAnnotations(await document.page(number, 256, this.lifetime.signal)));
				}
			},
		}));
		this.sourceAnnotations = originals;
		this.source = source;
		this.fileRevision = revision;
		this.edits = edits;
		this.restorePageVersions();
		this.savedEdits = savedEdits;
		this.dirtyPages.clear();
		for (const number of originals.keys()) { this.updatePageDirty(number); }
		this.undone = [];
		this.failedRecovery = undefined;
	}

	private restorePageVersions(): void {
		this.pageVersions.clear();
		for (const entry of this.edits) { this.pageVersions.set(entry.page, this.historyStates.get(entry)!.version); }
	}

	private exportDocument(signal: AbortSignal): Promise<Uint8Array> {
		const read = (document: IPdfDocument) => document.export(this.current!, signal);
		return this.withDocument(signal, read, async () => {
			// A saved checkpoint or the original file may already contain the whole draft.
			const source = this.checkpoint?.source ?? this.source;
			if (source && this.edits.length === (this.checkpoint?.editCount ?? 0)) { return source; }
			return read(await this.restoreDocument(signal, true));
		});
	}

	private async checkpointForNextEdit(signal: AbortSignal): Promise<PdfCheckpoint | undefined> {
		if (this.edits.length - (this.checkpoint?.editCount ?? 0) < maxBackupEdits) return this.checkpoint;
		// Export before mutating the native document so an export failure leaves the last draft intact.
		const source = await this.withDocument(signal, document => document.export(this.current!, signal));
		return { source, editCount: this.edits.length };
	}

	/** Called inside the model's queue so all panes share the same replacement snapshot. */
	private async withDocument<T>(signal: AbortSignal, run: (document: IPdfDocument) => Promise<T>, recover?: () => Promise<T>): Promise<T> {
		signal.throwIfAborted();
		const document = this.document!;
		if (!document.isStale) {
			try { return await run(document); }
			catch (error) {
				signal.throwIfAborted();
				if (!document.isStale) { throw error; }
			}
		}
		return recover ? recover() : run(await this.restoreDocument(signal));
	}

	private async restoreDocument(signal: AbortSignal, forExport = false): Promise<IPdfDocument> {
		if (this.source) {
			const restored = await this.rebuild(this.source, this.edits, { checkpoint: this.checkpoint, signal, forExport });
			this.install(restored);
			return restored.document;
		}
		// A clean file can be streamed again as long as it is still the revision the reader opened.
		const { document, revision } = await this.openFile(signal);
		try {
			if (revision !== this.fileRevision) {
				throw new Error(localize('sessions.pdfPreview.sourceChanged', 'The PDF file changed. Reopen it to read the current version.'));
			}
			const page = await document.page(this.current?.page ?? 1, 1600, signal);
			signal.throwIfAborted();
			this.install({ document, page, checkpoint: undefined });
			return document;
		} catch (error) { document.dispose(); throw error; }
	}

	private async rebuild(source: Uint8Array, edits: readonly PdfEdit[], {
		checkpoint, signal = this.lifetime.signal, beforeReplay, target, forExport,
	}: { checkpoint?: PdfCheckpoint; target?: PdfEdit; forExport?: boolean; signal?: AbortSignal; beforeReplay?: (document: IPdfDocument) => Promise<void>; } = {}): Promise<PdfRebuild> {
		// Undo can cross a checkpoint. In that case the original source still owns the full live history.
		let base = checkpoint && checkpoint.editCount <= edits.length ? checkpoint : undefined;
		const document = await this.pdf.open(base?.source ?? source, signal);
		try {
			if (beforeReplay) { await beforeReplay(document); }
			let replayed: PdfPage | undefined;
			const checkpointAt = edits.length - maxBackupEdits;
			for (let index = base?.editCount ?? 0; index < edits.length; index++) {
				const edit = edits[index]!;
				const page = await document.page(edit.page, edit.dimension ?? 1600, signal, edit.edit, undefined,
					document.supportsHistoryRaster ? { kind: 'replay' } : undefined);
				replayed = page;
				const state = this.historyStates.get(edit) ?? { version: ++this.nextVersion };
				this.historyStates.set(edit, { version: state.version, region: page.imageRegion ?? state.region });
				if (index + 1 === checkpointAt) {
					base = { source: await document.export(page, signal), editCount: checkpointAt };
				}
			}
			const region = target && this.historyStates.get(target)?.region;
			// Export consumes the document revision and byte length already returned by replay.
			const page = forExport && replayed ? replayed : await document.page(target?.page ?? this.current?.page ?? 1, target?.dimension ?? 1600, signal, undefined, undefined,
				region && document.supportsHistoryRaster ? { kind: 'region', region } : undefined);
			signal.throwIfAborted();
			return { document, page, checkpoint: base };
		} catch (error) { document.dispose(); throw error; }
	}

	private install({ document, page, checkpoint }: PdfRebuild): void {
		if (this.lifetime.signal.aborted) {
			document.dispose();
			this.lifetime.signal.throwIfAborted();
		}
		this.document?.dispose();
		this.document = document;
		this.current = page;
		this.checkpoint = checkpoint;
	}

	private serialize<T>(run: () => Promise<T>, operation: 'read' | 'edit' = 'read'): Promise<T> {
		if (operation === 'edit') {
			this.pendingEdits++;
			this.rasterPrefetch?.abort();
		}
		const result = this.pending.then(() => { this.lifetime.signal.throwIfAborted(); return run(); });
		this.pending = result.catch(() => undefined);
		return operation === 'edit' ? result.finally(() => { this.pendingEdits--; }) : result;
	}
}

function sourceAnnotations(page: PdfPage): PdfPageAnnotationSource {
	return {
		// At the native 8192-character limit the imported value may continue beyond its displayed text.
		annotations: page.annotations.map(({ index, contents }) => ({
			kind: 'source', index, contents: contents.length < 8192 || [...contents].length < 8192 ? contents : undefined,
		})),
		truncated: page.annotationsTruncated,
	};
}

/** Native edits append annotations and address them by their current page index.
 * Preserve original identities and ink paths even when two marks have the same bounding box. */
function editedAnnotations(source: PdfPageAnnotationSource, history: readonly PdfEdit[]): readonly PdfAnnotationValue[] | undefined {
	const annotations: PdfAnnotationValue[] = source.annotations.slice();
	let firstUnknownIndex = source.truncated ? annotations.length : Infinity;
	for (const { edit } of history) {
		if (edit.kind === 'delete' || edit.kind === 'update') {
			// Imported pages may expose only a prefix. A target in the unseen tail has unknown identity.
			if (edit.index >= firstUnknownIndex || !annotations[edit.index]) { return undefined; }
			if (edit.kind === 'delete') {
				annotations.splice(edit.index, 1);
				firstUnknownIndex--;
			} else {
				annotations[edit.index] = { ...annotations[edit.index], contents: edit.contents };
			}
		} else {
			annotations.push(edit.kind === 'ink' ? { ...edit, contents: '' } : edit);
		}
	}
	return annotations;
}

function parseBackup(content: string): PdfBackup {
	const value: unknown = JSON.parse(content);
	if (!value || typeof value !== 'object' || !('source' in value) || typeof value.source !== 'string'
		|| value.source.length > Math.ceil(maxPdfBytes / 3) * 4 || !('edits' in value)
		|| ('copyOnly' in value && value.copyOnly !== true)
		|| ('version' in value && value.version !== backupVersion)) {
		throw new Error(localize('sessions.pdfPreview.invalidBackup', 'Invalid aspdf recovery data.'));
	}
	const copyOnly = 'copyOnly' in value;
	const revision = 'revision' in value ? value.revision : undefined;
	if (typeof revision !== 'string' && (!copyOnly || revision !== undefined)) {
		throw new Error(localize('sessions.pdfPreview.invalidBackup', 'Invalid aspdf recovery data.'));
	}
	// The old writer could emit more edits than its reader accepted. Replay and checkpoint those drafts once.
	const edits = parseBackupEdits(value.edits, 'version' in value ? maxBackupEdits : Infinity);
	const savedEdits = 'savedEdits' in value ? parseBackupEdits(value.savedEdits) : undefined;
	const source = decodeBase64(value.source).buffer;
	if (!source.length || source.length > maxPdfBytes) { throw new Error(localize('sessions.pdfPreview.invalidBackup', 'Invalid aspdf recovery data.')); }
	return { source, edits, revision, savedEdits, copyOnly };
}

function parseBackupEdits(value: unknown, limit = maxBackupEdits): PdfEdit[] {
	if (!Array.isArray(value) || value.length > limit) {
		throw new Error(localize('sessions.pdfPreview.invalidBackup', 'Invalid aspdf recovery data.'));
	}
	return value.map((entry: unknown) => {
		if (!entry || typeof entry !== 'object' || !('page' in entry) || typeof entry.page !== 'number'
			|| !Number.isSafeInteger(entry.page) || entry.page < 1 || !('edit' in entry)
			|| ('dimension' in entry && (typeof entry.dimension !== 'number' || !Number.isInteger(entry.dimension) || entry.dimension < 256 || entry.dimension > 2048))) {
			throw new Error(localize('sessions.pdfPreview.invalidBackup', 'Invalid aspdf recovery data.'));
		}
		return { page: entry.page, edit: parseEdit(entry.edit), ...('dimension' in entry ? { dimension: entry.dimension as number } : {}) };
	});
}

function parseEdit(value: unknown): PdfAnnotationEdit {
	if (value && typeof value === 'object' && 'kind' in value) {
		if (value.kind === 'ink' && 'points' in value && Array.isArray(value.points)
			&& value.points.length >= 2 && value.points.length <= 1024
			&& value.points.every(point => point && typeof point === 'object'
				&& typeof point.x === 'number' && typeof point.y === 'number'
				&& Number.isFinite(point.x) && Number.isFinite(point.y)
				&& point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)) {
			return { kind: 'ink', points: value.points.map(point => ({ x: point.x, y: point.y })) };
		}
		if (value.kind === 'delete' || value.kind === 'update') {
			if ('index' in value && typeof value.index === 'number' && Number.isSafeInteger(value.index) && value.index >= 0) {
				if (value.kind === 'delete') { return { kind: 'delete', index: value.index }; }
				if ('contents' in value && typeof value.contents === 'string' && value.contents.length <= 8192) { return { kind: 'update', index: value.index, contents: value.contents }; }
			}
		}
		if ((value.kind === 'highlight' || value.kind === 'note' || value.kind === 'text') && 'contents' in value && typeof value.contents === 'string'
			&& value.contents.length <= 8192 && 'bounds' in value && value.bounds && typeof value.bounds === 'object') {
			const bounds = value.bounds;
			if ('x' in bounds && typeof bounds.x === 'number' && 'y' in bounds && typeof bounds.y === 'number'
				&& 'width' in bounds && typeof bounds.width === 'number' && 'height' in bounds && typeof bounds.height === 'number'
				&& [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)
				&& bounds.x >= 0 && bounds.y >= 0 && bounds.width > 0 && bounds.height > 0
				&& bounds.x + bounds.width <= 1.001 && bounds.y + bounds.height <= 1.001) {
				return { kind: value.kind, contents: value.contents, bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } };
			}
		}
	}
	throw new Error(localize('sessions.pdfPreview.invalidBackup', 'Invalid aspdf recovery data.'));
}
