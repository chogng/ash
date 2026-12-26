import './sessionLeadingIcon.css';
import { h } from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { ButtonActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { Action } from '../../../../../base/common/actions.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IconPicker } from '../../../../services/userDataProfile/browser/iconPicker.js';
import { SessionStatusIcon, type ISessionStatusIcon } from '../sessionStatusIcon.js';

/** Shared leading control. Hosts place it in their own row and supply the current icon and status. */
export class SessionLeadingIcon extends Disposable {
	readonly element: HTMLElement;
	private readonly graphic: HTMLElement;
	private readonly statusIcon: SessionStatusIcon;
	private readonly picker = this._register(new MutableDisposable<IconPicker>());
	private readonly action = this._register(new Action('sessions.changeRowIcon', '', '', true,
		() => this.navigation ? this.navigation.run?.() : this.onPick && this.pickIcon(this.onPick)));
	private readonly bar = this._register(new MutableDisposable<ActionBar>());
	private button: HTMLButtonElement | undefined;
	private title: string;
	private restingDescription?: string;
	private navigation: { readonly label: string; readonly run?: () => void; } | undefined;

	constructor(document: Document, title: string, private readonly onPick: ((icon: Icon | undefined) => void) | undefined,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this.title = title;
		this.graphic = h(document, 'span', { className: 'ash-session-leading-graphic', attributes: { 'aria-hidden': 'true' } });
		this.statusIcon = this._register(this.instantiation.createInstance(SessionStatusIcon, this.graphic));
		if (onPick) {
			appendIcon(Lxicon.edit, this.graphic).classList.add('ash-session-leading-edit-icon');
		}
		this.element = h(document, 'div', { className: 'ash-session-leading-icon' });
		this.element.append(this.graphic);
		this.updateButton();
	}

	private updateButton(): void {
		if (!this.navigation && !this.onPick) {
			if (this.button) {
				this.element.append(this.graphic);
				this.bar.clear();
				this.button = undefined;
			}
			return;
		}
		const label = this.navigation?.label ?? localize('sessionRow.changeIcon', 'Change icon for {0}', this.title);
		this.action.tooltip = this.restingDescription && !this.navigation ? `${this.restingDescription}\n${label}` : label;
		if (!this.button) {
			const graphic = this.graphic;
			const bar = this.bar.value = new ActionBar(this.element, {
				ariaLabel: label,
				actions: [this.action],
				actionViewItemProvider: action => new class extends ButtonActionViewItem {
					override render(container: HTMLElement): void {
						super.render(container);
						this.button.label = '';
						this.button.element.prepend(graphic);
					}
				}(action, { iconOnly: true }),
			});
			this.button = bar.domNode.querySelector('button')!;
		}
		this.bar.value?.setAriaLabel(label);
		this.button.setAttribute('aria-label', this.action.tooltip);
		if (this.navigation) this.button.removeAttribute('aria-haspopup');
		else this.button.setAttribute('aria-haspopup', 'dialog');
		this.button.setAttribute('aria-disabled', String(!!this.navigation && !this.navigation.run));
	}

	setTitle(title: string): void {
		if (this.title === title) return;
		this.title = title;
		this.updateButton();
	}

	setNavigationAction(label: string | undefined, run?: () => void): void {
		if (!label && !this.navigation) return;
		this.navigation = label ? { label, run } : undefined;
		this.updateButton();
	}

	setRestingIcon(icon: Icon | undefined, options?: { readonly source: 'artifact'; readonly description: string; }): void {
		this.statusIcon.setRestingIcon(icon, options?.source);
		const description = options?.description;
		if (this.restingDescription === description) return;
		this.restingDescription = description;
		this.updateButton();
	}

	setStatus(status: ISessionStatusIcon | undefined): void { this.statusIcon.setStatus(status); }

	closePicker(): void { this.picker.clear(); }

	private async pickIcon(onPick: (icon: Icon | undefined) => void): Promise<void> {
		const anchor = this.button;
		if (!anchor || this.picker.value) { return; }
		const picker = this.instantiation.createInstance(IconPicker);
		this.picker.value = picker;
		try {
			const icon = await picker.pickIcons(undefined, anchor);
			if (icon !== undefined && this.picker.value === picker && anchor.isConnected) {
				onPick(icon ?? undefined);
			}
		} finally {
			if (this.picker.value === picker) { this.picker.clear(); }
		}
	}
}
