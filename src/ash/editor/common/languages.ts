import { Lxicon } from '../../base/common/lxicons.js';
import { MarkerSeverity } from '../../platform/markers/common/markers.js';
import type { ThemeIcon } from '../../base/common/themables.js';
import { Range, type IRange } from './core/range.js';
import { type TextSnapshot, normalizeTextLineEndings } from './core/textChange.js';
import { Position, type IPosition } from './core/position.js';
import { type URI } from '../../base/common/uri.js';
import { type Event } from '../../base/common/event.js';
import type { IMarkdownString } from '../../base/common/htmlContent.js';
import { type IDisposable, Disposable } from '../../base/common/lifecycle.js';
import { type TextModel } from './model/textModel.js';
import { type LanguageWorker } from './model/languageRequestCoordinator.js';
import { type LanguageToken, type LanguageTokenResult } from './tokens/languageTokens.js';
import { isPositiveSafeInteger } from '../../base/common/numbers.js';
import { type CancellationToken } from '../../base/common/cancellation.js';
import { type IReadonlyVSDataTransfer } from '../../base/common/dataTransfer.js';
import type { VSBuffer } from '../../base/common/buffer.js';
import { type HierarchicalKind } from '../../base/common/hierarchicalKind.js';
import { type Color } from '../../base/common/color.js';
import { type ExtensionIdentifier } from '../../platform/extensions/common/extensions.js';
import { EditOperation, type ISingleEditOperation } from './core/editOperation.js';
import { type LanguageId } from './encodedTokenAttributes.js';
import { type LanguageSelector, assertLanguageSelector, score } from './languageSelector.js';
import * as model from './model.js';
import { TokenizationRegistry as TokenizationRegistryImpl } from './tokenizationRegistry.js';
import { isNonEmptyArray } from '../../base/common/arrays.js';
import { assertLanguageId } from './languages/language.js';
import { type LanguageWorkerDocumentSynchronization } from './services/textModelSync/textModelSync.protocol.js';

export type ProviderResult<T> = T | undefined | null | Thenable<T | undefined | null>;

export enum ExternalUriOpenerPriority {
	None = 0,
	Option = 1,
	Default = 2,
	Preferred = 3,
}

export interface WorkspaceEdit {
	readonly edits: readonly WorkspaceEditEntry[];
}

export type WorkspaceEditEntry = IWorkspaceTextEdit | IWorkspaceFileEdit;

export interface IWorkspaceTextEdit {
	readonly resource: URI;
	readonly textEdit: TextEdit & { readonly insertAsSnippet?: boolean; readonly keepWhitespace?: boolean; };
	readonly versionId?: number;
	readonly expectedText?: string;
}

export interface IWorkspaceFileEdit {
	readonly oldResource?: URI;
	readonly newResource?: URI;
	readonly options?: {
		readonly contents?: Promise<VSBuffer>;
		readonly overwrite?: boolean;
		readonly ignoreIfExists?: boolean;
		readonly ignoreIfNotExists?: boolean;
		readonly recursive?: boolean;
	};
};

export function getLocalTextEdits(edit: WorkspaceEdit, model: model.ITextModel, version: number, operation: string): TextEdit[] {
	return edit.edits.map(entry => {
		if (!('textEdit' in entry) || entry.resource.toString() !== model.uri.toString()) {
			throw new Error(`This editor host cannot apply a multi-resource ${operation.toLowerCase()}`);
		}
		if (entry.versionId !== undefined && entry.versionId !== version) {
			throw new Error(`${operation} edit does not match the requested document version`);
		}
		if (entry.expectedText !== undefined && entry.expectedText !== model.getValue()) {
			throw new Error(`${operation} edit does not match the requested document text`);
		}
		return entry.textEdit;
	});
}

export type DropYieldTo = { readonly kind: HierarchicalKind; } | { readonly mimeType: string; };

export interface DocumentPasteEdit {
	readonly title: string;
	readonly kind: HierarchicalKind;
	readonly handledMimeType?: string;
	readonly yieldTo?: readonly DropYieldTo[];
	insertText: string | { readonly snippet: string; };
	additionalEdit?: WorkspaceEdit;
}

export const enum DocumentPasteTriggerKind {
	Automatic,
	PasteAs,
}

export interface DocumentPasteContext {
	readonly only?: HierarchicalKind;
	readonly triggerKind: DocumentPasteTriggerKind;
}

export interface DocumentPasteEditsSession {
	readonly edits: readonly DocumentPasteEdit[];
	dispose(): void;
}

export interface DocumentPasteEditProvider {
	readonly id?: string;
	readonly copyMimeTypes: readonly string[];
	readonly pasteMimeTypes: readonly string[];
	readonly providedPasteEditKinds: readonly HierarchicalKind[];
	prepareDocumentPaste?(model: model.ITextModel, ranges: readonly IRange[], dataTransfer: IReadonlyVSDataTransfer, token: CancellationToken): Promise<IReadonlyVSDataTransfer | undefined>;
	provideDocumentPasteEdits?(model: model.ITextModel, ranges: readonly IRange[], dataTransfer: IReadonlyVSDataTransfer, context: DocumentPasteContext, token: CancellationToken): Promise<DocumentPasteEditsSession | undefined>;
	resolveDocumentPasteEdit?(edit: DocumentPasteEdit, token: CancellationToken): Promise<DocumentPasteEdit>;
}

export interface DocumentDropEdit {
	readonly title: string;
	readonly kind: HierarchicalKind | undefined;
	readonly handledMimeType?: string;
	readonly yieldTo?: readonly DropYieldTo[];
	insertText: string | { readonly snippet: string; };
	additionalEdit?: WorkspaceEdit;
}

export interface DocumentDropEditsSession {
	readonly edits: readonly DocumentDropEdit[];
	dispose(): void;
}

export interface DocumentDropEditProvider {
	readonly id?: string;
	readonly dropMimeTypes?: readonly string[];
	readonly providedDropEditKinds?: readonly HierarchicalKind[];
	provideDocumentDropEdits(model: model.ITextModel, position: IPosition, dataTransfer: IReadonlyVSDataTransfer, token: CancellationToken): ProviderResult<DocumentDropEditsSession>;
	resolveDocumentDropEdit?(edit: DocumentDropEdit, token: CancellationToken): Promise<DocumentDropEdit>;
}

/** One source or target position returned by a cross-resource language feature. */
export type Definition = Location | readonly Location[] | readonly LocationLink[];

/** Standard navigation result; targetSelectionRange identifies the symbol inside its declaration. */
export interface LocationLink {
	readonly uri: URI;
	readonly range: IRange;
	readonly originSelectionRange?: IRange;
	readonly targetSelectionRange?: IRange;
}

export interface Location {
	readonly uri: URI;
	readonly range: IRange;
}

export interface Command {
	id: string;
	title: string;
	tooltip?: string;
	arguments?: unknown[];
}

export namespace Command {
	export function is(value: unknown): value is Command {
		if (!value || typeof value !== 'object') return false;
		const command = value as Command;
		return typeof command.id === 'string' && typeof command.title === 'string';
	}
}

export interface CodeLens {
	range: IRange;
	id?: string;
	command?: Command;
}

export interface CodeLensList {
	readonly lenses: readonly CodeLens[];
	dispose?(): void;
}

export interface CodeLensProvider {
	/** Executes a lens owned by this provider in the originating editor. */
	executeCodeLensCommand?(model: model.ITextModel, command: Command, editorId: string): void | Promise<void>;
	onDidChange?: Event<this>;
	provideCodeLenses(model: model.ITextModel, token: CancellationToken): ProviderResult<CodeLensList>;
	resolveCodeLens?(model: model.ITextModel, codeLens: CodeLens, token: CancellationToken): ProviderResult<CodeLens>;
}

export interface SemanticTokensLegend {
	readonly tokenTypes: readonly string[];
	readonly tokenModifiers: readonly string[];
}

export interface SemanticTokens {
	readonly resultId?: string;
	readonly data: Uint32Array;
}

export interface SemanticTokensEdit {
	readonly start: number;
	readonly deleteCount: number;
	readonly data?: Uint32Array;
}

export interface SemanticTokensEdits {
	readonly resultId?: string;
	readonly edits: readonly SemanticTokensEdit[];
}

export interface DocumentSemanticTokensProvider {
	readonly onDidChange?: Event<void>;
	getLegend(): SemanticTokensLegend;
	provideDocumentSemanticTokens(model: model.ITextModel, lastResultId: string | null, token: CancellationToken): ProviderResult<SemanticTokens | SemanticTokensEdits>;
	releaseDocumentSemanticTokens(resultId: string | undefined): void;
}

/** @internal */
export interface ILanguageIdCodec {
	encodeLanguageId(languageId: string): LanguageId;
	decodeLanguageId(languageId: LanguageId): string;
}

export interface TextEdit {
	range: IRange;
	text: string;
	eol?: model.EndOfLineSequence;
}

/** Options supplied to document and range formatting providers. */
export interface FormattingOptions {
	trimTrailingWhitespace?: boolean;
	tabSize: number;
	insertSpaces: boolean;
}

export interface DocumentFormattingEditProvider {
	readonly extensionId?: ExtensionIdentifier;
	readonly displayName?: string;
	provideDocumentFormattingEdits(model: model.ITextModel, options: FormattingOptions, token: CancellationToken): ProviderResult<TextEdit[]>;
}

export interface DocumentRangeFormattingEditProvider {
	readonly extensionId?: ExtensionIdentifier;
	readonly displayName?: string;
	provideDocumentRangeFormattingEdits(model: model.ITextModel, range: Range, options: FormattingOptions, token: CancellationToken): ProviderResult<TextEdit[]>;
	provideDocumentRangesFormattingEdits?(model: model.ITextModel, ranges: Range[], options: FormattingOptions, token: CancellationToken): ProviderResult<TextEdit[]>;
}

