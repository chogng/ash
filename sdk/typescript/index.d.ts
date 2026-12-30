/** Values exchanged by commands and provider contracts cross a JSON boundary. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type ProviderResult<T> = T | undefined | null | PromiseLike<T | undefined | null>;

/** Declarative artwork shared by scene contributions and assistant previews. */
export interface ModArtwork {
	/** Four #RRGGBB colors. The first three form the background gradient. */
	readonly palette: readonly [string, string, string, string];
	readonly effect: 'gradient' | 'aurora' | 'mist' | 'dusk' | 'ocean';
	readonly particles: 'snow' | 'rain' | 'petals' | 'stars' | 'fireflies' | 'none';
	readonly speed: 'slow' | 'gentle' | 'lively';
	/** 3–12 equal rows of 3–12 pixels. Use . or a palette index from 0 to 3. */
	readonly motif?: readonly string[];
	/** Up to six layers. */
	readonly layers?: readonly ModPathLayer[];
}

/** An absolute M/L/Q/C/Z path in a 1200 by 720 view box. Travel is in percent of the view box. */
export interface ModPathLayer {
	readonly path: string;
	readonly fill: string;
	readonly opacity?: number;
	readonly motion?: { readonly x: number; readonly y: number; readonly periodMs: number; };
}

/** Fixed interface colors, independent of artwork and animation. Both values are #RRGGBB. */
export interface ModSceneColors {
	readonly foreground: string;
	readonly background: string;
}

/** A scene in contributes.mods. Paths are relative to the extension package. */
export type ModScene = {
	readonly id: string;
	readonly label: string;
	/** Optional compact name for the single-line gallery caption. */
	readonly shortLabel?: string;
	/** Scene's default backdrop area. Users can override it in /theme. */
	readonly coverage: 'content' | 'window';
	/** Omit to follow the active window theme with a tint from the still or gradient. */
	readonly colors?: ModSceneColors;
} & (
	| { readonly art: ModArtwork; readonly still?: never; readonly motion?: never; readonly sprites?: never; }
	| {
		readonly art?: never;
		/** All image paths refer to static PNG files in the package. */
		readonly still: string;
		readonly motion?: { readonly kind: 'drift'; readonly layer: string; readonly periodMs: number; };
		/** Up to two horizontal strips of square frames. Periods are 10000–300000 ms. */
		readonly sprites?: readonly {
			readonly layer: string; readonly frames: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8; readonly periodMs: number;
			readonly x: number; readonly y: number; readonly width: number; readonly travel: number;
		}[];
	}
);

/** Commands are registered by a built-in browser extension or an admitted Ash plugin with dataChannel. */
export type ModContribution = {
	readonly id: string;
	readonly apiVersion: 1;
} & ({
	/** Only for a standalone built-in Agent Window extension with a browser entry. */
	readonly homeEffect: {
		readonly icon: string; readonly offIcon: string;
		readonly turnOn: string; readonly turnOff: string;
		readonly onMessage: string; readonly offMessage: string;
	};
	readonly commands?: never;
	readonly gallery?: never;
	readonly scenes?: never;
} | {
	readonly homeEffect?: never;
	/** 1–16 distinct slash command names, without the slash. */
	readonly commands: readonly [string, ...string[]];
	readonly gallery?: never;
	readonly scenes?: readonly ModScene[];
} | {
	readonly homeEffect?: never;
	readonly commands?: never;
	readonly gallery?: { readonly command: string; readonly title: string; };
	/** 1–32 scenes when no commands are declared. */
	readonly scenes: readonly [ModScene, ...ModScene[]];
});

/** Named Agent Window surfaces. Workbench integrations can contribute additional host.* names. */
export type ModSlot = 'abovePrompt' | 'besidePrompt' | 'belowPrompt' | 'pane' | 'transcript' | 'titlebar' | 'sidebar' | 'statusLine' | 'toast' | 'underlay' | `host.${string}`;

export type ModView = { readonly id: string; readonly title: string; } & (
	| ({ readonly kind: 'band'; readonly text?: string; readonly source?: never; readonly query?: never; } & (
		| { readonly slot?: Exclude<ModSlot, 'underlay'>; readonly actions?: readonly { readonly id: string; readonly label: string; }[]; }
		| { readonly slot: 'underlay'; readonly actions?: readonly []; }
	))
	| { readonly kind: 'scenes'; readonly slot?: 'abovePrompt'; readonly source: 'all' | 'mod'; readonly query?: string; readonly text?: never; readonly actions?: never; }
);

/** Only supplied arguments have values. Completion sees just the preceding arguments. */
export type ModCommandValues = Readonly<Partial<Record<string, string>>>;

/**
 * Positional values follow declaration order. Only the final positional can collect
 * the remaining words with rest. An option consumes --name and one value.
 */
export type ModCommandParameter = {
	readonly name: string;
	readonly description?: string;
	readonly required?: boolean;
	/**
	 * Up to 128 distinct plain strings. Function results are filtered locally.
	 * Use { search } to receive the decoded current value up to the cursor, including
	 * an empty string for initial suggestions. Search results keep the provider's order.
	 * Both forms receive preceding argument values before submission. Check cancellation
	 * after awaits. Return [] for no matches. Validate free-form input in command.run.
	 */
	readonly choices?: readonly [string, ...string[]]
		| ((params: ModCommandValues, token: CancellationToken) => readonly string[] | Promise<readonly string[]>)
		| { readonly search: (query: string, params: ModCommandValues, token: CancellationToken) => readonly string[] | Promise<readonly string[]> };
} & (
	| { readonly kind?: 'positional'; readonly rest?: boolean; }
	| { readonly kind: 'option'; readonly rest?: false; }
);

/** Available in every Mod event handler, including ui.dismiss. */
export interface ModContext {
	readonly cancellationToken: CancellationToken;
	readonly ui: {
		/** Registered surfaces at the start of this callback. */
		readonly slots: readonly ModSlot[];
	};
}
export interface ModActivationContext extends ModContext {
	readonly command: {
		/** Register a declared command with a command.run handler. Required parameters disable runOnAccept. */
		register(command: {
			name: string; description: string; runOnAccept?: boolean;
			/** 1–16 parameters. Omit for a command that accepts raw arguments. */
			parameters?: readonly [ModCommandParameter, ...ModCommandParameter[]];
		}): void;
	};
}
export interface ModInteractionContext extends ModContext {
	/** Place or close at most one view per callback. The default slot is abovePrompt. */
	readonly ui: ModContext['ui'] & {
		place(view: ModView): void;
		close(view: { id: string }): void;
	};
}
export interface ModEvents {
	(event: 'activate', handler: ($: ModActivationContext, event: { readonly type: 'activate' }) => void | Promise<void>): void;
	(event: 'command.run', filter: { command: string }, handler: ($: ModInteractionContext, event: {
		readonly type: 'command.run'; readonly command: string; readonly args: string; readonly params?: ModCommandValues;
	}) => void | Promise<void>): void;
	(event: 'ui.action', filter: { id: string }, handler: ($: ModInteractionContext, event: { readonly type: 'ui.action'; readonly id: string; readonly action: string }) => void | Promise<void>): void;
	(event: 'ui.dismiss', filter: { id: string }, handler: ($: ModContext, event: { readonly type: 'ui.dismiss'; readonly id: string }) => void | Promise<void>): void;
}

export interface ModAnimationBounds {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}
export interface ModAnimationLayout {
	readonly width: number;
	readonly height: number;
	readonly pixelRatio: number;
	readonly dark: boolean;
	readonly reducedMotion: boolean;
	readonly visible: boolean;
}
export interface ModAnimationPointer {
	readonly kind: 'move' | 'down' | 'up' | 'leave';
	readonly x: number;
	readonly y: number;
}
// Node extensions also load these declarations without DOM or WebWorker libraries.
type ModAnimationNative<K extends string> = typeof globalThis extends Record<K, { prototype: infer T }> ? T : never;
type ModAnimationCanvas = ModAnimationNative<'OffscreenCanvas'>;

