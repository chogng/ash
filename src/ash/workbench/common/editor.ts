import { VSBuffer, encodeBase64, decodeBase64 } from '../../base/common/buffer.js';
import { Registry } from '../../platform/registry/common/platform.js';
import { CODE_EDITOR_ID } from './editor/codeEditorId.js';
import type { ISerializedEditorInput } from './editor/editorGroupModel.js';
import type { IEditorGroup } from '../services/editor/common/editorGroupsService.js';
import type { IEditorOptions, IModalEditorOptions } from '../../platform/editor/common/editor.js';
import type { ThemeIcon } from '../../base/common/themables.js';
import type { Event } from '../../base/common/event.js';
import type { Range } from '../../editor/common/core/range.js';
import type { TextEditorSelectionSource } from '../../platform/editor/common/editor.js';
import type { IAction } from '../../base/common/actions.js';
import { toError } from '../../base/common/errors.js';
import type Severity from '../../base/common/severity.js';
import { URI } from '../../base/common/uri.js';
import { toDisposable, type IDisposable } from '../../base/common/lifecycle.js';
import type { ISize } from '../../base/common/layout.js';
import type { MenuId } from '../../platform/actions/common/actions.js';
import type { IComposite, ICompositeControl } from './composite.js';
import type { IWorkingCopy } from '../services/workingCopy/common/workingCopy.js';
import type { IEditorCloseHandler } from './editor/editorInput.js';

/** Format-specific control exposed by a Workbench editor pane. */
export interface IEditorControl extends ICompositeControl { }

/** A version-bound, package-defined editor operation. No model or service escapes this port. */
export interface IEditorExtensionApi {
	/** Document version captured by this handle; a later edit requires a fresh handle. */
	readonly version: number;
	readonly readOnly: boolean;
	/** The owning editor validates the opaque request and cancellation before committing. */
	invoke(payload: unknown, signal: AbortSignal): Promise<unknown>;
}

export interface IWillInstantiateEditorPaneEvent {
	readonly typeId: string;
}

/** One retained editor implementation; its host owns creation, visibility and disposal. */
export interface IEditorPane extends IComposite, IDisposable {
	readonly id: string;
	/** A pane can supply tab actions and a native surface when DOM menus would cover its content. */
	readonly tabContextMenu?: { readonly menuId: MenuId; readonly useNativeWindow: boolean; };
	readonly group?: IEditorGroup;
	/** Set to false for a retained page reached through its own navigation. */
	readonly showEditorTab?: boolean;
	/** A pane can collapse a single-editor title or reserve its shared toolbar row while active. */
	readonly editorTitlePresentation?: 'hidden' | 'toolbar';
	/** Tools can omit their auxiliary window's status bar while active. */
	readonly prefersStatusbarHidden?: boolean;
	/** Dedicated tools can replace auxiliary workbench actions with compact window controls. */
	readonly prefersCompactTitlebar?: boolean;
	readonly workingCopy?: IWorkingCopy;
	/** File-owned copies retained by an editor that displays multiple resources. */
	getWorkingCopies?(): readonly IWorkingCopy[];
	readonly onDidChangeWorkingCopies?: Event<void>;
	getControl(): IEditorControl | undefined;
	getExtensionApi?(id: string): IEditorExtensionApi | undefined;
	setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void>;
	setOptions?(options: IEditorOptions): void;
	/** Confirms closing local drafts that belong to this pane rather than a shared resource. */
	confirmClose?(): boolean | Promise<boolean>;
	clearInput(): void;
	layout(dimension: ISize): void;
	setVisible(visible: boolean): void;
	isVisible(): boolean;
	revealRange?(range: Range): void;
	save?(options?: ISaveOptions): Promise<void>;
	/** Presents a failure from a Workbench save action while the editor retains the draft. */
	reportSaveError?(error: unknown): void;
	/** Drops the primary working copy at final pane release after a confirmed close. */
	discardWorkingCopyOnClose?(): void;
	/** Custom drafts own naming and return their saved replacement, or undefined when cancelled. */
	saveDraft?(): Promise<IResourceEditorInput | undefined>;
	saveAs?(resource: URI): Promise<void>;
}