export interface OnTypeFormattingEditProvider {
	readonly extensionId?: ExtensionIdentifier;
	autoFormatTriggerCharacters: string[];
	provideOnTypeFormattingEdits(model: model.ITextModel, position: Position, ch: string, options: FormattingOptions, token: CancellationToken): ProviderResult<TextEdit[]>;
}

/** @internal */
export interface IInplaceReplaceSupportResult {
	value: string;
	range: IRange;
}

/** @internal */
export abstract class TextEdit {
	static asEditOperation(edit: TextEdit): ISingleEditOperation {
		const range = Range.lift(edit.range);
		return range.isEmpty()
			? EditOperation.insert(range.getStartPosition(), edit.text)
			: EditOperation.replace(range, edit.text);
	}

	static isTextEdit(thing: unknown): thing is TextEdit {
		const possibleTextEdit = thing as TextEdit;
		return typeof possibleTextEdit?.text === 'string' && Range.isIRange(possibleTextEdit.range);
	}
}

/** A color in RGBA format. */
export interface IColor {
	readonly red: number;
	readonly green: number;
	readonly blue: number;
	readonly alpha: number;
}

/** String representations for a color. */
export interface IColorPresentation {
	label: string;
	textEdit?: TextEdit;
	additionalTextEdits?: TextEdit[];
}

/** A color range in a text model. */
export interface IColorInformation {
	range: IRange;
	color: IColor;
}

/** A provider of colors for editor models. */
export interface DocumentColorProvider {
	provideDocumentColors(model: model.ITextModel, token: CancellationToken): ProviderResult<readonly IColorInformation[]>;
	provideColorPresentations(model: model.ITextModel, colorInfo: IColorInformation, token: CancellationToken): ProviderResult<readonly IColorPresentation[]>;
}

export enum DocumentHighlightKind {
	Text,
	Read,
	Write,
}

export interface DocumentHighlight {
	range: IRange;
	kind?: DocumentHighlightKind;
}

export interface MultiDocumentHighlight {
	uri: URI;
	highlights: DocumentHighlight[];
}

export interface DocumentHighlightProvider {
	provideDocumentHighlights(model: model.ITextModel, position: Position, token: CancellationToken): ProviderResult<DocumentHighlight[]>;
}

export interface MultiDocumentHighlightProvider {
	readonly selector: LanguageSelector;
	provideMultiDocumentHighlights(primaryModel: model.ITextModel, position: Position, otherModels: model.ITextModel[], token: CancellationToken): ProviderResult<Map<URI, DocumentHighlight[]>>;
}

export interface LinkedEditingRangeProvider {
	provideLinkedEditingRanges(model: model.ITextModel, position: Position, token: CancellationToken): ProviderResult<LinkedEditingRanges>;
}

export interface LinkedEditingRanges {
	ranges: IRange[];
	wordPattern?: RegExp;
}

/** @internal */
export class ProviderId {
	public static fromExtensionId(extensionId: string | undefined): ProviderId {
		return new ProviderId(extensionId, undefined, undefined);
	}

	constructor(
		public readonly extensionId: string | undefined,
		public readonly extensionVersion: string | undefined,
		public readonly providerId: string | undefined
	) {
	}

	toString(): string {
		let result = '';
		if (this.extensionId) {
			result += this.extensionId;
		}
		if (this.extensionVersion) {
			result += `@${this.extensionVersion}`;
		}
		if (this.providerId) {
			result += `:${this.providerId}`;
		}
		if (result.length === 0) {
			result = 'unknown';
		}
		return result;
	}

	toStringWithoutVersion(): string {
		let result = '';
		if (this.extensionId) {
			result += this.extensionId;
		}
		if (this.providerId) {
			result += `:${this.providerId}`;
		}
		return result;
	}
}

/** @internal */
export class VersionedExtensionId {
	public static tryCreate(extensionId: string | undefined, version: string | undefined): VersionedExtensionId | undefined {
		if (!extensionId || !version) {
			return undefined;
		}
		return new VersionedExtensionId(extensionId, version);
	}

	constructor(
		public readonly extensionId: string,
		public readonly version: string,
	) { }

	toString(): string {
		return `${this.extensionId}@${this.version}`;
	}
}

export interface ITokenizationSupportChangedEvent {
	readonly changedLanguages: string[];
	readonly changedColorMap: boolean;
}

export interface ILazyTokenizationSupport<TSupport> {
	readonly tokenizationSupport: Promise<TSupport | null>;
}

export class LazyTokenizationSupport<TSupport> extends Disposable implements ILazyTokenizationSupport<TSupport> {
	private support: Promise<TSupport & IDisposable | null> | undefined;

	constructor(private readonly createSupport: () => Promise<TSupport & IDisposable | null>) {
		super();
	}

	get tokenizationSupport(): Promise<TSupport | null> {
		this.support ??= this.createSupport();
		return this.support;
	}

	public override dispose(): void {
		void this.support?.then(support => support?.dispose());
		super.dispose();
	}
}

export interface ITokenizationRegistry<TSupport> {
	readonly onDidChange: Event<ITokenizationSupportChangedEvent>;
	handleChange(languageIds: string[]): void;
	register(languageId: string, support: TSupport): IDisposable;
	registerFactory(languageId: string, factory: ILazyTokenizationSupport<TSupport>): IDisposable;
	getOrCreate(languageId: string): Promise<TSupport | null>;
	get(languageId: string): TSupport | null;
	isResolved(languageId: string): boolean;
	setColorMap(colorMap: Color[]): void;
	getColorMap(): Color[] | null;
	getDefaultBackground(): Color | null;
}

export interface IState {
	clone(): IState;
	equals(other: IState): boolean;
}

export interface Token {
	readonly offset: number;
	readonly type: string;
	readonly language: string;
	readonly presentation?: LanguageToken['presentation'];
	readonly modifiers?: readonly string[];
	readonly balancedBrackets?: false;
}

export interface TokenizationResult {
	readonly tokens: readonly Token[];
	readonly endState: IState;
}

export interface EncodedTokenizationResult {
	readonly tokens: Uint32Array;
	readonly endState: IState;
	readonly rawTokens?: readonly Token[];
}

export interface ITokenizationSupport {
	getInitialState(): IState;
	tokenize(line: string, hasEOL: boolean, state: IState): TokenizationResult;
	tokenizeEncoded?(line: string, hasEOL: boolean, state: IState): EncodedTokenizationResult;
}

export const TokenizationRegistry: ITokenizationRegistry<ITokenizationSupport> = new TokenizationRegistryImpl();

/** Common immutable request context passed to a language feature provider. */
export interface LanguageFeatureRequest {
	readonly model: model.ITextModel;
	readonly snapshot: TextSnapshot;
	readonly languageId: string;
	readonly modelLanguageId: string;
	readonly token: CancellationToken;
}

interface HierarchyItem {
	readonly _sessionId: string;
	readonly _itemId: string;
	readonly name: string;
	readonly kind: SymbolKind;
	readonly detail?: string;
	readonly uri: URI;
	readonly range: IRange;
	readonly selectionRange: IRange;
}

export interface CallHierarchyItem extends HierarchyItem { }
export interface TypeHierarchyItem extends HierarchyItem { }

export interface IncomingCall {
	readonly from: CallHierarchyItem;
	readonly fromRanges: readonly IRange[];
}

export interface OutgoingCall {
	readonly to: CallHierarchyItem;
	readonly fromRanges: readonly IRange[];
}

export interface LanguageHierarchyRequest extends LanguageFeatureRequest {
	readonly resource: URI;
	readonly position: Position;
}

export interface CallHierarchySession extends IDisposable {
	readonly roots: readonly CallHierarchyItem[];
}

export interface CallHierarchyProvider {
	prepareCallHierarchy(model: model.ITextModel, position: Position, token: CancellationToken): ProviderResult<CallHierarchySession>;
	provideIncomingCalls(item: CallHierarchyItem, token: CancellationToken): ProviderResult<readonly IncomingCall[]>;
	provideOutgoingCalls(item: CallHierarchyItem, token: CancellationToken): ProviderResult<readonly OutgoingCall[]>;
}

export interface TypeHierarchySession extends IDisposable {
	readonly roots: readonly TypeHierarchyItem[];
}

export interface TypeHierarchyProvider {
	prepareTypeHierarchy(model: model.ITextModel, position: Position, token: CancellationToken): ProviderResult<TypeHierarchySession>;
	provideSupertypes(item: TypeHierarchyItem, token: CancellationToken): ProviderResult<readonly TypeHierarchyItem[]>;
	provideSubtypes(item: TypeHierarchyItem, token: CancellationToken): ProviderResult<readonly TypeHierarchyItem[]>;
}

export enum CodeActionTriggerType { Invoke = 1, Auto = 2 }

export interface CodeAction {
	readonly title: string;
	readonly kind?: string;
	readonly isPreferred?: boolean;
	readonly isAI?: boolean;
	readonly disabledReason?: string;
	readonly edit?: WorkspaceEdit;
	readonly data?: unknown;
}

export interface CodeActionContext {
	readonly diagnostics: readonly LanguageDiagnostic[];
	readonly only?: readonly string[];
}

export interface LanguageCodeActionRequest extends LanguageFeatureRequest {
	readonly resource: URI;
	readonly range: Range;
	readonly diagnostics: readonly LanguageDiagnostic[];
	readonly only?: readonly string[];
}

/** Provider resources remain alive until the consuming action set is disposed. */
export interface CodeActionList extends IDisposable {
	readonly actions: readonly CodeAction[];
}