/** Per-mount limits chosen by Ash. Recheck these as the display or workload changes. */
export interface ModAnimationBudget {
	readonly maxPixels: number;
	readonly maxParticles: number;
	readonly maxScale: number;
}
export interface ModAnimationFrame<Layout extends ModAnimationLayout = ModAnimationLayout> {
	readonly budget: ModAnimationBudget;
	/** The Worker has observed sustained high-refresh callbacks. Idle timers do not change this hint. */
	readonly highRefresh?: boolean;
	readonly layout: Layout;
	/** Optional region reserved by the host. Fully covered layers are skipped. */
	readonly mask?: ModAnimationBounds;
	/** Seconds since the last visible frame. Zero on resume and for reduced motion. */
	readonly delta: number;
	/** Backing pixels per CSS pixel after applying the host's drawing budget. */
	readonly scale: number;
	/** Pointer events since the previous frame. Valid only during update. */
	readonly pointers: readonly ModAnimationPointer[];
}
export interface ModAnimation<State, Layout extends ModAnimationLayout = ModAnimationLayout> {
	/** Advance once even when the preferred renderer is unavailable. */
	update(frame: ModAnimationFrame<Layout>): {
		readonly state: State;
		/** Keep full refresh while an interaction is still moving. */
		readonly moving?: boolean;
		readonly handles?: readonly ModAnimationBounds[];
		readonly preferWebGL2?: boolean;
	};
	/** Draw in CSS pixels on a cleared canvas. The Worker clears the optional mask after drawing. */
	draw2D(context: ModAnimationNative<'OffscreenCanvasRenderingContext2D'>, state: State, frame: ModAnimationFrame<Layout>): void;
	/** Optional accelerated path. Return undefined to use Canvas 2D for this mount. */
	createWebGL2?(gl: ModAnimationNative<'WebGL2RenderingContext'>): ModAnimationWebGL2<State, Layout> | undefined;
	dispose?(): void;
}
export interface ModAnimationWebGL2<State, Layout extends ModAnimationLayout = ModAnimationLayout> {
	/** The Worker clears the canvas and sets the viewport. Leave the default framebuffer
	 * bound, with all color channels writable and the clear color transparent for masking. */
	draw(state: State, frame: ModAnimationFrame<Layout>): void;
	dispose(): void;
}

/** Geometry in local CSS pixels. Use #RRGGBB colors. The Worker consumes points synchronously. */
export interface ModAnimationLayer {
	/** Dots use x,y,radius,opacity. A triangle uses three x,y pairs. An area
	 * follows a sampled curve between two endpoints on a horizontal baseline. */
	readonly kind: 'dots' | 'triangle' | 'area';
	readonly color: string;
	readonly points: readonly number[] | Float32Array;
	/** Optional local bounds for culling a whole layer before submission. */
	readonly bounds?: ModAnimationBounds;
}

export interface ModAnimationGrid<T> {
	readonly columns: number;
	readonly rows: number;
	/** Square tile size in CSS pixels. */
	readonly size: number;
	/** Requested extra rows and columns per edge, from 0 to 2. Defaults to 1. */
	readonly overscan?: number;
	create(column: number, row: number): T;
	/** Called on eviction and unmount. Keep durable changes separately by row and column. */
	dispose?(state: T): void;
}
export interface ModAnimationTile<T> {
	readonly column: number;
	readonly row: number;
	/** Tile origin relative to the visible canvas. */
	readonly x: number;
	readonly y: number;
	readonly state: T;
}
export interface ModAnimationSceneFrame<T, Layout extends ModAnimationLayout = ModAnimationLayout> extends ModAnimationFrame<Layout> {
	/** World coordinates. Pointer events, tile origins, handles and layers are canvas-local. */
	readonly viewport: ModAnimationBounds;
	/** Ash reduces overscan, then samples visible tiles in world space to fit the tile budget. Valid until the next update. */
	readonly tiles: readonly ModAnimationTile<T>[];
}
export interface ModAnimationScene<T = never, Layout extends ModAnimationLayout = ModAnimationLayout> {
	/** Prefer WebGL2 even at low particle counts on high-refresh displays. */
	readonly accelerateOnHighRefresh?: boolean;
	readonly grid?: ModAnimationGrid<T>;
	/** Defaults to (0,0). A finite grid clamps the origin to its edges. */
	origin?(frame: ModAnimationFrame<Layout>): { readonly x: number; readonly y: number };
	update(frame: ModAnimationSceneFrame<T, Layout>): {
		readonly layers: readonly ModAnimationLayer[];
		/** Logical count for automatic renderer selection, e.g. one particle may use two dots. */
		readonly particleCount?: number;
		readonly handles?: readonly ModAnimationBounds[];
		readonly moving?: boolean;
	};
	dispose?(): void;
}
export interface ModAnimationManagedRenderer<Layout extends ModAnimationLayout = ModAnimationLayout> extends ModAnimationRenderer<Layout> {
	/** Local snapshot on demand. Draw time measures Worker work, excluding presentation. */
	readonly stats: {
		readonly backend: '2d' | 'webgl2';
		readonly frames: number;
		readonly drawMs: number;
		readonly scale: number;
		readonly budget: ModAnimationBudget;
	};
}

/** A single Worker mount. Coordinates are local CSS pixels. */
export interface ModAnimationSurface<Layout extends ModAnimationLayout = ModAnimationLayout> {
	/** Ash renders ordered layers and optionally manages a virtual tile grid. */
	scene<T = never>(scene: ModAnimationScene<T, Layout>): ModAnimationManagedRenderer<Layout>;
	/** Use Worker scheduling and managed canvases for custom drawing. */
	animate<State>(animation: ModAnimation<State, Layout>): ModAnimationManagedRenderer<Layout>;
	readonly canvas: ModAnimationCanvas;
	/** One additional canvas per mount. Resolves to undefined if transfer fails or the mount ends first. */
	getAlternateCanvas?(): Promise<ModAnimationAlternateCanvas | undefined>;
	/** Up to 48 draggable background regions, each at most 80 CSS pixels tall. */
	setHandles(handles: readonly ModAnimationBounds[]): void;
}
export interface ModAnimationAlternateCanvas {
	readonly canvas: ModAnimationCanvas;
	/** Show the alternate canvas, or return to the original canvas. */
	setActive(active: boolean): void;
}
export interface ModAnimationRenderer<Layout extends ModAnimationLayout = ModAnimationLayout> {
	layout(layout: Layout): void;
	pointer(event: ModAnimationPointer): void;
	/** Coalesced activity hint. No input data is shared. */
	inputActivity?(): void;
	dispose(): void;
}

/** A built-in homeEffect exports createHomeEffect(surface) from its browser entry.
 * The host reserves the composer rectangle for the input controls. */
export interface HomeEffectLayout extends ModAnimationLayout {
	readonly composer: ModAnimationBounds;
}

export type HomeEffectBounds = ModAnimationBounds;
export type HomeEffectPointer = ModAnimationPointer;
export type HomeEffectBudget = ModAnimationBudget;
export type HomeEffectFrame = ModAnimationFrame<HomeEffectLayout>;
export type HomeEffectAnimation<State> = ModAnimation<State, HomeEffectLayout>;
export type HomeEffectWebGL2<State> = ModAnimationWebGL2<State, HomeEffectLayout>;
export type HomeEffectLayer = ModAnimationLayer;
export type HomeEffectGrid<T> = ModAnimationGrid<T>;
export type HomeEffectTile<T> = ModAnimationTile<T>;
export type HomeEffectSceneFrame<T> = ModAnimationSceneFrame<T, HomeEffectLayout>;
export type HomeEffectScene<T = never> = ModAnimationScene<T, HomeEffectLayout>;
export type HomeEffectManagedRenderer = ModAnimationManagedRenderer<HomeEffectLayout>;
export type HomeEffectSurface = ModAnimationSurface<HomeEffectLayout>;
export type HomeEffectAlternateCanvas = ModAnimationAlternateCanvas;
export type HomeEffectRenderer = ModAnimationRenderer<HomeEffectLayout>;

export namespace mods {
	/** Bind handlers synchronously during extension activation. An activate handler is required. */
	function register(id: string, setup: (on: ModEvents) => void | undefined): Disposable;
}

