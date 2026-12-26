import './media/viewTitleBadge.css';
import { h } from '../../../../base/browser/dom.js';
import { getHoverDelegate, type IManagedHover } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IActivityService, type IViewTitleBadge } from '../../../services/activity/common/activity.js';

/** The same title annotation follows a pane into a merged container header. */
export class ViewTitleBadgeWidget extends Disposable {
	readonly element: HTMLSpanElement;
	private readonly pill: HTMLSpanElement;
	private readonly hover = this._register(new MutableDisposable<IManagedHover>());
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private current: IViewTitleBadge | undefined;
	get badge(): IViewTitleBadge | undefined { return this.current; }

	constructor(document: Document, private viewId: string | undefined, @IActivityService private readonly activity: IActivityService) {
		super();
		this.pill = h(document, 'span', { className: 'ash-view-title-badge' });
		this.element = h(document, 'span', {
			className: 'ash-view-title-badge-container',
			attributes: { 'aria-hidden': 'true' },
			properties: { hidden: true },
		}, this.pill);
		this._register(toDisposable(() => this.element.remove()));
		this._register(activity.onDidChangeViewTitleBadge(id => {
			if (id === this.viewId) this.update();
		}));
		this.update();
	}

	setViewId(viewId: string | undefined): void {
		if (this.viewId === viewId) return;
		this.viewId = viewId;
		this.update();
	}

	updateAriaLabel(target: HTMLElement, title: string): void {
		if (this.current) target.setAttribute('aria-label', localize('views.titleWithBadge', '{0}, {1}', title, this.current.ariaLabel));
		else target.removeAttribute('aria-label');
	}

	private update(): void {
		const badge = this.viewId ? this.activity.getViewTitleBadge(this.viewId) : undefined;
		if (this.current === badge) return;
		this.current = badge;
		this.element.hidden = !badge;
		this.pill.replaceChildren();
		if (badge) {
			appendIcon(badge.icon, this.pill);
			const label = h(this.element.ownerDocument, 'span', { className: 'ash-view-title-badge-label' });
			label.textContent = badge.label;
			this.pill.append(label);
			if (this.hover.value) this.hover.value.update(badge.tooltip);
			else this.hover.value = getHoverDelegate().setupHover({ target: this.pill, content: badge.tooltip });
		} else this.hover.clear();
		this.changed.fire();
	}
}
