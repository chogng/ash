import { CancellationToken } from '../../../../base/common/cancellation.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import type { IFileService } from '../../../../platform/files/common/files.js';
import type { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import type { IView } from '../../../common/views.js';
import type { IWorkspaceSymbol, IWorkspaceSymbolProvider } from '../../../../editor/common/languages.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';

export enum SearchUIState {
	Idle,
	Searching,
	SlowSearch,
}

export const SearchStateKey = new RawContextKey<SearchUIState>('searchState', SearchUIState.Idle);

/** The Search view owns results; consumers may capture a completed, retained result. */
export interface ISearchView extends IView {
	getSearchResultSnapshot(): { readonly query: string; readonly content: string; readonly matchCount: number; } | undefined;
}

export async function getWorkspaceSymbols(providers: readonly IWorkspaceSymbolProvider[], query: string, token: CancellationToken = CancellationToken.None, onDidUpdate?: (symbols: readonly IWorkspaceSymbol[]) => void): Promise<readonly IWorkspaceSymbol[]> {
	if (token.isCancellationRequested) return [];
	const completed = new Array<readonly IWorkspaceSymbol[] | undefined>(providers.length);
	await Promise.all(providers.map(async (provider, index) => {
		try {
			const symbols = await provider.provideWorkspaceSymbols(query, token);
			completed[index] = Object.freeze((symbols ?? []).map(normalizeWorkspaceSymbol));
		} catch {
			completed[index] = Object.freeze([]);
		}
		if (!token.isCancellationRequested) onDidUpdate?.(mergeWorkspaceSymbols(completed));
	}));
	return token.isCancellationRequested ? Object.freeze([]) : mergeWorkspaceSymbols(completed);
}

function mergeWorkspaceSymbols(providerResults: readonly (readonly IWorkspaceSymbol[] | undefined)[]): readonly IWorkspaceSymbol[] {
	const seen = new Set<string>();
	const merged: IWorkspaceSymbol[] = [];
	for (const symbols of providerResults) {
		for (const symbol of symbols ?? []) {
			const key = `${symbol.location.uri.toString()}\0${symbol.name}\0${symbol.location.range.startLineNumber}:${symbol.location.range.startColumn}`;
			if (seen.has(key)) continue;
			seen.add(key);
			merged.push(symbol);
		}
	}
	return Object.freeze(merged);
}

function normalizeWorkspaceSymbol(symbol: IWorkspaceSymbol): IWorkspaceSymbol {
	if (!symbol || typeof symbol !== 'object' || typeof symbol.name !== 'string' || symbol.name.trim().length === 0 || !symbol.location.uri) throw new TypeError('Workspace symbol requires a name and resource');
	return Object.freeze({
		name: symbol.name,
		kind: symbol.kind,
		location: symbol.location,
		...(symbol.containerName !== undefined ? { containerName: symbol.containerName } : {}),
		...(symbol.data !== undefined ? { data: symbol.data } : {}),
	});
}

/** Checks the provider revision, when supplied, against the current symbol text. */
export async function readWorkspaceSymbolSource(symbol: IWorkspaceSymbol, files: IFileService, workingCopies: IWorkingCopyService): Promise<string | undefined> {
	const revision = getWorkspaceSymbolRevision(symbol);
	const contents = workingCopies.get(symbol.location.uri).filter(workingCopy => workingCopy.backupKind === 'text').map(workingCopy => workingCopy.backup());
	if (contents.length > 0) {
		const content = contents[0] as string;
		if (contents.some(candidate => candidate !== content)) return undefined;
		if (!revision) return content;
		const digest = await globalThis.crypto.subtle.digest('SHA-256', VSBuffer.fromString(content).buffer);
		const currentRevision = `sha256:${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
		return revision === currentRevision ? content : undefined;
	}
	const current = await files.readFile(symbol.location.uri);
	return !revision || revision === `sha256:${current.revision}` ? current.content : undefined;
}

export function getWorkspaceSymbolRevision(symbol: IWorkspaceSymbol): string | undefined {
	if (!symbol.data || typeof symbol.data !== 'object') return undefined;
	const data = symbol.data as { source?: unknown; sourceRevision?: unknown; };
	return data.source === 'workspaceSymbol' && typeof data.sourceRevision === 'string' && data.sourceRevision.startsWith('sha256:') ? data.sourceRevision : undefined;
}
