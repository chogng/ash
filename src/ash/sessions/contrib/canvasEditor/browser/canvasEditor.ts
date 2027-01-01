import { CanvasWorkspace } from './canvasWorkspace.js';
import { canvasVersions } from './controller/canvasFileActions.js';
import { showArtifactVersions } from '../../artifact/browser/artifactVersionDialog.js';
import { canvasDocumentResource } from '../../canvas/common/canvasKinds.js';
import type { CanvasWorkingCopy } from './workingCopy/canvasWorkingCopy.js';
import { ICanvasWorkingCopyService } from './workingCopy/canvasWorkingCopyService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { h, type IDimension } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { localize } from '../../../../nls.js';
import { parseArtifactKey } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { ArtifactEditorToolbar } from '../../artifact/browser/artifactEditorToolbar.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { IAuxiliaryWindowService, type IAuxiliaryWindow } from '../../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { IArtifactPinService } from '../../artifact/browser/artifactPinService.js';

import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import './canvasEditor.css';

export class CanvasEditor extends EditorPane {
	public static readonly ID = 'sessions.editor.artifacts';
	public readonly id = CanvasEditor.ID;
	private readonly inputResources = this._register(new MutableDisposable<DisposableStore>());
	private header!: HTMLElement;
	private workspace: CanvasWorkspaceHost | undefined;
	private document: CanvasWorkingCopy | undefined;

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICanvasWorkingCopyService private readonly copies: ICanvasWorkingCopyService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
	) { super(CanvasEditor.ID, themeService, storageService); }

	public override create(parent: HTMLElement): void {
		super.create(parent);
		this.header = h(parent.ownerDocument, 'header');
		this.createEditorToolbar(this.header, parent);
	}

	public override getTitleControl(): HTMLElement | undefined { return this.workspace?.editorToolbarElement; }

	public override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		this.clearInput();
		const resources = this.inputResources.value = new DisposableStore();
		try {
			const reference = await this.copies.acquire(input.resource, signal);
			if (resources.isDisposed) {
				reference?.dispose();
				return;
			}
			if (reference) resources.add(reference);
			signal.throwIfAborted();
			if (!reference) throw new Error(localize('sessions.artifacts.linkUnavailable', 'This artifact is unavailable.'));
			this.document = reference.object;
			this.workspace = resources.add(this.instantiation.createInstance(CanvasWorkspaceHost, this.header, this.document, async () => {
				if (resources.isDisposed) return;
				this.document = undefined;
				await this.group?.closeEditor(input, { skipConfirmation: true });
			}));
			this.getContainer()!.append(this.workspace.domNode);
		} catch (error) {
			if (!resources.isDisposed) this.clearInput();
			throw error;
		}
	}

	public async confirmClose(): Promise<boolean> { return !await this.document?.confirmDiscard(); }
	public override clearInput(): void {
		this.inputResources.clear();
		this.workspace = undefined;
		this.document = undefined;
	}
	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.workspace?.setVisible(visible);
	}
	public override layout(dimension: IDimension): void { this.workspace?.layout(dimension); }
	public override focus(): void { this.workspace?.focus(); }
}

