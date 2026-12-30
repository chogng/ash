import './media/composerBand.css';
import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { defaultDialogStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ChatPillsWidget } from '../../../../workbench/browser/chatPills.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import type { ModBandView, ModPlacement } from '../../../../workbench/services/extensions/browser/modSurface.js';

interface BandOptions {
	readonly className?: string;
	readonly command?: string;
	readonly title: string;
	readonly close: () => void;
}

/** One host-owned nonmodal surface, anchored to the composer in the active pane. */
export class ComposerBand extends Disposable {
	readonly content: HTMLElement;
	readonly toolbar: HTMLElement;
	private readonly dialog: Dialog;
	private readonly title: HTMLElement;
	protected closeButton?: Button;

	constructor(parent: HTMLElement, private readonly options: BandOptions) {
		super();
		const doc = parent.ownerDocument;
		const content = this.content = h(doc, 'div', { className: 'ash-composer-band-content' });
		this.dialog = this._register(new Dialog(parent, options.title, [], createWorkbenchDialogOptions({
			extraClasses: options.className ? ['ash-composer-band', options.className] : ['ash-composer-band'],
			layout: 'form', modal: false, closeOnBackdropClick: true, disableDefaultAction: true, disableCloseButton: true,
			dialogStyles: {
				...defaultDialogStyles,
				dialogBackground: 'var(--ash-sessions-raisedBackground)',
				dialogBorder: 'var(--ash-sessions-raisedBorder)',
			},
			renderBody: body => body.append(content),
		}, undefined)));
		const toolbar = this.toolbar = h(doc, 'div', { className: 'ash-composer-band-toolbar' });
		if (options.command) {
			const badge = h(doc, 'code');
			badge.textContent = '/' + options.command;
			toolbar.append(badge);
		}
		const title = this.title = h(doc, 'span', { className: 'ash-composer-band-title' });
		title.textContent = options.title;
		toolbar.append(title);
		content.append(toolbar);
	}

	protected setTitle(title: string): void {
		this.title.textContent = title;
		this.dialog.updateMessage(title);
	}

	show(): void {
		const { toolbar, options } = this;
		this.closeButton = this._register(new Button(toolbar, { label: localize('sessions.scene.cancel', 'Cancel'), icon: Lxicon.closeLarge, iconOnly: true, presentation: 'quiet', onClick: options.close }));
		void this.dialog.show().then(() => { if (!this.isDisposed) options.close(); });
	}
}

type ModAction = ModBandView['actions'][number];

/** Both kinds of band reconcile buttons by action ID, including reorders and removals. */
export function modActions(container: HTMLElement, placement: ModPlacement, onRemoveFocused: () => void): ChatPillsWidget<ModAction> {
	return new ChatPillsWidget<ModAction>(container, {
		getId: action => action.id, onRemoveFocused,
		create: action => {
			const button = new Button(container, {
				label: action.label, presentation: 'secondary', size: 'small',
				onClick: async () => {
					button.busy = true;
					try { await placement.action(action.id); }
					finally { button.busy = false; }
				},
			});
			return Object.assign(button, { update: (next: ModAction) => { button.label = next.label; } });
		},
	});
}

export class ModBand extends ComposerBand {
	private readonly message: HTMLElement;
	private readonly actions: ChatPillsWidget<ModAction>;

	constructor(parent: HTMLElement, placement: ModPlacement, close: () => void) {
		const { view, command } = placement;
		if (view.kind !== 'band') throw new TypeError('Expected a Mod band');
		super(parent, { command, title: view.title, close });
		const doc = parent.ownerDocument;
		this.message = h(doc, 'div', { className: 'ash-mod-band-text' });
		const actions = h(doc, 'div', { className: 'ash-mod-band-actions' });
		this.content.append(this.message, actions);
		this.actions = this._register(modActions(actions, placement, () => this.closeButton?.focus()));
		this.update(view);
		this.show();
		actions.querySelector('button')?.focus();
	}

	update(view: ModBandView): void {
		this.setTitle(view.title);
		this.message.textContent = view.text ?? '';
		this.actions.update(view.actions);
	}
}