export interface Disposable { dispose(): void | Promise<void>; }
export class Disposable {
	constructor(callback: () => void);
	dispose(): void;
	static from(...resources: Disposable[]): Disposable;
}
export type Event<T> = (listener: (event: T) => unknown, thisArg?: unknown, disposables?: Disposable[]) => Disposable;
export class EventEmitter<T> implements Disposable { readonly event: Event<T>; fire(value: T): void; dispose(): void; }
export interface CancellationToken { readonly isCancellationRequested: boolean; readonly onCancellationRequested: Event<void>; }
export class CancellationTokenSource implements Disposable { readonly token: CancellationToken; cancel(): void; dispose(): void; }
export interface Extension<T = unknown> { readonly id: string; readonly extensionUri: Uri; readonly extensionPath: string; readonly packageJSON: Readonly<Record<string, unknown>>; readonly extensionKind: ExtensionKind; readonly isActive: boolean; readonly exports: T; activate(): Promise<T>; }
/** Activation resources are retired with this exact extension instance. */
export interface ExtensionContext { readonly subscriptions: Disposable[]; readonly storage: ExtensionStorage; readonly secrets: SecretStorage; readonly extensionUri: Uri; readonly extensionPath: string; readonly extensionMode: ExtensionMode; readonly extension: Extension; readonly environmentVariableCollection: EnvironmentVariableCollection; asAbsolutePath(path: string): string; }
/** Ordinary JSON values in this extension's profile namespace. Reads are fresh; undefined deletes. */
export interface ExtensionStorage {
	get(key: string): Promise<JsonValue | undefined>;
	update(key: string, value: JsonValue | undefined): Promise<void>;
}
/** Private UTF-8 secrets in this extension's profile namespace. */
export interface SecretStorage {
	get(key: string): Promise<string | undefined>;
	store(key: string, value: string): Promise<void>;
	delete(key: string): Promise<boolean>;
}
export enum ExtensionMode { Production = 1, Development = 2, Test = 3 }
export enum ExtensionKind { UI = 1, Workspace = 2 }
export namespace commands {
	/** Register a declared command during activation. Validate arguments at their JSON boundary. */
	function register<Arguments extends unknown[], Result>(id: string, callback: (...arguments_: Arguments) => Result, thisArg?: unknown): Disposable;
	function execute<T = unknown>(id: string, ...arguments_: unknown[]): Promise<T | undefined>;
}
export namespace files {
	/** Read persisted UTF-8 through Rust during an admitted callback. Currently requires a local Plugin with package and directory-read permission; registry JS reads are denied. Limited to 256 KiB. */
	function readTextFile(path: string): Promise<string>;
}
export interface UriComponents { scheme: string; authority?: string; path?: string; query?: string; fragment?: string; }
export class Uri {
	private constructor();
	readonly scheme: string; readonly authority: string; readonly path: string; readonly query: string; readonly fragment: string; readonly fsPath: string;
	static parse(value: string): Uri; static file(path: string): Uri; static from(value: UriComponents): Uri; static joinPath(base: Uri, ...segments: string[]): Uri;
	with(change: Partial<UriComponents>): Uri; toString(skipEncoding?: boolean): string; toJSON(): UriComponents;
}
export class Position {
	constructor(line: number, character: number); readonly line: number; readonly character: number;
	compareTo(other: Position): number; isEqual(other: Position): boolean; isBefore(other: Position): boolean; isAfter(other: Position): boolean; isBeforeOrEqual(other: Position): boolean; isAfterOrEqual(other: Position): boolean;
	translate(lineDelta?: number, characterDelta?: number): Position; translate(change: { lineDelta?: number; characterDelta?: number }): Position;
	with(line?: number, character?: number): Position; with(change: { line?: number; character?: number }): Position;
}
export class Range {
	constructor(start: Position, end: Position); constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number);
	readonly start: Position; readonly end: Position; readonly isEmpty: boolean; readonly isSingleLine: boolean;
	contains(value: Range | Position): boolean; isEqual(other: Range): boolean;
}
export class Location { constructor(uri: Uri, rangeOrPosition: Range | Position); uri: Uri; range: Range; }
export class TextEdit { constructor(range: Range, newText: string); range: Range; newText: string; static replace(range: Range, text: string): TextEdit; static insert(position: Position, text: string): TextEdit; static delete(range: Range): TextEdit; }
/** Text edits can be applied by workspace.applyEdit; file rename entries are accepted only in language-provider results. */
export class WorkspaceEdit { replace(uri: Uri, range: Range, text: string): void; insert(uri: Uri, position: Position, text: string): void; delete(uri: Uri, range: Range): void; set(uri: Uri, edits: readonly TextEdit[]): void; renameFile(oldUri: Uri, newUri: Uri, options?: { overwrite?: boolean; ignoreIfExists?: boolean }): void; entries(): [Uri, TextEdit[]][]; }
export interface TextLine { readonly lineNumber: number; readonly text: string; readonly range: Range; readonly rangeIncludingLineBreak: Range; readonly firstNonWhitespaceCharacterIndex: number; readonly isEmptyOrWhitespace: boolean; }
export interface TextDocument { readonly uri: Uri; readonly version: number; readonly languageId: string; readonly isClosed: boolean; readonly lineCount: number; getText(range?: Range): string; offsetAt(position: Position): number; positionAt(offset: number): Position; lineAt(line: number | Position): TextLine; getWordRangeAtPosition(position: Position): Range | undefined; }
export interface TextEditor { readonly document: TextDocument; readonly viewColumn: number | undefined; }
export interface WorkspaceFolder { readonly uri: Uri; readonly name: string; readonly index: number; }
export interface ConfigurationScope { readonly uri?: Uri; readonly languageId?: string; }
export interface ConfigurationInspection<T> { key: string; defaultValue?: T; globalValue?: T; workspaceValue?: T; workspaceFolderValue?: T; defaultLanguageValue?: T; globalLanguageValue?: T; workspaceLanguageValue?: T; workspaceFolderLanguageValue?: T; languageIds?: string[]; }
export interface WorkspaceConfiguration {
	get<T>(key: string): T | undefined;
	get<T>(key: string, defaultValue: T): T;
	has(key: string): boolean;
	inspect<T>(key: string): ConfigurationInspection<T> | undefined;
	/**
	 * Persist a value, or remove the selected override with undefined. Select the target explicitly;
	 * language overrides and folder targets are not supported. Reads retain this object's original
	 * snapshot; obtain a new configuration after its change event to observe committed values.
	 */
	update(key: string, value: JsonValue | undefined, target: 'user' | 'workspace'): Promise<void>;
}
export enum FileType { Unknown = 0, File = 1, Directory = 2, SymbolicLink = 64 }
export interface FileStat { type: FileType; size: number; mtime: number; ctime: number; }
export interface TextDocumentChangeEvent { document: TextDocument; contentChanges: readonly { range: Range; rangeOffset: number; rangeLength: number; text: string }[]; }
export namespace workspace {
	const fs: { readFile(uri: Uri): Promise<Uint8Array>; stat(uri: Uri): Promise<FileStat>; readDirectory(uri: Uri): Promise<[string, FileType][]> };
	const workspaceFolders: readonly WorkspaceFolder[] | undefined; const name: string | undefined; const workspaceFile: Uri | undefined; const rootPath: string | undefined; const textDocuments: readonly TextDocument[];
	const onDidOpenTextDocument: Event<TextDocument>; const onDidChangeTextDocument: Event<TextDocumentChangeEvent>; const onDidCloseTextDocument: Event<TextDocument>;
	const onDidChangeConfiguration: Event<{ affectsConfiguration(section: string, scope?: Uri | ConfigurationScope): boolean }>;
	const onDidChangeWorkspaceFolders: Event<{ added: readonly WorkspaceFolder[]; removed: readonly WorkspaceFolder[] }>;
	function getWorkspaceFolder(uri: Uri): WorkspaceFolder | undefined; function getConfiguration(section?: string, scope?: Uri | ConfigurationScope | null): WorkspaceConfiguration;
	function openTextDocument(uri: Uri | string): Promise<TextDocument>;
	/** Apply text edits through the client model owner. File operations are rejected. */
	function applyEdit(edit: WorkspaceEdit): Promise<boolean>;
	function registerRemoteAuthorityResolver(prefix: string, resolver: RemoteAuthorityResolver): Disposable;
}
export class MarkdownString { constructor(value?: string); value: string; appendText(text: string): this; appendMarkdown(text: string): this; }
export class SnippetString { constructor(value?: string); value: string; }
export class Hover { constructor(contents: string | MarkdownString | { language: string; value: string } | readonly (string | MarkdownString | { language: string; value: string })[], range?: Range); contents: readonly (string | MarkdownString | { language: string; value: string })[]; range?: Range; }
export enum DiagnosticSeverity { Error = 0, Warning = 1, Information = 2, Hint = 3 }
export class Diagnostic { constructor(range: Range, message: string, severity?: DiagnosticSeverity); range: Range; message: string; severity: DiagnosticSeverity; source?: string; code?: string | number; }
export interface DiagnosticCollection extends Disposable, Iterable<[Uri, readonly Diagnostic[]]> { readonly name: string; set(uri: Uri, diagnostics: readonly Diagnostic[] | undefined): void; set(entries: readonly [Uri, readonly Diagnostic[] | undefined][]): void; delete(uri: Uri): void; clear(): void; get(uri: Uri): readonly Diagnostic[] | undefined; has(uri: Uri): boolean; forEach(callback: (uri: Uri, diagnostics: readonly Diagnostic[]) => unknown): void; }
export enum CompletionItemKind { Text = 0, Method = 1, Function = 2, Constructor = 3, Field = 4, Variable = 5, Class = 6, Interface = 7, Module = 8, Property = 9, Unit = 10, Value = 11, Enum = 12, Keyword = 13, Snippet = 14, File = 16, Reference = 17, Folder = 18, TypeParameter = 24 }
export enum CompletionTriggerKind { Invoke = 0, TriggerCharacter = 1, TriggerForIncompleteCompletions = 2 }
export class CompletionItem { constructor(label: string | { label: string; detail?: string; description?: string }, kind?: CompletionItemKind); label: string | { label: string; detail?: string; description?: string }; kind?: CompletionItemKind; detail?: string; documentation?: string | MarkdownString; insertText?: string | SnippetString; range?: Range; textEdit?: TextEdit; filterText?: string; sortText?: string; preselect?: boolean; additionalTextEdits?: TextEdit[]; commitCharacters?: string[]; }
export class CompletionList<T extends CompletionItem = CompletionItem> { constructor(items?: T[], isIncomplete?: boolean); items: T[]; isIncomplete: boolean; }
export interface Command { command: string; title: string; arguments?: unknown[]; }
export class CodeActionKind { constructor(value: string); value: string; }
export enum SymbolKind { File, Module, Namespace, Package, Class, Method, Property, Field, Constructor, Enum, Interface, Function, Variable, Constant, String, Number, Boolean, Array, Object, Key, Null, EnumMember, Struct, Event, Operator, TypeParameter }
export interface DocumentSymbol { name: string; detail?: string; kind: SymbolKind; range: Range; selectionRange: Range; children?: DocumentSymbol[]; }
export interface SymbolInformation { name: string; kind: SymbolKind; location: Location; containerName?: string; }
export type DocumentSelector = string | readonly string[];
export interface CompletionItemProvider { provideCompletionItems(document: TextDocument, position: Position, token: CancellationToken, context: { triggerKind: CompletionTriggerKind; triggerCharacter?: string }): ProviderResult<CompletionItem[] | CompletionList>; }
export interface HoverProvider { provideHover(document: TextDocument, position: Position, token: CancellationToken): ProviderResult<Hover>; }
export interface FormattingOptions { tabSize: number; insertSpaces: boolean; }
export interface DocumentFormattingEditProvider { provideDocumentFormattingEdits(document: TextDocument, options: FormattingOptions, token: CancellationToken): ProviderResult<TextEdit[]>; }
/** Read-only schema metadata from the current window's contribution registry. */
export interface JsonSchemaContribution { readonly uri: string; readonly fileMatch: readonly string[]; readonly schema: { readonly [key: string]: JsonValue }; }
export interface DefinitionProvider { provideDefinition(document: TextDocument, position: Position, token: CancellationToken): ProviderResult<Location | Location[]>; }
export interface ReferenceProvider { provideReferences(document: TextDocument, position: Position, context: { includeDeclaration: boolean }, token: CancellationToken): ProviderResult<Location[]>; }
export interface RenameProvider { prepareRename?(document: TextDocument, position: Position, token: CancellationToken): ProviderResult<Range | { range: Range; placeholder: string }>; provideRenameEdits(document: TextDocument, position: Position, newName: string, token: CancellationToken): ProviderResult<WorkspaceEdit>; }
export interface DocumentSymbolProvider { provideDocumentSymbols(document: TextDocument, token: CancellationToken): ProviderResult<DocumentSymbol[]>; }
export interface FoldingRange { start: number; end: number; kind?: string; }
export interface DocumentLink { range: Range; target?: Uri; tooltip?: string; }
export interface SelectionRange { range: Range; parent?: SelectionRange; }
export interface CodeAction { title: string; kind?: CodeActionKind; edit?: WorkspaceEdit; disabled?: { reason: string }; }
export namespace languages {
	function createDiagnosticCollection(name?: string): DiagnosticCollection;
	function registerCompletionItemProvider(selector: DocumentSelector, provider: CompletionItemProvider, ...triggerCharacters: string[]): Disposable;
	function registerHoverProvider(selector: DocumentSelector, provider: HoverProvider): Disposable;
	function registerDocumentFormattingEditProvider(selector: DocumentSelector, provider: DocumentFormattingEditProvider): Disposable;
	function getJsonSchemaContributions(): Promise<readonly JsonSchemaContribution[]>;
	const onDidChangeJsonSchemas: Event<void>;
	function registerDefinitionProvider(selector: DocumentSelector, provider: DefinitionProvider): Disposable;
	function registerReferenceProvider(selector: DocumentSelector, provider: ReferenceProvider): Disposable;
	function registerRenameProvider(selector: DocumentSelector, provider: RenameProvider): Disposable;
	function registerDocumentSymbolProvider(selector: DocumentSelector, provider: DocumentSymbolProvider): Disposable;
	function registerFoldingRangeProvider(selector: DocumentSelector, provider: { provideFoldingRanges(document: TextDocument, context: Record<string, unknown>, token: CancellationToken): ProviderResult<FoldingRange[]> }): Disposable;
	function registerDocumentLinkProvider(selector: DocumentSelector, provider: { provideDocumentLinks(document: TextDocument, token: CancellationToken): ProviderResult<DocumentLink[]> }): Disposable;
	function registerCodeActionsProvider(selector: DocumentSelector, provider: { provideCodeActions(document: TextDocument, range: Range, context: { diagnostics: Diagnostic[]; only?: CodeActionKind }, token: CancellationToken): ProviderResult<CodeAction[]> }): Disposable;
	function registerSelectionRangeProvider(selector: DocumentSelector, provider: { provideSelectionRanges(document: TextDocument, positions: Position[], token: CancellationToken): ProviderResult<SelectionRange[]> }): Disposable;
	function registerWorkspaceSymbolProvider(provider: { provideWorkspaceSymbols(query: string, token: CancellationToken): ProviderResult<SymbolInformation[]> }): Disposable;
	function registerDocumentHighlightProvider(selector: DocumentSelector, provider: { provideDocumentHighlights(document: TextDocument, position: Position, token: CancellationToken): ProviderResult<{ range: Range; kind?: number }[]> }): Disposable;
}
export interface QuickPickItem {
	label: string;
	description?: string;
	detail?: string;
	/** Starts a labeled group before this selectable item. */
	separator?: string;
	/** Keeps the item visible when its label does not match the filter. */
	alwaysShow?: boolean;
}
export interface AccessibilityInformation { label: string; role?: 'button'; }
export enum StatusBarAlignment { Left = 1, Right = 2 }
export interface StatusBarItem extends Disposable { readonly id: string; readonly alignment: StatusBarAlignment; readonly priority: number | undefined; text: string; name?: string; tooltip?: string; command?: string | Command; accessibilityInformation?: AccessibilityInformation; show(): void; hide(): void; }
export enum LogLevel { Off = 0, Trace = 1, Debug = 2, Info = 3, Warning = 4, Error = 5 }
export interface OutputChannel extends Disposable { readonly name: string; append(text: string): void; appendLine(text: string): void; replace(text: string): void; clear(): void; show(preserveFocus?: boolean): void; hide(): void; }
export interface LogOutputChannel extends OutputChannel { readonly logLevel: LogLevel; readonly onDidChangeLogLevel: Event<LogLevel>; trace(message: string | Error, ...args: unknown[]): void; debug(message: string | Error, ...args: unknown[]): void; info(message: string | Error, ...args: unknown[]): void; warn(message: string | Error, ...args: unknown[]): void; error(message: string | Error, ...args: unknown[]): void; }
export interface Webview { html: string; readonly options: Readonly<Record<string, unknown>>; asWebviewUri(uri: Uri): Uri; postMessage(message: unknown): Promise<boolean>; readonly onDidReceiveMessage: Event<unknown>; }
export interface WebviewPanel extends Disposable { readonly webview: Webview; readonly onDidDispose: Event<void>; }
export interface CustomTextEditorProvider { resolveCustomTextEditor(document: TextDocument, panel: WebviewPanel, token: CancellationToken): ProviderResult<void>; }