/** One workspace per pane. The editor group retains its selection, viewport and title actions. */
export class CanvasWorkspaceHost extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly artifactEditorToolbar: ArtifactEditorToolbar;
	public get editorToolbarElement(): HTMLElement { return this.artifactEditorToolbar.domNode; }
	private readonly workspace: CanvasWorkspace;
	private readonly popup = this._register(new MutableDisposable<DisposableStore>());
	private opening: Promise<void> | undefined;
	private visible = false;
	private dimension: IDimension = { width: 0, height: 0 };

	constructor(
		header: HTMLElement,
		document: CanvasWorkingCopy,
		close: () => Promise<void>,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICanvasWorkingCopyService private readonly copies: ICanvasWorkingCopyService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IAuxiliaryWindowService private readonly auxiliaryWindows: IAuxiliaryWindowService,
		@IArtifactPinService private readonly pins: IArtifactPinService,
	) {
		super();
		const ownerDocument = header.ownerDocument;
		this.domNode = h(ownerDocument, 'section', { className: 'ash-artifacts', attributes: { role: 'region', 'aria-label': document.name } });
		try {
			this._register(contextKeys.createScoped(this.domNode)).createKey('sessionsArtifactsFocused', true);
			const workspace = this.workspace = this._register(CanvasWorkspace.mount(instantiation, this.domNode, document));
			this.artifactEditorToolbar = this._register(instantiation.createInstance(ArtifactEditorToolbar, ownerDocument, {
				ariaLabel: localize('sessions.artifacts.workspaceActions', 'Workspace actions'), workspace, kind: workspace.artifactKind, container: header,
			}));
			this._register(contextKeys.createScoped(header)).createKey('sessionsArtifactsFocused', true);
			this.bindTitle(document, close);
			this._register(workspace.registerTarget(this.domNode));
			this._register(workspace.registerTarget(header));
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	private bindTitle(document: CanvasWorkingCopy, close: () => Promise<void>): void {
		const workspace = this.workspace;
		const identity = document.workspaceKey ? parseArtifactKey(document.workspaceKey) : undefined;
		const editable = () => !!document.artifactKind && !document.isBusy;
		this.artifactEditorToolbar.setTitleActions(() => {
			return {
				title: document.name, identity, documentResource: canvasDocumentResource(document.resource, document.model.value.documentId),
				showVersions: document.artifactKind ? async () => {
					await document.loadAllPages();
					await this.instantiation.invokeFunction(showArtifactVersions, document.name, canvasVersions(document));
				} : undefined,
				getCodeAttachment: async () => {
					await document.loadAllPages();
					await document.loadVideoSources();
					return { name: `${document.name}.ash.json`, content: document.backup() };
				},
				popOut: () => this.popOut(workspace),
				delete: editable() ? async () => {
					workspace.domNode.inert = true;
					try { await this.copies.deleteArtifactDocument(document); }
					catch (error) {
						workspace.domNode.inert = false;
						throw error;
					}
					if (identity) this.pins.setPinned(identity, false);
					await close();
				} : undefined,
			};
		}, () => editable() ? title => document.rename(title) : undefined);
		const updateTitle = () => {
			this.artifactEditorToolbar.setTitle(workspace.title);
			this.domNode.setAttribute('aria-label', workspace.title);
		};
		this._register(workspace.onDidChangeTitle(updateTitle));
		updateTitle();
	}

	public setVisible(visible: boolean): void {
		if (visible && !this.visible) status(localize('sessions.artifacts.entered', '{0} workspace', this.workspace.title));
		this.visible = visible;
		if (!visible) this.artifactEditorToolbar.resetTitleInteraction();
		this.workspace.setVisible(visible || !!this.popup.value);
		if (visible && !this.popup.value) this.workspace.revealInitialContent();
	}

	public layout(dimension: IDimension): void {
		this.dimension = dimension;
		if (this.popup.value) return;
		this.workspace.layout(dimension);
		if (this.visible) this.workspace.revealInitialContent();
	}

	public focus(): void { this.workspace.focus(); }

	private async popOut(workspace: CanvasWorkspace): Promise<void> {
		if (this.popup.value) {
			workspace.domNode.ownerDocument.defaultView?.focus();
			workspace.focus();
			return;
		}
		const pending = this.opening;
		if (pending) return pending;
		const opening = this.auxiliaryWindows.open({ title: workspace.title }).then(window => this.mountPopout(window, workspace));
		this.opening = opening;
		try { await opening; }
		finally { this.opening = undefined; }
	}

	private mountPopout(window: IAuxiliaryWindow, workspace: CanvasWorkspace): void {
		if (this.isDisposed) {
			window.dispose();
			return;
		}
		const resources = this.popup.value = new DisposableStore();
		const document = window.window.document;
		try {
			window.container.classList.add('ash-sessions-window', 'ash-artifact-popout');
			const header = h(document, 'header', { className: 'ash-artifact-popout-header' });
			const title = h(document, 'h1');
			header.append(title);
			resources.add(workspace.registerTarget(header));
			resources.add(this.artifactEditorToolbar.moveActionsTo(header));
			const updateTitle = () => { title.textContent = title.title = document.title = workspace.title; };
			updateTitle();
			resources.add(workspace.onDidChangeTitle(updateTitle));
			const returnLabel = localize('sessions.artifacts.returnToWindow', 'Return to main window');
			resources.add(new Button(header, {
				...defaultButtonStyles, presentation: 'secondary', label: returnLabel, icon: Lxicon.screenNormal, iconOnly: true,
				onClick: () => window.window.close(),
			}));
			const body = h(document, 'div', { className: 'ash-artifact-popout-body' });
			const main = this.domNode;
			const placeholder = h(main.ownerDocument, 'div', { className: 'ash-artifact-popout-placeholder' });
			const focusPopup = () => { window.window.focus(); workspace.focus(); };
			resources.add(new Button(placeholder, {
				...defaultButtonStyles, presentation: 'secondary', label: localize('sessions.artifacts.focusWindow', 'Artifact is open in another window'),
				onClick: focusPopup,
			}));
			main.insertBefore(placeholder, workspace.domNode);
			window.container.append(header, body);
			resources.add(toDisposable(() => {
				if (!this.isDisposed) {
					main.insertBefore(workspace.domNode, placeholder);
					this.setVisible(this.visible);
					this.layout(this.dimension);
					if (this.visible) workspace.focus();
				}
				placeholder.remove();
				window.dispose();
			}));
			resources.add(window.onDidClose(() => this.popup.clear()));
			resources.add(window.onWillLayout(dimension => workspace.layout({
				width: dimension.width, height: Math.max(0, dimension.height - header.offsetHeight),
			})));
			body.append(workspace.domNode);
			this.setVisible(this.visible);
			window.layout();
			focusPopup();
		} catch (error) {
			this.popup.clear();
			window.dispose();
			throw error;
		}
	}
	public getAccessibleContent(): string {
		return this.workspace.getAccessibleContent();
	}
	protected override disposeCore(): void { super.disposeCore(); this.domNode.remove(); }
}
