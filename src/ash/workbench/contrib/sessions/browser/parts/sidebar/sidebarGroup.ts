import { h } from '../../../../../../base/browser/dom.js';
import { appendIcon } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../../../base/common/lxicons.js';
import './media/sidebarGroup.css';

/** The retained title row for a sidebar group. The host owns activation and expansion. */
export class SidebarGroup {
	readonly element: HTMLElement;
	readonly heading: HTMLElement;
	readonly button: HTMLButtonElement;
	readonly icon: HTMLSpanElement;

	constructor(document: Document, private readonly label: HTMLSpanElement, private readonly iconPosition: 'leading' | 'trailing', heading: 'h3' | 'div' = 'h3') {
		this.element = h(document, 'section', { className: 'ash-sidebar-group' });
		this.heading = h(document, heading, { className: 'ash-sidebar-group-heading' });
		this.button = h(document, 'button', { className: 'ash-sidebar-group-control' });
		this.button.type = 'button';
		this.icon = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
		if (iconPosition === 'trailing') {
			this.icon.classList.add('ash-sidebar-group-chevron');
			appendIcon(Lxicon.chevronRightCompact, this.icon).classList.add('ash-sidebar-group-chevron-collapsed');
			appendIcon(Lxicon.chevronDownCompact, this.icon).classList.add('ash-sidebar-group-chevron-expanded');
		}
		this.element.append(this.heading);
		this.setInteractive(true);
	}

	setInteractive(interactive: boolean): void {
		if (interactive) {
			if (this.button.parentElement === this.heading) return;
			this.button.append(...(this.iconPosition === 'leading' ? [this.icon, this.label] : [this.label, this.icon]));
			this.heading.replaceChildren(this.button);
		} else if (this.label.parentElement !== this.heading) {
			this.heading.replaceChildren(...(this.iconPosition === 'leading' ? [this.icon, this.label] : [this.label]));
		}
		this.heading.classList.toggle('ash-sidebar-group-control', !interactive);
	}
}
