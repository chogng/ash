import { PART_GRID_TOP_STRIP_CLASS } from './partGridClass.js';
import type { IResourceEditorInput, IEditorPane, EditorTabsMode, GroupIdentifier } from '../../../common/editor.js';
import './media/editorTitleControl.css';
import { DragAndDropObserver } from '../../../../base/browser/dnd.js';
import { DndCssClasses } from '../../../../base/browser/ui/dnd/dnd.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { autorun } from '../../../../base/common/observable.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry, type IRegisteredConfiguration } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { EditorLabelFormatConfiguration, EditorNewTabButtonConfiguration, EditorShowIconsConfiguration, EditorTabSizingConfiguration, EditorTabSizingFixedMaxWidthConfiguration, EditorTabSizingFixedMinWidthConfiguration, EditorTabsModeConfiguration } from '../../../common/configuration.js';
import { NewTabButtonVisible } from './newTabButton.js';

import type { FileElement } from './breadcrumbsModel.js';
import { EditorHeaderControl, type EditorHeaderActions } from './editorHeaderControl.js';
import type { IBreadcrumbsService } from './breadcrumbs.js';
import type { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import type { DocumentSymbol } from '../../../../editor/common/languages.js';
import type { Range } from '../../../../editor/common/core/range.js';

import { EditorTabsControl, getEditorTabDropEffect, type EditorTabDescriptor, type EditorTabsDelegate } from './editorTabsControl.js';
import { MultiRowEditorControl } from './multiRowEditorTabsControl.js';
import { NoEditorTabsControl } from './noEditorTabsControl.js';
import { SingleEditorTabsControl } from './singleEditorTabsControl.js';
import { h, type IDimension } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import type { EditorGroupModel } from '../../../common/editor/editorGroupModel.js';
import type { IEditorPaneDescriptor } from '../../editor.js';

import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IEditorGroupViewOptions, IEditorTabStripProjection } from './editor.js';
import { editorTabPointerDrag, isEditorTabCopyRequested } from './editorTabDragAndDrop.js';

/** Hosts one group's Editor tabs and header in their shared title layout. */
export class EditorTitleControl extends Disposable {
	static readonly HEIGHT = 35;

	readonly domNode: HTMLDivElement;
	readonly tabStrip?: HTMLDivElement;
	private readonly localTabRow?: HTMLDivElement;
	readonly headerElement: HTMLDivElement;
	private readonly headerLabel?: HTMLSpanElement;
	private readonly sizeEmitter = this._register(new Emitter<void>());
	readonly onDidChangeSize: Event<void> = this.sizeEmitter.event;
	private readonly lockIndicator?: HTMLSpanElement;
	private readonly delegate: EditorTabsDelegate;
	private readonly tabsSlot = this._register(new MutableDisposable<EditorTabsControl>());
	private readonly rowsListener = this._register(new MutableDisposable());
	private tabsMode: EditorTabsMode;
	private readonly header: EditorHeaderControl;
	private editors: readonly EditorTabDescriptor[] = [];
	private selectedIds: ReadonlySet<string> | undefined;
	private activeInput: IResourceEditorInput | undefined;
	private titleVisible = true;
	private paneTitle: IEditorPane['editorTitlePresentation'];
	private hasTitle: boolean;

