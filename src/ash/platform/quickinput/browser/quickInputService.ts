import { containingDialog } from '../../../base/browser/ui/contextview/overlay.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { addDisposableListener, getActiveElement, isHTMLElement } from '../../../base/browser/dom.js';
import { onWillUnregisterWindow } from '../../../base/browser/window.js';
import { IContextKeyService, type IScopedContextKeyService } from '../../contextkey/browser/contextKeyService.js';
import type { IContextKey } from '../../contextkey/common/contextkey.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { ILayoutService } from '../../layout/browser/layoutService.js';
import type { IQuickAccessController } from '../common/quickAccess.js';
import { QuickInputHideReason, QuickInputType, QuickPickFocus, type IInputOptions, type IPickOptions, type QuickPickInput, type QuickPickItems, type IKeyMods, type IQuickInput, type IQuickInputService, type IQuickPick, type IQuickPickItem, type IQuickPickOptions, type IQuickWidget } from '../common/quickInput.js';
import { endOfQuickInputBoxContext, inQuickInputContext, quickInputFocusContext, quickInputTypeContextKey } from './quickInput.js';
import { QuickAccessController } from './quickAccess.js';
import { QuickInputController } from './quickInputController.js';
import type { IQuickTree, IQuickTreeItem } from '../common/quickInput.js';
import { QuickTree } from './tree/quickTree.js';

