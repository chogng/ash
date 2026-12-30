import './media/multiEditorTabsControl.css';
import { fillEditorsDragData } from '../../dnd.js';
import { EditorInputCapabilities, EditorResourceAccessor, SideBySideEditor, type IResourceEditorInput } from '../../../common/editor.js';
import { TAB_CLOSE_ACTION_ID } from '../../../../base/browser/ui/tablist/tabList.js';
import { stopEvent } from '../../../../base/browser/dom.js';
import { disposableWindowTimeout } from '../../../../base/browser/scheduler.js';
import { isPointerDragEvent } from '../../../../base/browser/ui/dnd/pointerDnd.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { IAction } from '../../../../base/common/actions.js';
import { getKeybindingLabel } from '../../../../base/common/keybindingLabels.js';
import { localize } from '../../../../nls.js';
import { EditorTabsControl, editorInputKey, getEditorTabDropEffect, type EditorTabDescriptor, type EditorTabsDelegate } from './editorTabsControl.js';
import { IResourceLabelService, type IResourceLabel, type ResourceLabels } from '../../labels.js';
import { DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { IContextKeyService, type IScopedContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ActiveEditorPinnedContext, ActiveEditorStickyContext, EditorTabsFocusContext, IsSessionsWindowContext } from '../../../common/contextkeys.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { getCustomEditorLabel, ICustomEditorLabelService } from '../../../services/editor/common/customEditorLabelService.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { basename, dirname } from '../../../../base/common/resources.js';
import { shorten } from '../../../../base/common/labels.js';
import { Schemas } from '../../../../base/common/network.js';
import type { EditorGroupModel } from '../../../common/editor/editorGroupModel.js';
import {
	EditorLabelFormatConfiguration,
	EditorShowIconsConfiguration,
	EditorTitleScrollbarPositionConfiguration,
	type EditorLabelFormat,
} from '../../../services/editor/common/editorConfiguration.js';
import { WorkbenchTabsControl, type WorkbenchTabsOptions } from './workbenchTabsControl.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { isEditorTabCopyRequested } from './editorTabDragAndDrop.js';

const DRAG_OVER_ACTIVATE_DELAY = 1500;

/** Renders every open Editor in one reorderable tab list. */
export class MultiEditorTabsControl extends EditorTabsControl {
	private readonly tabs: WorkbenchTabsControl<EditorTabDescriptor>;
	private readonly labels: ResourceLabels;
	private previewedInput: IResourceEditorInput | undefined;
	private readonly pointerPreview = this._register(new MutableDisposable<IDisposable>());
	private editors: readonly EditorTabDescriptor[] = [];
	private activeInput: IResourceEditorInput | undefined;
	private selectedIds: ReadonlySet<string> | undefined;
	private readonly tabContext: IScopedContextKeyService;
	private readonly renderedLabels = new Map<string, { readonly label: IResourceLabel; readonly context: IScopedContextKeyService; signature: string | undefined; }>();
	private readonly unpinActions = new Map<string, IAction>();
	private readonly protectedCloseActions = new Map<string, IAction>();

	constructor(
		container: HTMLElement,
		private readonly delegate: EditorTabsDelegate,
		private readonly model: EditorGroupModel,
		@IResourceLabelService resourceLabels: IResourceLabelService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ICustomEditorLabelService private readonly customLabels: ICustomEditorLabelService,
		@ILabelService private readonly labelService: ILabelService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(container);
		this.domNode.classList.add('ash-multi-editor-tabs-control');
		this.tabContext = this._register(contextKeyService.createScoped(this.domNode));
		this.labels = this._register(resourceLabels.createGroup());
		this.labels.setIconVisibility(configurationService.getValue<boolean>(EditorShowIconsConfiguration));
		if (!delegate.overflowMenu) this.updateScrollbarPosition();
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(EditorShowIconsConfiguration)) this.labels.setIconVisibility(configurationService.getValue<boolean>(EditorShowIconsConfiguration));
			if (!delegate.overflowMenu && event.affectsConfiguration(EditorTitleScrollbarPositionConfiguration)) this.updateScrollbarPosition();
			if (event.affectsConfiguration(EditorLabelFormatConfiguration)) {
				this.setEditors(this.editors, this.activeInput, this.selectedIds);
			}
		}));
		this._register(workspaceContextService.onDidChangeWorkspace(() => this.setEditors(this.editors, this.activeInput, this.selectedIds)));
		this._register(customLabels.onDidChange(() => this.setEditors(this.editors, this.activeInput, this.selectedIds)));
		this._register(labelService.onDidChangeFormatters(() => this.setEditors(this.editors, this.activeInput, this.selectedIds)));
		this.tabs = this._register(instantiationService.createInstance(WorkbenchTabsControl<EditorTabDescriptor>, this.domNode, {
			ariaLabel: delegate.tabListLabel ?? localize({ bundle: 'ash.regions', key: 'openEditors' }, 'Open editors'),
			overflowMenu: delegate.overflowMenu && {
				provider: delegate.overflowMenu,
				resizeTargets: delegate.overflowResizeTargets,
				getIcon: editor => editor.input.getIcon?.() ?? Lxicon.file,
			},
			draggable: true,
			getDragCount: () => this.model.selectedEditorIds.size,
			dragAndDrop: {
				canDrop: event => getEditorTabDropEffect(delegate, event) !== 'none',
				onDragStart: (editor, event) => {
					delegate.startDrag(editor.input);
					if (!event?.dataTransfer) return;
					event.dataTransfer.effectAllowed = 'copyMove';
					instantiationService.invokeFunction(fillEditorsDragData, this.model.selectedEditors, event);
				},
				onDragEnter: (_target, _position, event) => {
					this.previewedInput = undefined;
					if (event.dataTransfer) event.dataTransfer.dropEffect = getEditorTabDropEffect(delegate, event);
				},
				onDragOver: (target, _position, event, duration) => {
					if (isPointerDragEvent(event)) {
						if (this.previewedInput !== target?.input) {
							this.previewedInput = target?.input;
							this.pointerPreview.value = target && disposableWindowTimeout(container.ownerDocument.defaultView!, () => delegate.preview(target.input), DRAG_OVER_ACTIVATE_DELAY);
						}
						return;
					}
					if (event.dataTransfer) event.dataTransfer.dropEffect = getEditorTabDropEffect(delegate, event);
					if (target && duration >= DRAG_OVER_ACTIVATE_DELAY && target.input !== this.previewedInput) {
						this.previewedInput = target.input;
						delegate.preview(target.input);
					}
				},
				onDragLeave: () => {
					this.pointerPreview.clear();
					this.previewedInput = undefined;
				},
				onDrop: (target, position, event) => {
					this.previewedInput = undefined;
					if (!isPointerDragEvent(event)) event.stopPropagation();
					if (delegate.isDragging()) delegate.drop(target?.input, position, isEditorTabCopyRequested(event));
					else if (!isPointerDragEvent(event)) delegate.dropExternal(event, target?.input, position);
				},
				onDragEnd: () => {
					this.pointerPreview.clear();
					this.previewedInput = undefined;
					delegate.endDrag();
				},
			},
			onActivate: (editor) => delegate.activate(editor.input),
			onSelect: (editor, event) => delegate.select?.(editor.input, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey }) ?? false,
			onClose: (editor) => delegate.close(editor.input),
			onTabDoubleClick: editor => delegate.pinEditor(editor.input),
			onTabContextMenu: (editor, event, tab) => {
				if (!delegate.showContextMenu) return;
				stopEvent(event);
				delegate.showContextMenu(editor.input, event, tab);
			},
		} satisfies WorkbenchTabsOptions<EditorTabDescriptor>));
	}

	private updateScrollbarPosition(): void {
		this.domNode.dataset.scrollbarPosition = this.configurationService.getValue(EditorTitleScrollbarPositionConfiguration);
	}

	setEditors(editors: readonly EditorTabDescriptor[], activeInput: IResourceEditorInput | undefined, selectedIds?: ReadonlySet<string>): void {
		this.editors = editors;
		this.activeInput = activeInput;
		this.selectedIds = selectedIds;
		const sessions = this.tabContext.getValue(IsSessionsWindowContext.key) === true;
		const format = this.configurationService.getValue<EditorLabelFormat>(EditorLabelFormatConfiguration);
		// Both tab rows use the whole group so pinning never removes disambiguation.
		const groupLabels = this.model.getEditors().map(input => editorInputLabel(input, this.labelService, this.customLabels));
		const labels = new Map(editors.map(editor => {
			const label = editorInputLabel(editor.input, this.labelService, this.customLabels);
			if (format === 'short') {
				label.description = label.description === undefined ? undefined : basename(dirname(editor.input.resource));
			} else if (format === 'long') {
				label.description = label.description === undefined ? undefined : this.labelService.getUriLabel(dirname(editor.input.resource));
			} else if (format === 'default' && label.description !== undefined) {
				const peers = groupLabels.filter(peer => peer.name === label.name && peer.description !== undefined);
				if (peers.length <= 1) {
					label.description = undefined;
				} else {
					let descriptions = peers.map(peer => peer.description!);
					// Relative directories can coincide across workspace roots or remote hosts.
					if (new Set(descriptions).size !== descriptions.length) {
						descriptions = peers.map(peer => this.labelService.getUriLabel(dirname(peer.input.resource)));
					}
					if (new Set(descriptions).size !== descriptions.length) {
						descriptions = peers.map((peer, index) => `${peer.input.resource.authority} • ${descriptions[index]}`);
					}
					label.description = shorten(descriptions, this.labelService.getSeparator(editor.input.resource?.scheme ?? '', editor.input.resource?.authority))[peers.findIndex(peer => peer.input === editor.input)];
				}
			}
			return [editor.input, label] as const;
		}));
		const activeKey = activeInput ? editors.find(editor => editorInputKey(editor.input) === editorInputKey(activeInput))?.instanceId : undefined;
		this.tabs.setTabs(editors.map((editor) => {
			const label = labels.get(editor.input)!;
			let primaryAction = this.unpinActions.get(editor.instanceId);
			if (editor.sticky && !primaryAction) {
				const unpinLabel = localize('workbench.unpinEditor', 'Unpin');
				primaryAction = {
					id: 'workbench.action.unpinActiveEditor',
					label: unpinLabel,
					tooltip: unpinLabel,
					icon: Lxicon.pinned,
					enabled: true,
					run: () => {
						const current = this.editors.find(candidate => candidate.instanceId === editor.instanceId)!;
						this.delegate.unstickEditor(current.input);
					},
				};
				// Retain the action across state updates so its focused button stays in place.
				this.unpinActions.set(editor.instanceId, primaryAction);
			}
			if (!editor.sticky && ((editor.input.capabilities ?? EditorInputCapabilities.None) & EditorInputCapabilities.CannotClose)) {
				let closeAction = this.protectedCloseActions.get(editor.instanceId);
				if (!closeAction) {
					closeAction = {
						id: TAB_CLOSE_ACTION_ID,
						label: localize('workbench.closeEditor', 'Close'),
						tooltip: localize('workbench.closeEditor', 'Close'),
						icon: Lxicon.close,
						enabled: false,
						run: () => this.delegate.close(editor.input),
					};
					this.protectedCloseActions.set(editor.instanceId, closeAction);
				}
				primaryAction = closeAction;
			}
			let ariaDescription = localize('workbench.editorUnpinnedTabHint', 'Use Pin to pin this tab.');
			if (editor.sticky) {
				ariaDescription = localize('workbench.editorPinnedTabHint', 'Pinned tab. Use Unpin to unpin.');
			} else if (editor.preview) {
				ariaDescription = localize('workbench.editorPreviewTabHint', 'Double-click or use Keep Open to keep this tab open. Use Pin to pin this tab.');
			}
			return {
				id: editor.instanceId,
				value: editor,
				label: label.name,
				description: label.description,
				renderLabel: container => {
					const store = new DisposableStore();
					const resourceLabel = store.add(this.labels.create(container, { hoverTargetOverride: container }));
					store.add(resourceLabel.onDidRender(() => {
						const current = this.editors.find(candidate => candidate.instanceId === editor.instanceId)!;
						this.updateTabState(current, resourceLabel);
					}));
					const context = store.add(this.tabContext.createScoped(container));
					EditorTabsFocusContext.bindTo(context).set(true);
					this.renderedLabels.set(editor.instanceId, { label: resourceLabel, context, signature: undefined });
					store.add(toDisposable(() => this.renderedLabels.delete(editor.instanceId)));
					store.add(toDisposable(() => this.unpinActions.delete(editor.instanceId)));
					store.add(toDisposable(() => this.protectedCloseActions.delete(editor.instanceId)));
					return store;
				},
				// The resource label owns one hover for the whole tab, including its padding.
				tooltip: '',
				closeActionTooltip: !sessions && editor.closeActionKeybinding
					? localize('workbench.closeEditorWithKeybinding', 'Close ({0})', getKeybindingLabel(editor.closeActionKeybinding))
					: localize('workbench.closeEditor', 'Close'),
				closeActionKeybinding: sessions ? editor.closeActionKeybinding : undefined,
				ariaLabel: editorTabAriaLabel(editor, label.name),
				ariaDescription,
				state: editorTabState(editor),
				preview: editor.preview,
				primaryAction,
				tabId: editor.tabId,
				panelId: editor.panelId,
			};
		}), activeKey, selectedIds, () => this.updateLabels(editors, labels));
	}

	private updateLabels(editors: readonly EditorTabDescriptor[], labels: ReadonlyMap<IResourceEditorInput, ReturnType<typeof editorInputLabel>>): void {
		for (const editor of editors) {
			const rendered = this.renderedLabels.get(editor.instanceId)!;
			rendered.context.bufferChangeEvents(() => {
				rendered.context.setContext(ActiveEditorPinnedContext.key, !editor.preview);
				rendered.context.setContext(ActiveEditorStickyContext.key, editor.sticky);
			});
			const label = labels.get(editor.input)!;
			const icon = editor.input.getIcon?.();
			const resource = EditorResourceAccessor.getOriginalUri(editor.input, { supportSideBySide: SideBySideEditor.BOTH });
			const extraClasses = editor.input.getLabelExtraClasses?.();
			const title = editor.input.getTitle?.();
			const signature = JSON.stringify([resource, label.name, label.description, icon, extraClasses, title]);
			// Resource labels recreate their text when updated; selection must retain the click target.
			if (rendered.signature !== signature) {
				rendered.signature = signature;
				const ariaLabel = label.description ? `${label.name}, ${label.description}` : label.name;
				rendered.label.setResource({ resource, name: label.name, description: label.description }, { ariaLabel, title, forceLabel: true, icon, extraClasses, fileDecorations: { colors: true, badges: true } });
			}
			this.updateTabState(editor, rendered.label);
		}
		this.tabs.layout();
	}

	override updateWorkingCopy(editor: EditorTabDescriptor): void {
		const rendered = this.renderedLabels.get(editor.instanceId);
		if (!rendered) return;
		this.editors = this.editors.map(item => item.instanceId === editor.instanceId ? editor : item);
		this.updateTabState(editor, rendered.label);
	}

	private updateTabState(editor: EditorTabDescriptor, label: IResourceLabel): void {
		const name = label.element.getAttribute('aria-label') ?? editorInputLabel(editor.input, this.labelService, this.customLabels).name;
		this.tabs.updateTabState(editor.instanceId, editor, editorTabState(editor), editorTabAriaLabel(editor, name));
	}

	setConnectedToContent(touchesContent: boolean): void {
		this.tabs.setConnectedToContent(touchesContent);
	}
}

