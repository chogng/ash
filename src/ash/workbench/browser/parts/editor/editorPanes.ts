import { getEditorWorkingCopies, type IEditorPane } from '../../../common/editor.js';
import type { EditorPane } from './editorPane.js';
import { h, type IDimension } from '../../../../base/browser/dom.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { emptyProgressRunner, IEditorProgressService, type IProgressRunner } from '../../../../platform/progress/common/progress.js';

/** Owns the pane hosts, active pane, and pane lifetimes within one editor group. */
export class EditorPanes extends Disposable {
	private readonly instances = this._register(new DisposableMap<EditorPaneInstance, EditorPaneInstance>());
	private activeInstance: EditorPaneInstance | undefined;
	private pending: { readonly instance: EditorPaneInstance; readonly progress: IProgressRunner; } | undefined;

	constructor(
		private readonly container: HTMLElement,
		private toolbarHost: HTMLElement | undefined,
		@IEditorProgressService private readonly progress: IEditorProgressService,
	) {
		super();
	}

	get activePane(): IEditorPane | undefined {
		return this.activeInstance?.pane;
	}

	get pendingPane(): EditorPaneInstance | undefined {
		return this.pending?.instance;
	}

	create(pane: EditorPane): EditorPaneInstance {
		const instance = new EditorPaneInstance(this.container, pane);
		this.instances.set(instance, instance);
		try {
			pane.setEditorToolbarHost(this.toolbarHost);
			pane.create(instance.domNode);
			instance.setVisible(false);
		} catch (error) {
			this.disposePane(instance);
			throw error;
		}
		return instance;
	}

	setToolbarHost(host: HTMLElement | undefined): void {
		if (this.toolbarHost === host) return;
		this.toolbarHost = host;
		for (const [, instance] of this.instances) instance.pane.setEditorToolbarHost(host);
	}

	setPending(instance: EditorPaneInstance, options: { readonly inactive?: boolean; readonly restoring?: boolean; }): void {
		const progress = options.inactive && this.activeInstance
			? emptyProgressRunner
			: this.progress.show(true, options.restoring ? 3200 : 800);
		this.pending = { instance, progress };
	}

	clearPending(instance: EditorPaneInstance): void {
		if (this.pending?.instance !== instance) return;
		this.pending.progress.done();
		this.pending = undefined;
	}

	cancelPending(): void {
		if (this.pending) this.disposePane(this.pending.instance);
	}

	disposePane(instance: EditorPaneInstance): void {
		this.clearPending(instance);
		if (this.activeInstance === instance) {
			this.activeInstance = undefined;
			instance.setVisible(false);
		}
		this.instances.deleteAndDispose(instance);
	}

	deactivate(): void {
		this.activeInstance?.setVisible(false);
		this.activeInstance = undefined;
	}

	activate(instance: EditorPaneInstance, dimension: IDimension): void {
		if (this.activeInstance !== instance) {
			this.activeInstance?.setVisible(false);
			this.activeInstance = instance;
		}
		instance.pane.layout(dimension);
		instance.setVisible(true);
	}

	layout(dimension: IDimension): void {
		this.activeInstance?.pane.layout(dimension);
	}

	focus(): void {
		this.activeInstance?.pane.focus();
	}
}

let editorPaneId = 0;

export class EditorPaneInstance extends Disposable {
	readonly domNode: HTMLDivElement;
	readonly signal: AbortSignal;
	readonly panelId: string;
	readonly tabId: string;

	constructor(container: HTMLElement, readonly pane: EditorPane) {
		super();
		const ownerDocument = container.ownerDocument;
		const id = ++editorPaneId;
		this.panelId = `ash-editor-pane-${id}`;
		this.tabId = `ash-editor-tab-${id}`;
		const AbortControllerConstructor = ownerDocument.defaultView?.AbortController ?? AbortController;
		const abortController = new AbortControllerConstructor();
		this.signal = abortController.signal;
		this.domNode = h(ownerDocument, 'div');
		this.domNode.id = this.panelId;
		this.domNode.className = 'ash-editor-pane-host';
		if (pane.showEditorTab !== false) {
			this.domNode.setAttribute('role', 'tabpanel');
			this.domNode.setAttribute('aria-labelledby', this.tabId);
		}
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		this._register(pane);
		this._register(toDisposable(() => pane.clearInput()));
		this._register(toDisposable(() => pane.setVisible(false)));
		this._register(toDisposable(() => abortController.abort()));
	}

	setVisible(visibility: boolean): void {
		this.domNode.hidden = !visibility;
		this.pane.setVisible(visibility);
	}

	observeWorkingCopy(listener: (change: 'dirty' | 'external' | 'copies') => void): void {
		const subscriptions = this._register(new DisposableStore());
		const observe = (): void => {
			subscriptions.clear();
			for (const copy of getEditorWorkingCopies(this.pane)) {
				subscriptions.add(copy.onDidChangeDirty(() => listener('dirty')));
				subscriptions.add(copy.onDidChangeExternalChange(() => listener('external')));
			}
		};
		observe();
		if (this.pane.onDidChangeWorkingCopies) {
			this._register(this.pane.onDidChangeWorkingCopies(() => { observe(); listener('copies'); }));
		}
	}
}
