import type { PdfRect } from './pdfService.js';

/** One-based source and physical page numbers. Rotation is relative to the source. */
export type PdfPlanPage =
	| { readonly kind: 'page'; readonly source: number; readonly page: number; readonly rotation: number; }
	| { readonly kind: 'blank'; readonly width: number; readonly height: number; };

export type PdfOcrLanguage = 'eng' | 'chi_sim' | 'chi_sim+eng';
export interface PdfFormValue { readonly name: string; readonly value: string; }
export type PdfCleanupItem = 'metadata' | 'attachments' | 'actions' | 'links' | 'annotations';
export type PdfPrivacyCounts = Readonly<Record<PdfCleanupItem, number>>;
export interface PdfRedactionRegion { readonly page: number; readonly bounds: PdfRect; }

/** Local sharing tools use a single saved source and displayed page coordinates. */
export type PdfPreparationOperation =
	| { readonly kind: 'compress'; readonly targetBytes: number; readonly allowLossy: boolean; }
	| { readonly kind: 'crop'; readonly pages: readonly number[]; readonly bounds: PdfRect | null; readonly padding: number; }
	| { readonly kind: 'redact'; readonly regions: readonly PdfRedactionRegion[]; }
	| { readonly kind: 'inspectPrivacy'; }
	| { readonly kind: 'sanitize'; readonly remove: readonly PdfCleanupItem[]; };

export type PdfProcessOperation =
	| PdfPreparationOperation
	| { readonly kind: 'organize'; readonly attachments: 'omit' | 'preserve'; readonly pages: readonly PdfPlanPage[]; }
	| { readonly kind: 'makeSearchable'; readonly language: PdfOcrLanguage; readonly pages: readonly number[]; readonly includeMixed: boolean; }
	| { readonly kind: 'formFields' | 'compare'; readonly offset: number; }
	| { readonly kind: 'fillForm'; readonly fields: readonly PdfFormValue[]; };

export interface PdfFormField extends PdfFormValue {
	readonly kind: string;
	readonly label: string;
	readonly multiline: boolean;
	readonly required: boolean;
	readonly maxLength: number;
	readonly options: readonly { readonly label: string; readonly value: string; }[];
	readonly locations: readonly { readonly page: number; readonly bounds: PdfRect; }[];
	/** Non-null for widgets which must remain untouched. */
	readonly reason: string | null;
}

export interface PdfPageDifference {
	readonly beforePage: number | null;
	readonly afterPage: number | null;
	readonly textChanged: boolean;
	readonly visualChanged: boolean;
	readonly sizeChanged: boolean;
	readonly changedPixels: number;
	readonly regions: readonly PdfRect[];
	readonly textEdits: readonly { readonly before: string; readonly after: string; }[];
	readonly detailTruncated: boolean;
}

export interface PdfComparison {
	readonly kind: 'comparison';
	readonly added: number;
	readonly removed: number;
	readonly changed: number;
	readonly unchanged: number;
	readonly changes: readonly PdfPageDifference[];
	readonly warnings: readonly string[];
	readonly nextOffset: number | null;
}

export interface PdfProcessedCopy {
	readonly kind: 'copy';
	readonly bytes: Uint8Array;
	readonly sha256: string;
	readonly pageCount: number;
	readonly verification: {
		readonly warnings: readonly string[];
		readonly ocrPages: readonly { readonly page: number; readonly confidence: number; readonly words: number; }[];
		readonly skippedPages: readonly { readonly page: number; readonly reason: string; }[];
		readonly filledFields: readonly string[];
		readonly skippedFields: readonly { readonly name: string; readonly reason: string; }[];
		readonly compression?: { readonly inputBytes: number; readonly outputBytes: number; readonly targetBytes: number; readonly attempts: number; readonly images: number; readonly lossy: boolean; };
		readonly crop?: { readonly selected: number; readonly changed: number; readonly blank: readonly number[]; };
		readonly redaction?: { readonly regions: number; readonly pages: readonly number[]; };
		readonly cleanup?: { readonly before: PdfPrivacyCounts; readonly after: PdfPrivacyCounts; };
	};
}

export type PdfProcessResult =
	| { readonly kind: 'unavailable'; }
	| { readonly kind: 'rejected'; readonly message: string; }
	| { readonly kind: 'privacy'; readonly privacy: PdfPrivacyCounts; readonly blockedBy: readonly string[]; }
	| { readonly kind: 'fields'; readonly fieldCount: number; readonly fields: readonly PdfFormField[]; readonly blockedBy: readonly string[]; readonly nextOffset: number | null; }
	| PdfComparison
	| PdfProcessedCopy;