	constructor(
		container: HTMLElement,
		delegate: EditorTabsDelegate,
		private readonly model: EditorGroupModel,
		titleActions: EditorHeaderActions | undefined,
		configurationService: IConfigurationService | undefined,
		onSelectBreadcrumb: ((element: FileElement) => void) | undefined,
		group: GroupIdentifier | undefined,
		breadcrumbsService: IBreadcrumbsService | undefined,
		languageFeatures: ILanguageFeaturesService | undefined,
		showSymbolPicker: ((symbols: readonly DocumentSymbol[], selected: DocumentSymbol, reveal: (range: Range) => void) => void) | undefined,
		private readonly viewOptions: IEditorGroupViewOptions = {},
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this.tabsMode = model.editorLimit === 1 ? 'single' : viewOptions.tabsMode ?? configurationService?.getValue<EditorTabsMode>(EditorTabsModeConfiguration) ?? configurationDefault<EditorTabsMode>(EditorTabsModeConfiguration);
		const ownerDocument = container.ownerDocument;
		this.domNode = h(ownerDocument, 'div');
		this.domNode.className = 'ash-editor-title-control';
		container.append(this.domNode);
		this.headerElement = h(ownerDocument, 'div');
		this.headerElement.className = `ash-editor-tabs-and-actions ${PART_GRID_TOP_STRIP_CLASS}`;
		if (viewOptions.separateTabRow) {
			this.localTabRow = h(ownerDocument, 'div', { className: `ash-editor-local-tabs ${PART_GRID_TOP_STRIP_CLASS}` });
			this.domNode.append(this.localTabRow);
		}
		this.domNode.append(this.headerElement);
		// The IDE uses the trailing actions slot so an empty menu leaves the tab layout unchanged.
		const addTabMenu = viewOptions.menuIds?.tabsBarAddTab;
		if (viewOptions.showHeader || (addTabMenu && addTabMenu !== MenuId.EditorTabsBarAddTab)) {
			this.tabStrip = h(ownerDocument, 'div', { className: 'ash-editor-tab-strip' });
			if (viewOptions.overlayTabClose) this.tabStrip.classList.add('ash-tab-list-overlay-close');
			(this.localTabRow ?? this.headerElement).append(this.tabStrip);
			const context = titleActions?.contextKeyService?.createScoped(this.tabStrip);
			if (context) this._register(context);
			this._register(toDisposable(() => this.tabStrip?.remove()));
		}
		this.delegate = this.tabStrip && delegate.overflowMenu
			? { ...delegate, overflowResizeTargets: [this.tabStrip, this.localTabRow ?? this.headerElement] }
			: delegate;
		if (viewOptions.showHeader) {
			this.headerLabel = h(ownerDocument, 'span', { className: 'ash-editor-header-label' });
			(this.tabStrip ?? this.headerElement).append(this.headerLabel);
		}
		this.tabsSlot.value = this.createTabsControl(this.tabsMode);
		this.header = this._register(this.instantiationService.createInstance(EditorHeaderControl,
			this.domNode,
			this.headerElement,
			titleActions,
			configurationService,
			onSelectBreadcrumb,
			group,
			breadcrumbsService,
			languageFeatures,
			showSymbolPicker,
			viewOptions,
			this.tabStrip,
		));
		if (this.header.addTabElement) this.registerAddTabDropTarget(this.header.addTabElement);
		if (viewOptions.lockIndicator !== 'hidden') {
			this.lockIndicator = h(ownerDocument, 'span', { className: 'ash-editor-group-lock-indicator' });
			this.lockIndicator.hidden = true;
			this.headerElement.append(this.lockIndicator);
		}
		this._register(this.header.onDidChangeHeight(() => this.sizeEmitter.fire()));
		if (viewOptions.headerRowHeight) {
			this._register(autorun(reader => {
				const height = viewOptions.headerRowHeight!.read(reader);
				for (const node of [this.domNode, this.headerElement]) {
					if (height === undefined) node.style.removeProperty('--ash-pane-titleHeight');
					else node.style.setProperty('--ash-pane-titleHeight', `${height}px`);
				}
				this.sizeEmitter.fire();
			}));
		}
		if (configurationService) {
			const newTabButton = addTabMenu === MenuId.EditorTabsBarAddTab && titleActions?.contextKeyService
				? NewTabButtonVisible.bindTo(titleActions.contextKeyService) : undefined;
			const updateNewTabButton = () => newTabButton?.set(this.tabsMode === 'multiple' && configurationService.getValue<boolean>(EditorNewTabButtonConfiguration));
			updateNewTabButton();
			this._register(configurationService.onDidChangeConfiguration(event => {
				if (!viewOptions.tabsMode && model.editorLimit !== 1 && event.affectsConfiguration(EditorTabsModeConfiguration)) {
					this.tabsMode = configurationService.getValue<EditorTabsMode>(EditorTabsModeConfiguration);
					this.tabsSlot.value = this.createTabsControl(this.tabsMode);
					this.tabs.setEditors(this.editors, this.activeInput, this.selectedIds);
					this.updateRows();
					this.sizeEmitter.fire();
				} else if (this.tabStrip && (
					event.affectsConfiguration(EditorTabSizingConfiguration)
					|| event.affectsConfiguration(EditorTabSizingFixedMinWidthConfiguration)
					|| event.affectsConfiguration(EditorTabSizingFixedMaxWidthConfiguration)
					|| event.affectsConfiguration(EditorLabelFormatConfiguration)
					|| event.affectsConfiguration(EditorShowIconsConfiguration)
				)) {
					this.sizeEmitter.fire();
				}
				if (event.affectsConfiguration(EditorNewTabButtonConfiguration) || event.affectsConfiguration(EditorTabsModeConfiguration)) {
					updateNewTabButton();
				}
			}));
		}
		this.hasTitle = model.editorLimit === 1 || !!viewOptions.showHeader;
		this.updateVisibility();
		this._register(toDisposable(() => this.domNode.remove()));
	}

