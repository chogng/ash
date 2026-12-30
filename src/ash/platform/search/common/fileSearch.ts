import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';
import type { URI } from '../../../base/common/uri.js';

export interface FileSearchDirectory {
	readonly resource: URI;
	readonly target: { readonly type: 'workspace'; readonly dirId: string; } | { readonly type: 'session'; readonly sessionId: string; readonly path: string; };
}

export interface FileSearchFolder {
	readonly folder: URI;
	/** The owning Session can supply a directory outside the current Workbench workspace. */
	readonly sessionDirectory?: Extract<FileSearchDirectory['target'], { type: 'session'; }>;
}

export interface FileSearchQuery {
	readonly includePatterns: readonly string[];
	readonly excludePatterns: readonly string[];
	/** Intersects the filename condition with includes before counting and limiting. */
	readonly requiredPattern?: string;
	readonly maxResults: number;
}

export interface FileFuzzyQuery {
	readonly query: string;
	readonly maxResults: number;
	readonly includePatterns?: readonly string[];
	readonly excludePatterns?: readonly string[];
}

export interface FileSearchResult {
	readonly matches: readonly { readonly path: string; readonly resource: URI; readonly score?: number; }[];
	readonly totalMatches: number;
}

/** Cancellable path discovery within one workspace folder, independent of transport DTOs. */
export interface IFileSearchService {
	readonly _serviceBrand: undefined;
	glob(directory: FileSearchDirectory, query: FileSearchQuery, signal?: AbortSignal): Promise<FileSearchResult>;
	/** Returns the best matching paths first, reusing the configured backend's directory view. */
	fuzzy(directory: FileSearchDirectory, query: FileFuzzyQuery, signal?: AbortSignal): Promise<FileSearchResult>;
}

export const IFileSearchService = createServiceIdentifier<IFileSearchService>('fileSearchService');
