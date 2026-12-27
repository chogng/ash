import { getCanvasDocumentOptions } from './canvasDocumentOptions.js';
import { canvasModes } from '../common/canvasKinds.js';
import { openCanvasDocument } from './canvasOpener.js';
import { canvasVersions } from './canvasVersions.js';
import type { IAssetPickerTarget } from '../../assets/browser/assetPickerWidget.js';
import { ArtifactAssetMount } from '../../artifact/browser/artifactAssets.js';
import { ArtifactVersionController } from '../../artifact/browser/artifactVersionController.js';
import './canvasWorkspace.css';
import { addDisposableListener, h, type IDimension } from '../../../../base/browser/dom.js';
import { Action } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Event } from '../../../../base/common/event.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, RawContextKey, type ContextKeyExpression, type IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { Constructor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { localize2, onDidChangeLanguage, type ILocalizedString } from '../../../../nls.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { isChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';

import { createCanvasEditorContributionFactory } from './canvasEditorExtensions.js';
import { ICanvasWorkingCopyService } from './canvasWorkingCopyService.js';
import { DocumentCommands } from '../common/commands/documentCommands.js';
import type { CanvasShape } from '../common/model/canvasDocument.js';
import { CanvasEditorMode } from '../common/config/canvasEditorConfiguration.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import { registerArtifactWorkspace, type ArtifactWorkspaceContribution, type IArtifactWorkspace } from '../../artifact/browser/artifactWorkspaceRegistry.js';
import { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { ICanvasEditorService } from './canvasEditorService.js';

export function registerCanvasWorkspace(
	mode: Omit<ArtifactWorkspaceContribution, 'open' | 'resolve' | 'mount' | 'resourceKinds'>,
	workspaceType: Constructor<CanvasWorkspace>,
): void {
	const mount: ArtifactWorkspaceContribution['mount'] = (instantiation, container, document) => {
		if (!(document instanceof CanvasWorkingCopy)) throw new TypeError('Expected a canvas document');
		const workspace = instantiation.createInstance(workspaceType, document);
		try {
			workspace.create(container);
			return workspace;
		} catch (error) {
			workspace.dispose();
			throw error;
		}
	};
	registerArtifactWorkspace({
		...mode, mount,
		resourceKinds: Object.entries(canvasModes).filter(([, id]) => id === mode.id).map(([kind]) => kind),
		open: (accessor, options) => openCanvasDocument(accessor, mode.id, options),
		resolve: (services, resource) => services.get(ICanvasWorkingCopyService).resolve(resource),
	});
}

export const ActiveArtifactWorkspace = new RawContextKey<ArtifactWorkspaceId | undefined>('sessions.artifacts.activeCanvasWorkspace', undefined);
export const ArtifactWorkspaceCanEdit = new RawContextKey<boolean>('sessions.artifacts.canvasWorkspaceCanEdit', false);
const CanvasWorkspaceOffersOpen = new RawContextKey<boolean>('sessions.artifacts.canvasWorkspaceOffersOpen', false);

/** Canvas modes borrow document lifecycle and geometry; their contribution owns all mode-specific controls. */
export class CanvasWorkspace extends Disposable implements IArtifactWorkspace {
	public domNode!: HTMLElement;
	protected editor!: CanvasEditorWidget;
	protected assetPicker!: ArtifactAssetMount;
	public get comments() { return this.editor.comments.view; }
	public get canvasEditor(): CanvasEditorWidget { return this.editor; }
	protected contentDomNode!: HTMLElement;
	private toolbarContext: IContextKeyService | undefined;
	private activeWorkspace: IContextKey<ArtifactWorkspaceId | undefined> | undefined;
	private initialFrame: string | undefined;
	protected get ownerDocument(): Document { return this.domNode.ownerDocument; }
	public get title(): string { return this.document.name; }
	public get onDidChangeTitle() { return Event.any(this.document.onDidChangeLabel, this.document.onDidChangeContent); }
	public get artifactKind() {
		return isChatCreationKind(this.document.kind) ? this.document.kind : undefined;
	}

	public get rename(): ((title: string) => Promise<void>) | undefined {
		return this.document.artifactKind && !this.document.isBusy ? title => this.document.rename(title) : undefined;
	}
	public get delete(): (() => Promise<void>) | undefined {
		return this.document.artifactKind && !this.document.isBusy ? () => this.workingCopies.deleteArtifactDocument(this.document) : undefined;
	}
	public get showVersions(): (() => Promise<void>) | undefined {
		return this.document.artifactKind ? () => this.instantiation.createInstance(ArtifactVersionController).show(this.title, canvasVersions(this.document)) : undefined;
	}
	public getCodeAttachment(): { readonly name: string; readonly content: string; } {
		return { name: `${this.title}.ash-design.json`, content: this.document.backup() };
	}
	public exportActions: readonly Action[] = [];
	protected get commands(): DocumentCommands { return new DocumentCommands(this.document.model); }

	constructor(
		protected readonly document: CanvasWorkingCopy,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@ICanvasEditorService private readonly canvasEditors: ICanvasEditorService,
		@ICanvasWorkingCopyService private readonly workingCopies: ICanvasWorkingCopyService,
	) { super(); }

	/** A forwarded action can outlive its menu, selection or editor. */
	protected canRun(precondition: ContextKeyExpression | undefined): boolean {
		return !this.isDisposed && this.activeWorkspace?.get() === this.document.mode && !!this.toolbarContext?.contextMatchesRules(precondition);
	}

	public static registerFileActions(): void {
		const offersOpen = ContextKeyExpr.and(ContextKeyExpr.has(ActiveArtifactWorkspace.key), CanvasWorkspaceOffersOpen.isEqualTo(true));
		const slides = ActiveArtifactWorkspace.isEqualTo(ArtifactWorkspaceId.Slides);
		registerAction2(class extends Action2 {
			constructor() {
				super({
					id: 'sessions.artifacts.canvas.open', title: localize2('sessions.artifacts.open', 'Open document'),
					precondition: ContextKeyExpr.and(ArtifactWorkspaceCanEdit.isEqualTo(true), offersOpen),
					menu: [
						{ id: Menus.ArtifactEditorToolbar, group: 'file', when: ContextKeyExpr.and(offersOpen, slides) },
						{ id: Menus.ArtifactFloatingToolbar, group: 'file', when: ContextKeyExpr.and(offersOpen, ContextKeyExpr.notEquals(ActiveArtifactWorkspace.key, ArtifactWorkspaceId.Slides)) },
					],
				});
			}
			override run(_accessor: ServicesAccessor, workspace: unknown) {
				if (workspace instanceof CanvasWorkspace && workspace.canRun(this.desc.precondition)) return workspace.document.openDocument();
			}
		});
	}

	public create(container: HTMLElement): void {
		const { document } = this;
		this.domNode = h(container.ownerDocument, 'section', { className: 'ash-artifacts-workspace', attributes: { 'data-artifact-mode': document.mode } });
		this.contentDomNode = h(this.ownerDocument, 'div', { className: 'ash-artifacts-workspace-content' });
		this.domNode.append(this.contentDomNode);
		container.append(this.domNode);
		const scope = this._register(this.contextKeys.createScoped(this.domNode));
		this.toolbarContext = scope;
		ArtifactKindContext.bindTo(scope).set(this.artifactKind);
		this.activeWorkspace = ActiveArtifactWorkspace.bindTo(scope);
		const canEdit = ArtifactWorkspaceCanEdit.bindTo(scope);
		const scopedInstantiation = this._register(this.instantiation.createChild(new ServiceCollection([IContextKeyService, scope])));
		this.editor = this._register(scopedInstantiation.createInstance(
			CanvasEditorWidget, this.ownerDocument, document, createCanvasEditorContributionFactory(scopedInstantiation),
		));
		this.contentDomNode.append(this.editor.domNode);
		this.editor.initialize();
		this._register(addDisposableListener(this.editor.domNode, 'focusin', () => {
			if (this.activeWorkspace?.get()) { this.canvasEditors.setActiveEditor(this.editor); }
		}));
		const exportSvg = this.exportAction('sessions.artifacts.canvas.exportSvg', localize2('sessions.design.export', 'Export SVG'), () => document.exportDocument());
		const offerCopy = getCanvasDocumentOptions(document.mode)?.standaloneFileAction === 'saveCopy';
		CanvasWorkspaceOffersOpen.bindTo(scope).set(!offerCopy && document.artifactKind === undefined);
		this.exportActions = offerCopy || document.artifactKind !== undefined
			? [this.exportAction('sessions.artifacts.canvas.exportCopy', document.copyTitle, () => document.saveCopy()), exportSvg]
			: [exportSvg];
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
			for (const action of this.exportActions) action.enabled = !document.isBusy;
			updateModeContext?.();
		});
		this._register(document.onDidChange(updateContext));
		if (updateModeContext) {
			this._register(document.model.onDidChange(updateContext));
			this._register(this.editor.onDidChangeView(updateContext));
		}
		updateContext();
	}

	protected exportAction(id: string, title: ILocalizedString, run: () => Promise<void>): Action {
		const action = this._register(new Action(id, title.value, '', true, run));
		this._register(onDidChangeLanguage(() => { action.label = title.value; }));
		return action;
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
	protected setToolbarActive(active: boolean): void {
		this.assetPicker.setActive(active);
		this.activeWorkspace?.set(active ? this.document.mode : undefined);
	}
	public setVisible(visible: boolean): void {
		this.setToolbarActive(visible);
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
	public focus(): void { this.editor.focus(); }
	public getAccessibleContent(): string { return this.editor.getAccessibleContent(); }

	protected override disposeCore(): void {
		if (this.editor) {
			this.editor.setVisible(false);
			this.canvasEditors.removeEditor(this.editor);
		}
		super.disposeCore();
		this.domNode?.remove();
	}
}
