import type { ArtifactEditorToolbarOptions } from '../../artifact/browser/artifactEditorToolbar.js';
import type { ArtifactPresentation } from '../../artifact/browser/artifactPresentation.js';
import { artifactDropdownProvider } from '../../artifact/browser/artifactContextMenu.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { getCanvasDocumentOptions } from './canvasDocumentOptions.js';
import type { IAssetPickerTarget } from '../../assets/browser/assetPickerWidget.js';
import { ArtifactAssetMount } from '../../artifact/browser/artifactAssets.js';
import './canvasWorkspace.css';
import { addDisposableListener, h, type IDimension } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Event } from '../../../../base/common/event.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { Action2, type IAction2Options, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { FloatingToolbar, type IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey, type ContextKeyExpression, type IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { Constructor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import type { MenuId } from '../../../../platform/actions/common/actions.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { CanvasWorkspaceId } from '../../canvas/common/canvasKinds.js';
import { CanvasEditorMode } from '../common/canvasEditorModes.js';
import { CanvasFrameNavigator } from './canvasFrameNavigator.js';
import { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import { CanvasWorkingCopy } from './workingCopy/canvasWorkingCopy.js';
import { getFocusedCanvasEditor, ICanvasEditorService } from './canvasEditorService.js';
import { versionConflict, type ArtifactVersionTarget } from '../../artifact/browser/artifactVersionHistory.js';

export function registerCanvasWorkspaceAction<T extends CanvasWorkspace>(
	type: Constructor<T>, options: IAction2Options, run: (workspace: T, accessor: ServicesAccessor, fromShortcut: boolean) => unknown,
): void {
	registerAction2(class extends Action2 {
		constructor() { super(options); }
		override run(accessor: ServicesAccessor, source?: unknown) {
			const workspace = CanvasWorkspace.resolveActionTarget(type, source, options.precondition, options.keybinding ? accessor : undefined);
			if (workspace) return run(workspace, accessor, source === undefined);
			return undefined;
		}
	});
}

export const ActiveArtifactWorkspace = new RawContextKey<CanvasWorkspaceId | undefined>('sessions.artifacts.activeCanvasWorkspace', undefined);
export const ArtifactWorkspaceCanEdit = new RawContextKey<boolean>('sessions.artifacts.canvasWorkspaceCanEdit', false);
export const CanvasOpenDocumentMenu = new RawContextKey<string | undefined>('sessions.artifacts.canvasOpenDocumentMenu', undefined);

/** Canvas modes borrow document lifecycle and geometry; their contribution owns all mode-specific controls. */
export class CanvasWorkspace extends Disposable {
	private static readonly targets = new WeakMap<HTMLElement, CanvasWorkspace>();
	public editorToolbarOptions?: ArtifactEditorToolbarOptions;

	public static mount(instantiation: IInstantiationService, container: HTMLElement, document: CanvasWorkingCopy): CanvasWorkspace {
		const descriptor = getCanvasDocumentOptions(document.mode)?.workspace;
		if (!descriptor) throw new Error(`Unknown canvas workspace: ${document.mode}`);
		const workspace = instantiation.createInstance(descriptor.ctor, document);
		try {
			workspace.create(container);
			return workspace;
		} catch (error) {
			workspace.dispose();
			throw error;
		}
	}

	public domNode!: HTMLElement;
	protected editor!: CanvasEditorWidget;
	protected assetPicker!: ArtifactAssetMount;
	protected readonly openDocumentMenu: MenuId | undefined = Menus.ArtifactFloatingToolbar;
	private bottomToolbar: FloatingToolbar | undefined;
	public get toolbar(): FloatingToolbar | undefined { return this.bottomToolbar; }
	public get canvasEditor(): CanvasEditorWidget { return this.editor; }
	public get comments() { return this.editor.comments.view; }
	protected contentDomNode!: HTMLElement;
	private navigator?: CanvasFrameNavigator;
	private activePresentation?: ArtifactPresentation;
	private workspaceVisible = false;
	private activeWorkspace: IContextKey<CanvasWorkspaceId | undefined> | undefined;
	private initialFrame: string | undefined;
	protected get ownerDocument(): Document { return this.domNode.ownerDocument; }
	public get title(): string { return this.document.editorLabel; }
	public get onDidChangeTitle() { return Event.any(this.document.onDidChangeLabel, this.document.onDidChangeContent); }
	public get artifactKind() { return this.document.kind; }

	constructor(
		protected readonly document: CanvasWorkingCopy,
		@IInstantiationService protected readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@ICanvasEditorService private readonly canvasEditors: ICanvasEditorService,
	) { super(); }

	/** A forwarded action can outlive its menu, selection or editor. */
	protected canRun(precondition: ContextKeyExpression | undefined): boolean {
		return !this.isDisposed && this.activeWorkspace?.get() === this.document.mode && this.editor.canRun(precondition);
	}

	/** The body and title bar may live in different windows while a workspace is popped out. */
	public registerTarget(element: HTMLElement): IDisposable {
		CanvasWorkspace.targets.set(element, this);
		return toDisposable(() => CanvasWorkspace.targets.delete(element));
	}

	public static getFocused(element: HTMLElement): CanvasWorkspace | undefined {
		for (let node: HTMLElement | null = element; node; node = node.parentElement) {
			const workspace = CanvasWorkspace.targets.get(node);
			if (workspace) return workspace;
		}
		return undefined;
	}

	/** Only shortcut-enabled actions may resolve an omitted source from the focused canvas. */
	public static resolveActionTarget<T extends CanvasWorkspace>(
		type: Constructor<T>, source: unknown, precondition: ContextKeyExpression | undefined, focusFallback?: ServicesAccessor,
	): T | undefined {
		if (source === undefined && focusFallback) source = getFocusedCanvasEditor(focusFallback);
		if (source instanceof CanvasEditorWidget) {
			const owner = CanvasWorkspace.getFocused(source.domNode);
			if (!(owner instanceof type) || owner.canvasEditor !== source) return undefined;
			source = owner;
		}
		return source instanceof type && source.canRun(precondition) ? source : undefined;
	}

	public create(container: HTMLElement): void {
		const { document } = this;
		this.domNode = h(container.ownerDocument, 'section', { className: 'ash-artifacts-workspace', attributes: { 'data-artifact-mode': document.mode } });
		this.contentDomNode = h(this.ownerDocument, 'div', { className: 'ash-artifacts-workspace-content' });
		this.domNode.append(this.contentDomNode);
		container.append(this.domNode);
		const scope = this._register(this.contextKeys.createScoped(this.domNode));
		ArtifactKindContext.bindTo(scope).set(this.artifactKind);
		this.editorToolbarOptions = { contextKeyService: scope };
		this.activeWorkspace = ActiveArtifactWorkspace.bindTo(scope);
		const canEdit = ArtifactWorkspaceCanEdit.bindTo(scope);
		const scopedInstantiation = this._register(this.instantiation.createChild(new ServiceCollection([IContextKeyService, scope])));
		this.editor = this._register(scopedInstantiation.createInstance(CanvasEditorWidget, this.ownerDocument, document));
		this.contentDomNode.append(this.editor.domNode);
		this.editor.initialize();
		this._register(addDisposableListener(this.editor.domNode, 'focusin', () => {
			if (this.activeWorkspace?.get()) { this.canvasEditors.setActiveEditor(this.editor); }
		}));
		CanvasOpenDocumentMenu.bindTo(scope).set(document.artifactKind ? undefined : this.openDocumentMenu?.id);
		this._register(this.registerTarget(this.domNode));
		this.createModeContent(scopedInstantiation);
		this.assetPicker = this._register(scopedInstantiation.createInstance(ArtifactAssetMount, this, this.contentDomNode, {
			get documentId() { return document.model.value.documentId; },
			supportsImages: true,
			dropTarget: getCanvasDocumentOptions(document.kind)?.assetDropTarget === 'editor' ? this.editor.domNode : this.editor.canvasDomNode,
			canInsert: event => this.editor.canInsertAsset(event),
			insert: (asset, event) => this.editor.insertAsset(asset, event),
			focus: () => this.focus(),
			layout: () => this.editor.layout({ width: this.editor.domNode.clientWidth, height: this.editor.domNode.clientHeight }),
			reveal: () => this.revealAssets(),
		} satisfies IAssetPickerTarget));
		let documentId = document.model.value.documentId;
		this._register(document.model.onDidChange(() => {
			if (documentId === document.model.value.documentId) return;
			documentId = document.model.value.documentId;
			this.assetPicker.restorePinnedCollection();
		}));
		if (document.artifactKind && !this.editor.presentedFrame) { this.initialFrame = document.model.value.shapes[0]?.id; }
		const updateModeContext = this.bindToolbarContext?.(scope);
		const updateContext = () => scope.bufferChangeEvents(() => {
			canEdit.set(!document.isBusy);
			updateModeContext?.();
		});
		this._register(document.onDidChange(updateContext));
		if (updateModeContext) {
			this._register(document.model.onDidChange(updateContext));
			this._register(this.editor.onDidChangeView(updateContext));
		}
		updateContext();
	}

	protected mountBottomToolbar(instantiation: IInstantiationService, options: {
		readonly menuId?: MenuId;
		readonly ariaLabel?: () => string;
		readonly useToolActions?: boolean;
		readonly moreActionsPlacement?: IFloatingToolbarOptions['moreActionsPlacement'];
		readonly actionViewItemProvider?: IFloatingToolbarOptions['actionViewItemProvider'];
		readonly responsiveBehavior?: IFloatingToolbarOptions['responsiveBehavior'];
	} = {}): FloatingToolbar {
		const contextMenuProvider = artifactDropdownProvider(instantiation.get(IContextMenuService), { getCheckedActionsRepresentation: () => 'radio' });
		const getLabel = options.ariaLabel ?? (() => localize('sessions.artifacts.canvasTools', 'Canvas tools'));
		const toolOptions = options.useToolActions === false
			? {
				contextKeyService: this.editor.contextKeys,
				actionViewItemProvider: options.actionViewItemProvider,
				responsiveBehavior: options.responsiveBehavior,
			}
			: this.editor.toolActions.toolbarOptions(contextMenuProvider, instantiation.get(IContextViewService), () => this.editor.focus(), {
				actionViewItemProvider: options.actionViewItemProvider,
				responsiveBehavior: options.responsiveBehavior,
			});
		const toolbar = this.bottomToolbar = this._register(instantiation.createInstance(FloatingToolbar, this.editor.stageDomNode, {
			menuId: options.menuId ?? Menus.ArtifactFloatingToolbar,
			position: 'bottom-center',
			...toolOptions,
			moreActionsPlacement: options.moreActionsPlacement,
			actionContext: this.editor,
			ariaLabel: getLabel(),
			contextMenuProvider,
		}));
		this._register(this.editor.setBottomInset(() => ({ top: toolbar.element.offsetTop, height: toolbar.element.offsetHeight })));
		this._register(this.editor.onDidHideView(() => toolbar.actions.hideDropdown()));
		this._register(onDidChangeLanguage(() => toolbar.actions.setAriaLabel(getLabel())));
		return toolbar;
	}

	protected revealAssets(): boolean { return false; }
	protected createModeContent(_instantiation: IInstantiationService): void { }
	protected bindToolbarContext?(contextKeys: IContextKeyService): () => void;
	protected addFrame(width: number, height: number, children: readonly CanvasShape[] = [], undoGroup?: object): string {
		this.editor.setMode(CanvasEditorMode.Design);
		const frames = this.document.model.value.shapes;
		const x = Math.max(0, ...frames.map(shape => shape.x + shape.width + 40));
		const frame: CanvasShape = { id: generateUuid(), kind: 'frame', x, y: 0, width, height, rotation: 0, fill: '#ffffff', clip: true, children };
		this.document.model.applyEdit([...frames, frame], undefined, undefined, undoGroup);
		this.editor.revealShape(frame.id);
		return frame.id;
	}
	protected getOrCreateFrameNavigator(): CanvasFrameNavigator {
		if (this.navigator) return this.navigator;
		const pages = this.navigator = this._register(new CanvasFrameNavigator(this.contentDomNode, this.editor, this.document));
		this.bindPresentation(pages.presentation);
		return pages;
	}

	protected bindPresentation(presentation: ArtifactPresentation): void {
		this._register(presentation.onDidChangeOpen(open => {
			this.activePresentation = open ? presentation : undefined;
			if (open) presentation.setVisible(this.workspaceVisible);
			this.updateToolbarActive();
			this.editor.setPresentationActive(open);
		}));
	}

	private updateToolbarActive(): void {
		const active = this.workspaceVisible && !this.activePresentation;
		this.assetPicker.setActive(active);
		this.activeWorkspace?.set(active ? this.document.mode : undefined);
	}
	public setVisible(visible: boolean): void {
		this.workspaceVisible = visible;
		this.updateToolbarActive();
		this.activePresentation?.setVisible(visible);
		this.editor.setVisible(visible);
		if (visible) { this.canvasEditors.setActiveEditor(this.editor); }
		else { this.canvasEditors.removeEditor(this.editor); }
	}
	public layout(dimension: IDimension): void {
		this.domNode.classList.toggle('narrow', dimension.width < 600);
		this.editor.layout({ width: this.editor.domNode.clientWidth || dimension.width, height: dimension.height });
	}
	protected revealInitialShape(id: string): void { this.editor.revealShape(id); }
	public revealInitialContent(): void {
		const { clientWidth, clientHeight } = this.contentDomNode;
		if (this.initialFrame && clientWidth > 0 && clientHeight > 0) {
			this.editor.layout({ width: clientWidth, height: clientHeight });
			this.revealInitialShape(this.initialFrame);
			this.initialFrame = undefined;
		}
	}
	public focus(): void {
		if (this.activePresentation) this.activePresentation.focus();
		else this.editor.focus();
	}
	public getAccessibleContent(): string {
		return [this.title, getCanvasDocumentOptions(this.document.mode)?.workspace?.help, this.editor.getAccessibleContent()].filter(Boolean).join('\n');
	}

	protected override disposeCore(): void {
		if (this.editor) {
			this.editor.setVisible(false);
			this.canvasEditors.removeEditor(this.editor);
		}
		super.disposeCore();
		this.domNode?.remove();
	}
}

export function canvasVersions(document: CanvasWorkingCopy): ArtifactVersionTarget {
	return {
		resource: document.resource,
		lines: content => JSON.stringify(JSON.parse(content), undefined, 2).split('\n'),
		capture() {
			const expected = document.model.version;
			const canWrite = document.captureWriteCheck(true);
			return {
				content: document.model.serialized,
				check() {
					if (!canWrite(expected)) throw versionConflict();
				},
				async save() {
					if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
				},
				restore: content => document.restoreVersion(content, expected),
			};
		},
	};
}