/** Identities are supplied by the initiating conversation and cannot be selected by the extension registration. */
export interface ChatContextItem {
	label?: string;
	resourceUri?: Uri;
	value?: string;
	modelDescription?: string;
	iconPath?: { readonly id: string; } | Uri | { readonly light: Uri; readonly dark: Uri; };
	tooltip?: MarkdownString;
	command?: Command;
}
export interface ChatWorkspaceContextProvider {
	readonly onDidChangeWorkspaceChatContext?: Event<void>;
	provideWorkspaceChatContext(token: CancellationToken): ProviderResult<ChatContextItem[]>;
}
export interface ChatExplicitContextProvider<T extends ChatContextItem = ChatContextItem> {
	provideChatContext(token: CancellationToken): ProviderResult<T[]>;
	resolveChatContext?(context: T, token: CancellationToken): ProviderResult<ChatContextItem>;
}
export type ChatTabSelector = { readonly uri: DocumentSelector | { readonly language?: string; readonly scheme?: string; readonly pattern?: string; }; } | { readonly viewType: string; };
export interface ChatResourceContextProvider<T extends ChatContextItem = ChatContextItem> {
	provideChatContext(resource: Uri, withValue: boolean, viewType: string | undefined, token: CancellationToken): ProviderResult<T>;
	resolveChatContext?(context: T, token: CancellationToken): ProviderResult<ChatContextItem>;
}
/** Requires the admitted dataChannel capability. Registrations retire with their extension instance. */
export interface ChatSessionItem {
	readonly id: string;
	readonly title: string;
	readonly projectId?: string;
	/** Unix time in milliseconds. */
	readonly updatedAt?: number;
}
export interface ChatSessionCatalog {
	readonly sessions: readonly ChatSessionItem[];
	readonly projects?: readonly { readonly id: string; readonly title: string }[];
	readonly models?: readonly { readonly id: string; readonly title: string }[];
}
export interface ChatSessionMessage {
	readonly id: string;
	readonly role: 'user' | 'assistant';
	readonly text: string;
}
export interface ChatSessionRequest {
	readonly text: string;
	/** Absent when starting a new conversation. */
	readonly sessionId?: string;
	readonly projectId?: string;
	readonly modelId?: string;
}
/** A single host-authorized operation on the connector declared by this provider. */
export interface ChatSessionConnection<T> {
	readonly id: string;
	/** Opaque lifetime identity. Discard cached data when it changes. */
	readonly scope: string;
	/** Calls the connector's app-only chat_session tool at most once for this callback. */
	request(): Promise<T>;
}
export interface ChatSessionProvider {
	readonly onDidChangeChatSessions?: Event<void>;
	provideChatSessionItems(token: CancellationToken, connection?: ChatSessionConnection<ChatSessionCatalog>): ChatSessionCatalog | PromiseLike<ChatSessionCatalog>;
	provideChatSessionContent(sessionId: string, token: CancellationToken, connection?: ChatSessionConnection<readonly ChatSessionMessage[]>): readonly ChatSessionMessage[] | PromiseLike<readonly ChatSessionMessage[]>;
	provideChatResponse(request: ChatSessionRequest, stream: { markdown(delta: string): Promise<void> }, token: CancellationToken, connection?: ChatSessionConnection<{ readonly sessionId: string; readonly text: string }>): PromiseLike<{ readonly sessionId: string }>;
}
export enum CommentThreadCollapsibleState { Collapsed = 0, Expanded = 1 }
export enum CommentMode { Editing = 0, Preview = 1 }
export enum CommentThreadState { Unresolved = 0, Resolved = 1 }
export interface CommentAuthorInformation { name: string; iconPath?: Uri; }
export interface CommentReaction { readonly label: string; readonly iconPath?: string | Uri; readonly count: number; readonly authorHasReacted: boolean; }
export interface Comment {
	body: string | MarkdownString;
	mode: CommentMode;
	author: CommentAuthorInformation;
	contextValue?: string;
	reactions?: CommentReaction[];
	label?: string;
	timestamp?: Date;
}
export interface CommentThread extends Disposable {
	readonly uri: Uri;
	range: Range | undefined;
	comments: readonly Comment[];
	collapsibleState: CommentThreadCollapsibleState;
	canReply: boolean | CommentAuthorInformation;
	contextValue?: string;
	label?: string;
	state?: CommentThreadState;
}
export interface CommentReply { thread: CommentThread; text: string; }
export interface CommentingRanges {
	enableFileComments: boolean;
	ranges?: Range[];
}
export interface CommentingRangeProvider {
	provideCommentingRanges(document: TextDocument, token: CancellationToken): ProviderResult<Range[] | CommentingRanges | { ranges: Range[]; fileComments: boolean; }>;
}
export interface CommentOptions { prompt?: string; placeHolder?: string; }
export interface CommentController extends Disposable {
	readonly id: string;
	readonly label: string;
	options?: CommentOptions;
	commentingRangeProvider?: CommentingRangeProvider;
	reactionHandler?: (comment: Comment, reaction: CommentReaction) => PromiseLike<void> | void;
	/** Receives a new discussion or a reply on explicit submission. */
	submitHandler?: (reply: CommentReply) => PromiseLike<void> | void;
	createCommentThread(uri: Uri, range: Range | undefined, comments: readonly Comment[]): CommentThread;
}
export namespace comments {
	function createCommentController(id: string, label: string): CommentController;
}

