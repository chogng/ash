import { Orientation } from '../../base/browser/ui/sash/sash.js';
import { LayoutPriority } from '../../base/browser/ui/splitview/splitview.js';
import { addDisposableListener, getWindow, h } from '../../base/browser/dom.js';
import { Dimension, type IDimension } from '../../base/browser/dom.js';
import { Direction, SerializableGrid, type SerializedGridDescriptor } from '../../base/browser/ui/grid/grid.js';
import { isAncestorOfActiveElement } from '../../base/browser/focus.js';
import { Emitter } from '../../base/common/event.js';
import { DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../base/common/lifecycle.js';
import type { ISize } from '../../base/common/layout.js';
import { isRecord } from '../../base/common/types.js';
import { IConfigurationService, isConfigured } from '../../platform/configuration/common/configuration.js';
import { ChatAIDisabledSettingId } from '../../platform/chat/common/chatSettings.js';
import {
	BrowserLayoutService,
	getContainerDimension,
	type ILayoutOffsetInfo,
} from '../../platform/layout/browser/layoutService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../platform/storage/common/storage.js';
import { WorkbenchState } from '../../platform/workspace/common/workspace.js';
import { DEFAULT_WORKSPACE_WINDOW_SIZE } from '../../platform/window/common/window.js';
import {
	ActivityBarPosition,
	WorkbenchConfiguration,
	type SideBarLocation,
	type WorkbenchLayoutStyle,
} from '../common/configuration.js';
import {
	Position,
	isHorizontal,
	positionFromString,
	positionToString,
	type IWorkbenchLayoutService,
	type WorkbenchPartId,
	type WorkbenchPartVisibilityChangeEvent,
	workbenchPartIds,
} from '../services/layout/browser/layoutService.js';
import type { Part } from './part.js';
import { ChatHostPart } from './parts/chat/chatHostPart.js';
import { gridGapSashPresentation } from './parts/partGrid/partGridGap.js';
import { WorkbenchPartView } from './workbenchPartView.js';
import {
	IAuxiliaryWindowService,
	type IAuxiliaryWindow,
} from '../services/auxiliaryWindow/browser/auxiliaryWindowService.js';

const WINDOW_LEFT_EDGE_INSET = 4;
const WINDOW_RIGHT_EDGE_INSET = 4;
// Adjacent frames share the gutter; the resize sash uses its full width.
const PART_GUTTER_HALF = 2;
const PART_GUTTER_SIZE = PART_GUTTER_HALF * 2;
const DEFAULT_SIDEBAR_WIDTH = 300;
const DEFAULT_AUXILIARYBAR_WIDTH = 300;
const DEFAULT_AGENT_SIDEBAR_WIDTH = 280;
const DEFAULT_CHAT_WIDTH = 300;
const DEFAULT_PANEL_HEIGHT = 300;
const DEFAULT_PANEL_WIDTH = 300;
const EDITOR_LAYOUT_PRIORITY = LayoutPriority.High;

interface WorkbenchLayoutStyleMetrics {
	readonly windowLeftEdgeInset: number;
	readonly windowRightEdgeInset: number;
	readonly partGutterHalf: number;
}

const modernWorkbenchLayoutMetrics: WorkbenchLayoutStyleMetrics = {
	windowLeftEdgeInset: WINDOW_LEFT_EDGE_INSET,
	windowRightEdgeInset: WINDOW_RIGHT_EDGE_INSET,
	partGutterHalf: PART_GUTTER_HALF,
};

const flatWorkbenchLayoutMetrics: WorkbenchLayoutStyleMetrics = {
	windowLeftEdgeInset: 0,
	windowRightEdgeInset: 0,
	partGutterHalf: 0,
};

/** Host initial layout for a new workspace, or explicit visibility overrides when forced. */
export interface WorkbenchDefaultLayout {
	readonly parts?: {
		readonly sidebar?: boolean;
		readonly auxiliarybar?: boolean;
		readonly agentSidebar?: boolean;
		readonly chat?: boolean;
		readonly panel?: boolean;
	};
	/** Applies explicitly supplied Part visibility even when workspace state exists. */
	readonly force?: boolean;
}

/** The durable, mutable portion of Workbench layout state. */
export interface WorkbenchLayoutState {
	readonly version: 3;
	readonly sidebar: { readonly width: number; readonly visible: boolean; };
	readonly auxiliarybar: { readonly width: number; readonly visible: boolean; };
	readonly agentSidebar: { readonly width: number; readonly visible: boolean; };
	readonly chat: { readonly width: number; readonly visible: boolean; readonly editorHidden: boolean; };
	readonly panel: {
		readonly position: Position;
		readonly width: number;
		readonly height: number;
		readonly visible: boolean;
	};
}

export interface WorkbenchLayoutOptions {
	readonly initialDimension?: IDimension;
	readonly workbenchState: WorkbenchState;
	readonly defaultLayout?: WorkbenchDefaultLayout;
	readonly chatAvailable?: boolean;
	readonly focus?: () => void;
}

/**
 * Owns the Workbench's fixed Part topology and mutable pixel layout state.
 *
 * Registered before Parts are created so overlays resolve the same container
 * owner throughout startup. Layout completion events follow Grid and Part layout.
 */
export class WorkbenchLayout extends BrowserLayoutService implements IWorkbenchLayoutService {
	private readonly views = new Map<WorkbenchPartId, WorkbenchPartView>();
	private grid!: SerializableGrid<WorkbenchPartView>;
	private readonly gridHandle = this._register(new MutableDisposable<SerializableGrid<WorkbenchPartView>>());
	private readonly gridChangeHandle = this._register(new MutableDisposable());
	private readonly stateModel: WorkbenchLayoutStateModel;
	private readonly initialDimension: IDimension;
	private readonly partVisibility = new Map<WorkbenchPartId, boolean>();
	private readonly _onDidChangePartVisibility = this._register(new Emitter<WorkbenchPartVisibilityChangeEvent>());
	private layoutStyle: WorkbenchLayoutStyle;
	private activityBarLocation: ActivityBarPosition;
	private sideBarLocation: SideBarLocation;
	private panelPosition: Position;
	private panelRestoredWidth = DEFAULT_PANEL_WIDTH;
	private panelRestoredHeight = DEFAULT_PANEL_HEIGHT;
	private readonly panelPositionEmitter = this._register(new Emitter<string>());
	readonly onDidChangePanelPosition = this.panelPositionEmitter.event;
	// Maximization is transient; retain the restored size on the Panel's current axis.
	private panelSizeBeforeMaximize: number | undefined;
	private chatEditorRestoreWidth: number | undefined;
	private restoreChatWithEditor = false;
	// The ordinary layout remains the persistence source while maximization temporarily hides its Parts.
	private auxiliaryBarRestoreState:
		{ readonly layout: WorkbenchLayoutState; readonly editorVisible: boolean; } | undefined;
	private readonly auxiliaryBarMaximizedEmitter = this._register(new Emitter<void>());
	private readonly auxiliaryContainers = this._register(new DisposableMap<Window, DisposableStore>());
	private readonly auxiliaryWindows = new Map<Window, IAuxiliaryWindow>();
	private focusedContainer: HTMLElement | undefined;

	readonly onDidChangePartVisibility = this._onDidChangePartVisibility.event;
	readonly onDidChangeAuxiliaryBarMaximized = this.auxiliaryBarMaximizedEmitter.event;
	readonly domNode: HTMLDivElement;

	public hasFocus(partId: WorkbenchPartId): boolean {
		return this.isPartVisible(partId) && isAncestorOfActiveElement(this.view(partId).part.domNode);
	}

	public getVisibleNeighborPart(partId: WorkbenchPartId, direction: Direction): WorkbenchPartId | undefined {
		if (!this.views.has(partId)) return undefined;
		return this.grid
			.getNeighborViews(this.view(partId), direction)
			.find(
				view =>
					view.partId === 'editor' ||
					view.partId === 'chat' ||
					view.partId === 'sidebar' ||
					view.partId === 'panel' ||
					view.partId === 'auxiliarybar' ||
					view.partId === 'agentSidebar',
			)?.partId;
	}

	/** Editor restoration follows the Workbench setting; Ash has no startup-file or temporary-workspace launch path. */
	shouldRestoreEditors(): boolean {
		return this.configurationService.getValue<boolean>('workbench.editor.restoreEditors') !== false;
	}

	constructor(
		container: HTMLElement,
		options: WorkbenchLayoutOptions,
		@IStorageService private readonly storageService: IStorageService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IAuxiliaryWindowService auxiliaryWindowService: IAuxiliaryWindowService,
	) {
		super({ root: container, focus: options.focus });
		this.layoutStyle = configurationService.getValue(WorkbenchConfiguration.layoutStyle);
		this.activityBarLocation = configurationService.getValue(WorkbenchConfiguration.activityBarLocation);
		this.sideBarLocation = configurationService.getValue(WorkbenchConfiguration.sideBarLocation);
		this.domNode = h(container.ownerDocument, 'div');
		this.domNode.className = 'ash-workbench-layout';
		this.domNode.classList.toggle('activitybar-absent', this.activityBarLocation !== ActivityBarPosition.DEFAULT);
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		this.initialDimension = resolveInitialDimension(container, options.initialDimension);
		validateWorkbenchDefaultLayout(options.defaultLayout);
		this.stateModel = new WorkbenchLayoutStateModel(
			storageService,
			options.workbenchState,
			options.defaultLayout,
			positionFromString(configurationService.getValue(WorkbenchConfiguration.panelDefaultLocation)),
			this.initialDimension,
			configurationService,
			options.chatAvailable === true,
		);
		const panel = this.stateModel.state.panel;
		this.panelPosition = panel.position;
		this.panelRestoredWidth = panel.width;
		this.panelRestoredHeight = panel.height;
		// Input can arrive before Electron's document focus notification. Capture it
		// at the window boundary before keybindings or titlebar actions choose a host.
		for (const event of ['focus', 'keydown', 'pointerdown'] as const) {
			this._register(
				addDisposableListener(getWindow(container), event, () => this.activateContainer(container), true),
			);
		}
		this._register(addDisposableListener(container, 'focusin', () => this.activateContainer(container)));
		this._register(auxiliaryWindowService.onDidOpenWindow(window => this.trackAuxiliaryWindow(window)));
		this._register(
			toDisposable(() => {
				this.auxiliaryWindows.clear();
				this.focusedContainer = undefined;
			}),
		);
	}

	override get activeContainer(): HTMLElement {
		return this.focusedContainer ?? this.mainContainer;
	}
	override get activeContainerDimension(): IDimension {
		return this.activeContainer === this.mainContainer
			? this.mainContainerDimension
			: getContainerDimension(this.activeContainer);
	}
	override get containers(): Iterable<HTMLElement> {
		return [this.mainContainer, ...[...this.auxiliaryWindows.values()].map(window => window.container)];
	}
	override get activeContainerOffset(): ILayoutOffsetInfo {
		if (this.activeContainer === this.mainContainer) return this.mainContainerOffset;
		return {
			top: this.activeContainer.querySelector('.ash-auxiliary-titlebar')?.getBoundingClientRect().height ?? 0,
			quickInputTop: 0,
		};
	}
	override getContainer(targetWindow: Window): HTMLElement {
		return this.auxiliaryWindows.get(targetWindow)?.container ?? super.getContainer(targetWindow);
	}
	override whenContainerStylesLoaded(targetWindow: Window): Promise<void> | undefined {
		return (
			this.auxiliaryWindows.get(targetWindow)?.whenStylesHaveLoaded ??
			super.whenContainerStylesLoaded(targetWindow)
		);
	}

	private activateContainer(container: HTMLElement): void {
		if (this.activeContainer === container) return;
		this.focusedContainer = container;
		this._onDidChangeActiveContainer.fire();
		this._onDidLayoutActiveContainer.fire(this.activeContainerDimension);
	}

	private trackAuxiliaryWindow(window: IAuxiliaryWindow): void {
		const resources = new DisposableStore();
		this.auxiliaryWindows.set(window.window, window);
		this.auxiliaryContainers.set(window.window, resources);
		for (const event of ['focus', 'keydown', 'pointerdown'] as const) {
			resources.add(
				addDisposableListener(window.window, event, () => this.activateContainer(window.container), true),
			);
		}
		resources.add(
			addDisposableListener(window.container, 'focusin', () => this.activateContainer(window.container)),
		);
		resources.add(
			window.onDidLayout(dimension => {
				this._onDidLayoutContainer.fire({ container: window.container, dimension });
				if (this.activeContainer === window.container) this._onDidLayoutActiveContainer.fire(dimension);
			}),
		);
		resources.add(
			window.onDidClose(() => {
				this.auxiliaryWindows.delete(window.window);
				this.auxiliaryContainers.deleteAndDispose(window.window);
				if (this.activeContainer === window.container) this.activateContainer(this.mainContainer);
			}),
		);
		if (window.window.document.hasFocus()) this.activateContainer(window.container);
	}

	/** Parts are assembled once, after container services and their dependencies have been registered. */
	createParts(parts: ReadonlyMap<WorkbenchPartId, Part>): void {
		validateParts(parts);
		for (const partId of workbenchPartIds) {
			if (partId === 'chat' && !this.stateModel.chatAvailable) continue;
			const part = requiredPart(parts, partId);
			this.views.set(
				partId,
				new WorkbenchPartView(partId, part, {
					snap: isSnappableWorkbenchPart(partId),
					priority: part instanceof ChatHostPart ? () => part.priority : undefined,
				}),
			);
		}
		this.view('panel').part.domNode.classList.add(positionToString(this.panelPosition));
		const initialState = this.stateModel.state;
		this.setChatEditorRestoreWidth(initialState.chat.visible && initialState.chat.editorHidden ? initialState.chat.width : undefined);
		this.installGrid(initialState, this.initialDimension, !this.isEditorHiddenByChat());
		if (this.stateModel.shouldMaximizeAuxiliaryBar) {
			this.setAuxiliaryBarMaximized(true);
		}
		this._register(this.storageService.onWillSaveState(() => this.saveState()));
		this._register(
			this.configurationService.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration(ChatAIDisabledSettingId) && this.configurationService.getValue<boolean>(ChatAIDisabledSettingId)) {
					this.hidePart('chat');
				}
				if (event.affectsConfiguration(WorkbenchConfiguration.secondarySideBarForceMaximized)) {
					this.setAuxiliaryBarMaximized(
						this.configurationService.getValue(WorkbenchConfiguration.secondarySideBarForceMaximized),
					);
				}
				if (event.affectsConfiguration(WorkbenchConfiguration.panelDefaultLocation)) {
					this.stateModel.defaultPanelPosition = positionFromString(
						this.configurationService.getValue(WorkbenchConfiguration.panelDefaultLocation),
					);
				}
				if (event.affectsConfiguration(WorkbenchConfiguration.statusBarVisible)) {
					this.grid.setViewVisible(
						this.view('statusbar'),
						this.configurationService.getValue<boolean>(WorkbenchConfiguration.statusBarVisible) !== false,
					);
				}
				if (event.affectsConfiguration(WorkbenchConfiguration.activityBarLocation)) {
					this.setActivityBarLocation(
						this.configurationService.getValue(WorkbenchConfiguration.activityBarLocation),
					);
				}
				if (event.affectsConfiguration(WorkbenchConfiguration.sideBarLocation)) {
					this.setSideBarLocation(this.configurationService.getValue(WorkbenchConfiguration.sideBarLocation));
				}
			}),
		);
	}

	setLayoutStyle(style: WorkbenchLayoutStyle): void {
		if (this.layoutStyle === style) return;
		this.layoutStyle = style;
		this.grid.sashPresentation = gridGapSashPresentation(style === 'modern' ? PART_GUTTER_SIZE : 0);
		this.projectPartFrameInsets();
		if (this.grid.width > 0 && this.grid.height > 0) {
			this.layout(new Dimension(this.grid.width, this.grid.height));
		}
	}

	setActivityBarLocation(location: ActivityBarPosition): void {
		if (this.activityBarLocation === location) return;
		this.activityBarLocation = location;
		this.domNode.classList.toggle('activitybar-absent', location !== ActivityBarPosition.DEFAULT);
		// The vertical slot already exists. Keep other Parts mounted to preserve editor focus and state.
		this.updatePartsVisibility(['activitybar'], location === ActivityBarPosition.DEFAULT);
	}

	setSideBarLocation(location: SideBarLocation): void {
		if (this.sideBarLocation === location) return;
		this.sideBarLocation = location;
		this.rebuildGrid();
	}

	getSideBarPosition(): Position {
		return this.sideBarLocation === 'left' ? Position.LEFT : Position.RIGHT;
	}

	getPanelPosition(): Position {
		return this.panelPosition;
	}

	setPanelPosition(position: Position): void {
		this.showPart('panel');
		if (this.panelPosition === position) return;
		const state = this.state;
		this.updatePanelPosition(position);
		if (this.panelSizeBeforeMaximize !== undefined)
			this.panelSizeBeforeMaximize = isHorizontal(position) ? state.panel.height : state.panel.width;
		this.rebuildGrid({ ...state, panel: { ...state.panel, position } });
		this.saveState();
		this.panelPositionEmitter.fire(positionToString(position));
	}

	private updatePanelPosition(position: Position): void {
		if (this.panelPosition === position) return;
		this.view('panel').part.domNode.classList.replace(positionToString(this.panelPosition), positionToString(position));
		this.panelPosition = position;
	}

	private panelDimension(size: number): Dimension {
		const current = this.getPartSize('panel');
		return isHorizontal(this.panelPosition)
			? new Dimension(current.width, size)
			: new Dimension(size, current.height);
	}

	private rebuildGrid(restoredState?: WorkbenchLayoutState): void {
		const auxiliaryBarMaximized = this.isAuxiliaryBarMaximized();
		if (auxiliaryBarMaximized) this.setAuxiliaryBarMaximized(false);
		const state = restoredState ?? this.state;
		const visibleState = this.restoreChatWithEditor ? { ...state, chat: { ...state.chat, visible: false } } : state;
		this.replaceGrid(visibleState, this.isPartVisible('editor'));
		if (auxiliaryBarMaximized) this.setAuxiliaryBarMaximized(true);
	}

	private replaceGrid(state: WorkbenchLayoutState, editorVisible: boolean): void {
		const focused = this.domNode.ownerDocument.activeElement as HTMLElement | null;
		const focusedPart = focused && [...this.views.values()].find(view => view.part.domNode.contains(focused));
		const dimension = new Dimension(
			this.grid.width || getContainerDimension(this.domNode).width,
			this.grid.height || getContainerDimension(this.domNode).height,
		);
		this.installGrid(state, dimension, editorVisible, this.isPartVisible('banner'));
		this.layout(dimension);
		// The new Grid reparents the existing Parts and can blur a surviving input.
		if (focusedPart && focused?.isConnected && this.grid.isViewVisible(focusedPart)) {
			focused.focus({ preventScroll: true });
		} else if (focusedPart?.part === this.views.get('editor')?.part && this.isEditorHiddenByChat()) {
			this.focus();
		}
	}

	private installGrid(
		state: WorkbenchLayoutState,
		dimension: IDimension,
		editorVisible: boolean,
		bannerVisible = false,
	): void {
		const auxiliaryBarMaximized = this.isAuxiliaryBarMaximized();
		this.projectPartFrameInsets(
			!auxiliaryBarMaximized && state.sidebar.visible,
			auxiliaryBarMaximized || state.auxiliarybar.visible,
			!auxiliaryBarMaximized && state.agentSidebar.visible,
			!auxiliaryBarMaximized && state.panel.visible,
			!auxiliaryBarMaximized && state.chat.visible,
			!auxiliaryBarMaximized && editorVisible,
		);
		this.gridChangeHandle.clear();
		this.gridHandle.clear();
		this.grid = SerializableGrid.deserialize(
			this.domNode,
			createWorkbenchGridDescriptor(
				this.views,
				dimension,
				state,
				this.activityBarLocation,
				this.sideBarLocation,
				editorVisible,
				bannerVisible,
				auxiliaryBarMaximized,
			),
			{ fromJSON: data => this.view(parseWorkbenchPartId(data)) },
			{
				sashPresentation: gridGapSashPresentation(this.layoutStyle === 'modern' ? PART_GUTTER_SIZE : 0),
				edgeSnapping: true,
			},
		);
		this.gridHandle.value = this.grid;
		this.grid.setViewVisible(
			this.view('statusbar'),
			this.configurationService.getValue<boolean>(WorkbenchConfiguration.statusBarVisible) !== false,
		);
		this.gridChangeHandle.value = this.grid.onDidChange(() => {
			this.projectPartFrameInsets();
			this.publishPartVisibility();
			// A sash changes Part geometry without resizing the window.
			super.layout(new Dimension(this.grid.width, this.grid.height));
		});
	}

	/** Overlays can read offsets before Parts exist; the mounted Grid then owns titlebar geometry. */
	override get mainContainerOffset(): ILayoutOffsetInfo {
		if (!this.gridHandle.value) return { top: 0, quickInputTop: 0 };
		const titlebar = this.getPartSize('titlebar');
		return {
			top:
				(this.isPartVisible('titlebar') ? titlebar.height : 0) +
				(this.isPartVisible('banner') ? this.getPartSize('banner').height : 0),
			quickInputTop: 0,
		};
	}

	override layout(dimension: IDimension = getContainerDimension(this.mainContainer)): void {
		assertDimension(dimension);
		this.projectPartFrameInsets();
		this.grid.layout(dimension.width, dimension.height);
		this.publishPartVisibility();
		super.layout(dimension);
	}

	override focus(): void {
		const chat = this.views.get('chat')?.part;
		if (this.activeContainer === this.mainContainer && this.isEditorHiddenByChat() && chat instanceof ChatHostPart) {
			chat.focusContent();
			return;
		}
		super.focus();
	}

	get state(): WorkbenchLayoutState {
		if (this.auxiliaryBarRestoreState) return this.auxiliaryBarRestoreState.layout;
		const sidebar = this.getPartSize('sidebar');
		const auxiliarybar = this.getPartSize('auxiliarybar');
		const agentSidebar = this.getPartSize('agentSidebar');
		const chat = this.getPartSize('chat');
		const panel = this.getPartSize('panel');
		if (isHorizontal(this.panelPosition)) this.panelRestoredHeight = this.panelSizeBeforeMaximize ?? panel.height;
		else this.panelRestoredWidth = this.panelSizeBeforeMaximize ?? panel.width;
		return {
			version: 3,
			sidebar: { width: sidebar.width, visible: this.isPartVisible('sidebar') },
			auxiliarybar: { width: auxiliarybar.width, visible: this.isPartVisible('auxiliarybar') },
			agentSidebar: { width: agentSidebar.width, visible: this.isPartVisible('agentSidebar') },
			chat: {
				width: this.chatEditorRestoreWidth ?? chat.width,
				visible: this.isPartVisible('chat') || this.restoreChatWithEditor,
				editorHidden: this.isEditorHiddenByChat(),
			},
			panel: {
				position: this.panelPosition,
				width: this.panelRestoredWidth,
				height: this.panelRestoredHeight,
				visible: this.isPartVisible('panel'),
			},
		};
	}

	restoreState(value: unknown): void {
		const state = parseWorkbenchLayoutState(value);
		this.applyState(state);
		this.saveState();
	}

	/** Re-applies the layout state from the currently selected storage workspace. */
	restoreWorkspaceState(workbenchState: WorkbenchState = this.stateModel.workbenchState): void {
		this.stateModel.workbenchState = workbenchState;
		this.applyState(this.stateModel.state, this.stateModel.shouldMaximizeAuxiliaryBar);
		this.saveState();
	}

	isPartVisible(partId: WorkbenchPartId): boolean {
		if (partId === 'chat' && !this.views.has(partId)) return false;
		return this.grid.isViewVisible(this.view(partId));
	}

	isPanelMaximized(): boolean {
		return this.panelFillsEditorArea(this.isPartVisible('panel'), this.isPartVisible('editor'));
	}

	private panelFillsEditorArea(panelVisible: boolean, editorVisible: boolean): boolean {
		return panelVisible && !editorVisible && !this.isAuxiliaryBarMaximized() && !this.isEditorHiddenByChat();
	}

	isEditorHiddenByChat(): boolean {
		return this.chatEditorRestoreWidth !== undefined;
	}

	private setChatEditorRestoreWidth(width: number | undefined): void {
		this.chatEditorRestoreWidth = width;
		const part = this.views.get('chat')?.part;
		if (part instanceof ChatHostPart) part.fillsEditorArea = width !== undefined;
	}

	setEditorHiddenByChat(hidden: boolean): void {
		if (!hidden) {
			if (this.isEditorHiddenByChat()) this.showPart('editor');
			return;
		}
		if (!this.isPartVisible('chat') || !this.isPartVisible('editor')) return;
		const hadFocus = this.hasFocus('editor');
		this.setChatEditorRestoreWidth(this.getPartSize('chat').width);
		this.updatePartsVisibility(['editor'], false);
		const part = this.view('chat').part;
		if (hadFocus && part instanceof ChatHostPart) part.focusContent();
	}

	public isAuxiliaryBarMaximized(): boolean {
		return this.auxiliaryBarRestoreState !== undefined;
	}

	public toggleMaximizedAuxiliaryBar(): void {
		this.setAuxiliaryBarMaximized(!this.isAuxiliaryBarMaximized());
	}

	public setAuxiliaryBarMaximized(maximized: boolean): boolean {
		if (maximized === this.isAuxiliaryBarMaximized()) return false;
		if (maximized) {
			const layout = this.state;
			const editorVisible = this.isPartVisible('editor');
			this.setEditorHiddenByChat(false);
			this.updatePartsVisibility(['auxiliarybar'], true);
			this.auxiliaryBarRestoreState = { layout, editorVisible };
			// Bypass Panel close/reopen policy: this is a temporary layout, not a user closing the Panel.
			this.updatePartsVisibility(['sidebar', 'agentSidebar', 'panel', 'chat', 'editor'], false);
		} else {
			const restore = this.auxiliaryBarRestoreState!;
			this.auxiliaryBarRestoreState = undefined;
			const editorVisible = restore.editorVisible || restore.layout.chat.editorHidden;
			const chatVisible = restore.layout.chat.visible && !this.restoreChatWithEditor
				&& !this.configurationService.getValue<boolean>(ChatAIDisabledSettingId);
			this.updatePartsVisibility(['editor'], editorVisible);
			for (const partId of ['panel', 'sidebar', 'agentSidebar'] as const) {
				this.updatePartsVisibility([partId], restore.layout[partId].visible);
			}
			this.updatePartsVisibility(['chat'], chatVisible);
			for (const partId of ['sidebar', 'agentSidebar', 'auxiliarybar', 'chat'] as const) {
				this.setPartSize(partId, this.getPartSize(partId).with(restore.layout[partId].width));
			}
			if (editorVisible) {
				this.setPartSize(
					'panel',
					this.panelDimension(
						isHorizontal(this.panelPosition) ? restore.layout.panel.height : restore.layout.panel.width,
					),
				);
			}
			if (chatVisible && restore.layout.chat.editorHidden) this.setEditorHiddenByChat(true);
		}
		this.stateModel.auxiliaryBarWasLastMaximized = maximized;
		this.auxiliaryBarMaximizedEmitter.fire();
		return true;
	}

	toggleMaximizedPanel(): void {
		if (this.isPanelMaximized()) {
			this.showPart('editor');
		} else {
			this.showPart('panel');
			this.hidePart('editor');
		}
	}

	public showPart(partId: WorkbenchPartId): void {
		if (partId === 'chat' && !this.views.has('chat')) return;
		if (partId === 'editor' || partId === 'panel' || partId === 'sidebar' || partId === 'agentSidebar' || partId === 'chat') {
			this.setAuxiliaryBarMaximized(false);
		}
		if (partId === 'chat' && this.isPanelMaximized()) this.showPart('editor');
		const panelOpensMaximized = this.configurationService.getValue(WorkbenchConfiguration.panelOpensMaximized);
		const reopenMaximizedPanel =
			partId === 'panel' &&
			!this.isPartVisible('panel') &&
			(panelOpensMaximized === 'always' ||
				(panelOpensMaximized === 'preserve' && this.stateModel.panelWasLastMaximized));
		const panelSize = partId === 'editor' ? this.panelSizeBeforeMaximize : undefined;
		const chatWidth = partId === 'editor' ? this.chatEditorRestoreWidth : undefined;
		if (chatWidth !== undefined) this.setChatEditorRestoreWidth(undefined);
		this.setPartVisibility(partId, true);
		if (chatWidth !== undefined) this.setPartSize('chat', this.getPartSize('chat').with(chatWidth));
		if (partId === 'editor' && this.restoreChatWithEditor) {
			this.restoreChatWithEditor = false;
			this.updatePartsVisibility(['chat'], true);
		}
		if (panelSize !== undefined) {
			this.setPartSize('panel', this.panelDimension(panelSize));
			this.panelSizeBeforeMaximize = undefined;
		}
		if (reopenMaximizedPanel) {
			this.hidePart('editor');
		}
	}

	public hidePart(partId: WorkbenchPartId): void {
		const covered = this.auxiliaryBarRestoreState;
		if (covered && (partId === 'sidebar' || partId === 'agentSidebar' || partId === 'panel' || partId === 'chat')) {
			// The maximized Auxiliary Bar covers these Parts, but a close still updates the retained layout.
			this.auxiliaryBarRestoreState = {
				...covered,
				layout: { ...covered.layout, [partId]: { ...covered.layout[partId], visible: false } },
			};
			return;
		}
		if (partId === 'auxiliarybar') this.setAuxiliaryBarMaximized(false);
		const chatHadFocus = partId === 'chat' && this.hasFocus('chat');
		if (partId === 'chat') {
			this.restoreChatWithEditor = false;
			this.setEditorHiddenByChat(false);
		}
		if (partId === 'panel' && this.isPartVisible('panel')) {
			// Capture the closing state before restoring the editor and the ordinary Panel height.
			this.stateModel.panelWasLastMaximized = this.isPanelMaximized();
			if (this.isPanelMaximized()) {
				this.showPart('editor');
			}
		}
		if (partId === 'editor' && this.isPartVisible('panel') && (this.isPartVisible('editor') || this.isEditorHiddenByChat())) {
			this.setEditorHiddenByChat(false);
			const size = this.getPartSize('panel');
			this.panelSizeBeforeMaximize = isHorizontal(this.panelPosition) ? size.height : size.width;
			if (this.isPartVisible('chat')) {
				this.restoreChatWithEditor = true;
				// Cache Chat's ordinary width before removing the editor from the split.
				this.updatePartsVisibility(['chat', 'editor'], false);
				return;
			}
		}
		this.setPartVisibility(partId, false);
		if (chatHadFocus && this.isPartVisible('editor')) super.focus();
	}

	getPartSize(partId: WorkbenchPartId): Dimension {
		if (partId === 'chat' && !this.views.has(partId)) return new Dimension(this.stateModel.state.chat.width, 0);
		const size = this.grid.getViewSize(this.view(partId));
		return new Dimension(size.width, size.height);
	}

	public setPartSize(partId: WorkbenchPartId, size: ISize): void {
		assertDimension(size);
		if (partId === 'chat' && !this.views.has(partId)) return;
		this.grid.resizeView(this.view(partId), size);
	}

	private saveState(): void {
		this.stateModel.save(this.state);
	}

	private setPartVisibility(partId: WorkbenchPartId, visible: boolean): void {
		const chat = this.views.get('chat');
		if (!chat || (partId !== 'sidebar' && partId !== 'auxiliarybar' && partId !== 'agentSidebar')
			|| this.grid.width === 0 || this.grid.height === 0 || this.isPartVisible(partId) === visible
			|| !this.isPartVisible('chat') || !this.isPartVisible('editor')) {
			this.updatePartsVisibility([partId], visible);
			return;
		}

		const besideChat = () => this.getVisibleNeighborPart('chat', Direction.Left) === partId
			|| this.getVisibleNeighborPart('chat', Direction.Right) === partId;
		// Check adjacency while the side bar is visible. The grid gives the change
		// to the editor first, so transfer it to Chat within its width constraints.
		const wasBesideChat = !visible && besideChat();
		const editorWidth = this.getPartSize('editor').width;
		this.updatePartsVisibility([partId], visible);
		if (visible ? besideChat() : wasBesideChat) {
			const editorDelta = this.getPartSize('editor').width - editorWidth;
			if (editorDelta !== 0) {
				const width = Math.max(chat.minimumWidth, this.getPartSize('chat').width + editorDelta);
				this.grid.resizeView(chat, { width });
			}
		}
	}

	private applyState(state: WorkbenchLayoutState, auxiliaryBarMaximized = false): void {
		const previousPosition = this.panelPosition;
		const wasAuxiliaryBarMaximized = this.isAuxiliaryBarMaximized();
		const editorHiddenByChat = this.views.has('chat') && state.chat.visible && state.chat.editorHidden;
		this.updatePanelPosition(state.panel.position);
		this.panelRestoredWidth = state.panel.width;
		this.panelRestoredHeight = state.panel.height;
		this.panelSizeBeforeMaximize = undefined;
		this.restoreChatWithEditor = false;
		this.auxiliaryBarRestoreState = auxiliaryBarMaximized
			? { layout: state, editorVisible: !editorHiddenByChat }
			: undefined;
		this.setChatEditorRestoreWidth(!auxiliaryBarMaximized && editorHiddenByChat ? state.chat.width : undefined);
		this.replaceGrid(state, !editorHiddenByChat);
		if (previousPosition !== this.panelPosition) this.panelPositionEmitter.fire(positionToString(this.panelPosition));
		if (wasAuxiliaryBarMaximized !== auxiliaryBarMaximized) {
			this.stateModel.auxiliaryBarWasLastMaximized = auxiliaryBarMaximized;
			this.auxiliaryBarMaximizedEmitter.fire();
		}
	}

	private updatePartsVisibility(partIds: readonly WorkbenchPartId[], visible: boolean): void {
		const uniquePartIds = [...new Set(partIds)].filter(partId => partId !== 'chat' || this.views.has(partId));
		for (const partId of uniquePartIds) this.view(partId);
		this.projectPartFrameInsets(
			uniquePartIds.includes('sidebar') ? visible : this.isPartVisible('sidebar'),
			uniquePartIds.includes('auxiliarybar') ? visible : this.isPartVisible('auxiliarybar'),
			uniquePartIds.includes('agentSidebar') ? visible : this.isPartVisible('agentSidebar'),
			uniquePartIds.includes('panel') ? visible : this.isPartVisible('panel'),
			uniquePartIds.includes('chat') ? visible : this.isPartVisible('chat'),
			uniquePartIds.includes('editor') ? visible : this.isPartVisible('editor'),
		);
		const changed = uniquePartIds.filter(partId => this.isPartVisible(partId) !== visible);
		for (const partId of changed) {
			this.grid.setViewVisible(this.view(partId), visible);
		}
		this.publishPartVisibility();
	}

	private projectPartFrameInsets(
		sidebarVisible = this.isPartVisible('sidebar'),
		auxiliarybarVisible = this.isPartVisible('auxiliarybar'),
		agentSidebarVisible = this.isPartVisible('agentSidebar'),
		panelVisible = this.isPartVisible('panel'),
		chatVisible = this.isPartVisible('chat'),
		editorVisible = this.isPartVisible('editor'),
	): void {
		const metrics = this.layoutStyle === 'modern' ? modernWorkbenchLayoutMetrics : flatWorkbenchLayoutMetrics;
		// The sidebar owns the outer window inset whenever the vertical Activity Bar is hidden.
		const activityBarBesideSidebar = this.activityBarLocation === ActivityBarPosition.DEFAULT;
		const secondaryVisible = auxiliarybarVisible || agentSidebarVisible;
		const centralInsets =
			this.sideBarLocation === 'left'
				? {
					left: sidebarVisible ? metrics.partGutterHalf : metrics.partGutterHalf * 2,
					right: secondaryVisible ? metrics.partGutterHalf : metrics.windowRightEdgeInset,
				}
				: {
					left: secondaryVisible ? metrics.partGutterHalf : metrics.windowLeftEdgeInset,
					right: sidebarVisible ? metrics.partGutterHalf : metrics.windowRightEdgeInset,
				};
		this.view('sidebar').setFrameInsets({
			top: 0,
			right:
				this.sideBarLocation === 'left'
					? metrics.partGutterHalf
					: activityBarBesideSidebar
						? 0
						: metrics.windowRightEdgeInset,
			bottom: 0,
			left:
				this.sideBarLocation === 'right'
					? metrics.partGutterHalf
					: activityBarBesideSidebar
						? 0
						: metrics.windowLeftEdgeInset,
		});
		this.view('activitybar').setFrameInsets({
			top: 0,
			right: this.sideBarLocation === 'right' ? metrics.windowRightEdgeInset : 0,
			bottom: 0,
			left: this.sideBarLocation === 'left' ? metrics.windowLeftEdgeInset : 0,
		});
		this.view('auxiliarybar').setFrameInsets({
			top: 0,
			right:
				this.sideBarLocation === 'left'
					? agentSidebarVisible
						? metrics.partGutterHalf
						: metrics.windowRightEdgeInset
					: metrics.partGutterHalf,
			bottom: 0,
			left:
				this.sideBarLocation === 'right' && !agentSidebarVisible
					? metrics.windowLeftEdgeInset
					: metrics.partGutterHalf,
		});
		this.view('agentSidebar').setFrameInsets({
			top: 0,
			right: this.sideBarLocation === 'left' ? metrics.windowRightEdgeInset : metrics.partGutterHalf,
			bottom: 0,
			left: this.sideBarLocation === 'right' ? metrics.windowLeftEdgeInset : metrics.partGutterHalf,
		});
		const panel = this.view('panel');
		panel.part.domNode.classList.toggle(
			'has-separator',
			this.layoutStyle === 'flat' && !this.panelFillsEditorArea(panelVisible, editorVisible),
		);
		const panelLeft = panelVisible && this.panelPosition === Position.LEFT;
		const panelRight = panelVisible && this.panelPosition === Position.RIGHT;
		const panelTop = panelVisible && this.panelPosition === Position.TOP;
		const panelBottom = panelVisible && this.panelPosition === Position.BOTTOM;
		const chatOnRight = this.sideBarLocation === 'left';
		this.views.get('chat')?.setFrameInsets({
			top: panelTop ? metrics.partGutterHalf : 0,
			bottom: panelBottom ? metrics.partGutterHalf : 0,
			left: (chatOnRight ? editorVisible || panelLeft : panelLeft) ? metrics.partGutterHalf : centralInsets.left,
			right: (!chatOnRight ? editorVisible || panelRight : panelRight) ? metrics.partGutterHalf : centralInsets.right,
		});
		this.view('editor').setFrameInsets({
			top: panelTop ? metrics.partGutterHalf : 0,
			right: panelRight || (chatOnRight && chatVisible) ? metrics.partGutterHalf : centralInsets.right,
			bottom: panelBottom ? metrics.partGutterHalf : 0,
			left: panelLeft || (!chatOnRight && chatVisible) ? metrics.partGutterHalf : centralInsets.left,
		});
		panel.setFrameInsets({
			top: panelBottom ? metrics.partGutterHalf : 0,
			right: panelLeft ? metrics.partGutterHalf : centralInsets.right,
			bottom: panelTop ? metrics.partGutterHalf : 0,
			left: panelRight ? metrics.partGutterHalf : centralInsets.left,
		});
	}

	private publishPartVisibility(): void {
		for (const partId of this.views.keys()) {
			const visible = this.isPartVisible(partId);
			if (this.partVisibility.get(partId) === visible) continue;
			this.partVisibility.set(partId, visible);
			this._onDidChangePartVisibility.fire({ partId, visible });
		}
	}

	private view(partId: WorkbenchPartId): WorkbenchPartView {
		const view = this.views.get(partId);
		if (!view) throw new Error(`Unknown Workbench Part: ${partId}`);
		return view;
	}
}

