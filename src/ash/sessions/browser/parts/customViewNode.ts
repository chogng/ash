import { getActiveElement, h } from '../../../base/browser/dom.js';
import { observeElementSize } from '../../../base/browser/observer.js';
import { ButtonActionViewItem } from '../../../base/browser/ui/actionbar/actionViewItems.js';
import { DropdownMenuActionViewItem, type DropdownMenuActionViewItemOptions } from '../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { ScrollableElement } from '../../../base/browser/ui/scrollbar/scrollableElement.js';
import { defaultGenerator } from '../../../base/common/idGenerator.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { autorun } from '../../../base/common/observable.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../platform/actions/browser/toolbar.js';
import { SubmenuItemAction } from '../../../platform/actions/common/actions.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { AGENTS_CENTERED_CONTENT_MAX_WIDTH } from '../../../workbench/contrib/sessions/common/layoutConstants.js';
import type { AbstractCustomView, ICustomViewPageDescriptor } from '../../../workbench/contrib/sessions/browser/customView.js';

export const catalogDropdownOptions = { compactIndicator: true, menuWidth: 'content', gap: 8 } as const satisfies DropdownMenuActionViewItemOptions;

/** Embedded views render into the whole page. The grid supplies the header and scroll area for content views. */
export class CustomViewNode extends Disposable {
	private readonly element: HTMLElement;
	private readonly scrolling: ScrollableElement;
	private readonly view: AbstractCustomView;

	constructor(
		container: HTMLElement,
		descriptor: ICustomViewPageDescriptor,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextMenuService contextMenus: IContextMenuService,
	) {
		super();
		const document = container.ownerDocument;
		const fill = descriptor.layout === 'fill';
		const actionOptions = descriptor.actions;
		const iconOnly = actionOptions?.style === 'toolbar';

		this.view = this._register(instantiation.createInstance(descriptor.ctor));
		this.element = h(document, 'section', {
			className: 'ash-custom-view-page',
			attributes: { 'data-custom-view-id': descriptor.id },
		});
		this._register(toDisposable(() => this.element.remove()));
		const titleId = defaultGenerator.nextId();
		this.element.setAttribute('aria-labelledby', titleId);
		const catalog = descriptor.layout === 'catalog';
		const title = h(document, 'h1', { properties: { id: titleId } });
		const description = h(document, 'p');
		const header = h(document, 'header', {}, title);
		const toolbar = h(document, 'div', { className: catalog ? 'ash-catalog-toolbar' : 'ash-custom-view-actions' });
		const content = h(document, 'div');
		if (catalog) {
			title.className = 'ash-sessions-page-title';
			header.className = 'ash-catalog-header';
			header.append(toolbar, description);
			content.className = 'ash-catalog-column ash-catalog-content';
			if (descriptor.scrollHeader) content.append(header);
			else header.classList.add('ash-catalog-content');
		} else {
			header.className = 'ash-custom-view-header';
			header.append(description, toolbar);
			content.className = 'ash-custom-view-body';
			const maxWidth = fill ? 'none' : `${this.view.maxWidth ?? AGENTS_CENTERED_CONTENT_MAX_WIDTH}px`;
			header.style.maxWidth = content.style.maxWidth = maxWidth;
		}
		header.classList.toggle('has-toolbar', iconOnly);
		if (!header.parentElement) this.element.append(header);
		this.scrolling = this._register(new ScrollableElement(this.element, { direction: 'vertical', tabIndex: -1 }));
		this.scrolling.element.classList.toggle('ash-catalog-scroll', catalog);
		this.scrolling.contentElement.classList.toggle('ash-custom-view-fill', fill);
		this.scrolling.append(content);

		this._register(autorun(reader => {
			title.textContent = this.view.title.read(reader);
			description.textContent = this.view.description.read(reader) ?? '';
			description.hidden = !description.textContent;
		}));

		if (actionOptions) {
			this._register(instantiation.createInstance(MenuWorkbenchToolBar, toolbar, actionOptions.menuId, {
				toolbarOptions: { primaryGroup: () => true },
				actionViewItemProvider: (action, options) => {
					const buttonPresentation = action.id === actionOptions.primaryActionId ? 'primary' : 'secondary';
					const styles = { ...options, buttonStyles: defaultButtonStyles, buttonPresentation, iconOnly } as const;
					return action instanceof SubmenuItemAction
						? new DropdownMenuActionViewItem(action, action.actions, contextMenus, { ...styles, ...catalogDropdownOptions })
						: new ButtonActionViewItem(action, styles);
				},
			} satisfies IMenuWorkbenchToolBarOptions));
		}

		container.append(this.element);
		try {
			this.view.render(content, {
				root: this.element, toolbar,
				scroll: this.scrolling.element, viewport: this.scrolling.scrollableElement,
			});
		} catch (error) {
			this.dispose();
			throw error;
		}
		// Header changes can resize the body without changing the Grid allocation.
		this._register(observeElementSize(this.scrolling.scrollableElement, size => {
			this.view.layout(this.element.clientWidth, size.height);
		}));
	}

	focus(): void {
		this.view.focus();
		if (!this.element.contains(getActiveElement(this.element.ownerDocument))) {
			this.scrolling.element.focus({ preventScroll: true });
		}
	}
}
