import { raceCancellationError } from '../../../base/common/async.js';
import { decodeBase64, encodeBase64, VSBuffer } from '../../../base/common/buffer.js';
import { CancellationError } from '../../../base/common/errors.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { localize } from '../../../nls.js';
import { APP_SERVER_METHODS } from '../../../../../.build/protocol/typescript/index.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import type { IResourceApi } from '../../agentHost/common/appServerApi.js';
import type { IFileReadSnapshot } from '../../files/common/files.js';
import type { IPdfDocument, IPdfService, PdfAnnotationEdit, PdfHistoryRaster, PdfOutlineEntry, PdfPage, PdfRasterImage, PdfRasterRegion, PdfRegionRaster, PdfSearchRequest, PdfSearchResult } from '../common/pdfService.js';
import type { PdfLocalRasterReader } from '../common/pdfLocalRaster.js';
import type { PdfProcessOperation, PdfProcessResult } from '../common/pdfProcessing.js';

const pdfChunkBytes = 192 * 1024;
const concurrentImageReads = 4;

function wireOperation(operation: PdfProcessOperation) {
	switch (operation.kind) {
		case 'organize': return { ...operation, pages: [...operation.pages] };
		case 'makeSearchable': return { ...operation, pages: [...operation.pages] };
		case 'crop': return { ...operation, pages: [...operation.pages] };
		case 'fillForm': return { ...operation, fields: [...operation.fields] };
		case 'redact': return { ...operation, regions: [...operation.regions] };
		case 'sanitize': return { ...operation, remove: [...operation.remove] };
		default: return operation;
	}
}

/** Generated transport values stay at this adapter; viewers consume only PDF domain values. */
export class AppServerPdfService implements IPdfService {
	declare readonly _serviceBrand: undefined;
	constructor(private readonly connection: AppServerProtocolClient, private readonly resource?: IResourceApi, private readonly readLocalRaster?: PdfLocalRasterReader) { }

	/** Check an existing editor against storage without streaming the entire PDF to the renderer. */
	public async snapshotRevision(acquire: (owner: IResourceApi) => Promise<IFileReadSnapshot | undefined>, signal: AbortSignal): Promise<string | undefined> {
		signal.throwIfAborted();
		if (!this.resource || !this.connection.isReady) { return undefined; }
		const snapshot = await acquire(this.resource);
		try {
			signal.throwIfAborted();
			return snapshot?.revision;
		} finally { snapshot?.dispose(); }
	}

	public async openSnapshot(acquire: (owner: IResourceApi) => Promise<IFileReadSnapshot | undefined>, signal: AbortSignal): Promise<{ document: IPdfDocument; revision: string; } | undefined> {
		signal.throwIfAborted();
		if (!this.resource) { return undefined; }
		if (!this.connection.isReady) { await raceCancellationError(this.connection.whenReady(), signal); }
		if (this.connection.capabilities?.contracts.pdfResource?.version !== 1) { return undefined; }
		const generation = this.connection.generation;
		const snapshot = await acquire(this.resource);
		if (!snapshot) { return undefined; }
		const id = generateUuid();
		const document = new AppServerPdfDocument(this.connection, id, generation, this.readLocalRaster);
		try {
			document.check(signal);
			const { opened } = await appServerRequest(this.connection, 'pdf/openResource', { documentId: id, resourceId: snapshot.resourceId });
			if (opened) { snapshot.complete(); }
			document.check(signal);
			return opened ? { document, revision: snapshot.revision } : undefined;
		} catch (error) {
			document.dispose();
			throw error;
		} finally {
			snapshot.dispose();
		}
	}

	public async open(bytes: Uint8Array, signal: AbortSignal): Promise<IPdfDocument> {
		signal.throwIfAborted();
		if (!this.connection.isReady) { await raceCancellationError(this.connection.whenReady(), signal); }
		if (this.connection.capabilities?.contracts.pdf?.version !== 1) {
			throw new Error(localize('pdf.unavailable', 'Connect to an aspdf service that supports version 1.'));
		}
		const id = generateUuid();
		const document = new AppServerPdfDocument(this.connection, id, this.connection.generation, this.readLocalRaster);
		try {
			document.check(signal);
			await appServerRequest(this.connection, 'pdf/open', { documentId: id, size: bytes.length });
			for (let offset = 0; offset < bytes.length;) {
				document.check(signal);
				const end = Math.min(offset + pdfChunkBytes, bytes.length);
				const chunk = bytes.buffer instanceof ArrayBuffer
					? new Uint8Array(bytes.buffer, bytes.byteOffset + offset, end - offset)
					: bytes.slice(offset, end);
				const result = await appServerRequest(this.connection, 'pdf/append', { documentId: id, offset, dataBase64: encodeBase64(VSBuffer.wrap(chunk)) });
				if (result.nextOffset !== offset + chunk.length) { throw new Error(localize('pdf.invalidResponse', 'The PDF service returned inconsistent content.')); }
				offset = result.nextOffset;
			}
			document.check(signal);
			return document;
		} catch (error) {
			document.dispose();
			throw error;
		}
	}
}

