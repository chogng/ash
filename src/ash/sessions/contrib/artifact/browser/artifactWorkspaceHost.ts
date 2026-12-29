import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { h, type IDimension } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { localize } from '../../../../nls.js';
import { parseArtifactKey } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { getArtifactWorkspace, type IArtifactWorkspace, type IArtifactWorkspaceDocument } from './artifactWorkspaceRegistry.js';
import { ArtifactEditorToolbar } from './artifactEditorToolbar.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { IAuxiliaryWindowService, type IAuxiliaryWindow } from '../../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { ArtifactTitleActions } from './artifactTitleActions.js';
import { IArtifactPinService } from './artifactPinService.js';

const pages = new WeakMap<Element, ArtifactWorkspaceHost>();

/** One workspace per pane. The editor group retains its selection, viewport and title actions. */
export class ArtifactWorkspaceHost extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly artifactEditorToolbar: ArtifactEditorToolbar;
	public get editorToolbarElement(): HTMLElement { return this.artifactEditorToolbar.domNode; }
	private readonly titleActions: ArtifactTitleActions;
	private readonly workspace: IArtifactWorkspace;
	private readonly popup = this._register(new MutableDisposable<DisposableStore>());
	private opening: Promise<void> | undefined;
	private visible = false;
	private dimension: IDimension = { width: 0, height: 0 };

	constructor(
		ownerDocument: Document,
		private readonly document: IArtifactWorkspaceDocument,
		close: () => Promise<void>,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IAuxiliaryWindowService private readonly auxiliaryWindows: IAuxiliaryWindowService,
		@IArtifactPinService private readonly pins: IArtifactPinService,
	) {
		super();
		this.domNode = h(ownerDocument, 'section', { className: 'ash-artifacts', attributes: { role: 'region', 'aria-label': document.name } });
		pages.set(this.domNode, this);
		this._register(contextKeys.createScoped(this.domNode)).createKey('sessionsArtifactsFocused', true);
		const workspace = this.workspace = this._register(getArtifactWorkspace(document.mode)!.mount(instantiation, this.domNode, document));
		this.artifactEditorToolbar = this._register(instantiation.createInstance(ArtifactEditorToolbar, ownerDocument, {
			ariaLabel: localize('sessions.artifacts.workspaceActions', 'Workspace actions'), workspace,
		}));
		this.titleActions = instantiation.createInstance(ArtifactTitleActions);
		this._register(this.titleActions.onDidChangeHandoffAvailability(() => this.artifactEditorToolbar.closeTitleMenu()));
		const header = this.artifactEditorToolbar.domNode;
		pages.set(workspace.domNode, this);
		pages.set(header, this);
		this._register(contextKeys.createScoped(header)).createKey('sessionsArtifactsFocused', true);
		this._register(toDisposable(() => { pages.delete(header); pages.delete(workspace.domNode); }));
		const identity = document.workspaceKey ? parseArtifactKey(document.workspaceKey) : undefined;
		this.artifactEditorToolbar.setTitleActions(() => {
			const remove = workspace.delete;
			return this.titleActions.getActions({
				title: workspace.title, identity, shareResource: workspace.shareSource?.resource, exportActions: workspace.exportActions, showVersions: workspace.showVersions,
				getCodeAttachment: workspace.getCodeAttachment?.bind(workspace),
				popOut: () => this.popOut(workspace),
				rename: workspace.rename && (() => this.artifactEditorToolbar.beginRename()),
				delete: remove && (async () => {
					workspace.domNode.inert = true;
					try { await remove(); }
					catch (error) {
						workspace.domNode.inert = false;
						throw error;
					}
					if (identity) this.pins.setPinned(identity, false);
					await close();
				}),
			});
		}, () => workspace.rename);
		const updateTitle = () => {
			this.artifactEditorToolbar.setTitle(workspace.title, workspace.artifactKind);
			this.domNode.setAttribute('aria-label', workspace.title);
		};
		if (workspace.onDidChangeTitle) this._register(workspace.onDidChangeTitle(updateTitle));
		updateTitle();
	}

	public static getFocused(element: HTMLElement): ArtifactWorkspaceHost | undefined {
		// The workspace and its toolbar can move to a different window.
		for (let node: HTMLElement | null = element; node; node = node.parentElement) {
			const host = pages.get(node);
			if (host) return host;
		}
		return undefined;
	}

	public static getWorkspaceForElement(element: HTMLElement): IArtifactWorkspace | undefined {
		return this.getFocused(element)?.workspace;
	}

	public setVisible(visible: boolean): void {
		if (visible && !this.visible) status(localize('sessions.artifacts.entered', '{0} workspace', this.workspace.title));
		this.visible = visible;
		if (!visible) this.artifactEditorToolbar.resetTitleInteraction();
		this.workspace.setVisible(visible || !!this.popup.value);
		if (visible && !this.popup.value) this.workspace.revealInitialContent?.();
	}

	public layout(dimension: IDimension): void {
		this.dimension = dimension;
		if (this.popup.value) return;
		this.workspace.layout(dimension);
		if (this.visible) this.workspace.revealInitialContent?.();
	}

	public focus(): void { this.workspace.focus(); }

	private async popOut(workspace: IArtifactWorkspace): Promise<void> {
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

	private mountPopout(window: IAuxiliaryWindow, workspace: IArtifactWorkspace): void {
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
			pages.set(header, this);
			resources.add(toDisposable(() => { pages.delete(header); }));
			resources.add(this.artifactEditorToolbar.moveActionsTo(header));
			const updateTitle = () => { title.textContent = title.title = document.title = workspace.title; };
			updateTitle();
			if (workspace.onDidChangeTitle) resources.add(workspace.onDidChangeTitle(updateTitle));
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
	public getWorkspaceAccessibilityHelp(): string {
		return [this.workspace.comments?.help, this.workspace.getAccessibilityHelp?.()].filter(Boolean).join('\n') + '\n';
	}
	public getAccessibleContent(): string {
		return [this.workspace.title, getArtifactWorkspace(this.document.mode)?.help, this.workspace.getAccessibleContent()].filter(Boolean).join('\n');
	}
	protected override disposeCore(): void { pages.delete(this.domNode); super.disposeCore(); this.domNode.remove(); }
}
