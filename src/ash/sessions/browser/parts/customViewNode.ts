import { createCatalogDropdown, createCatalogPage } from '../ui/catalogPage.js';
import { getActiveElement, h } from '../../../base/browser/dom.js';
import { observeElementSize } from '../../../base/browser/observer.js';
import { Button } from '../../../base/browser/ui/button/button.js';
import { ScrollableElement } from '../../../base/browser/ui/scrollbar/scrollableElement.js';
import { defaultGenerator } from '../../../base/common/idGenerator.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { autorun } from '../../../base/common/observable.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { IMenuService, SubmenuItemAction } from '../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../platform/theme/browser/defaultStyles.js';
import type { AbstractCustomView, ICustomViewPageDescriptor } from '../../../workbench/contrib/sessions/browser/customView.js';

/** Embedded views render into the whole page. Other views share a fixed header and scrolling body. */
export class CustomViewNode extends Disposable {
	private readonly element: HTMLElement;
	private readonly scrolling?: ScrollableElement;
	private readonly view: AbstractCustomView;

	constructor(
		container: HTMLElement,
		descriptor: ICustomViewPageDescriptor,
		@IInstantiationService instantiation: IInstantiationService,
		@IMenuService menus: IMenuService,
		@IContextMenuService contextMenus: IContextMenuService,
		@IContextKeyService contexts: IContextKeyService,
		@INotificationService notifications: INotificationService,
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
		if (descriptor.layout === 'embedded') {
			this._register(autorun(reader => this.element.setAttribute('aria-label', this.view.title.read(reader))));
			this.mount(container, this.element);
			return;
		}
		const titleId = defaultGenerator.nextId();
		this.element.setAttribute('aria-labelledby', titleId);
		const catalog = descriptor.layout === 'catalog' ? createCatalogPage(this.element, '', 'fixed') : undefined;
		const title = catalog?.title ?? h(document, 'h1');
		title.id = titleId;
		const description = h(document, 'p');
		const actions = h(document, 'div', { className: 'ash-custom-view-actions' });
		const header = catalog?.header ?? h(document, 'header', { className: 'ash-custom-view-header' }, title);
		if (catalog) {
			if (actionOptions) catalog.toolbar.append(actions);
			header.append(description);
		} else {
			header.append(description, actions);
			this.element.append(header);
		}
		header.classList.toggle('has-toolbar', iconOnly);

		this.scrolling = this._register(catalog?.scroll ?? new ScrollableElement(this.element, { direction: 'vertical', tabIndex: -1 }));
		this.scrolling.contentElement.classList.toggle('ash-custom-view-fill', fill);
		const content = h(document, 'div');
		if (!catalog) {
			content.className = 'ash-custom-view-body';
			const maxWidth = fill ? 'none' : `${this.view.maxWidth ?? 960}px`;
			header.style.maxWidth = maxWidth;
			content.style.maxWidth = maxWidth;
		}
		(catalog?.column ?? this.scrolling.contentElement).append(content);

		this._register(autorun(reader => {
			title.textContent = this.view.title.read(reader);
			description.textContent = this.view.description.read(reader) ?? '';
			description.hidden = !description.textContent;
		}));

		if (actionOptions) {
			const menu = this._register(menus.createMenu(actionOptions.menuId, contexts));
			const buttons = this._register(new MutableDisposable<DisposableStore>());
			const update = (): void => {
				const lifetime = new DisposableStore();
				buttons.value = lifetime;
				actions.replaceChildren();
				for (const [, group] of menu.getActions()) {
					for (const action of group) {
						const presentation = action.id === actionOptions.primaryActionId ? 'primary' : 'secondary';
						if (action instanceof SubmenuItemAction) {
							const slot = h(document, 'div');
							slot.dataset.actionId = action.id;
							actions.append(slot);
							const trigger = { ...action, enabled: action.actions.some(child => child.enabled), run: () => action.run() };
							const dropdown = lifetime.add(createCatalogDropdown(trigger, action.actions, contextMenus, {
								buttonStyles: defaultButtonStyles, buttonPresentation: presentation, iconOnly,
							}));
							dropdown.render(slot);
							continue;
						}
						const button = lifetime.add(new Button(actions, {
							...defaultButtonStyles,
							label: action.label,
							icon: action.icon,
							iconOnly,
							presentation,
							enabled: action.enabled,
							onClick: () => {
								void Promise.resolve(action.run()).catch(error => notifications.error(String(error)));
							},
						}));
						button.element.dataset.actionId = action.id;
					}
				}
			};
			this._register(menu.onDidChange(update));
			update();
		}

		this.mount(container, content, catalog?.toolbar);
	}

	private mount(container: HTMLElement, content: HTMLElement, catalogToolbar?: HTMLElement): void {
		container.append(this.element);
		try {
			this.view.render(content, catalogToolbar);
		} catch (error) {
			this.dispose();
			throw error;
		}
		// Header changes can resize the body without changing the Grid allocation.
		this._register(observeElementSize(this.scrolling?.scrollableElement ?? this.element, size => {
			this.view.layout(content.clientWidth, size.height);
		}));
	}

	focus(): void {
		this.view.focus();
		if (!this.element.contains(getActiveElement(this.element.ownerDocument))) {
			this.scrolling?.element.focus({ preventScroll: true });
		}
	}
}
