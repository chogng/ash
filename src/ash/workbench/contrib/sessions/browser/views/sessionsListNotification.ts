import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { observeIntersection } from '../../../../../base/browser/observer.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import '../media/sessionsListNotification.css';

/** A reversible list change stays available for ten visible seconds. */
export class SessionsListNotification extends Disposable {
	constructor(container: HTMLElement, message: string, undo: () => void | Promise<void>, notifications: INotificationService, restoreFocus: () => void, closed?: () => void) {
		super();
		const document = container.ownerDocument;
		const region = h(document, 'div', { className: 'ash-sessions-list-notification', attributes: { role: 'group', 'aria-label': message } },
			h(document, 'span', {}, message));
		this._register(toDisposable(() => {
			if (region.contains(document.activeElement)) restoreFocus();
			region.remove();
			closed?.();
		}));
		const timer = this._register(new RunOnceScheduler(() => this.dispose(), 10000));
		let remaining = 10000;
		let started: number | undefined;
		let visible = !document.defaultView?.IntersectionObserver;
		let hovered = false;
		let busy = false;
		const update = () => {
			const paused = !visible || document.hidden || hovered || busy || region.contains(document.activeElement);
			if (paused && started !== undefined) {
				remaining = Math.max(0, remaining - (Date.now() - started));
				timer.cancel();
				started = undefined;
			} else if (!paused && started === undefined) {
				started = Date.now();
				timer.schedule(remaining);
			}
		};
		const action = this._register(new Button(region, {
			...defaultButtonStyles, label: localize('sessions.list.undo', 'Undo'), size: 'small', presentation: 'secondary',
			ariaLabel: localize('sessions.list.undoLabel', 'Undo: {0}', message),
			onClick: async () => {
				if (busy) return;
				busy = true;
				update();
				action.element.setAttribute('aria-disabled', 'true');
				try {
					await undo();
					this.dispose();
				} catch (error) {
					notifications.error(toErrorMessage(error));
					if (this.isDisposed) return;
					action.element.removeAttribute('aria-disabled');
					busy = false;
					update();
				}
			},
		}));
		const dismiss = localize('sessions.list.dismiss', 'Dismiss');
		this._register(new Button(region, {
			...defaultButtonStyles, label: dismiss, title: dismiss, iconOnly: true, icon: Lxicon.close, size: 'small', presentation: 'secondary',
			onClick: () => this.dispose(),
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
