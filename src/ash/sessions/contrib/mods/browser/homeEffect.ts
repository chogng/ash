import type { HomeEffectBounds, HomeEffectPointer, HomeEffectRenderer } from '@ash/sdk';
import { agentHomeEffects } from '../../../../../../.build/builtin/agentHomeEffects.js';
import { mountScene } from '../../../../../../sdk/builtin-mod/homeEffect.js';
import './media/homeEffect.css';
import { addDisposableListener, h, isElement } from '../../../../base/browser/dom.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { getRegisteredIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Action } from '../../../../base/common/actions.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import type { INotificationService } from '../../../../platform/notification/common/notification.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../../platform/storage/common/storage.js';
import type { ModHomeEffect } from '../../../../workbench/services/extensions/browser/modSurface.js';
import type { TitlebarPart } from '../../../browser/parts/titlebarPart.js';

/** The action belongs to the window, never to a menu or the command service. */
export class HomeEffect extends Disposable {
	static preferenceKey(provider: ModHomeEffect): string { return 'sessions.homeEffect.' + provider.key; }

	private readonly drawing = this._register(new MutableDisposable<MountedEffect>());
	private readonly ownerDocument: Document;
	private readonly action: Action;
	private readonly preference: string;
	private visible = false;
	private dark = false;
	private reduced = false;

	constructor(
		readonly provider: ModHomeEffect,
		private readonly slot: HTMLElement,
		readonly card: HTMLElement,
		private readonly titlebar: Pick<TitlebarPart, 'setHomeActions'>,
		private readonly storage: IStorageService,
		notifications: INotificationService,
		editor: ICodeEditor | undefined,
	) {
		super();
		this.ownerDocument = slot.ownerDocument;
		this.preference = HomeEffect.preferenceKey(provider);
		this.action = this._register(new Action('sessions.homeEffect', '', '', true, () => {
			const enabled = !this.enabled;
			storage.store(this.preference, enabled, StorageScope.PROFILE, StorageTarget.USER);
			notifications.status(enabled ? provider.toggle.onMessage : provider.toggle.offMessage, { hideAfter: 1800 });
		}));
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key === this.preference) this.refresh();
		}));
		if (editor) {
			let nextHint = 0;
			this._register(editor.onDidChangeModelContent(() => {
				const now = performance.now();
				if (now < nextHint || this.reduced || !this.drawing.value || card.ownerDocument.hidden || !editor.hasTextFocus()) return;
				nextHint = now + 200;
				this.drawing.value.inputActivity();
			}));
		}
		// Submission changes the retained composer before a draft gets its permanent identity.
		const observer = new MutationObserver(() => this.refresh());
		observer.observe(card.parentElement!, { attributes: true, attributeFilter: ['class', 'hidden'] });
		this._register(observeResize([slot, card, card.parentElement!], () => this.refresh()));
		this._register(toDisposable(() => {
			observer.disconnect();
			if (this.visible) titlebar.setHomeActions([]);
		}));
	}

	private get enabled(): boolean {
		return this.storage.getBoolean(this.preference, StorageScope.PROFILE, true);
	}

	update(dark: boolean, reduced: boolean): void {
		this.dark = dark;
		this.reduced = reduced;
		this.refresh();
	}

	private refresh(): void {
		if (this.isDisposed) return;
		const { card, provider, slot } = this;
		// A detached draft takes the slot with it. Only measure it in the window that owns this effect.
		const visible = slot.ownerDocument === this.ownerDocument && !!card.clientWidth && !!slot.clientHeight
			&& !card.parentElement?.classList.contains('has-conversation');
		const enabled = this.enabled;
		const toggle = provider.toggle;
		this.action.label = this.action.tooltip = enabled ? toggle.turnOff : toggle.turnOn;
		const icon = enabled ? toggle.icon : toggle.offIcon;
		if (this.action.icon?.id !== icon) this.action.icon = getRegisteredIcon(icon, slot.ownerDocument) ?? Lxicon.sparkle;
		if (this.visible !== visible) {
			this.visible = visible;
			this.titlebar.setHomeActions(visible ? [this.action] : []);
		}
		if (!visible || !enabled) this.drawing.clear();
		else {
			this.drawing.value ??= new MountedEffect(slot, card, provider);
			this.drawing.value.update(this.dark, this.reduced);
		}
	}
}

