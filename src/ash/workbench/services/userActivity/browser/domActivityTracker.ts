import { addDisposableListener } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';

export enum WindowActivity {
	Active,
	Quiet,
	Idle,
	Asleep,
}

const windows = new WeakMap<Document, DomActivityTracker>();
const quietAfter = 30_000;
const idleAfter = 5 * 60_000;
const sleepAfter = 30 * 60_000;

/** One clock per document. Visibility affects presentation only, never execution leases. */
class DomActivityTracker extends Disposable {
	private readonly changed = this._register(new Emitter<WindowActivity>());
	private readonly deadline = this._register(new RunOnceScheduler(() => this.evaluate(), quietAfter));
	private lastInput = Date.now();
	private state = WindowActivity.Active;
	private clients = 0;

	constructor(private readonly document: Document) {
		super();
		const input = (): void => {
			if (document.visibilityState === 'hidden') return;
			this.lastInput = Date.now();
			if (this.state !== WindowActivity.Active) this.evaluate();
		};
		for (const type of ['keydown', 'pointerdown', 'pointermove', 'wheel', 'input'] as const) {
			this._register(addDisposableListener(document, type, input, { capture: true, passive: true }));
		}
		if (document.defaultView) {
			this._register(addDisposableListener(document.defaultView, 'focus', input));
			this._register(addDisposableListener(document.defaultView, 'pageshow', input));
		}
		this._register(addDisposableListener(document, 'visibilitychange', () => {
			if (document.visibilityState !== 'hidden') this.lastInput = Date.now();
			this.evaluate();
		}));
		this.evaluate();
	}

	private evaluate(): void {
		const elapsed = Math.max(0, Date.now() - this.lastInput);
		const next = elapsed >= sleepAfter ? WindowActivity.Asleep
			: elapsed >= idleAfter ? WindowActivity.Idle
				: elapsed >= quietAfter || this.document.visibilityState === 'hidden' ? WindowActivity.Quiet
					: WindowActivity.Active;
		this.deadline.cancel();
		if (next !== WindowActivity.Asleep) {
			const threshold = next === WindowActivity.Active ? quietAfter : next === WindowActivity.Quiet ? idleAfter : sleepAfter;
			this.deadline.schedule(threshold - elapsed);
		}
		if (next !== this.state) {
			this.state = next;
			this.changed.fire(next);
		}
	}

	subscribe(listener: (state: WindowActivity) => void): IDisposable {
		this.clients++;
		const subscription = this.changed.event(listener);
		const release = toDisposable(() => {
			subscription.dispose();
			if (--this.clients === 0) {
				windows.delete(this.document);
				this.dispose();
			}
		});
		try { listener(this.state); } catch (error) { release.dispose(); throw error; }
		return release;
	}
}

/** Delivers the initial state synchronously and subsequent transitions until disposal. */
export function observeWindowActivity(document: Document, listener: (state: WindowActivity) => void): IDisposable {
	let tracker = windows.get(document);
	if (!tracker) {
		tracker = new DomActivityTracker(document);
		windows.set(document, tracker);
	}
	return tracker.subscribe(listener);
}
