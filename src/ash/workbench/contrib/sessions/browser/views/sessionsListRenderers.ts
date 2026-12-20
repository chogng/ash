import '../../../../../base/browser/ui/edgeFade.css';
import { addDisposableListener, getWindow, h } from '../../../../../base/browser/dom.js';
import { observeResize } from '../../../../../base/browser/observer.js';
import { AbstractDisposable, Disposable, type IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';

export const collapseRenderers = new WeakMap<HTMLElement, {
	readonly rowClassName?: string;
	renderCollapse(collapsed: boolean, collapsible: boolean): void;
}>();

export class SessionListTitle extends AbstractDisposable {
	readonly element: HTMLSpanElement;
	private readonly text: HTMLSpanElement;
	private readonly viewport: HTMLSpanElement | undefined;
	private resize: IDisposable | undefined;

	constructor(document: Document, className: string, behavior: 'static' | 'fade') {
		super();
		this.element = h(document, 'span', { className });
		this.text = this.element;
		if (behavior === 'fade') {
			this.viewport = h(document, 'span', { className: 'ash-sessions-list-title-viewport ash-fade-horizontal' });
			this.text = h(document, 'span');
			this.viewport.append(this.text);
			this.element.append(this.viewport);
		}
	}

	observeActions(actions: HTMLElement): void {
		const viewport = this.viewport!;
		this.resize = observeResize([viewport, actions], () => {
			const toolbar = actions.getBoundingClientRect();
			if (toolbar.width > 0) {
				const title = this.element.getBoundingClientRect();
				const rtl = getWindow(actions).getComputedStyle(actions).direction === 'rtl';
				const overlap = rtl ? toolbar.right - title.left : title.right - toolbar.left;
				this.element.style.setProperty('--sessions-row-actions-space', `max(0px, ${overlap}px + var(--ash-spacing-size40))`);
			} else {
				this.element.style.removeProperty('--sessions-row-actions-space');
			}
			this.updateTitleOverflow(viewport);
		});
	}

	get title(): string {
		return this.text.textContent ?? '';
	}

	setTitle(title: string): void {
		if (this.title === title) {
			return;
		}
		this.text.textContent = title;
		if (this.viewport?.isConnected) {
			this.updateTitleOverflow(this.viewport);
		}
	}

	private updateTitleOverflow(viewport: HTMLElement): void {
		const width = viewport.getBoundingClientRect().width;
		const overflow = this.text.getBoundingClientRect().width - width;
		const hasOverflow = width > 0 && overflow > 0;
		viewport.classList.toggle('ash-sessions-list-title-overflows', hasOverflow);
		if (hasOverflow) {
			viewport.style.setProperty('--sessions-row-title-distance', `${overflow}px`);
			viewport.style.setProperty('--sessions-row-title-duration', `${Math.max(650, overflow * 32)}ms`);
		}
	}

	protected override disposeCore(): void {
		this.resize?.dispose();
	}
}

export class SessionListRowRenderer extends Disposable {
	readonly element: HTMLElement;
	readonly button: HTMLButtonElement;
	private readonly label: SessionListTitle;
	private fullTitle = '';

	constructor(document: Document, leading?: HTMLElement) {
		super();
		this.element = h(document, 'div', { className: 'ash-sessions-list-row' });
		this.button = h(document, 'button', { className: 'ash-sessions-list-item', attributes: { type: 'button' } });
		this.label = this._register(new SessionListTitle(document, 'ash-sessions-list-label', 'fade'));
		this.button.append(this.label.element);
		if (leading) {
			this.element.classList.add('has-leading-icon');
			this.element.append(leading);
		}
		this.element.append(this.button);
		// The tree owns navigation between rows. Embedded controls own activation within a row.
		this._register(addDisposableListener(this.element, 'click', event => event.stopPropagation()));
		this._register(addDisposableListener(this.element, 'keydown', event => {
			if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
		}));
		this._register(toDisposable(() => this.element.remove()));
	}

	get title(): string {
		return this.fullTitle;
	}

	setTitle(title: string, label: string): void {
		this.fullTitle = title;
		this.label.setTitle(label);
	}

	observeActions(actions: HTMLElement): void {
		this.label.observeActions(actions);
	}

	setCollapseRenderer(renderCollapse: (collapsed: boolean, collapsible: boolean) => void): void {
		collapseRenderers.set(this.element, { renderCollapse });
	}
}
