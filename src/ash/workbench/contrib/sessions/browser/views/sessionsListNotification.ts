import { addDisposableListener, getActiveElement, h } from '../../../../../base/browser/dom.js';
import { observeIntersection } from '../../../../../base/browser/observer.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import Severity from '../../../../../base/common/severity.js';
import { localize } from '../../../../../nls.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ViewNotification } from '../../../../browser/parts/views/viewNotification.js';
import '../media/sessionsListNotification.css';

/** A reversible list change stays available for ten visible seconds. */
export class SessionsListNotification extends Disposable {
	constructor(container: HTMLElement, message: string, undo: () => void | Promise<void>, instantiation: IInstantiationService, restoreFocus: () => void, closed?: () => void) {
		super();
		const document = container.ownerDocument;
		const region = h(document, 'div', { className: 'ash-sessions-list-notification', attributes: { role: 'group' } });
		const timer = this._register(new RunOnceScheduler(() => this.dispose(), 10000));
		let remaining = 10000;
		let started: number | undefined;
		let visible = !document.defaultView?.IntersectionObserver;
		let hovered = false;
		let busy = false;
		const update = () => {
			const paused = !visible || document.hidden || hovered || busy || region.contains(getActiveElement(document));
			if (paused && started !== undefined) {
				remaining = Math.max(0, remaining - (Date.now() - started));
				timer.cancel();
				started = undefined;
			} else if (!paused && started === undefined) {
				started = Date.now();
				timer.schedule(remaining);
			}
		};
		this._register(instantiation.createInstance(ViewNotification, region, {
			message, severity: Severity.Info,
			action: {
				label: localize('sessions.list.undo', 'Undo'),
				ariaLabel: localize('sessions.list.undoLabel', 'Undo: {0}', message),
				run: async () => {
					busy = true;
					update();
					try {
						await undo();
						this.dispose();
					} finally {
						if (!this.isDisposed) {
							busy = false;
							update();
						}
					}
				},
			},
			dismiss: { run: () => this.dispose() },
		}));
		this._register(toDisposable(() => {
			if (region.contains(getActiveElement(document))) restoreFocus();
			region.remove();
			closed?.();
		}));
		this._register(addDisposableListener(region, 'keydown', event => {
			if (event.key === 'Escape' && !event.isComposing) {
				event.stopPropagation();
				event.preventDefault();
				this.dispose();
			}
		}));
		this._register(addDisposableListener(region, 'mouseenter', () => { hovered = true; update(); }));
		this._register(addDisposableListener(region, 'mouseleave', () => { hovered = false; update(); }));
		this._register(addDisposableListener(region, 'focusin', update));
		this._register(addDisposableListener(region, 'focusout', update));
		this._register(addDisposableListener(document, 'visibilitychange', update));
		container.append(region);
		this._register(observeIntersection(region, entry => { visible = entry.isIntersecting; update(); }));
		update();
		status(localize('sessions.list.undoAvailable', '{0} Undo is available in the sessions list for 10 seconds.', message));
	}
}