	get height(): number {
		if (this.domNode.hidden) return 0;
		return this.tabsHeight + (this.paneTitle === 'toolbar' ? 0 : this.header.height);
	}

	get editorToolbarHost(): HTMLElement | undefined {
		return this.domNode.hidden ? undefined : this.header.editorToolbarHost;
	}

	/** A separate toolbar stays interactive even when the tab strip moves into the window title bar. */
	get groupDragHandle(): HTMLElement {
		return this.localTabRow ?? this.domNode;
	}

	get tabsHeight(): number {
		if (this.domNode.hidden) return 0;
		const rowHeight = this.viewOptions.headerRowHeight?.get()
			?? (this.viewOptions.showHeader ? EditorHeaderControl.HEIGHT : EditorTitleControl.HEIGHT);
		const tabsHeight = rowHeight * this.tabRows;
		if (!this.localTabRow) return Math.max(tabsHeight, this.header.toolbarRowHeight);
		const toolbarHeight = this.headerElement.hidden ? 0 : Math.max(rowHeight, this.header.toolbarRowHeight);
		return (this.localTabRow.hidden ? 0 : tabsHeight) + toolbarHeight;
	}

	private get tabRows(): number {
		return this.paneTitle === 'toolbar' || !(this.tabs instanceof MultiRowEditorControl) ? 1 : this.tabs.rowCount;
	}

	setVisible(visible: boolean): boolean {
		if (this.titleVisible === visible) return false;
		this.titleVisible = visible;
		this.updateVisibility();
		return true;
	}

	private get hostEditorActions(): boolean {
		return !!this.activeInput && this.viewOptions.hostEditorActionsWithTabs?.(this.activeInput) === true;
	}

	getSingleRowTabStripSize(projection?: IEditorTabStripProjection, active = this.activeInput): IDimension | undefined {
		const strip = this.tabStrip;
		if (!strip || strip.hidden) return undefined;
		const rows = this.tabRows;
		if (rows > 1) {
			if (!projection) return undefined;
			// New splits open ordinary tabs. A retained strip only needs two
			// rows if it will still contain both sticky and ordinary tabs.
			if (!projection.newGroup) {
				const kept = new Set(projection.inputs);
				const tabs = this.editors.filter(tab => kept.has(tab.input));
				if (tabs.some(tab => tab.sticky) && tabs.some(tab => !tab.sticky)) return undefined;
			}
		}

		const ownerWindow = strip.ownerDocument.defaultView!;
		// After a move the newly active tab can still be in More Tabs until the
		// next TabList layout. Budget it even when its current box is empty.
		const activeTab = strip.querySelector<HTMLElement>('.ash-tab.checked') ?? strip.querySelector<HTMLElement>('.ash-tab:not([hidden])');
		const label = this.headerLabel?.hidden ? undefined : this.headerLabel;
		const addTab = this.header.addTabElement;
		const items = [activeTab ?? label, addTab].filter((item): item is HTMLElement => !!item && (item === activeTab || item.getClientRects().length > 0));
		if (!items.length) return undefined;

		const stripStyle = ownerWindow.getComputedStyle(strip);
		const gap = parseFloat(stripStyle.columnGap) || 0;
		const row = this.viewOptions.separateTabRow;
		const hostActions = active && this.viewOptions.hostEditorActionsWithTabs?.(active);
		const actionsWidth = row ? row.hostedActionsWidth({
			style: stripStyle,
			button: addTab?.getBoundingClientRect().width ?? 0,
			layout: this.header.layoutActionsWidth,
			editor: hostActions ? (active === this.activeInput ? this.header.editorActionsWidth : 0) : undefined,
			split: !!projection,
		}) : hostActions ? this.header.editorActionsWidth : 0;
		let width = gap * (items.length - 1) + (actionsWidth ? actionsWidth + gap : 0);
		let height = this.tabs.domNode.getBoundingClientRect().height / rows;
		for (const item of items) {
			const bounds = item.getBoundingClientRect();
			if (item === activeTab) {
				const style = ownerWindow.getComputedStyle(item);
				const tabHeight = bounds.height || parseFloat(style.height) || addTab?.getBoundingClientRect().height || 0;
				// A fit tab's current width depends on its siblings and the previous host.
				// Use the destination's readability budget even for a hidden active tab.
				width += row && item.closest('.ash-tab-list-sizing-fit') ? row.minimumHostedTabWidth(tabHeight)
					: parseFloat(style.getPropertyValue('--ash-tab-list-fixed-min-width')) || parseFloat(style.minWidth) || bounds.width;
				const bar = item.parentElement;
				if (bar) width += parseFloat(ownerWindow.getComputedStyle(bar).paddingLeft) || 0;
				// Reserve the square overflow action even while the wider local row fits all tabs.
				if (this.viewOptions.tabOverflow === 'menu' && (projection?.inputs.length ?? this.editors.length) > 1) width += tabHeight + gap;
			} else {
				width += item === label ? Math.max(bounds.width, item.scrollWidth) : bounds.width;
			}
			height = Math.max(height, bounds.height);
		}
		return { width, height };
	}