function editorTabState(editor: EditorTabDescriptor): string | undefined {
	return editor.hasExternalChange ? 'conflict' : editor.isDirty ? 'dirty' : undefined;
}

function editorTabAriaLabel(editor: EditorTabDescriptor, name: string): string {
	const state = editor.hasExternalChange ? localize('workbench.editor.externalChange', 'conflict with changes on disk') : editor.isDirty ? localize('workbench.editor.unsavedChanges', 'unsaved changes') : undefined;
	return state ? `${name}, ${state}` : name;
}

function editorInputLabel(input: IResourceEditorInput, labelService: ILabelService, customLabels: ICustomEditorLabelService): { readonly input: IResourceEditorInput; readonly name: string; description: string | undefined; } {
	const explicitLabel = input.label?.trim();
	const name = getCustomEditorLabel(input, customLabels) || explicitLabel || labelService.getUriBasenameLabel(input.resource);
	const parent = dirname(input.resource);
	const hasDirectory = input.resource.scheme !== Schemas.untitled || parent.path !== '/';
	const description = hasDirectory && input.showBreadcrumbs !== false && (!explicitLabel || !/[\\/]/u.test(explicitLabel))
		? labelService.getUriLabel(parent, { relative: true })
		: undefined;
	return { input, name, description };
}
