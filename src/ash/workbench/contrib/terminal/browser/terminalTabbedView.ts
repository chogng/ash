import { LayoutPriority } from '../../../../base/browser/ui/splitview/splitview.js';
import { Orientation } from '../../../../base/browser/ui/sash/sash.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { TerminalStorageKeys } from '../common/terminalStorageKeys.js';
import { TerminalLocation } from '../../../../platform/terminal/common/terminal.js';
import { Event } from '../../../../base/common/event.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { TerminalTabList, TerminalTabsListSizes } from './terminalTabsList.js';
import { localize } from '../../../../nls.js';
import { ITerminalService, ITerminalGroupService, TerminalDataTransfers } from './terminal.js';
import { SplitView, type IView } from '../../../../base/browser/ui/splitview/splitview.js';
import { h, addDisposableListener } from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { TerminalInstanceHover } from './terminalTooltip.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { TerminalContextKeys } from '../common/terminalContextKey.js';
import { IWorkbenchLayoutService, isHorizontal } from '../../../services/layout/browser/layoutService.js';

const MIN_TERMINAL_WIDTH = 120;
const TERMINAL_VIEW_INDEX = 0;
const TABS_VIEW_INDEX = 1;

/** Owns the split geometry beside persistent screens; the terminal list owns row interactions. */
export class TerminalTabbedView extends Disposable {
	readonly element: HTMLElement;
	private readonly splitView: SplitView<number>;
	private readonly tabList: TerminalTabList;
	private readonly keyboardHover = this._register(new MutableDisposable<DisposableStore>());
	readonly onDidFocusInstance: Event<void>;
	readonly terminalContainer: HTMLDivElement;
	private snapping = false;
	private resizingTabs = false;
	private readonly tabsNarrow;

	constructor(
		parentElement: HTMLElement,
		@ITerminalService private readonly terminalService: ITerminalService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IStorageService private readonly storage: IStorageService,
		@IContextKeyService contextKeys: IContextKeyService,
		@ITerminalGroupService private readonly groups: ITerminalGroupService,
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
	) {
		super();
		this.tabsNarrow = TerminalContextKeys.tabsNarrow.bindTo(contextKeys);
		this._register(toDisposable(() => this.tabsNarrow.reset()));
		this.tabList = this._register(instantiation.createInstance(TerminalTabList, parentElement));
		this.onDidFocusInstance = this.tabList.onDidFocusInstance;
		this.terminalContainer = h(parentElement.ownerDocument, 'div');
		this.terminalContainer.className = 'ash-terminal-widgets';
		this._register(addDisposableListener(this.terminalContainer, 'dragover', event => {
			if (event.dataTransfer?.types.includes(TerminalDataTransfers.Terminals.toLowerCase())) {
				event.preventDefault();
				event.dataTransfer.dropEffect = 'move';
			}
		}));
		this._register(addDisposableListener(this.terminalContainer, 'drop', event => {
			const encoded = event.dataTransfer?.getData(TerminalDataTransfers.Terminals);
			if (!encoded || encoded.length > 65536) return;
			let resources: unknown;
			try { resources = JSON.parse(encoded); } catch { return; }
			if (!Array.isArray(resources) || resources.length !== 1 || typeof resources[0] !== 'string') return;
			const source = this.terminalService.instances.find(candidate => candidate.resource?.toString() === resources[0]);
			const pane = (event.target as HTMLElement).closest<HTMLElement>('.ash-terminal-group-pane');
			const target = this.terminalService.instances.find(candidate => candidate.id === pane?.dataset.instanceId);
			if (!source || !target || source === target || !this.groups.getGroupForInstance(source)) return;
			event.preventDefault();
			event.stopPropagation();
			const bounds = pane!.getBoundingClientRect();
			const before = isHorizontal(layoutService.getPanelPosition())
				? event.clientX < bounds.left + bounds.width / 2
				: event.clientY < bounds.top + bounds.height / 2;
			this.groups.moveInstance(source, target, before ? 'before' : 'after');
		}));
		const host = h(parentElement.ownerDocument, 'div');
		this.splitView = this._register(new SplitView<number>(host, { proportionalLayout: false, orientation: Orientation.HORIZONTAL }));
		this.element = this.splitView.el;
		this.element.classList.add('ash-terminal-tabs-layout');
		this.splitView.addView(splitViewItem(this.terminalContainer, MIN_TERMINAL_WIDTH, Number.POSITIVE_INFINITY, LayoutPriority.High), { type: 'distribute' });
		this.splitView.addView(splitViewItem(this.tabList.element, TerminalTabsListSizes.NarrowViewWidth, TerminalTabsListSizes.MaximumWidth, LayoutPriority.Low), this.savedTabsWidth());
		const sash = this.splitView.sashes[TERMINAL_VIEW_INDEX];
		sash?.element.setAttribute('aria-label', localize('terminal.tabs.resize', 'Resize terminal instance list'));
		if (sash) {
			this._register(sash.onDidStart(() => { this.resizingTabs = true; }));
			this._register(sash.onDidEnd(() => { this.resizingTabs = false; }));
		}
		this._register(this.splitView.onDidChangeViewSizes(() => this.updateTabsWidth()));
		this._register(this.splitView.onDidSashChange(() => {
			if (this.splitView.isViewVisible(TABS_VIEW_INDEX)) {
				this.storage.store(TerminalStorageKeys.TabsListWidthHorizontal,
					Math.round(this.splitView.getViewSize(TABS_VIEW_INDEX)), StorageScope.WORKSPACE, StorageTarget.MACHINE);
			}
		}));
		parentElement.append(this.element);
		this._register(terminalService.onDidChangeInstances(() => this.updateVisibility()));
		this.updateVisibility();
		this.updateTabsWidth();
	}

