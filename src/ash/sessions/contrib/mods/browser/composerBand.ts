import './media/sceneGallery.css';
import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import type { ModPlacement } from '../../../../workbench/services/extensions/browser/modSurface.js';

interface BandOptions {
	readonly command: string;
	readonly title: string;
	readonly anchor?: HTMLElement;
	readonly close: () => void;
}

/** One host-owned nonmodal surface, anchored to the composer in the active pane. */
export class ComposerBand extends Disposable {
	readonly content: HTMLElement;
	readonly toolbar: HTMLElement;
	private readonly dialog: Dialog;

	constructor(parent: HTMLElement, private readonly options: BandOptions) {
		super();
		const doc = parent.ownerDocument;
		const content = this.content = h(doc, 'div', { className: 'ash-scene-gallery-content' });
		const anchor = options.anchor;
		if (anchor) {
			anchor.classList.add('ash-scene-gallery-anchor');
			this._register(toDisposable(() => anchor.classList.remove('ash-scene-gallery-anchor')));
		}
		this.dialog = this._register(new Dialog(parent, options.title, [], createWorkbenchDialogOptions({
			extraClasses: ['ash-scene-gallery'], layout: 'form', modal: false, closeOnBackdropClick: true, disableDefaultAction: true, disableCloseButton: true,
			renderBody: body => body.append(content),
		}, undefined)));
		const toolbar = this.toolbar = h(doc, 'div', { className: 'ash-scene-gallery-toolbar' });
		const badge = h(doc, 'code');
		badge.textContent = '/' + options.command;
		const title = h(doc, 'span', { className: 'ash-scene-gallery-title' });
		title.textContent = options.title;
		toolbar.append(badge, title);
		content.append(toolbar);
	}

	addAction(parent: HTMLElement, label: string, onClick: () => void): void {
		this._register(new Button(parent, { label, onClick, presentation: 'secondary', size: 'small' }));
	}

	show(): void {
		const { toolbar, options } = this;
		this._register(new Button(toolbar, { label: localize('sessions.scene.cancel', 'Cancel'), icon: Lxicon.closeLarge, iconOnly: true, presentation: 'quiet', size: 'small', onClick: options.close }));
		void this.dialog.show().then(() => { if (!this.isDisposed) options.close(); });
	}
}

export function showModBand(parent: HTMLElement, anchor: HTMLElement | undefined, placement: ModPlacement, close: () => void): ComposerBand {
	const { view, command } = placement;
	if (view.kind !== 'band') throw new TypeError('Expected a Mod band');
	const band = new ComposerBand(parent, { anchor, command, title: view.title, close });
	const doc = parent.ownerDocument;
	if (view.text) {
		const message = h(doc, 'div', { className: 'ash-mod-band-text' });
		message.textContent = view.text;
		band.content.append(message);
	}
	const actions = h(doc, 'div', { className: 'ash-mod-band-actions' });
	band.content.append(actions);
	for (const action of view.actions) {
		band.addAction(actions, action.label, () => placement.action(action.id));
	}
	band.show();
	actions.querySelector('button')?.focus();
	return band;
}
