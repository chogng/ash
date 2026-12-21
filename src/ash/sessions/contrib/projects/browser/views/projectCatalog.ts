import { ToolbarSearchActionViewItem } from '../../../../browser/ui/toolbarSearchActionViewItem.js';
import { SessionsSearchBox } from '../../../../browser/ui/sessionsSearchBox.js';
import { createCatalogPage } from '../../../../browser/ui/catalogPage.js';
import { addDisposableListener, getActiveElement, h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { DropdownMenu } from '../../../../../base/browser/ui/dropdown/dropdown.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { getNLSLanguage, localize } from '../../../../../nls.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import type { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { getFlatContextMenuActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import type { IMenuService } from '../../../../../platform/actions/common/actions.js';
import type { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { Menus } from '../../../../browser/menus.js';
import { ProjectSortContext } from '../projectsActions.js';
import type { ProjectSortOrder } from '../projectsViewService.js';
import '../media/projectsList.css';

const restoreButtonSelector = 'button[data-project-control^="restore:"]:not(:disabled)';

/** Shared layout and keyboard navigation for project catalogs. Each page owns its data and actions. */
export class ProjectCatalog extends Disposable {
	readonly element: HTMLElement;
	protected readonly content = this._register(new DisposableStore());
	protected readonly body: HTMLElement;
	protected readonly feedback: HTMLElement;
	protected readonly toolbar: HTMLElement;
	protected readonly empty: HTMLElement;
	protected readonly create: Button;
	protected readonly query = observableValue(this, '');
	private readonly date = new Intl.DateTimeFormat(getNLSLanguage(), { month: 'short', day: 'numeric' });

	constructor(parent: HTMLElement, menus: IContextMenuService, menuService: IMenuService, context: IContextKeyService, actions: {
		emptyDescription: string;
		create(): void;
		sortOrder(): ProjectSortOrder;
		sort(order: ProjectSortOrder): void;
	}) {
		super();
		const document = parent.ownerDocument;
		const title = localize('projects.title', 'Projects');
		const root = this.element = h(document, 'nav', { className: 'ash-projects-view', attributes: { 'aria-label': title } });
		this.body = h(document, 'div', { className: 'ash-projects-view-list', properties: { tabIndex: -1 } });
		const feedback = this.feedback = h(document, 'div', { className: 'ash-projects-list-feedback' });
		this.body.append(feedback);
		const toolbar = this.toolbar = h(document, 'div', {
			className: 'ash-projects-list-actions', attributes: {
				role: 'toolbar', 'aria-label': localize('projects.toolbar', 'Project actions'),
			}
		});
		const searchLabel = localize('projects.search', 'Search projects');
		const searchSlot = h(document, 'div');
		toolbar.append(searchSlot);
		const field = this._register(new SessionsSearchBox(searchSlot, searchLabel, { variant: 'expandable' }));
		const search = this._register(new ToolbarSearchActionViewItem({
			id: 'projects.search', label: searchLabel, tooltip: searchLabel, enabled: true, icon: Lxicon.search,
			run: () => {
				search.setExpanded(true);
				search.focus();
			},
		}, { buttonStyles: defaultButtonStyles, buttonPresentation: 'quiet', iconOnly: true }, field, localize('customize.closeSearch', 'Close search')));
		search.render(searchSlot);
		search.setTabbable(true);
		this._register(field.onDidChange(value => this.query.set(value.trim().toLocaleLowerCase(), undefined)));
		this._register(field.onKeyDown(event => {
			if (event.key !== 'Enter' || event.isComposing) return;
			event.preventDefault();
			event.stopPropagation();
			this.focus();
		}));
		const sort = this._register(new Button(toolbar, {
			...defaultButtonStyles, presentation: 'quiet', label: localize('projects.sort', 'Sort projects'), iconOnly: true, icon: Lxicon.sort,
		}));
		this._register(new DropdownMenu(sort.element, () => {
			using sortContext = context.createScoped(sort.element);
			ProjectSortContext.bindTo(sortContext).set(actions.sortOrder());
			return getFlatContextMenuActions(menuService.getMenuActions(Menus.ProjectSort, { arg: actions.sort }, sortContext));
		}, {
			showContextMenu: delegate => menus.showContextMenu({
				...delegate, autoSelectFirstItem: true, menuTarget: { element: toolbar },
				getCheckedActionsRepresentation: () => 'radio',
			}),
		}));
		this.create = this._register(new Button(toolbar, {
			...defaultButtonStyles, presentation: 'primary', label: localize('projects.newProject', 'New project'),
			onClick: actions.create,
		}));
		this.create.element.setAttribute('aria-haspopup', 'dialog');
		this._register(addDisposableListener(toolbar, 'keydown', event => {
			if (event.target === field.inputElement || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
			const controls = [search, sort, this.create];
			const index = searchSlot.contains(document.activeElement) ? 0 : document.activeElement === sort.element ? 1 : 2;
			event.preventDefault();
			controls[(index + (event.key === 'ArrowLeft' ? 2 : 1)) % 3].focus();
		}));
		const page = createCatalogPage(root, title, 'fixed');
		this._register(page.scroll);
		page.toolbar.append(toolbar);
		this.empty = this.createEmptyState(document, actions.emptyDescription);
		page.column.append(this.body, this.empty);
		parent.append(root);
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

	protected renderCards<T>(matches: readonly T[], render: (project: T) => HTMLElement): void {
		const document = this.feedback.ownerDocument;
		if (!matches.length) {
			this.feedback.append(h(document, 'p', { attributes: { role: 'status' } }, localize('projects.noMatches', 'No matching projects.')));
			return;
		}
		const grid = h(document, 'ul', { className: 'ash-projects-grid' });
		for (const match of matches) grid.append(render(match));
		this.feedback.append(grid);
	}

	protected bindCardMenu(open: HTMLElement, show: (keyboard: boolean) => void): void {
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

	protected createCard(key: string, title: string, timestamp: number | undefined, glyph: Icon, color?: string) {
		const document = this.body.ownerDocument;
		const icon = h(document, 'span', { className: 'ash-project-card-icon' });
		appendIcon(glyph, icon);
		if (color) icon.style.color = color;
		const text = h(document, 'span', { className: 'ash-project-card-text' }, h(document, 'span', { className: 'ash-project-card-name' }, title));
		const date = timestamp === undefined ? undefined : h(document, 'time', {
			attributes: { datetime: new Date(timestamp).toISOString() },
		}, this.date.format(timestamp));
		if (date) text.append(date);
		const open = h(document, 'button', {
			className: 'ash-project-card-open', attributes: {
				'aria-label': title, 'data-project-control': 'open:' + key,
			}
		}, icon, text);
		const card = h(document, 'li', { className: 'ash-project-card', attributes: { 'data-project-id': key } }, open);
		return { card, open, text, date };
	}

	restoreProject(id: string | undefined): void {
		if (!id || !this.restoreRowFocus('open:' + id)) this.focus();
	}

	focus(): void {
		const first = this.feedback.querySelector<HTMLButtonElement>('.ash-project-card-open, ' + restoreButtonSelector);
		(first ?? this.create.element).focus();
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
