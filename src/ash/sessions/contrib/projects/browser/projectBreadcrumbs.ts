import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { ButtonActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { IActionWidgetService } from '../../../../platform/actionWidget/browser/actionWidget.js';
import { ActionWidgetDropdown } from '../../../../platform/actionWidget/browser/actionWidgetDropdown.js';

export abstract class ProjectBreadcrumbsBase extends ButtonActionViewItem {
	constructor(action: IAction, options: ActionViewItemOptions, private readonly widgets: IActionWidgetService) {
		super(action, { ...options, iconOnly: false, buttonPresentation: 'quiet' });
	}

	protected renderTrail(container: HTMLElement, getActions: () => IAction[], focusMenu: () => void) {
		const document = container.ownerDocument;
		const trail = h(document, 'nav', {
			className: 'ash-projects-breadcrumbs',
			attributes: { 'aria-label': localize('projects.breadcrumbs', 'Project breadcrumbs') },
		});
		container.append(trail);
		super.render(trail);
		const switchLabel = localize('projects.switch', 'Switch project');
		const searchLabel = localize('projects.search', 'Search projects');
		const switcher = this._register(new ActionWidgetDropdown(trail, {
			label: '', ariaLabel: switchLabel,
			buttonOptions: { icon: Lxicon.chevronRightCompact, iconOnly: true, presentation: 'quiet', size: 'standard', title: switchLabel },
			actionProvider: { getActions },
			listOptions: {
				className: 'ash-project-switcher', presentation: 'details', menuIconPlacement: 'leading-with-trailing-check',
				showFilter: true, focusFilterOnOpen: true, ariaLabel: searchLabel, filterPlaceholder: searchLabel,
				minWidth: 256, maxWidth: 360,
				filterStatus: count => count ? localize('projects.matchCount', 'Projects ({0})', count) : localize('projects.noMatches', 'No matching projects.'),
			},
		}, this.widgets));
		switcher.element.classList.add('ash-titlebar-interactive-region');
		const current = h(document, 'span', { className: 'ash-titlebar-interactive-region', attributes: { 'aria-current': 'page' } });
		const menuHost = h(document, 'span', { className: 'ash-action-view-item icon ash-titlebar-interactive-region' });
		trail.append(current, menuHost);
		this._register(addDisposableListener(trail, 'keydown', event => {
			if (current.hidden || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			if (event.key === 'ArrowRight' && event.target === this.button.element && !switcher.element.disabled) {
				stopEvent(event);
				switcher.focus();
			} else if (event.target === switcher.element && event.key === 'ArrowRight' && !menuHost.hidden) {
				stopEvent(event);
				focusMenu();
			} else if (event.key === 'ArrowLeft' && menuHost.contains(document.activeElement)) {
				stopEvent(event);
				switcher.focus();
			} else if (event.target === switcher.element && event.key === 'ArrowLeft') {
				stopEvent(event);
				this.focus();
			}
		}));
		return { trail, current, menuHost, switcher };
	}
}
