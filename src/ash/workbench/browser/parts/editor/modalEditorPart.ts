import { suspendWindowDrag } from '../../../../base/browser/window.js';
import { closeModal, registerModalDismissal, showModal } from '../../../../base/browser/ui/dialog/modal.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { URI } from '../../../../base/common/uri.js';
import type { EditorCloseDiscards, IResourceEditorInput, IEditorPane } from '../../../common/editor.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { EditorOpenSource } from '../../../../platform/editor/common/editor.js';
import { ErrorPlaceholderEditor } from './editorPlaceholder.js';
import './media/modalEditorPart.css';
import { addDisposableListener, h, isHTMLElement, stopEvent } from '../../../../base/browser/dom.js';
import { focusFirst, restoreFocus, trapTabFocus } from '../../../../base/browser/focus.js';
import { Dimension, type IDimension } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { DisposableMap, Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { basename } from '../../../../base/common/resources.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { IEditorPaneService } from '../../../services/editor/common/editorPaneService.js';
import type { EditorOpenOptions } from '../../../services/editor/common/editorService.js';
import { type EditorGroupOptions, EditorOpenSupersededError } from './editorGroupView.js';
import { EditorPane, type EditorPaneCreationOptions, restoreEditorViewState } from './editorPane.js';
import { MenuWorkbenchToolBar, WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import type { IEditorPaneDescriptor } from '../../editor.js';
import type { ResolvedEditor } from '../../../services/editor/common/editorResolverService.js';
import { onDidChangeLanguage, localize } from '../../../../nls.js';
import { getHoverDelegate, type IManagedHover } from '../../../../base/browser/ui/hover/hoverDelegate.js';

export interface ModalEditorPartOptions {
	readonly container: HTMLElement;
	readonly resolveEditor: (input: IResourceEditorInput, options: EditorOpenOptions, prepared?: ResolvedEditor<IEditorPaneDescriptor>) => ResolvedEditor<IEditorPaneDescriptor> | Promise<ResolvedEditor<IEditorPaneDescriptor>>;
	readonly resolveOpenError?: EditorGroupOptions['resolveOpenError'];
	readonly onWillOpenEditor?: EditorGroupOptions['onWillOpenEditor'];
	readonly onOpenError?: EditorGroupOptions['onOpenError'];
	readonly paneCreationOptions: Omit<EditorPaneCreationOptions, 'input'>;
}

let nextModalEditorId = 1;

/** Presents one editor at a time in a single native dialog. */
export class ModalEditorPart extends Disposable {
	public readonly domNode: HTMLDialogElement;
	public readonly onDidRequestClose: Event<IResourceEditorInput>;
	public readonly onDidChangeVisibility: Event<boolean>;

	private readonly stack = this._register(new DisposableMap<number, ModalEditorPaneInstance>());
	private readonly closing = this._register(new MutableDisposable<ModalEditorPaneInstance>());
	private readonly dragSuspension = this._register(new MutableDisposable<IDisposable>());
	private readonly closeToolbar: WorkbenchToolBar;
	private readonly contentDomNode: HTMLDivElement;
	private readonly pending = this._register(new DisposableMap<number, ModalEditorPaneInstance>());
	private readonly requestCloseEmitter = this._register(new Emitter<IResourceEditorInput>());
	private readonly visibilityEmitter = this._register(new Emitter<boolean>());
	private readonly titleDomNode: HTMLHeadingElement;
	private readonly titleControlDomNode: HTMLDivElement;
	private readonly toolbar: WorkbenchToolBar | undefined;
	private readonly titleListener = this._register(new MutableDisposable<IDisposable>());
	private readonly titleHover = this._register(new MutableDisposable<IManagedHover>());
	private dimension: IDimension = Dimension.Zero;
	private focusToRestore: HTMLElement | undefined;
	private openSequence = 0;
	private visible = false;

	constructor(
		private readonly options: ModalEditorPartOptions,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IUriIdentityService private readonly uriIdentity: IUriIdentityService,
		@IEditorPaneService private readonly editorPaneService: IEditorPaneService,
	) {
		super();
		const ownerDocument = options.container.ownerDocument;
		this.domNode = h(ownerDocument, 'dialog');
		this.domNode.className = 'ash-modal-editor-host ash-modal-editor';
		this.domNode.hidden = true;
		this.domNode.tabIndex = -1;
		this.domNode.setAttribute('role', 'dialog');
		this.domNode.setAttribute('aria-modal', 'true');

		const headerDomNode = h(ownerDocument, 'header');
		headerDomNode.className = 'ash-modal-editor-header';
		this.titleDomNode = h(ownerDocument, 'h2');
		this.titleDomNode.className = 'ash-modal-editor-title';
		this.titleDomNode.id = `ash-modal-editor-title-${nextModalEditorId++}`;
		this.domNode.setAttribute('aria-labelledby', this.titleDomNode.id);
		headerDomNode.append(this.titleDomNode);
		this.titleControlDomNode = h(ownerDocument, 'div');
		this.titleControlDomNode.className = 'ash-modal-editor-title-controls';
		headerDomNode.append(this.titleControlDomNode);
		const actions = options.paneCreationOptions.actionServices;
		if (actions) {
			this.toolbar = this._register(new WorkbenchToolBar(headerDomNode, actions.contextMenuProvider, {
				ariaLabel: localize('modalEditor.actions', 'Editor actions'),
			}));
			this.toolbar.element.classList.add('ash-modal-editor-actions');
		}
		const closeLabel = localize('workbench.closeEditor', 'Close');
		if (actions) {
			this.closeToolbar = this._register(this.instantiationService.createInstance(MenuWorkbenchToolBar, headerDomNode, MenuId.ModalEditorTitle, {
				contextMenuProvider: actions.contextMenuProvider,
				ariaLabel: closeLabel,
				contextKeyService: actions.contextKeyService,
			}));
		} else {
			// Hosts without menu services still expose the modal's close request through ActionBar.
			this.closeToolbar = this._register(new WorkbenchToolBar(headerDomNode, { showContextMenu() { } }, { ariaLabel: closeLabel }));
			this.closeToolbar.setActions([{
				id: 'modalEditor.close',
				label: closeLabel,
				tooltip: closeLabel,
				icon: Lxicon.close,
				enabled: true,
				run: () => this.requestClose(),
			}]);
		}
		this.closeToolbar.element.classList.add('ash-modal-editor-close');
		this._register(onDidChangeLanguage(() => {
			if (this.activeInput) this.updateTitle(this.activeInput);
		}));

		this.contentDomNode = h(ownerDocument, 'div');
		this.contentDomNode.className = 'ash-modal-editor-content';
		this.domNode.append(headerDomNode, this.contentDomNode);
		options.container.append(this.domNode);

		this.onDidRequestClose = this.requestCloseEmitter.event;
		this.onDidChangeVisibility = this.visibilityEmitter.event;
		this._register(observeElementSize(this.contentDomNode, size => this.layout(size)));
		this._register(trapTabFocus(this.domNode));
		// An action may disable its button while resolving a preview, before the new pane is ready.
		this._register(addDisposableListener(this.domNode, 'focusin', event => {
			const entry = this.currentEntry;
			if (entry?.openOptions.modal?.retainOnOpen && isHTMLElement(event.target)) entry.focusToRestore = event.target;
		}));
		this._register(registerModalDismissal(this.domNode, () => this.requestClose(), true));
		this._register(addDisposableListener(this.domNode, 'keydown', event => {
			if (event.defaultPrevented || event.isComposing || event.key !== 'Escape') return;
			stopEvent(event);
			this.requestClose();
		}));
		this._register(toDisposable(() => {
			this.openSequence++;
			this.hide(false);
			this.domNode.remove();
		}));
	}

	private get currentEntry(): ModalEditorPaneInstance | undefined {
		return this.stack.get(this.stack.size - 1);
	}

	/** The active editor first, followed by any pages it covers. */
	public get editors(): readonly { readonly input: IResourceEditorInput; readonly pane: IEditorPane; }[] {
		return Array.from(this.stack, ([, entry]) => entry).reverse();
	}

	public get canMoveToEditorArea(): boolean {
		// A preview must return to its retained page before the modal can transfer.
		return this.stack.size === 1 && this.activeInput?.getModalEditorOptions?.()?.canMoveToEditorArea !== false;
	}

	public get retainOnOpen(): boolean {
		return this.currentEntry?.openOptions.modal?.retainOnOpen === true;
	}

	public get activeInput(): IResourceEditorInput | undefined {
		return this.currentEntry?.input;
	}

	public get activePane(): IEditorPane | undefined {
		return this.currentEntry?.pane;
	}

	public get isVisible(): boolean {
		return this.visible;
	}

	public async openEditor(input: IResourceEditorInput, openOptions: EditorOpenOptions = {}, prepared?: ResolvedEditor<IEditorPaneDescriptor>): Promise<IEditorPane> {
		this.cancelPendingOpen();
		this.finishClose();
		const sequence = this.openSequence;
		using identityLifetime = this.uriIdentity.retainUri(input.resource);
		try {
			const identity = this.uriIdentity.resolveCanonicalUri(input.resource);
			if (!(identity instanceof URI)) await identity;
			this.assertNotDisposed();
			const resolution = this.options.resolveEditor(input, openOptions, prepared);
			const resolved = resolution instanceof Promise ? await resolution : resolution;
			if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
			if ('error' in resolved) throw resolved.error;
			if (resolved.input.resource !== input.resource) {
				const resolvedIdentity = this.uriIdentity.resolveCanonicalUri(resolved.input.resource);
				if (!(resolvedIdentity instanceof URI)) await resolvedIdentity;
				if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
			}
			input = resolved.input;
			const confirmation = this.options.onWillOpenEditor?.(input, openOptions);
			if (confirmation) await confirmation;
			if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
			return await this.doOpenEditor(input, resolved.descriptor, openOptions, sequence);
		} catch (error) {
			if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
			if (openOptions.ignoreError || isCancellationError(error)) throw error;
			const displayError = this.options.resolveOpenError
				? this.options.resolveOpenError(error, input, openOptions, options => this.openEditor(input, options)) : error;
			const created = this.editorPaneService.instantiateEditorPane(ErrorPlaceholderEditor.DESCRIPTOR, {
				instantiationService: this.instantiationService,
				error: displayError,
				onRetry: () => this.openEditor(input, { ...openOptions, source: EditorOpenSource.USER }),
				onClose: async () => this.closeEditor(input),
			});
			const pane = created instanceof Promise ? await created : created;
			const instance = new ModalEditorPaneInstance(this.contentDomNode, pane, input, openOptions, this.uriIdentity.retainUri(input.resource));
			const signal = instance.create();
			void pane.setInput(input, signal);
			this.present(instance);
			await this.options.onOpenError?.(displayError, input, openOptions);
			const current = this.activePane;
			if (!current) throw new CancellationError('The failed editor was closed');
			return current;
		}
	}

	private async doOpenEditor(input: IResourceEditorInput, descriptor: IEditorPaneDescriptor, openOptions: EditorOpenOptions, sequence: number): Promise<IEditorPane> {
		if (this.currentEntry && this.isSameEditor(this.currentEntry.input, input) && this.currentEntry.pane.id === descriptor.id) {
			const entry = this.currentEntry;
			entry.pane.setOptions?.(openOptions);
			if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
			entry.input = input;
			entry.openOptions = openOptions;
			this.show(entry);
			restoreEditorViewState(entry.pane, openOptions);
			return entry.pane;
		}

		const created = this.editorPaneService.instantiateEditorPane(descriptor, { ...this.options.paneCreationOptions, input });
		const pane = created instanceof Promise ? await created : created;
		if (this.isDisposed || sequence !== this.openSequence) { pane.dispose(); throw new EditorOpenSupersededError(input); }
		const instance = new ModalEditorPaneInstance(this.contentDomNode, pane, input, openOptions, this.uriIdentity.retainUri(input.resource));
		this.pending.set(sequence, instance);
		try {
			const signal = instance.create();
			instance.setVisible(false);
			await pane.setInput(input, signal);
			// Resolve the requested content and focus target before the native dialog opens.
			if (!signal.aborted && sequence === this.openSequence) pane.setOptions?.(openOptions);
		} catch (error) {
			this.pending.deleteAndDispose(sequence);
			if (sequence !== this.openSequence) throw new EditorOpenSupersededError(input);
			throw error;
		}
		if (sequence !== this.openSequence) {
			this.pending.deleteAndDispose(sequence);
			throw new EditorOpenSupersededError(input);
		}
		const committed = this.pending.deleteAndLeak(sequence);
		if (!committed) throw new EditorOpenSupersededError(input);
		this.present(committed);
		restoreEditorViewState(pane, openOptions);
		return pane;
	}

	private present(entry: ModalEditorPaneInstance): void {
		const current = this.currentEntry;
		if (current) {
			current.setVisible(false);
			if (!this.retainOnOpen || this.isSameEditor(current.input, entry.input)) this.stack.deleteAndDispose(this.stack.size - 1);
		}
		this.stack.set(this.stack.size, entry);
		this.show(entry);
	}

	public closeEditor(input: IResourceEditorInput, restorePreviousFocus = true, discards?: EditorCloseDiscards): boolean {
		const entry = this.currentEntry;
		if (!entry || !this.isSameEditor(entry.input, input)) return false;
		this.cancelPendingOpen();
		discards?.apply(entry.pane);
		this.titleListener.clear();
		this.titleHover.clear();
		if (this.stack.size > 1) {
			entry.setVisible(false);
			this.stack.deleteAndDispose(this.stack.size - 1);
			const previous = this.currentEntry!;
			this.show(previous, true);
			if (restorePreviousFocus && !restoreFocus(previous.focusToRestore)) this.focusEditorContent();
			return true;
		}

		// Release native modality and focus immediately. Only a discrete display transition
		// keeps the outgoing pane and its title controls painted after the dialog closes.
		this.closing.value = this.stack.deleteAndLeak(0);
		this.hide(restorePreviousFocus);
		const exit = this.domNode.getAnimations?.().find(animation => 'transitionProperty' in animation && animation.transitionProperty === 'display');
		if (exit) {
			this.domNode.inert = true;
			entry.cancelInput();
			const finish = () => { if (this.closing.value === entry) this.finishClose(); };
			void exit.finished.then(finish, finish);
		} else this.finishClose();
		return true;
	}

	private finishClose(): void {
		if (!this.closing.value) return;
		this.domNode.inert = false;
		this.toolbar?.setActions([]);
		this.titleControlDomNode.replaceChildren();
		this.closing.clear();
		delete this.domNode.dataset.editorPaneId;
		this.titleDomNode.textContent = '';
	}

	public focus(): void {
		if (!this.visible) return;
		this.focusEditorContent();
	}

	private isSameEditor(left: IResourceEditorInput, right: IResourceEditorInput): boolean {
		return left.editorId === right.editorId && this.uriIdentity.extUri.isEqual(left.resource, right.resource);
	}

	public cancelPendingOpen(): void {
		this.openSequence++;
		this.pending.clearAndDisposeAll();
	}

	private focusEditorContent(): void {
		this.activePane?.focus();
		if (this.domNode.contains(this.domNode.ownerDocument.activeElement)) return;
		if (!focusFirst(this.domNode)) this.domNode.focus();
	}

	private hide(restorePreviousFocus = true): void {
		if (!this.visible) return;
		this.visible = false;
		closeModal(this.domNode);
		this.dragSuspension.clear();
		this.domNode.hidden = true;
		this.visibilityEmitter.fire(false);
		const focusToRestore = this.focusToRestore;
		this.focusToRestore = undefined;
		if (restorePreviousFocus && focusToRestore) restoreFocus(focusToRestore);
	}

	private layout(dimension: IDimension): void {
		this.dimension = new Dimension(dimension.width, dimension.height);
		this.activePane?.layout(this.dimension);
	}

	private requestClose(): void {
		const input = this.activeInput;
		if (input) this.requestCloseEmitter.fire(input);
	}

	private show(active: ModalEditorPaneInstance, preserveFocus = active.openOptions.preserveFocus): void {
		// Identify the active pane independently of changes inside its title controls and content.
		if (this.domNode.dataset.editorPaneId !== active.pane.id) this.domNode.dataset.editorPaneId = active.pane.id;
		this.updateTitle(active.input);
		const size = active.openOptions.modal?.size;
		this.domNode.classList.toggle('custom-size', size !== undefined);
		if (size) {
			this.domNode.style.setProperty('--ash-modalEditor-width', `${size.width}px`);
			this.domNode.style.setProperty('--ash-modalEditor-height', `${size.height}px`);
		} else {
			// An editor's requested size must not become the default for the next modal editor.
			this.domNode.style.removeProperty('--ash-modalEditor-width');
			this.domNode.style.removeProperty('--ash-modalEditor-height');
		}
		// Include the resolved pane in the native dialog's first layout and focus pass.
		const reveal = active.domNode.hidden;
		if (reveal) active.setVisible(true);
		if (!this.visible) {
			const activeElement = this.domNode.ownerDocument.activeElement;
			this.focusToRestore = isHTMLElement(activeElement) ? activeElement : undefined;
			this.visible = true;
			this.domNode.hidden = false;
			showModal(this.domNode);
			this.dragSuspension.value = suspendWindowDrag(this.domNode.ownerDocument);
			this.visibilityEmitter.fire(true);
		}
		if (active !== this.currentEntry) return;
		if (reveal) active.pane.layout(this.dimension);
		if (!preserveFocus) this.focusEditorContent();
	}

	private updateTitle(input: IResourceEditorInput): void {
		this.titleListener.clear();
		const pane = this.activePane;
		const titleControl = pane instanceof EditorPane ? pane.getTitleControl() : undefined;
		if (this.titleControlDomNode.firstElementChild !== (titleControl ?? null)) {
			this.titleControlDomNode.replaceChildren(...(titleControl ? [titleControl] : []));
		}
		const updateActions = () => {
			this.toolbar?.setActions(pane instanceof EditorPane ? pane.getActions() : [], pane instanceof EditorPane ? pane.getSecondaryActions() : []);
		};
		updateActions();
		if (pane instanceof EditorPane) this.titleListener.value = pane.onTitleAreaUpdate(updateActions);
		const title = editorInputLabel(input);
		this.titleDomNode.textContent = title;
		this.titleHover.value = getHoverDelegate().setupHover({ target: this.titleDomNode, content: title });
		const closeLabel = localize('modalEditor.close', 'Close {0}', title);
		this.closeToolbar.element.setAttribute('aria-label', closeLabel);
	}
}

class ModalEditorPaneInstance extends Disposable {
	public readonly domNode: HTMLDivElement;
	private readonly inputController: AbortController;

	public focusToRestore: HTMLElement | undefined;

	constructor(container: HTMLElement, public readonly pane: EditorPane, public input: IResourceEditorInput, public openOptions: EditorOpenOptions, identityLifetime: IDisposable) {
		super();
		this._register(identityLifetime);
		const ownerDocument = container.ownerDocument;
		const AbortControllerConstructor = ownerDocument.defaultView?.AbortController ?? AbortController;
		this.inputController = new AbortControllerConstructor();
		this.domNode = h(ownerDocument, 'div');
		this.domNode.className = 'ash-modal-editor-pane-host';
		this.domNode.hidden = true;
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		this._register(pane);
	}

	public create(): AbortSignal {
		// A failed create still owns the pane, but its controls cannot handle visibility or input yet.
		this.pane.create(this.domNode);
		this._register(toDisposable(() => this.pane.clearInput()));
		this._register(toDisposable(() => this.pane.setVisible(false)));
		this._register(toDisposable(() => this.cancelInput()));
		return this.inputController.signal;
	}

	public cancelInput(): void { this.inputController.abort(); }

	public setVisible(visibility: boolean): void {
		this.domNode.hidden = !visibility;
		this.pane.setVisible(visibility);
	}
}

function editorInputLabel(input: Pick<IResourceEditorInput, 'resource' | 'label'>): string {
	if (input.label?.trim()) return input.label;
	return basename(input.resource) || input.resource.toString();
}