function validateParts(parts: ReadonlyMap<WorkbenchPartId, Part>): void {
	const missing = workbenchPartIds.filter(partId => partId !== 'chat' && !parts.has(partId));
	if (missing.length > 0) {
		throw new TypeError(`Workbench layout is missing Parts: ${missing.join(', ')}`);
	}
}

function requiredPart(parts: ReadonlyMap<WorkbenchPartId, Part>, partId: WorkbenchPartId): Part {
	const part = parts.get(partId);
	if (!part) throw new Error(`Workbench Part is not registered: ${partId}`);
	return part;
}

function isSnappableWorkbenchPart(partId: WorkbenchPartId): boolean {
	return partId === 'sidebar' || partId === 'auxiliarybar' || partId === 'agentSidebar' || partId === 'panel' || partId === 'chat';
}

function createWorkbenchGridDescriptor(
	views: ReadonlyMap<WorkbenchPartId, WorkbenchPartView>,
	dimension: IDimension,
	state: WorkbenchLayoutState,
	activityBarLocation: ActivityBarPosition,
	sideBarLocation: SideBarLocation,
	editorVisible = true,
	bannerVisible = false,
	auxiliaryBarMaximized = false,
): SerializedGridDescriptor {
	const leaf = (
		partId: WorkbenchPartId,
		size: number,
		visible = true,
		priority: LayoutPriority = LayoutPriority.Normal,
	): SerializedGridDescriptor => {
		// Keep ordinary sizes in the descriptor even when the Auxiliary Bar covers these Parts.
		if (auxiliaryBarMaximized) {
			switch (partId) {
				case 'auxiliarybar': visible = true; break;
				case 'sidebar':
				case 'agentSidebar':
				case 'panel':
				case 'chat':
				case 'editor': visible = false; break;
			}
		}
		return { type: 'leaf', data: partId, size, visible, priority };
	};
	const titlebarHeight = requiredView(views, 'titlebar').minimumHeight;
	const bannerHeight = requiredView(views, 'banner').minimumHeight;
	const statusbarHeight = requiredView(views, 'statusbar').minimumHeight;
	const activitybarWidth = requiredView(views, 'activitybar').minimumWidth;
	const bodyHeight = Math.max(
		0,
		dimension.height - titlebarHeight - statusbarHeight - (bannerVisible ? bannerHeight : 0),
	);
	const panelHeight = state.panel.height;
	const editorHeight = Math.max(
		0,
		bodyHeight - (state.panel.visible && isHorizontal(state.panel.position) ? panelHeight : 0),
	);
	const centerWidth = Math.max(
		0,
		dimension.width -
		(activityBarLocation === ActivityBarPosition.DEFAULT ? activitybarWidth : 0) -
		(state.sidebar.visible ? state.sidebar.width : 0) -
		(state.auxiliarybar.visible ? state.auxiliarybar.width : 0) -
		(state.agentSidebar.visible ? state.agentSidebar.width : 0),
	);
	const primary: SerializedGridDescriptor[] =
		sideBarLocation === 'left'
			? [
				leaf('activitybar', activitybarWidth, activityBarLocation === ActivityBarPosition.DEFAULT),
				leaf('sidebar', state.sidebar.width, state.sidebar.visible),
			]
			: [
				leaf('sidebar', state.sidebar.width, state.sidebar.visible),
				leaf('activitybar', activitybarWidth, activityBarLocation === ActivityBarPosition.DEFAULT),
			];
	const secondary: SerializedGridDescriptor[] = [
		leaf('auxiliarybar', state.auxiliarybar.width, state.auxiliarybar.visible),
		leaf('agentSidebar', state.agentSidebar.width, state.agentSidebar.visible),
	];
	const horizontalPanel = isHorizontal(state.panel.position);
	const chatView = views.get('chat');
	const chatWidth = chatView && state.chat.visible ? Math.max(chatView.minimumWidth, state.chat.width) : state.chat.width;
	const contentWidth = Math.max(0, centerWidth - (!horizontalPanel && state.panel.visible ? state.panel.width : 0));
	const chat = chatView ? leaf('chat', !editorVisible && state.chat.editorHidden ? contentWidth : chatWidth, state.chat.visible) : undefined;
	const editor = leaf(
		'editor',
		horizontalPanel && !chat ? editorHeight : Math.max(0, contentWidth - (state.chat.visible && editorVisible ? chatWidth : 0)),
		editorVisible,
		EDITOR_LAYOUT_PRIORITY,
	);
	const panel = leaf('panel', horizontalPanel ? panelHeight : state.panel.width, state.panel.visible);
	const chatOnRight = sideBarLocation === 'left';
	const editorParts = chat ? (chatOnRight ? [editor, chat] : [chat, editor]) : [editor];
	const editorSection: SerializedGridDescriptor = chat ? {
		type: 'branch',
		orientation: Orientation.HORIZONTAL,
		size: editorHeight,
		priority: EDITOR_LAYOUT_PRIORITY,
		children: editorParts,
	} : editor;
	const center: SerializedGridDescriptor[] = horizontalPanel ? [{
		type: 'branch',
		orientation: Orientation.VERTICAL,
		size: centerWidth,
		priority: EDITOR_LAYOUT_PRIORITY,
		children: state.panel.position === Position.TOP ? [panel, editorSection] : [editorSection, panel],
	}] : state.panel.position === Position.LEFT ? [panel, ...editorParts] : [...editorParts, panel];
	return {
		type: 'branch',
		orientation: Orientation.VERTICAL,
		size: dimension.height,
		priority: LayoutPriority.Normal,
		children: [
			leaf('titlebar', titlebarHeight),
			leaf('banner', bannerHeight, bannerVisible),
			{
				type: 'branch',
				orientation: Orientation.HORIZONTAL,
				size: bodyHeight,
				priority: EDITOR_LAYOUT_PRIORITY,
				children:
					sideBarLocation === 'left'
						? [...primary, ...center, ...secondary]
						: [...secondary.slice().reverse(), ...center, ...primary],
			},
			leaf('statusbar', statusbarHeight),
		],
	};
}

