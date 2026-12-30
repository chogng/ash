import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { Event } from '../../../../base/common/event.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { FocusedViewContext } from '../../../common/contextkeys.js';
import type { IPaneComposite } from '../../../common/panecomposite.js';
import { IViewDescriptorService, type IView, type IViewContainerDescriptor, type IViewDescriptor, type ViewContainerLocation } from '../../../common/views.js';
import { IPaneCompositePartService } from '../../panecomposite/browser/panecomposite.js';
import { IViewsService } from '../common/viewsService.js';
import type { IProgressIndicator } from '../../../../platform/progress/common/progress.js';

/** Descriptors own view identity, Parts own instances, and this service observes their runtime visibility and focus. */
export class ViewsService extends Disposable implements IViewsService {
	declare readonly _serviceBrand: undefined;
	private readonly viewOpeners = new Map<string, () => Promise<void>>();
	private readonly editorViews = new Map<string, { readonly view: IView; readonly descriptor: IViewDescriptor; readonly open: () => Promise<void>; readonly close: () => void; }>();
	private readonly editorViewListeners = this._register(new DisposableMap<string, DisposableStore>());

	public registerViewOpener(id: string, open: () => Promise<void>): IDisposable {
		if (this.viewOpeners.has(id)) throw new Error(`View opener is already registered: ${id}`);
		this.viewOpeners.set(id, open);
		return toDisposable(() => this.viewOpeners.delete(id));
	}

	public registerView(view: IView & { readonly onDidFocus: Event<void>; readonly onDidBlur: Event<void>; readonly onDidChangeBodyVisibility: Event<boolean>; }, descriptor: IViewDescriptor, open: () => Promise<void>, close: () => void): IDisposable {
		if (this.editorViews.has(view.id)) throw new Error(`View is already hosted: ${view.id}`);
		this.editorViews.set(view.id, { view, descriptor, open, close });
		const listeners = this.editorViewListeners.set(view.id, new DisposableStore());
		listeners.add(view.onDidFocus(() => this.setFocus(view.id)));
		listeners.add(view.onDidBlur(() => this.clearFocus(view.id)));
		listeners.add(view.onDidChangeBodyVisibility(visible => this.viewVisibility.fire({ id: view.id, visible })));
		listeners.add(toDisposable(() => { this.editorViews.delete(view.id); this.clearFocus(view.id); }));
		return toDisposable(() => this.editorViewListeners.deleteAndDispose(view.id));
	}
	private readonly containers = new Map<string, IPaneComposite>();
	private readonly containerListeners = this._register(new DisposableMap<string, DisposableStore>());
	private readonly visibleViews = new Set<string>();
	private focusedViewId: string | undefined;
	private readonly focusedViewContext: IContextKey<string>;
	private readonly containerVisibility = this._register(new Emitter<{ id: string; visible: boolean; location: ViewContainerLocation; }>());
	private readonly viewVisibility = this._register(new Emitter<{ id: string; visible: boolean; }>());
	private readonly focusedView = this._register(new Emitter<void>());
	public readonly onDidChangeViewContainerVisibility = this.containerVisibility.event;
	public readonly onDidChangeViewVisibility = this.viewVisibility.event;
	public readonly onDidChangeFocusedView = this.focusedView.event;

	constructor(
		@IViewDescriptorService private readonly descriptors: IViewDescriptorService,
		@IPaneCompositePartService private readonly panes: IPaneCompositePartService,
		@IContextKeyService contextKeys: IContextKeyService,
	) {
		super();
		this.focusedViewContext = FocusedViewContext.bindTo(contextKeys);
		this._register(toDisposable(() => {
			this.containerListeners.clearAndDisposeAll();
			this.focusedViewId = undefined;
			this.focusedViewContext.reset();
			this.containers.clear();
			this.editorViews.clear();
			this.viewOpeners.clear();
			this.visibleViews.clear();
		}));
		this._register(this.panes.onDidPaneCompositeOpen(({ composite, viewContainerLocation }) => {
			this.observeContainer(composite);
			this.containerVisibility.fire({ id: composite.id, visible: true, location: viewContainerLocation });
		}));
		this._register(this.panes.onDidPaneCompositeClose(({ composite, viewContainerLocation }) => {
			this.containerVisibility.fire({ id: composite.id, visible: false, location: viewContainerLocation });
		}));
		this._register(this.descriptors.onDidChangeViewContainers(({ removed }) => {
			for (const container of removed) {
				this.containerListeners.deleteAndDispose(container.id);
				this.containers.delete(container.id);
			}
		}));
		for (const location of new Set(this.descriptors.viewContainers.map(container => container.location))) {
			const composite = this.panes.getActivePaneComposite(location);
			if (composite) { this.observeContainer(composite); }
		}
	}

	public isViewContainerVisible(id: string): boolean {
		const container = this.descriptors.getViewContainerById(id);
		return container !== null && this.panes.getActivePaneComposite(container.location)?.id === id;
	}

	public isViewContainerActive(id: string): boolean {
		return this.descriptors.getViewContainerById(id) !== null;
	}

	public async openViewContainer(id: string, focus = false): Promise<IPaneComposite | null> {
		const container = this.descriptors.getViewContainerById(id);
		const location = container && this.descriptors.getViewContainerLocation(container);
		if (!location) { return null; }
		return await this.panes.openPaneComposite(id, location, focus) ?? null;
	}

	public closeViewContainer(id: string): void {
		const container = this.descriptors.getViewContainerById(id);
		if (container && this.isViewContainerVisible(id)) {
			this.panes.hideActivePaneComposite(container.location);
		}
	}

