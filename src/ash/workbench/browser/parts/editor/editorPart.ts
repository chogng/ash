import { isNonEmptyArray } from '../../../../base/common/arrays.js';
import { isEditorPaneWithViewState } from './editorWithViewState.js';
import { Orientation, type IBoundarySashes } from '../../../../base/browser/ui/sash/sash.js';
import { EditorInputCapabilities, editorFactoryRegistry, type IEditorFactoryRegistry, type GroupIdentifier, type IEditorInstanceIdentifier } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import type { IAction } from '../../../../base/common/actions.js';
import { localize } from '../../../../nls.js';
import Severity from '../../../../base/common/severity.js';
import { EditorCloseDiscards, getEditorWorkingCopies, createEditorOpenError, isEditorOpenError, isEditorPaneWithSelection, type EditorCloseReason, type IResourceEditorInput, type IEditorIdentifier, type IEditorPane } from '../../../common/editor.js';
import './media/editorpart.css';
import { basename } from '../../../../base/common/resources.js';
import { observeResize } from '../../../../base/browser/observer.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { URI } from '../../../../base/common/uri.js';
import { Emitter, Event, PauseableEmitter } from '../../../../base/common/event.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { addDisposableListener, computeScreenAwareSize, Dimension, type IDimension } from '../../../../base/browser/dom.js';
import { NO_GRID_EDGE_INSETS, type IGridEdgeInsets } from '../partGrid/partGridGap.js';
import { Direction, type GridNode, isGridBranchNode, SerializableGrid, Sizing, type ISerializableView as ISerializableGridView } from '../../../../base/browser/ui/grid/grid.js';
import { DisposableMap, Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { rot } from '../../../../base/common/numbers.js';
import { Schemas } from '../../../../base/common/network.js';
import { autorun, type IObservable } from '../../../../base/common/observable.js';
import type { IMenuService } from '../../../../platform/actions/common/actions.js';
import { EditorOpenSource, TextEditorSelectionSource } from '../../../../platform/editor/common/editor.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import type { IKeyboardLayoutService } from '../../../../platform/keyboardLayout/common/keyboardLayout.js';
import type { ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ConfirmResult, DialogSeverity, type IDialogService, type IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { TextFileBinaryError, TextFileTooLargeError } from '../../../services/textfile/common/textFileService.js';
import { type ITextFileService } from '../../../services/textfile/common/textfiles.js';
import { FileNotFoundError, type IFileService } from '../../../../platform/files/common/files.js';
import type { IDiffService } from '../../../services/diff/common/diffService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { Part } from '../../part.js';
import { WorkbenchWindowBarHeight } from '../workbenchPartDimensions.js';
import { EditorGroupView, EditorOpenSupersededError, type EditorGroupOptions } from './editorGroupView.js';
import type { IEditorGroupView, IEditorGroupViewOptions } from './editor.js';
import { AutoLockGroupsConfiguration, DefaultBinaryEditorConfiguration, EditorLargeFileConfirmationConfiguration, EditorOpenErrorDialogConfiguration, type AutoLockGroups } from './editorConfiguration.js';
import type { FileElement } from './breadcrumbsModel.js';
import type { IBreadcrumbsService } from './breadcrumbs.js';
import type { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import type { DocumentSymbol } from '../../../../editor/common/languages.js';
import { Range } from '../../../../editor/common/core/range.js';
import { EditorDropTarget, type EditorSplitPreviewProvider } from './editorDropTarget.js';
import { EditorsObserver } from './editorsObserver.js';
import { editorTabPointerDrag, EditorTabDragAndDropController, type EditorTabDropEvent } from './editorTabDragAndDrop.js';
import {
	editorGroupEvent,
	GroupDirection,
	GroupLocation,
	GroupsOrder,
	preferredSideBySideGroupDirection,
	type IEditorGroup,
	type IEditorGroupsView,
	type IFindGroupScope,
	type IEditorWorkingSetOptions,
	type IEditorPartChangeEvent,
	type IEditorPartState,
	type IEditorStateSource,
} from '../../../services/editor/common/editorGroupsService.js';
import { findGroupInPart, findSideGroup, type IEditorGroupScopeProvider } from '../../../services/editor/common/editorGroupFinder.js';
import type { EditorOpenOptions, EditorOpenTarget } from '../../../services/editor/common/editorService.js';
import type { TextResourceLanguageResolver } from '../../../../platform/language/common/textResourceLanguage.js';
import type { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import type { IWorkingCopy } from '../../../services/workingCopy/common/workingCopy.js';

import { EditorPanes, type IEditorPaneDescriptor, type IEditorPaneRegistry } from '../../editor.js';
import type { IBulkEditService } from '../../../../editor/browser/services/bulkEditService.js';
import type { ILanguageDiagnosticsService } from '../../../services/language/common/languageDiagnosticsService.js';
import { EditorGroupModel, parseSerializedEditorGroup, type ISerializedEditorGroups, type ISerializedEditorGroupModel, type ISerializedEditorGroupEntry, type IGroupModelChangeEvent } from '../../../common/editor/editorGroupModel.js';
import type { ResolvedEditor } from '../../../services/editor/common/editorResolverService.js';
import { ModalEditorPart, type ModalEditorPartOptions } from './modalEditorPart.js';
import { WorkbenchConfiguration, EditorCloseEmptyGroupsConfiguration } from '../../../common/configuration.js';
import { EditorPartMaximizedEditorGroupContext, EditorPartMultipleEditorGroupsContext, EditorPartSupportsGroupSplittingContext } from '../../../common/contextkeys.js';

export { EditorOpenSupersededError } from './editorGroupView.js';

/** Keep the CSS variable reference so theme changes recolor existing Grid boundaries without restyling the Grid. */
const EDITOR_GROUP_GRID_STYLES = { separatorBorder: 'var(--ash-editorGroup-border)' } as const;

// Matches the standard stroke token used by modernUI/browser/media/editorBorder.css.
const EDITOR_FRAME_BORDER_WIDTH = 1;
export const EDITOR_GROUP_MINIMUM_HEIGHT = 119;

const gridDirection = {
	[GroupDirection.UP]: Direction.Up,
	[GroupDirection.DOWN]: Direction.Down,
	[GroupDirection.LEFT]: Direction.Left,
	[GroupDirection.RIGHT]: Direction.Right,
};

export type EditorLayoutNode =
	| { type: 'leaf'; data: { groupId: number; }; size: number; visible?: boolean; maximized?: boolean; }
	| { type: 'branch'; data: EditorLayoutNode[]; size: number; visible?: boolean; };

export interface IEditorPartLayout {
	orientation: 0 | 1;
	width: number;
	height: number;
	root: Extract<EditorLayoutNode, { type: 'branch'; }>;
}

/** Read legacy trees only at the storage boundary, before creating any live groups. */
export function parseEditorPartLayout(value: unknown, groupIds: ReadonlySet<number>, legacyIds?: Map<string, number>): IEditorPartLayout {
	const seen = new Set<number>();
	const record = (candidate: unknown) => {
		if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new TypeError('Invalid Editor Grid layout node');
		return candidate as Record<string, unknown>;
	};
	const sizeOf = (size: unknown) => {
		if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) throw new TypeError('Invalid Editor Grid layout geometry');
		return size;
	};
	const source = record(value);
	const legacy = !('root' in source);
	const axis = (v: unknown) => legacy && v === 'vertical' ? 0 : legacy && v === 'horizontal' ? 1 : v;
	const orientation = legacy && source.type === 'leaf' ? 1 : axis(source.orientation);
	if (orientation !== 0 && orientation !== 1) throw new TypeError('Invalid Editor Grid orientation');
	let maximized = false;
	const visit = (candidate: unknown, direction: number, depth: number): EditorLayoutNode => {
		const node = record(candidate);
		const size = sizeOf(node.size);
		if (depth > 64 || (legacy && ![0, 1, 2, 'normal', 'low', 'high'].includes(node.priority as number)) ||
			(node.visible !== undefined && typeof node.visible !== 'boolean')) throw new TypeError('Invalid Editor Grid layout geometry');
		const visible = node.visible === false ? { visible: false } : {};
		if (node.type === 'leaf') {
			const id = record(node.data).groupId;
			const groupId = typeof id === 'string' ? legacyIds?.get(id) : id;
			if ((legacy && typeof node.visible !== 'boolean') || !isEditorGroupId(groupId) || !groupIds.has(groupId) || seen.has(groupId)) {
				throw new TypeError('Invalid Editor Grid group reference');
			}
			if ((node.maximized !== undefined && typeof node.maximized !== 'boolean') || (node.maximized && (maximized || node.visible === false))) throw new TypeError('Invalid maximized Editor Grid group');
			seen.add(groupId);
			if (node.maximized) maximized = true;
			return { type: 'leaf', data: { groupId }, size, ...visible, ...(node.maximized && { maximized: true }) };
		}
		const children = legacy ? node.children : node.data;
		if (node.type !== 'branch' || (legacy && axis(node.orientation) !== direction) || !Array.isArray(children) || !children.length) throw new TypeError('Invalid Editor Grid branch');
		return { type: 'branch', size, ...visible, data: children.map(child => visit(child, 1 - direction, depth + 1)) };
	};
	const tree = visit(legacy ? source : source.root, orientation, 0);
	if (!seen.size || seen.size !== groupIds.size) throw new TypeError('Editor Grid layout does not contain every group');
	if (!legacy) {
		if (tree.type !== 'branch') throw new TypeError('Invalid Editor Grid root');
		return { root: tree, orientation, width: sizeOf(source.width), height: sizeOf(source.height) };
	}
	// The old root stored the primary extent. A nested split can supply the missing cross extent.
	const data = tree.type === 'branch' ? tree.data : [tree];
	const cross = Math.max(1, ...data.map(child => child.type === 'branch' ? child.data.reduce((sum, item) => sum + item.size, 0) : 0));
	return { root: { type: 'branch', data, size: cross }, orientation, width: orientation ? tree.size : cross, height: orientation ? cross : tree.size };
}

/** Prune absent groups and remap retained identities without changing the axis of nested splits. */
export function projectLayout(layout: IEditorPartLayout, ids: ReadonlySet<number>, mapping?: ReadonlyMap<number, number>): IEditorPartLayout | undefined {
	const visit = (node: EditorLayoutNode): EditorLayoutNode[] => {
		if (node.type === 'leaf') {
			const id = node.data.groupId;
			return ids.has(id) ? [{ ...node, data: { groupId: mapping?.get(id) ?? id } }] : [];
		}
		const data = node.data.flatMap(visit);
		if (!data.length) return [];
		if (data.length === 1) {
			const child = data[0]!;
			if (child.type === 'leaf') return [{ ...child, size: node.size }];
			const sum = child.data.reduce((total, item) => total + item.size, 0);
			return child.data.map(item => ({ ...item, size: sum ? item.size * node.size / sum : node.size / child.data.length }));
		}
		return [{ ...node, data }];
	};
	const data = layout.root.data.flatMap(visit);
	if (!data.length) return undefined;
	if (data.length === 1 && data[0]!.type === 'branch') return { ...layout, orientation: layout.orientation ? 0 : 1, root: data[0]! };
	return { ...layout, root: { ...layout.root, data } };
}

/** Serializable editor groups, tabs, preview state, selection, and layout. */
export interface IEditorPartUIState extends ISerializedEditorGroups {
	/** Exact nested editor-group geometry. Absent in legacy linear working sets. */
	readonly layout?: IEditorPartLayout;
}

export type EditorPartStateTarget = IEditorPartUIState | 'empty';

/** Coordinates saved-tab loading with explicit opens during Workbench startup. */
export interface StartupEditorRestoration {
	readonly beforeEditors: (restoreTargetState?: StartupEditorViewState) => Promise<void>;
	readonly waitForOpen: () => Promise<void>;
	readonly hasOpened: () => boolean;
	readonly ownsResource: (resource: string) => boolean;
}

export type StartupEditorViewState = (pane: IEditorPane, input: IResourceEditorInput) => void;

export interface IEditorPartStateOptions extends IEditorWorkingSetOptions {
	/** Allocate fresh IDs when a snapshot can overlap live groups in another Part. */
	readonly allocateNewGroupIds?: boolean;
	/** Session restoration omits empty groups before creating their Grid views. */
	readonly excludeEmptyGroups?: boolean;
	/** Retained groups stay alive while the remaining groups restore their document working set. */
	readonly preserveGroups?: readonly number[];
	readonly startup?: StartupEditorRestoration;
}

/** Normalize persisted group identities and validate every document before a host mutates live groups. */
export function parseEditorPartState(value: IEditorPartUIState, lastGroupId: number): IEditorPartUIState {
	if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !value.id.trim()) {
		throw new TypeError('Invalid editor working set');
	}
	if (!isNonEmptyArray(value.groups) || !Number.isInteger(value.activeGroupIndex) || value.activeGroupIndex < 0 || value.activeGroupIndex >= value.groups.length) {
		throw new TypeError('Invalid editor working set groups');
	}
	value = migratePartGroupIds({ ...value, groups: value.groups.map(parseSerializedEditorGroup) }, lastGroupId);
	let sizeTotal = 0;
	const groupIds = new Set<GroupIdentifier>();
	for (const group of value.groups) {
		if (group.id !== undefined) {
			if (!isEditorGroupId(group.id) || groupIds.has(group.id)) throw new TypeError('Invalid editor working set group ID');
			groupIds.add(group.id);
		}
		sizeTotal += group.size;
	}
	if (value.layout !== undefined) {
		if (groupIds.size !== value.groups.length) throw new TypeError('Editor Grid layout requires an ID for every group');
		return { ...value, layout: parseEditorPartLayout(value.layout, groupIds) };
	}
	if (sizeTotal === 0) {
		// A snapshot of hidden groups can have no measurable area for the legacy split.
		const size = 1 / value.groups.length;
		return { ...value, groups: value.groups.map(group => ({ ...group, size })) };
	}
	return value;
}

/** Old snapshots name groups with strings. Resolve those names once before restoring live groups. */
function migratePartGroupIds(value: IEditorPartUIState, lastGroupId: number): IEditorPartUIState {
	if (!value.groups.some(group => group && typeof group.id === 'string')) return value;
	const ids = new Map<string, number>();
	let nextId = Math.max(lastGroupId, ...value.groups.map(group => isEditorGroupId(group?.id) ? group.id : 0));
	const groups = value.groups.map(group => {
		const id: unknown = group?.id;
		if (typeof id !== 'string') return group;
		if (!id.length || id.length > 128 || ids.has(id) || !Number.isSafeInteger(nextId + 1)) throw new TypeError('Invalid legacy editor group ID');
		ids.set(id, ++nextId);
		return { ...group, id: nextId };
	});
	const layout = value.layout && parseEditorPartLayout(value.layout, new Set(groups.map(group => group.id!)), ids);
	return { ...value, groups, layout };
}

export function isEditorGroupId(value: unknown): value is GroupIdentifier {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Editor-region operations available to Workbench contributions. */
export interface IEditorPart extends IEditorGroupScopeProvider, IEditorStateSource, IDisposable, IEditorGroupsView {
	readonly domNode: HTMLElement;
	setBoundarySashes?(sashes: IBoundarySashes): void;
	readonly onDidChangeEditors: Event<IEditorPartChangeEvent>;
	readonly groups: readonly IEditorGroupView[];
	getGroups(order?: GroupsOrder): readonly IEditorGroupView[];
	readonly activeGroup: IEditorGroupView;
	addGroup(location: IEditorGroup | GroupIdentifier, direction: GroupDirection): IEditorGroupView;
	isGroupVisible(id: GroupIdentifier): boolean;
	setGroupVisible(id: GroupIdentifier, visible: boolean): void;
	hasMaximizedGroup(): boolean;
	toggleMaximizeGroup(group?: IEditorGroup | GroupIdentifier): void;
	toggleActiveGroupLock(): boolean;
	readonly activeInput: IResourceEditorInput | undefined;
	readonly activePane: IEditorPane | undefined;
	readonly isModalEditorVisible: boolean;
	readonly canMoveModalEditorToEditorArea: boolean;
	/** The active modal editor first, followed by the pages it covers. */
	readonly modalEditors: readonly IResourceEditorInput[];
	readonly editorsMru: readonly IEditorInstanceIdentifier[];

	openEditor(input: IResourceEditorInput, options?: EditorOpenOptions, target?: EditorOpenTarget): Promise<IEditorPane>;
	activateEditor(input: IResourceEditorInput): IEditorPane;
	activateEditorIdentifier(identifier: IEditorInstanceIdentifier): IEditorPane | undefined;
	activateEditorMru(offset: number): IEditorPane | undefined;
	closeEditor(input: IResourceEditorInput): Promise<boolean>;
	/** Confirm and close the entire modal stack before its window releases any tabs. */
	closeModalEditors(): Promise<boolean>;
	closeEditorIdentifier(identifier: IEditorInstanceIdentifier): Promise<boolean>;
	confirmCloseAllEditors(options?: EditorCloseAllOptions, closingEditors?: readonly IEditorIdentifier[]): Promise<boolean>;
	closeAllEditors(options?: EditorCloseAllOptions, closingEditors?: readonly IEditorIdentifier[]): Promise<boolean>;
	moveActiveEditorTo(target: IEditorPart): Promise<boolean>;
	saveActiveEditor(): Promise<void>;
	setContent(content: Element): Promise<void>;
	splitActiveGroup(direction: Direction): Promise<void>;
	/** Copies the requested tabs beside their source group without activating a source tab. */
	splitEditors(groupId: GroupIdentifier, inputs: readonly IResourceEditorInput[], direction: Direction): Promise<void>;
	splitActiveGroupHorizontal(): Promise<void>;
	splitActiveGroupVertical(): Promise<void>;
	getEditorPaneChoices(input?: IResourceEditorInput, options?: { readonly includeExplicit?: boolean; }): readonly IEditorPaneDescriptor[];
	reopenActiveEditorWith(preferredEditorId: string, preserveFocus?: boolean): Promise<IEditorPane | undefined>;
	createState(id: string, excludedGroups?: readonly GroupIdentifier[]): IEditorPartUIState;
	applyState(workingSet: EditorPartStateTarget, options?: IEditorPartStateOptions): Promise<void>;
	layout(dimension: IDimension): void;
	focus(): void;
}

export interface EditorCloseAllOptions {
	readonly discards?: EditorCloseDiscards;
	readonly excludeSticky?: boolean;
	readonly reason?: 'close' | 'reset';
	readonly skipConfirmation?: boolean;
}

export const IEditorPart =
	createServiceIdentifier<IEditorPart>('editorPart');

/** Named collaborators used to construct the editor region. */
export interface IEditorPartOptions {
	readonly groupViewOptions?: IEditorGroupViewOptions;
	readonly preserveSplitWeights?: boolean;
	/** An embedded host may own the surrounding frame. */
	readonly floatingBorder?: boolean;
	readonly headerRowHeight?: IEditorGroupViewOptions['headerRowHeight'];
	readonly createEmptyState?: IEditorGroupViewOptions['createEmptyState'];
	/** Minimum height in CSS pixels of an EditorPane's content toolbar row. */
	readonly paneToolbarHeight?: IObservable<number>;
	/** Restricts which tabs can be transferred into an independently routed editor part. */
	readonly canDropEditor?: (input: IResourceEditorInput) => boolean;
	/** Transfer a host-owned tab across parts without transferring ownership of its pane. */
	readonly getExternalDragInput?: (input: IResourceEditorInput) => IResourceEditorInput | undefined;
	readonly handleEditorDrop?: (event: EditorTabDropEvent) => boolean;
	/** Whether interactive operations can split the editor into additional groups. */
	readonly supportsGroupSplitting?: boolean | ContextKeyExpression;
	/** Hosts modal editors outside an editor region that can be hidden independently. */
	readonly modalContainer?: HTMLElement;
	/** Waits for resource-owned save recovery before reading dirty state or releasing a pane. */
	readonly beforeCloseEditor?: (resource: URI, reason: EditorCloseReason) => Promise<boolean>;
	readonly prepareRestoredInput?: EditorGroupOptions['prepareRestoredInput'];
	/** Allows the owning window to reveal this Part before an interactive editor open. */
	readonly revealOnOpen?: () => void;
	/** Ash extension: reuse the editor host for single-content groups without changing ordinary multi-tab editors. */
	readonly editorLimit?: 1;
	readonly configurationService?: IConfigurationService;
	readonly contextKeyService?: IContextKeyService;
	readonly keybindingService?: IKeybindingService;
	readonly keyboardLayoutService?: IKeyboardLayoutService;
	readonly fileService?: IFileService;
	readonly textFileService?: ITextFileService;
	readonly languageResolver?: TextResourceLanguageResolver;
	readonly diffService?: IDiffService;
	readonly accessibilityService?: IAccessibilityService;
	readonly languageDiagnosticsService?: ILanguageDiagnosticsService;
	readonly workingCopyService?: IWorkingCopyService;
	readonly dialogService?: IDialogService;
	readonly fileDialogService?: IFileDialogService;
	readonly bulkEditService?: IBulkEditService;
	readonly registry?: IEditorPaneRegistry;
	readonly titleActions?: {
		readonly menuService: IMenuService;
		readonly contextMenuProvider: IContextMenuProvider;
	};
	readonly showBreadcrumbPicker?: (element: FileElement, openFile: (resource: URI) => Promise<void>) => void;
	readonly breadcrumbsService?: IBreadcrumbsService;
	readonly languageFeaturesService?: ILanguageFeaturesService;
	readonly showBreadcrumbSymbolPicker?: (symbols: readonly DocumentSymbol[], selected: DocumentSymbol, reveal: (range: Range) => void) => void;
	readonly saveAsResource?: (defaultName: string) => Promise<URI | undefined>;
	readonly replaceEditorResource?: (source: IEditorGroupView, input: IResourceEditorInput, replacement: IResourceEditorInput) => Promise<void>;
	readonly inputSerializers?: IEditorFactoryRegistry;
}

/** Owns EditorGroupView layout and delegates editor behavior to the active group. */
export class EditorPart extends Part implements IEditorPart {
	declare readonly _serviceBrand: undefined;
	private readonly editorChangeEmitter = this._register(new Emitter<IEditorPartChangeEvent>());
	readonly onDidChangeEditors: Event<IEditorPartChangeEvent> = this.editorChangeEmitter.event;
	readonly whenReady = Promise.resolve();
	readonly onDidChangeGroups = Event.map(this.onDidChangeEditors, () => undefined);
	readonly onDidAddGroup = editorGroupEvent(this.onDidChangeEditors, 'groupAdded', event => event.group);
	readonly onDidRemoveGroup = editorGroupEvent(this.onDidChangeEditors, 'groupRemoved', event => event.groupId);
	readonly onDidActivateGroup = editorGroupEvent(this.onDidChangeEditors, 'activeGroupChanged', () => this.activeGroup.getEditorState());
	readonly onDidChangeActiveGroup = editorGroupEvent(this.onDidChangeEditors, 'activeGroupChanged', () => this.activeGroup);
	readonly onDidChangeModalVisibility: Event<boolean>;
	private boundarySashes: IBoundarySashes = {};
	private readonly gridSlot = this._register(new MutableDisposable<SerializableGrid<EditorGroupGridView>>());
	private readonly gridChanges = this._register(new MutableDisposable<IDisposable>());
	private readonly layoutEmitter = this._register(new PauseableEmitter<Dimension>({ merge: events => events.at(-1)! }));
	public readonly onDidLayout = this.layoutEmitter.event;
	private readonly groupHosts = this._register(new DisposableMap<GroupIdentifier, EditorGroupHost>());
	private readonly modalEditor: ModalEditorPart;
	private closingModal: Promise<boolean> | undefined;
	private movingModalEditor = false;
	private readonly groupOptions: Omit<EditorGroupOptions, 'onDidActivate' | 'dragAndDrop'>;
	private get supportsGroupSplitting(): boolean {
		const rule = this.options.supportsGroupSplitting;
		return typeof rule === 'object' ? this.options.contextKeyService?.contextMatchesRules(rule) === true : rule ?? true;
	}
	private readonly _groups: EditorGroupHost[] = [];
	private _activeGroup: EditorGroupView;
	private readonly tabDragAndDrop: EditorTabDragAndDropController;
	private dimension = Dimension.Zero;
	private contentInsets = NO_GRID_EDGE_INSETS;
	private contentInsetsGroup: IEditorGroupView | undefined;
	private editorContentVisible = true;
	private hiddenContentGroup: IEditorGroupView | undefined;
	private readonly saveAsResource: ((defaultName: string) => Promise<URI | undefined>) | undefined;
	private readonly replaceEditorResource: ((source: IEditorGroupView, input: IResourceEditorInput, replacement: IResourceEditorInput) => Promise<void>) | undefined;
	private readonly inputSerializers: IEditorFactoryRegistry;
	private readonly dialogService: IDialogService | undefined;
	private readonly fileDialogService: IFileDialogService | undefined;
	private readonly beforeCloseEditor: IEditorPartOptions['beforeCloseEditor'];
	private readonly canDropEditor: IEditorPartOptions['canDropEditor'];
	private readonly editorsObserver: EditorsObserver;
	private readonly openingIdentities = new Map<string | GroupIdentifier, AbortController>();
	private readonly dragOverlays = this._register(new DisposableStore());
	private splitPreview: EditorSplitPreviewProvider | undefined;

	// Group removal can trigger a synchronous workbench layout while a working set replaces the grid.
	override get minimumWidth(): number { return Math.max(120, this.gridSlot.value?.minimumWidth ?? 0); }
	override get minimumHeight(): number { return EDITOR_GROUP_MINIMUM_HEIGHT; }

	constructor(
		container: HTMLElement,
		private readonly options: IEditorPartOptions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IUriIdentityService private readonly uriIdentity: IUriIdentityService,
	) {
		super(container, 'editor', themeService, storageService, {
			borderWidth: () => this.getFloatingBorderWidth() * 2,
		});
		const ownerDocument = container.ownerDocument;
		this._register(toDisposable(() => {
			for (const controller of this.openingIdentities.values()) controller.abort();
			this.openingIdentities.clear();
		}));
		this.beforeCloseEditor = options.beforeCloseEditor;
		this.canDropEditor = options.canDropEditor;
		this.titleDomNode.remove();
		this.domNode.setAttribute('aria-label', localize({ bundle: 'ash.regions', key: 'editor' }, 'Editor'));
		this.groupOptions = {
			headerRowHeight: options.headerRowHeight,
			createEmptyState: options.createEmptyState,
			editorLimit: options.editorLimit,
			registry: options.registry ?? EditorPanes,
			resolveOpenError: (error, input, openOptions, open) => this.resolveEditorOpenError(error, input, openOptions, open),
			onWillOpenEditor: (input, openOptions) => {
				const confirmation = this.confirmLargeFileOpen(input);
				if (!options.revealOnOpen || openOptions.restoring || openOptions.inactive) return confirmation;
				if (confirmation) return confirmation.then(options.revealOnOpen);
				options.revealOnOpen();
				return undefined;
			},
			onOpenError: (error, input, openOptions) => this.showEditorOpenErrorDialog(error, input, openOptions),
			prepareRestoredInput: options.prepareRestoredInput,
			configurationService: options.configurationService,
			contextKeyService: options.contextKeyService ? this._register(options.contextKeyService.createScoped(this.domNode)) : undefined,
			keybindingService: options.keybindingService,
			keyboardLayoutService: options.keyboardLayoutService,
			fileService: options.fileService,
			textFileService: options.textFileService,
			languageResolver: options.languageResolver,
			diffService: options.diffService,
			accessibilityService: options.accessibilityService,
			languageDiagnosticsService: options.languageDiagnosticsService,
			workingCopyService: options.workingCopyService,
			onWillCloseEditor: (...args) => this.confirmEditorClose(...args),
			onOpenLocation: location => this.openEditor({ resource: location.uri }, { selection: Range.lift(location.targetSelectionRange ?? location.range), selectionSource: TextEditorSelectionSource.JUMP }).then(() => undefined),
			onApplyWorkspaceEdit: options.bulkEditService ? (edit, bulkOptions) => options.bulkEditService!.apply(edit, bulkOptions).then(result => result.isApplied) : undefined,
			titleActions: options.titleActions,
			showBreadcrumbPicker: options.showBreadcrumbPicker,
			breadcrumbsService: options.breadcrumbsService,
			languageFeaturesService: options.languageFeaturesService,
			showBreadcrumbSymbolPicker: options.showBreadcrumbSymbolPicker,
			...(options.saveAsResource ? {
				onSave: (group: IEditorGroupView, input: IResourceEditorInput, pane: IEditorPane) => this.saveEditor(group, input, pane),
			} : {}),
		};
		this.saveAsResource = options.saveAsResource;
		this.replaceEditorResource = options.replaceEditorResource;
		if (this.saveAsResource && !this.replaceEditorResource) throw new Error('Editor Save As requires editor-wide replacement');
		this.inputSerializers = options.inputSerializers ?? editorFactoryRegistry;
		this.dialogService = options.dialogService;
		this.fileDialogService = options.fileDialogService;
		this.tabDragAndDrop = new EditorTabDragAndDropController(event => this.dropEditor(event), () => this.dragOverlays.clear(),
			inputs => this.acceptsEditors(inputs), group => this.getGroup(group.id) === group, options.getExternalDragInput);
		this._register(editorTabPointerDrag.onDidStart(lifetime => {
			// The source already exposed its panes. Native views in other parts and
			// auxiliary windows also need hit surfaces while capture stays at the source.
			const source = this.tabDragAndDrop.source;
			if (this._groups.some(host => host.group === source) || !this.tabDragAndDrop.canReceive()) return;
			this.showDragOverlays();
			lifetime.add(toDisposable(() => this.dragOverlays.clear()));
		}));
		const initial = this.createGroup();
		this._groups.push(initial);
		this._activeGroup = initial.group;
		this.gridSlot.value = new SerializableGrid(initial.view, { styles: EDITOR_GROUP_GRID_STYLES, preserveSplitWeights: this.options.preserveSplitWeights });
		this.observeGrid();
		this._register(instantiationService.createInstance(EditorDropTarget,
			this.contentDomNode,
			(target: Node) => this._groups.find(host => host.group.domNode.contains(target))?.group,
			this.tabDragAndDrop,
			() => this.supportsGroupSplitting,
			((group, direction, operation) => this.splitPreview?.(group, direction, operation)) satisfies EditorSplitPreviewProvider,
		));
		if (typeof options.supportsGroupSplitting === 'object' && options.contextKeyService) {
			const keys = options.supportsGroupSplitting.keys();
			this._register(options.contextKeyService.onDidChangeContext(event => {
				if (event.affectsSome(keys)) { this.updateGroupContext(); }
			}));
		}
		this.modalEditor = this._register(instantiationService.createInstance(ModalEditorPart, {
			container: options.modalContainer ?? container,
			resolveEditor: (input, options, prepared) => this._activeGroup.resolveEditor(input, options, prepared),
			resolveOpenError: this.groupOptions.resolveOpenError,
			onWillOpenEditor: this.groupOptions.onWillOpenEditor,
			onOpenError: this.groupOptions.onOpenError,
			paneCreationOptions: {
				instantiationService,
				configurationService: options.configurationService,
				contextKeyService: options.contextKeyService,
				keybindingService: options.keybindingService,
				keyboardLayoutService: options.keyboardLayoutService,
				fileService: options.fileService,
				textFileService: options.textFileService,
				languageResolver: options.languageResolver,
				diffService: options.diffService,
				accessibilityService: options.accessibilityService,
				languageDiagnosticsService: options.languageDiagnosticsService,
				workingCopyService: options.workingCopyService,
				onOpenLocation: location => this.openEditor({ resource: location.uri }, { selection: Range.lift(location.targetSelectionRange ?? location.range), selectionSource: TextEditorSelectionSource.JUMP }).then(() => undefined),
				onApplyWorkspaceEdit: options.bulkEditService ? (edit, bulkOptions) => options.bulkEditService!.apply(edit, bulkOptions).then(result => result.isApplied) : undefined,
				...(options.titleActions ? {
					actionServices: {
						menuService: options.titleActions.menuService,
						contextMenuProvider: options.titleActions.contextMenuProvider,
						contextKeyService: options.contextKeyService,
					},
				} : {}),
			},
		} satisfies ModalEditorPartOptions));
		this._register(autorun(reader => {
			const height = `${options.paneToolbarHeight?.read(reader) ?? WorkbenchWindowBarHeight}px`;
			this.domNode.style.setProperty('--ash-editor-toolbar-height', height);
			this.modalEditor.domNode.style.setProperty('--ash-editor-toolbar-height', height);
		}));
		this.onDidChangeModalVisibility = this.modalEditor.onDidChangeVisibility;
		this.editorsObserver = this._register(new EditorsObserver(this));
		this._register(this.modalEditor.onDidRequestClose(input => {
			void this.closeEditor(input).catch(reportEditorCloseError);
		}));
	}

	/** Builds another editor region with this host's document and editor capabilities. */
	createEditorPart(container: HTMLElement, options: IEditorPartOptions): EditorPart {
		return this.instantiationService.createInstance(EditorPart, container, { ...this.options, ...options });
	}

	get groups(): readonly IEditorGroupView[] {
		return this._groups.map(({ group }) => group);
	}

	get activeGroup(): IEditorGroupView {
		return this._activeGroup;
	}

	get count(): number { return this._groups.length; }

	getGroups(order = GroupsOrder.CREATION_TIME): readonly IEditorGroupView[] {
		if (order === GroupsOrder.CREATION_TIME) return Array.from(this.groupHosts, ([, host]) => host.group);
		const groups: IEditorGroupView[] = [];
		const visit = (node: GridNode<EditorGroupGridView>) => {
			if (isGridBranchNode(node)) node.children.forEach(visit);
			else groups.push(node.view.group);
		};
		visit(this.editorGrid.getViews());
		return groups;
	}

	getGroup(id: GroupIdentifier): IEditorGroupView | undefined {
		return this.groupHosts.get(id)?.group;
	}

	public addGroup(location: IEditorGroup | GroupIdentifier, direction: GroupDirection): IEditorGroupView {
		const source = this.groupHosts.get(typeof location === 'number' ? location : location.id)!.group;
		return this.supportsGroupSplitting ? this.insertGroup(source, gridDirection[direction]).group : source;
	}

	public activateGroup(group: IEditorGroup | GroupIdentifier): IEditorGroupView {
		const id = typeof group === 'number' ? group : group.id;
		const host = this.groupHosts.get(id);
		if (!host) throw new RangeError(`Editor group is not open: ${id}`);
		this.setActiveGroup(host.group);
		return host.group;
	}

	public getSize(group: IEditorGroupView | GroupIdentifier): IDimension {
		const host = this.groupHosts.get(typeof group === 'number' ? group : group.id)!;
		return host.view.contentSize(this.editorGrid.getViewSize(host.view));
	}

	public setSize(group: IEditorGroupView | GroupIdentifier, size: IDimension): void {
		const host = this.groupHosts.get(typeof group === 'number' ? group : group.id)!;
		const inset = this.getGroupInsets(host.group) * 2;
		this.editorGrid.resizeView(host.view, new Dimension(size.width + inset, size.height + inset));
	}

	/** Ash extension: expose the same Grid state used by working sets without serializing editor inputs. */
	public serializeLayout(): IEditorPartLayout {
		return this.editorGrid.serialize() as IEditorPartLayout;
	}

	/** Rebind saved group identities while retaining the live panes and their focus. Missing groups are pruned. */
	public restoreLayout(layout: IEditorPartLayout, groupMapping: ReadonlyMap<GroupIdentifier, GroupIdentifier>): void {
		const rebound = projectLayout(layout, new Set(groupMapping.keys()), groupMapping);
		if (!rebound) return;
		const mapped = new Set(groupMapping.values());
		if (mapped.size !== groupMapping.size || [...mapped].some(id => !this.groupHosts.has(id))) throw new TypeError('Invalid Editor Grid group mapping');
		const missing = this._groups.filter(host => !mapped.has(host.group.id));
		const extra: EditorLayoutNode[] = missing.map(host => ({ type: 'leaf', data: { groupId: host.group.id }, size: this.editorGrid.getViewSize(host.view).width, visible: this.isGroupVisible(host.group.id) }));
		const combined = extra.length ? horizontalLayout([...columns(rebound), ...extra], this.dimension) : rebound;
		this.changeGrid(() => {
			this.gridSlot.clear();
			this.gridSlot.value = SerializableGrid.deserialize<EditorGroupGridView>(combined, {
				fromJSON: data => {
					const savedId = editorGroupIdFromGridData(data);
					return this.groupHosts.get(savedId)!.view;
				},
			}, { styles: EDITOR_GROUP_GRID_STYLES, preserveSplitWeights: this.options.preserveSplitWeights });
			this.observeGrid();
			this.layoutEditorContent();
			this.notifyConstraintsChanged();
		});
	}

	public moveGroup(group: IEditorGroupView | GroupIdentifier, location: IEditorGroupView | GroupIdentifier, direction: GroupDirection): IEditorGroupView {
		const source = this.groupHosts.get(typeof group === 'number' ? group : group.id)!;
		const target = this.groupHosts.get(typeof location === 'number' ? location : location.id)!;
		if (!this.supportsGroupSplitting || source === target) return source.group;
		this.changeGrid(() => {
			this.editorGrid.moveView(source.view, Sizing.Auto, target.view, gridDirection[direction]);
			this._groups.splice(this._groups.indexOf(source), 1);
			this._groups.splice(this._groups.indexOf(target) + (direction === GroupDirection.LEFT || direction === GroupDirection.UP ? 0 : 1), 0, source);
			this.layoutEditorContent();
		});
		return source.group;
	}

	/** Checks for open editors and in-flight opens before a layout owner releases a group. */
	public isGroupEmpty(id: GroupIdentifier): boolean {
		const group = this.groupHosts.get(id)?.group;
		return !!group && group.inputs.length === 0 && !group.isOpening && !this.openingIdentities.has(id);
	}

	public async removeGroup(group: IEditorGroup | GroupIdentifier): Promise<boolean> {
		const host = this.groupHosts.get(typeof group === 'number' ? group : group.id);
		if (!host || this._groups.length === 1) return true;
		// Layout-only owners can replace this group synchronously in the same turn.
		if (!this.beforeCloseEditor && host.group.editors.every(({ editor, isDirty }) => !isDirty && !editor.closeHandler
			&& !host.group.getEditorPane(editor)?.confirmClose)) {
			this.removeGroupHost(host);
			return true;
		}
		const discards = new EditorCloseDiscards();
		const closingEditors = host.group.inputs.map(editor => ({ editor, groupId: host.group.id }));
		for (const { editor: input } of closingEditors) {
			if (!await host.group.confirmCloseEditor(input, [host.group.id], closingEditors, discards)) return false;
		}
		for (const { editor: input } of closingEditors) {
			if (!await host.group.closeEditor(input, { skipConfirmation: true, discards })) return false;
		}
		if (this.groupHosts.get(host.group.id) !== host) return true;
		if (host.group.inputs.length) return false;
		this.removeGroupHost(host);
		return true;
	}

	public findGroup(scope: IFindGroupScope, source: IEditorGroup = this._activeGroup): IEditorGroup | undefined {
		const host = this.groupHosts.get(source.id)!;
		if (scope.direction !== undefined) {
			const neighbor = this.editorGrid.getNeighborViews(host.view, gridDirection[scope.direction])[0];
			return neighbor && this._groups.find(candidate => candidate.view === neighbor)!.group;
		}
		const visible = this._groups.filter(candidate => this.editorGrid.isViewVisible(candidate.view));
		const index = visible.indexOf(host);
		switch (scope.location) {
			case GroupLocation.FIRST: return visible[0]?.group;
			case GroupLocation.LAST: return visible.at(-1)?.group;
			case GroupLocation.NEXT: return visible[index + 1]?.group;
			case GroupLocation.PREVIOUS: return visible[index - 1]?.group;
		}
		return undefined;
	}

	public isGroupVisible(id: GroupIdentifier): boolean {
		// A window can still publish editor changes while its group hosts are being disposed.
		const host = this.groupHosts.get(id);
		return !!host && !!this.gridSlot.value?.isViewVisible(host.view);
	}

	public setGroupVisible(id: GroupIdentifier, visible: boolean): void {
		const host = this.groupHosts.get(id)!;
		if (this.hasMaximizedGroup() && visible !== this.editorGrid.isViewMaximized(host.view)) this.restoreMaximizedGroup();
		if (this.editorGrid.isViewVisible(host.view) === visible) return;
		host.group.setEditorContentVisible(visible);
		this.editorGrid.setViewVisible(host.view, visible);
		this.layoutEditorContent();
		this.notifyConstraintsChanged();
		this.editorChangeEmitter.fire({ kind: 'groupVisibilityChanged', groupId: id, visible });
	}

	hasMaximizedGroup(): boolean { return this.gridSlot.value?.hasMaximizedView() ?? false; }

	toggleMaximizeGroup(group: IEditorGroup | GroupIdentifier = this.activeGroup): void {
		if (!this.supportsGroupSplitting) return;
		const id = typeof group === 'number' ? group : group.id;
		const host = this.groupHosts.get(id);
		if (!host) return;
		if (this.editorGrid.isViewMaximized(host.view)) this.restoreMaximizedGroup();
		else if (this._groups.length > 1) this.editorGrid.maximizeView(host.view);
		this.setActiveGroup(host.group);
		host.group.focus();
	}

	private restoreMaximizedGroup(): void {
		this.gridSlot.value?.exitMaximizedView();
	}

	private get editorGrid(): SerializableGrid<EditorGroupGridView> {
		const grid = this.gridSlot.value;
		if (!grid) throw new Error('Editor Grid is unavailable');
		return grid;
	}

	get activeInput(): IResourceEditorInput | undefined {
		if (this.modalEditor.isVisible) return this.modalEditor.activeInput;
		return this._activeGroup.activeInput;
	}

	get activePane(): IEditorPane | undefined {
		if (this.modalEditor.isVisible) return this.modalEditor.activePane;
		return this._activeGroup.activePane;
	}

	get isModalEditorVisible(): boolean {
		return this.modalEditor.isVisible;
	}

	get canMoveModalEditorToEditorArea(): boolean {
		return this.modalEditor.canMoveToEditorArea;
	}

	get modalEditors(): readonly IResourceEditorInput[] {
		return this.modalEditor.editors.map(entry => entry.input);
	}

	get editorsMru(): readonly IEditorInstanceIdentifier[] {
		return this.editorsObserver.editors;
	}

	getEditorState(): IEditorPartState {
		return Object.freeze({
			groups: Object.freeze(this._groups.map(({ group }) => group.getEditorState())),
			activeGroupId: this._activeGroup.id,
			activeEditor: this._activeGroup.activeEditor,
			isModalEditorVisible: this.modalEditor.isVisible,
		});
	}

	async openEditor(input: IResourceEditorInput, options: EditorOpenOptions = {}, target?: EditorOpenTarget): Promise<IEditorPane> {
		if (!this.supportsGroupSplitting && target === 'sideGroup') target = 'activeGroup';
		const sideGroup = target === 'sideGroup' ? findSideGroup(this, this.sideGroupScope, candidate => this.isSameEditor(candidate, input)) : undefined;
		const destination = typeof target === 'object' ? target.groupId : target === 'modalGroup' ? 'modalGroup' : target === 'sideGroup' ? sideGroup?.id ?? `sideGroup:${this._activeGroup.id}` : this._activeGroup.id;
		const controller = new AbortController();
		this.openingIdentities.get(destination)?.abort();
		this.openingIdentities.set(destination, controller);
		using openingLifetime = toDisposable(() => {
			if (this.openingIdentities.get(destination) !== controller) { return; }
			this.openingIdentities.delete(destination);
			const group = this._groups.find(host => host.group.id === destination)?.group;
			if (group) { queueMicrotask(() => this.removeEmptyGroup(group)); }
		});
		try {
			const identity = this.uriIdentity.resolveCanonicalUri(input.resource, controller.signal);
			if (!(identity instanceof URI)) await identity;
			if (controller.signal.aborted) throw new EditorOpenSupersededError(input);
		} catch (error) {
			if (controller.signal.aborted) throw new EditorOpenSupersededError(input);
			throw error;
		}
		this.assertNotDisposed();
		const resolution = this._activeGroup.resolveEditor(input, options);
		const prepared = resolution instanceof Promise ? await resolution : resolution;
		const routedInput = prepared.input;
		if (controller.signal.aborted) throw new EditorOpenSupersededError(input);
		if (target === 'modalGroup') {
			const modals = this.modalEditors;
			const existing = modals.findIndex(item => this.isSameEditor(item, routedInput));
			// Reveal a covered page, or replace just the current preview above it.
			let closing: IResourceEditorInput | undefined;
			if (existing > 0) closing = modals[existing - 1];
			else if (existing < 0 && !this.modalEditor.retainOnOpen) closing = modals[0];
			if (closing && !await this.closeEditor(closing)) throw new CancellationError('Opening the modal editor was cancelled');
			if (controller.signal.aborted) throw new EditorOpenSupersededError(input);
			const pane = await this.modalEditor.openEditor(input, options, prepared);
			this.editorChangeEmitter.fire(Object.freeze({ kind: 'modalEditorChanged', visible: true }));
			return pane;
		}
		if (!await this.closeModalEditors()) throw new CancellationError('Opening the editor was cancelled');
		const source = this._activeGroup;
		const selected = findGroupInPart(this, routedInput, options, target, this.sideGroupScope, candidate => this.isSameEditor(candidate, routedInput));
		const created = !selected && this.supportsGroupSplitting ? this.insertGroup(source, gridDirection[this.sideBySideDirection]) : undefined;
		const group = selected ? this.groupHosts.get(selected.id)!.group : created?.group ?? source;
		try {
			const pane = await group.openEditor(input, options, undefined, prepared);
			if (group !== source && !options.preserveFocus && !options.inactive) this.setActiveGroup(group);
			return pane;
		} catch (error) {
			if (created && this.isGroupEmpty(group.id) && this.count > 1) this.removeGroupHost(created);
			throw error;
		}
	}

	private isSameEditor(left: IResourceEditorInput, right: IResourceEditorInput): boolean {
		if (left instanceof EditorInput) return left.matches(right, this.uriIdentity.extUri);
		if (right instanceof EditorInput) return right.matches(left, this.uriIdentity.extUri);
		return left.editorId === right.editorId && this.uriIdentity.extUri.isEqual(left.resource, right.resource);
	}

	private resolveEditorOpenError(error: unknown, input: IResourceEditorInput, options: EditorOpenOptions, open: (options: EditorOpenOptions) => Promise<IEditorPane>): unknown {
		console.error('Could not open editor', error);
		let displayError = error;
		if (error instanceof TextFileBinaryError) {
			const editorId = this.groupOptions.configurationService?.getValue<string>(DefaultBinaryEditorConfiguration) || 'ash.editor.binary';
			const binaryEditor = this._activeGroup.getEditorChoices(input, { includeExplicit: true }).find(candidate => candidate.id === editorId);
			const actions: IAction[] = binaryEditor ? [{
				id: 'workbench.editor.openAsBinary',
				label: localize('workbench.editorOpenAsBinary', 'Open as Binary'),
				tooltip: '',
				enabled: true,
				run: () => open({ ...options, preferredEditorId: binaryEditor.id }),
			}] : [];
			displayError = createEditorOpenError(localize('workbench.editorOpenBinaryMessage', 'This file cannot be displayed as text because it is binary or uses an unsupported text encoding.'), actions, {
				forceMessage: true,
				forceSeverity: Severity.Warning,
			});
		} else if (error instanceof FileNotFoundError) {
			const files = this.groupOptions.fileService;
			const actions: IAction[] = files && input.readOnly !== true ? [{
				id: 'workbench.editor.createMissingFile',
				label: localize('workbench.editorOpenCreateFile', 'Create file'),
				tooltip: '',
				enabled: true,
				run: async () => {
					await files.createFile(input.resource, 'error');
					await open({ ...options, pinned: true });
				},
			}] : [];
			displayError = createEditorOpenError(localize('workbench.editorOpenNotFound', 'The file could not be opened because it was not found.'), actions, { forceMessage: true, allowDialog: true });
		} else if (error instanceof TextFileTooLargeError) {
			displayError = createEditorOpenError(localize('workbench.editorOpenTooLarge', 'This file is too large to open as text ({0} MiB).', (error.sizeBytes / 1024 / 1024).toFixed(1)), [], { forceMessage: true, forceSeverity: Severity.Warning });
		}
		return displayError;
	}

	private async showEditorOpenErrorDialog(error: unknown, input: IResourceEditorInput, options: EditorOpenOptions): Promise<void> {
		if (options.source !== EditorOpenSource.USER || !this.dialogService) return;
		if (this.groupOptions.configurationService?.getValue<boolean>(EditorOpenErrorDialogConfiguration) === false) return;
		const openError = isEditorOpenError(error) ? error : undefined;
		if (openError && !openError.allowDialog) return;
		const title = localize('workbench.editorOpenFailure', 'Unable to open {0}', input.label || basename(input.resource));
		const severity = openError?.forceSeverity === Severity.Warning ? DialogSeverity.Warning
			: openError?.forceSeverity === Severity.Info ? DialogSeverity.Info : DialogSeverity.Error;
		const actions = openError?.actions.filter(action => action.enabled) ?? [];
		if (!actions.length) {
			switch (severity) {
				case DialogSeverity.Info: return this.dialogService.info(title, openError?.message);
				case DialogSeverity.Warning: return this.dialogService.warn(title, openError?.message);
				case DialogSeverity.Error: return this.dialogService.error(title, openError?.message);
			}
		}
		const { result } = await this.dialogService.prompt({
			title,
			message: openError?.forceMessage ? openError.message : title,
			detail: openError && !openError.forceMessage ? openError.message : undefined,
			severity,
			buttons: actions.map(action => ({ label: action.label, run: () => action })),
			cancelButton: localize('workbench.editorOpenDismiss', 'Dismiss'),
		});
		if (result) {
			try {
				await result.run();
			} catch (actionError) {
				await this.dialogService.error(actionError instanceof Error ? actionError.message : String(actionError));
			}
		}
	}

	private confirmLargeFileOpen(input: IResourceEditorInput): Promise<void> | undefined {
		const fileService = this.groupOptions.fileService;
		const configuration = this.groupOptions.configurationService;
		const dialogService = this.dialogService;
		if (!fileService || !configuration || !dialogService || input.resource.scheme !== 'file' || this._groups.some(({ group }) => group.inputs.some(open => this.isSameEditor(open, input)))) return undefined;
		const thresholdMiB = configuration.getValue<number>(EditorLargeFileConfirmationConfiguration);
		return fileService.stat(input.resource).then(async stat => {
			if (stat.sizeBytes < thresholdMiB * 1024 * 1024) return;
			const confirmed = await dialogService.confirm({
				title: 'Open Large File',
				message: `Open ${input.label ?? (basename(input.resource) || input.resource.path)}?`,
				detail: `This file is ${(stat.sizeBytes / 1024 / 1024).toFixed(1)} MiB. Opening it may take time and use substantial memory.`,
				primaryButton: 'Open File',
				cancelButton: 'Cancel',
			});
			if (!confirmed.confirmed) throw new CancellationError('Opening the large file was cancelled');
		});
	}

	toggleActiveGroupLock(): boolean {
		const locked = !this._activeGroup.isLocked;
		this._activeGroup.setLocked(locked);
		return locked;
	}

	activateEditor(input: IResourceEditorInput): IEditorPane {
		if (this.modalEditor.activeInput && this.uriIdentity.extUri.isEqual(this.modalEditor.activeInput.resource, input.resource)) {
			this.modalEditor.focus();
			return this.modalEditor.activePane!;
		}
		return this._activeGroup.activateEditor(input);
	}

	activateEditorIdentifier(identifier: IEditorInstanceIdentifier): IEditorPane | undefined {
		const host = this._groups.find(candidate => candidate.group.id === identifier.groupId);
		const editor = host?.group.getEditorIdentifier(identifier.instanceId)?.editor;
		if (!host || !editor) return undefined;
		this.setActiveGroup(host.group);
		return host.group.activateEditor(editor);
	}

	activateEditorMru(offset: number): IEditorPane | undefined {
		if (!Number.isInteger(offset) || offset === 0) throw new TypeError('Editor MRU offset must be a non-zero integer');
		const editors = this.editorsMru;
		if (editors.length === 0) return undefined;
		const index = rot(offset, editors.length);
		return this.activateEditorIdentifier(editors[index]!);
	}

	async closeEditor(input: IResourceEditorInput): Promise<boolean> {
		const modals = this.modalEditor.editors;
		const index = modals.findIndex(entry => this.isSameEditor(entry.input, input));
		if (index < 0) return this._activeGroup.closeEditor(input);
		if (this.closingModal) {
			if (!await this.closingModal) return false;
			// A window close can also cover pages underneath the pending dismissal.
			return !this.modalEditor.editors.some(entry => entry.pane === modals[index]!.pane) || this.closeEditor(input);
		}
		const closing = this.confirmAndCloseModals(modals.slice(0, index + 1));
		this.closingModal = closing;
		try { return await closing; }
		finally { this.closingModal = undefined; }
	}

	private async confirmAndCloseModals(entries: ModalEditorPart['editors']): Promise<boolean> {
		const closing = entries.map(entry => ({ editor: entry.input, groupId: -1 }));
		const discards = new EditorCloseDiscards();
		for (const { input, pane } of entries) {
			if (!await this.confirmEditorClose(undefined, input, pane, undefined, closing, discards)) return false;
		}
		return entries.every(({ input, pane }) => this.closeModalEditor(input, pane, discards, true));
	}

	private closeModalEditor(input: IResourceEditorInput, pane: IEditorPane, discards: EditorCloseDiscards, recordHistory: boolean): boolean {
		if (this.modalEditor.activePane !== pane || !this.modalEditor.closeEditor(input, true, discards)) return false;
		this.editorChangeEmitter.fire(Object.freeze({
			kind: 'modalEditorChanged', visible: this.modalEditor.isVisible,
			closedEditor: recordHistory && pane.showEditorTab !== false ? { input, paneId: pane.id } : undefined,
		}));
		return true;
	}

	async closeEditorIdentifier(identifier: IEditorInstanceIdentifier): Promise<boolean> {
		const host = this._groups.find(candidate => candidate.group.id === identifier.groupId);
		const editor = host?.group.getEditorIdentifier(identifier.instanceId)?.editor;
		return host && editor ? host.group.closeEditor(editor) : false;
	}

	async closeAllEditors(options: EditorCloseAllOptions = {}, closingEditors?: readonly IEditorIdentifier[]): Promise<boolean> {
		const modals = this.modalEditor.editors;
		const inputsByGroup = this._groups.map(({ group }) => ({
			group,
			inputs: [...group.inputs].filter(input => closingEditors
				? closingEditors.some(candidate => candidate.groupId === group.id && candidate.editor === input)
				: !options.excludeSticky || !group.isSticky(input)),
		}));
		closingEditors ??= [
			...modals.map(({ input }) => ({ editor: input, groupId: -1 })),
			...inputsByGroup.flatMap(({ group, inputs }) => inputs.map(editor => ({ editor, groupId: group.id }))),
		];
		const discards = options.discards ?? new EditorCloseDiscards();
		if (!options.skipConfirmation && !await this.confirmCloseAllEditors({ ...options, discards }, closingEditors)) return false;
		for (const { input, pane } of modals) {
			if (closingEditors.some(candidate => candidate.groupId === -1 && candidate.editor === input)
				&& !this.closeModalEditor(input, pane, discards, (options.reason ?? 'close') === 'close')) return false;
		}
		for (const { group, inputs } of inputsByGroup) {
			for (const input of inputs) {
				await group.closeEditor(input, { skipConfirmation: true, reason: options.reason ?? 'close', discards });
			}
			if ((options.reason ?? 'close') === 'close') this.removeEmptyGroup(group);
		}
		return true;
	}

	async confirmCloseAllEditors(options: EditorCloseAllOptions = {}, closingEditors?: readonly IEditorIdentifier[]): Promise<boolean> {
		const modals = this.modalEditor.editors;
		const inputsByGroup = this._groups.map(({ group }) => ({ group, inputs: [...group.inputs] }));
		const closingGroups = inputsByGroup.map(({ group }) => group.id);
		closingEditors ??= [
			...modals.map(({ input }) => ({ editor: input, groupId: -1 })),
			...inputsByGroup.flatMap(({ group, inputs }) => inputs.filter(input => !options.excludeSticky || !group.isSticky(input)).map(editor => ({ editor, groupId: group.id }))),
		];
		for (const { input, pane } of modals) {
			if (closingEditors.some(candidate => candidate.groupId === -1 && candidate.editor === input)
				&& !await this.confirmEditorClose(undefined, input, pane, closingGroups, closingEditors, options.discards, options.reason)) return false;
		}
		for (const { group, inputs } of inputsByGroup) {
			for (const input of inputs) {
				if (!closingEditors.some(candidate => candidate.groupId === group.id && candidate.editor === input)) { continue; }
				// A retained sticky view still owns the document even when its other views close.
				let confirmingGroups = closingGroups;
				if (options.excludeSticky) {
					const retainedGroups = inputsByGroup.filter(candidate => candidate.group.editors.some(({ editor, isSticky, canRevert }) =>
						isSticky && canRevert && this.uriIdentity.extUri.isEqual(editor.resource, input.resource),
					)).map(candidate => candidate.group.id);
					confirmingGroups = closingGroups.filter(id => !retainedGroups.includes(id));
				}
				if (!await group.confirmCloseEditor(input, confirmingGroups, closingEditors, options.discards, options.reason)) { return false; }
			}
		}
		return true;
	}

	async moveActiveEditorTo(target: IEditorPart): Promise<boolean> {
		const input = this._activeGroup.activeInput;
		if (!input || target === this) return false;
		await this._activeGroup.moveEditorTo(input, target.activeGroup, target.activeGroup.inputs.length);
		return true;
	}

	/** Opens the destination while the modal still owns its working copies. */
	public async moveModalEditorTo(target: IEditorGroupView, reveal: () => void): Promise<boolean> {
		const input = this.modalEditor.activeInput;
		const pane = this.modalEditor.activePane;
		if (!input || !pane || !this.canMoveModalEditorToEditorArea || this.movingModalEditor) return false;
		const veto = input.canMove?.(-1, target.id);
		if (typeof veto === 'string') throw new Error(veto);
		this.movingModalEditor = true;
		try {
			const viewState = isEditorPaneWithViewState(pane) ? pane.saveViewState() : undefined;
			const selection = isEditorPaneWithSelection(pane) ? pane.getSelection() : undefined;
			const forceReload = target.inputs.some(candidate => candidate !== input && this.isSameEditor(candidate, input));
			const destination = await target.openEditor(input, {
				pinned: true, preserveFocus: true, preferredEditorId: pane.id, ignoreError: true, forceReload,
			});
			if (this.isDisposed || this.modalEditor.activePane !== pane || this.modalEditor.activeInput !== input) return false;
			this.modalEditor.closeEditor(input, false);
			this.editorChangeEmitter.fire(Object.freeze({ kind: 'modalEditorChanged', visible: false }));
			reveal();
			if (viewState !== undefined && isEditorPaneWithViewState(pane) && isEditorPaneWithViewState(destination)
				&& pane.viewStateTypeId === destination.viewStateTypeId) {
				destination.restoreViewState(viewState);
			} else if (selection && isEditorPaneWithSelection(destination)) {
				destination.restoreSelection(selection, TextEditorSelectionSource.PROGRAMMATIC);
			}
			return true;
		} finally {
			this.movingModalEditor = false;
		}
	}

	async saveActiveEditor(): Promise<void> {
		const pane = this.activePane;
		try {
			await pane?.save?.();
		} catch (error) {
			if (!pane?.reportSaveError) throw error;
			if (!isCancellationError(error)) pane.reportSaveError(error);
		}
	}

	async setContent(content: Element): Promise<void> {
		this.openingIdentities.get(this._activeGroup.id)?.abort();
		this.openingIdentities.get('modalGroup')?.abort();
		if (!await this.closeModalEditors() || !await this._activeGroup.setContent(content)) {
			throw new CancellationError('Replacing editor content was cancelled');
		}
	}

	async splitActiveGroupHorizontal(): Promise<void> {
		await this.splitActiveGroup(Direction.Right);
	}

	async splitActiveGroupVertical(): Promise<void> {
		await this.splitActiveGroup(Direction.Down);
	}

	async splitActiveGroup(direction: Direction): Promise<void> {
		await this.splitEditors(this._activeGroup.id, this._activeGroup.activeInput ? [this._activeGroup.activeInput] : [], direction);
	}

	async splitEditors(groupId: GroupIdentifier, inputs: readonly IResourceEditorInput[], direction: Direction): Promise<void> {
		if (!this.supportsGroupSplitting) return;
		const splittable = inputs.filter(input => !((input.capabilities ?? EditorInputCapabilities.None) & EditorInputCapabilities.Singleton));
		if (inputs.length > 0 && splittable.length === 0) return;
		const source = this.groupHosts.get(groupId)!.group;
		// Rebuilding the grid can reset native scroll containers before a pane is copied.
		const viewStates = new Map(splittable.map(input => [input, source.saveEditorViewState(input)]));
		const previousActive = this._activeGroup;
		const created = this.insertGroup(source, direction);
		this.setActiveGroup(created.group);
		try {
			for (const input of splittable) {
				const preferredEditorId = source.editors.find(entry => entry.editor === input)?.paneId;
				const viewState = viewStates.get(input);
				source.restoreEditorViewState(input, viewState);
				const copied = input.copy?.() ?? input;
				await created.group.openEditor(copied, { pinned: true, preferredEditorId });
				created.group.restoreEditorViewState(copied, viewState);
			}
			created.group.focus();
		} catch (error) {
			this.removeGroupHost(created);
			this.setActiveGroup(previousActive);
			for (const [input, viewState] of viewStates) { source.restoreEditorViewState(input, viewState); }
			throw error;
		}
	}

	getEditorPaneChoices(input: IResourceEditorInput | undefined = this.activeInput, options?: { readonly includeExplicit?: boolean; }): readonly IEditorPaneDescriptor[] {
		return input ? this._activeGroup.getEditorChoices(input, options) : [];
	}

	async reopenActiveEditorWith(preferredEditorId: string, preserveFocus?: boolean): Promise<IEditorPane | undefined> {
		const input = this.activeInput;
		if (!input) return undefined;
		return this.modalEditor.isVisible
			? this.openEditor(input, { preferredEditorId, pinned: true, preserveFocus }, 'modalGroup')
			: this._activeGroup.reopenEditorWith(input, preferredEditorId, preserveFocus);
	}

	private getFloatingBorderWidth(): number {
		if (this.options.floatingBorder === false) return 0;
		return this.groupOptions.configurationService?.getValue<boolean>(WorkbenchConfiguration.modernUI)
			? computeScreenAwareSize(this.domNode.ownerDocument.defaultView!, EDITOR_FRAME_BORDER_WIDTH)
			: 0;
	}

	override layout(dimension: IDimension): void {
		const height = dimension.height - this.getFloatingBorderWidth() * 2;
		this.doLayout(this.layoutContents(dimension.width, height).contentSize);
	}

	public get contentDimension(): IDimension { return this.dimension; }

	public getTabsHeight(group?: IEditorGroupView): number {
		return (group ? this.groupHosts.get(group.id)!.group : this._activeGroup).titleHeight.offset;
	}

	public setContentRightInset(inset: number): void {
		this.setContentInsets({ ...NO_GRID_EDGE_INSETS, right: inset });
	}

	public setContentInsets(insets: IGridEdgeInsets, group?: IEditorGroupView): void {
		const { top, right, bottom, left } = this.contentInsets;
		if (group === this.contentInsetsGroup && top === insets.top && right === insets.right && bottom === insets.bottom && left === insets.left) {
			return;
		}
		this.contentInsets = insets;
		if (group && group === this.contentInsetsGroup) {
			// Only this group's body changed. Relaying out the outer grid here
			// would reset an in-flight sash drag to its last committed weights.
			const view = this.groupHosts.get(group.id)!.group;
			view.setContentInsets(insets);
			view.layout(this.getSize(group));
			return;
		}
		this.contentInsetsGroup = group;
		this.layoutEditorContent();
	}

	private updateGroupContext(visibleCount = this._groups.filter(host => this.isGroupVisible(host.group.id)).length): void {
		const context = this.groupOptions.contextKeyService;
		context?.bufferChangeEvents(() => {
			const maximized = this.hasMaximizedGroup();
			// Maximizing temporarily hides the other groups in the current layout.
			context.setContext(EditorPartSupportsGroupSplittingContext.key, this.supportsGroupSplitting);
			context.setContext(EditorPartMultipleEditorGroupsContext.key, visibleCount > 1 || maximized);
			context.setContext(EditorPartMaximizedEditorGroupContext.key, maximized);
		});
	}

	private layoutEditorContent(): void {
		// A group-owned dock reserves space below its own header. Only a shared
		// dock across multiple groups needs to shrink the entire grid.
		const visibleGroups = this._groups.filter(host => this.editorGrid.isViewVisible(host.view));
		this.updateGroupContext(visibleGroups.length);
		this.domNode.classList.toggle('single-group', visibleGroups.length === 1);
		const { top, left, bottom, right } = this.contentInsets;
		const insets = {
			top: Math.min(top, this.dimension.height),
			left: Math.min(left, this.dimension.width),
			bottom: Math.min(bottom, Math.max(0, this.dimension.height - top)),
			right: Math.min(right, Math.max(0, this.dimension.width - left)),
		};
		const owner = this.contentInsetsGroup ?? (visibleGroups.length === 1 ? visibleGroups[0]!.group : undefined);
		for (const host of this._groups) {
			host.group.setContentInsets(host.group === owner ? insets : NO_GRID_EDGE_INSETS);
			host.group.setEditorContentVisible(this.isContentVisible(host));
		}
		const gridInsets = owner ? NO_GRID_EDGE_INSETS : insets;
		this.editorGrid.element.style.left = gridInsets.left ? `${gridInsets.left}px` : '';
		this.editorGrid.element.style.top = gridInsets.top ? `${gridInsets.top}px` : '';
		this.editorGrid.layout(this.dimension.width - gridInsets.left - gridInsets.right, this.dimension.height - gridInsets.top - gridInsets.bottom);
		this.layoutEmitter.fire(this.dimension);
	}

	override setBoundarySashes(sashes: IBoundarySashes): void {
		this.boundarySashes = sashes;
		if (this.gridSlot.value) this.gridSlot.value.boundarySashes = sashes;
	}

	private observeGrid(): void {
		this.contentDomNode.append(this.editorGrid.element);
		const grid = this.editorGrid;
		grid.boundarySashes = this.boundarySashes;
		const listeners = new DisposableStore();
		this.gridChanges.value = listeners;
		listeners.add(grid.onDidChange(() => this.layoutEmitter.fire(this.dimension)));
		const previous = new Set<EditorGroupGridView>();
		listeners.add(grid.onWillChangeViewMaximized(() => {
			for (const { view } of this._groups) if (grid.isViewVisible(view)) previous.add(view);
		}));
		listeners.add(grid.onDidChangeViewMaximized(() => {
			this.layoutEditorContent();
			this.notifyConstraintsChanged();
			for (const host of this._groups) {
				const visible = grid.isViewVisible(host.view);
				if (previous.has(host.view) !== visible) {
					this.editorChangeEmitter.fire({ kind: 'groupVisibilityChanged', groupId: host.group.id, visible });
				}
			}
			previous.clear();
		}));
	}

	private isContentVisible(host: EditorGroupHost): boolean {
		return this.editorContentVisible && host.group !== this.hiddenContentGroup && this.editorGrid.isViewVisible(host.view);
	}

	public setEditorContentVisible(visible: boolean, group?: IEditorGroupView): void {
		this.editorContentVisible = visible || !!group;
		this.hiddenContentGroup = visible ? undefined : group;
		for (const host of this._groups) {
			host.group.setEditorContentVisible(this.isContentVisible(host));
		}
	}

	private doLayout(dimension: IDimension): void {
		if (Dimension.equals(this.dimension, dimension)) return;
		this.dimension = new Dimension(dimension.width, dimension.height);
		this.layoutEditorContent();
	}

	focus(): void {
		if (this.modalEditor.isVisible) {
			this.modalEditor.focus();
			return;
		}
		this._activeGroup.focus();
	}

	async closeModalEditors(): Promise<boolean> {
		this.openingIdentities.get('modalGroup')?.abort();
		this.modalEditor.cancelPendingOpen();
		const input = this.modalEditors.at(-1);
		return !input || await this.closeEditor(input);
	}

	private async confirmEditorClose(group: IEditorGroupView | undefined, input: IResourceEditorInput, pane: IEditorPane, closingGroups: readonly GroupIdentifier[] = [], closingEditors: readonly IEditorIdentifier[] = [{ editor: input, groupId: group?.id ?? -1 }], discards?: EditorCloseDiscards, reason: EditorCloseReason = 'close', checkedHandler = false): Promise<boolean> {
		if (pane.confirmClose && !await pane.confirmClose()) return false;
		if (!checkedHandler && input.closeHandler && await input.closeHandler.showConfirm()) {
			const matches = (other: IResourceEditorInput): boolean => other.editorId === input.editorId && this.uriIdentity.extUri.isEqual(other.resource, input.resource);
			// A custom resource remains live while any view is retained. Confirm once,
			// at its final closing view, with the exact batch (including sticky exclusions).
			if (this._groups.some(host => host.group.inputs.some(other => matches(other) && !closingEditors.some(candidate => candidate.groupId === host.group.id && candidate.editor === other)))) return true;
			if (this.modalEditor.editors.some(({ input }) => matches(input) && !closingEditors.some(candidate => candidate.groupId === -1 && candidate.editor === input))) return true;
			const last = [...closingEditors].reverse().find(candidate => matches(candidate.editor));
			if (last && last.groupId !== (group?.id ?? -1)) return true;
			return await input.closeHandler.confirm(closingEditors) !== ConfirmResult.CANCEL;
		}
		const copies = getEditorWorkingCopies(pane);
		if (this.beforeCloseEditor) {
			for (const resource of copies.length ? copies.map(copy => copy.resource) : [input.resource]) {
				if (!await this.beforeCloseEditor(resource, reason)) return false;
			}
		}
		// Prompt only for files that lose their last retained editor, including files in other multi-diffs.
		const isClosing = (id: GroupIdentifier, editor: IResourceEditorInput) => closingEditors.some(candidate => candidate.groupId === id && candidate.editor === editor);
		const retains = (other: IEditorPane | undefined, copy: IWorkingCopy) => other && getEditorWorkingCopies(other).some(candidate =>
			// Independent snapshots may name the same file as an editable pane.
			pane.discardWorkingCopyOnClose && pane.workingCopy === copy ? candidate === copy : this.uriIdentity.extUri.isEqual(candidate.resource, copy.resource));
		const modals = this.modalEditor.editors;
		const dirty = copies.filter(copy => copy.isDirty && !discards?.has(copy) &&
			!modals.some(({ input, pane }) => !isClosing(-1, input) && retains(pane, copy)) &&
			!this._groups.some(({ group }) => group.inputs.some(other => !isClosing(group.id, other) && retains(group.getEditorPane(other), copy))));
		if (!dirty.length) return true;
		if (!this.fileDialogService) return false;
		const labels = [...new Set(dirty.map(copy => editorInputLabel({ resource: copy.resource, label: copy.backupLabel })))];
		const decision = await this.fileDialogService.showSaveConfirm(labels, {
			detail: dirty.some(copy => copy.hasExternalChange) ? 'The file has also changed on disk. Saving may require resolving a conflict.' : undefined,
		});
		if (decision === ConfirmResult.CANCEL) return false;
		const controller = new AbortController();
		if (decision === ConfirmResult.DONT_SAVE) {
			for (const copy of dirty) {
				if (discards && pane.discardWorkingCopyOnClose && pane.workingCopy === copy) discards.add(copy);
				else await copy.revert(controller.signal);
			}
			return dirty.every(copy => !copy.isDirty || discards?.has(copy));
		}
		if (input.resource.scheme === 'untitled' && pane.saveDraft) {
			const saved = await pane.saveDraft();
			if (!saved) return false;
			// Saving can replace the draft tab; finish the close against that saved resource.
			return group ? group.closeEditor(saved) : true;
		}
		if (group && input.resource.scheme === 'untitled') return !!await this.saveEditor(group, input, pane);
		try {
			for (const copy of dirty) await copy.save(controller.signal);
		} catch (error) {
			if (!pane.reportSaveError) throw error;
			if (!isCancellationError(error)) pane.reportSaveError(error);
			return false;
		}
		if (group && !group.inputs.some(candidate => this.isSameEditor(candidate, input))) return true;
		return dirty.every(copy => !copy.isDirty);
	}

	private async saveEditor(group: IEditorGroupView, input: IResourceEditorInput, pane: IEditorPane): Promise<IResourceEditorInput | undefined> {
		if (!this.saveAsResource) throw new Error('Editor Save As is unavailable in this host');
		if (!pane.saveAs) throw new Error('The active editor cannot save this document');
		const target = await this.saveAsResource(editorInputLabel(input));
		if (!target || this.isDisposed || !group.inputs.includes(input)) return undefined;
		await pane.saveAs(target);
		if (this.isDisposed || !group.inputs.includes(input) || getEditorWorkingCopies(pane).some(copy => copy.isDirty)) return undefined;
		const replacement: IResourceEditorInput = input.rename?.(target) ?? {
			resource: target,
			label: editorInputLabel({ resource: target }),
		};
		await this.replaceEditorResource!(group, input, replacement);
		return replacement;
	}

	/** Optional wrapper for the host's group chrome. */
	protected createGroupContainer(_group: EditorGroupView): HTMLElement | undefined {
		return undefined;
	}

	protected getGroupViewOptions(): IEditorGroupViewOptions {
		return {};
	}

	/** Space owned by the host around a group, outside its pane and title geometry. */
	protected getGroupInsets(_group: IEditorGroupView): number {
		return 0;
	}

	/** The surrounding workbench may resize the editor part to accommodate a split. */
	public setSplitPreviewProvider(provider: EditorSplitPreviewProvider): IDisposable {
		this.splitPreview = provider;
		return toDisposable(() => { if (this.splitPreview === provider) this.splitPreview = undefined; });
	}

	/** Expose renderer drop targets above native editor content for the drag's lifetime. */
	private showDragOverlays(): void {
		this.dragOverlays.clear();
		for (const { group } of this._groups) {
			if (!this.isGroupVisible(group.id)) continue;
			const overlay = group.domNode.ownerDocument.createElement('div');
			overlay.className = 'ash-editor-drop-overlay';
			overlay.setAttribute('data-browser-overlay', 'editor-drop');
			overlay.setAttribute('aria-hidden', 'true');
			overlay.style.top = `${group.titleHeight.offset}px`;
			group.domNode.append(overlay);
			this.dragOverlays.add(toDisposable(() => overlay.remove()));
		}
	}

	private createGroup(id?: GroupIdentifier): EditorGroupHost {
		const part = this;
		const startGroup = (source: EditorGroupView): void => {
			this.tabDragAndDrop.startGroup(source);
			this.showDragOverlays();
		};
		let group: EditorGroupView;
		const viewOptions = { ...this.getGroupViewOptions(), ...this.options.groupViewOptions };
		group = this.instantiationService.createInstance(EditorGroupView, this.contentDomNode, {
			...this.groupOptions,
			...viewOptions,
			...(id !== undefined ? { id } : {}),
			onDidActivate: () => {
				this.setActiveGroup(group);
			},
			onDidFinishOpenEditor: () => queueMicrotask(() => this.removeEmptyGroup(group)),
			dragAndDrop: {
				start: (source, input) => { this.tabDragAndDrop.start(source, input); this.showDragOverlays(); },
				get startGroup() { return part.supportsGroupSplitting ? startGroup : undefined; },
				isDragging: () => this.tabDragAndDrop.isDragging(),
				getOperation: (target, copyRequested, splitDirection) => this.tabDragAndDrop.getOperation(target, copyRequested, splitDirection),
				getGroupDropOperation: (target, copyRequested) => this.tabDragAndDrop.getGroupDropOperation(target, copyRequested),
				drop: (target, targetInput, position, splitDirection, copyRequested) => this.tabDragAndDrop.drop(target, targetInput, position, splitDirection, copyRequested),
				end: () => this.tabDragAndDrop.end(),
			},
		} satisfies EditorGroupOptions);
		const listeners = new DisposableStore();
		const moveGroupFromHeader = (event: KeyboardEvent) => {
			if (!this.supportsGroupSplitting || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey ||
				!(event.target instanceof group.domNode.ownerDocument.defaultView!.Element) ||
				!event.target.closest('.ash-editor-title-control')) return;
			const direction = ({ ArrowLeft: GroupDirection.LEFT, ArrowRight: GroupDirection.RIGHT, ArrowUp: GroupDirection.UP, ArrowDown: GroupDirection.DOWN } as Record<string, GroupDirection | undefined>)[event.key];
			if (direction === undefined) return;
			const neighbor = this.findGroup({ direction }, group);
			if (!neighbor) return;
			event.preventDefault();
			event.stopPropagation();
			this.moveGroup(group, neighbor.id, direction);
		};
		listeners.add(addDisposableListener(group.domNode, 'keydown', moveGroupFromHeader));
		listeners.add(group.onDidModelChange(event => {
			this.handleEditorGroupChange(event);
			this.editorChangeEmitter.fire(Object.freeze({ kind: 'groupChanged', groupId: group.id, event }));
		}));
		listeners.add(group.onDidChange(() => this.layoutEmitter.fire(this.dimension)));
		// An inner sash resizes its groups without necessarily resizing the outer part.
		if (viewOptions.separateTabRow) {
			listeners.add(observeResize(group.domNode, () => this.layoutEmitter.fire(this.dimension), { box: 'border-box' }));
		}
		const host = new EditorGroupHost(group, listeners, () => this.getGroupInsets(group), this.createGroupContainer(group));
		if (this.groupHosts.has(group.id)) {
			host.dispose();
			throw new Error(`Duplicate editor group ID: ${group.id}`);
		}
		this.groupHosts.set(group.id, host);
		return host;
	}

	private get sideBySideDirection(): GroupDirection {
		const configuration = this.groupOptions.configurationService;
		return configuration ? preferredSideBySideGroupDirection(configuration) : GroupDirection.RIGHT;
	}

	private get sideGroupScope(): IFindGroupScope {
		// Before first layout the grid has no geometry for directional queries.
		return this.dimension.width && this.dimension.height ? { direction: this.sideBySideDirection } : { location: GroupLocation.NEXT };
	}

	private insertGroup(source: IEditorGroupView, direction: Direction): EditorGroupHost {
		this.restoreMaximizedGroup();
		const sourceIndex = this.groupIndex(source);
		const sourceHost = this._groups[sourceIndex]!;
		const created = this.createGroup();
		const targetIndex = sourceIndex + 1;
		this.changeGrid(() => {
			// Grid insertion can synchronously resize its parent. Publish the group only
			// after those layout callbacks can query its registered Grid view.
			this.editorGrid.addView(created.view, Sizing.Auto, sourceHost.view, direction);
			this._groups.splice(targetIndex, 0, created);
			this.layoutEditorContent();
			this.notifyConstraintsChanged();
		});
		this.editorChangeEmitter.fire(Object.freeze({ kind: 'groupAdded', group: created.group.getEditorState() }));
		return created;
	}

	private removeGroupHost(host: EditorGroupHost): void {
		this.restoreMaximizedGroup();
		const index = this._groups.indexOf(host);
		if (index < 0) return;
		if (this._groups.length === 1) throw new Error('EditorPart cannot remove its last group');
		this.changeGrid(() => {
			// Grid removal emits layout synchronously; observers must only see groups
			// whose views still belong to that Grid.
			this._groups.splice(index, 1);
			this.editorGrid.removeView(host.view, Sizing.Auto);
			if (this._activeGroup === host.group) {
				const recent = this.editorsMru.find(editor => editor.groupId !== host.group.id);
				this.setActiveGroup((this._groups.find(candidate => candidate.group.id === recent?.groupId) ?? this._groups[index] ?? this._groups[index - 1])!.group);
			}
			this.layoutEditorContent();
			this.notifyConstraintsChanged();
		});
		this.editorChangeEmitter.fire(Object.freeze({ kind: 'groupRemoved', groupId: host.group.id }));
		this.groupHosts.deleteAndDispose(host.group.id);
	}

	private groupIndex(group: IEditorGroupView): number {
		const index = this._groups.findIndex((host) => host.group === group);
		if (index < 0) throw new Error('EditorGroupView is not owned by EditorPart');
		return index;
	}

	private changeGrid(action: () => void): void {
		const focused = this.domNode.ownerDocument.activeElement;
		const owned = focused instanceof this.domNode.ownerDocument.defaultView!.HTMLElement && this.domNode.contains(focused);
		// Grid mutations notify before their view registry and our group list agree.
		// Layout consumers may query every group, so publish only the completed change.
		this.layoutEmitter.pause();
		try {
			action();
			// Grid structure changes can reattach a retained pane; preserve its actual input focus.
			if (owned && focused.isConnected) focused.focus({ preventScroll: true });
		} finally {
			this.layoutEmitter.resume();
		}
	}

	private acceptsEditors(inputs: readonly IResourceEditorInput[]): boolean {
		return (this.groupOptions.editorLimit !== 1 || inputs.length === 1)
			&& inputs.every(input => this.canDropEditor?.(input) !== false && this._activeGroup.getEditorChoices(input).length > 0);
	}

	protected dropEditor(event: EditorTabDropEvent): void {
		if (event.splitDirection !== undefined && !this.supportsGroupSplitting) { return; }
		const source = event.source;
		// Dropping back into the same content area is not a tab-strip reorder.
		if (source === event.target && event.targetArea === 'content' && event.splitDirection === undefined) return;
		if (source && event.wholeGroup && !event.copy && this.groupHosts.get(source.id)?.group === source) {
			if (source === event.target) return;
			if (event.splitDirection !== undefined) {
				const directions = { [Direction.Left]: GroupDirection.LEFT, [Direction.Right]: GroupDirection.RIGHT, [Direction.Up]: GroupDirection.UP, [Direction.Down]: GroupDirection.DOWN };
				this.moveGroup(source, event.target, directions[event.splitDirection]);
				this.setActiveGroup(source);
				source.focus();
			} else {
				void (async () => {
					for (const input of [...source.inputs]) {
						await source.moveEditorTo(input, event.target, event.target.inputs.length);
					}
					this.setActiveGroup(event.target);
					event.target.focus();
				})().catch(error => console.error('Failed to merge editor groups', error));
			}
			return;
		}
		// Reject transfers the receiving host does not own or cannot render before moving the source input.
		const inputs = source && event.wholeGroup ? [...source.inputs] : event.inputs ?? [event.input];
		if (!this.acceptsEditors(inputs) || (source && inputs.some(input => !source.inputs.includes(input)))) return;
		if (this.options.handleEditorDrop?.(event)) return;
		if (source && event.splitDirection !== undefined) {
			if (!event.copy && this.groupOptions.editorLimit === 1 && this.groupHosts.get(source.id)?.group === source) {
				// A single-content tab represents its whole group. Move that group
				// to retain its pane and identity instead of leaving an empty source.
				const directions = { [Direction.Left]: GroupDirection.LEFT, [Direction.Right]: GroupDirection.RIGHT, [Direction.Up]: GroupDirection.UP, [Direction.Down]: GroupDirection.DOWN };
				this.moveGroup(source, event.target, directions[event.splitDirection]);
				this.setActiveGroup(source);
				source.focus();
				return;
			}
		}
		const viewStates = new Map(source ? inputs.map(input => [input, source.saveEditorViewState(input)] as const) : []);
		const created = event.splitDirection !== undefined ? this.insertGroup(event.target, event.splitDirection) : undefined;
		const target = created?.group ?? event.target;
		const targetIndex = created ? 0 : target.getEditorInsertionIndex(event.targetInput, event.position);
		const sticky = !created && !!event.targetInput && target.isSticky(event.targetInput);
		if (source === target) {
			const selected = new Set(inputs);
			const insertion = target.inputs.slice(0, targetIndex).filter(input => !selected.has(input)).length;
			const remaining = target.inputs.filter(input => !selected.has(input));
			const desired = [...remaining.slice(0, insertion), ...inputs, ...remaining.slice(insertion)];
			// Resolve the boundary before changing pinned rows or moving any selected tab.
			const anchor = remaining[insertion];
			for (const input of inputs) {
				if (sticky) target.stickEditor(input);
				else if (target.isSticky(input)) target.unstickEditor(input);
			}
			if (desired.some((input, index) => target.inputs[index] !== input)) {
				for (const input of inputs) target.moveEditor(input, anchor ? target.inputs.indexOf(anchor) : target.inputs.length);
			}
			target.setSelection(event.input, inputs.filter(input => input !== event.input));
			this.setActiveGroup(target);
			target.focus();
			return;
		}
		void (async () => {
			const transferred: IResourceEditorInput[] = [];
			let index = targetIndex;
			for (const input of inputs) {
				let dropped = input;
				if (source && event.copy && !((input.capabilities ?? EditorInputCapabilities.None) & EditorInputCapabilities.Singleton)) {
					const preferredEditorId = source.editors.find(entry => entry.editor === input)?.paneId;
					dropped = input.copy?.() ?? input;
					await target.openEditor(dropped, { index, pinned: true, preferredEditorId });
				} else if (source) {
					await source.moveEditorTo(input, target, index);
				} else {
					await target.openEditor(input, { index, pinned: true });
				}
				dropped = target.inputs.find(candidate => this.isSameEditor(candidate, dropped))!;
				if (sticky) target.stickEditor(dropped);
				else if (target.isSticky(dropped)) target.unstickEditor(dropped);
				// Opening and changing rows can clamp the index before its final pin state is known.
				target.moveEditor(dropped, target.inputs.indexOf(dropped) < index ? index + 1 : index);
				if (source) target.restoreEditorViewState(dropped, viewStates.get(input));
				transferred.push(dropped);
				index = target.inputs.indexOf(dropped) + 1;
			}
			// Cross-group opens activate the final member, while same-group reorders retain the selection.
			target.activateEditor(transferred[transferred.length - 1]!);
			this.setActiveGroup(target);
			target.focus();
		})().catch(error => {
			// A completed transfer owns its pane even if a later member fails.
			if (created && target.inputs.length === 0 && this._groups.includes(created)) this.removeGroupHost(created);
			console.error('Failed to transfer Editor tabs', error);
		});
	}

	createState(id: string, excludedGroups: readonly GroupIdentifier[] = []): IEditorPartUIState {
		if (!id.trim()) throw new TypeError('Editor working set requires a non-empty ID');
		const included = this._groups.filter(host => !excludedGroups.includes(host.group.id));
		if (!included.length) throw new Error('An editor working set must include a group');
		const areas = included.map(({ view }) => {
			const size = this.editorGrid.getViewSize(view);
			return size.width * size.height;
		});
		const totalArea = areas.reduce((sum, area) => sum + area, 0);
		const state: IEditorPartUIState = Object.freeze({
			id,
			activeGroupIndex: Math.max(0, included.findIndex(({ group }) => group === this._activeGroup)),
			groups: Object.freeze(included.map(({ group }, index) =>
				group.serialize(this.inputSerializers, totalArea > 0 ? areas[index]! / totalArea : 1 / included.length))),
			layout: this.serializeLayout(),
		});
		if (excludedGroups.length === 0) return state;
		return { ...state, layout: projectLayout(state.layout!, new Set(state.groups.map(group => group.id!)))! };
	}

	async applyState(workingSet: EditorPartStateTarget, options: IEditorPartStateOptions = {}): Promise<void> {
		await this.restoreEditors(workingSet, options);
	}

	/** Only clean, compatible tabs can change working sets without a close or a new pane. */
	private sharedEditorsForSwap(group: EditorGroupView, target: ISerializedEditorGroupModel, entries: readonly {
		editor: ISerializedEditorGroupEntry; resolution: ResolvedEditor<IEditorPaneDescriptor>;
	}[]): Map<IResourceEditorInput, ISerializedEditorGroupEntry> | undefined {
		if (!group.activeInput || !entries.length || this.groupOptions.editorLimit === 1
			|| (target.id !== undefined && target.id !== group.id) || !!target.locked !== group.isLocked) return undefined;
		const open = group.editors;
		if (open.some(tab => tab.isDirty || tab.isSticky || tab.editor.closeHandler)) return undefined;
		const shared = new Map<IResourceEditorInput, ISerializedEditorGroupEntry>();
		for (const { editor, resolution } of entries) {
			if (editor.sticky || 'error' in resolution) return undefined;
			const tab = open.find(tab => this.isSameEditor(tab.editor, resolution.input));
			if (!tab) continue;
			// A resource may have another pane or carry a different snapshot (for example a review).
			if (tab.paneId !== resolution.descriptor.id || (editor.preview && !tab.isPreview)
				|| (tab.editor !== resolution.input && !structuralEquals(this.inputSerializers.serialize(tab.editor), editor.input))) return undefined;
			shared.set(tab.editor, editor);
		}
		return shared;
	}

	/** Return live inputs that belong to the previous working set and could not be closed. */
	protected async restoreEditors(workingSet: EditorPartStateTarget, options: IEditorPartStateOptions, retain?: (input: IResourceEditorInput) => boolean): Promise<readonly IResourceEditorInput[]> {
		const target = workingSet === 'empty' ? emptyEditorPartState() : parseEditorPartState(workingSet, Math.max(...this._groups.map(host => host.group.id)));
		this.restoreMaximizedGroup();
		const startup = options.startup;
		const resolveEditors = async (group: ISerializedEditorGroupModel) => (await Promise.all(group.editors.map(async (editor, index) => {
			const source = EditorGroupModel.deserializeEditor(this.inputSerializers, editor);
			if (!source) return [];
			const resolution = await this._activeGroup.resolveEditor(source, { preferredEditorId: editor.paneId });
			return [{ editor, index, input: resolution.input, resolution }];
		}))).flat();
		const restoredGroups = await Promise.all(target.groups.map(async group => ({
			...group, resolved: startup ? undefined : await resolveEditors(group),
		})));
		const savedActiveGroup = restoredGroups[target.activeGroupIndex]!;
		const groups = options.excludeEmptyGroups ? restoredGroups.filter(group => (group.resolved?.length ?? group.editors.length) > 0) : restoredGroups;
		if (groups.length === 0) {
			groups.push(savedActiveGroup);
		}
		const activeGroupIndex = Math.max(0, groups.indexOf(savedActiveGroup));
		const layout = target.layout && groups.length !== restoredGroups.length
			? projectLayout(target.layout, new Set(groups.map(group => group.id!)))
			: target.layout;
		const hadEditorFocus = this.domNode.contains(this.domNode.ownerDocument.activeElement);
		if (!await this.closeModalEditors()) throw new CancellationError('Applying the editor working set was cancelled');
		const preserved = new Set(options.preserveGroups);
		const closing = this._groups.filter(({ group }) => !preserved.has(group.id));
		// Keep editors that would require confirmation alive across a working-set switch.
		// Ash panes own working copies, so retain the host until the user closes the tab.
		const isDirty = (pane: IEditorPane) => getEditorWorkingCopies(pane).some(copy => copy.isDirty);
		if (retain) {
			for (const controller of this.openingIdentities.values()) controller.abort();
			for (const host of closing) host.group.cancelPendingEditor();
		}
		const candidates = closing.flatMap(({ group }) => group.inputs.filter(input => !retain?.(input)).map(input => ({ group, input, pane: group.getEditorPane(input) })));
		const single = groups.length === 1 ? groups[0] : undefined;
		const shared = retain && this._groups.length === 1 && closing.length === 1 && single?.resolved && !candidates.some(({ pane }) => pane?.confirmClose)
			? this.sharedEditorsForSwap(this._activeGroup, single, single.resolved) : undefined;
		const confirming = new Set<IResourceEditorInput>();
		for (const { input } of candidates) {
			if (input.closeHandler && await input.closeHandler.showConfirm()) confirming.add(input);
		}
		const closingEntries = candidates.filter(({ input, pane }) => pane && !isDirty(pane) && !confirming.has(input) && !shared?.has(input));
		const closingEditors = closingEntries.map(({ group, input }) => ({ editor: input, groupId: group.id }));
		const closingGroupIds = closing.map(({ group }) => group.id);
		const discards = new EditorCloseDiscards();
		for (const { group, input, pane } of closingEntries) {
			if (pane && group.getEditorPane(input) === pane && !isDirty(pane) && !await this.confirmEditorClose(group, input, pane, closingGroupIds, closingEditors, discards, 'reset', true)) {
				throw new CancellationError('Applying the editor working set was cancelled');
			}
		}
		const closeOutgoing = async () => {
			for (const { group, input, pane } of closingEntries) {
				if (pane && group.getEditorPane(input) === pane && !isDirty(pane)) await group.closeEditor(input, { reason: 'reset', skipConfirmation: true, discards });
			}
		};
		if (!shared) await closeOutgoing();
		// A tab opened or replaced during confirmation stays with its live pane and working copy.
		const survivors = this._groups.filter(({ group }) => !preserved.has(group.id) && group.inputs.length > 0);
		const reused = new Map<number, EditorGroupHost>();
		const inGrid = new Set<EditorGroupHost>();
		for (const [index, state] of groups.entries()) {
			const host = survivors.find(candidate =>
				!inGrid.has(candidate) && (workingSet === 'empty' || state.resolved?.some(({ input }) =>
					candidate.group.inputs.some(other => this.isSameEditor(other, input)))));
			if (host) {
				reused.set(index, host);
				inGrid.add(host);
			}
		}
		if (retain) {
			// Reuse a live host for the selected split so that retaining a page never adds a split.
			const owner = survivors.find(host => !inGrid.has(host) && host.group.inputs.some(retain))
				?? survivors.find(host => !inGrid.has(host));
			const slot = reused.has(activeGroupIndex) ? groups.findIndex((_, index) => !reused.has(index)) : activeGroupIndex;
			if (owner && slot >= 0) {
				reused.set(slot, owner);
				inGrid.add(owner);
			} else if (this._groups.length === 1 && !preserved.has(this._activeGroup.id) && !reused.size) {
				reused.set(activeGroupIndex, this._groups[0]!);
				inGrid.add(this._groups[0]!);
			}
		}
		const retained = this._groups.filter(host => !inGrid.has(host) && (preserved.has(host.group.id) || host.group.inputs.length > 0));
		const retainedLayout = retained.length ? projectLayout(this.editorGrid.serialize() as IEditorPartLayout, new Set(retained.map(host => host.group.id))) : undefined;
		const inPlace = retain && this._groups.length === 1 && groups.length === 1 && reused.has(0);
		if (!inPlace) this.changeGrid(() => this.rebuildGroups(groups, layout, activeGroupIndex, retained, retainedLayout, options.allocateNewGroupIds, reused));
		const destinations = groups.map((state, index) => ({ state, group: this._groups[retained.length + index]!.group }));
		if (startup) {
			for (const { state, group } of destinations) {
				group.setLocked(state.locked === true);
			}
			await startup.beforeEditors((pane, input) => {
				const destination = destinations.find(({ group }) => group === pane.group);
				if (!destination || !isEditorPaneWithViewState(pane)) return;
				for (const saved of destination.state.editors) {
					if (saved.paneId !== pane.id || saved.viewState?.typeId !== pane.viewStateTypeId) continue;
					const savedInput = EditorGroupModel.deserializeEditor(this.inputSerializers, saved);
					if (savedInput && this.isSameEditor(savedInput, input)) {
						pane.restoreViewState(saved.viewState.value);
						break;
					}
				}
			});
			if (this.isDisposed) return [];
		}
		for (const { state, group } of destinations) {
			const entries = state.resolved ?? await resolveEditors(state);
			using tabs = shared && group.deferTabUpdates();
			using duplicates = shared?.size ? new DisposableStore() : undefined;
			if (shared && entries.some(({ editor }) => editor.preview)) {
				// A new preview would otherwise evict the active pane before the swap.
				const preview = group.inputs.find(input => group.isPreview(input));
				if (preview && !shared.get(preview)?.preview) group.pinEditor(preview);
			}
			for (const [index, { editor, input, resolution }] of entries.entries()) {
				if (survivors.some(host => host.group.inputs.some(other => this.isSameEditor(other, input)))) {
					// Selection and ordering still need the deserialized identity. A browser serializer
					// can return the live object itself, which belongs to the open tab.
					if (duplicates && input instanceof EditorInput && !group.inputs.includes(input)) duplicates.add(input);
					continue;
				}
				for (; ;) {
					if (startup) {
						await startup.waitForOpen();
						if (this.groupHosts.get(group.id)?.group !== group) break;
						const resource = this.uriIdentity.asCanonicalUri(input.resource).toString();
						const opened = startup.ownsResource(resource) && group.inputs.find(candidate => this.uriIdentity.extUri.isEqual(candidate.resource, input.resource));
						if (opened) {
							if (editor.sticky && this.isSameEditor(input, opened)) group.stickEditor(opened);
							break;
						}
					}
					try {
						await group.openEditor(input, {
							index,
							pinned: !editor.preview || (startup?.hasOpened() === true && group === this._activeGroup),
							preferredEditorId: input.editorId ?? editor.paneId,
							preserveFocus: true,
							inactive: true,
							restoring: true,
						}, undefined, resolution);
					} catch (error) {
						if (startup && error instanceof EditorOpenSupersededError) continue;
						throw error;
					}
					if (!startup?.ownsResource(this.uriIdentity.asCanonicalUri(input.resource).toString())) {
						group.restoreEditorViewState(input, editor.viewState);
					}
					if (editor.sticky) group.stickEditor(input);
					break;
				}
			}
			if (this.groupHosts.get(group.id)?.group !== group) continue;
			const requested = (entries.find(entry => entry.index === state.activeEditorIndex) ?? entries[0])?.input;
			const activeInput = requested && group.inputs.find(input => this.isSameEditor(input, requested));
			if (shared) {
				for (const [input, editor] of shared) {
					if (!editor.preview && group.isPreview(input)) group.pinEditor(input);
					group.restoreEditorViewState(input, editor.viewState);
				}
			}
			if (activeInput && !(startup?.hasOpened() && group === this._activeGroup)) group.activateEditor(activeInput);
			if (shared) {
				await closeOutgoing();
				for (const [index, { input }] of entries.entries()) {
					group.moveEditor(input, index, { preservePreview: true });
				}
			}
			if (!startup) group.setLocked(state.locked === true);
		}
		const activeGroup = destinations[activeGroupIndex]!.group;
		if (!startup?.hasOpened() && this.groupHosts.get(activeGroup.id)?.group === activeGroup) this.setActiveGroup(activeGroup);
		this.layoutEditorContent();
		if (!options.preserveFocus && hadEditorFocus) this._activeGroup.focus();
		if (!retain) return [];
		return candidates.filter(({ group, input }) => group.inputs.includes(input)
			&& !groups.some(state => state.resolved?.some(entry => this.isSameEditor(input, entry.input)))).map(({ input }) => input);
	}

	private rebuildGroups(
		groups: readonly { readonly id?: GroupIdentifier; readonly size: number; }[],
		layout: IEditorPartLayout | undefined,
		activeGroupIndex: number,
		retained: readonly EditorGroupHost[] = [],
		retainedLayout?: IEditorPartLayout,
		allocateNewGroupIds = false,
		reused: ReadonlyMap<number, EditorGroupHost> = new Map(),
	): void {
		const previous = this._groups.splice(0);
		this.gridSlot.clear();
		const live = new Set([...retained, ...reused.values()]);
		for (const host of previous) {
			if (live.has(host)) continue;
			this.editorChangeEmitter.fire(Object.freeze({ kind: 'groupRemoved', groupId: host.group.id }));
			this.groupHosts.deleteAndDispose(host.group.id);
		}
		const hosts = groups.map((group, index) => {
			const existing = reused.get(index);
			if (existing) return existing;
			const id = !allocateNewGroupIds && group.id !== undefined && !this.groupHosts.has(group.id) ? group.id : undefined;
			return this.createGroup(id);
		});
		// A retained product group can already own an ID from a previous process's document snapshot.
		if (layout) {
			const mapping = new Map(groups.map((group, index) => [group.id!, hosts[index]!.group.id]));
			layout = projectLayout(layout, new Set(mapping.keys()), mapping);
		}
		this._groups.push(...retained, ...hosts);
		const hostById = new Map(this._groups.map(host => [host.group.id, host]));
		const documentLayout = layout ?? horizontalLayout(hosts.map((host, index) => ({
			type: 'leaf', data: { groupId: host.group.id }, size: groups[index]!.size * Math.max(1, this.dimension.width),
		})), this.dimension);
		const combinedLayout = retainedLayout ? horizontalLayout([...columns(retainedLayout), ...columns(documentLayout)], this.dimension) : documentLayout;
		const grid = SerializableGrid.deserialize<EditorGroupGridView>(combinedLayout, {
			fromJSON: data => {
				const groupId = editorGroupIdFromGridData(data);
				const host = hostById.get(groupId);
				if (!host) throw new Error(`Editor Grid references unknown group '${groupId}'`);
				return host.view;
			},
		}, { styles: EDITOR_GROUP_GRID_STYLES, preserveSplitWeights: this.options.preserveSplitWeights });
		this.gridSlot.value = grid;
		this.observeGrid();
		this.setActiveGroup(hosts[activeGroupIndex]!.group);
		this.layoutEditorContent();
		this.notifyConstraintsChanged();
		for (const [index, host] of hosts.entries()) {
			if (reused.has(index)) continue;
			this.editorChangeEmitter.fire(Object.freeze({ kind: 'groupAdded', group: host.group.getEditorState() }));
		}
	}

	private handleEditorGroupChange(event: IGroupModelChangeEvent): void {
		if (event.kind === 'editorOpened' && this._groups.length > 1) {
			const group = this._groups.find(host => host.group.id === event.groupId)?.group;
			const autoLock = this.groupOptions.configurationService?.getValue<AutoLockGroups>(AutoLockGroupsConfiguration);
			if (group?.inputs.length === 1 && autoLock?.[event.paneId]) group.setLocked(true);
		}
		if (event.kind === 'editorClosed' && (event.reason === 'close' || event.reason === 'move')) {
			const group = this._groups.find(host => host.group.id === event.groupId)?.group;
			if (group && group.inputs.length === 0) {
				// Finish the group's close events and rendering before disposing their owner.
				queueMicrotask(() => this.removeEmptyGroup(group));
			}
		}
	}

	protected removeEmptyGroup(group: EditorGroupView): void {
		if (this.isDisposed || this.groupOptions.editorLimit === 1 || this._groups.length === 1 || !this.isGroupEmpty(group.id) || this.groupOptions.configurationService?.getValue<boolean>(EditorCloseEmptyGroupsConfiguration) === false) return;
		const host = this._groups.find(candidate => candidate.group === group);
		if (!host) return;
		const focused = this.domNode.ownerDocument.activeElement;
		const restoreFocus = this._activeGroup === group && (focused === this.domNode.ownerDocument.body || group.domNode.contains(focused));
		this.removeGroupHost(host);
		if (restoreFocus) this._activeGroup.focus();
	}

	private setActiveGroup(group: EditorGroupView): void {
		if (this.hasMaximizedGroup() && !this.editorGrid.isViewMaximized(this.groupHosts.get(group.id)!.view)) this.restoreMaximizedGroup();
		if (this._activeGroup === group) return;
		this._activeGroup = group;
		this.editorChangeEmitter.fire(Object.freeze({ kind: 'activeGroupChanged', groupId: group.id }));
	}
}

/** Pruning a working set preserves the exact geometry of the selected group subtree. */
function columns(layout: IEditorPartLayout): EditorLayoutNode[] {
	return layout.orientation === Orientation.HORIZONTAL ? layout.root.data : [layout.root];
}

function horizontalLayout(data: EditorLayoutNode[], { width, height }: IDimension): IEditorPartLayout {
	return { orientation: Orientation.HORIZONTAL, width, height, root: { type: 'branch', data, size: height } };
}

function emptyEditorPartState(): IEditorPartUIState {
	return Object.freeze({
		id: 'empty',
		activeGroupIndex: 0,
		groups: Object.freeze([Object.freeze({ editors: Object.freeze([]), activeEditorIndex: -1, size: 1 })]),
	});
}

export function editorGroupIdFromGridData(value: unknown): GroupIdentifier {
	if (!value || typeof value !== 'object' || Array.isArray(value) || !('groupId' in value) || !isEditorGroupId(value.groupId)) {
		throw new TypeError('Invalid Editor Grid group data');
	}
	return value.groupId;
}

function editorInputLabel(input: Pick<IResourceEditorInput, 'resource' | 'label'>): string {
	if (input.label?.trim()) return input.label;
	return basename(input.resource) || input.resource.toString();
}

class EditorGroupHost extends Disposable {
	readonly view: EditorGroupGridView;

	constructor(readonly group: EditorGroupView, listener: IDisposable, insets: () => number, container?: HTMLElement) {
		super();
		this._register(group);
		this._register(listener);
		this.view = new EditorGroupGridView(group, insets, container);
		this._register(toDisposable(() => { if (this.view.element !== group.domNode) this.view.element.remove(); }));
	}
}

class EditorGroupGridView implements ISerializableGridView {
	readonly onDidChange = Event.None;
	get minimumWidth(): number { return this.group.minimumWidth + this.insets() * 2; }
	readonly maximumWidth = Infinity;
	get minimumHeight(): number { return EDITOR_GROUP_MINIMUM_HEIGHT + this.insets() * 2; }
	readonly maximumHeight = Infinity;
	readonly element: HTMLElement;

	constructor(readonly group: EditorGroupView, private readonly insets: () => number, container?: HTMLElement) {
		if (container) {
			this.element = container;
			this.element.append(group.domNode);
		} else if (insets() === 0) {
			this.element = group.domNode;
		} else {
			this.element = group.domNode.ownerDocument.createElement('div');
			this.element.className = 'ash-editor-group-container';
			this.element.append(group.domNode);
		}
	}

	contentSize(size: IDimension): IDimension {
		const inset = this.insets() * 2;
		return new Dimension(Math.max(0, size.width - inset), Math.max(0, size.height - inset));
	}

	layout(width: number, height: number): void {
		if (this.element !== this.group.domNode) this.element.style.padding = `${this.insets()}px`;
		this.group.layout(this.contentSize({ width, height }));
	}

	toJSON(): object {
		return Object.freeze({ groupId: this.group.id });
	}
}

function reportEditorCloseError(error: unknown): void {
	console.error('Failed to close editor', error);
}