export interface CodeActionProvider {
	/** Declared kinds supply configuration suggestions without requesting actions from a document. */
	readonly providedCodeActionKinds?: readonly string[];
	provideCodeActions(model: model.ITextModel, range: Range, context: CodeActionContext, token: CancellationToken): ProviderResult<CodeActionList>;
	resolveCodeAction?(action: CodeAction, token: CancellationToken): ProviderResult<CodeAction>;
}

export interface LanguageColorRequest extends LanguageFeatureRequest {
	readonly resource?: URI;
}

export interface LanguageColorPresentationRequest extends LanguageFeatureRequest {
	readonly color: IColor;
	readonly range: Range;
	readonly resource?: URI;
}

export enum SymbolKind {
	File = 0,
	Module = 1,
	Namespace = 2,
	Package = 3,
	Class = 4,
	Method = 5,
	Property = 6,
	Field = 7,
	Constructor = 8,
	Enum = 9,
	Interface = 10,
	Function = 11,
	Variable = 12,
	Constant = 13,
	String = 14,
	Number = 15,
	Boolean = 16,
	Array = 17,
	Object = 18,
	Key = 19,
	Null = 20,
	EnumMember = 21,
	Struct = 22,
	Event = 23,
	Operator = 24,
	TypeParameter = 25,
}

/** Semantic artwork shared by symbol navigation surfaces. */
export namespace SymbolKinds {
	const names = [
		'file', 'module', 'namespace', 'package', 'class', 'method', 'property', 'field', 'constructor',
		'enum', 'interface', 'function', 'variable', 'constant', 'string', 'number', 'boolean', 'array',
		'object', 'key', 'null', 'enumMember', 'struct', 'event', 'operator', 'typeParameter',
	];

	export function fromParserKind(kind: string): SymbolKind {
		switch (kind) {
			case 'trait': return SymbolKind.Interface;
			case 'test': case 'macro': return SymbolKind.Function;
			default: {
				const index = names.indexOf(kind);
				return index < 0 ? SymbolKind.Object : index;
			}
		}
	}

	export function toIcon(kind: SymbolKind): ThemeIcon {
		const name = names[kind];
		switch (name) {
			case 'file': return Lxicon.file;
			case 'module': case 'namespace': case 'package': return Lxicon.folders;
			case 'method': case 'function': case 'constructor': return Lxicon.symbolMethod;
			case 'string': case 'number': case 'boolean': case 'null': return Lxicon.text;
			case 'property': case 'field': case 'key': case 'variable': case 'constant': case 'enumMember': return Lxicon.tag;
			default: return Lxicon.code;
		}
	}
}


export interface DocumentSymbol {
	readonly name: string;
	readonly detail?: string;
	readonly kind: SymbolKind;
	readonly range: Range;
	readonly selectionRange: Range;
	readonly children?: readonly DocumentSymbol[];
}

/** Builds containing scopes from flat parser symbols without retaining a text snapshot. */
export function nestDocumentSymbols(values: readonly DocumentSymbol[]): readonly DocumentSymbol[] {
	interface SymbolNode { readonly symbol: DocumentSymbol; readonly children: SymbolNode[]; }
	const symbols = [...values].sort((a, b) =>
		a.range.startLineNumber - b.range.startLineNumber || a.range.startColumn - b.range.startColumn || b.range.endLineNumber - a.range.endLineNumber || b.range.endColumn - a.range.endColumn);
	const roots: SymbolNode[] = [];
	const stack: SymbolNode[] = [];
	for (const symbol of symbols) {
		while (stack.length && (!stack.at(-1)!.symbol.range.containsRange(symbol.range) || stack.at(-1)!.symbol.range.equalsRange(symbol.range))) stack.pop();
		const node: SymbolNode = { symbol, children: [] };
		(stack.at(-1)?.children ?? roots).push(node);
		stack.push(node);
	}
	const freeze = ({ symbol, children }: SymbolNode): DocumentSymbol => children.length
		? Object.freeze({ ...symbol, children: Object.freeze(children.map(freeze)) }) : symbol;
	return Object.freeze(roots.map(freeze));
}

export interface LanguageDocumentSymbolRequest extends LanguageFeatureRequest {
	readonly resource?: URI;
}

export interface DocumentSymbolProvider {
	provideDocumentSymbols(model: model.ITextModel, token: CancellationToken): ProviderResult<readonly DocumentSymbol[]>;
}

export class FoldingRangeKind {
	static readonly Comment = new FoldingRangeKind('comment');
	static readonly Imports = new FoldingRangeKind('imports');
	static readonly Region = new FoldingRangeKind('region');

	static fromValue(value: string): FoldingRangeKind {
		switch (value) {
			case 'comment': return FoldingRangeKind.Comment;
			case 'imports': return FoldingRangeKind.Imports;
			case 'region': return FoldingRangeKind.Region;
			default: return new FoldingRangeKind(value);
		}
	}

	constructor(readonly value: string) { }
}

export interface FoldingRange {
	readonly start: number;
	readonly end: number;
	readonly kind?: FoldingRangeKind;
}

export interface FoldingContext { }

export interface FoldingRangeSnapshot {
	readonly resultId?: string;
	readonly ranges: readonly FoldingRange[];
}

export interface FoldingRangeUpdate extends FoldingRangeSnapshot {
	/** Replace a window in the supplied snapshot and shift the remaining suffix. */
	readonly splice?: { readonly start: number; readonly deleteCount: number; readonly suffixShift: number; };
}

export interface LanguageFoldingRangeRequest extends LanguageFeatureRequest {
	readonly resource?: URI;
}

export interface FoldingRangeProvider {
	/** Stable identity for selecting a provider independently of registration order. */
	readonly id?: string;
	readonly onDidChange?: Event<this>;
	provideFoldingRangeEdits?(model: model.ITextModel, previous: FoldingRangeSnapshot | undefined, token: CancellationToken): ProviderResult<FoldingRangeUpdate>;
	provideFoldingRanges(model: model.ITextModel, context: FoldingContext, token: CancellationToken): ProviderResult<readonly FoldingRange[]>;
}

export interface LanguageLocationRequest extends LanguageFeatureRequest {
	readonly resource: URI;
	readonly position: Position;
}

export interface ReferenceContext {
	readonly includeDeclaration: boolean;
}

export interface DefinitionProvider {
	provideDefinition(model: model.ITextModel, position: Position, token: CancellationToken): ProviderResult<Definition>;
}

export interface DeclarationProvider {
	provideDeclaration(model: model.ITextModel, position: Position, token: CancellationToken): ProviderResult<Definition>;
}

export interface ImplementationProvider {
	provideImplementation(model: model.ITextModel, position: Position, token: CancellationToken): ProviderResult<Definition>;
}

export interface TypeDefinitionProvider {
	provideTypeDefinition(model: model.ITextModel, position: Position, token: CancellationToken): ProviderResult<Definition>;
}

export interface ReferenceProvider {
	provideReferences(model: model.ITextModel, position: Position, context: ReferenceContext, token: CancellationToken): ProviderResult<readonly Location[]>;
}

export interface Hover {
	readonly range?: IRange;
	readonly contents: readonly IMarkdownString[];
}

export interface HoverProvider {
	provideHover(model: model.ITextModel, position: Position, token: CancellationToken): ProviderResult<Hover>;
}

export enum InlayHintKind {
	Type = 1,
	Parameter = 2,
}

export interface InlayHintLabelPart {
	readonly label: string;
	readonly tooltip?: string | IMarkdownString;
	readonly command?: Command;
	readonly location?: Location;
}

export interface InlayHint {
	readonly position: IPosition;
	readonly label: string | readonly InlayHintLabelPart[];
	readonly kind?: InlayHintKind;
	readonly tooltip?: string | IMarkdownString;
	readonly textEdits?: readonly TextEdit[];
	readonly paddingLeft?: boolean;
	readonly paddingRight?: boolean;
}

export interface LanguageInlayHintsRequest extends LanguageFeatureRequest {
	readonly resource?: URI;
	readonly range: Range;
}

export interface InlayHintList {
	readonly hints: readonly InlayHint[];
	dispose(): void;
}

export interface InlayHintsProvider {
	readonly displayName?: string;
	readonly onDidChangeInlayHints?: Event<void>;
	resolveInlayHint?(hint: InlayHint, token: CancellationToken): ProviderResult<InlayHint>;
	provideInlayHints(model: model.ITextModel, range: Range, token: CancellationToken): ProviderResult<InlayHintList>;
}

export class SelectedSuggestionInfo {
	constructor(
		public readonly range: IRange,
		public readonly text: string,
		public readonly completionKind: CompletionItemKind,
		public readonly isSnippetText: boolean,
	) {
	}

	public equals(other: SelectedSuggestionInfo): boolean {
		return Range.lift(this.range).equalsRange(other.range)
			&& this.text === other.text
			&& this.completionKind === other.completionKind
			&& this.isSnippetText === other.isSnippetText;
	}
}

export interface InlineCompletion {
	readonly command?: Command;
	readonly shownCommand?: Command;
	readonly showInlineEditMenu?: boolean;
	readonly uri?: URI;
	readonly correlationId?: string;
	readonly isInlineEdit?: boolean;
	readonly showRange?: Range;
	readonly jumpToPosition?: Position;
	readonly supportsRename?: boolean;
	readonly insertText: string | { readonly snippet: string; } | undefined;
	/** Repairs missing and unexpected brackets using the document's lexical context. */
	readonly completeBracketPairs?: boolean;
	readonly range?: Range;
	readonly filterText?: string;
	readonly commandId?: string;
	readonly additionalTextEdits?: readonly TextEdit[];
}

export type InlineCompletionsDisposeReason = { kind: 'lostRace' | 'tokenCancellation' | 'other' | 'empty' | 'notTaken'; };

export enum InlineCompletionEndOfLifeReasonKind {
	Accepted = 0,
	Rejected = 1,
	Ignored = 2,
}

