import { ToolbarSearchActionViewItem } from '../../../../browser/ui/toolbarSearchActionViewItem.js';
import { SessionsSearchBox } from '../../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import { createCatalogPage } from '../../../../browser/ui/catalogPage.js';
import { textMenuProvider } from '../../../../../base/browser/contextmenu.js';
import { addDisposableListener, getActiveElement, h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { ButtonActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { getNLSLanguage, localize } from '../../../../../nls.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import type { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { SubmenuEntryActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../../platform/actions/browser/toolbar.js';
import { SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import type { IContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import type { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { bindProjectMenuContext, ProjectCatalogCanCreateContext, ProjectCatalogCommands, type ProjectCatalogTarget, ProjectSortContext, type SidebarProjectMenuTarget } from '../../../../../workbench/contrib/sessions/browser/projects/projectsActions.js';
import type { ProjectSortOrder } from '../../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import '../media/projectsList.css';

const restoreButtonSelector = 'button[data-project-control^="restore:"]:not(:disabled)';

export interface ProjectCardOptions {
	readonly key: string;
	readonly title: string;
	readonly timestamp?: number;
	readonly icon: Icon;
	readonly color?: string;
	readonly details?: readonly string[];
	readonly pinned: boolean;
	readonly busy?: boolean;
	open(): void;
	togglePinned(): void | Promise<void>;
	actions(restore: () => boolean): Omit<SidebarProjectMenuTarget['actions'], 'pin' | 'unpin'>;
}

export class CreateProjectActionViewItem extends ButtonActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		this.button.element.setAttribute('aria-haspopup', 'dialog');
	}
}

/** Shared layout and keyboard navigation for project catalogs. Each page owns its data and actions. */
export class ProjectCatalog extends Disposable {
	readonly element: HTMLElement;
	protected readonly content = this._register(new DisposableStore());
	protected readonly body: HTMLElement;
	protected readonly feedback: HTMLElement;
	protected readonly toolbar: HTMLElement;
	private readonly empty: HTMLElement;
	private readonly cardDetails = new Map<string, { open: HTMLElement; metadata: HTMLElement; labels: HTMLElement[]; }>();
	protected readonly canCreate: IContextKey<boolean>;
	protected readonly context: IContextKeyService;
	protected readonly sortOrder: IContextKey<ProjectSortOrder>;
	protected createItem!: CreateProjectActionViewItem;
	protected readonly query = observableValue(this, '');
	private readonly date = new Intl.DateTimeFormat(getNLSLanguage(), { month: 'short', day: 'numeric' });

	constructor(
		parent: HTMLElement,
		private readonly instantiation: IInstantiationService,
		private readonly menus: IContextMenuService,
		context: IContextKeyService,
		actions: Pick<ProjectCatalogTarget, 'create' | 'sort'> & { emptyDescription: string; },
	) {
		super();
		const document = parent.ownerDocument;
		const title = localize('projects.title', 'Projects');
		const root = this.element = h(document, 'nav', { className: 'ash-projects-view', attributes: { 'aria-label': title } });
		this.body = h(document, 'div', { className: 'ash-projects-view-list', properties: { tabIndex: -1 } });
		const feedback = this.feedback = h(document, 'div', { className: 'ash-projects-list-feedback' });
		this.body.append(feedback);
		const page = createCatalogPage(root, title, 'fixed');
		this._register(page.scroll);
		this.toolbar = page.toolbar;
		parent.append(root);
		this.context = this._register(context.createScoped(root));
		this.canCreate = ProjectCatalogCanCreateContext.bindTo(this.context);
		this.sortOrder = ProjectSortContext.bindTo(this.context);
		const field = this._register(new SessionsSearchBox(page.toolbar, localize('projects.search', 'Search projects'), { variant: 'expandable' }));
		let search: ToolbarSearchActionViewItem;
		const target: ProjectCatalogTarget = {
			search: () => { search.setExpanded(true); search.focus(); },
			sort: actions.sort,
			create: actions.create,
		};
		const toolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, page.toolbar, Menus.ProjectCatalogToolbar, {
			ariaLabel: localize('projects.toolbar', 'Project actions'),
			contextKeyService: this.context,
			tabNavigation: 'each-action',
			menuOptions: { arg: target },
			actionViewItemProvider: (action, options) => {
				if (action.id === ProjectCatalogCommands.search) {
					return search = new ToolbarSearchActionViewItem(action, { ...options, iconOnly: true }, field, localize('customize.closeSearch', 'Close search'));
				}
				if (action instanceof SubmenuItemAction && action.item.submenu === Menus.ProjectSort) {
					return new SubmenuEntryActionViewItem(action, {
						showContextMenu: delegate => menus.showContextMenu({
							...delegate, autoSelectFirstItem: true, menuTarget: { element: toolbar.element },
							getCheckedActionsRepresentation: () => 'radio',
						}),
					}, { ...options, iconOnly: true });
				}
				if (action.id === ProjectCatalogCommands.create) {
					return this.createItem = new CreateProjectActionViewItem(action, { ...options, buttonPresentation: 'primary' });
				}
				return undefined;
			},
		} satisfies IMenuWorkbenchToolBarOptions));
		toolbar.element.classList.add('ash-projects-list-actions');
		this._register(field.onDidChange(value => this.query.set(value.trim().toLocaleLowerCase(), undefined)));
		this._register(field.onKeyDown(event => {
			if (event.key !== 'Enter' || event.isComposing) return;
			event.preventDefault();
			event.stopPropagation();
			this.focus();
		}));
		this.empty = this.createEmptyState(document, actions.emptyDescription);
		page.column.append(this.body, this.empty);
		this._register(addDisposableListener(feedback, 'keydown', event => this.navigateProjects(event)));
	}

	private createEmptyState(document: Document, description: string): HTMLElement {
		return h(document, 'div', { className: 'ash-projects-empty' },
			h(document, 'div', { className: 'ash-projects-illustration', attributes: { 'aria-hidden': 'true' } },
				h(document, 'span'), h(document, 'span'), h(document, 'span'),
			),
			h(document, 'h2', {}, localize('projects.noProjects', 'No projects')),
			h(document, 'p', {}, description),
		);
	}

	protected renderContent(empty: boolean, render: () => void): void {
		const focused = this.focusedRow();
		this.content.clear();
		this.cardDetails.clear();
		this.feedback.replaceChildren();
		this.empty.hidden = !empty;
		this.body.hidden = empty;
		if (!empty) render();
		if (focused && !this.restoreRowFocus(focused)) this.focus();
	}

	protected renderCards<T>(matches: readonly T[], describe: (project: T) => ProjectCardOptions): void {
		const document = this.feedback.ownerDocument;
		if (!matches.length) {
			this.feedback.append(h(document, 'p', { attributes: { role: 'status' } }, localize('projects.noMatches', 'No matching projects.')));
			return;
		}
		const grid = h(document, 'ul', { className: 'ash-projects-grid' });
		for (const match of matches) grid.append(this.createCard(describe(match)));
		this.feedback.append(grid);
	}

	/** Keep focused cards and their menus mounted when only their status labels change. */
	protected updateCardDetails(key: string, values: readonly string[]): void {
		const details = this.cardDetails.get(key);
		if (!details) return;
		const { open, metadata, labels } = details;
		if (values.length === labels.length && values.every((value, index) => labels[index].textContent === value)) return;
		for (const label of labels.splice(values.length)) label.remove();
		values.forEach((value, index) => {
			if (!labels[index]) {
				const label = h(metadata.ownerDocument, 'span');
				metadata.append(label);
				labels.push(label);
			}
			labels[index].textContent = value;
		});
		open.setAttribute('aria-description', values.join(' · '));
	}

	private bindCardMenu(open: HTMLElement, show: (keyboard: boolean) => void): void {
		this.content.add(addDisposableListener(open, 'contextmenu', event => {
			event.preventDefault();
			show(false);
		}));
		this.content.add(addDisposableListener(open, 'keydown', event => {
			if (event.shiftKey && event.key === 'F10') {
				event.preventDefault();
				event.stopPropagation();
				show(true);
			}
		}));
	}

	private createCard(options: ProjectCardOptions): HTMLElement {
		const { key, title, timestamp, color, pinned } = options;
		const document = this.body.ownerDocument;
		const icon = h(document, 'span', { className: 'ash-project-card-icon' });
		appendIcon(options.icon, icon);
		if (color) icon.style.color = color;
		const text = h(document, 'span', { className: 'ash-project-card-text' }, h(document, 'span', { className: 'ash-project-card-name' }, title));
		const date = timestamp === undefined ? undefined : h(document, 'time', {
			attributes: { datetime: new Date(timestamp).toISOString() },
		}, this.date.format(timestamp));
		const open = h(document, 'button', {
			className: 'ash-project-card-open', attributes: {
				'aria-label': title, 'data-project-control': 'open:' + key,
			}
		}, icon, text);
		const card = h(document, 'li', { className: 'ash-project-card', attributes: { 'data-project-id': key } }, open);
		if (options.details) {
			const metadata = h(document, 'span', { className: 'ash-project-card-meta' });
			if (date) metadata.append(date);
			text.append(metadata);
			card.classList.add('with-details');
			this.cardDetails.set(key, { open, metadata, labels: [] });
			this.updateCardDetails(key, options.details);
		} else if (date) {
			text.append(date);
		}
		this.content.add(addDisposableListener(open, 'click', options.open));
		const context = this.content.add(this.context.createScoped(card));
		const target = (trigger: 'open' | 'more'): SidebarProjectMenuTarget => {
			const restore = () => this.restoreRowFocus(trigger + ':' + key);
			const toggle = async () => {
				await options.togglePinned();
				if (trigger === 'open') restore();
			};
			return {
				projectId: key,
				actions: { ...options.actions(restore), [pinned ? 'unpin' : 'pin']: toggle },
			};
		};
		const toolbarTarget = target('more');
		bindProjectMenuContext(context, toolbarTarget);
		const toolbar = this.content.add(this.instantiation.createInstance(MenuWorkbenchToolBar, card, Menus.ProjectItemToolbar, {
			ariaLabel: title,
			contextKeyService: context,
			menuOptions: { arg: toolbarTarget },
			contextMenuProvider: textMenuProvider(this.menus),
			moreActionsPlacement: { beforeActionId: pinned ? 'sessions.sidebarProject.unpin' : 'sessions.sidebarProject.pin' },
		}));
		toolbar.element.classList.add('ash-project-card-actions');
		toolbar.element.inert = !!options.busy;
		this.bindCardMenu(open, keyboard => {
			if (options.busy) return;
			this.menus.showContextMenu({
				menuId: Menus.ProjectCardContext, contextKeyService: context,
				menuActionOptions: { arg: target('open') }, iconPlacement: 'none',
				getAnchor: () => open, menuTarget: { element: card }, autoSelectFirstItem: keyboard,
			});
		});
		return card;
	}

	restoreProject(id: string | undefined): void {
		if (!id || !this.restoreRowFocus('open:' + id)) this.focus();
	}

	focus(): void {
		const first = this.feedback.querySelector<HTMLButtonElement>('.ash-project-card-open, ' + restoreButtonSelector);
		(first ?? this.createItem).focus();
	}

	private navigateProjects(event: KeyboardEvent): void {
		if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const rows = Array.from(this.feedback.querySelectorAll<HTMLButtonElement>('.ash-project-card-open, ' + restoreButtonSelector));
		const index = rows.indexOf(getActiveElement(this.feedback.ownerDocument) as HTMLButtonElement);
		if (index < 0) return;
		event.preventDefault();
		const columns = rows.length > 1 && rows[0].offsetTop === rows[1].offsetTop ? 2 : 1;
		const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' ? -columns : columns;
		const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : index + step;
		rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
	}

	protected focusedRow(): string | undefined {
		const focused = getActiveElement(this.body.ownerDocument);
		if (!isHTMLElement(focused) || !this.body.contains(focused)) return undefined;
		const card = focused.closest<HTMLElement>('.ash-project-card-actions')?.parentElement;
		if (card) return (focused.hasAttribute('aria-pressed') ? 'pin:' : 'more:') + card.dataset.projectId;
		return focused.dataset.projectControl;
	}

	protected restoreRowFocus(row: string | undefined): boolean {
		if (!row) return false;
		let replacement: HTMLButtonElement | null | undefined;
		if (row.startsWith('pin:') || row.startsWith('more:')) {
			const key = row.slice(row.indexOf(':') + 1);
			const card = Array.from(this.body.querySelectorAll<HTMLElement>('[data-project-id]')).find(node => node.dataset.projectId === key);
			replacement = card?.querySelector<HTMLButtonElement>(row.startsWith('pin:') ? 'button[aria-pressed]' : 'button[aria-haspopup="menu"]');
			if (replacement?.closest('[inert]')) return false;
		} else {
			replacement = Array.from(this.body.querySelectorAll<HTMLButtonElement>('[data-project-control]'))
				.find(node => node.dataset.projectControl === row && !node.disabled);
		}
		replacement?.focus({ preventScroll: true });
		return !!replacement;
	}
}
