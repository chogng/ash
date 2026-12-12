import { addDisposableListener, h } from '../../base/browser/dom.js';
import { cloneDocumentStyles } from '../../base/browser/domStylesheets.js';
import { observeMutations, observeResize } from '../../base/browser/observer.js';
import { Emitter } from '../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable } from '../../base/common/lifecycle.js';
import { generateUuid } from '../../base/common/uuid.js';
import { localize } from '../../nls.js';
import { invoke, subscribe } from '../../platform/ipc/electron-browser/rendererIpc.js';
import type { IExternalActivityBarHost } from '../browser/parts/activitybar/activityBarPart.js';
import { ActivityBarWindowNamePrefix, SESSIONS_ACTIVITY_BAR_WINDOW_LAYOUT, SESSIONS_ACTIVITY_BAR_WINDOW_PLACEMENT, validateActivityBarWindowPlacement, type IActivityBarWindowLayout } from '../common/activityBarWindow.js';

/** The same-origin mouse surface never owns Workbench commands or keyboard focus. */
export class ActivityBarWindow extends Disposable implements IExternalActivityBarHost {
	private readonly hostChanged = this._register(new Emitter<HTMLElement | undefined>());
	readonly onDidChangeHost = this.hostChanged.event;
	private visible = true;
	private reportLayout: (() => void) | undefined;

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.reportLayout?.();
	}

	constructor(source: HTMLElement) {
		super();
		const owner = source.ownerDocument.defaultView!;
		const name = ActivityBarWindowNamePrefix + generateUuid();
		const target = owner.open('about:blank', name, 'popup=yes');
		if (!target) return;
		let closing = false;
		this._register(toDisposable(() => { if (!closing && !target.closed) target.close(); }));
		try {
			const document = target.document;
			const root = h(document, 'main', { className: 'ash-sessions-window' });
			const sourceChrome = source.closest('.ash-workbench') ?? source;
			const chrome = sourceChrome.cloneNode(false) as HTMLElement;
			chrome.removeAttribute('id');
			document.documentElement.classList.add('ash-sessions-activity-bar-document');
			document.title = localize('sessions.activityBar.windowTitle', 'Activity Bar');
			chrome.append(root);
			document.body.append(chrome);
			const attributes = ['class', 'data-os', 'data-runtime', 'data-color-theme', 'data-color-scheme'];
			const sync = (): void => {
				for (const attribute of attributes) {
					const value = sourceChrome.getAttribute(attribute);
					if (value !== null) chrome.setAttribute(attribute, value);
					else chrome.removeAttribute(attribute);
				}
				chrome.classList.add('ash-sessions-external-activity-bar');
				root.dataset.interfaceFont = source.dataset.interfaceFont;
				root.toggleAttribute('data-font-smoothing', source.hasAttribute('data-font-smoothing'));
				document.documentElement.lang = source.ownerDocument.documentElement.lang;
			};
			sync();
			this._register(observeMutations(sourceChrome, sync, { attributes: true, attributeFilter: attributes }));
			this._register(observeMutations(source, sync, { attributes: true, attributeFilter: ['data-interface-font', 'data-font-smoothing'] }));
			const styles = this._register(cloneDocumentStyles(source.ownerDocument, document));
			const resize = this._register(new MutableDisposable());
			let currentHost: HTMLElement | undefined;
			const setVisible = (visible: boolean): void => {
				const host = visible ? root : undefined;
				if (host === currentHost) return;
				resize.clear();
				currentHost = host;
				this.hostChanged.fire(host);
				const toolbar = host?.firstElementChild;
				if (toolbar) {
					resize.value = observeResize(toolbar, reportLayout, { box: 'border-box' });
					reportLayout();
				}
			};
			const reportLayout = this.reportLayout = (): void => {
				if (target.closed || this.isDisposed) return;
				// The toolbar retains its intrinsic size even when the window clips it for scrolling.
				const toolbar = this.visible ? currentHost?.firstElementChild : undefined;
				let contentHeight: number | null = null;
				if (toolbar) {
					const frame = target.getComputedStyle(root);
					contentHeight = toolbar.getBoundingClientRect().height + parseFloat(frame.borderTopWidth) + parseFloat(frame.borderBottomWidth);
				}
				void invoke<void>(SESSIONS_ACTIVITY_BAR_WINDOW_LAYOUT, { name, contentHeight } satisfies IActivityBarWindowLayout).catch(() => {
					setVisible(false);
					this.dispose();
				});
			};
			const placement = subscribe<unknown>(SESSIONS_ACTIVITY_BAR_WINDOW_PLACEMENT, raw => {
				const event = validateActivityBarWindowPlacement(raw);
				if (event.name !== name) return;
				const { viewport } = event;
				if (viewport) {
					const { top, right, bottom, left } = viewport.contentInsets;
					chrome.style.padding = `${top}px ${right}px ${bottom}px ${left}px`;
				}
				// A toolbar resize can briefly overflow the old native bounds before Main resizes the window.
				root.classList.toggle('height-constrained', viewport?.isHeightConstrained ?? false);
				setVisible(viewport !== null);
			});
			this._register(toDisposable(() => placement.dispose()));
			this._register(addDisposableListener(target, 'pagehide', () => {
				closing = true;
				setVisible(false);
				this.dispose();
			}));
			void styles.whenStylesHaveLoaded.then(() => {
				if (!this.isDisposed && !target.closed) {
					reportLayout();
					// Renderer zoom can resize the viewport without changing the native bounds.
					this._register(addDisposableListener(owner, 'resize', reportLayout));
				}
			}).catch(() => {
				setVisible(false);
				this.dispose();
			});
		} catch {
			this.dispose();
		}
	}
}
