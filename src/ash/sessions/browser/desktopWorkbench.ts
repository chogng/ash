import { bindSashFeedbackPresentation, type IBoundarySashes, Orientation } from '../../base/browser/ui/sash/sash.js';
import { LayoutPriority } from '../../base/browser/ui/splitview/splitview.js';
import { addDisposableListener, Dimension, h, type IDimension } from '../../base/browser/dom.js';
import { registerMenuRegions } from '../../base/browser/ui/contextview/contextview.js';
import { getWindowId } from '../../base/browser/window.js';
import { observeElementSize, observeResize } from '../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../base/browser/scheduler.js';
import {
	Direction,
	Sizing,
	SerializableGrid,
	type ISerializableView,
	type ISerializedGrid, type ISerializedNode,
} from '../../base/browser/ui/grid/grid.js';
import { Emitter, Event } from '../../base/common/event.js';
import { combinedDisposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../base/common/lifecycle.js';
import { clamp } from '../../base/common/numbers.js';
import { isRecord } from '../../base/common/types.js';
import { localize } from '../../nls.js';
import {
	BrowserLayoutService,
	getContainerDimension,
	type ILayoutOffsetInfo,
} from '../../platform/layout/browser/layoutService.js';
import { DEFAULT_EMPTY_WINDOW_SIZE } from '../../platform/window/common/window.js';
import { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import { IContextKeyService } from '../../platform/contextkey/browser/contextKeyService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../platform/storage/common/storage.js';
import type { IFileSystemProvider } from '../../platform/files/common/files.js';
import type { LogService } from '../../platform/log/common/logServiceImpl.js';
import { type Part, PartView } from '../../workbench/browser/part.js';
import { EDITOR_PART_DEFAULT_WIDTH, EDITOR_PART_MINIMUM_WIDTH } from '../../workbench/browser/parts/sessions/editorPartSizing.js';
import { SessionsCodeEditorContext } from '../../workbench/common/contextkeys.js';
import { NO_GRID_EDGE_INSETS } from '../../workbench/browser/parts/partGrid/partGridGap.js';
import type { ExtensionColorThemeService } from '../../workbench/services/extensions/browser/extensionColorThemeService.js';
import { defaultSidebarWidth, minimumSidebarWidth, SessionsLayoutPolicy, sessionsPartIds, type SessionsPartId } from './layoutPolicy.js';
import { ChatConversationPageContext, AgentWindowModeContext, SessionsEditorPageHasConversationContext, SessionsSidePaneAvailable } from '../../workbench/contrib/sessions/common/sessionContextKeys.js';
import {
	Workbench,
	type IWorkbenchOptions,
	type IAgentWorkbenchLayoutService,
	type SidePanePosition,
	type SessionsPartVisibilityChangeEvent,
} from './workbench.js';
import { SidebarOverlay } from './sidebarOverlay.js';
import { DockedAuxiliaryBarController } from './dockedAuxiliaryBarController.js';
import { DesktopMainEditorPart } from './parts/desktopEditorPart.js';
import type { IEditorGroupView } from '../../workbench/browser/parts/editor/editor.js';
import type { EditorParts } from './parts/editorParts.js';
import { SessionsPart } from '../../workbench/browser/parts/sessions/sessionsPart.js';
import { TitlebarPart } from './parts/titlebarPart.js';
import { Position } from '../../workbench/services/layout/browser/layoutService.js';
import type { IAuxiliaryWindow, IAuxiliaryWindowService } from '../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { agentWindowStateKey, type AgentWindowMode } from '../../workbench/services/sessions/common/agentWindowService.js';

/** Selects the desktop layout while the shared Workbench owns window services and Parts. */
export class DesktopWorkbench extends Workbench {
	static create(
		options: IWorkbenchOptions,
		themes: ExtensionColorThemeService,
		storage: IStorageService & IDisposable,
		logger: LogService,
		userDataFiles: IFileSystemProvider & IDisposable,
	): DesktopWorkbench {
		const workbench = new DesktopWorkbench(options.workspaceSelection, logger);
		workbench.startup(DesktopWorkbenchLayout, options, themes, storage, userDataFiles);
		return workbench;
	}
}

/** Persisted, Sessions-owned dimensions and visibility for the dedicated window. */
export interface SessionsWorkbenchLayoutState {
	readonly version: 1;
	readonly sidebar: { readonly width: number; readonly visible: boolean; };
	readonly auxiliarybar: { readonly width: number; readonly visible: boolean; };
	readonly editor: { readonly width: number; readonly visible: boolean; };

}

function createDefaultSessionsWorkbenchLayoutState(
	policy: SessionsLayoutPolicy,
	dimension: IDimension,
): SessionsWorkbenchLayoutState {
	const sizes = policy.getPartSizes(dimension.width, dimension.height);
	const visibility = policy.getPartVisibilityDefaults();
	return {
		version: 1,
		sidebar: { width: sizes.sideBarSize, visible: visibility.sidebar },
		auxiliarybar: { width: sizes.auxiliaryBarSize, visible: visibility.auxiliaryBar },
		editor: { width: EDITOR_PART_DEFAULT_WIDTH, visible: visibility.editor },
	};
}

/** Bridges the Sessions layout schema to the generic scoped storage service. */
class SessionsWorkbenchLayoutStateModel {
	constructor(
		private readonly storageService: IStorageService,
		private readonly defaults: SessionsWorkbenchLayoutState,
		private readonly legacyMode: AgentWindowMode | undefined,
	) { }

	private readKey(key: SessionsWorkbenchLayoutStorageKey): string {
		return this.storageService.get(key.key, key.scope) !== undefined ? key.key : agentWindowStateKey(key.key, this.legacyMode);
	}

	private readSidebarWidth(): number {
		const { SIDEBAR_WIDTH, LEGACY_SIDEBAR_WIDTH } = SessionsWorkbenchLayoutStorageKeys;
		const width = this.storageService.getNumber(SIDEBAR_WIDTH.key, SIDEBAR_WIDTH.scope);
		if (width !== undefined) return storedDimension(width, this.defaults.sidebar.width);
		// Older layouts stored the 300px default even without a user resize.
		const legacy = this.storageService.getNumber(this.readKey(LEGACY_SIDEBAR_WIDTH), LEGACY_SIDEBAR_WIDTH.scope);
		return legacy === 300 ? this.defaults.sidebar.width : storedDimension(legacy, this.defaults.sidebar.width);
	}

	get state(): SessionsWorkbenchLayoutState {
		const storage = this.storageService;
		return {
			version: 1,
			sidebar: {
				width: this.readSidebarWidth(),
				visible: storage.getBoolean(
					this.readKey(SessionsWorkbenchLayoutStorageKeys.SIDEBAR_VISIBLE),
					SessionsWorkbenchLayoutStorageKeys.SIDEBAR_VISIBLE.scope,
					this.defaults.sidebar.visible,
				),
			},
			auxiliarybar: {
				width: storedDimension(
					storage.getNumber(
						this.readKey(SessionsWorkbenchLayoutStorageKeys.AUXILIARYBAR_WIDTH),
						SessionsWorkbenchLayoutStorageKeys.AUXILIARYBAR_WIDTH.scope,
					),
					this.defaults.auxiliarybar.width,
				),
				visible: storage.getBoolean(
					this.readKey(SessionsWorkbenchLayoutStorageKeys.AUXILIARYBAR_VISIBLE),
					SessionsWorkbenchLayoutStorageKeys.AUXILIARYBAR_VISIBLE.scope,
					this.defaults.auxiliarybar.visible,
				),
			},
			editor: {
				width: storedEditorWidth(
					storage.getNumber(
						this.readKey(SessionsWorkbenchLayoutStorageKeys.EDITOR_WIDTH),
						SessionsWorkbenchLayoutStorageKeys.EDITOR_WIDTH.scope,
					),
					this.defaults.editor.width,
				),
				visible: storage.getBoolean(
					this.readKey(SessionsWorkbenchLayoutStorageKeys.EDITOR_VISIBLE),
					SessionsWorkbenchLayoutStorageKeys.EDITOR_VISIBLE.scope,
					this.defaults.editor.visible,
				),
			},
		};
	}

	save(state: SessionsWorkbenchLayoutState): void {
		const storage = this.storageService;
		storeLayoutValue(storage, SessionsWorkbenchLayoutStorageKeys.SIDEBAR_WIDTH, state.sidebar.width);
		storeLayoutValue(storage, SessionsWorkbenchLayoutStorageKeys.SIDEBAR_VISIBLE, state.sidebar.visible);
		storeLayoutValue(storage, SessionsWorkbenchLayoutStorageKeys.AUXILIARYBAR_WIDTH, state.auxiliarybar.width);
		storeLayoutValue(storage, SessionsWorkbenchLayoutStorageKeys.AUXILIARYBAR_VISIBLE, state.auxiliarybar.visible);
		storeLayoutValue(storage, SessionsWorkbenchLayoutStorageKeys.EDITOR_WIDTH, state.editor.width);
		storeLayoutValue(storage, SessionsWorkbenchLayoutStorageKeys.EDITOR_VISIBLE, state.editor.visible);
	}
}

interface SessionsWorkbenchLayoutStorageKey {
	readonly key: string;
	readonly scope: StorageScope;
	readonly target: StorageTarget;
}

const SessionsWorkbenchLayoutStorageKeys = {
	EDITOR_WIDTH: { key: 'sessions.layout.editor.width', scope: StorageScope.PROFILE, target: StorageTarget.MACHINE },
	EDITOR_VISIBLE: {
		key: 'sessions.layout.editor.visible',
		scope: StorageScope.PROFILE,
		target: StorageTarget.MACHINE,
	},
	SIDEBAR_WIDTH: { key: 'sessions.layout.sidebar.requestedWidth', scope: StorageScope.PROFILE, target: StorageTarget.MACHINE },
	LEGACY_SIDEBAR_WIDTH: { key: 'sessions.layout.sidebar.width', scope: StorageScope.PROFILE, target: StorageTarget.MACHINE },
	SIDEBAR_VISIBLE: {
		key: 'sessions.layout.sidebar.visible',
		scope: StorageScope.PROFILE,
		target: StorageTarget.MACHINE,
	},
	AUXILIARYBAR_WIDTH: {
		key: 'sessions.layout.auxiliarybar.width',
		scope: StorageScope.PROFILE,
		target: StorageTarget.MACHINE,
	},
	AUXILIARYBAR_VISIBLE: {
		key: 'sessions.layout.auxiliarybar.visible',
		scope: StorageScope.PROFILE,
		target: StorageTarget.MACHINE,
	},
} as const satisfies Record<string, SessionsWorkbenchLayoutStorageKey>;

function storeLayoutValue(
	storage: IStorageService,
	key: SessionsWorkbenchLayoutStorageKey,
	value: number | boolean,
): void {
	storage.store(key.key, value, key.scope, key.target);
}

function storedDimension(value: number | undefined, fallback: number): number {
	return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function storedEditorWidth(value: number | undefined, fallback: number): number {
	// Widths captured while the editor was hidden are not a usable restore size.
	return value !== undefined && Number.isFinite(value) && value >= EDITOR_PART_MINIMUM_WIDTH ? value : fallback;
}

const sidePaneLastOpenKey = 'sessions.layout.sidePane.lastOpen';
const sidePaneShareKey = 'sessions.layout.sidePane.share';
const sidePaneHeightShareKey = 'sessions.layout.sidePane.heightShare';
const sidePanePositionKey = 'sessions.layout.sidePane.position';
const paneDirections = { left: Direction.Left, right: Direction.Right, top: Direction.Up, bottom: Direction.Down };
const defaultSidePaneShare = 0.5;
const conversationMinimumHeight = 120;

function createSessionsWorkbenchGridDescriptor(
	views: ReadonlyMap<SessionsPartId, PartView<SessionsPartId>>,
	dimension: IDimension,
	state: SessionsWorkbenchLayoutState,
	primaryPart: 'sessions' | 'editor' = 'sessions',
): ISerializedGrid {
	const leaf = (
		partId: SessionsPartId,
		size: number,
		visible = true,
	): ISerializedNode => ({ type: 'leaf', data: partId, size, visible });
	const editorPrimary = primaryPart === 'editor';
	const primaryWidth = Math.max(0, dimension.width - (state.auxiliarybar.visible ? state.auxiliarybar.width : 0));
	const sidebarWidth = state.sidebar.visible ? state.sidebar.width : 0;
	const sidePaneWidth = state.editor.visible && !editorPrimary ? state.editor.width : 0;
	const sessionsWidth = Math.max(0, primaryWidth - sidebarWidth - sidePaneWidth);
	// Each column owns its whole surface, including the area under the window controls.
	const root: ISerializedNode = {
		type: 'branch',
		size: dimension.height,
		data: [
			leaf('sidebar', state.sidebar.width, state.sidebar.visible),
			leaf('sessions', sessionsWidth, !editorPrimary),
			...(views.has('customview') ? [leaf('customview', sessionsWidth, false)] : []),
			leaf(
				'editor',
				editorPrimary ? sessionsWidth : state.editor.width,
				state.editor.visible,
			),
			leaf('auxiliarybar', state.auxiliarybar.width, state.auxiliarybar.visible),
		],
	};
	return { root, orientation: Orientation.HORIZONTAL, width: dimension.width, height: dimension.height };
}

const artifactMenuRegion = '[data-artifact-mode]';
const menuRegions = {
	selector: [
		artifactMenuRegion,
		'[data-part]', 'dialog', '[role="dialog"]', '.ash-sessions-titlebar-session-content',
		'.ash-sessions-titlebar-editor-region', '.ash-session-pane', '.ash-chat-input-container',
		'.ash-catalog-header', '.ash-automation-card', '.ash-symphony-columns .has-actions',
	].join(', '),
	containInline: artifactMenuRegion,
	preferRight: { selector: '[data-part="sidebar"]', gap: 4 },
};

function resolveSessionsInitialDimension(container: HTMLElement, dimension: IDimension | undefined): Dimension {
	if (dimension) {
		assertDimension(dimension);
		if (dimension.width > 0 && dimension.height > 0) return new Dimension(dimension.width, dimension.height);
	}
	const measured = getContainerDimension(container);
	return new Dimension(
		measured.width > 0 ? measured.width : DEFAULT_EMPTY_WINDOW_SIZE.width,
		measured.height > 0 ? measured.height : DEFAULT_EMPTY_WINDOW_SIZE.height,
	);
}

function requiredView(
	views: ReadonlyMap<SessionsPartId, PartView<SessionsPartId>>,
	partId: SessionsPartId,
): PartView<SessionsPartId> {
	const view = views.get(partId);
	if (!view) throw new Error(`Sessions Part view is not registered: ${partId}`);
	return view;
}

function assertDimension(dimension: IDimension): void {
	if (
		!Number.isFinite(dimension.width) ||
		dimension.width < 0 ||
		!Number.isFinite(dimension.height) ||
		dimension.height < 0
	) {
		throw new RangeError('Sessions layout dimensions must be non-negative and finite');
	}
}

export interface SessionsWorkbenchLayoutOptions {
	readonly legacyWindowMode?: AgentWindowMode;
	readonly initialDimension?: IDimension;
	readonly initialState?: SessionsWorkbenchLayoutState;
	readonly focus?: () => void;
	readonly auxiliaryWindows?: IAuxiliaryWindowService;
}

/** Adapts retained Workbench Parts to the window Grid. */
class SessionsPartView extends PartView<SessionsPartId> {
	private sashResetListener: IDisposable | undefined;
	constructor(
		partId: SessionsPartId,
		part: Part,
		private readonly isEditorPrimary: () => boolean,
		private readonly isLayoutDeferred: () => boolean,
		private readonly titlebar: Part & { readonly minimumSidebarWidth?: number; },
		private readonly onResetSash?: () => void,
		private readonly splitEdge: () => SidePanePosition = () => 'right',
	) {
		const isContent = partId === 'sessions' || partId === 'editor' || partId === 'customview';
		super(partId, part, { snap: partId === 'sidebar', insetTarget: isContent ? 'part' : 'frame' });
		if (isContent) this.frame.classList.add('ash-sessions-content-frame');
	}

	public override setBoundarySashes(sashes: IBoundarySashes): void {
		super.setBoundarySashes(sashes);
		this.sashResetListener?.dispose();
		this.sashResetListener = this.onResetSash && sashes[this.splitEdge()]?.onDidReset(this.onResetSash);
	}

	public override get minimumHeight(): number {
		const edge = this.splitEdge();
		return this.partId === 'sessions' && (edge === 'top' || edge === 'bottom')
			? super.minimumHeight + conversationMinimumHeight : super.minimumHeight;
	}

	public override get minimumWidth(): number {
		if (this.partId === 'sidebar') return Math.max(super.minimumWidth, this.titlebar.minimumSidebarWidth ?? 0);
		if (this.partId !== 'editor') {
			return super.minimumWidth;
		}
		return Math.max(EDITOR_PART_MINIMUM_WIDTH, super.minimumWidth);
	}
	public override get onDidChange(): Event<undefined> {
		if (this.partId === 'sidebar') return Event.any(super.onDidChange, Event.map(this.titlebar.onDidChangeConstraints, () => undefined));
		return super.onDidChange;
	}

	public get priority(): LayoutPriority {
		return this.partId === 'customview' ||
			(this.partId === 'sessions' && !this.isEditorPrimary()) ||
			(this.partId === 'editor' && this.isEditorPrimary())
			? LayoutPriority.High
			: LayoutPriority.Normal;
	}

	public override layout(width: number, height: number): void {
		// Page changes resize the Grid several times; sash drags still lay out Parts immediately.
		if (!this.isLayoutDeferred()) super.layout(width, height);
	}
}

export class DesktopWorkbenchLayout
	extends BrowserLayoutService
	implements IAgentWorkbenchLayoutService {
	private readonly views = new Map<SessionsPartId, SessionsPartView>();
	private grid!: SerializableGrid<ISerializableView>;
	private readonly gridHandle = this._register(new MutableDisposable<SerializableGrid<ISerializableView>>());
	private readonly gridChangeHandle = this._register(new MutableDisposable<IDisposable>());
	private partUpdateDepth = 0;
	private editorAutoVisibilitySuppressions = 0;
	private compactTools = false;
	private sidebarWidth: number;
	private sidebarOverlay?: SidebarOverlay;
	private sidebarSuppressed = false;
	private narrowConversation = false;
	private responsiveLayout = false;
	private readonly unavailableParts = new Set<SessionsPartId>();
	private readonly desiredVisibility: {
		sessions: boolean;
		sidebar: boolean;
		auxiliarybar: boolean;
		editor: boolean;

	};
	private get titlebarHeight(): number {
		return this.views.get('titlebar')?.minimumHeight ?? 0;
	}
	private readonly initialDimension: Dimension;
	private readonly stateModel: SessionsWorkbenchLayoutStateModel;
	private readonly partVisibility = new Map<SessionsPartId, boolean>();
	private readonly _onDidChangePartVisibility = this._register(new Emitter<SessionsPartVisibilityChangeEvent>());
	private readonly layoutPolicy = new SessionsLayoutPolicy();
	// Only an explicit resize changes the persisted width. The live projection
	// follows the available space as the window or its navigation changes.
	private requestedSidePaneWidth: number;
	private sidePaneWidth: number;
	private sidePaneShare: number;
	private sidePaneAvailableWidth = 0;
	private sidePaneHeightShare: number;
	private preferredPosition: SidePanePosition;
	private appliedPosition: SidePanePosition = 'right';
	private detailsWidth: number;
	private conversationWidth: number;

	private primaryPart: 'sessions' | 'editor' = 'sessions';
	private customViewVisible = false;
	private customEditorSidebar: { visible: boolean; width: number; } | undefined;
	private editorParts: EditorParts | undefined;
	private reopenFilesDetails = true;
	private auxiliaryBarDocked: Parameters<IAgentWorkbenchLayoutService['setAuxiliaryBarDocked']>[0];
	private readonly auxiliaryContainers = this._register(new DisposableMap<IAuxiliaryWindow, DisposableStore>());
	private focusedContainer: HTMLElement | undefined;

	readonly onDidChangePartVisibility = this._onDidChangePartVisibility.event;
	readonly domNode: HTMLDivElement;
	readonly sessionActivityBarColumn: HTMLElement;
	private activityBarWidth = 0;

	private get windowSize(): Dimension {
		return new Dimension(this.grid.width + this.activityBarWidth, this.grid.height);
	}

	constructor(
		container: HTMLElement,
		private readonly options: SessionsWorkbenchLayoutOptions,
		@IStorageService private readonly storageService: IStorageService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super({ root: container, focus: options.focus });
		this._register(registerMenuRegions(container.ownerDocument, menuRegions));
		this.initialDimension = resolveSessionsInitialDimension(container, options.initialDimension);
		this.domNode = h(container.ownerDocument, 'div');
		this.domNode.className = 'ash-sessions-workbench-layout';
		container.append(this.domNode);
		this.sessionActivityBarColumn = h(container.ownerDocument, 'div');
		this.sessionActivityBarColumn.className = 'ash-session-activity-column';
		this.domNode.append(this.sessionActivityBarColumn);
		this._register(observeElementSize(this.sessionActivityBarColumn, ({ width }) => {
			if (!this.grid || this.activityBarWidth === width) return;
			const size = this.windowSize;
			this.activityBarWidth = width;
			this.layout(size);
		}));
		this._register(toDisposable(() => this.domNode.remove()));
		this.stateModel = new SessionsWorkbenchLayoutStateModel(
			storageService,
			options.initialState ?? createDefaultSessionsWorkbenchLayoutState(this.layoutPolicy, this.initialDimension),
			options.legacyWindowMode,
		);
		const state = this.stateModel.state;
		const lastOpen = storageService.get(sidePaneLastOpenKey, StorageScope.PROFILE);
		if (lastOpen !== undefined) {
			const composition: unknown = JSON.parse(lastOpen);
			if (!isRecord(composition) || typeof composition.editor !== 'boolean' || typeof composition.details !== 'boolean') {
				throw new TypeError(localize('sessions.layout.invalidState', 'Saved session editor layout is invalid.'));
			}
			this.reopenFilesDetails = composition.details;
		}
		this.sidebarWidth = state.sidebar.width;
		this.requestedSidePaneWidth = state.editor.width;
		this.sidePaneWidth = state.editor.width;
		// The empty panel previously saved explicit resizes under its Files host.
		const share = storageService.getNumber(sidePaneShareKey, StorageScope.PROFILE)
			?? storageService.getNumber('sessions.layout.toolShare.files', StorageScope.PROFILE);
		this.sidePaneShare = share !== undefined && share > 0 && share < 1 ? share : defaultSidePaneShare;
		const heightShare = storageService.getNumber(sidePaneHeightShareKey, StorageScope.PROFILE);
		this.sidePaneHeightShare = heightShare !== undefined && heightShare > 0 && heightShare < 1 ? heightShare : defaultSidePaneShare;
		const position = storageService.get(sidePanePositionKey, StorageScope.PROFILE);
		this.preferredPosition = position === 'left' || position === 'top' || position === 'bottom' ? position : 'right';
		this.detailsWidth = state.auxiliarybar.width;
		this.conversationWidth = storageService.getNumber(
			'sessions.layout.conversation.width',
			StorageScope.PROFILE,
			420,
		);
		const primaryPart = storageService.get('sessions.layout.primaryPart', StorageScope.PROFILE, 'sessions');
		if (primaryPart !== 'sessions' && primaryPart !== 'editor') {
			throw new TypeError('Saved primary Part is invalid.');
		}
		this.primaryPart = primaryPart;
		if (primaryPart === 'editor') {
			this.unavailableParts.add('sessions');
		}
		this.desiredVisibility = {
			sessions: true,
			sidebar: state.sidebar.visible,
			auxiliarybar: state.auxiliarybar.visible,
			editor: state.editor.visible,
		};
		this._register(storageService.onWillSaveState(() => this.saveState()));
		if (options.auxiliaryWindows) {
			this._register(options.auxiliaryWindows.onDidOpenWindow(window => this.trackAuxiliaryWindow(window)));
			const mainWindow = container.ownerDocument.defaultView!;
			for (const event of ['focus', 'keydown', 'pointerdown'] as const) {
				this._register(addDisposableListener(mainWindow, event, () => this.activateContainer(container), true));
			}
		}
	}

	private getAuxiliaryWindow(targetWindow: Window) {
		const id = getWindowId(targetWindow);
		return id === undefined ? undefined : this.options.auxiliaryWindows?.getWindow(id);
	}

	override get activeContainer(): HTMLElement {
		return this.focusedContainer ?? this.mainContainer;
	}

	override get activeContainerDimension(): IDimension {
		const container = this.activeContainer;
		return container === this.mainContainer ? this.mainContainerDimension : getContainerDimension(container);
	}

	override get containers(): Iterable<HTMLElement> {
		return [this.mainContainer, ...[...this.auxiliaryContainers].map(([window]) => window.container)];
	}

	override getContainer(targetWindow: Window): HTMLElement {
		return this.getAuxiliaryWindow(targetWindow)?.container ?? super.getContainer(targetWindow);
	}

	override whenContainerStylesLoaded(targetWindow: Window): Promise<void> | undefined {
		return this.getAuxiliaryWindow(targetWindow)?.whenStylesHaveLoaded ?? super.whenContainerStylesLoaded(targetWindow);
	}

	private activateContainer(container: HTMLElement): void {
		if (this.activeContainer === container) return;
		this.focusedContainer = container;
		this._onDidChangeActiveContainer.fire();
		this._onDidLayoutActiveContainer.fire(this.activeContainerDimension);
	}

	private trackAuxiliaryWindow(window: IAuxiliaryWindow): void {
		const resources = this.auxiliaryContainers.set(window, new DisposableStore());
		const { container } = window;
		resources.add(registerMenuRegions(container.ownerDocument, menuRegions));
		for (const event of ['focus', 'keydown', 'pointerdown'] as const) {
			resources.add(addDisposableListener(window.window, event, () => this.activateContainer(container), true));
		}
		resources.add(window.onDidLayout(dimension => {
			this._onDidLayoutContainer.fire({ container, dimension });
			if (this.activeContainer === container) this._onDidLayoutActiveContainer.fire(dimension);
		}));
		resources.add(window.onDidClose(() => {
			this.auxiliaryContainers.deleteAndDispose(window);
			if (this.activeContainer === container) this.activateContainer(this.mainContainer);
		}));
		if (window.window.document.hasFocus()) this.activateContainer(container);
	}

	public createWorkbenchLayout(parts: ReadonlyMap<SessionsPartId, Part>, editorParts?: EditorParts): void {
		validateParts(parts);
		if (this.grid) {
			throw new Error('Sessions Parts are already attached');
		}
		this.editorParts = editorParts;
		const resetSash: Partial<Record<SessionsPartId, () => void>> = {
			sidebar: () => this.resetSidebarWidth(),
			sessions: () => this.rememberSidePaneSplit('reset'),
		};
		for (const partId of parts.keys()) {
			this.views.set(
				partId,
				new SessionsPartView(
					partId,
					requiredPart(parts, partId),
					() => this.primaryPart === 'editor',
					() => this.partUpdateDepth > 0,
					requiredPart(parts, 'titlebar'),
					resetSash[partId],
					partId === 'sessions' ? () => this.appliedPosition : undefined,
				),
			);
		}
		const titlebar = this.view('titlebar');
		titlebar.frame.classList.add('ash-sessions-titlebar-frame');
		this.domNode.append(titlebar.frame);
		if (titlebar.part instanceof TitlebarPart) {
			this.sidebarOverlay = this._register(this.instantiationService.createInstance(SidebarOverlay,
				this.domNode, titlebar.part, this.view('sidebar'),
				() => this.layoutSidebarOverlay(),
				() => this.hidePart('sidebar'),
			));
		}
		this.view('sidebar').frame.setAttribute('data-window-material-sidebar', '');
		this.view('auxiliarybar').frame.classList.add('ash-sessions-auxiliarybar-frame');
		const updateTitlebarHeight = () => {
			const height = this.titlebarHeight;
			this.domNode.style.setProperty('--ash-sessions-titlebar-height', `${height}px`);
			const insets = { ...NO_GRID_EDGE_INSETS, top: height };
			for (const view of this.views.values()) {
				if (view !== titlebar) view.setFrameInsets(insets);
			}
		};
		updateTitlebarHeight();
		this._register(requiredPart(parts, 'editor').onDidChangeConstraints(() => {
			if (this.responsiveLayout) return;
			if (this.partUpdateDepth === 0 && this.grid.width > 0 && this.grid.height > 0) {
				this.layout(this.windowSize);
			}
		}));
		const state = this.stateModel.state;
		this.rebuildGrid(state, this.initialDimension);
		this._register(
			titlebar.part.onDidChangeConstraints(() => {
				updateTitlebarHeight();
				// Grid and overlays follow the titlebar's new height.
				if (this.grid.width > 0 && this.grid.height > 0)
					this.layout(this.windowSize);
			}),
		);
		// Save before the Grid is disposed; hidden views retain their cached user sizes.
		this._register(toDisposable(() => this.saveState()));

		const editor = this.view('editor').part;
		if (titlebar.part instanceof TitlebarPart && editor instanceof DesktopMainEditorPart) {
			this.registerEditorRegionLayout(titlebar.part, editor, editorParts);
		}
	}

	private registerEditorRegionLayout(titlebar: TitlebarPart, editor: DesktopMainEditorPart, editorParts: EditorParts | undefined): void {
		let hostedGroup: IEditorGroupView | undefined;
		let candidate: IEditorGroupView | undefined;
		const candidateLayout = this._register(new MutableDisposable());
		const setTabsHost = (group: IEditorGroupView | undefined, host: HTMLElement | undefined): void => {
			if (hostedGroup && hostedGroup !== group && hostedGroup.domNode.isConnected) hostedGroup.setTabStripHost(undefined);
			hostedGroup = group;
			group?.setTabStripHost(host, host ? editor.domNode : undefined);
			// The editor column spans the whole header, including the side panel buttons.
			editor.domNode.classList.toggle('ash-editor-group-header-host', !!host);
		};
		const update = this._register(new AnimationFrameScheduler(this.domNode.ownerDocument.defaultView!, () => {
			const editorVisible = this.isPartVisible('editor');
			const conversationVisible = this.isPartVisible('sessions');

			const toolsVisible = editorVisible && !editor.hasProductPage;
			// A horizontal divider leaves the window title to the conversation.
			const column = !conversationVisible || !this.verticalSplit;
			const group = editorVisible && column ? editorParts?.titlebarTabsGroup : undefined;
			if (group !== candidate) {
				candidate = group;
				candidateLayout.value = group?.onDidChange(() => update.schedule());
			}
			const tabs = group?.singleRowTabStripSize;
			const anchor = editor.hasProductPage && group ? group.domNode : editor.domNode;
			const bounds = column && (tabs || (toolsVisible && (group || conversationVisible)))
				? anchor.getBoundingClientRect() : undefined;
			const leading = conversationVisible && this.appliedPosition === 'left';
			titlebar.layoutEditorRegion(leading ? bounds?.right : bounds?.left, leading, conversationVisible, tabs,
				host => setTabsHost(host ? group : undefined, host));
		}));
		this._register(this.onDidLayoutMainContainer(() => update.schedule()));
		this._register(this.onDidChangePartVisibility(() => update.schedule()));
		this._register(titlebar.onDidChangeEditorRegionSpace(() => update.schedule()));
		if (editorParts) {
			this._register(editorParts.onDidChangeEditors(() => update.schedule()));
			this._register(editorParts.mainPart.onDidLayout(() => update.schedule()));
		}
		this._register(toDisposable(() => setTabsHost(undefined, undefined)));
		this._register(observeResize([editor.domNode, titlebar.domNode], () => update.schedule(), { box: 'border-box' }));
		update.schedule();
	}

	override get mainContainerOffset(): ILayoutOffsetInfo {
		return { top: this.titlebarHeight, quickInputTop: 0 };
	}

	get state(): SessionsWorkbenchLayoutState {
		return {
			version: 1,
			sidebar: { width: this.sidebarWidth, visible: this.desiredVisibility.sidebar },
			auxiliarybar: {
				// Hidden tools retain their last user width.
				width: this.detailsWidth,
				visible: this.desiredVisibility.auxiliarybar,
			},
			editor: { width: this.requestedSidePaneWidth, visible: this.desiredVisibility.editor },
		};
	}

	getPanelPosition(): Position { return Position.BOTTOM; }
	setPanelPosition(_position: Position): void { }
	readonly onDidChangePanelPosition = Event.None;
	toggleMaximizedPanel(): void { }

	getSideBarPosition(): Position {
		return Position.LEFT;
	}

	isPanelMaximized(): boolean { return false; }

	private rebuildGrid(
		state: SessionsWorkbenchLayoutState,
		dimension: IDimension,
	): void {
		const focused = this.mainContainer.ownerDocument.activeElement as HTMLElement | null;
		const restoreFocus = focused && this.mainContainer.contains(focused);
		this.gridChangeHandle.clear();
		this.gridHandle.clear();
		this.grid = SerializableGrid.deserialize(
			createSessionsWorkbenchGridDescriptor(this.views, dimension, state, this.primaryPart),
			{ fromJSON: data => this.view(data as SessionsPartId) },
			{ proportionalLayout: false, edgeSnapping: true, coalescePointerMoves: true, styles: { separatorBorder: 'var(--ash-sessions-sidebar-divider)' } });
		this.domNode.append(this.grid.element);
		this.gridHandle.value = this.grid;
		this.grid.layout(dimension.width, dimension.height);
		this.restorePartVisibility();
		this.updateLayoutChrome();
		this.gridChangeHandle.value = combinedDisposable(bindSashFeedbackPresentation(this.grid.element, 'handle'), this.grid.onDidSashChange(() => {
			if (!this.compactTools && !this.sidebarSuppressed) this.rememberSidebarWidth();
			if (!this.grid.hasMaximizedView() && this.isViewVisible(this.view('auxiliarybar')))
				this.detailsWidth = this.getViewSize(this.view('auxiliarybar')).width;
			if (this.primaryPart === 'editor' && this.isPartVisible('sessions') && this.isPartVisible('editor'))
				this.conversationWidth = this.getViewSize(this.view('sessions')).width;
			this.rememberSidePaneSplit('sash');
			this.saveState();
		}), this.grid.onDidChange(() => {
			if (this.partUpdateDepth === 0) {
				// Sash snapping changes Grid visibility directly; retain it across page changes and reloads.
				const wasSidebarVisible = this.desiredVisibility.sidebar;
				if (!this.compactTools && !this.sidebarSuppressed && !this.unavailableParts.has('sidebar')) {
					if (this.customEditorSidebar) this.customEditorSidebar.visible = this.isViewVisible(this.view('sidebar'));
					else this.desiredVisibility.sidebar = this.isViewVisible(this.view('sidebar'));
				}
				this.updateLayoutChrome();
				this.publishPartVisibility();
				// Only completed drags and explicit resets change requested widths.
				if (this.desiredVisibility.sidebar !== wasSidebarVisible) this.saveState();
				// Publish completed sash geometry to overlays and the shared startup cache.
				super.layout(this.windowSize);
			}
		}));
		if (restoreFocus && focused.isConnected) focused.focus({ preventScroll: true });
	}

	private rememberSidePaneSplit(source: 'sash' | 'resize' | 'reset'): void {
		const area = this.view('editor').part;
		if (!(area instanceof DesktopMainEditorPart) || area.hasProductPage || this.primaryPart !== 'sessions'
			|| !this.isPartVisible('sessions') || !this.isPartVisible('editor')) return;
		if (this.verticalSplit) {
			if (source !== 'reset' && this.compactTools) return;
			const available = this.grid.height - this.titlebarHeight;
			if (available <= 0) return;
			const height = this.view('editor').getContentSize(this.getViewSize(this.view('editor'))).height;
			if (source === 'sash' && height === this.preferredEditorHeight()) return;
			this.sidePaneHeightShare = source === 'reset' ? defaultSidePaneShare : height / available;
			this.storageService.store(sidePaneHeightShareKey, this.sidePaneHeightShare, StorageScope.PROFILE, StorageTarget.MACHINE);
			if (source === 'reset') this.layoutSidePane();
			return;
		}
		if (source === 'reset') {
			// Grid temporarily distributes the entire row. Reset the split within the
			// last available space, excluding the navigation and details columns.
			this.sidePaneShare = defaultSidePaneShare;
			this.requestedSidePaneWidth = this.preferredEditorWidth();
		} else {
			if (this.compactTools) return;
			const editorWidth = this.getViewSize(this.view('editor')).width;
			const available = editorWidth + this.getViewSize(this.view('sessions')).width;
			// Dragging an outer sash changes the space shared by both panes. Reapply their split.
			if (source === 'sash' && available !== this.sidePaneAvailableWidth) {
				this.layoutSidePane();
				return;
			}
			if (this.sidePaneWidth === editorWidth || editorWidth <= 0 || editorWidth >= available) return;
			this.sidePaneShare = editorWidth / available;
			this.requestedSidePaneWidth = editorWidth;
			this.sidePaneWidth = editorWidth;
		}
		this.storageService.store(sidePaneShareKey, this.sidePaneShare, StorageScope.PROFILE, StorageTarget.MACHINE);
		if (source === 'reset') this.layout(this.windowSize);
	}

	private restorePartVisibility(): void {
		this.partUpdateDepth++;
		try {
			for (const id of ['sidebar', 'sessions', 'editor', 'auxiliarybar'] as const) {
				this.setViewVisible(this.view(id), this.desiredViewVisible(id) && !this.unavailableParts.has(id));
			}
			if (this.customViewVisible) this.applyCustomViewVisibility();
		} finally { this.partUpdateDepth--; }
	}

	override layout(windowSize: IDimension = getContainerDimension(this.mainContainer)): void {
		assertDimension(windowSize);
		const dimension = new Dimension(Math.max(0, windowSize.width - this.activityBarWidth), windowSize.height);
		if (this.responsiveLayout) return;
		const focused = this.mainContainer.ownerDocument.activeElement;
		if (this.partUpdateDepth === 0) {
			this.responsiveLayout = true;
			this.partUpdateDepth++;
			try {
				this.layoutTools(dimension);
				this.layoutSidebar(dimension);
				this.grid.layout(dimension.width, dimension.height);
				this.layoutPreferredWidths();
			} finally {
				this.partUpdateDepth--;
				this.responsiveLayout = false;
			}
			// Grid has resolved the final sizes, including any constrained widths.
			// Commit them to the visible Parts without running SplitView again.
			for (const [id, view] of this.views) {
				if (id === 'titlebar' || !this.isViewVisible(view)) continue;
				const { width, height } = this.getViewSize(view);
				view.layout(width, height);
			}
		} else {
			this.grid.layout(dimension.width, dimension.height);
		}
		if (typeof this.auxiliaryBarDocked === 'object') {
			const width = this.isPartRequested('auxiliarybar') && this.isPartVisible('editor') && !this.customViewVisible
				? this.detailsWidth : undefined;
			this.editorParts!.mainPart.layoutProductDetails(width, this.auxiliaryBarDocked.containerId);
		}
		this.updateLayoutChrome();
		if (this.partUpdateDepth > 0) return;
		this.publishPartVisibility();
		const sidebarLostFocus = this.sidebarSuppressed && !this.sidebarOverlay?.visible && focused && this.view('sidebar').part.domNode.contains(focused);
		const editorLostFocus = !this.isPartVisible('editor') && focused && this.view('editor').frame.contains(focused);
		if ((sidebarLostFocus || editorLostFocus) && this.isPartVisible('sessions')) {
			this.focus();
		} else if (sidebarLostFocus || (this.compactTools || this.auxiliaryBarDocked) && focused && this.mainContainer.contains(focused) && focused.closest('[hidden]')) {
			const area = this.view('editor').part;
			if (area instanceof DesktopMainEditorPart && this.isPartVisible('editor')) area.focusCurrentTool();
		}

		// Overlay consumers observe completed Part and nested Chat geometry.
		super.layout(windowSize);
		// Reload can precede the periodic storage save; commit only the completed Part arrangement.
		this.saveState();
	}

	private layoutPreferredWidths(): void {
		if (this.compactTools || this.grid.hasMaximizedView()) return;
		// Constraints may temporarily squeeze a Part. Only explicit resizes replace
		// its requested width, so expanding the window restores the user's layout.
		const applyWidth = (id: SessionsPartId, width: number) => {
			const view = this.view(id);
			if (this.getViewSize(view).width !== width) this.grid.resizeView(view, { width });
		};
		if (!this.auxiliaryBarDocked && this.isPartVisible('auxiliarybar')) applyWidth('auxiliarybar', this.detailsWidth);
		if (this.isViewVisible(this.view('sidebar'))) applyWidth('sidebar', this.customEditorSidebar?.width ?? this.sidebarWidth);
		if (!this.isPartVisible('sessions') || !this.isPartVisible('editor')) return;
		if (this.primaryPart === 'editor') {
			applyWidth('sessions', this.conversationWidth);
			return;
		}
		this.layoutSidePane();
	}

	get sidePanePosition(): SidePanePosition { return this.preferredPosition; }

	setSidePanePosition(position: SidePanePosition): void {
		if (position === this.preferredPosition || this.primaryPart !== 'sessions' || this.customViewVisible || !this.isSidePaneVisible()) return;
		this.preferredPosition = position;
		this.storageService.store(sidePanePositionKey, position, StorageScope.PROFILE, StorageTarget.MACHINE);
		this.layout(this.windowSize);
	}

	private get verticalSplit(): boolean {
		return this.appliedPosition === 'top' || this.appliedPosition === 'bottom';
	}

	private preferredEditorHeight(): number {
		const available = this.grid.height - this.titlebarHeight;
		return clamp(Math.round(available * this.sidePaneHeightShare), this.view('editor').part.minimumHeight, available - conversationMinimumHeight);
	}

	private preferredEditorWidth(): number {
		const available = this.sidePaneAvailableWidth;
		return clamp(Math.round(available * this.sidePaneShare), this.view('editor').minimumWidth, available - this.view('sessions').minimumWidth);
	}

	private layoutSidePane(): void {
		const editor = this.view('editor');
		if (!(editor.part instanceof DesktopMainEditorPart)) return;
		if (this.verticalSplit) {
			const height = this.preferredEditorHeight() + (this.appliedPosition === 'top' ? this.titlebarHeight : 0);
			if (height !== this.getViewSize(editor).height) this.grid.resizeView(editor, { height });
			return;
		}
		const currentWidth = this.getViewSize(editor).width;
		if (!editor.part.hasProductPage) {
			this.sidePaneAvailableWidth = currentWidth + this.getViewSize(this.view('sessions')).width;
			this.sidePaneWidth = this.preferredEditorWidth();
		}
		if (this.sidePaneWidth !== currentWidth) this.grid.resizeView(editor, { width: this.sidePaneWidth });
	}

	private availableSidebarWidth(windowWidth: number): number {
		const centerWidth = (['sessions', 'editor', 'auxiliarybar', 'customview'] as const)
			.filter(id => this.isPartVisible(id) && !(this.auxiliaryBarDocked && id === 'auxiliarybar'))
			.reduce((width, id) => width + this.view(id).minimumWidth, 0);
		if (this.verticalSplit && this.isPartVisible('editor') && this.isPartVisible('sessions')) {
			return windowWidth - centerWidth + Math.min(this.view('sessions').minimumWidth, this.view('editor').minimumWidth);
		}
		return windowWidth - centerWidth;
	}

	private layoutSidebarOverlay(): void {
		const overlay = this.sidebarOverlay;
		if (!overlay?.visible) return;
		const sidebar = this.view('sidebar');
		const docked = this.isViewVisible(sidebar);
		if (docked || !this.isPartAvailable('sidebar') || this.grid.hasMaximizedView() || (overlay.pinned && !this.isPartRequested('sidebar'))) {
			overlay.close(docked);
			return;
		}

		const preferred = this.customEditorSidebar?.width ?? this.sidebarWidth;
		// Match the docked width whenever both columns fit, including after a sash resize.
		const available = this.availableSidebarWidth(this.grid.width);
		const limit = available >= sidebar.minimumWidth ? available : Math.max(0, this.grid.width);
		const width = Math.min(limit, Math.max(sidebar.minimumWidth, preferred));
		overlay.layout(0, new Dimension(width, this.grid.height));
	}

	private layoutSidebar(dimension: IDimension): void {
		if (this.grid.hasMaximizedView()) return;
		const sidebar = this.view('sidebar');
		const requested = this.isPartRequested('sidebar');
		if (this.compactTools) {
			this.sidebarSuppressed = false;
			return;
		}
		const wasSuppressed = this.sidebarSuppressed;
		this.sidebarSuppressed = requested && this.availableSidebarWidth(dimension.width) < sidebar.minimumWidth;
		if (wasSuppressed === this.sidebarSuppressed) return;
		if (wasSuppressed && requested) {
			// Restore the cached width against the expanded window's constraints.
			this.grid.layout(dimension.width, dimension.height);
		}
		this.setViewVisible(sidebar, requested);
	}

	/** Reserve conversation and sidebar space before laying out editor groups. */
	private layoutTools(dimension: IDimension): void {
		const editorView = this.view('editor');
		const area = editorView.part;
		if (!(area instanceof DesktopMainEditorPart)) {
			if (this.customViewVisible) this.applyCustomViewVisibility();
			return;
		}
		const wanted = (id: 'sidebar' | 'sessions' | 'editor' | 'auxiliarybar') =>
			this.desiredViewVisible(id) && !this.unavailableParts.has(id);
		const sidebar = wanted('sidebar') ? this.view('sidebar').minimumWidth : 0;
		const details = !this.auxiliaryBarDocked && wanted('auxiliarybar') ? this.view('auxiliarybar').part.minimumWidth : 0;
		const conversationView = this.view('sessions');
		const workspaceWidth = dimension.width;
		const toolPane = this.contextKeys.getValue(ChatConversationPageContext.key) === true
			|| this.contextKeys.getValue(SessionsCodeEditorContext.key) === true;
		const showEditor = wanted('editor') && (area.hasContent || toolPane || this.primaryPart === 'editor' || !wanted('sessions'));
		const eligible = !this.customViewVisible && showEditor && (area.hasContent || toolPane);
		const conversation = wanted('sessions') ? conversationView.minimumWidth : 0;
		const wasCompact = this.compactTools;
		const availableHeight = dimension.height - this.titlebarHeight;
		const edge = this.primaryPart === 'sessions' && !area.hasProductPage && !this.customViewVisible ? this.preferredPosition : 'right';
		if (this.appliedPosition !== edge) {
			this.appliedPosition = edge;
			this.grid.moveView(editorView, Sizing.Split, conversationView, paneDirections[edge]);
		}
		const vertical = this.verticalSplit && wanted('sessions') && showEditor;
		const toolHeight = availableHeight - (vertical ? conversationMinimumHeight : 0);
		const pair = (width: number) => vertical ? Math.max(conversation, width) : conversation + width;
		this.compactTools = eligible && (workspaceWidth < sidebar + details + pair(area.minimumWidth)
			|| toolHeight < area.minimumHeight);
		const pairWidth = pair(area.minimumWidth);
		const single = this.compactTools && conversation > 0 && (workspaceWidth < pairWidth || vertical && toolHeight < area.minimumHeight);
		if (!single) this.narrowConversation = false;
		if (this.customViewVisible) {
			this.applyCustomViewVisibility();
		} else if (this.compactTools || wasCompact) {
			let centerWidth = single ? (this.narrowConversation ? conversation : area.minimumWidth) : pairWidth;
			if (single && !this.narrowConversation && this.auxiliaryBarDocked && wanted('auxiliarybar')) {
				// In the single-editor layout, make room for requested details before navigation.
				const dockedWidth = centerWidth + DockedAuxiliaryBarController.MIN_WIDTH;
				if (workspaceWidth >= dockedWidth) centerWidth = dockedWidth;
			}
			this.setViewVisible(this.view('sidebar'), wanted('sidebar') && (!this.compactTools || workspaceWidth >= sidebar + centerWidth));
			this.setViewVisible(this.view('auxiliarybar'), wanted('auxiliarybar') && !this.compactTools);
			this.setViewVisible(this.view('sessions'), wanted('sessions') && (!single || this.narrowConversation));
		}
		if (!this.customViewVisible) this.setViewVisible(editorView, showEditor && (!single || !this.narrowConversation));
		// The title bar overlays the upper pane only. The lower pane starts at the sash.
		const inset = { ...NO_GRID_EDGE_INSETS, top: this.titlebarHeight };
		const split = vertical && !single;
		conversationView.setFrameInsets(split && edge === 'top' ? NO_GRID_EDGE_INSETS : inset);
		editorView.setFrameInsets(split && edge === 'bottom' ? NO_GRID_EDGE_INSETS : inset);
		this.domNode.classList.toggle('ash-sessions-tools-above', split && edge === 'top');
	}

	/** Part changes share one geometry commit when several Parts change together. */
	public updateParts(update: () => void): void {
		const sidebarSize = this.getPartSize('sidebar');
		const wasMaximized = this.grid.hasMaximizedView();
		this.partUpdateDepth++;
		try {
			update();
		} finally {
			try {
				if (this.partUpdateDepth === 1) {
					if (!wasMaximized && !this.grid.hasMaximizedView() && this.isViewVisible(this.view('auxiliarybar')))
						this.resizeView(
							this.view('auxiliarybar'),
							new Dimension(this.detailsWidth, this.getViewSize(this.view('auxiliarybar')).height),
						);
					// Restore the supporting width after all centers are visible; an isolated visible leaf must fill its branch.
					if (
						this.primaryPart === 'editor' &&
						this.isViewVisible(this.view('sessions')) &&
						this.isViewVisible(this.view('editor'))
					) {
						this.resizeView(
							this.view('sessions'),
							new Dimension(this.conversationWidth, this.getViewSize(this.view('sessions')).height),
						);
					}
					// Replacing the only center temporarily lets navigation absorb its space.
					// Keep the user's width, including its hidden cache, until the composition is complete.
					if (!wasMaximized && !this.grid.hasMaximizedView()) this.resizeView(this.view('sidebar'), sidebarSize);
				}
			} finally {
				this.partUpdateDepth--;
				if (this.partUpdateDepth === 0) {
					this.layout(this.windowSize);
				}
			}
		}
	}

	public setPrimaryPart(partId: 'sessions' | 'editor'): void {
		if (partId === this.primaryPart) return;
		const dimension = this.windowSize;
		this.primaryPart = partId;
		// View priorities already follow the composition. Retain the Grid so titlebar
		// transitions and focus survive switching between Chat and Code.
		this.restorePartVisibility();
		if (partId === 'sessions' && this.isViewVisible(this.view('auxiliarybar')))
			this.resizeView(
				this.view('auxiliarybar'),
				new Dimension(this.detailsWidth, this.getViewSize(this.view('auxiliarybar')).height),
			);
		this.layout(dimension);
	}

	public setAuxiliaryBarDocked(target: typeof this.auxiliaryBarDocked): void {
		const previous = this.auxiliaryBarDocked;
		this.auxiliaryBarDocked = target;
		if (target === 'files') this.desiredVisibility.auxiliarybar = false;
		if (previous === target || (typeof previous === 'object' && typeof target === 'object' && previous.host === target.host)) return;
		const editors = this.editorParts!;
		const view = this.view('auxiliarybar');
		if (target) this.setViewVisible(view, false);
		editors.mainPart.setDetailsDocked(
			!!target,
			view.frame,
			typeof target === 'object' ? width => this.resizePart('auxiliarybar', { width, height: 0 }) : undefined,
		);
		if (!target) this.setViewVisible(view, this.isPartRequested('auxiliarybar') && !this.customViewVisible);
	}

	isPartVisible(partId: string): boolean {
		if (!this.views.has(partId as SessionsPartId)) return false;
		if (partId === 'titlebar') return true;
		if (partId === 'sidebar' && this.sidebarOverlay?.pinned) return true;
		if (partId === 'auxiliarybar' && this.auxiliaryBarDocked) return this.isPartVisible('editor') && !this.view(partId).part.domNode.hidden;
		return this.isViewVisible(this.view(partId as SessionsPartId));
	}

	public isSidePaneVisible(): boolean {
		return this.isPartVisible('editor');
	}

	public toggleSidePane(): boolean {
		const editors = this.editorParts;
		if (!editors || this.customViewVisible || !this.contextKeys.contextMatchesRules(SessionsSidePaneAvailable)) return this.isSidePaneVisible();
		const code = this.contextKeys.getValue(SessionsCodeEditorContext.key) === true;
		if (this.isSidePaneVisible()) {
			if (code) {
				this.reopenFilesDetails = editors.filesDetailsOpen;
				this.storageService.store(sidePaneLastOpenKey, JSON.stringify({ editor: true, details: this.reopenFilesDetails }), StorageScope.PROFILE, StorageTarget.MACHINE);
			}
			this.hidePart('editor');
			this.focus();
			return this.isSidePaneVisible();
		}

		// A retained product page already owns its editor group and active tab.
		if (editors.mainPart.hasProductPage) {
			this.showPart('editor');
			editors.focus();
			return this.isSidePaneVisible();
		}

		const group = editors.sidePaneGroup;
		if (!group && code) editors.mainPart.hideDetails();
		this.updateParts(() => {
			if (group) editors.activateGroup(group.id);
			if (group && code && this.reopenFilesDetails) editors.mainPart.showDetails();
			this.showPart('editor');
		});
		if (!this.isSidePaneVisible()) {
			if (code) this.focus();
		} else if (group) {
			if (code && editors.filesDetailsVisible && !editors.mainPart.isEditorVisible) editors.mainPart.auxiliaryBar.focus();
			else editors.focus();
		}
		return this.isSidePaneVisible();
	}

	suppressEditorPartAutoVisibility(): IDisposable {
		this.editorAutoVisibilitySuppressions++;
		return toDisposable(() => this.editorAutoVisibilitySuppressions--);
	}
	isEditorPartAutoVisibilitySuppressed(): boolean {
		return this.editorAutoVisibilitySuppressions > 0;
	}
	isPartAvailable(partId: string): boolean {
		if (!this.views.has(partId as SessionsPartId)) return false;

		return !this.unavailableParts.has(partId as SessionsPartId);
	}
	showPart(partId: string): void {
		if (partId === 'sessions') {
			if (this.compactTools && this.isPartAvailable('sessions') && !this.isPartVisible('sessions')) {
				this.narrowConversation = true;
				this.layout(this.windowSize);
				const part = this.view('sessions').part;
				if (part instanceof SessionsPart) part.focus();
			}
			return;
		}
		if (partId === 'editor') this.narrowConversation = false;
		if (!this.views.has(partId as SessionsPartId)) return;
		this.updatePartVisibility(partId as SessionsPartId, true);
	}

	/** Only an explicit toggle can hold navigation over the content in a narrow window. */
	toggleSidebar(): void {
		if (this.isPartVisible('sidebar')) {
			this.hidePart('sidebar');
			return;
		}

		const overlay = this.sidebarOverlay;
		const previousWidth = overlay?.visible && this.isPartVisible('sessions') ? this.getPartSize('sessions').width : 0;
		this.showPart('sidebar');
		if (!overlay) return;
		if (!this.isViewVisible(this.view('sidebar'))) {
			overlay.open('pinned');
			this.publishPartVisibility();
		} else if (previousWidth && this.isPartVisible('sessions')) {
			const delta = this.getPartSize('sessions').width - previousWidth;
			if (delta < 0) overlay.animateDocking(this.view('sessions').frame, delta);
		}
	}

	hidePart(partId: string): void {
		if (!this.views.has(partId as SessionsPartId)) return;

		this.updatePartVisibility(partId as SessionsPartId, false);
	}
	getPartSize(partId: string): Dimension {
		const view = this.views.get(partId as SessionsPartId);
		if (!view) return new Dimension(0, 0);
		if (partId === 'titlebar') return new Dimension(Math.max(0, this.windowSize.width - this.trailingWidth), this.titlebarHeight);
		if (partId === 'auxiliarybar' && this.auxiliaryBarDocked) {
			const size = this.editorParts!.mainPart.dockedAuxiliaryBarSize;
			return this.isPartVisible(partId) ? new Dimension(size.width, size.height) : new Dimension(this.detailsWidth, 0);
		}
		const size = this.getViewSize(view);
		const width = partId === 'auxiliarybar' && !this.isPartVisible(partId) ? this.detailsWidth : size.width;
		return new Dimension(width, size.height);
	}

	resizePart(partId: string, dimension: IDimension): void {
		if (partId === 'titlebar' || !this.views.has(partId as SessionsPartId)) return;

		assertDimension(dimension);

		if (partId === 'auxiliarybar') {
			this.detailsWidth = dimension.width;
			if (this.auxiliaryBarDocked) {
				if (typeof this.auxiliaryBarDocked === 'object' && this.isPartVisible(partId)) this.editorParts!.mainPart.layoutProductDetails(this.detailsWidth, this.auxiliaryBarDocked.containerId);
				this.saveState();
				return;
			}
		}
		if (!this.auxiliaryBarDocked && (partId === 'sidebar' || partId === 'sessions' || partId === 'editor') && this.isPartVisible(partId) && this.isPartVisible('auxiliarybar')) {
			const otherMinimum = (['sidebar', 'sessions', 'editor'] as const)
				.filter(id => id !== partId && this.isPartVisible(id))
				.reduce((width, id) => width + this.view(id).minimumWidth, 0);
			const requiredWidth = dimension.width + otherMinimum;
			// An explicit resize can borrow room from the outer auxiliary column.
			if (requiredWidth > this.getPartSize('titlebar').width) {
				this.grid.resizeView(this.view('auxiliarybar'), { width: Math.max(0, this.grid.width - requiredWidth) });
			}
		}
		this.resizeView(this.view(partId as SessionsPartId), dimension);
		if (partId === 'sidebar') this.rememberSidebarWidth();
		if (!this.auxiliaryBarDocked && (partId === 'auxiliarybar' || this.isPartVisible('auxiliarybar'))) this.detailsWidth = this.getPartSize('auxiliarybar').width;
		if (this.primaryPart === 'editor' && (partId === 'editor' || partId === 'sessions')
			&& this.isPartVisible('sessions') && this.isPartVisible('editor')) {
			this.conversationWidth = this.getViewSize(this.view('sessions')).width;
		}
		if (this.primaryPart === 'sessions' && partId === 'editor' &&
			(!(this.view('editor').part instanceof DesktopMainEditorPart) || !this.isPartVisible('editor') || !this.isPartVisible('sessions'))) {
			this.requestedSidePaneWidth = dimension.width;
			this.sidePaneWidth = dimension.width;
		} else if (partId === 'editor' || partId === 'sessions') {
			this.rememberSidePaneSplit('resize');
		}
		this.layout(this.windowSize);
	}

	private updatePartVisibility(partId: SessionsPartId, visible: boolean): void {
		if (partId === 'auxiliarybar' && this.auxiliaryBarDocked === 'files') {
			const files = this.editorParts!.mainPart;
			if (visible) files.showDetails();
			else files.hideDetails();
			return;
		}
		if (partId === 'customview') {
			this.setCustomViewVisible(visible);
			return;
		}
		if (partId === 'titlebar' || partId === 'sessions')
			throw new Error('Required Sessions Part cannot be hidden: ' + partId);
		if (partId === 'sidebar' && this.customEditorSidebar) {
			this.updateParts(() => {
				this.customEditorSidebar!.visible = visible;
				this.applyCustomViewVisibility();
			});
			return;
		}
		// Opening a sidebar composite already lays out its content. Its reveal and
		// the workspace's visibility restore need no further grid pass if it stayed open.
		if (partId === 'sidebar' && this.desiredVisibility.sidebar === visible && this.isPartVisible('sidebar') === visible) return;
		this.updateParts(() => {
			// The conversation resumes when the editor that covered it closes.
			if (partId === 'editor' && !visible && (this.primaryPart === 'sessions' || this.contextKeys.getValue(SessionsEditorPageHasConversationContext.key))) {
				this.setPartAvailable('sessions', true);
			}
			this.desiredVisibility[partId] = visible;
			this.setViewVisible(this.view(partId), this.desiredViewVisible(partId) && !this.unavailableParts.has(partId));
		});
	}

	/** Workspace preferences survive temporary visibility changes from the responsive layout. */
	public isPartRequested(partId: 'sidebar' | 'editor' | 'auxiliarybar'): boolean {
		if (partId === 'auxiliarybar' && this.auxiliaryBarDocked === 'files') return this.editorParts!.mainPart.detailsOpen && this.isPartAvailable(partId);
		if (partId === 'sidebar' && this.customEditorSidebar) return this.customEditorSidebar.visible && this.isPartAvailable(partId);
		return this.desiredVisibility[partId] && this.isPartAvailable(partId);
	}

	public setPartAvailable(
		partId: string,
		available: boolean,
	): void {
		if (partId === 'titlebar' || !this.views.has(partId as SessionsPartId)) return;

		if (available === !this.unavailableParts.has(partId as SessionsPartId)) return;
		this.updateParts(() => {
			if (available) this.unavailableParts.delete(partId as SessionsPartId);
			else this.unavailableParts.add(partId as SessionsPartId);
			this.setViewVisible(this.view(partId as SessionsPartId), available && this.desiredViewVisible(partId as 'sidebar' | 'sessions' | 'editor' | 'auxiliarybar'));

		});
	}

	/** Independent pages retain their underlying layout and may keep its workspace navigation visible. */
	public setCustomViewVisible(visible: boolean, host: 'customView' | 'editor' = 'customView'): void {
		const useEditor = visible && host === 'editor';
		if (visible === this.customViewVisible && useEditor === !!this.customEditorSidebar) return;
		// Covering several leaves is one composition change; intermediate Grid
		// constraints must not replace the retained user widths.
		this.updateParts(() => {
			this.customViewVisible = visible;
			this.customEditorSidebar = useEditor ? this.customEditorSidebar ?? { visible: true, width: this.sidebarWidth } : undefined;
			if (visible) this.applyCustomViewVisibility();
			else {
				this.setViewVisible(this.view('customview'), false);
				for (const id of ['sidebar', 'sessions', 'editor', 'auxiliarybar'] as const) {
					this.setViewVisible(
						this.view(id),
						this.desiredViewVisible(id) && !this.unavailableParts.has(id),
					);
				}
			}
		});
	}
	private applyCustomViewVisibility(): void {
		this.setViewVisible(this.view('customview'), !this.customEditorSidebar);
		for (const id of ['sidebar', 'sessions', 'editor', 'auxiliarybar'] as const) {
			this.setViewVisible(this.view(id), id === 'editor' ? !!this.customEditorSidebar : id === 'sidebar' && this.isPartRequested('sidebar'));
		}
	}

	private resetSidebarWidth(): void {
		if (!this.isViewVisible(this.view('sidebar'))) return;
		// Retain the default even if the titlebar currently requires a wider sidebar.
		this.rememberSidebarWidth(defaultSidebarWidth);
		this.layout(this.windowSize);
	}

	private rememberSidebarWidth(width?: number): void {
		if (width === undefined) {
			const measured = this.getPartSize('sidebar').width;
			width = measured === this.view('sidebar').minimumWidth ? minimumSidebarWidth : measured;
		}
		if (this.customEditorSidebar) this.customEditorSidebar.width = width;
		else this.sidebarWidth = width;
	}

	private saveState(): void {
		this.stateModel.save(this.state);
		this.storageService.store(
			'sessions.layout.conversation.width',
			this.conversationWidth,
			StorageScope.PROFILE,
			StorageTarget.MACHINE,
		);
		this.storageService.store(
			'sessions.layout.primaryPart',
			this.primaryPart,
			StorageScope.PROFILE,
			StorageTarget.MACHINE,
		);
	}

	private get trailingWidth(): number {
		return !this.auxiliaryBarDocked && this.isPartVisible('auxiliarybar') ? this.getViewSize(this.view('auxiliarybar')).width : 0;
	}

	private updateLayoutChrome(): void {
		this.layoutSidebarOverlay();
		const sidebar = this.view('sidebar');
		const sidebarWidth = this.isViewVisible(sidebar) ? this.getViewSize(sidebar).width : 0;
		this.mainContainer.style.setProperty('--ash-sessions-sidebar-width', `${sidebarWidth}px`);
		const trailingWidth = this.trailingWidth;
		this.mainContainer.style.setProperty('--ash-titlebar-trailing-region-width', `${trailingWidth}px`);
		const titlebar = this.view('titlebar').part;
		if (titlebar instanceof TitlebarPart) titlebar.setCaptionsOverAuxiliaryBar(trailingWidth > 0);
		titlebar.layout(this.getPartSize('titlebar'));
	}

	private publishPartVisibility(): void {
		for (const partId of this.views.keys()) {
			const visible = this.isPartVisible(partId);
			if (this.partVisibility.get(partId) === visible) continue;
			this.partVisibility.set(partId, visible);
			this._onDidChangePartVisibility.fire({ partId, visible });
		}
	}

	private desiredViewVisible(id: 'sidebar' | 'sessions' | 'editor' | 'auxiliarybar'): boolean {
		return this.desiredVisibility[id];
	}

	private isViewVisible(view: ISerializableView): boolean { return this.grid.isViewVisible(view); }
	private setViewVisible(view: ISerializableView, visible: boolean): void {
		if (this.auxiliaryBarDocked && view === this.view('auxiliarybar')) visible = false;
		if (view === this.view('sidebar') && !this.compactTools && this.sidebarSuppressed) visible = false;
		this.grid.setViewVisible(view, visible);
	}
	private getViewSize(view: ISerializableView): IDimension { return this.grid.getViewSize(view); }
	private resizeView(view: ISerializableView, dimension: IDimension): void { this.grid.resizeView(view, dimension); }

	private view(partId: SessionsPartId): SessionsPartView {
		const view = this.views.get(partId);
		if (!view) throw new Error(`Unknown Sessions Part: ${partId}`);
		return view;
	}
}

function validateParts(parts: ReadonlyMap<SessionsPartId, Part>): void {
	const missing = sessionsPartIds.filter(partId => !parts.has(partId));
	if (missing.length > 0) throw new TypeError(`Sessions layout is missing Parts: ${missing.join(', ')}`);
}

function requiredPart(parts: ReadonlyMap<SessionsPartId, Part>, partId: SessionsPartId): Part {
	const part = parts.get(partId);
	if (!part) throw new Error(`Sessions Part is not registered: ${partId}`);
	return part;
}
