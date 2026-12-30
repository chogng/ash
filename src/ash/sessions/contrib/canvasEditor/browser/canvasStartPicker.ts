import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, onDidChangeLanguage, type ILocalizedString } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import './canvasStartPicker.css';

/** The preview and label are one button. Keep its focus when the language changes. */
export class CanvasStartPicker<T extends { label: ILocalizedString; description?: string; }> extends Disposable {
	readonly element: HTMLElement;
	readonly choices: HTMLElement;
	private readonly cards;

	constructor(doc: Document, hint: ILocalizedString, presets: readonly T[], preview: (preset: T) => Element, choose: (preset: T) => void, heading?: ILocalizedString) {
		super();
		const title = h(doc, 'h2');
		const instruction = h(doc, 'p');
		this.choices = h(doc, 'div', { className: 'ash-canvas-start-choices', attributes: { role: 'group' } });
		this.element = h(doc, 'div', { className: 'ash-canvas-start' },
			h(doc, 'div', { className: 'ash-canvas-start-content' }, title, instruction, this.choices));
		this.cards = presets.map(preset => {
			const button = this._register(new Button(this.choices, {
				...defaultButtonStyles, presentation: 'secondary', label: preset.label.value, title: preset.description,
				onClick: () => { if (!this.element.hidden) { choose(preset); } },
			}));
			if (preset.description) { button.element.setAttribute('aria-description', preset.description); }
			const card = h(doc, 'span', { className: 'ash-canvas-start-preview', attributes: { 'aria-hidden': 'true' } });
			const add = appendIcon(Lxicon.addLarge, card);
			button.element.prepend(card);
			return { button, card, add, preset };
		});
		const update = () => {
			title.textContent = heading?.value ?? localize('sessions.design.emptyTitle', 'Nothing here yet');
			instruction.textContent = hint.value;
			this.choices.setAttribute('aria-label', hint.value);
			for (const { button, card, add, preset } of this.cards) {
				button.label = preset.label.value;
				card.replaceChildren(preview(preset), add);
			}
		};
		this._register(onDidChangeLanguage(update));
		update();
	}

	set enabled(enabled: boolean) {
		for (const { button } of this.cards) { button.enabled = enabled; }
	}

	focus(): void { this.cards[0]?.button.focus(); }

	protected override disposeCore(): void {
		super.disposeCore();
		this.element.remove();
	}
}