export type InlineCompletionEndOfLifeReason<TInlineCompletion = InlineCompletion> = {
	kind: InlineCompletionEndOfLifeReasonKind.Accepted; // User did an explicit action to accept
	alternativeAction: boolean; // Whether the user performed an alternative action.
} | {
	kind: InlineCompletionEndOfLifeReasonKind.Rejected; // User did an explicit action to reject
} | {
	kind: InlineCompletionEndOfLifeReasonKind.Ignored;
	supersededBy?: TInlineCompletion;
	userTypingDisagreed: boolean;
};

export type LifetimeSummary = {
	requestUuid: string;
	correlationId: string | undefined;
	partiallyAccepted: number;
	partiallyAcceptedCountSinceOriginal: number;
	partiallyAcceptedRatioSinceOriginal: number;
	partiallyAcceptedCharactersSinceOriginal: number;
	shown: boolean;
	shownDuration: number;
	shownDurationUncollapsed: number;
	timeUntilShown: number | undefined;
	timeUntilActuallyShown: number | undefined;
	timeUntilProviderRequest: number;
	timeUntilProviderResponse: number;
	notShownReason: string | undefined;
	editorType: string;
	viewKind: string | undefined;
	preceeded: boolean;
	languageId: string;
	requestReason: string;
	performanceMarkers?: string;
	cursorColumnDistance?: number;
	cursorLineDistance?: number;
	lineCountOriginal?: number;
	lineCountModified?: number;
	characterCountOriginal?: number;
	characterCountModified?: number;
	disjointReplacements?: number;
	sameShapeReplacements?: boolean;
	typingInterval: number;
	typingIntervalCharacterCount: number;
	selectedSuggestionInfo: boolean;
	availableProviders: string;
	skuPlan: string | undefined;
	skuType: string | undefined;
	renameCreated: boolean | undefined;
	renameDuration: number | undefined;
	renameTimedOut: boolean | undefined;
	renameDroppedOtherEdits: number | undefined;
	renameDroppedRenameEdits: number | undefined;
	editKind: string | undefined;
	longDistanceHintVisible?: boolean;
	longDistanceHintDistance?: number;
	isForAnotherDocument?: boolean;
};

export enum PartialAcceptTriggerKind { Word, Line, Suggest }
export interface PartialAcceptInfo { readonly kind: PartialAcceptTriggerKind; readonly acceptedLength: number; }
export interface IInlineCompletionChangeHint { readonly data?: unknown; }
export type InlineCompletionCommand = { command: Command; icon?: ThemeIcon; };

export interface InlineCompletions {
	readonly commands?: readonly InlineCompletionCommand[];
	readonly enableForwardStability?: boolean;
	readonly keepOnSelectionChange?: boolean;
	readonly items: readonly InlineCompletion[];
	readonly suppressSuggestions?: boolean;
}

export enum InlineCompletionTriggerKind {
	Automatic = 0,
	Explicit = 1,
}

export interface InlineCompletionContext {
	readonly triggerKind: InlineCompletionTriggerKind;
	readonly selectedSuggestionInfo: SelectedSuggestionInfo | undefined;
	readonly userPrompt?: string;
	readonly requestUuid: string;
	readonly includeInlineEdits: boolean;
	readonly includeInlineCompletions: boolean;
	readonly requestIssuedDateTime: number;
	readonly earliestShownDateTime: number;
	readonly changeHint?: IInlineCompletionChangeHint;
}

export interface InlineCompletionsProvider<T extends InlineCompletions = InlineCompletions> {
	readonly onDidChangeInlineCompletions?: Event<IInlineCompletionChangeHint | void>;
	readonly providerId?: ProviderId;
	readonly groupId?: string;
	readonly yieldsToGroupIds?: readonly string[];
	readonly excludesGroupIds?: readonly string[];
	readonly debounceDelayMs?: number;
	readonly displayName?: string;
	provideInlineCompletions(model: model.ITextModel, position: Position, context: InlineCompletionContext, token: CancellationToken): ProviderResult<T>;
	handleItemDidShow?(completions: T, item: InlineCompletion, updatedInsertText: string, editDeltaInfo: import('./textModelEditSource.js').EditDeltaInfo): void;
	handlePartialAccept?(completions: T, item: InlineCompletion, acceptedCharacters: number, info: PartialAcceptInfo): void;
	handleRejection?(completions: T, item: InlineCompletion): void;
	handleEndOfLifetime?(completions: T, item: InlineCompletion, reason: InlineCompletionEndOfLifeReason, summary: LifetimeSummary): void;
	disposeInlineCompletions?(completions: T, reason: InlineCompletionsDisposeReason): void;
}

export interface ParameterInformation {
	readonly label: string | [number, number];
	readonly documentation?: string | IMarkdownString;
}

export interface SignatureInformation {
	readonly label: string;
	readonly documentation?: string | IMarkdownString;
	readonly parameters: readonly ParameterInformation[];
	readonly activeParameter?: number;
}

export interface SignatureHelp {
	readonly signatures: readonly SignatureInformation[];
	readonly activeSignature: number;
	readonly activeParameter: number;
}

export interface LanguageParameterHintsRequest extends LanguageFeatureRequest {
	readonly resource?: URI;
	readonly position: Position;
	readonly context: SignatureHelpContext;
}

export enum SignatureHelpTriggerKind {
	Invoke = 1,
	TriggerCharacter = 2,
	ContentChange = 3,
}

export interface SignatureHelpContext {
	readonly triggerKind: SignatureHelpTriggerKind;
	readonly triggerCharacter?: string;
	readonly isRetrigger: boolean;
	readonly activeSignatureHelp?: SignatureHelp;
}

export interface SignatureHelpResult extends IDisposable {
	readonly value: SignatureHelp;
}

export interface SignatureHelpProvider {
	readonly signatureHelpTriggerCharacters?: readonly string[];
	readonly signatureHelpRetriggerCharacters?: readonly string[];
	provideSignatureHelp(model: model.ITextModel, position: Position, token: CancellationToken, context: SignatureHelpContext): ProviderResult<SignatureHelpResult>;
}

export interface LanguageRenameRequest extends LanguageFeatureRequest {
	readonly resource: URI;
	readonly position: Position;
	readonly newName?: string;
}

export interface RenameLocation {
	readonly range: Range;
	readonly text: string;
}

export interface RenameProvider {
	resolveRenameLocation?(model: model.ITextModel, position: Position, token: CancellationToken): ProviderResult<RenameLocation>;
	provideRenameEdits(model: model.ITextModel, position: Position, newName: string, token: CancellationToken): ProviderResult<WorkspaceEdit>;
}

export interface SelectionRange {
	readonly range: IRange;
}

export interface SelectionRangeProvider {
	provideSelectionRanges(model: model.ITextModel, positions: Position[], token: CancellationToken): ProviderResult<SelectionRange[][]>;
}

export interface ILink {
	range: IRange;
	url?: URI | string;
	tooltip?: string;
}

export interface ILinksList {
	readonly links: readonly ILink[];
	dispose?(): void;
}

export interface LanguageLinkRequest extends LanguageFeatureRequest {
	readonly resource?: URI;
}

export interface LinkProvider {
	provideLinks(model: model.ITextModel, token: CancellationToken): ProviderResult<ILinksList>;
}

/** Creates a request from the model's current snapshot and a caller-owned cancellation token. */
export function createLanguageFeatureRequest(model: model.ITextModel, languageId: string, token: CancellationToken): LanguageFeatureRequest {
	return Object.freeze({ model, snapshot: model.createVersionedSnapshot(), languageId, modelLanguageId: model.getLanguageId(), token });
}

/** Returns whether a provider result may still be applied to the request's model. */
export function isLanguageFeatureRequestCurrent(request: LanguageFeatureRequest): boolean {
	return !request.token.isCancellationRequested
		&& !request.model.isDisposed()
		&& request.model.getVersionId() === request.snapshot.version
		&& request.model.getLanguageId() === request.modelLanguageId;
}

export enum CompletionTriggerKind {
	Invoke = 0,
	TriggerCharacter = 1,
	TriggerForIncompleteCompletions = 2,
}

export interface LanguageCompletionInvokeContext {
	readonly triggerKind: CompletionTriggerKind.Invoke;
}

export interface LanguageCompletionTriggerCharacterContext {
	readonly triggerKind: CompletionTriggerKind.TriggerCharacter;
	readonly triggerCharacter: string;
}

export interface LanguageCompletionIncompleteRefreshContext {
	readonly triggerKind: CompletionTriggerKind.TriggerForIncompleteCompletions;
}

export type CompletionContext = (LanguageCompletionInvokeContext | LanguageCompletionTriggerCharacterContext | LanguageCompletionIncompleteRefreshContext) & { readonly requestId?: number; };

export interface LanguageCompletionRequest {
	readonly languageId: string;
	readonly resource?: URI;
	readonly position: Position;
	readonly context: CompletionContext;
}



export interface LanguageCompletionProviderRequest extends LanguageCompletionRequest {
	readonly requestId: number;
	readonly snapshot: TextSnapshot;
}

export function createCompletionRequest(model: model.ITextModel, position: Position, context: CompletionContext): LanguageCompletionProviderRequest {
	return { languageId: model.getLanguageId(), resource: model.uri, position, context, requestId: context.requestId ?? model.getVersionId(), snapshot: model.createVersionedSnapshot() };
}

export type CompletionItem = Omit<LanguageCompletionItem, 'providerId' | 'id' | 'hasDeferredDetails'>;

export interface CompletionList {
	readonly suggestions: readonly CompletionItem[];
	readonly incomplete?: boolean;
	dispose?(): void;
}

export interface CompletionItemProvider {
	readonly triggerCharacters?: readonly string[];
	provideCompletionItems(model: model.ITextModel, position: Position, context: CompletionContext, token: CancellationToken): ProviderResult<CompletionList>;
	resolveCompletionItem?(item: CompletionItem, token: CancellationToken): ProviderResult<CompletionItem>;
}