class AppServerPdfDocument implements IPdfDocument {
	private revision = 0;
	public canRestorePrevious = false;
	private disposed = false;

	constructor(private readonly connection: AppServerProtocolClient, private readonly id: string, private readonly generation: number, private readLocalRaster?: PdfLocalRasterReader) { }
	public get isStale(): boolean {
		return this.connection.generation !== this.generation || !this.connection.isReady;
	}
	public get maximumRegionDimension(): number | undefined {
		switch (this.connection.capabilities?.contracts.pdfRenderRegion?.version) {
			case 1: return 32_768;
			case 2: return 262_144;
			default: return undefined;
		}
	}

	public async outline(signal: AbortSignal): Promise<readonly PdfOutlineEntry[]> {
		this.check(signal);
		if (this.connection.capabilities?.contracts.pdfOutline?.version !== 1) { return []; }
		const { entries } = await this.query(signal, operationId => appServerRequest(this.connection, 'pdf/outline', { documentId: this.id, operationId }));
		return entries;
	}

	public get supportsSearch(): boolean { return this.connection.capabilities?.contracts.pdfSearch?.version === 1; }

	public get supportsProcessing(): boolean { return this.connection.capabilities?.contracts.pdfTools?.version === 1; }
	public get supportsPreparation(): boolean { return this.supportsProcessing && this.connection.capabilities?.contracts.pdfPreparation?.version === 1; }

	public async process(operation: PdfProcessOperation, additional: readonly IPdfDocument[], signal: AbortSignal): Promise<PdfProcessResult> {
		if (!this.supportsProcessing) { return { kind: 'unavailable' }; }
		if (!this.supportsPreparation && ['compress', 'crop', 'redact', 'inspectPrivacy', 'sanitize'].includes(operation.kind)) {
			return { kind: 'unavailable' };
		}
		const sources = additional.map(document => {
			if (!(document instanceof AppServerPdfDocument) || document.connection !== this.connection) { throw new CancellationError(); }
			document.check(signal);
			return { document, revision: document.revision };
		});
		return this.query(signal, async operationId => {
			// Allow the managed operation, queue and copy verification to finish.
			// query() still routes cancellation and owns cleanup of a late result.
			const result = await this.connection.request(APP_SERVER_METHODS['pdf/process'], {
				documentId: this.id, revision: this.revision, operationId,
				additional: sources.map(({ document, revision }) => ({ documentId: document.id, revision })),
				operation: wireOperation(operation),
			}, { timeoutMs: 660_000 });
			try {
				this.check(signal);
				for (const { document, revision } of sources) {
					document.check(signal);
					if (revision !== document.revision) { throw new CancellationError(); }
				}
				if (result.kind !== 'copy') { return result; }
				const { documentId, verification, pageCount, sha256 } = result;
				if (!Number.isSafeInteger(result.bytes) || result.bytes <= 0 || result.bytes > 64 * 1024 * 1024) {
					throw new Error(localize('pdf.invalidResponse', 'The PDF service returned inconsistent content.'));
				}
				const bytes = await this.read({ revision: 0, imageSize: 0, imageSha256: '', fileSize: result.bytes }, false, signal, concurrentImageReads, documentId);
				return { kind: 'copy', bytes, verification, pageCount, sha256 } as const;
			} finally {
				// A successful export may have crossed a cancellation in flight.
				if (result.kind === 'copy' && !this.isStale) {
					await appServerRequest(this.connection, 'pdf/close', { documentId: result.documentId }).catch(() => undefined);
				}
			}
		});
	}

	public async search(search: PdfSearchRequest, signal: AbortSignal): Promise<PdfSearchResult> {
		if (!this.supportsSearch) { throw new CancellationError(); }
		return this.query(signal, operationId => appServerRequest(this.connection, 'pdf/search', {
			documentId: this.id, revision: this.revision, operationId, search,
		}));
	}

