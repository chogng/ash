import './helpIcon.css';
import { Disposable, toDisposable } from '../../../common/lifecycle.js';
import { Lxicon } from '../../../common/lxicons.js';
import { generateUuid } from '../../../common/uuid.js';
import { h } from '../../dom.js';
import { getHoverDelegate } from '../hover/hoverDelegate.js';
import { Button } from './button.js';

/** Inline help for a field or group of related fields. */
export class HelpIcon extends Disposable {
	/** Related fields can reference the same explanation through aria-describedby. */
	readonly descriptionId = generateUuid();

	constructor(container: HTMLElement, label: string, content: string) {
		super();
		const document = container.ownerDocument;
		const hint = h(document, 'span', { attributes: { id: this.descriptionId }, properties: { hidden: true } }, content);
		container.append(hint);
		this._register(toDisposable(() => hint.remove()));

		const button = this._register(new Button(container, {
			label, icon: Lxicon.question, iconOnly: true, presentation: 'quiet',
			onClick: () => hover.show(),
		}));
		button.element.classList.add('ash-help-icon');
		button.element.setAttribute('aria-describedby', hint.id);
		const hover = this._register(getHoverDelegate().setupHover({
			target: button.element,
			appearance: { compact: true },
			content: h(document, 'span', { className: 'ash-help-icon-hint' }, content),
		}));
	}
}