	get tabsHosted(): boolean {
		return !!this.tabStrip && this.tabStrip.parentElement !== (this.localTabRow ?? this.headerElement);
	}

	setTabStripHost(host: HTMLElement | undefined): void {
		const strip = this.tabStrip;
		const target = host ?? this.localTabRow ?? this.headerElement;
		if (!strip || strip.parentElement === target) return;
		const previousHeight = this.height;
		const focused = strip.ownerDocument.activeElement as HTMLElement | null;
		const restoreFocus = strip.contains(focused);
		strip.classList.toggle('ash-editor-tab-strip-hosted', !!host);
		this.domNode.classList.toggle('ash-editor-title-tabs-hosted', !!host);
		target.prepend(strip);
		this.updateVisibility();
		if (restoreFocus && focused?.isConnected) focused.focus({ preventScroll: true });
		if (this.localTabRow || this.hostEditorActions || this.height !== previousHeight) this.sizeEmitter.fire();
	}

	setEditorTypes(choices: readonly IEditorPaneDescriptor[], select: (id: string) => Promise<unknown>): void {
		this.header.setEditorTypes(choices, select);
	}

	setLocked(locked: boolean): void {
		if (!this.lockIndicator) return;
		this.lockIndicator.hidden = !locked;
		this.lockIndicator.textContent = locked ? localize('workbench.editorGroupLocked', 'Locked') : '';
	}

	updateWorkingCopy(instanceId: string, isDirty: boolean, hasExternalChange: boolean): void {
		const tab = this.editors.find(item => item.instanceId === instanceId);
		if (!tab || (tab.isDirty === isDirty && tab.hasExternalChange === hasExternalChange)) return;
		const updated = { ...tab, isDirty, hasExternalChange };
		this.editors = this.editors.map(item => item === tab ? updated : item);
		this.tabs.updateWorkingCopy(updated);
	}

	setEditors(
		editors: readonly EditorTabDescriptor[],
		activeInput: IResourceEditorInput | undefined,
		activePane?: IEditorPane,
		selectedIds?: ReadonlySet<string>,
	): void {
		const previousHeight = this.height;
		const wasHidden = this.domNode.hidden;
		this.editors = editors;
		this.selectedIds = selectedIds;
		this.activeInput = activeInput;
		this.paneTitle = activePane?.editorTitlePresentation;
		this.tabs.setEditors(editors, activeInput, selectedIds);
		this.header.setInput(activeInput, activePane);
		// Single-content hosts retain their group controls even without an editor.
		this.hasTitle = (this.viewOptions.showHeader || this.model.editorLimit === 1 || editors.length > 0)
			&& !(editors.length === 1 && this.paneTitle === 'hidden');
		this.updateVisibility();
		if (this.domNode.hidden !== wasHidden || this.height !== previousHeight) this.sizeEmitter.fire();
	}

	private updateVisibility(): void {
		const toolbarOnly = this.paneTitle === 'toolbar';
		const visible = this.titleVisible && this.hasTitle && !toolbarOnly;
		const hostActions = this.tabsHosted && visible && this.hostEditorActions;
		const showHeader = !hostActions && ((!this.localTabRow && !this.tabsHosted) || this.viewOptions.showHeaderFor?.(this.activeInput) !== false);
		this.domNode.classList.toggle('ash-editor-title-toolbar-only', toolbarOnly);
		if (this.localTabRow) this.localTabRow.hidden = !visible || this.tabsHosted;
		this.headerElement.hidden = !toolbarOnly && (!visible || !showHeader);
		this.domNode.hidden = this.headerElement.hidden && (!this.localTabRow || this.localTabRow.hidden);
		const handle = this.groupDragHandle;
		if (handle.hasAttribute('draggable')) handle.draggable = !handle.hidden && !toolbarOnly;
		if (this.tabStrip) this.tabStrip.hidden = !visible;
		if (this.localTabRow || this.viewOptions.hostEditorActionsWithTabs) {
			const host = hostActions || (this.localTabRow && !toolbarOnly);
			this.header.setActionsHost(host ? this.tabStrip?.parentElement ?? undefined : undefined, hostActions);
		}
		this.updateRows();
	}

