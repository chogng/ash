import { CancellationToken } from '../../../../base/common/cancellation.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { TextModelChange } from '../../core/textChange.js';
import type { IRange } from '../../core/range.js';
import type { LanguageTokenPresentation } from '../../tokens/languageTokens.js';
import type { Event } from '../../../../base/common/event.js';
import type { TextModel } from '../../model/textModel.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';

export const ITreeSitterLibraryService = createDecorator<ITreeSitterLibraryService>('treeSitterLibraryService');
export interface TreeSitterSyntaxSession extends IDisposable {
	/** Only available after the native server acknowledges this exact revision. */
	getSharedDocumentId?(revision: number): string | undefined;
	/** Optional first paint only. Never certifies syntax or structural facts. */
	readonly initialPaint?: Promise<Pick<TreeSitterSyntaxResult, 'revision' | 'rows'> | undefined>;
	readonly execution?: 'rust' | 'worker';
	/** Viewport requests can progress while this session computes facts. */
	readonly independentFacts?: boolean;
	/** A complete replacement row, only if syntax outside this row is unchanged.
	 * During this synchronous call previousLine reads accurate rows of the predecessor revision. */
	parseLocal?(change: TextModelChange, previous: readonly RelativeToken[],
		previousLine?: (lineNumber: number) => readonly RelativeToken[] | undefined,
	): { tokens: readonly RelativeToken[]; parser: 'rust' | 'tree-sitter'; } | undefined;
	/** A visible miss will query this revision on the same input stack. */
	update(change: TextModelChange, priority?: 'viewport'): void;
	setTabSize(tabSize: number): void;
	request(operation: 'highlight' | 'facts' | 'selection' | 'preview', data: object, token: CancellationToken): Promise<TreeSitterSyntaxResult>;
}

/** Window-owned syntax sessions. Document trees remain in the background. */
export interface ITreeSitterLibraryService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	supportsLanguage(languageId: string, snapshot?: boolean): boolean;
	createSession(model: TextModel): TreeSitterSyntaxSession;
}

export interface TreeSitterTokenStyle extends LanguageTokenPresentation {
	readonly tokenType: string;
	readonly modifiers?: readonly string[];
}

export interface TreeSitterTokenizationMeasure {
	readonly operation: 'parse' | 'query' | 'facts' | 'reuse' | 'local';
	readonly reuseKind?: 'identifier' | 'inverse';
	readonly localParser?: 'rust' | 'tree-sitter';
	readonly requestedAt?: number;
	readonly dispatchedAt?: number;
	readonly receivedAt?: number;
	readonly appliedAt?: number;
	readonly server?: import('../../../../platform/syntax/common/syntaxApi.js').SyntaxQueryTiming;
	readonly highlightBaseRevision?: number;
	readonly returnedRows?: number;
	readonly cancellation?: 'superseded' | 'viewport';
	/** Renderer request to dispatch, excluding transport and server queueing. */
	readonly queueMs?: number;
	readonly applyMs?: number;
	readonly version?: number;
	readonly duration: number;
	readonly incremental: boolean;
	readonly completed: boolean;
	readonly lines: number;
}

export interface RelativeToken {
	/** The parser allows interior ASCII edits and, for member properties, suffix edits. */
	readonly stableIdentifier?: boolean;
	readonly languageId?: string;
	readonly start: number;
	readonly end: number;
	readonly name: string;
}

export interface TreeSitterFacts {
	readonly folds: readonly { startLineIndex: number; endLineIndex: number; kind?: 'comment' | 'region'; }[];
	readonly symbols: readonly { name: string; kind: string; range: IRange; selectionRange: IRange; }[];
	readonly diagnostics: readonly { range: IRange; missing: boolean; }[];
}
export interface TreeSitterBracket {
	readonly range: IRange;
	readonly opening: IRange;
	readonly closing?: IRange;
	readonly text: string;
	readonly closeText?: string;
	readonly level: number;
	readonly equalLevel: number;
	readonly minIndent: number;
}
export interface TreeSitterSyntaxResult {
	/** When present, only changed rows are sent. Brackets still cover the entire request. */
	readonly highlightBaseRevision?: number;
	readonly brackets?: readonly TreeSitterBracket[];
	readonly revision: number;
	readonly rows?: readonly { row: number; tokens: readonly RelativeToken[]; }[];
	readonly facts?: TreeSitterFacts;
	readonly selections?: readonly IRange[];
	readonly preview?: readonly (readonly import('../../tokens/languageTokens.js').LanguageToken[])[];
	readonly measures: readonly TreeSitterTokenizationMeasure[];
}


export const treeSitterChannel = { protocol: 'ash.editor.treeSitter', version: 1 } as const;