/** Identity and deferred data retained by the completion worker for a single request. */
export interface CompletionCandidate extends CompletionItem {
	readonly id: string;
	readonly resolveData?: unknown;
}

export interface LanguageCompletionProviderCommandRequest {
	readonly languageId: string;
	readonly resource?: URI;
	readonly snapshot: TextSnapshot;
	readonly command: LanguageCompletionCommand;
}

export interface CompletionCandidateList extends CompletionList {
	readonly suggestions: readonly CompletionCandidate[];
}

export interface CompletionProviderRegistrationOptions {
	readonly id: string;
	readonly selector?: LanguageSelector;
	readonly languageIds: readonly string[];
	readonly triggerCharacters?: readonly string[];
	provideCompletionItems(model: model.ITextModel, position: Position, context: CompletionContext, token: CancellationToken): ProviderResult<CompletionCandidateList>;
	resolveCompletionItem?(item: CompletionCandidate, token: CancellationToken): ProviderResult<LanguageCompletionItemDetails>;
	executeCompletionCommand?(request: LanguageCompletionProviderCommandRequest, token: CancellationToken): void | PromiseLike<void>;
}

export interface LanguageCompletionProviderMetadata {
	readonly id: string;
	readonly selector?: LanguageSelector;
	readonly languageIds: readonly string[];
	readonly triggerCharacters: readonly string[];
}

export interface LanguageCompletionProviderCatalog {
	readonly revision: number;
	readonly providers: readonly LanguageCompletionProviderMetadata[];
}

export interface LanguageCompletionProviderCatalogSource {
	readonly providerCatalog: LanguageCompletionProviderCatalog;
	readonly providerCatalogReady: boolean;
	readonly onDidChangeProviderCatalog: Event<LanguageCompletionProviderCatalog>;
	waitForProviderCatalog(): Promise<LanguageCompletionProviderCatalog>;
}

export interface RegisteredLanguageCompletionProvider extends LanguageCompletionProviderMetadata {
	provideCompletionItems(model: model.ITextModel, position: Position, context: CompletionContext, token: CancellationToken): ProviderResult<CompletionCandidateList>;
	resolveCompletionItem?(item: CompletionCandidate, token: CancellationToken): ProviderResult<LanguageCompletionItemDetails>;
	executeCompletionCommand?(request: LanguageCompletionProviderCommandRequest, token: CancellationToken): void | PromiseLike<void>;
}

/** One caller-owned provider set that can be atomically replaced. */
export interface LanguageCompletionProviderRegistration extends IDisposable {
	replace(providers: readonly CompletionProviderRegistrationOptions[]): void;
}

export function createLanguageCompletionInvokeContext(): LanguageCompletionInvokeContext {
	return INVOKE_CONTEXT;
}

export function createLanguageCompletionTriggerCharacterContext(triggerCharacter: string): LanguageCompletionTriggerCharacterContext {
	assertTriggerCharacter(triggerCharacter);
	return Object.freeze({
		triggerKind: CompletionTriggerKind.TriggerCharacter,
		triggerCharacter,
	});
}

export function createLanguageCompletionIncompleteRefreshContext(): LanguageCompletionIncompleteRefreshContext {
	return INCOMPLETE_REFRESH_CONTEXT;
}

export function assertLanguageCompletionRequest(request: LanguageCompletionRequest): void {
	if (typeof request !== 'object' || request === null) {
		throw new TypeError('Language completion request must be an object');
	}
	assertLanguageId(request.languageId);
	if (request.resource !== undefined && typeof request.resource.toString !== 'function') throw new TypeError('Language completion resource must be a URI');
	assertLanguageCompletionContext(request.context);
}

export function languageCompletionProviderMatches(provider: LanguageCompletionProviderMetadata, languageId: string, context: CompletionContext, document?: model.ITextModel): boolean {
	assertProviderMetadata(provider);
	assertLanguageId(languageId);
	assertLanguageCompletionContext(context);
	if (context.triggerKind === CompletionTriggerKind.TriggerCharacter && !provider.triggerCharacters.includes(context.triggerCharacter)) return false;
	if (provider.selector !== undefined && document) {
		return score(provider.selector, document.uri, languageId, model.shouldSynchronizeModel(document), undefined, undefined) > 0;
	}
	return provider.languageIds.includes('*') || provider.languageIds.includes(languageId);
}

const INVOKE_CONTEXT = Object.freeze({
	triggerKind: CompletionTriggerKind.Invoke,
});

const INCOMPLETE_REFRESH_CONTEXT = Object.freeze({
	triggerKind: CompletionTriggerKind.TriggerForIncompleteCompletions,
});

export function normalizeCompletionProvider(provider: CompletionProviderRegistrationOptions): RegisteredLanguageCompletionProvider {
	if (typeof provider !== 'object' || provider === null) {
		throw new TypeError('Language completion provider must be an object');
	}
	assertLanguageProviderId(provider.id, 'Language completion provider ID');
	if (!isNonEmptyArray(provider.languageIds)) {
		throw new TypeError('Language completion provider must declare language IDs');
	}
	const languageIds = provider.languageIds.map(languageId => {
		assertLanguageSelector(languageId);
		return languageId;
	});
	if (new Set(languageIds).size !== languageIds.length) {
		throw new RangeError('Language completion provider language IDs must be unique');
	}
	const triggerCharacters = [...(provider.triggerCharacters ?? [])];
	for (const character of triggerCharacters) assertTriggerCharacter(character);
	if (new Set(triggerCharacters).size !== triggerCharacters.length) {
		throw new RangeError('Language completion provider trigger characters must be unique');
	}
	if (typeof provider.provideCompletionItems !== 'function') {
		throw new TypeError('Language completion provider must implement provideCompletionItems');
	}
	if (provider.resolveCompletionItem !== undefined && typeof provider.resolveCompletionItem !== 'function') {
		throw new TypeError('Language completion provider resolveCompletionItem must be a function');
	}
	if (provider.executeCompletionCommand !== undefined && typeof provider.executeCompletionCommand !== 'function') throw new TypeError('Language completion provider executeCompletionCommand must be a function');
	return Object.freeze({
		id: provider.id,
		languageIds: Object.freeze(languageIds),
		...(provider.selector !== undefined ? { selector: provider.selector } : {}),
		triggerCharacters: Object.freeze(triggerCharacters),
		provideCompletionItems: provider.provideCompletionItems.bind(provider),
		...(provider.resolveCompletionItem === undefined ? {} : { resolveCompletionItem: provider.resolveCompletionItem.bind(provider) }),
		...(provider.executeCompletionCommand === undefined ? {} : { executeCompletionCommand: provider.executeCompletionCommand.bind(provider) }),
	});
}

function assertProviderMetadata(provider: LanguageCompletionProviderMetadata): void {
	if (typeof provider !== 'object' || provider === null) {
		throw new TypeError('Language completion provider metadata must be an object');
	}
	assertLanguageProviderId(provider.id, 'Language completion provider ID');
	if (!isNonEmptyArray(provider.languageIds)) {
		throw new TypeError('Language completion provider metadata must declare language IDs');
	}
	for (const languageId of provider.languageIds) assertLanguageSelector(languageId);
	if (!Array.isArray(provider.triggerCharacters)) {
		throw new TypeError('Language completion provider metadata trigger characters must be an array');
	}
	for (const character of provider.triggerCharacters) assertTriggerCharacter(character);
}

export function assertLanguageCompletionContext(context: CompletionContext): void {
	if (typeof context !== 'object' || context === null) {
		throw new TypeError('Language completion context must be an object');
	}
	if (context.triggerKind === CompletionTriggerKind.TriggerCharacter) {
		assertTriggerCharacter(context.triggerCharacter);
		return;
	}
	if (
		context.triggerKind !== CompletionTriggerKind.Invoke &&
		context.triggerKind !== CompletionTriggerKind.TriggerForIncompleteCompletions
	) {
		throw new TypeError(`Unknown language completion trigger kind '${(context as CompletionContext).triggerKind}'`);
	}
}

export function assertLanguageProviderId(value: unknown, owner: string): asserts value is string {
	if (
		typeof value !== 'string' ||
		!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
	) {
		throw new TypeError(`${owner} must contain only letters, digits, dot, underscore, or hyphen`);
	}
}

function assertTriggerCharacter(value: unknown): asserts value is string {
	if (typeof value !== 'string' || [...value].length !== 1) {
		throw new TypeError('Language completion trigger character must contain one Unicode code point');
	}
}

export interface SyntaxRequest {
	readonly languageId: string;
	/** Hypothetical lines, starting in the lexical state of the real document. */
	readonly tokenize?: { readonly lineNumber: number; readonly lines: readonly string[]; };
}

export interface SyntaxProviderRequest extends SyntaxRequest {
	readonly requestId: number;
	readonly snapshot: TextSnapshot;
	readonly model?: TextModel;
}

export interface SyntaxTokenizationRequest extends SyntaxProviderRequest {
	readonly tokenize: NonNullable<SyntaxRequest['tokenize']>;
}

export interface SyntaxProvider {
	readonly id: string;
	readonly languageIds: readonly string[];
	readonly tokenPriority?: number;
	readonly diagnosticPriority?: number;
	provideTokens?(request: SyntaxProviderRequest, token: CancellationToken): LanguageTokenResult | undefined | PromiseLike<LanguageTokenResult | undefined>;
	/** Returns tokens relative to the proposed lines without changing document state. */
	provideTokensForLines?(request: SyntaxTokenizationRequest, token: CancellationToken): LanguageTokenResult | undefined | PromiseLike<LanguageTokenResult | undefined>;
	provideDiagnostics?(request: SyntaxProviderRequest, token: CancellationToken): LanguageDiagnosticResult | undefined | PromiseLike<LanguageDiagnosticResult | undefined>;
	synchronizeDocument?(synchronization: LanguageWorkerDocumentSynchronization): void;
}

