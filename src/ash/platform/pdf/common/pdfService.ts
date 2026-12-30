import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';
import type { IResourceApi } from '../../agentHost/common/appServerApi.js';
import type { IFileReadSnapshot } from '../../files/common/files.js';
import type { PdfProcessOperation, PdfProcessResult } from './pdfProcessing.js';

export interface PdfRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number; }
/** Coordinates in the full raster's pixel grid at the requested dimension. */
export interface PdfRasterRegion { readonly x: number; readonly y: number; readonly width: number; readonly height: number; }
export type PdfRegionRaster = Uint8Array | { readonly rgba: Uint8ClampedArray<ArrayBuffer>; };
export type PdfRasterImage = Pick<PdfPage, 'width' | 'height' | 'widthPoints' | 'heightPoints'> & { readonly bytes: PdfRegionRaster; };
export type PdfHistoryRaster = { readonly kind: 'undo' | 'replay'; } | { readonly kind: 'region'; readonly region: PdfRasterRegion; };
export interface PdfPoint { readonly x: number; readonly y: number; }
export interface PdfCharacter {
	readonly text: string;
	readonly bounds: PdfRect;
	readonly baseline?: number;
}
export interface PdfAnnotation { readonly index: number; readonly kind: string; readonly contents: string; readonly author: string; readonly bounds: PdfRect; }
export type PdfAnnotationEdit =
	| { readonly kind: 'highlight' | 'note' | 'text'; readonly bounds: PdfRect; readonly contents: string; }
	| { readonly kind: 'ink'; readonly points: readonly PdfPoint[]; }
	| { readonly kind: 'update'; readonly index: number; readonly contents: string; }
	| { readonly kind: 'delete'; readonly index: number; };

export interface PdfOutlineTarget {
	readonly page: number;
	/** Vertical position from the top of the displayed page, if specified by the PDF. */
	readonly top: number | null;
}

export interface PdfOutlineEntry {
	readonly title: string;
	readonly target: PdfOutlineTarget | null;
	readonly children: readonly PdfOutlineEntry[];
}

export interface PdfSearchCursor {
	readonly page: number;
	/** UTF-16 position in the original page text, before normalization. */
	readonly offset: number;
}

export interface PdfSearchRequest {
	readonly query: string;
	readonly matchCase: boolean;
	readonly wholeWord: boolean;
	readonly isRegex: boolean;
	readonly cursor: PdfSearchCursor;
}

export interface PdfSearchMatch {
	readonly page: number;
	readonly start: number;
	readonly end: number;
	readonly excerpt: string;
	readonly bounds: readonly PdfRect[];
	readonly boundsTruncated: boolean;
}

export interface PdfSearchResult {
	readonly sha256: string;
	readonly pageCount: number;
	readonly matches: readonly PdfSearchMatch[];
	readonly next: PdfSearchCursor | null;
	readonly truncatedPages: readonly number[];
	readonly emptyPages: readonly number[];
	readonly sparseImagePages?: readonly number[];
	readonly invalidPattern: boolean;
}

export interface PdfPage {
	/** Model-local generation of the annotations on this page, independent of other pages. */
	readonly annotationVersion?: number;
	readonly revision: number;
	readonly sha256: string;
	readonly pageCount: number;
	readonly page: number;
	readonly width: number;
	readonly height: number;
	readonly widthPoints: number;
	readonly heightPoints: number;
	readonly text: string;
	readonly textTruncated: boolean;
	readonly sparseImage?: boolean;
	readonly characters: readonly PdfCharacter[];
	readonly annotations: readonly PdfAnnotation[];
	readonly annotationsTruncated: boolean;
	readonly annotationRestriction?: 'protected' | 'signed';
	/** Placement of a clipped annotation image in the full-page raster. */
	readonly imageRegion?: PdfRasterRegion;
	readonly imageSize: number;
	readonly imageSha256: string;
	readonly fileSize: number;
}

/** One editor owns the working PDF snapshot; saving still belongs to the file/working-copy owner. */
export interface IPdfDocument extends IDisposable {
	/** The native snapshot lost its owning connection and must be rebuilt from its source. */
	readonly isStale?: boolean;
	outline?(signal: AbortSignal): Promise<readonly PdfOutlineEntry[]>;
	readonly supportsSearch?: boolean;
	readonly supportsProcessing?: boolean;
	readonly supportsPreparation?: boolean;
	process?(operation: PdfProcessOperation, additional: readonly IPdfDocument[], signal: AbortSignal): Promise<PdfProcessResult>;
	search?(request: PdfSearchRequest, signal: AbortSignal): Promise<PdfSearchResult>;
	/** Largest supported page coordinate space for clipped renders, if available. */
	readonly maximumRegionDimension?: number;
	/** Render a whole-page image for a preview. Consumers only use its raster and dimensions. */
	pageImage?(page: number, dimension: number, signal: AbortSignal): Promise<PdfPage>;
	localPagePreview?(page: number, dimension: number, signal: AbortSignal): Promise<PdfRasterImage | undefined>;
	renderRegion?(page: number, dimension: number, region: PdfRasterRegion, signal: AbortSignal): Promise<PdfRegionRaster>;
	readonly supportsRegionPrefetch?: boolean;
	readonly supportsPagePrefetch?: boolean;
	prefetchRaster?(page: number, dimension: number, signal: AbortSignal, region?: PdfRasterRegion): Promise<PdfRasterImage | undefined>;
	readonly supportsHistoryRaster?: boolean;
	/** The last native mutation still has its exact predecessor available. */
	readonly canRestorePrevious?: boolean;
	page(page: number, dimension: number, signal: AbortSignal, edit?: PdfAnnotationEdit, base?: PdfPage, historyRaster?: PdfHistoryRaster): Promise<PdfPage>;
	image(page: PdfPage, signal: AbortSignal): Promise<Uint8Array>;
	export(page: PdfPage, signal: AbortSignal): Promise<Uint8Array>;
}

export const IPdfService = createServiceIdentifier<IPdfService>('pdfService');
export interface IPdfService {
	readonly _serviceBrand: undefined;
	open(bytes: Uint8Array, signal: AbortSignal): Promise<IPdfDocument>;
	snapshotRevision?(acquire: (owner: IResourceApi) => Promise<IFileReadSnapshot | undefined>, signal: AbortSignal): Promise<string | undefined>;
	openSnapshot?(acquire: (owner: IResourceApi) => Promise<IFileReadSnapshot | undefined>, signal: AbortSignal): Promise<{ document: IPdfDocument; revision: string; } | undefined>;
}
