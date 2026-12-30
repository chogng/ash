import { registerStandaloneCanvas } from './canvasCatalog.js';
import type { ArtifactEditorToolbarOptions } from '../../artifact/browser/artifactEditorToolbar.js';
import { AgentWindowModeContext, ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { createCanvasShareSource } from './canvasShare.js';
import { getCanvasDocumentOptions, getCanvasExportActions, offersCanvasCopy, registerCanvasDocumentOptions, type CanvasDocumentOptions, type CanvasWorkspaceDescriptor } from './canvasDocumentOptions.js';
import type { IAssetPickerTarget } from '../../assets/browser/assetPickerWidget.js';
import { ArtifactAssetMount } from '../../artifact/browser/artifactAssets.js';
import { showArtifactVersions } from '../../artifact/browser/artifactVersionDialog.js';
import './canvasWorkspace.css';
import { addDisposableListener, h, type IDimension } from '../../../../base/browser/dom.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Event } from '../../../../base/common/event.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Action2, type IAction2Options, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey, type ContextKeyExpression, type IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { Constructor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { localize2 } from '../../../../nls.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ICanvasWorkingCopyService } from './canvasWorkingCopyService.js';
import { type CanvasShape, serializeCanvasDocument } from '../common/model/canvasDocument.js';
import { CanvasEditorMode, CanvasWorkspaceId } from '../common/canvasKinds.js';
import { CanvasFrameNavigator } from './canvasFrameNavigator.js';
import { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import { CanvasWorkingCopy } from './canvasWorkingCopy.js';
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

export function registerCanvasWorkspace(id: CanvasWorkspaceId, options: CanvasDocumentOptions & { readonly workspace: CanvasWorkspaceDescriptor; }): void {
	registerCanvasDocumentOptions(id, options);
	registerStandaloneCanvas(id, options.workspace.detail);
	registerAction2(class OpenWorkspace extends Action2 {
		constructor() {
			super({
				id: `sessions.artifacts.open.${id}`, title: localize2('sessions.artifacts.openMode', 'Open {0}', getArtifactTitle(id)),
				f1: true, precondition: AgentWindowModeContext.isEqualTo('chat'),
			});
		}
		public override async run(accessor: ServicesAccessor): Promise<void> {
			if (accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat') return;
			await accessor.get(ICommandService).executeCommand('sessions.artifacts.openMode', id);
		}
	});
}

export function isCanvasWorkspace(value: unknown): value is CanvasWorkspaceId {
	return typeof value === 'string' && !!getCanvasDocumentOptions(value as CanvasWorkspaceId)?.workspace;
}

export const ActiveArtifactWorkspace = new RawContextKey<CanvasWorkspaceId | undefined>('sessions.artifacts.activeCanvasWorkspace', undefined);
export const ArtifactWorkspaceCanEdit = new RawContextKey<boolean>('sessions.artifacts.canvasWorkspaceCanEdit', false);
export const CanvasOpenDocumentMenu = new RawContextKey<string | undefined>('sessions.artifacts.canvasOpenDocumentMenu', undefined);

/** Canvas modes borrow document lifecycle and geometry; their contribution owns all mode-specific controls. */
export class CanvasWorkspace extends Disposable {
	private static readonly owners = new WeakMap<CanvasEditorWidget, CanvasWorkspace>();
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
	protected readonly openDocumentMenu = Menus.ArtifactFloatingToolbar;
	public get canvasEditor(): CanvasEditorWidget { return this.editor; }
	public get shareSource() {
		return createCanvasShareSource(this.document, () => !this.isDisposed && this.workspaceVisible && !this.navigator?.isPresenting, () => this.editor.currentPage?.id);
	}
	public get comments() { return this.editor.comments.view; }
	protected contentDomNode!: HTMLElement;
	private navigator?: CanvasFrameNavigator;
	private workspaceVisible = false;
	private activeWorkspace: IContextKey<CanvasWorkspaceId | undefined> | undefined;
	private initialFrame: string | undefined;
	protected get ownerDocument(): Document { return this.domNode.ownerDocument; }
	public get title(): string { return this.document.name; }
	public get onDidChangeTitle() { return Event.any(this.document.onDidChangeLabel, this.document.onDidChangeContent); }
	public get artifactKind() { return this.document.kind; }

	public get rename(): ((title: string) => Promise<void>) | undefined {
		return this.document.artifactKind && !this.document.isBusy ? title => this.document.rename(title) : undefined;
	}
	public get delete(): (() => Promise<void>) | undefined {
		return this.document.artifactKind && !this.document.isBusy ? () => this.workingCopies.deleteArtifactDocument(this.document) : undefined;
	}
	public get showVersions(): (() => Promise<void>) | undefined {
		return this.document.artifactKind ? async () => {
			await this.document.loadAllPages();
			await this.instantiation.invokeFunction(showArtifactVersions, this.title, canvasVersions(this.document));
		} : undefined;
	}
	public async getCodeAttachment() {
		await this.document.loadAllPages();
		return { name: `${this.title}.ash-design.json`, content: this.document.backup() };
	}
	public get exportActions() { return getCanvasExportActions(this.document, () => this.editor.currentPage?.id); }

	constructor(
		protected readonly document: CanvasWorkingCopy,
		@IInstantiationService protected readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@ICanvasEditorService private readonly canvasEditors: ICanvasEditorService,
		@ICanvasWorkingCopyService private readonly workingCopies: ICanvasWorkingCopyService,
	) { super(); }

	/** A forwarded action can outlive its menu, selection or editor. */
	protected canRun(precondition: ContextKeyExpression | undefined): boolean {
		return !this.isDisposed && this.activeWorkspace?.get() === this.document.mode && this.editor.canRun(precondition);
	}

	/** Only shortcut-enabled actions may resolve an omitted source from the focused canvas. */
	public static resolveActionTarget<T extends CanvasWorkspace>(
		type: Constructor<T>, source: unknown, precondition: ContextKeyExpression | undefined, focusFallback?: ServicesAccessor,
	): T | undefined {
		if (source === undefined && focusFallback) source = getFocusedCanvasEditor(focusFallback);
		if (source instanceof CanvasEditorWidget) {
			const owner = CanvasWorkspace.owners.get(source);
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
		this.activeWorkspace = ActiveArtifactWorkspace.bindTo(scope);
		const canEdit = ArtifactWorkspaceCanEdit.bindTo(scope);
		const scopedInstantiation = this._register(this.instantiation.createChild(new ServiceCollection([IContextKeyService, scope])));
		this.editor = this._register(scopedInstantiation.createInstance(CanvasEditorWidget, this.ownerDocument, document));
		this.contentDomNode.append(this.editor.domNode);
		this.editor.initialize();
		this._register(addDisposableListener(this.editor.domNode, 'focusin', () => {
			if (this.activeWorkspace?.get()) { this.canvasEditors.setActiveEditor(this.editor); }
		}));
		CanvasOpenDocumentMenu.bindTo(scope).set(offersCanvasCopy(document) ? undefined : this.openDocumentMenu.id);
		CanvasWorkspace.owners.set(this.editor, this);
		this.editor.toolbar.actions.context = this;
		this.createModeContent(scopedInstantiation);
		this.assetPicker = this._register(scopedInstantiation.createInstance(ArtifactAssetMount, this, this.contentDomNode, {
			get documentId() { return document.model.value.documentId; },
			supportsImages: true,
			dropTarget: this.editor.assetDropTarget,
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
		if (document.artifactKind) { this.initialFrame = document.model.value.shapes[0]?.id; }
		const editorMode = getCanvasDocumentOptions(document.kind)?.initialMode;
		if (editorMode) { this.editor.setMode(editorMode); }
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
		const pages = this.navigator = this._register(new CanvasFrameNavigator(this.contentDomNode, this.document));
		this._register(pages.onDidChangePresentation(() => this.updateToolbarActive()));
		return pages;
	}

	private updateToolbarActive(): void {
		const active = this.workspaceVisible && !this.navigator?.isPresenting;
		this.assetPicker.setActive(active);
		this.activeWorkspace?.set(active ? this.document.mode : undefined);
	}
	public setVisible(visible: boolean): void {
		this.workspaceVisible = visible;
		this.updateToolbarActive();
		this.navigator?.setVisible(visible);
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
		if (this.navigator?.isPresenting) this.navigator.focus();
		else this.editor.focus();
	}
	public getAccessibleContent(): string {
		return [this.title, getCanvasDocumentOptions(this.document.mode)?.workspace?.help, this.editor.getAccessibleContent()].filter(Boolean).join('\n');
	}

	protected override disposeCore(): void {
		if (this.editor) {
			CanvasWorkspace.owners.delete(this.editor);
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
			const expected = document.model.value;
			return {
				content: serializeCanvasDocument(expected),
				check() {
					if (document.isDisposed || document.hasExternalChange || document.isBusy || document.model.value !== expected) throw versionConflict();
				},
				async save() {
					if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
				},
				restore: content => document.restoreVersion(content, expected),
			};
		},
	};
}