export interface IEditorPaneScrollPosition {
	readonly scrollTop: number;
	readonly scrollLeft?: number;
}

export interface IEditorPaneWithScrolling extends IEditorPane {
	readonly onDidChangeScroll: Event<void>;
	getScrollPosition(): IEditorPaneScrollPosition;
	setScrollPosition(position: IEditorPaneScrollPosition): void;
}

export function isEditorPaneWithScrolling(pane: IEditorPane | undefined): pane is IEditorPaneWithScrolling {
	const candidate = pane as Partial<IEditorPaneWithScrolling> | undefined;
	return typeof candidate?.onDidChangeScroll === 'function'
		&& typeof candidate.getScrollPosition === 'function'
		&& typeof candidate.setScrollPosition === 'function';
}

export function getEditorWorkingCopies(pane: IEditorPane): readonly IWorkingCopy[] {
	return pane.getWorkingCopies?.() ?? (pane.workingCopy ? [pane.workingCopy] : []);
}

/** Choices belong to one close attempt. A later veto leaves every deferred draft live. */
export class EditorCloseDiscards extends Set<IWorkingCopy> {
	apply(pane: IEditorPane): void {
		if (pane.workingCopy && this.has(pane.workingCopy)) pane.discardWorkingCopyOnClose?.();
	}
}

export interface EditorPaneStatus {
	readonly lineNumber?: number;
	readonly columnNumber?: number;
	readonly selectionCount?: number;
	readonly languageId?: string;
	readonly encoding?: string;
	readonly endOfLine?: string;
}

export interface IEditorPaneWithStatus extends IEditorPane {
	readonly onDidChangeStatus: Event<void>;
	getStatus(): EditorPaneStatus;
}

export function isEditorPaneWithStatus(pane: IEditorPane | undefined): pane is IEditorPaneWithStatus {
	const candidate = pane as Partial<IEditorPaneWithStatus> | undefined;
	return typeof candidate?.onDidChangeStatus === 'function' && typeof candidate.getStatus === 'function';
}

export enum SaveReason {
	EXPLICIT = 1,
	AUTO = 2,
	FOCUS_CHANGE = 3,
	WINDOW_CHANGE = 4,
}

export interface ISaveOptions {
	readonly writeElevated?: boolean;
	/** Explicit retry that makes an existing file writable without system elevation. */
	readonly unlock?: boolean;
	readonly reason?: SaveReason;
	readonly skipSaveParticipants?: boolean;
}

export type EditorTabsMode = 'multiple' | 'single' | 'none';
export type EditorLabelFormat = 'default' | 'short' | 'medium' | 'long';
export type EditorTabSizing = 'fit' | 'shrink' | 'fixed';
export type EditorTitleScrollbarSizing = 'default' | 'large';
export type EditorTitleScrollbarVisibility = 'auto' | 'visible' | 'hidden';
export type EditorTitleScrollbarPosition = 'auto' | 'top' | 'bottom';

export type GroupIdentifier = number;
export type EditorInstanceId = string;

/** One concrete editor instance hosted by one Workbench editor group. */
export interface IEditorInstanceIdentifier extends IEditorIdentifier {
	readonly instanceId: EditorInstanceId;
	readonly paneId: string;
}

export type EditorCloseReason = 'close' | 'move' | 'replace' | 'previewReplace' | 'reset';

export interface IEditorIdentifier {
	readonly editor: IResourceEditorInput;
	readonly groupId: GroupIdentifier;
}