function resolveInitialDimension(container: HTMLElement, dimension: IDimension | undefined): Dimension {
	if (dimension) {
		assertDimension(dimension);
		if (dimension.width > 0 && dimension.height > 0) {
			return new Dimension(dimension.width, dimension.height);
		}
	}
	const measured = getContainerDimension(container);
	return new Dimension(
		measured.width > 0 ? measured.width : DEFAULT_WORKSPACE_WINDOW_SIZE.width,
		measured.height > 0 ? measured.height : DEFAULT_WORKSPACE_WINDOW_SIZE.height,
	);
}

function parseWorkbenchPartId(value: unknown): WorkbenchPartId {
	if (typeof value === 'string' && workbenchPartIds.includes(value as WorkbenchPartId)) {
		return value as WorkbenchPartId;
	}
	throw new TypeError('Workbench Grid contains an unknown Part');
}

function requiredView(
	views: ReadonlyMap<WorkbenchPartId, WorkbenchPartView>,
	partId: WorkbenchPartId,
): WorkbenchPartView {
	const view = views.get(partId);
	if (!view) throw new Error(`Workbench Part view is not registered: ${partId}`);
	return view;
}

function assertDimension(dimension: IDimension): void {
	if (
		!Number.isFinite(dimension.width) ||
		dimension.width < 0 ||
		!Number.isFinite(dimension.height) ||
		dimension.height < 0
	) {
		throw new RangeError('Workbench layout dimensions must be non-negative and finite');
	}
}

