import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isResourceDiffEditorInput, type IResourceEditorInput, type IEditorPane, type GroupIdentifier, type EditorTitleScrollbarSizing, type EditorTitleScrollbarVisibility } from '../../../common/editor.js';
import { h } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { localize } from '../../../../nls.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { Position } from '../../../../editor/common/core/position.js';
import type { Range } from '../../../../editor/common/core/range.js';
import type { DocumentSymbol } from '../../../../editor/common/languages.js';
import type { TextModel } from '../../../../editor/common/model/textModel.js';
import type { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { OutlineModel } from '../../../../editor/contrib/documentSymbols/browser/outlineModel.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { HiddenItemStrategy, WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { type IMenuService, MenuId } from '../../../../platform/actions/common/actions.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import {
	Extensions as ConfigurationExtensions,
	type IConfigurationRegistry,
	type IRegisteredConfiguration,
} from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { BreadcrumbsEnabledConfiguration, BreadcrumbsFilePathConfiguration, BreadcrumbsSymbolPathConfiguration, type BreadcrumbsPathMode, type IBreadcrumbsService } from './breadcrumbs.js';
import { EditorBreadcrumbsControl } from './breadcrumbsControl.js';
import { EditorAddTabControl } from './editorAddTabControl.js';
import { BreadcrumbsModel, type FileElement, type SymbolElement } from './breadcrumbsModel.js';

import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { EditorTitleScrollbarSizingConfiguration, EditorTitleScrollbarVisibilityConfiguration } from '../../../common/configuration.js';
import type { IEditorPaneDescriptor } from '../../editor.js';
import { createEditorTypeActions } from './editorTypePicker.js';
import { BreadcrumbsShowEditorTypeConfiguration } from './breadcrumbs.js';
import { EditorPane } from './editorPane.js';
import { EditorToolbar } from './editorToolbar.js';
import type { IEditorGroupViewOptions } from './editor.js';

export interface EditorHeaderActions {
	readonly menuService: IMenuService;
	readonly contextMenuProvider: IContextMenuProvider;
	readonly contextKeyService?: IContextKeyService;
}

/** Owns the actions and breadcrumbs alongside one group's editor tabs. */
export class EditorHeaderControl extends Disposable {
	public static readonly HEIGHT = 32;
	readonly addTabElement?: HTMLElement;
	private readonly heightEmitter = this._register(new Emitter<void>());
	readonly onDidChangeHeight: Event<void> = this.heightEmitter.event;
	private readonly breadcrumbs: EditorBreadcrumbsControl;
	private breadcrumbsEnabled: boolean;
	private filePath: BreadcrumbsPathMode;
	private symbolPath: BreadcrumbsPathMode;
	private activeInput: IResourceEditorInput | undefined;
	private activePane: IEditorPane | undefined;
	private outline: OutlineModel | null = null;
	private readonly symbolListeners = this._register(new DisposableStore());
	private readonly symbolRequest = this._register(new MutableDisposable<IDisposable>());
	private readonly paneActionsListener = this._register(new MutableDisposable<IDisposable>());
	readonly editorToolbarHost: HTMLElement | undefined;
	private measuredRowHeight = 0;
	private readonly editorMenu: MenuId;
	private readonly groupCommands?: EditorToolbar;
	private activeCommands?: EditorToolbar;
	private readonly fallback?: WorkbenchToolBar;
	private readonly menuListener = this._register(new MutableDisposable<IDisposable>());
	private editorTypes: readonly IEditorPaneDescriptor[] = [];
	private selectEditorType: ((id: string) => Promise<unknown>) | undefined;
	private showEditorType: boolean;
	private readonly headerRow: HTMLElement | undefined;
	private readonly layoutActions: EditorToolbar | undefined;
	private readonly hostEditorActionsWithTabs: boolean;

	constructor(
		private readonly titleContainer: HTMLElement,
		tabsRow: HTMLElement,
		private readonly actions: EditorHeaderActions | undefined,
		configurationService: IConfigurationService | undefined,
		onSelectBreadcrumb: ((element: FileElement) => void) | undefined,
		group: GroupIdentifier | undefined,
		breadcrumbsService: IBreadcrumbsService | undefined,
		private readonly languageFeatures: ILanguageFeaturesService | undefined,
		private readonly showSymbolPicker: ((symbols: readonly DocumentSymbol[], selected: DocumentSymbol, reveal: (range: Range) => void) => void) | undefined,
		viewOptions: IEditorGroupViewOptions = {},
		tabStrip: HTMLElement | undefined,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		if (viewOptions.showHeader) {
			// Retained group controls share the tab row, including when only Details is visible.
			this.headerRow = tabsRow;
			tabsRow.classList.add('ash-editor-group-header');
			titleContainer.classList.add('ash-editor-title-with-group-header');
		}
		const actionRow = this.headerRow ?? tabsRow;
		this.hostEditorActionsWithTabs = !!viewOptions.hostEditorActionsWithTabs;
		this.editorMenu = viewOptions.menuIds?.editorActions ?? MenuId.EditorTitle;
		const actionContext = group === undefined ? undefined : { groupId: group };
		const menuOptions = {
			contextMenuProvider: actions?.contextMenuProvider,
			contextKeyService: actions?.contextKeyService,
			ariaLabel: localize({ bundle: 'ash.regions', key: 'editorActions' }, 'Editor actions'),
			menuOptions: actionContext && { arg: actionContext },
		};
		const fixedOptions = { ...menuOptions, fixed: true, configureKeybinding: false, hiddenItemStrategy: HiddenItemStrategy.NoHide };
		if (actions) {
			const trailing = this._register(instantiationService.createInstance(EditorToolbar, actionRow, {
				...fixedOptions, className: 'ash-editor-tabs-trailing', highlightToggledItems: false,
			}));
			trailing.activate(MenuId.EditorTabsTrailing);
			if (viewOptions.menuIds?.tabsBarAddTab) {
				const menu = actions.menuService.createMenu(viewOptions.menuIds.tabsBarAddTab, actions.contextKeyService, { emitEventsForSubmenuChanges: true });
				const recent = viewOptions.menuIds.tabsBarAddTab === MenuId.EditorTabsBarAddTab
					? instantiationService.invokeFunction(accessor => accessor.get(IStorageService))
					: undefined;
				this.addTabElement = this._register(new EditorAddTabControl(tabStrip ?? trailing.element, menu, actions.contextMenuProvider, group, recent)).element;
			}
			if (viewOptions.menuIds?.headerPrimary && this.headerRow) {
				this._register(instantiationService.createInstance(EditorToolbar, actionRow, {
					...fixedOptions, actionContext, className: 'ash-editor-header-primary',
				})).activate(viewOptions.menuIds.headerPrimary);
			}
		}
		if (this.headerRow && viewOptions.showEditorToolbar) {
			const row = this.headerRow;
			const host = this.editorToolbarHost = h(titleContainer.ownerDocument, 'div', { className: 'ash-editor-pane-toolbar-host' });
			row.append(host);
			this._register(toDisposable(() => host.remove()));
			// Measure the entire row after layout, including wrapping toolbars. Reading
			// offsetHeight during menu updates would force layout for the whole window.
			const notifyHeightChange = this._register(new RunOnceScheduler(() => this.heightEmitter.fire(), 0));
			this._register(observeElementSize(row, size => {
				const height = Math.round(size.height);
				if (this.measuredRowHeight === height) return;
				this.measuredRowHeight = height;
				notifyHeightChange.schedule();
			}));
		}
		if (actions) {
			this.groupCommands = this._register(instantiationService.createInstance(EditorToolbar, actionRow, {
				...menuOptions, actionContext, fixed: !viewOptions.showEditorToolbar,
			}));
			this.setActiveCommands(this.groupCommands);
		} else {
			const element = h(titleContainer.ownerDocument, 'div', { className: 'ash-editor-toolbar-actions ash-editor-title-actions' });
			actionRow.append(element);
			this._register(toDisposable(() => element.remove()));
			this.fallback = this._register(new WorkbenchToolBar(element, emptyEditorToolbarContextMenuProvider, {
				ariaLabel: menuOptions.ariaLabel, highlightToggledItems: true, hoverAnchorPosition: AnchorPosition.Below,
			}));
		}
		if (actions && viewOptions.menuIds?.headerLayout && this.headerRow) {
			const layout = this._register(instantiationService.createInstance(EditorToolbar, actionRow, {
				...fixedOptions, className: 'ash-editor-header-layout', highlightToggledItems: false,
				ariaLabel: localize({ bundle: 'ash.regions', key: 'editorLayoutActions' }, 'Editor layout actions'),
			}));
			this.layoutActions = layout;
			const layoutMenu = layout.activate(viewOptions.menuIds.headerLayout);
			if (viewOptions.separateTabRow || viewOptions.hostEditorActionsWithTabs) {
				this._register(layoutMenu.onDidChangeMenuItems(() => this.heightEmitter.fire()));
			}
		}
		this.breadcrumbs = this._register(instantiationService.createInstance(EditorBreadcrumbsControl, titleContainer, onSelectBreadcrumb, (element: SymbolElement) => this.selectSymbol(element)));
		if (group !== undefined && breadcrumbsService) this._register(breadcrumbsService.register(group, this.breadcrumbs));
		const configuration = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration)
			.getConfiguration(BreadcrumbsEnabledConfiguration) as IRegisteredConfiguration<boolean> | undefined;
		if (!configuration) throw new RangeError(`Unknown configuration: ${BreadcrumbsEnabledConfiguration}`);
		this.breadcrumbsEnabled = configurationService?.getValue<boolean>(BreadcrumbsEnabledConfiguration)
			?? configuration.defaultValue;
		this.filePath = configurationService?.getValue<BreadcrumbsPathMode>(BreadcrumbsFilePathConfiguration) ?? 'on';
		this.symbolPath = configurationService?.getValue<BreadcrumbsPathMode>(BreadcrumbsSymbolPathConfiguration) ?? 'on';
		this.showEditorType = configurationService?.getValue<boolean>(BreadcrumbsShowEditorTypeConfiguration) ?? true;
		this.breadcrumbs.setPathModes(this.filePath, this.symbolPath);
		this.updateBreadcrumbVisibility();
		if (configurationService) {
			const updateScrollbar = (): void => this.breadcrumbs.setScrollbarOptions(
				configurationService.getValue<EditorTitleScrollbarSizing>(EditorTitleScrollbarSizingConfiguration),
				configurationService.getValue<EditorTitleScrollbarVisibility>(EditorTitleScrollbarVisibilityConfiguration),
			);
			updateScrollbar();
			this._register(configurationService.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration(BreadcrumbsShowEditorTypeConfiguration)) {
					this.showEditorType = configurationService.getValue<boolean>(BreadcrumbsShowEditorTypeConfiguration);
					this.updateEditorType();
				}
				if (event.affectsConfiguration(EditorTitleScrollbarSizingConfiguration) || event.affectsConfiguration(EditorTitleScrollbarVisibilityConfiguration)) updateScrollbar();
				if (event.affectsConfiguration(BreadcrumbsEnabledConfiguration)) {
					this.breadcrumbsEnabled = configurationService.getValue<boolean>(BreadcrumbsEnabledConfiguration);
					this.updateBreadcrumbVisibility();
				}
				if (event.affectsConfiguration(BreadcrumbsFilePathConfiguration) || event.affectsConfiguration(BreadcrumbsSymbolPathConfiguration)) {
					this.filePath = configurationService.getValue<BreadcrumbsPathMode>(BreadcrumbsFilePathConfiguration);
					this.symbolPath = configurationService.getValue<BreadcrumbsPathMode>(BreadcrumbsSymbolPathConfiguration);
					this.breadcrumbs.setPathModes(this.filePath, this.symbolPath);
					this.updateBreadcrumbVisibility();
				}
			}));
		}
	}

	get height(): number {
		return this.breadcrumbs.domNode.hidden ? 0 : 22;
	}

	get toolbarRowHeight(): number {
		return this.editorToolbarHost?.firstElementChild ? this.measuredRowHeight : 0;
	}

	/** Intrinsic toolbar widths exclude host-specific padding and separators. */
	get layoutActionsWidth(): number {
		return this.layoutActions?.element.firstElementChild?.getBoundingClientRect().width ?? 0;
	}

	get editorActionsWidth(): number {
		return this.activeCommands?.element.firstElementChild?.getBoundingClientRect().width ?? 0;
	}

	private setActiveCommands(commands: EditorToolbar | undefined): void {
		if (this.activeCommands === commands) return;
		this.menuListener.clear();
		this.activeCommands?.deactivate();
		this.activeCommands = commands;
		const toolbar = commands?.activate(this.editorMenu);
		if (this.hostEditorActionsWithTabs && toolbar) {
			this.menuListener.value = toolbar.onDidChangeMenuItems(() => this.heightEmitter.fire());
		}
	}

	setActionsHost(host: HTMLElement | undefined, includeEditor: boolean): void {
		this.activeCommands?.setHost(includeEditor ? host : undefined, this.layoutActions?.element);
		this.layoutActions?.setHost(host);
	}

	setEditorTypes(choices: readonly IEditorPaneDescriptor[], select: (id: string) => Promise<unknown>): void {
		this.editorTypes = choices;
		this.selectEditorType = select;
		this.updateEditorType();
	}

	private updateEditorType(): void {
		const current = this.editorTypes.find(choice => choice.id === this.activePane?.id);
		const choices = this.editorTypes;
		const select = this.selectEditorType;
		this.breadcrumbs.setEditorType(this.showEditorType && choices.length > 1 ? current?.name : undefined,
			this.actions && current && select ? (anchor, event) => {
				this.actions!.contextMenuProvider.showContextMenu({
					getAnchor: () => anchor,
					getActions: () => createEditorTypeActions(choices, current.id, select),
					getCheckedActionsRepresentation: () => 'radio',
					autoSelectItem: event.detail === 0,
					focusRestore: anchor,
				});
			} : undefined);
	}

	setInput(input: IResourceEditorInput | undefined, pane?: IEditorPane): void {
		const changed = input !== this.activeInput || pane !== this.activePane;
		this.activeInput = input;
		this.activePane = pane;
		if (changed) {
			this.paneActionsListener.clear();
			const updateActions = () => {
				const editor = pane instanceof EditorPane ? pane : undefined;
				this.setActiveCommands(editor?.editorHeader?.commands ?? this.groupCommands);
				const primary = editor?.getActions() ?? [];
				const secondary = editor?.getSecondaryActions() ?? [];
				if (this.activeCommands) this.activeCommands.actions?.setAdditionalActions([], secondary, primary);
				else this.fallback?.setActions(primary, secondary);
			};
			updateActions();
			if (pane instanceof EditorPane) this.paneActionsListener.value = pane.onTitleAreaUpdate(updateActions);
			this.symbolListeners.clear();
			this.symbolRequest.clear();
			this.outline = null;
			this.breadcrumbs.setInput(input);
			if (input && !isResourceDiffEditorInput(input) && pane && this.languageFeatures) this.watchSymbols(pane);
		}
		this.updateBreadcrumbVisibility();
	}

	private watchSymbols(pane: IEditorPane): void {
		const paneControl = pane.getControl?.();
		const control = paneControl as Partial<{
			getModel(): TextModel | null;
			getPosition(): Position | null;
			onDidChangeCursorSelection: Event<unknown>;
		}> | undefined;
		if (!control || typeof control.getModel !== 'function' || typeof control.getPosition !== 'function' || typeof control.onDidChangeCursorSelection !== 'function') return;
		const model = control.getModel();
		if (!model) return;
		const scheduler = this.symbolListeners.add(new RunOnceScheduler(() => void this.loadSymbols(model, control), 150));
		const invalidate = () => {
			this.symbolRequest.clear();
			if (this.outline) {
				this.outline = null;
				this.updateCurrentSymbol(null);
			}
			scheduler.schedule();
		};
		this.symbolListeners.add(model.onDidChangeContent(invalidate));
		this.symbolListeners.add(model.onDidChangeLanguage(invalidate));
		this.symbolListeners.add(this.languageFeatures!.documentSymbolProvider.onDidChange(invalidate));
		this.symbolListeners.add(control.onDidChangeCursorSelection(() => {
			// Invalidation already removed the symbol path. Until the new
			// outline arrives, moving the caret cannot change the breadcrumbs.
			if (this.outline) this.updateCurrentSymbol(control.getPosition?.() ?? null);
		}));
		void this.loadSymbols(model, control);
	}

	private async loadSymbols(model: TextModel, control: { getModel?: () => TextModel | null; getPosition?: () => Position | null; }): Promise<void> {
		const controller = new CancellationTokenSource();
		this.symbolRequest.value = toDisposable(() => controller.dispose(true));
		try {
			const outline = await OutlineModel.create(this.languageFeatures!.documentSymbolProvider, model, controller.token, error => console.error('Could not load editor breadcrumb symbols', error));
			if (controller.token.isCancellationRequested || control.getModel?.() !== model || !outline || outline.version !== model.version) return;
			this.outline = outline;
			this.updateCurrentSymbol(control.getPosition?.() ?? null);
		} catch (error) {
			if (!controller.token.isCancellationRequested) console.error('Could not build editor breadcrumbs', error);
		}
	}

	private updateCurrentSymbol(position: Position | null): void {
		const symbols = this.outline?.getTopLevelSymbols() ?? [];
		this.breadcrumbs.setSymbols(position ? BreadcrumbsModel.symbolPath(symbols, position) : []);
		this.updateBreadcrumbVisibility();
	}

	private selectSymbol(element: SymbolElement): void {
		const pane = this.activePane;
		const symbols = this.outline?.getTopLevelSymbols();
		if (!pane || !symbols || !this.showSymbolPicker || !pane.revealRange) return;
		this.showSymbolPicker(symbols, element.symbol, range => pane.revealRange?.(range));
	}

	private updateBreadcrumbVisibility(): void {
		const wasVisible = this.titleContainer.classList.contains('ash-editor-title-with-breadcrumbs');
		const visible = this.breadcrumbsEnabled && !!this.activeInput && this.activeInput.showBreadcrumbs !== false && !this.breadcrumbs.domNode.classList.contains('empty');
		this.breadcrumbs.domNode.hidden = !visible;
		this.titleContainer.classList.toggle('ash-editor-title-with-breadcrumbs', visible);
		if (visible !== wasVisible) this.heightEmitter.fire();
	}
}

const emptyEditorToolbarContextMenuProvider: IContextMenuProvider = {
	showContextMenu(): never {
		throw new Error('The empty Editor toolbar cannot present secondary actions');
	},
};
