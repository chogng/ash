import { textMenuProvider } from '../../../../../base/browser/contextmenu.js';
import { addDisposableListener, getActiveElement, h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { ButtonActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon, getRegisteredIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun, derived, observableValue } from '../../../../../base/common/observable.js';
import { getNLSLanguage, localize } from '../../../../../nls.js';
import { AccessibilityVerbositySettingId, AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { SubmenuEntryActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../../platform/actions/browser/toolbar.js';
import { SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import type { IContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ISymphonyBackendService, type ISymphonyBackend } from '../../../../../platform/symphony/common/symphonyService.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { colorCssVariable } from '../../../../../platform/theme/common/colorUtils.js';
import { IChatListCatalog, IChatWorkspaceListModel, groupChatList, type ChatListGroup } from '../../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import { Menus, menuDeleteKey } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { ProjectCatalogCanCreateContext, ProjectCatalogCommands, ProjectSortContext, ProjectsActions, bindProjectMenuContext, type ChatProjectEdit, type ProjectCatalogTarget, type SidebarProjectMenuTarget } from '../../../../../workbench/contrib/sessions/browser/projects/projectsActions.js';
import { IProjectsViewService, type ProjectSortOrder, type ProjectsState } from '../../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import type { SessionsCatalogProject } from '../../../../../workbench/contrib/sessions/browser/views/sessionsCatalogList.js';
import { IProjectDialogService } from '../projectDialogService.js';
import '../media/projectsList.css';

const restoreButtonSelector = 'button[data-project-control^="restore:"]:not(:disabled)';

interface ProjectCardOptions {
	readonly key: string;
	readonly title: string;
	readonly timestamp?: number;
	readonly icon: Icon;
	readonly color?: string;
	readonly pinned: boolean;
	readonly busy?: boolean;
	open(): void;
	togglePinned(): void | Promise<void>;
	actions(restore: () => boolean): Omit<SidebarProjectMenuTarget['actions'], 'pin' | 'unpin'>;
}

class CreateProjectActionViewItem extends ButtonActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		this.button.element.setAttribute('aria-haspopup', 'dialog');
	}
}

export function sortedProjects(projects: IProjectsViewService, chatList: IChatWorkspaceListModel) {
	return derived(reader => {
		if (projects.state.read(reader).scope === 'code') {
			return projects.getProjects().map((localProject): SessionsCatalogProject => ({
				key: localProject.id, title: localProject.name, localProject,
				rows: [], loading: false, historyComplete: true,
				preview: { createdAt: localProject.createdAtMs, updatedAt: localProject.updatedAtMs, conversationCount: localProject.sessionCount },
			}));
		}
		const orderEntry = ({ key, title, preview }: SessionsCatalogProject) => ({
			id: key, name: title, createdAtMs: preview?.createdAt, updatedAtMs: preview?.updatedAt,
		});
		return chatList.snapshot.read(reader).sections.flatMap(section => section.projects)
			.sort((a, b) => projects.compareProjectOrder(orderEntry(a), orderEntry(b)));
	});
}

/** Project cards, archived projects and the actions for both lists. */
export class ProjectsList extends Disposable {
	private readonly content = this._register(new DisposableStore());
	private readonly body: HTMLElement;
	private readonly feedback: HTMLElement;
	private readonly empty: HTMLElement;
	private readonly canCreate: IContextKey<boolean>;
	private readonly context: IContextKeyService;
	private readonly sortOrder: IContextKey<ProjectSortOrder>;
	private createItem!: CreateProjectActionViewItem;
	private readonly query = observableValue(this, '');
	private readonly date = new Intl.DateTimeFormat(getNLSLanguage(), { month: 'short', day: 'numeric' });

	private readonly showArchived = observableValue(this, false);
	private readonly archivedHeading: HTMLHeadingElement;
	private readonly actions: ProjectsActions;

	constructor(
		root: HTMLElement,
		column: HTMLElement,
		toolbarContainer: HTMLElement,
		state: { query?: string; },
		@IProjectsViewService private readonly projects: IProjectsViewService,
		@IChatListCatalog catalog: IChatListCatalog,
		@IChatWorkspaceListModel chatList: IChatWorkspaceListModel,
		@IAccessibleViewService accessible: IAccessibleViewService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IProjectDialogService projectDialogs: IProjectDialogService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@ISymphonyBackendService private readonly scheduler: ISymphonyBackend | undefined,
		@INotificationService private readonly notifications: INotificationService,
		@IContextKeyService context: IContextKeyService,
	) {
		super();
		const document = root.ownerDocument;
		this.body = h(document, 'div', { className: 'ash-projects-view-list', properties: { tabIndex: -1 } });
		const feedback = this.feedback = h(document, 'div', { className: 'ash-projects-list-feedback' });
		this.body.append(feedback);
		this.context = this._register(context.createScoped(root));
		this.canCreate = ProjectCatalogCanCreateContext.bindTo(this.context);
		this.sortOrder = ProjectSortContext.bindTo(this.context);
		this.createToolbar(toolbarContainer, state);
		this.empty = this.createEmptyState(document);
		column.append(this.body, this.empty);
		this._register(addDisposableListener(feedback, 'keydown', event => this.navigateProjects(event)));
		const title = localize('projects.title', 'Projects');
		const archivedTitle = localize('projects.archived', 'Archived');
		const sorted = sortedProjects(projects, chatList);
		this.context.createKey('sessionsProjectsFocused', true);
		this.archivedHeading = h(document, 'h2', {
			className: 'ash-projects-archived-heading',
			properties: { tabIndex: -1, hidden: true },
		}, archivedTitle);
		this.body.before(this.archivedHeading);

		this.actions = this._register(instantiation.createInstance(ProjectsActions, {
			showDialog: (edit?: ChatProjectEdit, restore?: () => boolean) => {
				if (projects.state.get().scope === 'code' && (!edit || 'project' in edit)) {
					void projectDialogs.showCatalogProjectDialog(root, edit?.project).catch(error => this.notifications.error(String(error)));
					return;
				}
				projectDialogs.showChatProjectDialog(root, () => {
					if (!this.isDisposed && !restore?.()) this.createItem.focus();
				}, edit);
			},
			isVisible: () => !this.isDisposed,
		}));
		this._register(toDisposable(() => projectDialogs.close(root)));
		const snapshots = derived(reader => catalog.sources.map(source => source.snapshot.read(reader)));
		const archivedGroups = derived(reader => groupChatList(snapshots.read(reader), 'archived'));
		this._register(autorun(reader => {
			const state = projects.state.read(reader);

			const archived = this.showArchived.read(reader);
			this.canCreate.set(!state.busy);
			this.sortOrder.set(state.sortOrder);
			const query = this.query.read(reader);
			const entries = sorted.read(reader);
			const hasProjects = !archived && entries.length > 0;
			const initialLoad = state.loading && !state.hasLoaded;
			toolbarContainer.hidden = archived;
			this.archivedHeading.hidden = !archived;
			this.body.setAttribute('aria-busy', String(state.loading));
			const empty = !archived && !hasProjects && !initialLoad && !state.message;
			this.renderContent(empty, () => {
				if (archived) {
					this.renderArchivedProjects(state, state.scope === 'chat' ? archivedGroups.read(reader) : []);
				} else if (hasProjects) {
					const matches = entries.filter(project => project.title.toLocaleLowerCase().includes(query));
					this.renderCards(matches, state);
				} else if (initialLoad) {
					feedback.append(h(document, 'p', { className: 'ash-projects-feedback loading', attributes: { role: 'status' } },
						localize('projects.loading', 'Loading projects…')));
					this.renderLoading();
				}
				if (state.message && !state.selectedId && !state.conversationProjectId) {
					feedback.append(h(document, 'p', { className: 'ash-projects-view-status', attributes: { role: 'status' } }, state.message));
					this.content.add(new Button(feedback, {
						...defaultButtonStyles, presentation: 'secondary', label: localize('projects.retry', 'Try again'), onClick: () => { void projects.reload(); },
					}));
				}
			});
		}));

		const verbosity = AccessibilityVerbositySettingId.Projects;
		const hint = accessible.getOpenAriaHint(verbosity);
		if (hint) root.setAttribute('aria-description', hint);
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 110, name: `sessionsProjectsList.${type}`,
				getProvider: (_accessor, focused) => {
					if (!isHTMLElement(focused) || !root.contains(focused)) return undefined;
					const row = this.focusedRow();
					return new AccessibleContentProvider(AccessibleViewProviderId.Projects, { type }, () =>
						type === AccessibleViewType.View
							? [this.showArchived.get() ? archivedTitle : title, this.body.innerText].filter(Boolean).join('\n')
							: localize('projects.listHelp', 'Use Tab to reach the project actions toolbar. Search projects filters by name. Choose Sort projects to change the order, or New project to create a project. Use the arrow keys to move between cards. Press Enter to open details and choose Projects in the title bar to return to the list. Run Toggle Archived Projects in the Command Palette to switch between active and archived projects.')
							+ '\n\n' + localize('projects.cardMenuShortcutHelp', 'Press Shift+F10 on a project card to open its menu. While the menu is open, press P to pin or unpin, D to duplicate, E to edit the project name or settings, A to archive, or {0} to open the delete confirmation.', menuDeleteKey),
						() => {
							if (focused.isConnected) focused.focus();
							else if (!this.restoreRowFocus(row)) this.focus();
						}, verbosity);
				},
			}));
		}
	}

	private createToolbar(container: HTMLElement, state: { query?: string; }): void {
		const { menus, instantiation } = this;
		const field = this._register(new InputBox(container, { presentation: 'search', ariaLabel: localize('projects.search', 'Search projects') }));
		const target: ProjectCatalogTarget = {
			search: () => field.focus(),
			sort: order => this.projects.setSortOrder(order),
			create: () => this.createProject(),
		};
		const toolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, container, Menus.ProjectCatalogToolbar, {
			ariaLabel: localize('projects.toolbar', 'Project actions'),
			contextKeyService: this.context,
			tabNavigation: 'each-action',
			menuOptions: { arg: target },
			actionViewItemProvider: (action, options) => {
				if (action.id === ProjectCatalogCommands.search) return field.asActionViewItem(action, options);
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
		this._register(field.onDidChange(value => {
			state.query = value;
			this.query.set(value.trim().toLocaleLowerCase(), undefined);
		}));
		if (state.query) {
			field.value = state.query;
			field.setExpanded(true);
		}
		this._register(field.onKeyDown(event => {
			if (event.key !== 'Enter' || event.isComposing) return;
			event.preventDefault();
			event.stopPropagation();
			this.focus();
		}));
	}

	private createEmptyState(document: Document): HTMLElement {
		return h(document, 'div', { className: 'ash-projects-empty' },
			h(document, 'div', { className: 'ash-projects-illustration', attributes: { 'aria-hidden': 'true' } },
				h(document, 'span'), h(document, 'span'), h(document, 'span'),
			),
			h(document, 'h2', {}, localize('projects.noProjects', 'No projects')),
			h(document, 'p', {}, localize('projects.welcomeDescription', 'Projects keep chats, files, and instructions together.')),
		);
	}

	private renderContent(empty: boolean, render: () => void): void {
		const focused = this.focusedRow();
		this.content.clear();
		this.feedback.replaceChildren();
		this.empty.hidden = !empty;
		this.body.hidden = empty;
		if (!empty) render();
		if (focused && !this.restoreRowFocus(focused)) this.focus();
	}

	private renderCards(matches: readonly SessionsCatalogProject[], state: ProjectsState): void {
		const document = this.feedback.ownerDocument;
		if (!matches.length) {
			this.feedback.append(h(document, 'p', { attributes: { role: 'status' } }, localize('projects.noMatches', 'No matching projects.')));
			return;
		}
		const grid = h(document, 'ul', { className: 'ash-projects-grid' });
		for (const match of matches) grid.append(this.createCard(this.cardOptions(match, state)));
		this.feedback.append(grid);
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
		if (date) text.append(date);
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
		if (this.showArchived.get()) this.archivedHeading.focus();
		else if (!id || !this.restoreRowFocus('open:' + id)) this.focus();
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

	private focusedRow(): string | undefined {
		const focused = getActiveElement(this.body.ownerDocument);
		if (!isHTMLElement(focused) || !this.body.contains(focused)) return undefined;
		const card = focused.closest<HTMLElement>('.ash-project-card-actions')?.parentElement;
		if (card) return (focused.hasAttribute('aria-pressed') ? 'pin:' : 'more:') + card.dataset.projectId;
		return focused.dataset.projectControl;
	}

	private restoreRowFocus(row: string | undefined): boolean {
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

	createProject(): void { this.actions.createProject(); }

	setArchived(archived: boolean): void {
		if (archived === this.showArchived.get()) return;
		this.showArchived.set(archived, undefined);
		if (archived) this.archivedHeading.focus();
		else this.focus();
	}

	private cardOptions(project: SessionsCatalogProject, state: ProjectsState): ProjectCardOptions {
		const document = this.body.ownerDocument;
		const { key, title, localProject, preview } = project;
		const scheduled = state.scheduledProjectIds;
		const appearance = localProject ? this.projects.getProjectAppearance(localProject) : project.appearance;
		return {
			key, title, timestamp: preview?.updatedAt ?? preview?.createdAt,
			icon: (appearance?.icon && getRegisteredIcon(appearance.icon, document)) || Lxicon.projects,
			color: appearance?.color ? `var(${colorCssVariable(appearance.color)})` : undefined,
			busy: state.busy, pinned: this.projects.isPinned(key),
			open: () => {
				if (localProject) void this.projects.openProject(key);
				else this.projects.openConversationProject(key);
			},
			togglePinned: () => this.projects.togglePinned(key),
			actions: restore => ({
				...(localProject && scheduled && {
					[scheduled.has(key) ? 'unschedule' : 'schedule']: async () => {
						try {
							await this.scheduler?.projects?.setIncluded(localProject, !scheduled.has(key));
						} catch (error) { this.notifications.error(String(error)); }
					},
				}),
				copy: localProject && (async () => {
					await this.projects.duplicate(key);
				}),
				...this.actions.projectMenuActions(project, restore, () => this.focus()),
			}),
		};
	}

	private renderArchivedProjects(state: ProjectsState, groups: readonly ChatListGroup[]): void {
		const document = this.feedback.ownerDocument;
		const projects = [
			...state.projects.filter(project => project.archived).map(project => ({
				id: project.id, title: project.name, restore: () => this.projects.restore(project),
			})),
			...groups.flatMap(group => group.project?.restore ? [{
				id: group.key, title: group.title, restore: group.project.restore,
			}] : []),
		].sort((left, right) => left.title.localeCompare(right.title));
		if (!projects.length) {
			this.feedback.append(h(document, 'p', { attributes: { role: 'status' } }, localize('projects.noArchived', 'No archived projects.')));
			return;
		}
		const list = h(document, 'ul', {
			className: 'ash-projects-grid',
			attributes: { 'aria-label': localize('projects.archived', 'Archived') }
		});
		for (const project of projects) {
			const row = h(document, 'li');
			const button = this.content.add(new Button(row, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('projects.restoreNamed', 'Unarchive {0}', project.title),
				icon: Lxicon.archive,
				onClick: () => this.actions.restoreProject(project.restore),
			}));
			button.enabled = !state.busy;
			button.element.dataset.projectControl = `restore:${project.id}`;
			list.append(row);
		}
		this.feedback.append(list);
	}

	private renderLoading(): void {
		this.feedback.append(createProjectSkeleton(this.feedback.ownerDocument));
	}
}

export function createProjectSkeleton(document: Document): HTMLElement {
	const placeholder = (className: string) =>
		h(document, 'span', { className: `ash-projects-placeholder ${className}` });
	const skeleton = h(document, 'div', {
		className: 'ash-projects-skeleton ash-projects-grid',
		attributes: { 'aria-hidden': 'true' },
	});
	for (let index = 0; index < 6; index++) {
		skeleton.append(h(document, 'div', { className: 'ash-project-card ash-projects-skeleton-card' },
			placeholder('ash-project-card-icon'), placeholder('ash-projects-skeleton-name')));
	}
	return skeleton;
}