function createDefaultWorkbenchLayoutState(
	parts: WorkbenchDefaultLayout['parts'] | undefined,
	dimension: IDimension,
	forceMaximized: boolean,
): WorkbenchLayoutState {
	if (parts !== undefined && !isRecord(parts)) {
		throw new TypeError('Workbench default layout Parts must be an object');
	}
	return {
		version: 3,
		sidebar: {
			width: Math.min(DEFAULT_SIDEBAR_WIDTH, dimension.width / 4),
			visible: defaultPartVisibility(parts, 'sidebar', true),
		},
		auxiliarybar: {
			width: forceMaximized
				? Math.max(DEFAULT_AUXILIARYBAR_WIDTH, dimension.width / 2)
				: Math.min(DEFAULT_AUXILIARYBAR_WIDTH, dimension.width / 4),
			visible: defaultPartVisibility(parts, 'auxiliarybar', true),
		},
		agentSidebar: {
			width: DEFAULT_AGENT_SIDEBAR_WIDTH,
			visible: defaultPartVisibility(parts, 'agentSidebar', false),
		},
		chat: {
			width: Math.min(DEFAULT_CHAT_WIDTH, dimension.width / 3),
			visible: defaultPartVisibility(parts, 'chat', false),
			editorHidden: false,
		},
		panel: {
			position: Position.BOTTOM,
			width: dimension.width / 4,
			height: dimension.height / 3,
			visible: defaultPartVisibility(parts, 'panel', true),
		},
	};
}