export interface RegisteredSyntaxProvider {
	readonly id: string;
	readonly languageIds: readonly string[];
	readonly tokenPriority: number;
	readonly diagnosticPriority: number;
	readonly provideTokens?: NonNullable<SyntaxProvider['provideTokens']>;
	readonly provideTokensForLines?: NonNullable<SyntaxProvider['provideTokensForLines']>;
	readonly provideDiagnostics?: NonNullable<SyntaxProvider['provideDiagnostics']>;
	readonly synchronizeDocument?: NonNullable<SyntaxProvider['synchronizeDocument']>;
}

export function assertSyntaxRequest(request: SyntaxRequest): void {
	if (typeof request !== 'object' || request === null) {
		throw new TypeError('Syntax request must be an object');
	}
	assertLanguageId(request.languageId);
	if (request.tokenize !== undefined) {
		const { lineNumber, lines } = request.tokenize;
		if (!Number.isSafeInteger(lineNumber) || lineNumber < 1) throw new RangeError('Tokenization start line must be positive');
		if (!Array.isArray(lines) || lines.length === 0 || lines.some(line => typeof line !== 'string' || /[\r\n]/.test(line))) {
			throw new TypeError('Tokenization requires non-empty lines without line endings');
		}
	}
}

export function normalizeSyntaxProvider(provider: SyntaxProvider): RegisteredSyntaxProvider {
	if (typeof provider !== 'object' || provider === null) {
		throw new TypeError('Syntax provider must be an object');
	}
	assertLanguageProviderId(provider.id, 'Syntax provider ID');
	if (!isNonEmptyArray(provider.languageIds)) {
		throw new TypeError('Syntax provider must declare language IDs');
	}
	const languageIds = provider.languageIds.map(languageId => {
		assertLanguageSelector(languageId);
		return languageId;
	});
	if (new Set(languageIds).size !== languageIds.length) {
		throw new RangeError('Syntax provider language IDs must be unique');
	}
	if (provider.provideTokens !== undefined && typeof provider.provideTokens !== 'function') {
		throw new TypeError('Syntax provider provideTokens must be a function');
	}
	if (provider.provideTokensForLines !== undefined && (typeof provider.provideTokensForLines !== 'function' || !provider.provideTokens)) {
		throw new TypeError('Syntax provider provideTokensForLines requires a token provider and must be a function');
	}
	if (provider.tokenPriority !== undefined && (!Number.isSafeInteger(provider.tokenPriority) || !provider.provideTokens)) {
		throw new TypeError('Syntax provider token priority requires a token provider and must be a safe integer');
	}
	if (provider.provideDiagnostics !== undefined && typeof provider.provideDiagnostics !== 'function') {
		throw new TypeError('Syntax provider provideDiagnostics must be a function');
	}
	if (provider.diagnosticPriority !== undefined && (!Number.isSafeInteger(provider.diagnosticPriority) || !provider.provideDiagnostics)) {
		throw new TypeError('Syntax provider diagnostic priority requires a diagnostic provider and must be a safe integer');
	}
	if (provider.synchronizeDocument !== undefined && typeof provider.synchronizeDocument !== 'function') {
		throw new TypeError('Syntax provider synchronizeDocument must be a function');
	}
	if (!provider.provideTokens && !provider.provideDiagnostics) {
		throw new TypeError('Syntax provider must implement tokens or diagnostics');
	}
	return Object.freeze({
		id: provider.id,
		languageIds: Object.freeze(languageIds),
		tokenPriority: provider.tokenPriority ?? 0,
		diagnosticPriority: provider.diagnosticPriority ?? 0,
		...(provider.provideTokens === undefined ? {} : { provideTokens: provider.provideTokens.bind(provider) }),
		...(provider.provideTokensForLines === undefined ? {} : { provideTokensForLines: provider.provideTokensForLines.bind(provider) }),
		...(provider.provideDiagnostics === undefined ? {} : { provideDiagnostics: provider.provideDiagnostics.bind(provider) }),
		...(provider.synchronizeDocument === undefined ? {} : { synchronizeDocument: provider.synchronizeDocument.bind(provider) }),
	});
}

export enum CompletionItemKind {
	Method,
	Function,
	Constructor,
	Field,
	Variable,
	Class,
	Struct,
	Interface,
	Module,
	Property,
	Event,
	Operator,
	Unit,
	Value,
	Constant,
	Enum,
	EnumMember,
	Keyword,
	Text,
	Color,
	File,
	Reference,
	Customcolor,
	Folder,
	TypeParameter,
	User,
	Issue,
	Tool,
	Snippet,
}

/** Selects whether completion insertion text is literal text or snippet syntax. */
export enum CompletionItemInsertTextRule {
	None = 0,
	KeepWhitespace = 1,
	InsertAsSnippet = 4,
}

export interface LanguageCompletionItem {
	readonly providerId: string;
	readonly id: string;
	readonly label: string;
	readonly labelMatchIndices?: readonly number[];
	/** Registered icon to show in place of the kind label. */
	readonly iconId?: string;
	readonly kind: CompletionItemKind;
	readonly range: Range;
	readonly insertText: string;
	readonly insertTextRules?: CompletionItemInsertTextRule;
	readonly detail?: string;
	readonly detailMatchIndices?: readonly number[];
	readonly documentation?: string;
	readonly filterText?: string;
	readonly sortText?: string;
	readonly group?: { readonly label: string; readonly order: number; };
	readonly preselect?: boolean;
	/** Characters that atomically accept this item before being inserted. */
	readonly commitCharacters?: readonly string[];
	/** Additional non-overlapping edits applied with the primary completion replacement. */
	readonly additionalTextEdits?: readonly LanguageCompletionTextEdit[];
	/** Server command executed after this candidate has been inserted. */
	readonly command?: LanguageCompletionCommand;
	readonly hasDeferredDetails?: boolean;
}

/** One completion-owned server command. */
export interface LanguageCompletionCommand {
	readonly id: string;
	readonly title: string;
	readonly arguments: readonly unknown[];
}

/** One extra document replacement attached to a completion item. */
export interface LanguageCompletionTextEdit {
	readonly range: Range;
	readonly text: string;
}

export interface LanguageCompletionResult {
	readonly position: Position;
	readonly suggestions: readonly LanguageCompletionItem[];
	readonly incomplete: boolean;
}

export interface LanguageCompletionItemDetails {
	readonly detail?: string;
	readonly documentation?: string;
}

export interface LanguageCompletionResolveRequest {
	readonly completionRequestId: number;
	readonly modelVersion: number;
	readonly providerId: string;
	readonly itemId: string;
}

export interface LanguageCompletionItemResolver {
	resolveCompletionItem(request: LanguageCompletionResolveRequest, token: CancellationToken): Promise<LanguageCompletionItemDetails>;
}

export type LanguageCompletionResultNormalizer = (value: LanguageCompletionResult) => LanguageCompletionResult;

export const LANGUAGE_COMPLETION_LANE = 'completion';

export type LanguageCompletionLane = typeof LANGUAGE_COMPLETION_LANE;

export type LanguageCompletionWorker = LanguageWorker<LanguageCompletionLane, LanguageCompletionRequest, LanguageCompletionResult>;

export type LanguageCompletionWorkerFactory = () => LanguageCompletionWorker;

/** Validates provider output against an immutable captured model snapshot. */
export function normalizeLanguageCompletionSnapshotResult(value: LanguageCompletionResult, snapshot: TextSnapshot): LanguageCompletionResult {
	return createLanguageCompletionSnapshotNormalizer(snapshot)(value);
}

/** Builds one reusable normalizer so all providers in a request share the same snapshot line index. */
export function createLanguageCompletionSnapshotNormalizer(snapshot: TextSnapshot): LanguageCompletionResultNormalizer {
	const lines = snapshot.getText().split('\n');
	return value => normalizeLanguageCompletionResult(
		value,
		position => assertSnapshotPosition(lines, position),
		(position, range) => assertSnapshotCompletionRange(lines, position, range),
		range => assertSnapshotTextEditRange(lines, range),
	);
}

export function normalizeLanguageCompletionItemDetails(value: unknown): LanguageCompletionItemDetails {
	if (value === undefined) return EMPTY_DETAILS;
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new TypeError('Language completion item details must be an object');
	}
	const details = value as Record<string, unknown>;
	for (const key of Object.keys(details)) {
		if (key !== 'detail' && key !== 'documentation') {
			throw new TypeError(`Language completion item details contain unsupported field '${key}'`);
		}
	}
	assertOptionalText(details.detail as string | undefined, 'Language completion item detail');
	assertOptionalText(details.documentation as string | undefined, 'Language completion item documentation');
	return Object.freeze({
		...(details.detail === undefined ? {} : { detail: details.detail as string }),
		...(details.documentation === undefined ? {} : { documentation: details.documentation as string }),
	});
}

export function normalizeLanguageCompletionResolveRequest(value: LanguageCompletionResolveRequest): LanguageCompletionResolveRequest {
	if (typeof value !== 'object' || value === null) {
		throw new TypeError('Language completion resolve request must be an object');
	}
	assertPositiveSafeInteger(value.completionRequestId, 'Language completion request ID');
	assertPositiveSafeInteger(value.modelVersion, 'Language completion model version');
	assertIdentifier(value.providerId, 'Language completion provider ID');
	assertIdentifier(value.itemId, 'Language completion item ID');
	return Object.freeze({
		completionRequestId: value.completionRequestId,
		modelVersion: value.modelVersion,
		providerId: value.providerId,
		itemId: value.itemId,
	});
}