/** Owns Quick Access and the shared input host within an application's service scope. */
export class QuickInputService extends Disposable implements IQuickInputService {
	declare readonly _serviceBrand: undefined;
	private readonly inputControllers = this._register(new DisposableMap<HTMLElement, QuickInputController>());
	private readonly modalListeners = this._register(new DisposableMap<HTMLElement, IDisposable>());
	private accessController: QuickAccessController | undefined;
	private readonly shown = this._register(new Emitter<void>());
	private readonly hidden = this._register(new Emitter<void>());
	public readonly onShow = this.shown.event;
	public readonly onHide = this.hidden.event;
	private readonly inQuickInput;
	private readonly visibleInputs = new Set<IQuickInput>();

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService protected readonly contextKeyService: IContextKeyService,
		@ILayoutService protected readonly layoutService: ILayoutService,
	) {
		super();
		this.inQuickInput = inQuickInputContext.bindTo(contextKeyService);
		this._register(toDisposable(() => this.inQuickInput.reset()));
		this._register(layoutService.onDidLayoutActiveContainer(() => {
			const container = this.getInputContainer();
			this.inputControllers.get(container)?.layout(layoutService.activeContainerDimension, container === layoutService.activeContainer ? layoutService.activeContainerOffset.quickInputTop : 0);
		}));
		this._register(layoutService.onDidChangeActiveContainer(() => {
			// A provider captures the editor at invocation; dismiss it before another window takes over.
			for (const [container, controller] of this.inputControllers) {
				if (container !== layoutService.activeContainer && !layoutService.activeContainer.contains(container)) controller.currentQuickInput?.hide();
			}
		}));
		this._register(onWillUnregisterWindow(({ window }) => {
			for (const [container] of this.inputControllers) {
				if (container.ownerDocument.defaultView === window) {
					this.inputControllers.deleteAndDispose(container);
					this.modalListeners.deleteAndDispose(container);
				}
			}
		}));
	}

	public get quickAccess(): IQuickAccessController {
		this.assertNotDisposed();
		return this.accessController ??= this._register(this.instantiationService.createInstance(QuickAccessController));
	}

	protected get controller(): QuickInputController {
		this.assertNotDisposed();
		const container = this.getInputContainer();
		return this.inputControllers.get(container) ?? this.inputControllers.set(container, this.createController(undefined, container));
	}

	private getInputContainer(): HTMLElement {
		const container = this.layoutService.activeContainer;
		const focused = getActiveElement(container.ownerDocument);
		const widget = isHTMLElement(focused) ? focused.closest<HTMLElement>('.ash-quick-widget') : undefined;
		if (widget && container.contains(widget)) return widget;
		const modal = isHTMLElement(focused) ? containingDialog(focused) : undefined;
		// Native modal dialogs make overlays outside their subtree inert. Keep the window's
		// single Quick Input service and its command handlers, but host the controller inside it.
		return modal && container.contains(modal) ? modal : container;
	}

	protected createController(className?: string, container = this.layoutService.activeContainer): QuickInputController {
		let scope: IScopedContextKeyService;
		let type: IContextKey<string>;
		let focus: IContextKey<boolean>;
		let end: IContextKey<boolean>;
		let widgetContext: IContextKey<boolean> | undefined;
		const updateContext = (input: IQuickInput): void => {
			widgetContext?.reset();
			widgetContext = input.contextKey ? scope.createKey(input.contextKey, false) : undefined;
			widgetContext?.set(true);
		};
		const controller: QuickInputController = this.instantiationService.createInstance(QuickInputController, container, className, {
			onShow: input => {
				for (const [owner, controller] of this.inputControllers) {
					// An embedded surface stays alive while its attachment or history picker is open.
					if (controller.currentQuickInput?.type === QuickInputType.QuickWidget && owner.contains(container)) continue;
					if (controller.currentQuickInput !== input) controller.currentQuickInput?.hide();
				}
				this.visibleInputs.add(input);
				updateContext(input);
				type.set(input.type);
				this.inQuickInput.set(true);
				this.shown.fire();
			},
			onHide: input => {
				if (input.type === QuickInputType.QuickWidget) {
					const content = (input as IQuickWidget).widget;
					for (const [child] of this.inputControllers) {
						if (child !== container && isHTMLElement(content) && child.contains(content)) this.inputControllers.deleteAndDispose(child);
					}
				}
				this.visibleInputs.delete(input);
				if (!controller.currentQuickInput) {
					widgetContext?.reset();
					widgetContext = undefined;
					type.reset(); focus.reset(); end.reset();
				}
				if (!this.visibleInputs.size) this.inQuickInput.reset();
				this.hidden.fire();
			},
			onFocus: (withinInput, atEnd) => { focus.set(withinInput); end.set(atEnd); },
			onContextKeyChange: updateContext,
			getContext: target => this.contextKeyService.getContext(target),
			// Dismissing an overlay during a window switch must leave focus in the new window.
			shouldRestoreFocus: () => this.layoutService.activeContainer.contains(controller.getDomNode()),
			onDispose: () => scope.dispose(),
		} satisfies ConstructorParameters<typeof QuickInputController>[2]);
		// Context belongs to this DOM host and is released with it, including standalone editors.
		scope = this.contextKeyService.createScoped(controller.getDomNode());
		type = quickInputTypeContextKey.bindTo(scope);
		focus = quickInputFocusContext.bindTo(scope);
		end = endOfQuickInputBoxContext.bindTo(scope);
		controller.layout(this.layoutService.activeContainerDimension, container === this.layoutService.activeContainer ? this.layoutService.activeContainerOffset.quickInputTop : 0);
		if (container.tagName === 'DIALOG') {
			this.modalListeners.set(container, addDisposableListener(container, 'close', () => {
				if (container.hasAttribute('open')) return;
				this.inputControllers.deleteAndDispose(container);
				this.modalListeners.deleteAndDispose(container);
			}));
		}
		return controller;
	}

	public get currentQuickInput(): IQuickInput | undefined {
		return this.inputControllers.get(this.getInputContainer())?.currentQuickInput
			?? this.inputControllers.get(this.layoutService.activeContainer)?.currentQuickInput;
	}

	public createQuickPick<TItem extends IQuickPickItem>(options?: IQuickPickOptions): IQuickPick<TItem> {
		return this.controller.createQuickPick<TItem>(options);
	}

	public createQuickWidget(): IQuickWidget {
		return this.controller.createQuickWidget();
	}

	public createQuickTree<T extends IQuickTreeItem>(): IQuickTree<T> {
		return this.controller.createQuickTree<T>();
	}

	public pick<T extends IQuickPickItem>(picks: QuickPickItems<T>, options: IPickOptions<T> & { canPickMany: true; }, token?: CancellationToken): Promise<T[] | undefined>;
	public pick<T extends IQuickPickItem>(picks: QuickPickItems<T>, options?: IPickOptions<T> & { canPickMany?: false; }, token?: CancellationToken): Promise<T | undefined>;
	public async pick<T extends IQuickPickItem>(picks: QuickPickItems<T>, options: IPickOptions<T> = {}, token: CancellationToken = CancellationToken.None): Promise<T | T[] | undefined> {
		if (token.isCancellationRequested) {
			if (!Array.isArray(picks)) void Promise.resolve(picks).catch(() => undefined);
			return undefined;
		}
		using lifetime = new DisposableStore();
		const picker = lifetime.add(this.createQuickPick<T>());
		picker.title = options.title;
		picker.placeholder = options.placeHolder ?? '';
		picker.ariaLabel = options.ariaLabel ?? options.placeHolder ?? options.title ?? picker.ariaLabel;
		picker.canSelectMany = !!options.canPickMany;
		picker.canAcceptInBackground = !!options.canAcceptInBackground;
		picker.ignoreFocusOut = !!options.ignoreFocusLost;
		picker.sortByLabel = options.sortByLabel ?? true;
		return await new Promise<T | T[] | undefined>((resolve, reject) => {
			const setItems = (items: readonly QuickPickInput<T>[]) => {
				if (lifetime.isDisposed) return;
				picker.items = items;
				if (options.activeItem) picker.activeItems = [options.activeItem];
				picker.busy = false;
			};
			lifetime.add(picker.onDidHide(() => resolve(undefined)));
			lifetime.add(picker.onDidAccept(() => {
				if (picker.busy || token.isCancellationRequested) return;
				const selected = picker.selectedItems;
				if (!options.canPickMany && !selected.length) return;
				resolve(options.canPickMany ? [...selected] : selected[0]);
				picker.hide();
			}));
			if (Array.isArray(picks)) setItems(picks);
			else {
				picker.busy = true;
				void Promise.resolve(picks).then(setItems).catch(reject);
			}
			lifetime.add(token.onCancellationRequested(() => { resolve(undefined); picker.hide(); }));
			if (token.isCancellationRequested) resolve(undefined);
			else picker.show();
		});
	}

	public input(options: IInputOptions = {}, token: CancellationToken = CancellationToken.None): Promise<string | undefined> {
		return this.controller.input(options, token);
	}

	public focus(): void { this.currentQuickInput?.focus(); }

	public setAlignment(alignment: 'top' | 'center' | { top: number; left: number; }): void {
		this.controller.setAlignment(alignment);
	}

	public toggle(): void {
		if (this.currentQuickInput instanceof QuickTree) this.currentQuickInput.toggle();
		if (this.currentQuickInput?.type === QuickInputType.QuickPick) (this.currentQuickInput as IQuickPick<IQuickPickItem>).toggle();
	}

	public navigate(next: boolean): void {
		if (!this.currentQuickInput?.enabled) return;
		if (this.currentQuickInput?.type === QuickInputType.QuickTree) {
			(this.currentQuickInput as IQuickTree<IQuickTreeItem>).focus(next ? QuickPickFocus.Next : QuickPickFocus.Previous);
		}
		if (this.currentQuickInput?.type === QuickInputType.QuickPick) {
			(this.currentQuickInput as IQuickPick<IQuickPickItem>).focus(next ? QuickPickFocus.Next : QuickPickFocus.Previous);
		}
	}

	public async accept(keyMods?: IKeyMods): Promise<void> {
		const current = this.currentQuickInput;
		if (current?.type === QuickInputType.QuickPick && keyMods) (current as IQuickPick<IQuickPickItem>).keyMods = keyMods;
		await current?.accept();
	}

	public async cancel(): Promise<void> { this.currentQuickInput?.hide(QuickInputHideReason.Gesture); }
}