	public getVisibleViewContainer(location: ViewContainerLocation): IViewContainerDescriptor | null {
		const composite = this.panes.getActivePaneComposite(location);
		return composite ? this.descriptors.getViewContainerById(composite.id) : null;
	}

	public getActiveViewPaneContainerWithId(id: string): IPaneComposite | null {
		const container = this.descriptors.getViewContainerById(id);
		const composite = container && this.panes.getActivePaneComposite(container.location);
		return composite?.id === id ? composite : null;
	}

	public getFocusedView(): IViewDescriptor | null {
		return this.focusedViewId ? this.editorViews.get(this.focusedViewId)?.descriptor ?? this.descriptors.getViewDescriptorById(this.focusedViewId) : null;
	}

	public getFocusedViewName(): string {
		if (this.focusedViewId && this.editorViews.has(this.focusedViewId)) return this.editorViews.get(this.focusedViewId)!.view.paneTitle;
		const view = this.focusedViewId && this.getViewWithId(this.focusedViewId);
		const container = view && this.descriptors.getViewContainerForView(view.id);
		return container ? this.containers.get(container.id)?.getView(view.id)?.paneTitle ?? '' : '';
	}

	public isViewVisible(id: string): boolean {
		if (this.editorViews.has(id)) return this.editorViews.get(id)!.view.isBodyVisible();
		const container = this.descriptors.getViewContainerForView(id);
		return container !== undefined && this.getActiveViewPaneContainerWithId(container.id)?.getView(id)?.isBodyVisible() === true;
	}

	public async openView<T extends IView>(id: string, focus = false): Promise<T | null> {
		const open = this.viewOpeners.get(id);
		if (open) {
			await open();
			const view = this.getViewWithId<T>(id);
			if (focus) view?.focus();
			return view;
		}
		const embedded = this.editorViews.get(id);
		if (embedded) { await embedded.open(); if (focus) embedded.view.focus(); return embedded.view as T; }
		const container = this.descriptors.getViewContainerForView(id);
		if (!container || !this.descriptors.getViewContainerModel(container.id).activeViewDescriptors.some(view => view.id === id)) {
			return null;
		}
		const composite = await this.openViewContainer(container.id);
		const view = composite?.getControl().openView(id, focus);
		if (focus && view?.hasFocus()) {
			this.setFocus(id);
		}
		return view as T | undefined ?? null;
	}

	public closeView(id: string): void {
		const embedded = this.editorViews.get(id);
		if (embedded) { embedded.close(); return; }
		const container = this.descriptors.getViewContainerForView(id);
		const composite = container && this.getActiveViewPaneContainerWithId(container.id);
		const view = composite?.getView(id);
		if (!view) { return; }
		if (composite!.panes.length === 1) {
			this.closeViewContainer(container!.id);
		} else {
			view.setExpanded(false);
		}
	}

	public async focusView(id: string): Promise<boolean> {
		return await this.openView(id, true) !== null;
	}

	public getActiveViewWithId<T extends IView>(id: string): T | null {
		if (this.editorViews.has(id)) return this.isViewVisible(id) ? this.editorViews.get(id)!.view as T : null;
		const container = this.descriptors.getViewContainerForView(id);
		return (container && this.getActiveViewPaneContainerWithId(container.id)?.getView(id)) as T | undefined ?? null;
	}

	public getViewWithId<T extends IView>(id: string, options?: { readonly create?: boolean; }): T | null {
		if (this.editorViews.has(id)) return this.editorViews.get(id)!.view as T;
		const container = this.descriptors.getViewContainerForView(id);
		if (!container) return null;
		let composite = this.containers.get(container.id);
		if (!composite && options?.create && !this.viewOpeners.has(id) &&
			this.descriptors.getViewContainerModel(container.id).activeViewDescriptors.some(view => view.id === id)) {
			composite = this.panes.getOrCreatePaneComposite(container.id, container.location);
			if (composite) this.observeContainer(composite);
		}
		return composite?.getView(id) as T | undefined ?? null;
	}

	public getViewProgressIndicator(id: string): IProgressIndicator | undefined {
		return this.getViewWithId(id)?.getProgressIndicator();
	}

	private observeContainer(composite: IPaneComposite): void {
		if (this.containers.get(composite.id) === composite) { return; }
		this.containers.set(composite.id, composite);
		const listeners = this.containerListeners.set(composite.id, new DisposableStore());
		const updateVisibility = (id: string, visible: boolean): void => {
			if (this.visibleViews.has(id) === visible) { return; }
			if (visible) { this.visibleViews.add(id); } else { this.visibleViews.delete(id); }
			this.viewVisibility.fire({ id, visible });
		};
		listeners.add(composite.onDidChangeViewVisibility(({ view, visible }) => updateVisibility(view.id, visible)));
		listeners.add(composite.onDidAddViews(views => {
			for (const view of views) { updateVisibility(view.id, view.isBodyVisible()); }
		}));
		listeners.add(composite.onDidRemoveViews(views => {
			for (const view of views) {
				updateVisibility(view.id, false);
				this.clearFocus(view.id);
			}
		}));
		listeners.add(composite.onDidFocusView(view => {
			this.setFocus(view.id);
		}));
		listeners.add(composite.onDidBlurView(view => this.clearFocus(view.id)));
		for (const view of composite.panes) {
			updateVisibility(view.id, view.isBodyVisible());
			if (view.hasFocus()) { this.setFocus(view.id); }
		}
	}

	private setFocus(id: string): void {
		if (this.focusedViewId === id) { return; }
		this.focusedViewId = id;
		this.focusedViewContext.set(id);
		this.focusedView.fire();
	}

	private clearFocus(id: string): void {
		if (this.focusedViewId !== id) { return; }
		this.focusedViewId = undefined;
		this.focusedViewContext.reset();
		this.focusedView.fire();
	}
}