export function normalizeLanguageCompletionResult(
	value: LanguageCompletionResult,
	validatePosition: (position: Position) => void,
	validateRange: (position: Position, range: Range) => void,
	validateAdditionalRange: (range: Range) => void,
): LanguageCompletionResult {
	if (typeof value !== 'object' || value === null || !Array.isArray(value.suggestions)) {
		throw new TypeError('Language completion result must contain a suggestions array');
	}
	if (!(value.position instanceof Position)) {
		throw new TypeError('Language completion position must be a Position');
	}
	validatePosition(value.position);
	if (typeof value.incomplete !== 'boolean') {
		throw new TypeError('Language completion incomplete must be a boolean');
	}
	const identities = new Set<string>();
	let preselectSeen = false;
	const items = value.suggestions.map(item => {
		if (typeof item !== 'object' || item === null) {
			throw new TypeError('Language completion item must be an object');
		}
		assertIdentifier(item.providerId, 'Language completion provider ID');
		assertIdentifier(item.id, 'Language completion item ID');
		const identity = `${item.providerId}\0${item.id}`;
		if (identities.has(identity)) {
			throw new RangeError(`Duplicate language completion item identity '${item.providerId}/${item.id}'`);
		}
		identities.add(identity);
		assertNonEmptyText(item.label, 'Language completion item label');
		if (item.iconId !== undefined) assertIdentifier(item.iconId, 'Language completion item icon ID');
		const labelMatchIndices = normalizeCompletionMatchIndices(item.labelMatchIndices, item.label, 'label');
		const detailMatchIndices = normalizeCompletionMatchIndices(item.detailMatchIndices, item.detail ?? '', 'detail');
		if (!Number.isInteger(item.kind) || item.kind < CompletionItemKind.Method || item.kind > CompletionItemKind.Snippet) {
			throw new TypeError(`Unknown language completion item kind '${item.kind}'`);
		}
		validateRange(value.position, item.range);
		if (typeof item.insertText !== 'string') {
			throw new TypeError('Language completion insertText must be a string');
		}
		if (item.insertTextRules !== undefined && (!Number.isSafeInteger(item.insertTextRules) || (item.insertTextRules & (CompletionItemInsertTextRule.KeepWhitespace | CompletionItemInsertTextRule.InsertAsSnippet)) !== item.insertTextRules)) {
			throw new TypeError(`Unknown language completion insert text rules '${item.insertTextRules}'`);
		}
		assertOptionalText(item.detail, 'Language completion item detail');
		assertOptionalText(item.documentation, 'Language completion item documentation');
		assertOptionalText(item.filterText, 'Language completion item filterText');
		assertOptionalText(item.sortText, 'Language completion item sortText');
		const group = item.group;
		if (group !== undefined && (!group || typeof group.label !== 'string' || !Number.isSafeInteger(group.order))) {
			throw new TypeError('Language completion item group must have a label and integer order');
		}
		if (item.preselect !== undefined && typeof item.preselect !== 'boolean') {
			throw new TypeError('Language completion item preselect must be a boolean');
		}
		const commitCharacters = normalizeCommitCharacters(item.commitCharacters);
		const additionalTextEdits = normalizeAdditionalTextEdits(
			item.additionalTextEdits,
			item.range,
			validateAdditionalRange,
		);
		const command = normalizeCompletionCommand(item.command);
		if (item.hasDeferredDetails !== undefined && typeof item.hasDeferredDetails !== 'boolean') {
			throw new TypeError('Language completion item hasDeferredDetails must be a boolean');
		}
		if (item.preselect) {
			if (preselectSeen) {
				throw new RangeError('Language completion result must not preselect multiple items');
			}
			preselectSeen = true;
		}
		return Object.freeze({
			providerId: item.providerId,
			id: item.id,
			label: item.label,
			...(labelMatchIndices === undefined ? {} : { labelMatchIndices }),
			...(item.iconId === undefined ? {} : { iconId: item.iconId }),
			kind: item.kind,
			range: item.range,
			insertText: normalizeTextLineEndings(item.insertText),
			...(item.insertTextRules === undefined ? {} : { insertTextRules: item.insertTextRules }),
			...(item.detail === undefined ? {} : { detail: item.detail }),
			...(detailMatchIndices === undefined ? {} : { detailMatchIndices }),
			...(item.documentation === undefined ? {} : { documentation: item.documentation }),
			...(item.filterText === undefined ? {} : { filterText: item.filterText }),
			...(item.sortText === undefined ? {} : { sortText: item.sortText }),
			...(group === undefined ? {} : { group: Object.freeze({ label: group.label, order: group.order }) }),
			...(item.preselect === undefined ? {} : { preselect: item.preselect }),
			...(commitCharacters === undefined ? {} : { commitCharacters }),
			...(additionalTextEdits === undefined ? {} : { additionalTextEdits }),
			...(command === undefined ? {} : { command }),
			...(item.hasDeferredDetails === undefined ? {} : { hasDeferredDetails: item.hasDeferredDetails }),
		});
	});
	return Object.freeze({
		position: value.position,
		suggestions: Object.freeze(items),
		incomplete: value.incomplete,
	});
}

function normalizeCompletionMatchIndices(indices: readonly number[] | undefined, text: string, field: string): readonly number[] | undefined {
	if (indices === undefined) return undefined;
	if (!Array.isArray(indices)) throw new TypeError(`Language completion ${field} match indices must be an array`);
	const length = [...text].length;
	let previous = -1;
	for (const index of indices) {
		if (!Number.isSafeInteger(index) || index <= previous || index >= length) {
			throw new RangeError(`Language completion ${field} match indices must be increasing positions in the text`);
		}
		previous = index;
	}
	return Object.freeze([...indices]);
}

function normalizeCompletionCommand(value: unknown): LanguageCompletionCommand | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('Language completion command must be an object');
	const command = value as Record<string, unknown>;
	if (Object.keys(command).some(key => key !== 'id' && key !== 'title' && key !== 'arguments')) throw new TypeError('Language completion command contains unsupported fields');
	assertIdentifier(command.id, 'Language completion command ID');
	assertNonEmptyText(command.title, 'Language completion command title');
	if (!Array.isArray(command.arguments)) throw new TypeError('Language completion command arguments must be an array');
	return Object.freeze({ id: command.id, title: command.title, arguments: Object.freeze(structuredClone(command.arguments)) });
}

const EMPTY_DETAILS: LanguageCompletionItemDetails = Object.freeze({});

function assertSnapshotCompletionRange(lines: readonly string[], position: Position, range: Range): void {
	if (!(range instanceof Range)) {
		throw new TypeError('Language completion item range must be a Range');
	}
	assertSnapshotPosition(lines, range.getStartPosition());
	assertSnapshotPosition(lines, range.getEndPosition());
	if (
		range.getStartPosition().lineNumber !== position.lineNumber ||
		range.getEndPosition().lineNumber !== position.lineNumber
	) {
		throw new RangeError('Language completion item range must stay on the trigger line');
	}
	if (Position.compare(range.getStartPosition(), position) > 0 || Position.compare(range.getEndPosition(), position) < 0) {
		throw new RangeError('Language completion item range must contain the trigger position');
	}
}

function assertSnapshotTextEditRange(lines: readonly string[], range: Range): void {
	if (!(range instanceof Range)) {
		throw new TypeError('Language completion additional edit range must be a Range');
	}
	assertSnapshotPosition(lines, range.getStartPosition());
	assertSnapshotPosition(lines, range.getEndPosition());
}

function assertSnapshotPosition(lines: readonly string[], position: Position): void {
	if (!(position instanceof Position)) {
		throw new TypeError('Language completion position must be a Position');
	}
	if (
		position.lineNumber < 1 ||
		position.lineNumber > lines.length ||
		position.column < 1 ||
		position.column > lines[position.lineNumber - 1]!.length + 1
	) {
		throw new RangeError('Language completion position is outside its snapshot');
	}
}

function assertOptionalText(value: string | undefined, owner: string): void {
	if (value !== undefined) assertNonEmptyText(value, owner);
}

/** Validates one completion commit character using the same grapheme contract as browser input. */
export function assertLanguageCompletionCommitCharacter(value: unknown): asserts value is string {
	if (typeof value !== 'string' || value === '\n' || value === '\r' || [...value].length !== 1) {
		throw new TypeError('Language completion commit character must be one non-line-break grapheme');
	}
}

function normalizeCommitCharacters(value: unknown): readonly string[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) throw new TypeError('Language completion commit characters must be an array');
	const characters = value.map(character => {
		assertLanguageCompletionCommitCharacter(character);
		return character;
	});
	if (new Set(characters).size !== characters.length) {
		throw new RangeError('Language completion commit characters must be unique');
	}
	return Object.freeze(characters);
}

function normalizeAdditionalTextEdits(value: unknown, primaryRange: Range, validateRange: (range: Range) => void): readonly LanguageCompletionTextEdit[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) throw new TypeError('Language completion additional text edits must be an array');
	const edits = value.map(edit => {
		if (typeof edit !== 'object' || edit === null || Array.isArray(edit)) {
			throw new TypeError('Language completion additional text edit must be an object');
		}
		const record = edit as Record<string, unknown>;
		if (Object.keys(record).some(key => key !== 'range' && key !== 'text')) {
			throw new TypeError('Language completion additional text edit contains unsupported fields');
		}
		if (!(record.range instanceof Range)) {
			throw new TypeError('Language completion additional edit range must be a Range');
		}
		validateRange(record.range);
		if (typeof record.text !== 'string') {
			throw new TypeError('Language completion additional edit text must be a string');
		}
		return Object.freeze({ range: record.range, text: normalizeTextLineEndings(record.text) });
	});
	assertNonOverlappingCompletionEditRanges(primaryRange, edits);
	return Object.freeze(edits);
}