	layout(width: number, height: number): void {
		// Hidden panels report zero bounds; do not shrink and persist the user's tab width.
		if (width <= 0 || height <= 0) return;
		this.splitView.layout(width, height);
		// Resize observers can run before the sash commits its new width to storage.
		if (!this.resizingTabs && this.splitView.isViewVisible(TABS_VIEW_INDEX)) {
			this.splitView.resizeView(TABS_VIEW_INDEX, this.savedTabsWidth());
		}
		this.updateTabsWidth();
	}

	focusHover(): void {
		if (this.splitView.isViewVisible(TABS_VIEW_INDEX)) {
			this.tabList.focusHover();
			return;
		}
		const instance = this.groups.activeGroup?.activeInstance;
		if (!instance) return;
		// A single terminal can have neither a visible row nor a title button.
		// This command-only card lives until it is hidden, then removes its listeners.
		this.keyboardHover.clear();
		const lifetime = new DisposableStore();
		this.keyboardHover.value = lifetime;
		const document = this.terminalContainer.ownerDocument;
		const focusSource = document.activeElement as HTMLElement | null;
		const card = lifetime.add(this.instantiation.createInstance(TerminalInstanceHover, this.terminalContainer, instance));
		lifetime.add(card.onDidHide(() => {
			this.keyboardHover.clear();
			if (document.activeElement === document.body && focusSource?.isConnected) focusSource.focus();
		}));
		card.focus();
	}

	private updateVisibility(): void {
		this.splitView.setViewVisible(TABS_VIEW_INDEX, this.terminalService.instances.filter(instance => instance.target !== TerminalLocation.Editor).length > 1);
		this.updateTabsWidth();
	}

	private updateTabsWidth(): void {
		if (this.snapping) return;
		if (!this.splitView.isViewVisible(TABS_VIEW_INDEX)) {
			this.tabsNarrow.set(false);
			return;
		}
		const width = this.splitView.getViewSize(TABS_VIEW_INDEX);
		const snappedWidth = width < TerminalTabsListSizes.MidpointViewWidth
			? TerminalTabsListSizes.NarrowViewWidth
			: width < TerminalTabsListSizes.WideViewMinimumWidth
				? TerminalTabsListSizes.WideViewMinimumWidth
				: width;
		if (snappedWidth !== width) {
			this.snapping = true;
			this.splitView.resizeView(TABS_VIEW_INDEX, snappedWidth);
			this.snapping = false;
		}
		this.updateTabsPresentation(snappedWidth);
	}

	private savedTabsWidth(): number {
		const width = this.storage.getNumber(TerminalStorageKeys.TabsListWidthHorizontal, StorageScope.WORKSPACE);
		return width !== undefined && Number.isFinite(width) && width >= TerminalTabsListSizes.NarrowViewWidth && width <= TerminalTabsListSizes.MaximumWidth
			? width : TerminalTabsListSizes.DefaultWidth;
	}

	private updateTabsPresentation(width: number): void {
		this.tabList.layout(undefined, width);
		this.tabsNarrow.set(width < TerminalTabsListSizes.MidpointViewWidth);
	}
}

function splitViewItem(element: HTMLElement, minimumSize: number, maximumSize: number, priority: LayoutPriority): IView<number> {
	return {
		element,
		onDidChange: Event.None,
		minimumSize,
		maximumSize,
		priority,
		layout() { },
	};
}