/** A resource requested through the Workbench editor service. */
export interface IResourceEditorInput {
	readonly closeHandler?: IEditorCloseHandler;
	getModalEditorOptions?(): IModalEditorOptions | undefined;
	/** Distinguishes an independent custom editor tab from a text tab for the same resource. */
	readonly editorId?: string;
	toUntyped?(): IResourceEditorInput;
	/** Copy tab identity without sharing a view or its playback state. */
	copy?(): IResourceEditorInput;
	/** Produce a resource request for a moved or saved file; the resolver chooses its editor. */
	rename?(target: URI): IResourceEditorInput;
	/** A custom editor can veto transfers before its source window is closed. */
	canMove?(sourceGroup: number, targetGroup: number): true | string;
	readonly capabilities?: EditorInputCapabilities;
	readonly resource: URI;
	/** Resource used for labels and navigation while resource retains content identity. */
	readonly preferredResource?: URI;
	readonly contentType?: string;
	readonly languageId?: string;
	readonly label?: string;
	/** Full tab hover content when a virtual resource path is not a useful title. */
	getTitle?(): string;
	/** Also signals a change to the editor's custom icon. */
	readonly onDidChangeLabel?: Event<void>;
	getIcon?(): ThemeIcon | URI | undefined;
	/** Styling belongs to the input's product while the shared tabs own label rendering. */
	getLabelExtraClasses?(): readonly string[];
	readonly readOnly?: boolean;
	/** Whether the resource path is meaningful to show as breadcrumbs. */
	readonly showBreadcrumbs?: boolean;
	readonly initialText?: string;
	/** Immutable bytes for a read-only version whose resource has no filesystem provider. */
	readonly initialBytes?: Uint8Array;
	readonly encoding?: string;
}

/** Comparison inputs keep a tab identity separate from the resources displayed on each side. */
export interface IResourceDiffEditorInput {
	readonly original: IResourceEditorInput;
	readonly modified: IResourceEditorInput;
}

export function isResourceDiffEditorInput(input: unknown): input is IResourceDiffEditorInput {
	const candidate = input as Partial<IResourceDiffEditorInput> | undefined;
	return URI.isUri(candidate?.original?.resource) && URI.isUri(candidate?.modified?.resource);
}

export const BINARY_DIFF_EDITOR_ID = 'ash.editor.binaryDiff';

export enum SideBySideEditor {
	PRIMARY = 1,
	SECONDARY = 2,
	BOTH = 3,
	ANY = 4,
}

export interface IEditorResourceAccessorOptions {
	/** Compound inputs expose file resources only when the caller selects their sides. */
	readonly supportSideBySide?: SideBySideEditor;
	readonly filterByScheme?: string | readonly string[];
}

class EditorResourceAccessorImpl {
	public getOriginalUri(editor: IResourceEditorInput | undefined | null, options?: IEditorResourceAccessorOptions & { supportSideBySide?: SideBySideEditor.PRIMARY | SideBySideEditor.SECONDARY | SideBySideEditor.ANY; }): URI | undefined;
	public getOriginalUri(editor: IResourceEditorInput | undefined | null, options: IEditorResourceAccessorOptions & { supportSideBySide: SideBySideEditor.BOTH; }): URI | { primary?: URI; secondary?: URI; } | undefined;
	public getOriginalUri(editor: IResourceEditorInput | undefined | null, options: IEditorResourceAccessorOptions): URI | { primary?: URI; secondary?: URI; } | undefined;
	public getOriginalUri(editor: IResourceEditorInput | undefined | null, options: IEditorResourceAccessorOptions = {}): URI | { primary?: URI; secondary?: URI; } | undefined {
		if (!editor) {
			return undefined;
		}
		if (isResourceDiffEditorInput(editor)) {
			if (options.supportSideBySide === undefined) {
				return undefined;
			}
			if (options.supportSideBySide === SideBySideEditor.BOTH) {
				const sideOptions = { ...options, supportSideBySide: SideBySideEditor.PRIMARY as const };
				return { primary: this.getOriginalUri(editor.modified, sideOptions), secondary: this.getOriginalUri(editor.original, sideOptions) };
			}
			if (options.supportSideBySide === SideBySideEditor.ANY) {
				const sideOptions = { ...options, supportSideBySide: SideBySideEditor.PRIMARY as const };
				return this.getOriginalUri(editor.modified, sideOptions) ?? this.getOriginalUri(editor.original, sideOptions);
			}
			return this.getOriginalUri(options.supportSideBySide === SideBySideEditor.SECONDARY ? editor.original : editor.modified, options);
		}
		const resource = editor.preferredResource ?? editor.resource;
		const filter = options.filterByScheme;
		return filter === undefined || (typeof filter === 'string' ? filter === resource.scheme : filter.includes(resource.scheme)) ? resource : undefined;
	}
}