export namespace chat {
	/** Register a native Agent Window chat source declared in contributes.chatSessions. */
	function registerSessionProvider(id: string, provider: ChatSessionProvider): Disposable;
	function registerChatWorkspaceContextProvider(id: string, provider: ChatWorkspaceContextProvider): Disposable;
	/** Declare id, displayName and icon under contributes.chatContext. */
	function registerChatExplicitContextProvider<T extends ChatContextItem>(id: string, provider: ChatExplicitContextProvider<T>): Disposable;
	function registerChatResourceContextProvider<T extends ChatContextItem>(selector: ChatTabSelector, id: string, provider: ChatResourceContextProvider<T>): Disposable;
}

export interface CanvasContext { readonly sessionId: string; readonly threadId: string; readonly instanceId: string; }
export interface Canvas { readonly url: string; readonly title?: string; readonly status?: string; }
export interface CanvasProvider {
	openCanvas(context: CanvasContext, token: CancellationToken): ProviderResult<Canvas>;
	/** undefined keeps membership while the source hydrates; null removes the live instance. */
	resolveCanvas?(context: CanvasContext, token: CancellationToken): ProviderResult<Canvas>;
	closeCanvas?(context: CanvasContext, token: CancellationToken): ProviderResult<void>;
	readonly onDidChangeCanvases?: Event<void>;
}
/** A read-only selection snapshot. The client retains ownership of the editor and its live model. */
export interface CodeImageSnapshot {
	readonly title: string;
	readonly firstLine: number;
	readonly lines: readonly (readonly { readonly text: string; readonly color: string; readonly italic: boolean; readonly bold: boolean; readonly underline: boolean; readonly strikethrough: boolean; }[])[];
	readonly background: string;
	readonly foreground: string;
	readonly fontFamily: string;
	readonly fontSize: number;
	readonly tabSize: number;
}
export interface ImageEditorContext { readonly source: 'screen' | 'selection'; }
/** Supplies an opaque sandboxed HTML view. Inline content is supported; optional Blob scripts and styles use asWebviewUri. */
export interface ImageEditorView { html: string; asWebviewUri(uri: Uri): Uri; setState(state: JsonValue): void; }
export interface ImageEditorProvider {
	resolveImageEditor(context: ImageEditorContext, view: ImageEditorView, token: CancellationToken): ProviderResult<void>;
}
export type ImageEditorCompletion = { readonly kind: 'cancel' | 'retake'; } | { readonly kind: 'error'; readonly message: string; } | { readonly kind: 'copy' | 'save' | 'attach'; readonly image: Uint8Array; };
/** Finite native operations available only while displaying a host-requested permission guide. */
export type ImageEditorPermissionAction = 'settings' | 'drag' | 'copyPath' | 'retry' | 'cancel';
/** Resolved appearance values independent of the host's CSS variable names. */
export interface ImageEditorTheme {
	readonly colors: {
		readonly foreground: string;
		readonly background: string;
		readonly panelBackground: string;
		readonly selectionMask: string;
		readonly border: string;
		readonly focusBorder: string;
		readonly contrastBorder: string;
		readonly inputBackground: string;
		readonly inputForeground: string;
		readonly inputBorder: string;
		readonly hoverBackground: string;
		readonly buttonForeground: string;
		readonly buttonBackground: string;
	};
	readonly metrics: {
		readonly fontSize: string;
		readonly labelFontSize: string;
		readonly headingFontSize: string;
		readonly borderWidth: string;
		readonly smallRadius: string;
		readonly largeRadius: string;
		readonly spacing: readonly [string, string, string, string];
	};
	readonly shadow: string;
}
/** Initialization sent to the view after it posts { type: 'initialize' }. Never grants host service access. */
export interface ImageEditorInput {
	readonly type: 'initialize';
	/** Preferred explicit export action, determined by the interaction's entry point. */
	readonly defaultAction: 'copy' | 'attach';
	readonly image?: Uint8Array;
	/** Present instead of image/code when macOS requires screen capture consent. The host selects the running application. */
	readonly permission?: { readonly applicationName: string; readonly icon: Uint8Array; };
	readonly code?: CodeImageSnapshot;
	readonly state?: JsonValue;
	readonly theme: ImageEditorTheme;
	readonly colorScheme: 'light' | 'dark' | 'hcDark' | 'hcLight';
}
export interface ComparisonResource { resource: string; label?: string; initialText?: string; initialBytes?: number[]; contentType?: string; }
export type ComparisonInput = { kind: 'diff' | 'binaryDiff'; label?: string; original: ComparisonResource; modified: ComparisonResource } | { kind: 'multiDiff'; resource: string; label?: string; items: { label?: string; binary?: boolean; original?: ComparisonResource; modified?: ComparisonResource }[] };
export interface EditorOpenOptions { preserveFocus?: boolean; pinned?: boolean; revealIfOpened?: boolean; }
export namespace window {
	/** Declare contributes.canvases and admit the dataChannel capability. Available in Desktop hosts. */
	function registerCanvasProvider(id: string, provider: CanvasProvider): Disposable;
	const activeTextEditor: TextEditor | undefined;
	function showInformationMessage<T extends string | { title: string }>(text: string, ...items: T[]): Promise<T | undefined>;
	function showWarningMessage<T extends string | { title: string }>(text: string, ...items: T[]): Promise<T | undefined>;
	function showErrorMessage<T extends string | { title: string }>(text: string, ...items: T[]): Promise<T | undefined>;
	function showQuickPick<T extends string | QuickPickItem>(items: readonly T[], options?: { placeHolder?: string }): Promise<T | undefined>;
	function createOutputChannel(name: string, languageId?: string): OutputChannel; function createOutputChannel(name: string, options: { log: true }): LogOutputChannel;
	function createStatusBarItem(id: string, alignment?: StatusBarAlignment, priority?: number): StatusBarItem; function createStatusBarItem(alignment?: StatusBarAlignment, priority?: number): StatusBarItem;
	function registerCustomEditorProvider(viewType: string, provider: CustomTextEditorProvider): Disposable;
	/** Available in the Browser extension host; declared by contributes.imageEditors. Uses the existing versioned capability registration and invocation lifecycle. */
	function registerImageEditorProvider(viewType: string, provider: ImageEditorProvider): Disposable;
	/** Accepts a view owned by this extension and window, independently of the initiating command. Copy/save stay in the host; Add to Chat attaches the result. */
	function showImageEditor(viewType: string, options: ImageEditorContext): Promise<void>;
	function openComparison(input: ComparisonInput, options?: EditorOpenOptions, sideBySide?: boolean): Promise<void>;
	function registerTerminalProfileProvider(id: string, provider: TerminalProfileProvider): Disposable;
	function registerTerminalLinkProvider<T extends TerminalLink>(provider: TerminalLinkProvider<T>): Disposable;
	function registerTerminalCompletionProvider(provider: TerminalCompletionProvider, ...triggerCharacters: string[]): Disposable;
	function registerTerminalQuickFixProvider(id: string, provider: TerminalQuickFixProvider): Disposable;
}
export namespace env {
	/** The current display language of the window. */
	const language: string;
	/** Fires with the new display language after l10n has switched bundles or fallen back to source messages. */
	const onDidChangeLanguage: Event<string>;
}
export namespace l10n { const bundle: Readonly<Record<string, string>> | undefined; const uri: Uri | undefined; function t(message: string, ...args: (string | number | boolean)[]): string; function t(options: { message: string; args?: Record<string, string | number | boolean>; comment?: string | string[] }): string; }
export enum TreeItemCollapsibleState { None = 0, Collapsed = 1, Expanded = 2 }
export enum TreeItemCheckboxState { Unchecked = 0, Checked = 1 }
export class TreeItem { id?: string; editable?: boolean; constructor(label: string | { label: string; highlights?: [number, number][] } | Uri, collapsibleState?: TreeItemCollapsibleState); label?: string | { label: string; highlights?: [number, number][] }; resourceUri?: Uri; collapsibleState: TreeItemCollapsibleState; description?: string | boolean; tooltip?: string | MarkdownString; iconPath?: Uri | { light: Uri; dark: Uri } | { id: string }; contextValue?: string; accessibilityInformation?: { readonly label: string }; command?: Command; checkboxState?: TreeItemCheckboxState; }
export interface Terminal { readonly name: string; readonly processId: Promise<number | undefined>; }
export interface TerminalDimensions { columns: number; rows: number; }
export interface Pseudoterminal { readonly onDidWrite: Event<string>; readonly onDidClose?: Event<void | number>; readonly onDidChangeName?: Event<string>; readonly onDidOverrideDimensions?: Event<TerminalDimensions | undefined>; open(dimensions?: TerminalDimensions): void; close(): void; handleInput?(text: string): void; setDimensions?(dimensions: TerminalDimensions): void; }
export interface TerminalOptions { name?: string; shellPath?: string; shellArgs?: string | string[]; cwd?: Uri | string; env?: Record<string, string | null>; iconPath?: { id: string }; color?: { id: string }; }
export interface ExtensionTerminalOptions { name?: string; pty: Pseudoterminal; iconPath?: { id: string }; color?: { id: string }; }
export class TerminalProfile { constructor(options: TerminalOptions | ExtensionTerminalOptions); options: TerminalOptions | ExtensionTerminalOptions; }
export interface TerminalProfileProvider { provideTerminalProfile(token: CancellationToken): ProviderResult<TerminalProfile>; }
export interface TerminalLink { startIndex: number; length: number; tooltip?: string; }
export interface TerminalLinkProvider<T extends TerminalLink = TerminalLink> { provideTerminalLinks(context: { line: string; terminal: Terminal }, token: CancellationToken): ProviderResult<T[]>; handleTerminalLink(link: T): ProviderResult<void>; }
export enum TerminalCompletionItemKind { File, Folder, Method, Alias, Argument, Option, OptionValue, Flag, SymbolicLinkFile, SymbolicLinkFolder, ScmCommit, ScmBranch, ScmTag, ScmStash, ScmRemote, PullRequest, PullRequestDone }
export class TerminalCompletionItem { constructor(label: string | { label: string; detail?: string; description?: string }, replacementRange: [number, number], kind?: TerminalCompletionItemKind); label: string | { label: string; detail?: string; description?: string }; replacementRange: [number, number]; kind?: TerminalCompletionItemKind; detail?: string; documentation?: string; }
export class TerminalCompletionList { constructor(items: TerminalCompletionItem[], resourceOptions?: { cwd: Uri; filesRequested?: boolean; foldersRequested?: boolean }); items: TerminalCompletionItem[]; resourceOptions?: { cwd: Uri; filesRequested?: boolean; foldersRequested?: boolean }; }
export interface TerminalCompletionProvider { provideTerminalCompletions(terminal: Terminal, context: { commandLine: string; cursorIndex: number }, token: CancellationToken): ProviderResult<TerminalCompletionItem[] | TerminalCompletionList>; }
export enum TerminalOutputAnchor { Top = 0, Bottom = 1 }
export class TerminalQuickFixTerminalCommand { constructor(terminalCommand: string, shouldExecute?: boolean); terminalCommand: string; shouldExecute?: boolean; }
export class TerminalQuickFixOpener { constructor(uri: Uri); uri: Uri; }
export interface TerminalQuickFixProvider { provideTerminalQuickFixes(match: { commandLineMatch: RegExpMatchArray; outputMatch?: { regexMatch: RegExpMatchArray } }, token: CancellationToken): ProviderResult<TerminalQuickFixTerminalCommand | TerminalQuickFixOpener | Command | (TerminalQuickFixTerminalCommand | TerminalQuickFixOpener | Command)[]>; }
export interface EnvironmentVariableMutator { readonly variable: string; readonly value: string; readonly type: number; readonly options?: { applyAtProcessCreation?: boolean; applyAtShellIntegration?: boolean }; }
export interface EnvironmentVariableCollection extends Iterable<[string, EnvironmentVariableMutator]> { persistent: boolean; description: string | undefined; replace(variable: string, value: string, options?: EnvironmentVariableMutator['options']): void; append(variable: string, value: string, options?: EnvironmentVariableMutator['options']): void; prepend(variable: string, value: string, options?: EnvironmentVariableMutator['options']): void; get(variable: string): EnvironmentVariableMutator | undefined; delete(variable: string): void; clear(): void; forEach(callback: (variable: string, mutator: EnvironmentVariableMutator, collection: EnvironmentVariableCollection) => unknown): void; getScoped(scope: { workspaceFolder: WorkspaceFolder }): EnvironmentVariableCollection; }
export enum TaskScope { Global = 1, Workspace = 2 }
export enum TaskPanelKind { Shared = 1, Dedicated = 2, New = 3 }
export enum TaskRevealKind { Always = 1, Silent = 2, Never = 3 }
export enum ShellQuoting { Escape = 1, Strong = 2, Weak = 3 }
export interface TaskDefinition { type: string; [key: string]: unknown; }
export interface ProcessExecutionOptions { cwd?: string; env?: Record<string, string>; }
export interface ShellExecutionOptions extends ProcessExecutionOptions { executable?: string; shellArgs?: string[]; }
export interface ShellQuotedString { value: string; quoting: ShellQuoting; }
export class ProcessExecution { constructor(process: string, args?: string[], options?: ProcessExecutionOptions); constructor(process: string, options?: ProcessExecutionOptions); process: string; args: string[]; options?: ProcessExecutionOptions; }
export class ShellExecution { constructor(commandLine: string, options?: ShellExecutionOptions); constructor(command: string | ShellQuotedString, args: (string | ShellQuotedString)[], options?: ShellExecutionOptions); commandLine?: string; command?: string | ShellQuotedString; args?: (string | ShellQuotedString)[]; options?: ShellExecutionOptions; }
export class CustomExecution { constructor(callback: (definition: TaskDefinition) => Pseudoterminal | PromiseLike<Pseudoterminal>); callback: (definition: TaskDefinition) => Pseudoterminal | PromiseLike<Pseudoterminal>; }
export class TaskGroup { constructor(id: string, label: string, isDefault?: boolean); readonly id: string; readonly isDefault?: boolean; label: string; static readonly Build: TaskGroup; static readonly Test: TaskGroup; static readonly Clean: TaskGroup; static readonly Rebuild: TaskGroup; }
export interface TaskPresentationOptions { reveal?: TaskRevealKind; panel?: TaskPanelKind; echo?: boolean; focus?: boolean; clear?: boolean; showReuseMessage?: boolean; close?: boolean; }
export class Task {
	constructor(definition: TaskDefinition, name: string, source: string, execution?: ProcessExecution | ShellExecution | CustomExecution, problemMatchers?: string | string[]);
	constructor(definition: TaskDefinition, scope: TaskScope | WorkspaceFolder, name: string, source: string, execution?: ProcessExecution | ShellExecution | CustomExecution, problemMatchers?: string | string[]);
	definition: TaskDefinition; scope?: TaskScope | WorkspaceFolder; name: string; source: string; execution?: ProcessExecution | ShellExecution | CustomExecution; problemMatchers: string[]; isBackground: boolean; group?: TaskGroup; detail?: string; presentationOptions: TaskPresentationOptions; runOptions: { reevaluateOnRerun?: boolean };
}
export interface TaskExecution { readonly task: Task; terminate(): void; }
export interface TaskProvider { provideTasks(token: CancellationToken): ProviderResult<Task[]>; resolveTask?(task: Task, token: CancellationToken): ProviderResult<Task>; }
export namespace tasks { const taskExecutions: readonly TaskExecution[]; const onDidStartTask: Event<{ execution: TaskExecution }>; const onDidEndTask: Event<{ execution: TaskExecution }>; const onDidStartTaskProcess: Event<{ execution: TaskExecution; processId: number }>; const onDidEndTaskProcess: Event<{ execution: TaskExecution; exitCode?: number }>; function fetchTasks(filter?: { type?: string; version?: string }): Promise<Task[]>; function executeTask(task: Task): Promise<TaskExecution>; function registerTaskProvider(type: string, provider: TaskProvider): Disposable; }
export interface DebugConfiguration { type: string; name: string; request: string; [key: string]: unknown; }
export interface DebugSession { readonly id: string; readonly type: string; name: string; readonly configuration: DebugConfiguration; readonly parentSession?: DebugSession; readonly workspaceFolder?: WorkspaceFolder; customRequest<T = unknown>(command: string, args?: unknown): Promise<T | undefined>; getDebugProtocolBreakpoint(point: Breakpoint): Promise<unknown>; }
export class Breakpoint { constructor(enabled?: boolean, condition?: string, hitCondition?: string, logMessage?: string); readonly id: string; readonly enabled: boolean; readonly condition?: string; readonly hitCondition?: string; readonly logMessage?: string; }
export class SourceBreakpoint extends Breakpoint { constructor(location: Location, enabled?: boolean, condition?: string, hitCondition?: string, logMessage?: string); readonly location: Location; }
export class FunctionBreakpoint extends Breakpoint { constructor(functionName: string, enabled?: boolean, condition?: string, hitCondition?: string, logMessage?: string); readonly functionName: string; }
export class DebugThread { constructor(session: DebugSession, threadId: number); readonly session: DebugSession; readonly threadId: number; }
export class DebugStackFrame { constructor(session: DebugSession, threadId: number, frameId: number); readonly session: DebugSession; readonly threadId: number; readonly frameId: number; }
export enum DebugConsoleMode { Separate = 0, MergeWithParent = 1 }
export enum DebugConfigurationProviderTriggerKind { Initial = 1, Dynamic = 2 }
export interface DebugSessionOptions { parentSession?: DebugSession; lifecycleManagedByParent?: boolean; consoleMode?: DebugConsoleMode; noDebug?: boolean; suppressSaveBeforeStart?: boolean; }
export interface DebugConfigurationProvider { provideDebugConfigurations?(folder: WorkspaceFolder | undefined, token: CancellationToken): ProviderResult<DebugConfiguration[]>; resolveDebugConfiguration?(folder: WorkspaceFolder | undefined, configuration: DebugConfiguration, token: CancellationToken): ProviderResult<DebugConfiguration>; resolveDebugConfigurationWithSubstitutedVariables?(folder: WorkspaceFolder | undefined, configuration: DebugConfiguration, token: CancellationToken): ProviderResult<DebugConfiguration>; }
export interface DebugAdapterTracker { onWillStartSession?(): void; onWillReceiveMessage?(message: unknown): void; onDidSendMessage?(message: unknown): void; onWillStopSession?(): void; onError?(error: Error): void; onExit?(code: number | undefined, signal: string | undefined): void; }
export interface DebugAdapter extends Disposable { readonly onDidSendMessage: Event<unknown>; handleMessage(message: unknown): void; }
export class DebugAdapterExecutable { constructor(command: string, args?: string[], options?: { cwd?: string; env?: Record<string, string | null> }); command: string; args: string[]; options?: { cwd?: string; env?: Record<string, string | null> }; }
export class DebugAdapterServer { constructor(port: number, host?: string); port: number; host?: string; }
export class DebugAdapterNamedPipeServer { constructor(path: string); path: string; }
export class DebugAdapterInlineImplementation { constructor(implementation: DebugAdapter); implementation: DebugAdapter; }
export type DebugAdapterDescriptor = DebugAdapterExecutable | DebugAdapterServer | DebugAdapterNamedPipeServer | DebugAdapterInlineImplementation;
export namespace debug {
	const activeDebugSession: DebugSession | undefined; const activeStackItem: DebugThread | DebugStackFrame | undefined; const breakpoints: readonly Breakpoint[];
	const onDidChangeActiveStackItem: Event<DebugThread | DebugStackFrame | undefined>; const onDidChangeBreakpoints: Event<{ added: readonly Breakpoint[]; removed: readonly Breakpoint[]; changed: readonly Breakpoint[] }>;
	const onDidStartDebugSession: Event<DebugSession>; const onDidTerminateDebugSession: Event<DebugSession>; const onDidChangeActiveDebugSession: Event<DebugSession | undefined>; const onDidReceiveDebugSessionCustomEvent: Event<{ session: DebugSession; event: string; body: unknown }>;
	function asDebugSourceUri(source: { path?: string; name?: string; sourceReference?: number }, session?: DebugSession): Uri;
	function addBreakpoints(points: readonly Breakpoint[]): void; function removeBreakpoints(points: readonly Breakpoint[]): void;
	function startDebugging(folder: WorkspaceFolder | undefined, nameOrConfiguration: string | DebugConfiguration, options?: DebugSessionOptions | DebugSession): Promise<boolean>; function stopDebugging(session?: DebugSession): Promise<void>;
	function registerDebugConfigurationProvider(type: string, provider: DebugConfigurationProvider, triggerKind?: DebugConfigurationProviderTriggerKind): Disposable;
	function registerDebugAdapterTrackerFactory(type: string, factory: { createDebugAdapterTracker(session: DebugSession): ProviderResult<DebugAdapterTracker> }): Disposable;
	function registerDebugAdapterDescriptorFactory(type: string, factory: { createDebugAdapterDescriptor(session: DebugSession, executable: DebugAdapterExecutable | undefined): ProviderResult<DebugAdapterDescriptor> }): Disposable;
}
export class ResolvedAuthority { constructor(host: string, port: number, connectionToken?: string); host: string; port: number; connectionToken?: string; }
export class ManagedResolvedAuthority { constructor(makeConnection: () => Promise<unknown>, connectionToken?: string); makeConnection: () => Promise<unknown>; connectionToken?: string; }
export class RemoteAuthorityResolverError extends Error { constructor(message: string, code?: string, handled?: boolean); code: string; handled: boolean; static NotAvailable(message: string, handled?: boolean): RemoteAuthorityResolverError; static TemporarilyNotAvailable(message: string): RemoteAuthorityResolverError; }
export interface RemoteAuthorityResolver { resolve(authority: string, context: { resolveAttempt: number }): ProviderResult<ResolvedAuthority | ManagedResolvedAuthority>; }
export enum SpeechToTextStatus { Started = 1, Recognizing = 2, Recognized = 3, Stopped = 4, Error = 5 }
export enum TextToSpeechStatus { Started = 1, Stopped = 2, Error = 3 }
export enum KeywordRecognitionStatus { Recognized = 1, Stopped = 2 }
export interface SpeechToTextSession { readonly onDidChange: Event<{ status: SpeechToTextStatus; text?: string }>; }
export interface TextToSpeechSession { readonly onDidChange: Event<{ status: TextToSpeechStatus }>; synthesize(text: string): Promise<void>; }
export interface KeywordRecognitionSession { readonly onDidChange: Event<{ status: KeywordRecognitionStatus; text?: string }>; }
export interface SpeechProvider { provideSpeechToTextSession(token: CancellationToken, options?: { language?: string }): ProviderResult<SpeechToTextSession>; provideTextToSpeechSession(token: CancellationToken, options?: { language?: string }): ProviderResult<TextToSpeechSession>; provideKeywordRecognitionSession(token: CancellationToken): ProviderResult<KeywordRecognitionSession>; }
export namespace speech { function registerSpeechProvider(identifier: string, provider: SpeechProvider): Disposable; }
export interface SCMAction { id: string; label: string; tooltip?: string; icon?: { id: string }; enabled?: boolean; checked?: boolean; run(): ProviderResult<void>; }
export interface SCMResource { sourceUri: Uri; path: string; originalPath?: string; decorations?: { badge?: string; tooltip?: string; kind?: string }; openLabel?: string; actions: SCMAction[]; open(options?: EditorOpenOptions, sideBySide?: boolean): ProviderResult<void>; }
export interface SCMResourceGroup { id: string; label: string; actions: SCMAction[]; resources: SCMResource[]; }
export interface SCMInput { value: string; placeholder: string; enabled: boolean; canAccept: boolean; buttonLabel: string; buttonTooltip: string; visible?: boolean; buttonVisible?: boolean; validationMessage?: string; accept(): ProviderResult<unknown>; }
export interface SCMStatusCommand { id: string; text: string; ariaLabel?: string; tooltip?: string; alignment?: 'left' | 'right'; priority?: number; compactGroup?: string; icon?: { id: string }; run?(): ProviderResult<void>; }
export interface SCMObservable<T> { get(): T; readonly onDidChange: Event<T>; }
export interface SCMHistoryProvider { historyItemRef: SCMObservable<unknown>; historyItemRemoteRef?: SCMObservable<unknown>; historyItemBaseRef?: SCMObservable<unknown>; readonly onDidChange: Event<unknown>; readonly onDidChangeHistoryItemRefs?: Event<unknown[]>; refresh?(): ProviderResult<void>; provideHistoryItemRefs?(...args: unknown[]): ProviderResult<unknown>; resolveHistoryItemRefsCommonAncestor?(...args: unknown[]): ProviderResult<unknown>; provideHistoryItems?(...args: unknown[]): ProviderResult<unknown>; resolveHistoryItemDetails?(...args: unknown[]): ProviderResult<unknown>; provideHistoryItemChanges?(...args: unknown[]): ProviderResult<unknown>; resolveHistoryItemChangeContents?(...args: unknown[]): ProviderResult<unknown>; resolveHistoryItemChatContext?(...args: unknown[]): ProviderResult<unknown>; resolveHistoryItemChangeRangeChatContext?(...args: unknown[]): ProviderResult<unknown>; }
export interface SCMActionButton { command: { id: string; title: string; tooltip?: string; arguments?: unknown[] }; secondaryCommands?: { id: string; title: string; tooltip?: string; arguments?: unknown[] }[][]; enabled: boolean; }
export interface SCMProvider { id: string; providerId: string; label: string; rootUri?: Uri; count?: number; readonly onDidChangeResources: Event<unknown>; groups: SCMResourceGroup[]; input: SCMInput; actionButton?: SCMActionButton; statusBarCommands: SCMStatusCommand[]; statusMessage: string; isBusy: boolean; activeRepositoryName?: string; historyProvider?: SCMHistoryProvider; mergeProvider?: { resolve(...args: unknown[]): ProviderResult<unknown>; complete(...args: unknown[]): ProviderResult<unknown> }; refresh(): ProviderResult<void>; activate(): ProviderResult<void>; }
export interface SCMReadSignal { readonly aborted: boolean; addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void; removeEventListener(type: 'abort', listener: () => void): void; }
export interface SCMProviderOptions { parseUri(value: string): Uri; decorations?: { readonly onDidChange?: Event<unknown>; provideDecorations(uri: Uri, token: CancellationToken): ProviderResult<unknown> }; quickDiff?: { provideOriginalResource(uri: Uri, signal: SCMReadSignal): ProviderResult<{ originalResource: string; label: string; text?: string; revision?: number } | null> }; multiDiff?: { metadata: unknown; resolve(resource: Uri): ProviderResult<unknown> }; }
export namespace scm { function initialize(): void; function registerSCMProvider(provider: SCMProvider, options: SCMProviderOptions): Disposable; function selectRepository(id: string | undefined): void; }

