import type { HomeEffectLayout } from '@ash/sdk';
import { agentHomeEffects } from '../../../../../../../.build/builtin/agentHomeEffects.js';
import { mountScene } from '../../../../../../../sdk/builtin-mod/homeEffect.js';
import './media/homeEffect.css';
import { observeMutations, observeResize } from '../../../../../base/browser/observer.js';
import { getRegisteredIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { Action } from '../../../../../base/common/actions.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import type { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { StorageScope, StorageTarget, IStorageService } from '../../../../../platform/storage/common/storage.js';
import type { ModHomeEffect } from '../../../../../workbench/services/extensions/browser/modSurface.js';
import type { TitlebarPart } from '../../../../browser/parts/titlebarPart.js';
import { ModAnimationHost } from '../animation/modAnimationHost.js';

/** The action belongs to the window, never to a menu or the command service. */
export class HomeEffect extends Disposable {
	static preferenceKey(provider: ModHomeEffect): string { return 'sessions.homeEffect.' + provider.key; }

	private readonly drawing = this._register(new MutableDisposable<ModAnimationHost<HomeEffectLayout>>());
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
		editor: ICodeEditor | undefined,
		@IStorageService private readonly storage: IStorageService,
		@INotificationService notifications: INotificationService,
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
				if (now < nextHint || !this.drawing.value || !editor.hasTextFocus()) return;
				nextHint = now + 200;
				this.drawing.value.inputActivity();
			}));
		}
		// Submission changes the retained composer before a draft gets its permanent identity.
		this._register(observeMutations(card.parentElement!, () => this.refresh(), { attributes: true, attributeFilter: ['class', 'hidden'] }));
		this._register(observeResize([slot, card, card.parentElement!], () => this.refresh()));
		this._register(toDisposable(() => {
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
			this.drawing.value ??= new ModAnimationHost<HomeEffectLayout>(slot, {
				className: 'ash-mod-home-effect',
				slotClassName: 'ash-has-home-effect',
				mount: agentHomeEffects.get(provider.key) ?? mountScene,
				attach: provider.attach.bind(provider),
				getLayout(layout, bounds) {
					const box = card.getBoundingClientRect();
					return { ...layout, composer: { x: box.left - bounds.left, y: box.top - bounds.top, width: box.width, height: box.height } };
				},
			});
			this.drawing.value.update(this.dark, this.reduced);
		}
	}
}