function assertNonOverlappingCompletionEditRanges(primaryRange: Range, edits: readonly LanguageCompletionTextEdit[]): void {
	const ranges = [primaryRange, ...edits.map(edit => edit.range)].sort((left, right) =>
		Position.compare(left.getStartPosition(), right.getStartPosition()) || Position.compare(left.getEndPosition(), right.getEndPosition())
	);
	for (let index = 1; index < ranges.length; index += 1) {
		const previous = ranges[index - 1]!;
		const current = ranges[index]!;
		if (Position.compare(current.getStartPosition(), previous.getEndPosition()) <= 0) {
			throw new RangeError('Language completion primary and additional edit ranges must not overlap or touch');
		}
	}
}

function assertIdentifier(value: unknown, owner: string): asserts value is string {
	assertNonEmptyText(value, owner);
	if (value.trim() !== value) {
		throw new TypeError(`${owner} must be trimmed`);
	}
}

function assertNonEmptyText(value: unknown, owner: string): asserts value is string {
	if (typeof value !== 'string' || value.trim().length === 0) {
		throw new TypeError(`${owner} must not be empty`);
	}
}

function assertPositiveSafeInteger(value: unknown, owner: string): asserts value is number {
	if (!isPositiveSafeInteger(value)) {
		throw new RangeError(`${owner} must be a positive safe integer`);
	}
}


export interface IWorkspaceSymbol {
	readonly name: string;
	readonly kind: SymbolKind;
	readonly location: Location;
	readonly containerName?: string;
	readonly data?: unknown;
}

export interface IWorkspaceSymbolProvider {
	provideWorkspaceSymbols(query: string, token: CancellationToken): ProviderResult<readonly IWorkspaceSymbol[]>;
	resolveWorkspaceSymbol?(symbol: IWorkspaceSymbol, token: CancellationToken): ProviderResult<IWorkspaceSymbol>;
}

export enum LanguageDiagnosticSeverity {
	Error = 'error',
	Warning = 'warning',
	Information = 'information',
	Hint = 'hint',
}

const diagnosticSeverities = {
	[MarkerSeverity.Error]: LanguageDiagnosticSeverity.Error,
	[MarkerSeverity.Warning]: LanguageDiagnosticSeverity.Warning,
	[MarkerSeverity.Info]: LanguageDiagnosticSeverity.Information,
	[MarkerSeverity.Hint]: LanguageDiagnosticSeverity.Hint,
};

export function toLanguageDiagnosticSeverity(severity: MarkerSeverity): LanguageDiagnosticSeverity {
	return diagnosticSeverities[severity];
}

const markerSeverities = new Map<string, MarkerSeverity>(MarkerSeverity.ordered.map(severity => [diagnosticSeverities[severity], severity]));

export function isLanguageDiagnosticSeverity(value: unknown): value is LanguageDiagnosticSeverity {
	return typeof value === 'string' && markerSeverities.has(value);
}

/** Extension diagnostics use the same string values as editor diagnostics. */
export function toMarkerSeverity(value: `${LanguageDiagnosticSeverity}`): MarkerSeverity {
	const severity = markerSeverities.get(value);
	if (severity === undefined) throw new TypeError(`Unknown diagnostic severity: ${value}`);
	return severity;
}

export type LanguageDiagnosticCode = string | number;

export interface LanguageDiagnostic {
	readonly range: Range;
	readonly severity: LanguageDiagnosticSeverity;
	readonly message: string;
	readonly code?: LanguageDiagnosticCode;
	readonly source?: string;
}

export interface LanguageDiagnosticResult {
	readonly diagnostics: readonly LanguageDiagnostic[];
}

export function createLanguageDiagnosticSnapshotNormalizer(snapshot: TextSnapshot): (value: LanguageDiagnosticResult) => LanguageDiagnosticResult {
	let lines: string[] | undefined;
	return value => normalizeLanguageDiagnosticResult(value, range => assertDiagnosticSnapshotRange(lines ??= snapshot.getText().split('\n'), range, 'Language diagnostic'));
}

export function normalizeLanguageDiagnosticResult(value: LanguageDiagnosticResult, validateRange: (range: Range) => void): LanguageDiagnosticResult {
	if (typeof value !== 'object' || value === null || !Array.isArray(value.diagnostics)) {
		throw new TypeError('Language diagnostic result must contain a diagnostics array');
	}
	const diagnostics = value.diagnostics.map(diagnostic => {
		if (typeof diagnostic !== 'object' || diagnostic === null) {
			throw new TypeError('Language diagnostic must be an object');
		}
		validateRange(diagnostic.range);
		if (!isLanguageDiagnosticSeverity(diagnostic.severity)) {
			throw new TypeError('Unknown language diagnostic severity');
		}
		if (typeof diagnostic.message !== 'string' || diagnostic.message.trim().length === 0) {
			throw new TypeError('Language diagnostic message must not be empty');
		}
		if (diagnostic.code !== undefined) assertDiagnosticCode(diagnostic.code);
		if (diagnostic.source !== undefined) assertDiagnosticIdentifier(diagnostic.source, 'Language diagnostic source');
		return Object.freeze({
			range: diagnostic.range,
			severity: diagnostic.severity,
			message: diagnostic.message,
			...(diagnostic.code === undefined ? {} : { code: diagnostic.code }),
			...(diagnostic.source === undefined ? {} : { source: diagnostic.source }),
		});
	});
	return Object.freeze({ diagnostics: Object.freeze(diagnostics) });
}

function assertDiagnosticSnapshotRange(lines: readonly string[], range: Range, owner: string): void {
	if (!(range instanceof Range)) throw new TypeError(`${owner} range must be a Range`);
	assertDiagnosticSnapshotPosition(lines, range.getStartPosition(), owner);
	assertDiagnosticSnapshotPosition(lines, range.getEndPosition(), owner);
}

function assertDiagnosticSnapshotPosition(lines: readonly string[], position: Position, owner: string): void {
	if (position.lineNumber < 1 || position.lineNumber > lines.length || position.column < 1 || position.column > lines[position.lineNumber - 1]!.length + 1) {
		throw new RangeError(`${owner} range is outside its snapshot`);
	}
}

function assertDiagnosticIdentifier(value: unknown, owner: string): asserts value is string {
	if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
		throw new TypeError(`${owner} must be a non-empty trimmed string`);
	}
}

function assertDiagnosticCode(code: LanguageDiagnosticCode): void {
	if (typeof code === 'string') {
		assertDiagnosticIdentifier(code, 'Language diagnostic code');
		return;
	}
	if (typeof code !== 'number' || !Number.isFinite(code)) {
		throw new TypeError('Language diagnostic code must be a finite number or non-empty string');
	}
}

/** Current diagnostics; revision `0` is reserved for unopened workspace resources. */
export interface LanguageDiagnosticSnapshot {
	readonly resource: URI;
	readonly revision: number;
	readonly diagnostics: readonly LanguageDiagnostic[];
}

/** Read-only diagnostic source consumed by editor presentation. */
export interface LanguageDiagnosticsSource {
	readonly onDidChangeDiagnostics: Event<URI>;
	getDiagnostics(resource: URI): LanguageDiagnosticSnapshot | undefined;
}

/** One editor-owned diagnostic producer registered with the shared repository. */
export interface LanguageDiagnosticsPublisher extends IDisposable {
	update(revision: number, diagnostics: readonly LanguageDiagnostic[]): void;
}

/** Host boundary for synchronizing and publishing one editor model's diagnostics. */
export interface LanguageDiagnosticsHost extends LanguageDiagnosticsSource {
	acquire(resource: URI, languageId: string, model: TextModel): IDisposable;
	createPublisher(resource: URI): LanguageDiagnosticsPublisher;
}

export const SYNTAX_TOKEN_LANE = 'tokens';

export const SYNTAX_TOKENIZE_LANE = 'tokenize';

export const SYNTAX_DIAGNOSTIC_LANE = 'diagnostics';

export const SYNTAX_SYNCHRONIZATION = 'synchronization';

export type SyntaxLane = typeof SYNTAX_TOKEN_LANE | typeof SYNTAX_DIAGNOSTIC_LANE | typeof SYNTAX_TOKENIZE_LANE;

export type SyntaxProviderOperation = SyntaxLane | typeof SYNTAX_SYNCHRONIZATION;

export type SyntaxWorker = LanguageWorker<SyntaxLane, SyntaxRequest, SyntaxResult>;

export type SyntaxWorkerFactory = () => SyntaxWorker;

/** Wraps the default worker without bypassing its provider and synchronization lifecycle. */
export type SyntaxWorkerDecorator = (fallback: SyntaxWorker) => SyntaxWorker;

export type SyntaxProviderErrorHandler = (providerId: string, operation: SyntaxProviderOperation, error: unknown) => void;

export interface LanguageTokenSyntaxResult {
	readonly lane: typeof SYNTAX_TOKEN_LANE;
	readonly value: LanguageTokenResult;
}

export interface LanguageDiagnosticSyntaxResult {
	readonly lane: typeof SYNTAX_DIAGNOSTIC_LANE;
	readonly value: LanguageDiagnosticResult;
}

export interface LanguageTokenizationSyntaxResult {
	readonly lane: typeof SYNTAX_TOKENIZE_LANE;
	/** Null means the selected tokenizer cannot tokenize hypothetical text. */
	readonly value: LanguageTokenResult | null;
}

export type SyntaxResult = LanguageTokenSyntaxResult | LanguageDiagnosticSyntaxResult | LanguageTokenizationSyntaxResult;

export interface SyntaxServiceOptions {
	readonly workerFactory?: SyntaxWorkerFactory;
	/** Per-model runtime adapter applied outside the common language provider registry. */
	readonly workerDecorator?: SyntaxWorkerDecorator;
	readonly onProviderError?: SyntaxProviderErrorHandler;
}