function validateWorkbenchDefaultLayout(defaultLayout: WorkbenchDefaultLayout | undefined): void {
	if (defaultLayout === undefined) return;
	if (!isRecord(defaultLayout)) {
		throw new TypeError('Workbench default layout must be an object');
	}
	if (defaultLayout.parts !== undefined && !isRecord(defaultLayout.parts)) {
		throw new TypeError('Workbench default layout Parts must be an object');
	}
	if (defaultLayout.force !== undefined && typeof defaultLayout.force !== 'boolean') {
		throw new TypeError('Workbench default layout force must be boolean');
	}
}

function defaultPartVisibility(
	parts: WorkbenchDefaultLayout['parts'] | undefined,
	partId: keyof NonNullable<WorkbenchDefaultLayout['parts']>,
	fallback: boolean,
): boolean {
	const value = parts?.[partId];
	if (value === undefined) return fallback;
	if (typeof value !== 'boolean') {
		throw new TypeError(`Workbench default layout ${partId} visibility must be boolean`);
	}
	return value;
}

function parseWorkbenchLayoutState(value: unknown): WorkbenchLayoutState {
	if (
		!isRecord(value) ||
		!isHorizontalLayoutRegionState(value.sidebar) ||
		!isHorizontalLayoutRegionState(value.auxiliarybar)
	) {
		throw new TypeError('Workbench layout state is invalid or unsupported');
	}
	if (
		isRecord(value.panel) &&
		((value.panel.position !== undefined && !isPanelPosition(value.panel.position)) ||
			(value.panel.width !== undefined && !isLayoutDimension(value.panel.width)))
	) {
		throw new TypeError('Workbench layout state is invalid or unsupported');
	}
	let panel: { readonly height: number; readonly visible: boolean; };
	let agentSidebar: { readonly width: number; readonly visible: boolean; };
	if (value.version === 1) {
		panel = { height: DEFAULT_PANEL_HEIGHT, visible: true };
		agentSidebar = { width: DEFAULT_AGENT_SIDEBAR_WIDTH, visible: false };
	} else if (value.version === 2 && isVerticalLayoutRegionState(value.panel)) {
		panel = value.panel;
		agentSidebar = { width: DEFAULT_AGENT_SIDEBAR_WIDTH, visible: false };
	} else if (
		value.version === 3 &&
		isVerticalLayoutRegionState(value.panel) &&
		isHorizontalLayoutRegionState(value.agentSidebar)
	) {
		panel = value.panel;
		agentSidebar = value.agentSidebar;
	} else {
		throw new TypeError('Workbench layout state is invalid or unsupported');
	}
	const chat = value.chat;
	const editorHidden = isRecord(chat) ? chat.editorHidden : undefined;
	if (chat !== undefined && (!isHorizontalLayoutRegionState(chat) || typeof editorHidden !== 'boolean')) {
		throw new TypeError('Workbench layout state is invalid or unsupported');
	}
	return {
		version: 3,
		sidebar: { width: value.sidebar.width, visible: value.sidebar.visible },
		auxiliarybar: { width: value.auxiliarybar.width, visible: value.auxiliarybar.visible },
		agentSidebar,
		chat: chat ? { ...chat, editorHidden: editorHidden === true } : { width: DEFAULT_CHAT_WIDTH, visible: false, editorHidden: false },
		panel: {
			position: readPanelPosition(isRecord(value.panel) ? value.panel.position : undefined),
			width:
				isRecord(value.panel) && isLayoutDimension(value.panel.width) ? value.panel.width : DEFAULT_PANEL_WIDTH,
			height: panel.height,
			visible: panel.visible,
		},
	};
}

