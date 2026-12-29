import './media/modSlots.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { modSlots, type ModBandUpdate, type ModPlacement, type ModSlot, type ModSlotMount } from '../../../../workbench/services/extensions/browser/modSurface.js';
import { modActions } from './composerBand.js';

/** The workbench owns every insertion point. No selector, node or listener comes from a Mod. */
export class ModSlots extends Disposable {
	private readonly mounts = new Map<ModSlot, ModSlotMount>();
	private readonly active = new Set<{ readonly slot: ModSlot; readonly close: () => void; }>();
	get names(): readonly ModSlot[] { return [...modSlots, ...this.mounts.keys()]; }

	registerSlot(name: `host.${string}`, mount: ModSlotMount): IDisposable {
		if (!/^host\.[a-zA-Z][a-zA-Z0-9.-]{0,58}$/.test(name) || this.mounts.has(name)) throw new TypeError('Invalid or duplicate workbench Mod slot');
		this.mounts.set(name, mount);
		return toDisposable(() => {
			this.mounts.delete(name);
			this.clear(name);
		});
	}

	clear(slot?: ModSlot): void {
		for (const view of this.active) {
			if (!slot || view.slot === slot) view.close();
		}
	}

	protected override disposeCore(): void {
		this.clear();
		this.mounts.clear();
		super.disposeCore();
	}

	show(root: HTMLElement, pane: HTMLElement, placement: ModPlacement): ModBandUpdate {
		const { view, signal, extensionId, command } = placement;
		if (view.kind !== 'band' || !view.slot || view.slot === 'abovePrompt') throw new TypeError('Expected a named Mod slot');
		const slot = view.slot;
		// Rows participate in layout. Fixed positions like toast and underlay can only fit one view.
		if (slot !== 'statusLine' && slot !== 'belowPrompt' && slot !== 'transcript' && slot !== 'sidebar') this.clear(slot);
		const doc = pane.ownerDocument;
		const store = new DisposableStore();
		const element = h(doc, 'section', {
			className: 'ash-mod-slot',
			attributes: { 'data-mod-slot': slot },
		});
		const close = () => {
			if (!this.active.delete(entry)) return;
			store.dispose();
			placement.dismiss();
		};
		const entry = { slot, close };
		const compact = slot === 'titlebar' || slot === 'statusLine';
		const header = h(doc, 'div', { className: 'ash-mod-slot-header' });
		const source = h(doc, 'code', { attributes: { title: extensionId } });
		source.textContent = '/' + command;
		const title = h(doc, 'strong');
		header.append(source, title);
		const body = h(doc, 'span', { className: 'ash-mod-slot-text' });
		const actions = h(doc, 'div', { className: 'ash-mod-slot-actions' });
		element.append(header, body, actions);
		let closeButton: Button | undefined;
		const closeLabel = (name: string) => localize('mod.close', 'Close {0}', name);
		if (slot !== 'underlay') {
			closeButton = store.add(new Button(compact ? element : header, {
				label: closeLabel(view.title), icon: Lxicon.closeLarge, iconOnly: true, presentation: 'quiet', size: 'small', onClick: close,
			}));
			store.add(addDisposableListener(element, 'keydown', event => {
				if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
				event.preventDefault();
				event.stopPropagation();
				close();
				pane.querySelector<HTMLElement>('.ash-chat-input-editor [role="textbox"], .ash-chat-textarea-input')?.focus();
			}));
		}
		const buttons = store.add(modActions(actions, placement, () => closeButton?.focus()));
		const update: ModBandUpdate = next => {
			title.textContent = next.title;
			element.setAttribute('aria-label', next.title + ' · ' + extensionId);
			if (closeButton) closeButton.label = closeLabel(next.title);
			body.hidden = !next.text;
			body.textContent = next.text ?? '';
			if (compact) body.title = body.textContent;
			buttons.update(next.actions);
		};
		update(view);
		store.add(toDisposable(() => element.remove()));
		try {
			const mount = this.mounts.get(slot);
			if (mount) store.add(mount(element, pane));
			else this.mount(slot, root, pane, element, store, close);
			this.active.add(entry);
			signal.addEventListener('abort', close);
			store.add(toDisposable(() => signal.removeEventListener('abort', close)));
			if (signal.aborted) close();
			return update;
		} catch (error) {
			store.dispose();
			throw error;
		}
	}

	private mount(slot: ModSlot, root: HTMLElement, pane: HTMLElement, element: HTMLElement, store: DisposableStore, close: () => void): void {
		const input = pane.querySelector<HTMLElement>('.ash-chat-input-container');
		const missing = () => new Error(localize('mod.unavailable', 'The Mod surface “{0}” is unavailable in this view.', slot));
		switch (slot) {
			case 'titlebar': {
				const titlebar = root.querySelector('.ash-sessions-titlebar-session-content');
				if (!titlebar) throw missing();
				titlebar.append(element);
				break;
			}
			case 'sidebar': {
				const footer = root.querySelector('.ash-sessions-sidebar-footer');
				if (!footer) throw missing();
				footer.before(element);
				break;
			}
			case 'statusLine':
			case 'belowPrompt':
			case 'besidePrompt':
			case 'pane': {
				if (!input) throw missing();
				if (slot === 'statusLine') input.parentElement!.append(element);
				else if (slot === 'belowPrompt') input.after(element);
				else {
					// Give space back to the editor on narrow screens, including individual split panes.
					const anchor = slot === 'pane' ? pane : input;
					if (slot === 'pane') store.add(toDisposable(() => pane.classList.remove('ash-has-mod-pane')));
					const layout = () => {
						const compact = anchor.clientWidth < (slot === 'pane' ? 840 : 560);
						if (element.parentElement === (compact ? input.parentElement : anchor)) return;
						if (slot === 'pane') pane.classList.toggle('ash-has-mod-pane', !compact);
						if (compact) input.before(element);
						else anchor.append(element);
					};
					layout();
					const resize = new ResizeObserver(layout);
					resize.observe(anchor);
					store.add(toDisposable(() => resize.disconnect()));
				}
				break;
			}
			case 'transcript': {
				// The transcript virtualizes its message children. Keep the local row outside that list.
				const transcript = pane.querySelector('.ash-chat-transcript-viewport');
				if (!transcript) throw missing();
				transcript.after(element);
				break;
			}
			case 'underlay':
				element.setAttribute('aria-hidden', 'true');
				pane.classList.add('ash-has-mod-underlay');
				store.add(toDisposable(() => pane.classList.remove('ash-has-mod-underlay')));
				pane.append(element);
				break;
			case 'toast': {
				element.setAttribute('role', 'status');
				pane.append(element);
				const timeout = store.add(new RunOnceScheduler(close, 8000));
				for (const name of ['pointerenter', 'focusin']) store.add(addDisposableListener(element, name, () => timeout.cancel()));
				for (const name of ['pointerleave', 'focusout']) store.add(addDisposableListener(element, name, () => {
					if (!element.matches(':hover, :focus-within')) timeout.schedule();
				}));
				timeout.schedule();
				break;
			}
			default: throw missing();
		}
	}
}