	private async query<T>(signal: AbortSignal, run: (operationId: string) => Promise<T>): Promise<T> {
		this.check(signal);
		const revision = this.revision;
		const operationId = generateUuid();
		const abort = () => {
			if (!this.isStale && !this.disposed) {
				void appServerRequest(this.connection, 'pdf/cancelRender', { operationId }).catch(() => undefined);
			}
		};
		signal.addEventListener('abort', abort, { once: true });
		try {
			const result = await run(operationId);
			this.check(signal);
			if (revision !== this.revision) { throw new CancellationError(); }
			return result;
		} catch (error) {
			signal.throwIfAborted();
			throw error;
		} finally { signal.removeEventListener('abort', abort); }
	}

	public get supportsHistoryRaster(): boolean { return this.connection.capabilities?.contracts.pdfEditRegion?.version === 3; }

	public async page(page: number, dimension: number, signal: AbortSignal, edit?: PdfAnnotationEdit, base?: PdfPage, historyRaster?: PdfHistoryRaster): Promise<PdfPage> {
		const clipToEdit = edit && !historyRaster && (this.supportsHistoryRaster || (base?.page === page && this.connection.capabilities?.contracts.pdfEditRegion?.version === 2));
		const result = await this.requestPage(page, dimension, signal, { edit, historyRaster, clipToEdit: clipToEdit || undefined });
		if (edit || historyRaster?.kind === 'undo') {
			this.canRestorePrevious = this.supportsHistoryRaster && !!edit && !!result.imageRegion;
		}
		// The native patch only includes pixels and annotation metadata. The glyphs belong to the base.
		return result.imageRegion && base?.page === page ? { ...result, text: base.text, characters: base.characters, textTruncated: base.textTruncated } : result;
	}

	public pageImage(page: number, dimension: number, signal: AbortSignal): Promise<PdfPage> {
		const rasterOnly = this.connection.capabilities?.contracts.pdfPageRaster?.version === 1;
		return this.requestPage(page, dimension, signal, { rasterOnly: rasterOnly || undefined });
	}

	public async localPagePreview(page: number, dimension: number, signal: AbortSignal): Promise<PdfRasterImage | undefined> {
		if (!this.supportsPagePrefetch) { return; }
		const raster = await this.requestPage(page, dimension, signal, { rasterOnly: true, localRaster: true });
		const { width, height, widthPoints, heightPoints } = raster;
		const bytes = await this.readRegionPixels(raster.localRaster, raster, signal);
		return bytes ? { bytes, width, height, widthPoints, heightPoints } : undefined;
	}

	public async renderRegion(page: number, dimension: number, region: PdfRasterRegion, signal: AbortSignal): Promise<PdfRegionRaster> {
		const version = this.connection.capabilities?.contracts.pdfLocalRaster?.version;
		if (this.readLocalRaster && (version === 1 || version === 2)) {
			const raster = await this.requestPage(page, dimension, signal, { region, localRaster: true });
			const pixels = await this.readRegionPixels(raster.localRaster, region, signal);
			if (pixels) { return pixels; }
			// A carrier started with another temp root cannot use the desktop artifact channel.
			this.readLocalRaster = undefined;
		}
		const raster = await this.requestPage(page, dimension, signal, { region });
		return this.image(raster, signal);
	}

	public get supportsRegionPrefetch(): boolean {
		return !!this.readLocalRaster && this.connection.capabilities?.contracts.pdfLocalRaster?.version === 2;
	}

	public get supportsPagePrefetch(): boolean {
		return !!this.readLocalRaster && this.connection.capabilities?.contracts.pdfLocalPagePrefetch?.version === 1;
	}

	public async prefetchRaster(page: number, dimension: number, signal: AbortSignal, region?: PdfRasterRegion): Promise<PdfRasterImage | undefined> {
		this.check(signal);
		if (!(region ? this.supportsRegionPrefetch : this.supportsPagePrefetch)) { return; }
		const revision = this.revision;
		const operationId = generateUuid();
		const abort = () => {
			if (!this.isStale && !this.disposed) {
				void appServerRequest(this.connection, 'pdf/cancelRender', { operationId }).catch(() => undefined);
			}
		};
		signal.addEventListener('abort', abort, { once: true });
		try {
			const raster = await appServerRequest(this.connection, 'pdf/prefetchRegion', { documentId: this.id, revision, page, dimension, region, operationId });
			this.check(signal);
			if (raster.revision !== this.revision) { return; }
			const { width, height, widthPoints, heightPoints } = raster;
			const bytes = await this.readRegionPixels(raster.localRaster, region ?? raster, signal);
			return bytes && this.revision === revision ? { bytes, width, height, widthPoints, heightPoints } : undefined;
		} finally { signal.removeEventListener('abort', abort); }
	}