/** Resolves display and command resources without changing a compound tab's identity. */
export const EditorResourceAccessor = new EditorResourceAccessorImpl();

/** Input-owned restrictions enforced consistently by editor commands and tabs. */
export const enum EditorInputCapabilities {
	None = 0,
	/** The input owns one window canvas and cannot be copied into another group. */
	Singleton = 1 << 3,
	ExcludeFromEditorLimit = 1 << 12,
	CannotClose = 1 << 13,
}

export interface IEditorOpenErrorOptions {
	/** Uses the supplied message as the page heading instead of a generic open failure. */
	forceMessage?: boolean;
	forceSeverity?: Severity;
	/** Allows a dialog for an explicit user open; automatic restoration stays in the editor. */
	allowDialog?: boolean;
}

export interface IEditorOpenError extends Error, IEditorOpenErrorOptions {
	readonly actions: readonly IAction[];
}

export function isEditorOpenError(error: unknown): error is IEditorOpenError {
	return error instanceof Error && Array.isArray((error as IEditorOpenError).actions);
}

export function createEditorOpenError(messageOrError: string | Error, actions: IAction[], options: IEditorOpenErrorOptions = {}): IEditorOpenError {
	return Object.assign(toError(messageOrError), options, { actions });
}

export const enum EditorPaneSelectionChangeReason {
	PROGRAMMATIC = 1,
	USER,
	EDIT,
	NAVIGATION,
	JUMP,
}

/** Selection history capability shared by Workbench editor panes. */
export interface IEditorPaneWithSelection extends IEditorPane {
	readonly onDidChangeSelection: Event<EditorPaneSelectionChangeReason>;
	getSelection(): Range | undefined;
	restoreSelection(selection: Range, source: TextEditorSelectionSource): void;
}

export function isEditorPaneWithSelection(pane: unknown): pane is IEditorPaneWithSelection {
	const candidate = pane as IEditorPaneWithSelection | undefined;
	return typeof candidate?.onDidChangeSelection === 'function' && typeof candidate.getSelection === 'function' && typeof candidate.restoreSelection === 'function';
}

/** Retired file-backed Arkdown views restore as source; Chat Docs has its own ID. */
export function migrateLegacyEditorId(id: string | undefined): string | undefined {
	return id === 'ash.editor.markdown' ? CODE_EDITOR_ID : id;
}

export interface IEditorSerializer {
	readonly typeId: string;
	canSerialize(input: IResourceEditorInput): boolean;
	serialize(input: IResourceEditorInput, registry: IEditorFactoryRegistry): unknown;
	deserialize(value: unknown, registry: IEditorFactoryRegistry): IResourceEditorInput;
}

export const EditorExtensions = { EditorFactory: 'workbench.contributions.editor.inputFactories' } as const;

export interface IEditorFactoryRegistry {
	registerEditorSerializer(serializer: IEditorSerializer): IDisposable;
	registerStaticEditorSerializer(serializer: IEditorSerializer): void;
	getEditorSerializer(typeId: string): IEditorSerializer | undefined;
	serialize(input: IResourceEditorInput): ISerializedEditorInput;
	deserialize(input: ISerializedEditorInput): IResourceEditorInput;
}

