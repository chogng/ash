import { IEditorPaneService } from '../../../services/editor/common/editorPaneService.js';
import { IEditorResolverService, type EditorResolverContext, type ResolvedEditor, diffEditorsAssociationsSettingId, editorsAssociationsSettingId, type EditorAssociations } from '../../../services/editor/common/editorResolverService.js';
import { getActionBarActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import type { IActiveEditorActions } from '../../../services/editor/common/editorGroupsService.js';
import type { IBulkEditOptions } from '../../../../editor/browser/services/bulkEditService.js';
import { applyEditorOpenOptions, EditorPane } from './editorPane.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { applyDragImage } from '../../../../base/browser/ui/dnd/dnd.js';
import { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { defaultProgressBarStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IEditorProgressService } from '../../../../platform/progress/common/progress.js';
import { EditorProgressIndicator } from '../../../services/progress/browser/progressIndicator.js';
import { Dimension, type IDimension } from '../../../../base/browser/dom.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { validateJsonValue } from '../../../../base/common/jsonValue.js';
import { Disposable, DisposableStore, DisposableMap, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { URI } from '../../../../base/common/uri.js';
import { EditorOpenSource } from '../../../../platform/editor/common/editor.js';
import type { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import type { ITextFileService } from '../../../services/textfile/common/textfiles.js';
import type { IFileService } from '../../../../platform/files/common/files.js';
import type { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import type { IDiffService } from '../../../services/diff/common/diffService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { NO_GRID_EDGE_INSETS, type IGridEdgeInsets } from '../partGrid/partGridGap.js';
import type { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import type { EditorOpenOptions } from './editorInput.js';
import type { EditorCloseOptions } from '../../../services/editor/common/editorGroupsService.js';
import type { ISaveEditorsOptions } from '../../../services/editor/common/editorService.js';
import { Schemas } from '../../../../base/common/network.js';
import { extractSelection } from '../../../../platform/opener/common/opener.js';
import type { IEditorGroupEmptyState, IEditorGroupView, IEditorGroupViewOptions, IEditorTabStripProjection } from './editor.js';
import { ActiveEditorContext, ActiveEditorFirstInGroupContext, ActiveEditorLastInGroupContext, ActiveEditorPinnedContext, ActiveEditorStickyContext, EditorGroupEditorsCountContext, MultipleEditorsSelectedInGroupContext, ResourceContext, ResourceLanguageIdContext, ResourceSchemeContext } from '../../../common/contextkeys.js';
import type { TextResourceLanguageResolver } from '../../../../platform/language/common/textResourceLanguage.js';

import {
	EditorCloseDiscards,
	getEditorWorkingCopies,
	EditorInputCapabilities,
	EditorResourceAccessor,
	SideBySideEditor,
	type IResourceEditorInput,
	type IEditorIdentifier,
	isEditorPaneWithStatus,
	type IEditorPane,
	type EditorCloseReason,
	type GroupIdentifier,
	type IEditorInstanceIdentifier,
	type IEditorFactoryRegistry,
	type EditorInstanceId,
} from '../../../common/editor.js';
import { isEditorPaneWithViewState } from './editorWithViewState.js';
import { EditorPanes, type EditorPaneInstance } from './editorPanes.js';
import { extractExternalEditorInputs } from './editorDropData.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import type { IEditorPaneDescriptor, IEditorPaneRegistry } from '../../editor.js';
import type { IEditorTabDragAndDrop, EditorTabDropPosition } from './editorTabDragAndDrop.js';
import './media/editorgroupview.css';
import { h } from '../../../../base/browser/dom.js';
import { EditorGroupModel, type IEditorGroupModelEntry, type IGroupModelChangeEvent, type IEditorGroupState, type IEditorInstanceState, type ISerializedEditorViewState, type ISerializedEditorGroupModel } from '../../../common/editor/editorGroupModel.js';
import { EditorGroupWatermark } from './editorGroupWatermark.js';
import { EditorTitleControl } from './editorTitleControl.js';
import { ErrorPlaceholderEditor } from './editorPlaceholder.js';
import type { EditorTabDescriptor, EditorTabsDelegate } from './editorTabsControl.js';
import type { EditorHeaderActions } from './editorHeaderControl.js';
import { type LocationLink, type WorkspaceEdit } from '../../../../editor/common/languages.js';
import type { ILanguageDiagnosticsService } from '../../../services/language/common/languageDiagnosticsService.js';
import type { IKeyboardLayoutService } from '../../../../platform/keyboardLayout/common/keyboardLayout.js';
import { IContextKeyService, type IScopedContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { getFlatContextMenuActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { EditorGroupContextKeyController } from './editorContextKeys.js';
import type { FileElement } from './breadcrumbsModel.js';
import type { IBreadcrumbsService } from './breadcrumbs.js';
import type { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import type { DocumentSymbol } from '../../../../editor/common/languages.js';
import { Range } from '../../../../editor/common/core/range.js';
import { EditorEnablePreviewConfiguration } from './editorConfiguration.js';
import { ActiveEditorGroupLockedContext } from '../../../common/contextkeys.js';
import { EditorFocusRecentEditorAfterCloseConfiguration } from '../../../common/configuration.js';

/** Construction inputs for one independently navigable EditorGroup. */
export interface EditorGroupOptions extends IEditorGroupViewOptions {
	readonly id?: GroupIdentifier;
	/** Ash extension: a single-content host replaces its item even when pinned; VS Code groups normally retain multiple tabs. */
	readonly editorLimit?: 1;
	readonly registry: IEditorPaneRegistry;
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
	readonly onSave?: (group: IEditorGroupView, input: IResourceEditorInput, pane: IEditorPane) => Promise<IResourceEditorInput | undefined>;
	readonly onWillCloseEditor?: (group: IEditorGroupView, input: IResourceEditorInput, pane: IEditorPane, closingGroups?: readonly GroupIdentifier[], closingEditors?: readonly IEditorIdentifier[], discards?: EditorCloseDiscards, reason?: EditorCloseReason) => Promise<boolean>;
	readonly onOpenLocation?: (location: LocationLink) => void | Promise<void>;
	readonly onApplyWorkspaceEdit?: (edit: WorkspaceEdit, options?: IBulkEditOptions) => void | boolean | Promise<void | boolean>;
	readonly titleActions?: EditorHeaderActions;
	readonly showBreadcrumbPicker?: (element: FileElement, openFile: (resource: URI) => Promise<void>) => void;
	readonly breadcrumbsService?: IBreadcrumbsService;
	readonly languageFeaturesService?: ILanguageFeaturesService;
	readonly showBreadcrumbSymbolPicker?: (symbols: readonly DocumentSymbol[], selected: DocumentSymbol, reveal: (range: Range) => void) => void;
	readonly onDidActivate?: () => void;
	/** Lets the layout owner reconsider an empty group after its latest open settles. */
	readonly onDidFinishOpenEditor?: () => void;
	readonly resolveOpenError?: (error: unknown, input: IResourceEditorInput, options: EditorOpenOptions, open: (options: EditorOpenOptions) => Promise<IEditorPane>) => unknown;
	readonly onWillOpenEditor?: (input: IResourceEditorInput, options: EditorOpenOptions & { readonly restoring?: boolean; }) => Promise<void> | undefined;
	/** Holds a recovered model until the restored pane has acquired its own reference. */
	readonly prepareRestoredInput?: (input: IResourceEditorInput, paneId: string, signal: AbortSignal) => Promise<IDisposable | undefined> | undefined;
	readonly onOpenError?: (error: unknown, input: IResourceEditorInput, options: EditorOpenOptions) => Promise<void>;
	readonly dragAndDrop?: IEditorTabDragAndDrop;
}

/** Releases tab-scoped listeners; EditorPanes owns the pane itself. */
class EditorGroupEntry extends Disposable implements EditorTabDescriptor {
	public readonly labelListener = this._register(new MutableDisposable<IDisposable>());
	public readonly statusListener = this._register(new MutableDisposable<IDisposable>());

	constructor(public readonly state: IEditorGroupModelEntry, public readonly paneInstance: EditorPaneInstance, identityLifetime: IDisposable) {
		super();
		this._register(identityLifetime);
	}

	public get input(): IResourceEditorInput { return this.state.input; }
	public get instanceId(): EditorInstanceId { return this.state.instanceId; }
	public get preview(): boolean { return this.state.preview; }
	public get sticky(): boolean { return this.state.sticky; }
	public get panelId(): string { return this.paneInstance.panelId; }
	public get tabId(): string { return this.paneInstance.tabId; }
	public get isDirty(): boolean { return getEditorWorkingCopies(this.paneInstance.pane).some(copy => copy.isDirty); }
	public get hasExternalChange(): boolean { return getEditorWorkingCopies(this.paneInstance.pane).some(copy => copy.hasExternalChange); }
}

/**
 * Assembles one editor group and owns its DOM and pane lifetimes.
 * Tab state belongs to EditorGroupModel.
 */
export class EditorGroupView extends Disposable implements IEditorGroupView {
	readonly id: GroupIdentifier;
	readonly minimumWidth: number;
	readonly domNode: HTMLElement;
	private readonly editorChangeEmitter = this._register(new Emitter<IGroupModelChangeEvent>());
	readonly onDidModelChange: Event<IGroupModelChangeEvent> = this.editorChangeEmitter.event;
	private readonly sizeChangeEmitter = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this.sizeChangeEmitter.event;
	private readonly contentDomNode: HTMLDivElement;
	private readonly titleControl: EditorTitleControl;
	private readonly progressBar: ProgressBar;
	private readonly watermark: EditorGroupWatermark | undefined;
	private readonly emptyState = this._register(new MutableDisposable<IEditorGroupEmptyState>());
	private readonly createEmptyState: IEditorGroupViewOptions['createEmptyState'];
	private readonly getTabActions: IEditorGroupViewOptions['getTabActions'];
	private readonly panes: EditorPanes;
	private readonly registry: IEditorPaneRegistry;
	private readonly resolverContext: EditorResolverContext<IEditorPaneDescriptor>;
	private readonly configurationService: IConfigurationService | undefined;
	private readonly contextKeyService: IContextKeyService | undefined;
	readonly scopedContextKeyService: IScopedContextKeyService | undefined;
	private readonly keybindingService: IKeybindingService | undefined;
	private readonly keyboardLayoutService: IKeyboardLayoutService | undefined;
	private readonly fileService: IFileService | undefined;
	private readonly textFileService: ITextFileService | undefined;
	private readonly languageResolver: TextResourceLanguageResolver | undefined;
	private readonly diffService: IDiffService | undefined;
	private readonly instantiationService: IInstantiationService;
	private readonly accessibilityService: IAccessibilityService | undefined;
	private readonly languageDiagnosticsService: ILanguageDiagnosticsService | undefined;
	private readonly workingCopyService: IWorkingCopyService | undefined;
	private readonly onSave: EditorGroupOptions['onSave'];
	private readonly onWillCloseEditor: EditorGroupOptions['onWillCloseEditor'];
	private readonly onOpenLocation: ((location: LocationLink) => void | Promise<void>) | undefined;
	private readonly onApplyWorkspaceEdit: ((edit: WorkspaceEdit, options?: IBulkEditOptions) => void | boolean | Promise<void | boolean>) | undefined;
	private readonly titleActions: EditorHeaderActions | undefined;
	private readonly resolveOpenError: EditorGroupOptions['resolveOpenError'];
	private readonly onWillOpenEditor: EditorGroupOptions['onWillOpenEditor'];
	private readonly prepareRestoredInput: EditorGroupOptions['prepareRestoredInput'];
	private readonly onOpenError: EditorGroupOptions['onOpenError'];
	private readonly model: EditorGroupModel;
	private readonly paneEntries = this._register(new DisposableMap<EditorInstanceId, EditorGroupEntry>());

	private get entries(): readonly EditorGroupEntry[] {
		return this.model.entries.map(entry => this.paneEntries.get(entry.instanceId)!);
	}

	private get activeEntry(): EditorGroupEntry | undefined {
		const id = this.model.activeEditorInstanceId;
		return id === undefined ? undefined : this.paneEntries.get(id);
	}

	private ordinaryContent: Element | undefined;
	private groupDimension: IDimension = Dimension.Zero;
	private dimension: IDimension = Dimension.Zero;
	private contentInsets = NO_GRID_EDGE_INSETS;
	private contentVisible = true;
	private deferredTabUpdates = 0;
	private openSequence = 0;
	private pendingOpenSequence: number | undefined;
	private readonly onDidFinishOpenEditor: EditorGroupOptions['onDidFinishOpenEditor'];

	public get isOpening(): boolean { return this.pendingOpenSequence !== undefined; }

	constructor(
		container: HTMLElement,
		options: EditorGroupOptions,
		@IInstantiationService instantiationService: IInstantiationService,
		@IUriIdentityService private readonly uriIdentity: IUriIdentityService,
		@IEditorResolverService private readonly editorResolver: IEditorResolverService,
		@IEditorPaneService private readonly editorPaneService: IEditorPaneService,
	) {
		super();
		this.model = new EditorGroupModel(options.id, options.editorLimit, uriIdentity.extUri);
		this.id = this.model.id;
		this.minimumWidth = options.minimumWidth ?? 120;
		this.onDidFinishOpenEditor = options.onDidFinishOpenEditor;
		this.registry = options.registry;
		this.onOpenError = options.onOpenError;
		this.resolveOpenError = options.resolveOpenError;
		this.onWillOpenEditor = options.onWillOpenEditor;
		this.prepareRestoredInput = options.prepareRestoredInput;
		this.configurationService = options.configurationService;
		this.contextKeyService = options.contextKeyService;
		this.keybindingService = options.keybindingService;
		this.keyboardLayoutService = options.keyboardLayoutService;
		this.fileService = options.fileService;
		this.textFileService = options.textFileService;
		this.languageResolver = options.languageResolver;
		this.diffService = options.diffService;
		this.accessibilityService = options.accessibilityService;
		this.languageDiagnosticsService = options.languageDiagnosticsService;
		this.workingCopyService = options.workingCopyService;
		this.onSave = options.onSave;
		this.onWillCloseEditor = options.onWillCloseEditor;
		this.onOpenLocation = options.onOpenLocation;
		this.onApplyWorkspaceEdit = options.onApplyWorkspaceEdit;
		this.titleActions = options.titleActions;
		const showBreadcrumbPicker = options.showBreadcrumbPicker;
		const titleDelegate: EditorTabsDelegate = {
			tabListLabel: options.tabListLabel,
			overflowMenu: options.tabOverflow === 'menu' ? this.titleActions?.contextMenuProvider : undefined,
			activate: input => this.activateEntry(this.requireEntry(input), { focus: true }),
			preview: input => this.activateEntry(this.requireEntry(input)),
			select: (input, modifiers) => this.selectTab(input, modifiers),
			close: input => {
				void this.closeEditor(input).catch(reportEditorCloseError);
			},
			showContextMenu: (input, event, tab) => this.showTabContextMenu(input, event, tab),
			pinEditor: input => this.pinEditor(input),
			unstickEditor: input => this.unstickEditor(input),
			startDrag: input => {
				const selected = this.selectedInputs.includes(input) ? this.selectedInputs.filter(candidate => candidate !== input) : [];
				this.setSelection(input, selected);
				options.dragAndDrop?.start(this, input);
			},
			isDragging: () => options.dragAndDrop?.isDragging() ?? false,
			getDragOperation: copyRequested => options.dragAndDrop?.getOperation(this, copyRequested) ?? 'move',
			drop: (target, position, copyRequested) => options.dragAndDrop?.drop(this, target, position, undefined, copyRequested),
			dropExternal: (event, target, position) => {
				void this.openExternalEditors(event.dataTransfer, target, position).catch((error: unknown) => {
					console.error('Failed to open dropped editor resources', error);
				});
			},
			endDrag: () => options.dragAndDrop?.end(),
		};
		const onSelectBreadcrumb = showBreadcrumbPicker
			? (element: FileElement) => showBreadcrumbPicker(element, async resource => {
				await this.openEditor({ resource });
				this.focus();
			})
			: undefined;
		const ownerDocument = container.ownerDocument;
		this.domNode = h(ownerDocument, 'section');
		this.domNode.className = 'ash-editor-group';
		this.domNode.setAttribute('aria-label', 'Editor group');
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		this.scopedContextKeyService = options.contextKeyService
			? this._register(options.contextKeyService.createScoped(this.domNode))
			: undefined;
		this.progressBar = this._register(new ProgressBar(this.domNode, defaultProgressBarStyles));
		this.progressBar.element.classList.add('thin', 'ash-editor-progress');
		this.progressBar.element.setAttribute('aria-label', localize('workbench.editorGroup.loading', 'Loading editor'));
		const services = new ServiceCollection([IEditorProgressService, this._register(new EditorProgressIndicator(this.progressBar, this))]);
		if (this.scopedContextKeyService) services.set(IContextKeyService, this.scopedContextKeyService);
		this.instantiationService = this._register(instantiationService.createChild(services));
		this.resolverContext = {
			registry: this.registry,
			getAssociations: diff => this.configurationService?.getValue<EditorAssociations>(diff ? diffEditorsAssociationsSettingId : editorsAssociationsSettingId),
			getLanguageId: input => this.languageResolver?.resolveLanguageId({ resource: input.resource, ...(input.contentType === undefined ? {} : { contentType: input.contentType }) }),
			invokeInputFactory: factory => this.instantiationService.invokeFunction(factory),
		};
		if (this.scopedContextKeyService && this.configurationService) {
			const context = this.scopedContextKeyService;
			const configuration = this.configurationService;
			const settings = [
				EditorEnablePreviewConfiguration,
				'editor.wordWrap',
				'diffEditor.hideUnchangedRegions.enabled',
				'diffEditor.renderSideBySide',
				'diffEditor.useInlineViewWhenSpaceIsLimited',
				'diffEditor.ignoreTrimWhitespace',
				'diffEditor.wordWrap',
				'diffEditor.showInlineChanges',
			];
			// The menu state follows configuration, including Settings and restored values.
			const update = (): void => context.bufferChangeEvents(() => {
				for (const setting of settings) {
					context.setContext(`config.${setting}`, configuration.getValue(setting));
				}
				if (configuration.getValue<boolean>(EditorEnablePreviewConfiguration) === false) {
					for (const input of this.inputs) this.pinEditor(input);
				}
			});
			update();
			this._register(configuration.onDidChangeConfiguration(event => {
				if (settings.some(setting => event.affectsConfiguration(setting))) {
					update();
				}
			}));
		}
		this.titleControl = this._register(instantiationService.createInstance(EditorTitleControl,
			this.domNode,
			titleDelegate,
			this.model,
			options.titleActions ? {
				...options.titleActions,
				contextKeyService: this.scopedContextKeyService,
			} : undefined,
			options.configurationService,
			onSelectBreadcrumb,
			this.id,
			options.breadcrumbsService,
			options.languageFeaturesService,
			options.showBreadcrumbSymbolPicker,
			options,
		));
		this.contentDomNode = h(ownerDocument, 'div');
		this.contentDomNode.className = 'ash-editor-group-content';
		this.panes = this._register(this.instantiationService.createInstance(EditorPanes, this.contentDomNode, this.titleControl.editorToolbarHost));
		this.createEmptyState = options.titleActions && options.createEmptyState;
		this.getTabActions = options.getTabActions;
		if (!this.createEmptyState && options.keybindingService) {
			this.watermark = this._register(instantiationService.createInstance(EditorGroupWatermark, this.contentDomNode));
		}
		if (options.keybindingService) {
			this._register(options.keybindingService.onDidUpdateKeybindings(() => this.renderChrome()));
		}
		this.domNode.append(this.titleControl.domNode, this.contentDomNode);
		this.setProgressBarHost();
		// The inline title can be dragged by the owning layout. Tabs handle their own drag.
		if (options.dragAndDrop) {
			const title = this.titleControl.groupDragHandle;
			title.draggable = true;
			this._register(addDisposableListener(title, 'dragstart', event => {
				if (!(event.target instanceof ownerDocument.defaultView!.Element) || event.target.closest('.ash-tab, [role="tab"], button, input, a')) return;
				const dragAndDrop = options.dragAndDrop;
				if (!this.activeInput || !dragAndDrop?.startGroup) { event.preventDefault(); return; }
				options.onDidActivate?.();
				dragAndDrop.startGroup(this);
				applyDragImage(event, title, this.model.entries.length);
				event.dataTransfer?.setData('text/plain', String(this.id));
				if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
				event.stopPropagation();
			}));
			this._register(addDisposableListener(title, 'dragend', () => options.dragAndDrop!.end()));
		}
		if (this.scopedContextKeyService) {
			this._register(new EditorGroupContextKeyController(
				this.scopedContextKeyService,
				this,
				this.registry,
				this.languageResolver,
			));
		}
		if (options.onDidActivate) {
			this._register(addDisposableListener(this.domNode, 'focusin', options.onDidActivate));
			const strip = this.titleControl.tabStrip;
			if (strip) this._register(addDisposableListener(strip, 'focusin', () => {
				if (!this.domNode.contains(strip)) options.onDidActivate?.();
			}));
		}
		this._register(this.titleControl.onDidChangeSize(() => {
			this.panes.setToolbarHost(this.titleControl.editorToolbarHost);
			this.layout(this.groupDimension);
			// Sibling views reserve space below the title and need its new height too.
			this.sizeChangeEmitter.fire();
		}));
		this._register(this.registry.onDidChange(() => this.renderChrome()));
		this._register(toDisposable(() => {
			this.cancelPendingOpen();
		}));
		if (this.createEmptyState) this.renderContent();
		this.renderChrome();
	}

	private showTabContextMenu(input: IResourceEditorInput, event: MouseEvent | KeyboardEvent, tab: HTMLElement): void {
		const actions = this.titleActions;
		if (!actions) {
			return;
		}
		const entry = this.requireEntry(input);
		const editorIndex = this.model.indexOf(entry.input);
		const context = { groupId: this.id, editorIndex, editor: input };
		const menu = entry.paneInstance.pane.tabContextMenu;
		const anchor = event.type === 'contextmenu'
			? { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY, targetWindow: tab.ownerDocument.defaultView ?? undefined }
			: tab;
		const menuContext = this.scopedContextKeyService?.createScoped(tab);
		menuContext?.bufferChangeEvents(() => {
			// Menu visibility follows the clicked tab, even while another editor stays active.
			const resource = EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.PRIMARY });
			menuContext.setContext(ResourceContext.key, resource?.toString());
			menuContext.setContext(ResourceSchemeContext.key, resource?.scheme);
			menuContext.setContext(ResourceLanguageIdContext.key, input.languageId ?? (resource && this.languageResolver?.resolveLanguageId({ resource })));
			menuContext.setContext(ActiveEditorContext.key, entry.paneInstance.pane.id);
			menuContext.setContext(MultipleEditorsSelectedInGroupContext.key, this.selectedInputs.includes(input) && this.selectedInputs.length > 1);
			menuContext.setContext(ActiveEditorPinnedContext.key, !entry.preview);
			menuContext.setContext(ActiveEditorStickyContext.key, entry.sticky);
			menuContext.setContext(ActiveEditorFirstInGroupContext.key, editorIndex === 0);
			menuContext.setContext(ActiveEditorLastInGroupContext.key, editorIndex === this.inputs.length - 1);
			menuContext.setContext(EditorGroupEditorsCountContext.key, this.inputs.length);
		});
		actions.contextMenuProvider.showContextMenu({
			useNativeWindow: menu?.useNativeWindow,
			getAnchor: () => anchor,
			getActions: () => this.getTabActions?.(input) ?? getFlatContextMenuActions(actions.menuService.getMenuActions(menu?.menuId ?? MenuId.EditorTitleContext, menuContext, { arg: context })),
			getActionsContext: () => context,
			onHide: didCancel => {
				menuContext?.dispose();
				const survivingTab = tab.ownerDocument.getElementById(entry.tabId);
				// A preview iframe focus transition can dismiss a picker opened by the menu.
				if (survivingTab) {
					survivingTab.focus();
				} else if (didCancel) {
					this.focus();
				}
			},
		});
	}

	get inputs(): readonly IResourceEditorInput[] {
		return this.model.getEditors();
	}

	get selectedInputs(): readonly IResourceEditorInput[] {
		return this.model.selectedEditors;
	}

	get editors(): readonly IEditorInstanceState[] {
		// Entries already follow model order; resolving each position again turns a
		// state read on every cursor change into quadratic URI identity work.
		return this.entries.map((entry, index) => this.editorState(entry, index));
	}

	get activeInput(): IResourceEditorInput | undefined {
		return this.activeEntry?.input;
	}

	public get activeEditor(): IEditorInstanceIdentifier | undefined {
		const id = this.model.activeEditorInstanceId;
		return id === undefined ? undefined : this.getEditorIdentifier(id);
	}

	public getEditorIdentifier(instanceId: EditorInstanceId): IEditorInstanceIdentifier | undefined {
		const entry = this.paneEntries.get(instanceId);
		return entry && Object.freeze({ groupId: this.id, instanceId, paneId: entry.paneInstance.pane.id, editor: entry.input });
	}

	get isLocked(): boolean {
		return this.model.isLocked;
	}

	setLocked(locked: boolean): void {
		this.model.setLocked(locked);
		this.domNode.classList.toggle('ash-editor-group-locked', locked);
		this.titleControl.setLocked(locked);
		this.renderChrome();
	}

	createEditorActions(disposables: DisposableStore, menuId = MenuId.EditorTitle): IActiveEditorActions {
		const pane = this.activePane;
		const menu = this.titleActions ? disposables.add(this.titleActions.menuService.createMenu(menuId, this.scopedContextKeyService, { emitEventsForSubmenuChanges: true })) : undefined;
		return {
			get titleControl() { return pane instanceof EditorPane ? pane.getTitleControl() : undefined; },
			get actions() {
				const menuActions = getActionBarActions(menu?.getActions() ?? []);
				return {
					primary: [...(pane instanceof EditorPane ? pane.getActions(menuId) : []), ...menuActions.primary],
					secondary: [...(pane instanceof EditorPane ? pane.getSecondaryActions() : []), ...menuActions.secondary],
				};
			},
			onDidChange: Event.any(pane instanceof EditorPane ? pane.onTitleAreaUpdate : Event.None, menu ? Event.map(menu.onDidChange, () => undefined) : Event.None),
		};
	}

	get activePane(): IEditorPane | undefined {
		return this.panes.activePane;
	}

	getEditorState(): IEditorGroupState {
		return Object.freeze({
			id: this.id,
			editors: Object.freeze(this.editors),
			activeEditorInstanceId: this.activeEntry?.instanceId,
		});
	}

	serialize(registry: IEditorFactoryRegistry, size: number): ISerializedEditorGroupModel {
		return this.model.serialize(registry, size, input => {
			const pane = this.getEditorPane(input)!;
			const viewState = this.saveEditorViewState(input);
			return {
				...(pane instanceof ErrorPlaceholderEditor ? {} : { paneId: pane.id }),
				...(viewState ? { viewState } : {}),
			};
		});
	}

	saveEditorViewState(input: IResourceEditorInput): ISerializedEditorViewState | undefined {
		const pane = this.entry(input)?.paneInstance.pane;
		if (!pane || !isEditorPaneWithViewState(pane)) return undefined;
		return Object.freeze({
			typeId: pane.viewStateTypeId,
			value: validateJsonValue(pane.saveViewState(), { path: 'editor view state' }),
		});
	}

	restoreEditorViewState(input: IResourceEditorInput, state: ISerializedEditorViewState | undefined): boolean {
		const pane = this.entry(input)?.paneInstance.pane;
		if (!pane || !state || !isEditorPaneWithViewState(pane) || pane.viewStateTypeId !== state.typeId) return false;
		pane.restoreViewState(validateJsonValue(state.value, { path: 'editor view state' }));
		return true;
	}

	isPreview(input: IResourceEditorInput): boolean {
		return this.model.findEditor(input) !== undefined && !this.model.isPinned(input);
	}

	isSticky(input: IResourceEditorInput): boolean {
		return this.model.isSticky(input);
	}

	pinEditor(input: IResourceEditorInput | undefined = this.activeInput): void {
		if (!input) return;
		const entry = this.requireEntry(input);
		if (!entry.preview) return;
		const restoreTabFocus = this.domNode.ownerDocument.activeElement?.id === entry.tabId;
		this.model.pin(input);
		this.publishEditorState(entry);
		if (restoreTabFocus) this.domNode.ownerDocument.getElementById(entry.tabId)?.focus();
	}

	stickEditor(input: IResourceEditorInput | undefined = this.activeInput): void {
		if (input) {
			this.setSticky(input, true);
		}
	}

	unstickEditor(input: IResourceEditorInput | undefined = this.activeInput): void {
		if (input) {
			this.setSticky(input, false);
		}
	}

	private setSticky(input: IResourceEditorInput, sticky: boolean): void {
		const entry = this.requireEntry(input);
		if (entry.sticky === sticky) {
			return;
		}
		const previousIndex = this.model.indexOf(input);
		const tabRoot = this.titleControl.tabStrip ?? this.domNode;
		const focusedTab = tabRoot.ownerDocument.activeElement?.closest('.ash-tab');
		// Moving rows replaces the tab's action button; restore focus to its stable tab identity.
		const focusedTabId = focusedTab && tabRoot.contains(focusedTab) ? focusedTab.querySelector<HTMLElement>('.ash-tab-label')?.id : undefined;
		if (sticky) {
			this.model.stick(input);
		} else {
			this.model.unstick(input);
		}
		if (this.model.indexOf(input) !== previousIndex) {
			this.editorChangeEmitter.fire(Object.freeze({ kind: 'editorMoved', ...this.editorState(entry), previousIndex }));
		}
		this.publishEditorState(entry);
		if (focusedTabId) {
			// Pointer activation can retain the old row until click finishes. Focus its visible replacement.
			const tab = [...tabRoot.querySelectorAll<HTMLElement>('.ash-tab-label')]
				.find(label => label.id === focusedTabId && !label.closest('[hidden]'));
			tab?.focus();
		}
	}

	/** Resolve before routing requests so tab identity is consistent across groups and restores. */
	public resolveEditor(input: IResourceEditorInput, options: EditorOpenOptions, prepared?: ResolvedEditor<IEditorPaneDescriptor>): ResolvedEditor<IEditorPaneDescriptor> | Promise<ResolvedEditor<IEditorPaneDescriptor>> {
		// A provider may be disabled while group routing waits for an editor to close.
		if (prepared && ('error' in prepared || this.registry.hasEditorPane(prepared.descriptor))) return prepared;
		return this.editorResolver.resolveEditor(input, options, this.resolverContext);
	}

	public getEditorChoices(input: IResourceEditorInput, options?: { readonly includeExplicit?: boolean; }): readonly IEditorPaneDescriptor[] {
		return this.editorResolver.getEditors(input, this.resolverContext, options);
	}

	async openEditor(
		input: IResourceEditorInput,
		options: EditorOpenOptions & { readonly restoring?: boolean; } = {},
		transferredInstanceId?: EditorInstanceId,
		prepared?: ResolvedEditor<IEditorPaneDescriptor>,
		handoff?: { readonly source: IResourceEditorInput; readonly beforeClose: (pane: IEditorPane) => Promise<void>; },
	): Promise<IEditorPane> {
		if (input.toUntyped && options.preferredEditorId !== undefined && options.preferredEditorId !== input.editorId) {
			const previousIndex = this.model.indexOf(input);
			const index = transferredInstanceId !== undefined && previousIndex < 0 ? options.index : previousIndex;
			const pane = await this.openEditor(input.toUntyped(), { ...options, index }, transferredInstanceId, prepared, handoff);
			if (this.entry(input)) await this.closeEditor(input);
			return pane;
		}
		const discards = new EditorCloseDiscards();
		const handleOpenError = async (error: unknown, existing: EditorGroupEntry | undefined): Promise<IEditorPane> => {
			const pane = await this.showOpenError(input, options, error, existing, discards);
			// The error page reports the failure. Only a completed open can take ownership from the source group.
			if (transferredInstanceId !== undefined) throw error;
			return pane;
		};
		const sequence = ++this.openSequence;
		this.cancelPendingOpen();
		this.pendingOpenSequence = sequence;
		// Covers identity resolution and asynchronous factories, before a pending pane exists.
		using openLifetime = toDisposable(() => {
			if (this.pendingOpenSequence !== sequence) { return; }
			this.pendingOpenSequence = undefined;
			if (!this.isDisposed) { this.onDidFinishOpenEditor?.(); }
		});
		using identityLifetime = this.uriIdentity.retainUri(input.resource);
		try {
			const identity = this.uriIdentity.resolveCanonicalUri(input.resource);
			if (!(identity instanceof URI)) await identity;
		} catch (error) {
			if (!options.restoring) {
				// Explicit file opens can report access failures through their caller.
				throw error;
			}
			if (this.isDisposed || sequence !== this.openSequence) {
				throw new EditorOpenSupersededError(input);
			}
			return handleOpenError(error, this.entry(input));
		}
		this.assertNotDisposed();
		if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
		let existing = this.entry(input);
		let descriptor: IEditorPaneDescriptor;
		try {
			const resolution = this.resolveEditor(input, options, prepared);
			const resolved = resolution instanceof Promise ? await resolution : resolution;
			if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
			if ('error' in resolved) throw resolved.error;
			input = resolved.input;
			descriptor = resolved.descriptor;
			const resolvedIdentity = this.uriIdentity.resolveCanonicalUri(input.resource);
			if (!(resolvedIdentity instanceof URI)) await resolvedIdentity;
			if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
			existing = this.entry(input);
		} catch (error) {
			return handleOpenError(error, existing);
		}
		const limitedReplacement = this.model.editorLimit === 1 ? this.model.getEditorToReplace(input, options) : undefined;
		const willHandOff = handoff && this.entry(handoff.source)?.instanceId === limitedReplacement?.instanceId;
		if (!existing && limitedReplacement && !willHandOff && !await this.confirmCloseEditor(limitedReplacement.input, undefined, undefined, discards)) {
			throw new CancellationError('Replacing the editor was cancelled');
		}
		if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
		try {
			const confirmation = this.onWillOpenEditor?.(input, options);
			if (confirmation) await confirmation;
		} catch (error) {
			if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
			return handleOpenError(error, existing);
		}
		if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
		if (existing?.paneInstance.pane.id === descriptor.id && !options.forceReload) {
			if (handoff) await handoff.beforeClose(existing.paneInstance.pane);
			if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
			if (existing.input instanceof EditorInput) input = existing.input;
			const wasPreview = existing.preview;
			const previousIndex = this.model.indexOf(input);
			this.model.updateEditor(input, { ...options, pinned: options.pinned ?? (options.index !== undefined) });
			if (this.model.indexOf(input) !== previousIndex) {
				this.model.pin(input);
				this.editorChangeEmitter.fire(Object.freeze({ kind: 'editorMoved', ...this.editorState(existing), previousIndex }));
			}
			existing.labelListener.value = input.onDidChangeLabel?.(() => this.publishEditorState(existing));
			if (options.inactive && this.activeInput) {
				this.renderChrome();
			} else {
				this.activateEntry(existing, { preserveFocus: options.preserveFocus });
			}
			applyEditorOpenOptions(existing.paneInstance.pane, options);
			if (wasPreview !== existing.preview) this.publishEditorState(existing);
			return existing.paneInstance.pane;
		}

		let createdPane: EditorPane | undefined;
		let pane: EditorPane;
		try {
			const created = this.editorPaneService.instantiateEditorPane(descriptor, {
				input,
				configurationService: this.configurationService,
				contextKeyService: this.contextKeyService,
				...(this.titleActions ? {
					actionServices: {
						menuService: this.titleActions.menuService,
						contextMenuProvider: this.titleActions.contextMenuProvider,
						contextKeyService: this.scopedContextKeyService,
					},
				} : {}),
				keybindingService: this.keybindingService,
				keyboardLayoutService: this.keyboardLayoutService,
				fileService: this.fileService,
				textFileService: this.textFileService,
				languageResolver: this.languageResolver,
				diffService: this.diffService,
				instantiationService: this.instantiationService,
				accessibilityService: this.accessibilityService,
				languageDiagnosticsService: this.languageDiagnosticsService,
				workingCopyService: this.workingCopyService,
				onOpenLocation: this.onOpenLocation,
				onApplyWorkspaceEdit: this.onApplyWorkspaceEdit,
				...(this.onSave ? {
					onSave: () => {
						const entry = this.entry(input);
						// Reopening a retained pane can replace its input without recreating the pane.
						if (!createdPane || entry?.paneInstance.pane !== createdPane) return Promise.reject(new Error('Editor save is unavailable'));
						return this.onSave!(this, entry.input, createdPane).then(result => !!result);
					},
				} : {}),
			});
			pane = created instanceof Promise ? await created : created;
		} catch (error) {
			if (this.isDisposed || sequence !== this.openSequence) { throw new EditorOpenSupersededError(input); }
			return handleOpenError(error, existing);
		}
		if (this.isDisposed || sequence !== this.openSequence) {
			pane.dispose();
			throw new EditorOpenSupersededError(input);
		}
		createdPane = pane;
		pane.group = this;
		let paneInstance: EditorPaneInstance;
		try {
			paneInstance = this.panes.create(pane);
		} catch (error) {
			return handleOpenError(error, existing);
		}
		this.panes.setPending(paneInstance, options);
		try {
			const preparation = options.restoring ? this.prepareRestoredInput?.(input, pane.id, paneInstance.signal) : undefined;
			using recoveryReference = preparation ? await preparation : undefined;
			await pane.setInput(input, paneInstance.signal);
		} catch (error) {
			this.panes.disposePane(paneInstance);
			if (sequence !== this.openSequence) {
				throw new EditorOpenSupersededError(input);
			}
			return handleOpenError(error, existing);
		}

		try {
			// In a single-editor group, committing the destination already closes the source.
			if (handoff && sequence === this.openSequence) await handoff.beforeClose(pane);
		} catch (error) {
			this.panes.disposePane(paneInstance);
			throw error;
		}
		if (
			sequence !== this.openSequence ||
			this.panes.pendingPane !== paneInstance
		) {
			this.panes.disposePane(paneInstance);
			throw new EditorOpenSupersededError(input);
		}
		this.panes.clearPending(paneInstance);
		return this.commitEditorPane(input, options, paneInstance, existing, transferredInstanceId, discards);
	}

	private commitEditorPane(input: IResourceEditorInput, options: EditorOpenOptions & { readonly restoring?: boolean; }, paneInstance: EditorPaneInstance, existing: EditorGroupEntry | undefined, instanceId?: EditorInstanceId, discards?: EditorCloseDiscards): IEditorPane {
		const pane = paneInstance.pane;
		// Completed panes and error pages can commit; cancelled loads retain the previous tab.
		const pinned = options.pinned !== false || this.configurationService?.getValue<boolean>(EditorEnablePreviewConfiguration) === false || getEditorWorkingCopies(pane).some(copy => copy.isDirty);
		const replacing = this.model.getEditorToReplace(input, { ...options, pinned });
		const replacement = replacing ? this.paneEntries.get(replacing.instanceId) : undefined;
		const closedState = replacement ? this.editorState(replacement) : undefined;
		const result = this.model.openEditor(input, { ...options, pinned, ...(instanceId === undefined ? {} : { instanceId }) });
		const state = result.editor;
		const replaced = result.replaced ? this.paneEntries.get(result.replaced.instanceId) : undefined;
		if (replaced) {
			// clearInput can emit status changes while the replacement has no pane entry yet.
			discards?.apply(replaced.paneInstance.pane);
			this.paneEntries.deleteAndDispose(replaced.instanceId);
			this.panes.disposePane(replaced.paneInstance);
		}
		const entry = new EditorGroupEntry(state, paneInstance, this.uriIdentity.retainUri(input.resource));
		this.paneEntries.set(entry.instanceId, entry);
		if (closedState) {
			this.editorChangeEmitter.fire(Object.freeze({ kind: 'editorClosed', ...closedState, reason: existing || this.model.editorLimit === 1 ? 'replace' : 'previewReplace' }));
		}
		entry.labelListener.value = input.onDidChangeLabel?.(() => this.publishEditorState(entry));
		if (isEditorPaneWithStatus(pane)) {
			let languageId = pane.getStatus().languageId;
			entry.statusListener.value = pane.onDidChangeStatus(() => {
				const current = pane.getStatus().languageId;
				if (current !== languageId) { languageId = current; this.publishEditorState(entry); }
			});
		}
		paneInstance.observeWorkingCopy(change => {
			if (entry.preview && entry.isDirty) {
				this.model.pin(entry.input);
				this.publishEditorState(entry);
			} else if (this.paneEntries.get(entry.instanceId) === entry) {
				const editor = this.editorState(entry);
				this.titleControl.updateWorkingCopy(entry.instanceId, editor.isDirty, editor.hasExternalChange);
				this.editorChangeEmitter.fire(Object.freeze({ kind: 'editorStateChanged', ...editor, ...(change === 'dirty' && { dirtyOnly: true as const }) }));
			}
		});
		this.ordinaryContent = undefined;
		this.editorChangeEmitter.fire(Object.freeze({ kind: 'editorOpened', ...this.editorState(entry) }));
		if (options.inactive && (this.activeInput || options.restoring)) {
			paneInstance.setVisible(false);
			this.renderContent();
			this.renderChrome();
		} else {
			this.activateEntry(entry, { preserveFocus: options.preserveFocus });
		}
		applyEditorOpenOptions(pane, options);
		return pane;
	}

	private async showOpenError(input: IResourceEditorInput, options: EditorOpenOptions, error: unknown, existing: EditorGroupEntry | undefined, discards: EditorCloseDiscards): Promise<IEditorPane> {
		if (options.ignoreError || isCancellationError(error)) throw error;
		const displayError = this.resolveOpenError ? this.resolveOpenError(error, input, options, openOptions => this.openEditor(input, openOptions)) : error;
		// Failed reopens must not release the only owner of unsaved content. Keep its
		// pane (and normal close confirmation) alive while reporting the open error.
		if (existing && (getEditorWorkingCopies(existing.paneInstance.pane).some(copy => copy.isDirty) || !await this.confirmCloseEditor(existing.input))) {
			if (!options.inactive) this.activateEntry(existing, { preserveFocus: options.preserveFocus });
			await this.onOpenError?.(displayError, input, options);
			const current = this.entry(input)?.paneInstance.pane;
			if (!current) throw new CancellationError('The failed editor was closed');
			return current;
		}
		const created = this.editorPaneService.instantiateEditorPane(ErrorPlaceholderEditor.DESCRIPTOR, {
			instantiationService: this.instantiationService,
			error: displayError,
			onRetry: () => this.openEditor(input, { ...options, inactive: false, source: EditorOpenSource.USER }),
			onClose: () => this.closeEditor(input),
		});
		const pane = created instanceof Promise ? await created : created;
		const paneInstance = this.panes.create(pane);
		void pane.setInput(input, paneInstance.signal);
		// A failed resource owns a tab even when another file is already open.
		this.commitEditorPane(input, options, paneInstance, existing, undefined, discards);
		await this.onOpenError?.(displayError, input, options);
		const current = this.entry(input)?.paneInstance.pane;
		if (!current) throw new CancellationError('The failed editor was closed');
		return current;
	}

	private editorFilter?: (input: IResourceEditorInput) => boolean;

	/** Keep retained panes alive without presenting them in the current working set. */
	public setEditorFilter(filter: (input: IResourceEditorInput) => boolean, preferred?: IResourceEditorInput): void {
		this.editorFilter = filter;
		const selected = preferred && this.entry(preferred);
		const current = this.activeEntry;
		const next = selected && filter(selected.input) ? selected : current && filter(current.input) ? current : this.entries.find(entry => filter(entry.input));
		if (next && next !== current) {
			this.activateEntry(next, { preserveFocus: true });
			return;
		}
		if (current && !next) {
			this.model.clearActive();
			this.panes.deactivate();
			this.editorChangeEmitter.fire(Object.freeze({ kind: 'activeEditorChanged', editor: undefined }));
		}
		this.renderContent();
		this.renderChrome();
	}

	private get visibleEntries(): readonly EditorGroupEntry[] {
		const filter = this.editorFilter;
		return filter ? this.entries.filter(entry => filter(entry.input)) : this.entries;
	}

	activateEditor(input: IResourceEditorInput): IEditorPane {
		const entry = this.requireEntry(input);
		this.activateEntry(entry);
		return entry.paneInstance.pane;
	}

	getEditorPane(input: IResourceEditorInput): IEditorPane | undefined {
		return this.entry(input)?.paneInstance.pane;
	}

	async saveEditor(input: IResourceEditorInput, options: ISaveEditorsOptions = {}): Promise<IResourceEditorInput | undefined> {
		const entry = this.entry(input);
		if (!entry || this.isDisposed) { return undefined; }
		const pane = entry.paneInstance.pane;
		if (input.resource.scheme === Schemas.untitled && pane.saveDraft) {
			return pane.saveDraft();
		}
		if (options.saveAs || input.resource.scheme === Schemas.untitled) {
			return this.onSave?.(this, entry.input, pane);
		}
		if (!getEditorWorkingCopies(pane).some(copy => copy.isDirty)) { return entry.input; }
		if (!pane.save) { return undefined; }
		const { saveAs, ...saveOptions } = options;
		await pane.save(saveOptions);
		return !this.isDisposed && this.entry(input) === entry && !getEditorWorkingCopies(pane).some(copy => copy.isDirty) ? entry.input : undefined;
	}

	async confirmCloseEditor(input: IResourceEditorInput, closingGroups?: readonly GroupIdentifier[], closingEditors?: readonly IEditorIdentifier[], discards?: EditorCloseDiscards, reason?: EditorCloseReason): Promise<boolean> {
		const entry = this.entry(input);
		if (!entry) return true;
		// A clean file can still have unresolved save recovery; let the resource owner settle first.
		if (this.onWillCloseEditor) return this.onWillCloseEditor(this, entry.input, entry.paneInstance.pane, closingGroups, closingEditors, discards, reason);
		const pane = entry.paneInstance.pane;
		return !getEditorWorkingCopies(pane).some(copy => copy.isDirty) && (await pane.confirmClose?.() ?? true);
	}

	async closeEditor(input: IResourceEditorInput, options: EditorCloseOptions = {}): Promise<boolean> {
		if ((options.reason === undefined || options.reason === 'close') && ((input.capabilities ?? EditorInputCapabilities.None) & EditorInputCapabilities.CannotClose)) {
			return false;
		}
		const entry = this.entry(input);
		if (!entry) return false;
		const discards = options.discards ?? new EditorCloseDiscards();
		if (!options.skipConfirmation && !await this.confirmCloseEditor(input, undefined, undefined, discards, options.reason)) return false;
		if (this.paneEntries.get(entry.instanceId) !== entry) return true;
		this.doCloseEditor(entry, options.reason ?? 'close', discards);
		return true;
	}

	private get focusRecentEditorAfterClose(): boolean {
		return this.configurationService?.getValue<boolean>(EditorFocusRecentEditorAfterCloseConfiguration) !== false;
	}

	private doCloseEditor(entry: EditorGroupEntry, reason: EditorCloseReason, discards: EditorCloseDiscards): void {
		const index = this.model.indexOf(entry.input);
		if (index < 0) return;
		const closedState = this.editorState(entry, index);
		const wasActive = this.activeEntry === entry;
		const restoreFocus = wasActive && this.domNode.contains(this.domNode.ownerDocument.activeElement);
		const nextInput = this.model.closeEditor(entry.input, this.focusRecentEditorAfterClose);
		discards.apply(entry.paneInstance.pane);
		this.paneEntries.deleteAndDispose(entry.instanceId);
		this.panes.disposePane(entry.paneInstance);
		this.editorChangeEmitter.fire(Object.freeze({ kind: 'editorClosed', ...closedState, reason }));
		if (wasActive) {
			let next = nextInput ? this.entry(nextInput) : undefined;
			// A retained page can be more recent than the other tabs. Stay in the strip while tabs remain.
			if (next && this.editorFilter && !this.editorFilter(next.input)) next = this.visibleEntries[0];
			if (next?.paneInstance.pane.showEditorTab === false && entry.paneInstance.pane.showEditorTab !== false) {
				const tabbed = this.visibleEntries.filter(candidate => candidate.paneInstance.pane.showEditorTab !== false);
				next = tabbed.find(candidate => this.model.indexOf(candidate.input) >= index) ?? tabbed.at(-1) ?? next;
			}
			if (next) this.activateEntry(next, { focus: restoreFocus });
			else {
				this.editorChangeEmitter.fire(Object.freeze({ kind: 'activeEditorChanged', editor: undefined }));
			}
		}
		this.renderContent();
		this.renderChrome();
		if (restoreFocus && !this.activePane) { this.focus(); }
	}

	async reopenEditorWith(input: IResourceEditorInput, preferredEditorId: string, preserveFocus?: boolean): Promise<IEditorPane | undefined> {
		const original = this.entry(input);
		if (!original) return undefined;
		const candidate = original.paneInstance.pane.id === preferredEditorId ? input : input.toUntyped?.() ?? input;
		const pane = await this.openEditor(candidate, { preferredEditorId, index: this.model.indexOf(input), pinned: true, preserveFocus });
		if (pane.id === preferredEditorId && pane !== original.paneInstance.pane && this.entry(input) === original) {
			const target = this.entries.find(entry => entry.paneInstance.pane === pane);
			if (target) {
				if (original.sticky) this.stickEditor(target.input);
				// The replacement now owns the file reference, including any unsaved edits.
				await this.closeEditor(original.input, { skipConfirmation: true, reason: 'replace' });
			}
		}
		return pane;
	}

	async replaceEditor(input: IResourceEditorInput, replacement: IResourceEditorInput, beforeClose?: (pane: IEditorPane) => Promise<void>): Promise<void> {
		const resolution = await this.resolveEditor(replacement, {});
		replacement = resolution.input;
		const index = this.model.indexOf(input);
		if (index < 0) throw new RangeError(`Editor is not open in this group: ${input.resource}`);
		const wasSticky = this.isSticky(input);
		const previouslyActive = this.activeInput;
		const wasActive = this.activeEntry === this.entry(input);
		const viewState = this.saveEditorViewState(input);
		await this.openEditor(replacement, { index, inactive: !wasActive, preserveFocus: !wasActive, ...(beforeClose && { ignoreError: true }) }, undefined, resolution,
			beforeClose ? { source: input, beforeClose } : undefined);
		if (wasSticky) this.stickEditor(replacement);
		if (this.entry(input) !== this.entry(replacement)) {
			await this.closeEditor(input, { skipConfirmation: true, reason: 'replace' });
		}
		// Closing the source may change the layout. Restore only into a compatible pane.
		this.restoreEditorViewState(replacement, viewState);
		if (previouslyActive && !wasActive) this.activateEditor(previouslyActive);
	}

	getEditorInsertionIndex(target: IResourceEditorInput | undefined, position: EditorTabDropPosition): number {
		if (!target) return this.entries.length;
		const index = this.model.indexOf(target);
		if (index < 0) return this.entries.length;
		return position === 'before' ? index : index + 1;
	}

	moveEditor(input: IResourceEditorInput, targetIndex: number, options?: { readonly preservePreview: boolean; }): void {
		const sourceIndex = this.model.indexOf(input);
		if (sourceIndex < 0 || targetIndex === sourceIndex) return;
		const entry = this.entries[sourceIndex]!;
		const wasPreview = entry.preview;
		this.model.moveEditor(input, targetIndex > sourceIndex ? targetIndex - 1 : targetIndex);
		if (this.model.indexOf(input) === sourceIndex) return;
		// Choosing a new tab position commits the preview to the group.
		if (!options?.preservePreview) this.model.pin(input);
		this.renderContent();
		this.renderChrome();
		this.editorChangeEmitter.fire(Object.freeze({ kind: 'editorMoved', ...this.editorState(entry), previousIndex: sourceIndex }));
		if (wasPreview !== entry.preview) this.publishEditorState(entry);
	}

	private async openExternalEditors(dataTransfer: DataTransfer | null, target: IResourceEditorInput | undefined, position: EditorTabDropPosition): Promise<void> {
		if (!dataTransfer) return;
		const inputs = await extractExternalEditorInputs(dataTransfer);
		let index = this.getEditorInsertionIndex(target, position);
		for (const input of inputs) {
			const { uri, selection } = extractSelection(input.resource);
			const source = selection ? { ...input, resource: uri } : input;
			// A specialized host must not replace its content with an unsupported file drop.
			if (!this.getEditorChoices(source).length) continue;
			const range = selection ? new Range(selection.startLineNumber, selection.startColumn, selection.endLineNumber ?? selection.startLineNumber, selection.endColumn ?? selection.startColumn) : undefined;
			await this.openEditor(source, { index, selection: range });
			index += 1;
		}
	}

	async moveEditorTo(input: IResourceEditorInput, target: IEditorGroupView, targetIndex: number): Promise<void> {
		if (target === this) {
			this.moveEditor(input, targetIndex);
			return;
		}
		const entry = this.requireEntry(input);
		const veto = input.canMove?.(this.id, target.id);
		if (typeof veto === 'string') throw new Error(veto);
		const viewState = this.saveEditorViewState(input);
		const hidden = this.editorFilter && !this.editorFilter(input);
		const destination = await target.openEditor(input, {
			index: targetIndex, pinned: true, preferredEditorId: entry.paneInstance.pane.id,
			...(hidden && { inactive: true, preserveFocus: true, restoring: true, ignoreError: true }),
		}, entry.instanceId);
		if (this.entry(input) !== entry || target.getEditorPane(input) !== destination) throw new EditorOpenSupersededError(input);
		if (entry.sticky) target.stickEditor(input);
		await this.closeEditor(input, { skipConfirmation: true, reason: 'move' });
		if (!hidden) target.activateEditor(input);
		// Removing the source can resize the target; restore after its final layout and activation.
		target.restoreEditorViewState(input, viewState);
	}

	async setContent(content: Element): Promise<boolean> {
		const inputs = [...this.inputs];
		const closingEditors = inputs.map(editor => ({ editor, groupId: this.id }));
		const discards = new EditorCloseDiscards();
		for (const input of inputs) {
			if (!await this.confirmCloseEditor(input, [this.id], closingEditors, discards)) return false;
		}
		this.openSequence += 1;
		this.cancelPendingOpen();
		for (const entry of [...this.entries]) this.doCloseEditor(entry, 'reset', discards);
		this.ordinaryContent = content;
		this.renderContent();
		this.renderChrome();
		return true;
	}

	layout(dimension: IDimension): void {
		this.groupDimension = dimension;
		if (!this.tabsHosted) this.setProgressBarHost();
		const { top, right, bottom, left } = this.contentInsets;
		this.dimension = new Dimension(
			Math.max(0, dimension.width - left - right),
			Math.max(0, dimension.height - this.titleControl.height - top - bottom),
		);
		this.panes.layout(this.dimension);
		this.watermark?.layout(this.dimension.height);
	}

	public get titleHeight(): { readonly offset: number; readonly total: number; } {
		// Details begins below the tabs; breadcrumbs occupy only the editor column.
		return { offset: this.titleControl.tabsHeight, total: this.titleControl.height };
	}

	public setTitleVisible(visible: boolean): void {
		if (this.titleControl.setVisible(visible)) {
			this.panes.setToolbarHost(this.titleControl.editorToolbarHost);
			this.layout(this.groupDimension);
			this.sizeChangeEmitter.fire();
		}
	}

	public getSingleRowTabStripSize(projection?: IEditorTabStripProjection): IDimension | undefined {
		if (!projection) return this.titleControl.getSingleRowTabStripSize();
		const { inputs, newGroup } = projection;
		const next = newGroup ? inputs.at(-1) : this.model.getActiveEditorIn(inputs, this.focusRecentEditorAfterClose);
		return this.titleControl.getSingleRowTabStripSize(projection, next);
	}
	public get tabsHosted(): boolean { return this.titleControl.tabsHosted; }

	/** The window can host the tab row outside the group's own layout box. */
	public get hostedTabsTop(): number | undefined {
		return this.tabsHosted ? this.titleControl.tabStrip?.parentElement?.getBoundingClientRect().top : undefined;
	}

	public isTitleTarget(target: Node): boolean {
		return this.titleControl.domNode.contains(target);
	}

	public setTabStripHost(host: HTMLElement | undefined, headerHost?: HTMLElement): void {
		this.titleControl.setTabStripHost(host);
		this.setProgressBarHost(headerHost);
	}

	private setProgressBarHost(headerHost?: HTMLElement): void {
		// Follow the separator itself, including wrapped tabs and toolbars above breadcrumbs.
		const row = this.titleControl.headerElement;
		const target = headerHost ?? (row.hidden ? this.domNode : row);
		if (this.progressBar.element.parentElement !== target) target.append(this.progressBar.element);
	}

	public containsFocus(element: Element | null): boolean {
		return this.domNode.contains(element) || !!this.titleControl.tabStrip?.contains(element);
	}

	public setContentInsets(insets: IGridEdgeInsets): void {
		const { top, right, bottom, left } = this.contentInsets;
		if (top === insets.top && right === insets.right && bottom === insets.bottom && left === insets.left) {
			return;
		}
		this.contentInsets = insets;
		this.contentDomNode.style.width = `calc(100% - ${insets.left + insets.right}px)`;
		this.contentDomNode.style.margin = `${insets.top}px ${insets.right}px ${insets.bottom}px ${insets.left}px`;
		const titleStyle = this.titleControl.domNode.style;
		titleStyle.setProperty('--ash-editor-content-right-inset', `${insets.right}px`);
		titleStyle.setProperty('--ash-editor-content-left-inset', `${insets.left}px`);
		titleStyle.setProperty('--ash-editor-content-top-inset', `${insets.top}px`);
		// EditorPart applies insets before its Grid commits the final group dimensions.
	}

	public setEditorContentVisible(visible: boolean): void {
		if (this.contentVisible === visible) {
			return;
		}
		this.contentVisible = visible;
		this.contentDomNode.hidden = !visible;
		// Empty groups can outlive their workspace. Only subscribe their launcher
		// to menu changes while the group can actually display it.
		if (this.createEmptyState && !this.ordinaryContent && !this.visibleEntries.length) {
			this.renderContent();
			this.updateTabIndex();
		}
		this.activeEntry?.paneInstance.setVisible(visible ? true : false);
	}

	focus(): void {
		if (this.activePane) {
			this.panes.focus();
			return;
		}
		const emptyState = this.emptyState.value;
		if (emptyState) {
			if (emptyState.focus()) return;
			// With no available action the group is still a programmatic focus target.
			this.domNode.tabIndex = -1;
		}
		this.domNode.focus();
	}

	setSelection(active: IResourceEditorInput, inactiveSelection: readonly IResourceEditorInput[] = []): void {
		this.activateEntry(this.requireEntry(active), { inactiveSelection });
	}

	private activateEntry(entry: EditorGroupEntry, options: {
		readonly focus?: boolean;
		readonly inactiveSelection?: readonly IResourceEditorInput[];
		readonly preserveFocus?: boolean;
	} = {}): void {
		const changed = this.model.setActive(entry.input);
		for (const input of options.inactiveSelection ?? []) {
			if (input !== entry.input) this.model.setSelection(input, { toggle: true, range: false });
		}
		this.ordinaryContent = undefined;
		this.renderContent();
		this.panes.activate(entry.paneInstance, this.dimension);
		if (!this.contentVisible) {
			entry.paneInstance.setVisible(false);
		}
		if (changed) {
			this.editorChangeEmitter.fire(Object.freeze({
				kind: 'activeEditorChanged',
				...this.editorState(entry),
				...(options.preserveFocus ? { preserveFocus: true as const } : {}),
			}));
		}
		this.renderChrome();
		if (options.focus) this.panes.focus();
	}

	private renderContent(): void {
		const children: Element[] = [];
		if (this.contentVisible && this.createEmptyState && this.titleActions && !this.ordinaryContent && this.visibleEntries.length === 0) {
			this.emptyState.value ??= this.createEmptyState({
				document: this.domNode.ownerDocument,
				groupId: this.id,
				contextKeyService: this.scopedContextKeyService,
				contextMenuProvider: this.titleActions.contextMenuProvider,
			}, this.instantiationService);
			children.push(this.emptyState.value.element);
		} else {
			this.emptyState.clear();
		}
		if (this.ordinaryContent) {
			children.push(this.ordinaryContent);
		} else {
			if (this.watermark) {
				this.watermark.domNode.hidden = this.visibleEntries.length > 0;
				children.push(this.watermark.domNode);
			}
			children.push(...this.entries.map(entry => entry.paneInstance.domNode));
		}
		if (this.panes.pendingPane) children.push(this.panes.pendingPane.domNode);
		// Retained pane hosts keep their browsing contexts; tab order does not determine content order.
		for (const child of [...this.contentDomNode.children]) {
			if (!children.includes(child)) { child.remove(); }
		}
		for (const child of children) {
			if (child.parentElement !== this.contentDomNode) { this.contentDomNode.append(child); }
		}
	}

	private updateTabIndex(): void {
		if (this.activeInput || this.emptyState.value) { this.domNode.removeAttribute('tabindex'); }
		else { this.domNode.tabIndex = 0; }
	}

	/** Present the incoming tabs together once their panes and selection are ready. */
	deferTabUpdates(): IDisposable {
		this.deferredTabUpdates++;
		return toDisposable(() => {
			if (--this.deferredTabUpdates === 0 && !this.isDisposed) this.renderChrome();
		});
	}

	private renderChrome(): void {
		if (this.deferredTabUpdates) return;
		this.scopedContextKeyService?.setContext(ActiveEditorGroupLockedContext.key, this.isLocked);
		this.updateTabIndex();
		let label = localize('workbench.editorGroup.label', 'Editor group');
		if (!this.activeInput) { label = localize('workbench.editorGroup.emptyLabel', 'Empty editor group'); }
		else if (this.isLocked) { label = localize('workbench.editorGroup.lockedLabel', 'Editor group, locked'); }
		this.domNode.setAttribute('aria-label', label);
		const closeActionKeybinding = this.keybindingService?.lookupKeybinding('workbench.action.closeActiveEditor');
		const tabbedEntries = this.visibleEntries.filter(entry => entry.paneInstance.pane.showEditorTab !== false);
		this.titleControl.setEditors(tabbedEntries.map(entry => ({
			instanceId: entry.instanceId,
			input: entry.input,
			panelId: entry.panelId,
			tabId: entry.tabId,
			preview: entry.preview,
			sticky: entry.sticky,
			isDirty: entry.isDirty,
			hasExternalChange: entry.hasExternalChange,
			closeActionKeybinding,
		})), this.activeInput, this.activePane, this.model.selectedEditorIds);
		const input = this.activeInput;
		this.titleControl.setEditorTypes(input ? this.getEditorChoices(input) : [], async id => {
			if (input) await this.reopenEditorWith(input, id);
		});
	}

	private selectTab(input: IResourceEditorInput, modifiers: { toggle: boolean; range: boolean; }): boolean {
		if (!modifiers.toggle && !modifiers.range) return false;
		const entry = this.requireEntry(input);
		const restoreFocus = this.domNode.ownerDocument.activeElement?.id === entry.tabId;
		this.model.setSelection(input, modifiers);
		this.renderChrome();
		if (restoreFocus) this.domNode.ownerDocument.getElementById(entry.tabId)?.focus();
		return true;
	}

	private publishEditorState(entry: EditorGroupEntry): void {
		if (this.paneEntries.get(entry.instanceId) !== entry) return;
		this.renderChrome();
		this.editorChangeEmitter.fire(Object.freeze({ kind: 'editorStateChanged', ...this.editorState(entry) }));
	}

	private editorState(entry: EditorGroupEntry, index = this.model.indexOf(entry.input)): IEditorInstanceState {
		const workingCopies = getEditorWorkingCopies(entry.paneInstance.pane);
		return Object.freeze({
			groupId: this.id,
			instanceId: entry.instanceId,
			paneId: entry.paneInstance.pane.id,
			editor: entry.input,
			index,
			isActive: this.model.activeEditor === entry.input,
			isPreview: entry.preview,
			isSticky: entry.sticky,
			isDirty: workingCopies.some(copy => copy.isDirty),
			canRevert: workingCopies.length > 0,
			hasExternalChange: workingCopies.some(copy => copy.hasExternalChange),
		});
	}

	private entry(input: IResourceEditorInput): EditorGroupEntry | undefined {
		const state = this.model.findEditor(input);
		return state ? this.paneEntries.get(state.instanceId) : undefined;
	}

	private requireEntry(input: IResourceEditorInput): EditorGroupEntry {
		const entry = this.entry(input);
		if (!entry) {
			throw new RangeError(
				`Editor is not open in this group: ${input.resource}`,
			);
		}
		return entry;
	}

	public cancelPendingEditor(): void {
		this.openSequence++;
		this.cancelPendingOpen();
	}

	private cancelPendingOpen(): void {
		this.pendingOpenSequence = undefined;
		this.panes.cancelPending();
	}
}

export class EditorOpenSupersededError extends CancellationError {
	constructor(readonly input: IResourceEditorInput) {
		super(`Editor opening was superseded: ${input.resource}`);
		this.name = 'EditorOpenSupersededError';
	}
}

function reportEditorCloseError(error: unknown): void {
	console.error('Failed to close editor', error);
}