/** Bridges Workbench layout semantics to the generic scoped storage service. */
class WorkbenchLayoutStateModel {
	constructor(
		private readonly storageService: IStorageService,
		public workbenchState: WorkbenchState,
		private readonly defaultLayout: WorkbenchDefaultLayout | undefined,
		public defaultPanelPosition: Position,
		private readonly initialDimension: IDimension,
		private readonly configurationService: IConfigurationService,
		readonly chatAvailable: boolean,
	) { }

	get auxiliaryBarWasLastMaximized(): boolean | undefined {
		const key = WorkbenchLayoutStorageKeys.AUXILIARYBAR_WAS_LAST_MAXIMIZED;
		return this.storageService.getBoolean(key.key, key.scope);
	}

	set auxiliaryBarWasLastMaximized(maximized: boolean) {
		storeLayoutValue(this.storageService, WorkbenchLayoutStorageKeys.AUXILIARYBAR_WAS_LAST_MAXIMIZED, maximized);
	}

	get shouldMaximizeAuxiliaryBar(): boolean {
		if (this.configurationService.getValue(WorkbenchConfiguration.secondarySideBarForceMaximized)) return true;
		const saved = this.auxiliaryBarWasLastMaximized;
		if (saved !== undefined) return saved;
		if (!this.storageService.isNew(StorageScope.WORKSPACE)) return false;
		const visibility = this.configurationService.getValue(WorkbenchConfiguration.secondarySideBarDefaultVisibility);
		return (
			visibility === 'maximized' ||
			(visibility === 'maximizedInWorkspace' && this.workbenchState !== WorkbenchState.EMPTY)
		);
	}