	private updateRows(): void {
		if (this.headerLabel) {
			const hasTabs = this.tabsMode === 'single'
				? this.activeInput !== undefined
				: this.tabsMode === 'multiple' && this.editors.length > 0;
			const label = this.activeInput?.label ?? this.viewOptions.emptyHeaderLabel ?? '';
			this.headerLabel.hidden = hasTabs || !label;
			if (this.headerLabel.textContent !== label) this.headerLabel.textContent = label;
		}
		const tabs = this.tabRows;
		if (this.localTabRow) {
			this.localTabRow.style.setProperty('--ash-editor-tab-rows', String(tabs));
			const rows = (this.localTabRow.hidden ? 0 : tabs) + (this.headerElement.hidden ? 0 : 1);
			this.domNode.style.setProperty('--ash-editor-tab-rows', String(rows));
		} else {
			this.domNode.style.setProperty('--ash-editor-tab-rows', String(this.headerElement.hidden ? 0 : tabs));
		}
	}

	private registerAddTabDropTarget(element: HTMLElement): void {
		const clearFeedback = (): void => { element.classList.remove(DndCssClasses.DropBefore); };
		// Add Tab sits outside the tab list but shares its end insertion point.
		this._register(editorTabPointerDrag.registerTarget(element, {
			onDragOver: event => {
				if (getEditorTabDropEffect(this.delegate, event) === 'none') return false;
				element.classList.add(DndCssClasses.DropBefore);
				return true;
			},
			onDragLeave: clearFeedback,
			onDrop: event => this.delegate.drop(undefined, 'after', isEditorTabCopyRequested(event)),
		}));
		this._register(new DragAndDropObserver(element, {
			onDragOver: event => {
				const effect = getEditorTabDropEffect(this.delegate, event);
				element.classList.toggle(DndCssClasses.DropBefore, effect !== 'none');
				if (event.dataTransfer) event.dataTransfer.dropEffect = effect;
			},
			onDragLeave: clearFeedback,
			onDrop: event => {
				clearFeedback();
				const local = this.delegate.isDragging();
				if (getEditorTabDropEffect(this.delegate, event) === 'none') return;
				event.preventDefault();
				event.stopPropagation();
				if (local) this.delegate.drop(undefined, 'after', isEditorTabCopyRequested(event));
				else this.delegate.dropExternal(event, undefined, 'after');
			},
		}));
	}

	private createTabsControl(mode: EditorTabsMode): EditorTabsControl {
		this.headerElement.classList.toggle('multiple', mode === 'multiple');
		const parent = this.tabStrip ?? this.headerElement;
		const firstAction = parent.querySelector(':scope > :is(.ash-editor-add-tab, .ash-editor-tabs-trailing, .ash-editor-header-primary, .ash-editor-title-actions)');
		const control = mode === 'single'
			? this.instantiationService.createInstance(SingleEditorTabsControl, parent, this.delegate, this.model)
			: mode === 'none'
				? new NoEditorTabsControl(parent)
				: this.instantiationService.createInstance(MultiRowEditorControl, parent, this.delegate, this.model);
		this.rowsListener.value = control instanceof MultiRowEditorControl
			? control.onDidChangeRows(() => {
				this.updateRows();
				this.sizeEmitter.fire();
			})
			: undefined;
		if (firstAction) parent.insertBefore(control.domNode, firstAction);
		return control;
	}

	private get tabs(): EditorTabsControl {
		const tabs = this.tabsSlot.value;
		if (!tabs) throw new ReferenceError('Editor tabs control is not available');
		return tabs;
	}
}

function configurationDefault<T>(key: string): T {
	const configuration = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfiguration(key) as IRegisteredConfiguration<T> | undefined;
	if (!configuration) throw new RangeError(`Unknown configuration: ${key}`);
	return configuration.defaultValue;
}