/** Owns the wire-safe forms used by editor working sets. */
export class EditorFactoryRegistry implements IEditorFactoryRegistry {
	private readonly serializers = new Map<string, IEditorSerializer>();

	registerEditorSerializer(serializer: IEditorSerializer): IDisposable {
		this.registerStaticEditorSerializer(serializer);
		return toDisposable(() => {
			if (this.serializers.get(serializer.typeId) === serializer) this.serializers.delete(serializer.typeId);
		});
	}

	registerStaticEditorSerializer(serializer: IEditorSerializer): void {
		validateSerializer(serializer);
		if (this.getEditorSerializer(serializer.typeId)) {
			throw new Error(`Editor input serializer is already registered: ${serializer.typeId}`);
		}
		this.serializers.set(serializer.typeId, serializer);
	}

	getEditorSerializer(typeId: string): IEditorSerializer | undefined {
		return typeId === resourceEditorSerializer.typeId ? resourceEditorSerializer : this.serializers.get(typeId);
	}

	serialize(input: IResourceEditorInput): ISerializedEditorInput {
		for (const serializer of this.serializers.values()) {
			if (!serializer.canSerialize(input)) continue;
			return Object.freeze({ typeId: serializer.typeId, value: serializer.serialize(input, this) });
		}
		return Object.freeze({ typeId: resourceEditorSerializer.typeId, value: resourceEditorSerializer.serialize(input, this) });
	}

	deserialize(input: ISerializedEditorInput): IResourceEditorInput {
		if (!isSerializedEditorInput(input)) throw new TypeError('Invalid serialized editor input');
		const serializer = this.getEditorSerializer(input.typeId);
		if (!serializer) throw new UnknownEditorInputSerializerError(input.typeId);
		return serializer.deserialize(input.value, this);
	}
}

/** An unavailable editor type can be skipped without treating its window state as corrupt. */
export class UnknownEditorInputSerializerError extends RangeError {
	constructor(readonly typeId: string) {
		super(`Unknown editor input serializer '${typeId}'`);
	}
}

/** Ordinary resource requests have no contributing editor type. Try them last. */
const resourceEditorSerializer: IEditorSerializer = Object.freeze({
	typeId: 'workbench.editorInput.resource',
	canSerialize: () => true,
	serialize: serializeBaseEditorInput,
	deserialize: deserializeBaseEditorInput,
});

Registry.add(EditorExtensions.EditorFactory, new EditorFactoryRegistry());
export const editorFactoryRegistry = Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory);

function serializeBaseEditorInput(input: IResourceEditorInput): unknown {
	const icon = input.getIcon?.();
	let serializedIcon: string | { id: string; color?: string; } | undefined;
	if (icon instanceof URI) {
		serializedIcon = icon.toString();
	} else if (icon) {
		serializedIcon = { id: icon.id };
		if (icon.color) serializedIcon.color = icon.color.id;
	}
	return Object.freeze({
		resource: input.resource.toString(),
		...(input.preferredResource === undefined ? {} : { preferredResource: input.preferredResource.toString() }),
		...(input.editorId === undefined ? {} : { editorId: input.editorId }),
		...(serializedIcon === undefined ? {} : { icon: serializedIcon }),
		...(input.contentType === undefined ? {} : { contentType: input.contentType }),
		...(input.languageId === undefined ? {} : { languageId: input.languageId }),
		...(input.label === undefined ? {} : { label: input.label }),
		...(input.readOnly === undefined ? {} : { readOnly: input.readOnly }),
		...(input.showBreadcrumbs === undefined ? {} : { showBreadcrumbs: input.showBreadcrumbs }),
		...(input.initialText === undefined ? {} : { initialText: input.initialText }),
		...(input.initialBytes === undefined ? {} : { initialBytes: encodeBase64(VSBuffer.wrap(new Uint8Array(input.initialBytes))) }),
	});
}