/** The host owns the mount point and routes bounded input to the active Mod. */
class MountedEffect extends Disposable {
	private readonly root: HTMLElement;
	private readonly effect: HomeEffectRenderer;
	private handles: readonly HomeEffectBounds[] = [];
	private captured?: number;
	private dark = false;
	private reduced = false;
	private outside = true;

	constructor(private readonly slot: HTMLElement, private readonly card: HTMLElement, provider: ModHomeEffect) {
		super();
		const doc = slot.ownerDocument;
		const win = doc.defaultView!;
		this.root = h(doc, 'div', { className: 'ash-mod-home-effect', attributes: { 'aria-hidden': 'true' } });
		const mount = agentHomeEffects.get(provider.key) ?? mountScene;
		slot.append(this.root);
		try {
			this.effect = mount(this.root, {
				attach: provider.attach.bind(provider),
				setHandles: handles => {
					this.handles = Array.isArray(handles) && handles.length <= 48 && handles.every(box => box
						&& [box.x, box.y, box.width, box.height].every(Number.isFinite)
						&& box.width > 0 && box.height > 0 && box.height <= 80) ? handles : [];
				},
			});
		} catch (error) {
			this.root.remove();
			throw error;
		}
		slot.classList.add('ash-has-home-effect');
		const resize = () => this.update(this.dark, this.reduced);
		this._register(addDisposableListener(doc, 'visibilitychange', resize));
		this._register(addDisposableListener(win, 'resize', resize));
		this._register(addDisposableListener(slot, 'scroll', resize, true));
		this._register(addDisposableListener(win, 'blur', () => this.leave()));
		for (const type of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture'] as const) {
			this._register(addDisposableListener(slot, type, event => this.pointer(event)));
		}
		this._register(toDisposable(() => {
			this.release();
			try { this.effect.dispose(); }
			finally {
				this.root.remove();
				slot.classList.remove('ash-has-home-effect');
			}
		}));
	}

	inputActivity(): void {
		this.effect.inputActivity?.();
	}

	update(dark: boolean, reduced: boolean): void {
		this.dark = dark;
		this.reduced = reduced;
		const doc = this.slot.ownerDocument;
		const { width, height, left, top } = this.root.getBoundingClientRect();
		const box = this.card.getBoundingClientRect();
		const visible = !!width && !!height && !doc.hidden;
		if (reduced || !visible) this.leave();
		this.effect.layout({
			width, height, composer: { x: box.left - left, y: box.top - top, width: box.width, height: box.height },
			pixelRatio: doc.defaultView!.devicePixelRatio, dark, reducedMotion: reduced, visible,
		});
	}

	private leave(): void {
		this.release();
		if (!this.outside) this.effect.pointer({ kind: 'leave', x: 0, y: 0 });
		this.outside = true;
	}

	private release(): void {
		const id = this.captured;
		this.captured = undefined;
		if (id !== undefined && this.slot.hasPointerCapture(id)) this.slot.releasePointerCapture(id);
		this.slot.classList.remove('ash-mod-grab', 'ash-mod-grabbing');
	}

	private pointer(event: PointerEvent): void {
		if (this.reduced || !event.isPrimary || this.captured !== undefined && this.captured !== event.pointerId) return;
		const bounds = this.root.getBoundingClientRect();
		const x = Math.round(event.clientX - bounds.left), y = Math.round(event.clientY - bounds.top);
		const drag = this.captured !== undefined;
		const target = drag ? this.slot.ownerDocument.elementFromPoint(event.clientX, event.clientY) : event.target;
		if (event.type === 'pointerleave' || event.type === 'pointercancel' || event.type === 'lostpointercapture'
			|| !isElement(target) || !this.slot.contains(target)
			|| target.closest('form, button, a, input, textarea, [role="button"], [contenteditable], [tabindex="0"]')) {
			this.leave();
			return;
		}
		let kind: HomeEffectPointer['kind'] = 'move';
		if (event.type === 'pointerup') {
			if (!drag) return;
			this.release();
			kind = 'up';
		} else if (!drag) {
			const hit = this.handles.some(box => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height);
			this.slot.classList.toggle('ash-mod-grab', hit);
			if (event.type === 'pointerdown') {
				if (!hit || event.button !== 0) return;
				event.preventDefault();
				this.captured = event.pointerId;
				this.slot.setPointerCapture(event.pointerId);
				this.slot.classList.add('ash-mod-grabbing');
				kind = 'down';
			}
		}
		this.outside = false;
		this.effect.pointer({ kind, x, y });
	}
}