	private get defaultAuxiliaryBarVisible(): boolean {
		if (this.configurationService.getValue(WorkbenchConfiguration.secondarySideBarForceMaximized)) return true;
		const visibility = this.configurationService.getValue(WorkbenchConfiguration.secondarySideBarDefaultVisibility);
		if (visibility === 'hidden') return false;
		const configured = this.configurationService.inspect(WorkbenchConfiguration.secondarySideBarDefaultVisibility);
		if (
			!isConfigured(configured) &&
			configured.memoryValue === undefined &&
			this.storageService.getBoolean('workbench.layout.auxiliarybar.empty', StorageScope.PROFILE, false)
		) {
			return false;
		}
		// New profiles expose Chat even in an empty window, unless AI is disabled.
		if (
			this.storageService.isNew(StorageScope.APPLICATION) &&
			!this.configurationService.getValue<boolean>(ChatAIDisabledSettingId)
		)
			return true;
		return visibility === 'visible' || visibility === 'maximized' || this.workbenchState !== WorkbenchState.EMPTY;
	}

	private get defaultChatVisible(): boolean {
		const previousVisibility = this.configurationService.getValue(WorkbenchConfiguration.secondarySideBarDefaultVisibility);
		return previousVisibility !== 'hidden' && (previousVisibility === 'visible' || previousVisibility === 'maximized'
			|| this.workbenchState !== WorkbenchState.EMPTY || this.storageService.isNew(StorageScope.APPLICATION));
	}

	get panelWasLastMaximized(): boolean {
		const key = WorkbenchLayoutStorageKeys.PANEL_WAS_LAST_MAXIMIZED;
		return this.storageService.getBoolean(key.key, key.scope, false);
	}

	set panelWasLastMaximized(maximized: boolean) {
		storeLayoutValue(this.storageService, WorkbenchLayoutStorageKeys.PANEL_WAS_LAST_MAXIMIZED, maximized);
	}

	get state(): WorkbenchLayoutState {
		const storage = this.storageService;
		const forceMaximized = this.configurationService.getValue<boolean>(
			WorkbenchConfiguration.secondarySideBarForceMaximized,
		);
		const fallbackParts = {
			sidebar: this.workbenchState !== WorkbenchState.EMPTY && !forceMaximized,
			auxiliarybar: this.defaultAuxiliaryBarVisible,
			agentSidebar: false,
			chat: this.defaultChatVisible,
			panel: false,
		} as const satisfies NonNullable<WorkbenchDefaultLayout['parts']>;
		const parts = this.shouldApplyDefaultLayout(storage)
			? { ...fallbackParts, ...this.defaultLayout?.parts }
			: fallbackParts;
		const defaults = createDefaultWorkbenchLayoutState(parts, this.initialDimension, forceMaximized);
		const auxiliaryBarWidth = storage.getNumber(
			WorkbenchLayoutStorageKeys.AUXILIARYBAR_WIDTH.key,
			WorkbenchLayoutStorageKeys.AUXILIARYBAR_WIDTH.scope,
		);
		// Existing workspaces last showed Chat in the Auxiliary Bar. Once saved, Chat uses its own keys.
		const chatVisible = this.chatAvailable && !this.configurationService.getValue<boolean>(ChatAIDisabledSettingId) && this.storedVisibility(
			storage, WorkbenchLayoutStorageKeys.CHAT_VISIBLE.key, StorageScope.WORKSPACE,
			storage.getBoolean(WorkbenchLayoutStorageKeys.AUXILIARYBAR_VISIBLE.key, StorageScope.WORKSPACE, defaults.chat.visible),
			'chat',
		);
		return {
			version: 3,
			sidebar: {
				width: storedDimension(
					storage.getNumber(
						WorkbenchLayoutStorageKeys.SIDEBAR_WIDTH.key,
						WorkbenchLayoutStorageKeys.SIDEBAR_WIDTH.scope,
					),
					defaults.sidebar.width,
				),
				visible: this.storedVisibility(
					storage,
					WorkbenchLayoutStorageKeys.SIDEBAR_VISIBLE.key,
					WorkbenchLayoutStorageKeys.SIDEBAR_VISIBLE.scope,
					defaults.sidebar.visible,
					'sidebar',
				),
			},
			auxiliarybar: {
				width: storedDimension(
					auxiliaryBarWidth,
					defaults.auxiliarybar.width,
				),
				visible: this.storedVisibility(
					storage,
					WorkbenchLayoutStorageKeys.AUXILIARYBAR_VISIBLE.key,
					WorkbenchLayoutStorageKeys.AUXILIARYBAR_VISIBLE.scope,
					defaults.auxiliarybar.visible,
					'auxiliarybar',
				),
			},
			agentSidebar: {
				width: storedDimension(
					storage.getNumber(
						WorkbenchLayoutStorageKeys.AGENT_SIDEBAR_WIDTH.key,
						WorkbenchLayoutStorageKeys.AGENT_SIDEBAR_WIDTH.scope,
					),
					defaults.agentSidebar.width,
				),
				visible: this.storedVisibility(
					storage,
					WorkbenchLayoutStorageKeys.AGENT_SIDEBAR_VISIBLE.key,
					WorkbenchLayoutStorageKeys.AGENT_SIDEBAR_VISIBLE.scope,
					defaults.agentSidebar.visible,
					'agentSidebar',
				),
			},
			chat: {
				width: storedDimension(
					storage.getNumber(WorkbenchLayoutStorageKeys.CHAT_WIDTH.key, StorageScope.WORKSPACE),
					storedDimension(auxiliaryBarWidth, defaults.chat.width),
				),
				visible: chatVisible,
				editorHidden: chatVisible && storage.getBoolean(WorkbenchLayoutStorageKeys.CHAT_EDITOR_HIDDEN.key, StorageScope.WORKSPACE, false),
			},
			panel: {
				position: readPanelPosition(
					storage.getNumber(
						WorkbenchLayoutStorageKeys.PANEL_POSITION.key,
						WorkbenchLayoutStorageKeys.PANEL_POSITION.scope,
					),
					this.defaultPanelPosition,
				),
				width: storedDimension(
					storage.getNumber(
						WorkbenchLayoutStorageKeys.PANEL_WIDTH.key,
						WorkbenchLayoutStorageKeys.PANEL_WIDTH.scope,
					),
					defaults.panel.width,
				),
				height: storedDimension(
					storage.getNumber(
						WorkbenchLayoutStorageKeys.PANEL_HEIGHT.key,
						WorkbenchLayoutStorageKeys.PANEL_HEIGHT.scope,
					),
					defaults.panel.height,
				),
				visible: this.storedVisibility(
					storage,
					WorkbenchLayoutStorageKeys.PANEL_VISIBLE.key,
					WorkbenchLayoutStorageKeys.PANEL_VISIBLE.scope,
					defaults.panel.visible,
					'panel',
				),
			},
		};
	}