	private async readRegionPixels(reference: string | undefined, { width, height }: Pick<PdfRasterRegion, 'width' | 'height'>, signal: AbortSignal): Promise<PdfRegionRaster | undefined> {
		if (!reference || !this.readLocalRaster) { return; }
		const bytes = await raceCancellationError(this.readLocalRaster(reference).catch(() => undefined), signal);
		this.check(signal);
		if (bytes instanceof Uint8Array && bytes.byteLength > 0 && bytes.byteLength === width * height * 4) {
			return { rgba: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
		}
	}

	private async requestPage(page: number, dimension: number, signal: AbortSignal, { edit, region, rasterOnly, clipToEdit, historyRaster, localRaster }: { rasterOnly?: boolean; edit?: PdfAnnotationEdit; region?: PdfRasterRegion; clipToEdit?: boolean; historyRaster?: PdfHistoryRaster; localRaster?: boolean; }): Promise<PdfPage & { localRaster?: string; }> {
		this.check(signal);
		const operationId = !edit && !historyRaster && this.connection.capabilities?.contracts.pdfRender?.version === 1 ? generateUuid() : undefined;
		const abort = () => {
			if (operationId && !this.isStale && !this.disposed) {
				void appServerRequest(this.connection, 'pdf/cancelRender', { operationId }).catch(() => undefined);
			} else if (edit) {
				this.dispose();
			}
		};
		signal.addEventListener('abort', abort, { once: true });
		try {
			const params = { documentId: this.id, revision: this.revision, page, dimension };
			const result = operationId
				? await appServerRequest(this.connection, 'pdf/renderPage', { ...params, operationId, region, rasterOnly, localRaster })
				: await appServerRequest(this.connection, 'pdf/page', {
					...params,
					edit: edit?.kind === 'ink' ? { ...edit, points: edit.points.map(point => ({ ...point })) } : edit ?? null,
					clipToEdit, historyRaster,
				});
			this.check(signal);
			this.revision = result.revision;
			return result;
		} catch (error) {
			signal.throwIfAborted();
			throw error;
		} finally { signal.removeEventListener('abort', abort); }
	}

	public image(page: PdfPage, signal: AbortSignal): Promise<Uint8Array> { return this.read(page, true, signal, concurrentImageReads); }
	public export(page: PdfPage, signal: AbortSignal): Promise<Uint8Array> { return this.read(page, false, signal); }

	private async read(page: Pick<PdfPage, 'revision' | 'imageSize' | 'imageSha256' | 'fileSize'>, image: boolean, signal: AbortSignal, concurrentReads = 1, documentId = this.id): Promise<Uint8Array> {
		this.check(signal);
		const bytes = new Uint8Array(image ? page.imageSize : page.fileSize);
		const readRange = async (start: number): Promise<void> => {
			const end = Math.min(start + pdfChunkBytes, bytes.length);
			for (let offset = start; offset < end;) {
				this.check(signal);
				const result = await appServerRequest(this.connection, 'pdf/read', { documentId, revision: page.revision, image, imageSha256: image ? page.imageSha256 : null, offset, maxBytes: end - offset });
				const chunk = decodeBase64(result.dataBase64).buffer;
				if (!chunk.length || chunk.length > end - offset || result.eof !== (offset + chunk.length === bytes.length)) {
					throw new Error(localize('pdf.invalidResponse', 'The PDF service returned inconsistent content.'));
				}
				bytes.set(chunk, offset);
				offset += chunk.length;
			}
		};
		// Scan rasters can require dozens of round trips. Bound the in-flight
		// ranges so cancellation only leaves a small batch to drain.
		for (let offset = 0; offset < bytes.length; offset += pdfChunkBytes * concurrentReads) {
			const count = Math.min(concurrentReads, Math.ceil((bytes.length - offset) / pdfChunkBytes));
			await Promise.all(Array.from({ length: count }, (_, index) => readRange(offset + index * pdfChunkBytes)));
		}
		this.check(signal);
		return bytes;
	}

	public check(signal: AbortSignal): void {
		signal.throwIfAborted();
		if (this.disposed) { throw new Error(localize('pdf.closed', 'This PDF document is closed.')); }
		if (this.isStale) { throw new CancellationError(); }
	}

	public dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		if (!this.isStale) { void appServerRequest(this.connection, 'pdf/close', { documentId: this.id }).catch(() => undefined); }
	}

	public [Symbol.dispose](): void { this.dispose(); }
}
