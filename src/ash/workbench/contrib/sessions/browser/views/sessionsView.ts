import { getWindow, h } from '../../../../../base/browser/dom.js';
import { observeResize } from '../../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../../base/browser/scheduler.js';
import { MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ViewPane, type IViewPaneOptions } from '../../../../browser/parts/views/viewPane.js';
import { SessionsList, type SessionsListPresentation } from './sessionsList.js';

/** Hosts the list across view visibility changes and list replacements. */
export abstract class SessionsView extends ViewPane {
	protected list?: SessionsList;
	private hiddenListState: ReturnType<SessionsList['getViewState']> | undefined;
	private restoreListState?: AnimationFrameScheduler;

	protected constructor(parent: HTMLElement, options: IViewPaneOptions, private readonly embedded: boolean) {
		super(parent, embedded ? { ...options, headerSize: 32, minimumBodySize: 0 } : options);
	}

	protected abstract onHideList(): void;

	protected mountList(instantiation: IInstantiationService, presentation: SessionsListPresentation): void {
		const title = localize({ bundle: 'ash.sessions', key: 'sessions.list.header' }, 'Sessions');
		const lists = SessionsList.instantiateObservable(instantiation, this._store, h(this.contentElement.ownerDocument, 'div'), title, presentation);
		this.list = lists.get();
		this.contentElement.append(this.list.element);
		const loading = this._register(new MutableDisposable());
		const loadingListener = this._register(new MutableDisposable());
		const watchLoading = (list: SessionsList): void => {
			loadingListener.value = autorun(reader => {
				if (list.loading.read(reader)) {
					if (!loading.value) {
						const progress = this.getProgressIndicator().show(true, 150);
						loading.value = toDisposable(() => progress.done());
					}
				} else {
					loading.clear();
				}
			});
		};
		watchLoading(this.list);
		this._register(lists.onDidChange(watchLoading));
		this.restoreListState = this._register(new AnimationFrameScheduler(getWindow(this.element), () => {
			const state = this.hiddenListState;
			if (!state || !this.isVisible()) return;
			this.hiddenListState = undefined;
			this.list?.restoreViewState(state);
		}));
		const sizeObserver = this._register(new MutableDisposable());
		if (this.embedded) {
			const measure = this._register(new AnimationFrameScheduler(getWindow(this.element), () => {
				if (this.list?.element.isConnected) this.minimumBodySize = this.list.element.offsetHeight;
			}));
			const observeList = (list: SessionsList): void => {
				sizeObserver.value = observeResize(list.element, () => measure.schedule());
				measure.schedule();
			};
			observeList(this.list);
			this._register(lists.onDidChange(observeList));
			this._register(this.onDidChangeBodyVisibility(visible => { if (visible) measure.schedule(); }));
		}
		this._register(lists.onDidChange(list => {
			const previous = this.list!;
			const state = this.hiddenListState ?? previous.getViewState();
			previous.closePopups();
			previous.element.replaceWith(list.element);
			this.list = list;
			this.hiddenListState = state;
			if (this.isVisible()) { this.restoreListState?.schedule(); }
		}));
	}
	public override get maximumSize(): number { return this.embedded ? this.minimumSize : super.maximumSize; }
	public override setVisible(visible: boolean): void {
		if (!this.list) {
			super.setVisible(visible);
			return;
		}
		if (!visible && this.isVisible()) {
			this.restoreListState?.cancel();
			this.hiddenListState ??= this.list.getViewState();
		}
		super.setVisible(visible);
		// Retain the view model while only the current mode contributes sidebar rows and tab stops.
		if (visible) this.contentElement.append(this.list.element);
		else {
			this.onHideList();
			this.list.closePopups();
			this.list.element.remove();
		}
		if (visible && this.hiddenListState) {
			this.hiddenListState = { ...this.hiddenListState, focus: undefined };
			// The sidebar host completes its mode switch and layout after mounting the pane.
			this.restoreListState?.schedule();
		}
	}
	public focus(): void { this.list?.focus(); }
}