/** Data for skills/<name>/assets/view.json, rendered by Agent Window. */
export interface View {
	readonly version: 2;
	readonly icon: string;
	/** Use 'experimental' or 'preview' to mark the view's maturity. */
	readonly tags?: readonly string[];
	readonly badge?: ViewText;
	readonly blocks: readonly ViewBlock[];
}

export type ViewText = string | { readonly en: string; readonly [language: string]: string };
export type ViewBlock =
	| { readonly type: 'heading' | 'text'; readonly text: ViewText }
	| { readonly type: 'button'; readonly label: ViewText; readonly action: 'chat.draft' }
	| { readonly type: 'taskGrid'; readonly tasks: readonly ViewTask[] }
	| {
		readonly type: 'plugins';
		readonly related?: readonly { readonly id: string; readonly name: string; readonly description: ViewText }[];
		readonly services?: readonly { readonly id: string; readonly label: ViewText }[];
	};

/** A task prepares an editable draft for the declaring skill. */
export type ViewTask = {
	readonly label: ViewText;
	readonly hint: ViewText;
	readonly prompt: ViewText;
	readonly drawing?: string;
} & (
	| { readonly query?: ViewText; readonly picks?: never }
	| { readonly query?: never; readonly picks: readonly ViewPick[] }
);
export type ViewPick =
	| { readonly kind: 'file'; readonly label: ViewText; readonly extensions: readonly string[] }
	| { readonly kind: 'folder'; readonly label: ViewText };