	private shouldApplyDefaultLayout(storage: IStorageService): boolean {
		return (
			this.defaultLayout !== undefined &&
			(this.defaultLayout.force === true || storage.isNew(StorageScope.WORKSPACE))
		);
	}

	private storedVisibility(
		storage: IStorageService,
		key: string,
		scope: StorageScope,
		fallback: boolean,
		partId: keyof NonNullable<WorkbenchDefaultLayout['parts']>,
	): boolean {
		if (this.defaultLayout?.force === true) {
			const forced = this.defaultLayout.parts?.[partId];
			if (forced !== undefined) return forced;
		}
		return storage.getBoolean(key, scope, fallback);
	}

	save(state: WorkbenchLayoutState): void {
		const storage = this.storageService;
		storeLayoutValue(storage, WorkbenchLayoutStorageKeys.PANEL_POSITION, state.panel.position);
		storeLayoutValue(storage, WorkbenchLayoutStorageKeys.PANEL_WIDTH, state.panel.width);
		storeLayoutValue(storage, WorkbenchLayoutStorageKeys.SIDEBAR_WIDTH, state.sidebar.width);
		storeLayoutValue(storage, WorkbenchLayoutStorageKeys.SIDEBAR_VISIBLE, state.sidebar.visible);
		storeLayoutValue(storage, WorkbenchLayoutStorageKeys.AUXILIARYBAR_WIDTH, state.auxiliarybar.width);
		storeLayoutValue(storage, WorkbenchLayoutStorageKeys.AUXILIARYBAR_VISIBLE, state.auxiliarybar.visible);
		storeLayoutValue(storage, WorkbenchLayoutStorageKeys.AGENT_SIDEBAR_WIDTH, state.agentSidebar.width);
		storeLayoutValue(storage, WorkbenchLayoutStorageKeys.AGENT_SIDEBAR_VISIBLE, state.agentSidebar.visible);
		if (this.chatAvailable) {
			storeLayoutValue(storage, WorkbenchLayoutStorageKeys.CHAT_WIDTH, state.chat.width);
			storeLayoutValue(storage, WorkbenchLayoutStorageKeys.CHAT_VISIBLE, state.chat.visible);
			storeLayoutValue(storage, WorkbenchLayoutStorageKeys.CHAT_EDITOR_HIDDEN, state.chat.editorHidden);
		}
		storeLayoutValue(storage, WorkbenchLayoutStorageKeys.PANEL_HEIGHT, state.panel.height);
		storeLayoutValue(storage, WorkbenchLayoutStorageKeys.PANEL_VISIBLE, state.panel.visible);
	}
}

interface WorkbenchLayoutStorageKey {
	readonly key: string;
	readonly scope: StorageScope;
	readonly target: StorageTarget;
}

const WorkbenchLayoutStorageKeys = {
	AUXILIARYBAR_WAS_LAST_MAXIMIZED: {
		key: 'workbench.layout.auxiliarybar.wasLastMaximized',
		scope: StorageScope.WORKSPACE,
		target: StorageTarget.MACHINE,
	},
	SIDEBAR_WIDTH: {
		key: 'workbench.layout.sidebar.width',
		scope: StorageScope.PROFILE,
		target: StorageTarget.MACHINE,
	},
	SIDEBAR_VISIBLE: {
		key: 'workbench.layout.sidebar.visible',
		scope: StorageScope.WORKSPACE,
		target: StorageTarget.MACHINE,
	},
	AUXILIARYBAR_WIDTH: {
		key: 'workbench.layout.auxiliarybar.width',
		scope: StorageScope.PROFILE,
		target: StorageTarget.MACHINE,
	},
	AUXILIARYBAR_VISIBLE: {
		key: 'workbench.layout.auxiliarybar.visible',
		scope: StorageScope.WORKSPACE,
		target: StorageTarget.MACHINE,
	},
	AGENT_SIDEBAR_WIDTH: {
		key: 'workbench.layout.agentSidebar.width',
		scope: StorageScope.PROFILE,
		target: StorageTarget.MACHINE,
	},
	AGENT_SIDEBAR_VISIBLE: {
		key: 'workbench.layout.agentSidebar.visible',
		scope: StorageScope.WORKSPACE,
		target: StorageTarget.MACHINE,
	},
	CHAT_WIDTH: {
		key: 'workbench.layout.chat.width',
		scope: StorageScope.WORKSPACE,
		target: StorageTarget.MACHINE,
	},
	CHAT_VISIBLE: {
		key: 'workbench.layout.chat.visible',
		scope: StorageScope.WORKSPACE,
		target: StorageTarget.MACHINE,
	},
	CHAT_EDITOR_HIDDEN: {
		key: 'workbench.layout.chat.editorHidden',
		scope: StorageScope.WORKSPACE,
		target: StorageTarget.MACHINE,
	},
	PANEL_POSITION: {
		key: 'workbench.layout.panel.position',
		scope: StorageScope.WORKSPACE,
		target: StorageTarget.MACHINE,
	},
	PANEL_WIDTH: { key: 'workbench.layout.panel.width', scope: StorageScope.PROFILE, target: StorageTarget.MACHINE },
	PANEL_HEIGHT: { key: 'workbench.layout.panel.height', scope: StorageScope.PROFILE, target: StorageTarget.MACHINE },
	PANEL_VISIBLE: {
		key: 'workbench.layout.panel.visible',
		scope: StorageScope.WORKSPACE,
		target: StorageTarget.MACHINE,
	},
	PANEL_WAS_LAST_MAXIMIZED: {
		key: 'workbench.layout.panel.wasLastMaximized',
		scope: StorageScope.WORKSPACE,
		target: StorageTarget.MACHINE,
	},
} as const satisfies Record<string, WorkbenchLayoutStorageKey>;

function storeLayoutValue(storage: IStorageService, key: WorkbenchLayoutStorageKey, value: number | boolean): void {
	storage.store(key.key, value, key.scope, key.target);
}

function storedDimension(value: number | undefined, fallback: number): number {
	return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function isHorizontalLayoutRegionState(value: unknown): value is { readonly width: number; readonly visible: boolean; } {
	return isRecord(value) && isLayoutDimension(value.width) && typeof value.visible === 'boolean';
}

function isVerticalLayoutRegionState(value: unknown): value is { readonly height: number; readonly visible: boolean; } {
	return isRecord(value) && isLayoutDimension(value.height) && typeof value.visible === 'boolean';
}

function isLayoutDimension(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isPanelPosition(value: unknown): value is Position {
	return value === Position.LEFT || value === Position.RIGHT || value === Position.BOTTOM || value === Position.TOP;
}

function readPanelPosition(value: unknown, fallback = Position.BOTTOM): Position {
	return isPanelPosition(value) ? value : fallback;
}
