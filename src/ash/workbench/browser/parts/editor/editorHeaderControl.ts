import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isResourceDiffEditorInput, type IResourceEditorInput, type IEditorPane } from '../../../common/editor.js';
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
import { HiddenItemStrategy, MenuWorkbenchToolBar, WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { type IMenuService, MenuId } from '../../../../platform/actions/common/actions.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import {
	Extensions as ConfigurationExtensions,
	type IConfigurationRegistry,
	type IRegisteredConfiguration,
} from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { BreadcrumbsEnabledConfiguration, BreadcrumbsFilePathConfiguration, BreadcrumbsSymbolPathConfiguration, type BreadcrumbsPathMode, type IBreadcrumbsService } from './breadcrumbs.js';
import type { EditorGroupId } from '../../../services/editor/common/editorState.js';
import { EditorBreadcrumbsControl } from './breadcrumbsControl.js';
import { EditorAddTabControl } from './editorAddTabControl.js';
import { BreadcrumbsModel, type FileElement, type SymbolElement } from './breadcrumbsModel.js';

import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { EditorTitleScrollbarSizingConfiguration, EditorTitleScrollbarVisibilityConfiguration, type EditorTitleScrollbarSizing, type EditorTitleScrollbarVisibility } from '../../../services/editor/common/editorConfiguration.js';
import type { IEditorPaneDescriptor } from '../../editor.js';
import { createEditorTypeActions } from './editorTypePicker.js';
import { BreadcrumbsShowEditorTypeConfiguration } from './breadcrumbs.js';
import { EditorPane } from './editorPane.js';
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
	private readonly toolbar: WorkbenchToolBar;
	private editorTypes: readonly IEditorPaneDescriptor[] = [];
	private selectEditorType: ((id: string) => Promise<unknown>) | undefined;
	private showEditorType: boolean;
	private readonly headerRow: HTMLElement | undefined;
	private readonly layoutActions: HTMLElement | undefined;
	private readonly editorActions: HTMLElement;

	constructor(
		private readonly titleContainer: HTMLElement,
		tabsRow: HTMLElement,
		private readonly actions: EditorHeaderActions | undefined,
		configurationService: IConfigurationService | undefined,
		onSelectBreadcrumb: ((element: FileElement) => void) | undefined,
		group: EditorGroupId | undefined,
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
		if (actions) {
			const trailing = h(titleContainer.ownerDocument, 'div', { className: 'ash-editor-tabs-trailing' });
			actionRow.append(trailing);
			const menuOptions = group === undefined ? undefined : { arg: { groupId: group } };
			if (viewOptions.menuIds?.tabsBarAddTab) {
				const menu = actions.menuService.createMenu(viewOptions.menuIds.tabsBarAddTab, actions.contextKeyService);
				this.addTabElement = this._register(new EditorAddTabControl(tabStrip ?? trailing, menu, actions.contextMenuProvider, group)).element;
			}
			this._register(instantiationService.createInstance(MenuWorkbenchToolBar, trailing, MenuId.EditorTabsTrailing, {
				contextMenuProvider: actions.contextMenuProvider,
				ariaLabel: localize({ bundle: 'ash.regions', key: 'editorActions' }, 'Editor actions'),
				contextKeyService: actions.contextKeyService,
				menuOptions,
			}));
			this._register(toDisposable(() => trailing.remove()));
		}
		if (actions && viewOptions.menuIds?.headerPrimary && this.headerRow) {
			const primary = h(titleContainer.ownerDocument, 'div', { className: 'ash-editor-header-primary' });
			actionRow.append(primary);
			this._register(instantiationService.createInstance(MenuWorkbenchToolBar, primary, viewOptions.menuIds.headerPrimary, {
				contextMenuProvider: actions.contextMenuProvider,
				highlightToggledItems: true,
				actionContext: group === undefined ? undefined : { groupId: group },
				ariaLabel: localize({ bundle: 'ash.regions', key: 'editorActions' }, 'Editor actions'),
				contextKeyService: actions.contextKeyService,
				menuOptions: group === undefined ? undefined : { arg: { groupId: group } },
			}));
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
		const actionsContainer = h(titleContainer.ownerDocument, 'div');
		actionsContainer.className = 'ash-editor-title-actions';
		actionRow.append(actionsContainer);
		this.toolbar = this._register(actions
			? instantiationService.createInstance(MenuWorkbenchToolBar,
				actionsContainer,
				viewOptions.menuIds?.editorActions ?? MenuId.EditorTitle,
				{
					contextMenuProvider: actions.contextMenuProvider,
					hiddenItemStrategy: HiddenItemStrategy.RenderInSecondaryGroup,
					configureKeybinding: true,
					ariaLabel: localize({ bundle: 'ash.regions', key: 'editorActions' }, 'Editor actions'),
					highlightToggledItems: true,
					hoverAnchorPosition: AnchorPosition.Below,
					actionContext: group === undefined ? undefined : { groupId: group },
					contextKeyService: actions.contextKeyService,
					menuOptions: group === undefined ? undefined : { arg: { groupId: group } },
				},
			)
			: new WorkbenchToolBar(
				actionsContainer,
				emptyEditorToolbarContextMenuProvider,
				{
					ariaLabel: localize({ bundle: 'ash.regions', key: 'editorActions' }, 'Editor actions'),
					highlightToggledItems: true,
					hoverAnchorPosition: AnchorPosition.Below,
				},
			));
		this._register(toDisposable(() => actionsContainer.remove()));
		this.editorActions = actionsContainer;
		if (viewOptions.hostEditorActionsWithTabs && this.toolbar instanceof MenuWorkbenchToolBar) {
			this._register(this.toolbar.onDidChangeMenuItems(() => this.heightEmitter.fire()));
		}
		if (actions && viewOptions.menuIds?.headerLayout && this.headerRow) {
			const layoutActions = this.layoutActions = h(titleContainer.ownerDocument, 'div', { className: 'ash-editor-header-layout' });
			actionRow.append(layoutActions);
			const toolbar = this._register(instantiationService.createInstance(MenuWorkbenchToolBar, layoutActions, viewOptions.menuIds.headerLayout, {
				contextMenuProvider: actions.contextMenuProvider,
				ariaLabel: localize({ bundle: 'ash.regions', key: 'editorLayoutActions' }, 'Editor layout actions'),
				contextKeyService: actions.contextKeyService,
				highlightToggledItems: false,
				menuOptions: group === undefined ? undefined : { arg: { groupId: group } },
			}));
			this._register(toDisposable(() => layoutActions.remove()));
			if (viewOptions.separateTabRow || viewOptions.hostEditorActionsWithTabs) {
				this._register(toolbar.onDidChangeMenuItems(() => this.heightEmitter.fire()));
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
		return this.layoutActions?.firstElementChild?.getBoundingClientRect().width ?? 0;
	}

	get editorActionsWidth(): number {
		return this.editorActions.firstElementChild?.getBoundingClientRect().width ?? 0;
	}

	setActionsHost(host: HTMLElement | undefined, includeEditor: boolean): void {
		const row = this.headerRow;
		if (!row) return;
		const editorTarget = includeEditor && host ? host : row;
		const layout = this.layoutActions;
		const moveEditor = this.editorActions.parentElement !== editorTarget;
		const moveLayout = layout && layout.parentElement !== (host ?? row);
		if (!moveEditor && !moveLayout) return;
		const active = row.ownerDocument.activeElement as HTMLElement | null;
		const restoreFocus = (moveEditor && this.editorActions.contains(active)) || (moveLayout && layout.contains(active));
		if (moveEditor) {
			if (layout?.parentElement === editorTarget) layout.before(this.editorActions);
			else if (editorTarget === row && this.editorToolbarHost) this.editorToolbarHost.after(this.editorActions);
			else editorTarget.append(this.editorActions);
		}
		if (moveLayout) {
			if (host) host.append(layout);
			else this.editorActions.after(layout);
		}
		if (restoreFocus) active?.focus({ preventScroll: true });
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
					autoSelectFirstItem: event.detail === 0,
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
				const primary = pane instanceof EditorPane ? pane.getActions() : [];
				if (this.toolbar instanceof MenuWorkbenchToolBar) this.toolbar.setTrailingActions(primary);
				else this.toolbar.setActions(primary, pane instanceof EditorPane ? pane.getSecondaryActions() : []);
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