/** Tree nodes remain in the provider; the Workbench owns navigation and transient UI. */
export interface TreeDataProvider<T> {
	onDidChangeTreeData?: Event<T | undefined | void>;
	getChildren(element: T | undefined, token: CancellationToken): ProviderResult<readonly T[]>;
	getTreeItem(element: T, token: CancellationToken): ProviderResult<TreeItem>;
	getParent?(element: T, token: CancellationToken): ProviderResult<T | undefined>;
	setCheckboxState?(element: T, state: TreeItemCheckboxState, token: CancellationToken): ProviderResult<void>;
	rename?(element: T, value: string, token: CancellationToken): ProviderResult<void>;
	onDidChangeSelection?(element: T): ProviderResult<void>;
	onDidChangeSelectionAndFocus?(event: { readonly selection: readonly T[]; readonly focus?: T }): ProviderResult<void>;
	onDidExpandElement?(element: T): ProviderResult<void>;
	onDidCollapseElement?(element: T): ProviderResult<void>;
	onDidChangeVisibility?(visible: boolean): ProviderResult<void>;
	/** Drag payloads are bounded MIME-to-text maps. */
	handleDrag?(elements: readonly T[], token: CancellationToken): ProviderResult<Readonly<Record<string, string>>>;
	handleDrop?(data: Readonly<Record<string, string>>, target: T | undefined, token: CancellationToken): ProviderResult<void>;
}
export interface TreeViewOptions { readonly id: string; readonly title: string; readonly containerId?: string; }
export interface TreeViewPresentationOptions {
	readonly title?: string;
	readonly description?: string;
	readonly message?: string;
	readonly badge?: { readonly value: number; readonly tooltip: string } | null;
	readonly canSelectMany?: boolean;
	readonly showCollapseAllAction?: boolean;
	readonly dragMimeTypes?: readonly string[];
	readonly dropMimeTypes?: readonly string[];
}
export interface TreeView<T> extends Disposable {
	configure(options: TreeViewPresentationOptions): Promise<void>;
	reveal(element: T, options?: { readonly select?: boolean; readonly focus?: boolean; readonly expand?: boolean }): Promise<void>;
	expand(elements: readonly T[]): Promise<void>;
	setSelection(elements: readonly T[]): Promise<void>;
	collapseAll(): Promise<void>;
}
export namespace views { function registerTreeDataProvider<T>(provider: TreeDataProvider<T>, options: TreeViewOptions): TreeView<T>; }
