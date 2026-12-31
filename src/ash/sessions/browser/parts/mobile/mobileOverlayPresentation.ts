import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import type { IOverlayPresentation } from '../../../../base/browser/ui/contextview/overlay.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { MobileNavigationStack } from '../../mobileNavigationStack.js';

/** A phone shell around the live control. Selection, validation and focus stay with its owner. */
export class MobileOverlayPresentation implements IOverlayPresentation {
	readonly modalSubmenus = true;

	constructor(private readonly navigation: MobileNavigationStack) { }

	present(kind: 'menu' | 'picker' | 'dialog', host: HTMLElement, content: HTMLElement, dismiss: () => void): IDisposable {
		const lifetime = new DisposableStore();
		const className = 'ash-mobile-' + kind + '-sheet';
		host.classList.add(className);
		lifetime.add(toDisposable(() => host.classList.remove(className)));
		lifetime.add(this.navigation.push(dismiss, { transient: kind !== 'dialog' }));

		if (kind === 'menu') {
			// Some anchors open on pointerdown. A touch compatibility click can land on
			// the newly inserted row under the finger without a press inside the sheet.
			let pressed = false;
			lifetime.add(addDisposableListener(host, 'pointerdown', () => { pressed = true; }, true));
			lifetime.add(addDisposableListener(host, 'pointercancel', () => { pressed = false; }, true));
			lifetime.add(addDisposableListener(host, 'click', event => {
				if (!pressed && event.detail > 0) {
					event.preventDefault();
					event.stopImmediatePropagation();
				}
				pressed = false;
			}, true));
			// A ContextView can have held a non-menu popup with explicit coordinates.
			host.style.removeProperty('left');
			host.style.removeProperty('top');
			const title = content.getAttribute('aria-label');
			const header = h(host.ownerDocument, 'div', { className: 'ash-mobile-sheet-header' });
			const label = h(host.ownerDocument, 'div', { className: 'ash-mobile-sheet-title' });
			label.textContent = title ?? '';
			header.append(label);
			lifetime.add(new Button(header, {
				...defaultButtonStyles, iconOnly: true, icon: Lxicon.dialogClose, presentation: 'quiet',
				label: localize('dialogClose', 'Close Dialog'), onClick: dismiss,
			}));
			host.insertBefore(header, content);
			lifetime.add(toDisposable(() => header.remove()));
		} else if (kind === 'picker') {
			// Consume backdrop taps, including their compatibility click.
			lifetime.add(addDisposableListener(host, 'pointerdown', event => {
				if (event.target === host) event.preventDefault();
			}));
			lifetime.add(addDisposableListener(host, 'click', event => {
				if (event.target === host) dismiss();
			}));
		}
		return lifetime;
	}
}