function deserializeBaseEditorInput(value: unknown): IResourceEditorInput {
	const record = requireRecord(value, 'serialized editor input');
	const resource = requireString(record.resource, 'serialized editor resource');
	const preferredResource = optionalString(record.preferredResource, 'serialized preferred resource');
	const editorId = migrateLegacyEditorId(optionalString(record.editorId, 'serialized editor ID'));
	const contentType = optionalString(record.contentType, 'serialized editor content type');
	const languageId = optionalString(record.languageId, 'serialized editor language ID');
	const label = optionalString(record.label, 'serialized editor label');
	const readOnly = optionalBoolean(record.readOnly, 'serialized editor read-only state');
	const showBreadcrumbs = optionalBoolean(record.showBreadcrumbs, 'serialized editor breadcrumbs');
	const initialText = optionalString(record.initialText, 'serialized editor initial text');
	const encodedBytes = optionalString(record.initialBytes, 'serialized editor initial bytes');
	if (encodedBytes !== undefined && (encodedBytes.length > 180 * 1024 * 1024 || encodedBytes.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(encodedBytes))) {
		throw new TypeError('Serialized editor initial bytes must be bounded base64');
	}
	const initialBytes = encodedBytes === undefined ? undefined : decodeBase64(encodedBytes).buffer;
	const icon = deserializeIcon(record.icon);
	return Object.freeze({
		resource: URI.parse(resource),
		...(preferredResource === undefined ? {} : { preferredResource: URI.parse(preferredResource) }),
		...(editorId === undefined ? {} : { editorId }),
		...(icon === undefined ? {} : { getIcon: () => icon }),
		...(contentType === undefined ? {} : { contentType }),
		...(languageId === undefined ? {} : { languageId }),
		...(label === undefined ? {} : { label }),
		...(readOnly === undefined ? {} : { readOnly }),
		...(showBreadcrumbs === undefined ? {} : { showBreadcrumbs }),
		...(initialText === undefined ? {} : { initialText }),
		...(initialBytes === undefined ? {} : { initialBytes }),
	});
}

function deserializeIcon(value: unknown): ThemeIcon | URI | undefined {
	if (value === undefined) return undefined;
	if (typeof value === 'string') return URI.parse(value);
	const record = requireRecord(value, 'serialized editor icon');
	const id = requireString(record.id, 'serialized editor icon ID');
	const color = optionalString(record.color, 'serialized editor icon color');
	return Object.freeze({ id, ...(color === undefined ? {} : { color: Object.freeze({ id: color }) }) });
}

export function isSerializedEditorInput(value: unknown): value is ISerializedEditorInput {
	return typeof value === 'object' && value !== null &&
		'typeId' in value && typeof value.typeId === 'string' && value.typeId.length > 0 &&
		'value' in value;
}

export function requireSerializedEditorInput(value: unknown, label: string): ISerializedEditorInput {
	if (!isSerializedEditorInput(value)) throw new TypeError(`${label} must be a serialized editor input`);
	return value;
}

export function requireRecord(value: unknown, label: string): Record<string, unknown> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
	return value as Record<string, unknown>;
}

export function requireString(value: unknown, label: string): string {
	if (typeof value !== 'string' || value.length === 0) throw new TypeError(`${label} must be a non-empty string`);
	return value;
}

export function optionalString(value: unknown, label: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'string') throw new TypeError(`${label} must be a string`);
	return value;
}

function optionalBoolean(value: unknown, label: string): boolean | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'boolean') throw new TypeError(`${label} must be a boolean`);
	return value;
}

function validateSerializer(serializer: IEditorSerializer): void {
	if (!/^[A-Za-z][A-Za-z0-9._-]{0,127}$/u.test(serializer.typeId)) {
		throw new TypeError(`Invalid editor input serializer ID: ${serializer.typeId}`);
	}
}
