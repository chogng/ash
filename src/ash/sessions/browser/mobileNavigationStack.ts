import { addDisposableListener } from '../../base/browser/dom.js';
import { Disposable, toDisposable, type IDisposable } from '../../base/common/lifecycle.js';

/** One same-document history entry protects all open layers. Their owners decide when dismissal completes. */
export class MobileNavigationStack extends Disposable {
	private readonly layers: { dismiss: () => void; transient: boolean; }[] = [];
	private pendingPop = false;

	constructor(private readonly owner: EventTarget & { readonly history: Pick<History, 'state' | 'pushState' | 'back'>; }) {
		super();
		this._register(addDisposableListener(owner, 'popstate', () => {
			const closing = this.pendingPop;
			this.pendingPop = false;
			if (!closing && !this.guarded) this.back();
			this.sync();
		}));
		this.sync();
	}

	private get guarded(): boolean {
		return this.owner.history.state?.ashMobileNavigation === true;
	}

	push(dismiss: () => void, options?: { transient: boolean; }): IDisposable {
		const layer = { dismiss, transient: options?.transient ?? false };
		this.layers.push(layer);
		this.sync();
		return toDisposable(() => {
			const index = this.layers.indexOf(layer);
			if (index !== -1) this.layers.splice(index, 1);
			this.sync();
		});
	}

	/** A change of conversation invalidates its pickers, but cannot answer a dialog. */
	dismissTransient(): void {
		for (const layer of [...this.layers].reverse()) {
			if (!layer.transient || this.layers.at(-1) !== layer) break;
			layer.dismiss();
		}
	}

	back(): boolean {
		const top = this.layers.at(-1);
		if (!top) return false;
		top.dismiss();
		return true;
	}

	private sync(): void {
		if (this.isDisposed || this.pendingPop) return;
		const { history } = this.owner;
		if (this.layers.length && !this.guarded) {
			history.pushState({ ...history.state, ashMobileNavigation: true }, '');
		} else if (!this.layers.length && this.guarded) {
			// Back is asynchronous. A new layer may open before popstate arrives.
			this.pendingPop = true;
			history.back();
		}
	}
}
