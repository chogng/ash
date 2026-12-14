import { MenuWorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { Menus } from '../../../../browser/menus.js';
import { createCatalogPage } from '../../../../browser/ui/catalogPage.js';
import type { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { addDisposableListener, getActiveElement, h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { ScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun, derived, observableValue } from '../../../../../base/common/observable.js';
import { getNLSLanguage, localize } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { groupChatList, IChatListCatalog, IChatWorkspaceListModel, type ChatListGroup } from '../../../chat/browser/chatListModel.js';
import type { SessionsCatalogProject } from '../../../sessions/browser/views/sessionsCatalogList.js';
import { appendIcon, getRegisteredIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IProjectService } from '../../../../../platform/projects/common/projectService.js';
import { colorCssVariable } from '../../../../../platform/theme/common/colorUtils.js';
import { IProjectDialogService } from '../projectDialogService.js';
import { ARCHIVE_PROJECT_COMMAND, ProjectsActions, bindProjectMenuContext, type SidebarProjectMenuTarget, confirmProjectDelete, readCatalogProjectEdit, showSidebarProjectMenu, type ChatProjectEdit } from '../projectsActions.js';
import type { ProjectsEditor } from '../projectsEditor.js';
import { IProjectsViewService, type ProjectSortOrder, type ProjectsState } from '../projectsViewService.js';
import '../media/projectsList.css';

const restoreButtonSelector = 'button[data-project-control^="restore:"]:not(:disabled)';

export class ProjectsList extends Disposable {
	readonly element: HTMLElement;
	private readonly content = this._register(new DisposableStore());
	private readonly bodyVisible = observableValue(this, false);
	private readonly showArchived = observableValue(this, false);
	private readonly archivedHeading: HTMLHeadingElement;
	private readonly body: HTMLElement;
	private readonly actions: ProjectsActions;
	private readonly feedback: HTMLElement;
	private readonly create: Button;
	private readonly query = observableValue(this, '');
	private readonly date = new Intl.DateTimeFormat(getNLSLanguage(), { month: 'short', day: 'numeric' });

	constructor(
		parent: HTMLElement,
		pageScroll: HTMLElement,
		private readonly editor: ProjectsEditor,
		empty: HTMLElement,
		@IProjectsViewService private readonly projects: IProjectsViewService,
		@IChatListCatalog catalog: IChatListCatalog,
		@IChatWorkspaceListModel private readonly chatList: IChatWorkspaceListModel,
		@IAccessibleViewService accessible: IAccessibleViewService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IProjectDialogService private readonly projectDialogs: IProjectDialogService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IContextKeyService private readonly context: IContextKeyService,
		@ICommandService private readonly commands: ICommandService,
		@IProjectService private readonly service: IProjectService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		const document = parent.ownerDocument;
		this._register(context.createScoped(parent)).createKey('sessionsProjectsListFocused', true);
		const title = localize('projects.title', 'Projects');
		const archivedTitle = localize('projects.archived', 'Archived');
		const root = this.element = h(document, 'nav', { className: 'ash-projects-view', attributes: { 'aria-label': title } });
		this.archivedHeading = h(document, 'h2', {
			className: 'ash-projects-archived-heading',
			properties: { tabIndex: -1, hidden: true },
		}, archivedTitle);
		this.body = h(document, 'div', { className: 'ash-projects-view-list', properties: { tabIndex: -1 } });
		const feedback = this.feedback = h(document, 'div', { className: 'ash-projects-list-feedback' });
		const scroll = this._register(new ScrollableElement(this.body, { direction: 'vertical', tabIndex: -1 }));
		scroll.element.classList.add('ash-projects-list-scroll');
		scroll.append(feedback);
		const toolbar = h(document, 'div', {
			className: 'ash-projects-list-actions', attributes: {
				role: 'toolbar', 'aria-label': localize('projects.toolbar', 'Project actions'),
			}
		});
		const searchLabel = localize('projects.search', 'Search projects');
		const input = h(document, 'input', { className: 'ash-projects-search', properties: { type: 'search', hidden: true, placeholder: searchLabel }, attributes: { 'aria-label': searchLabel } });
		const search = this._register(new Button(toolbar, {
			...defaultButtonStyles, presentation: 'quiet', label: searchLabel, iconOnly: true, icon: Lxicon.search,
			onClick: () => {
				search.element.hidden = true;
				input.hidden = false;
				input.focus();
			},
		}));
		toolbar.append(input);
		const closeSearch = () => {
			input.value = '';
			this.query.set('', undefined);
			input.hidden = true;
			search.element.hidden = false;
		};
		this._register(addDisposableListener(input, 'input', () => this.query.set(input.value.trim().toLocaleLowerCase(), undefined)));
		this._register(addDisposableListener(input, 'blur', () => { if (!input.value) closeSearch(); }));
		this._register(addDisposableListener(input, 'keydown', event => {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				closeSearch();
				search.element.focus();
			} else if (event.key === 'Enter') this.focus();
		}));
		const sort = this._register(new Button(toolbar, {
			...defaultButtonStyles, presentation: 'quiet', label: localize('projects.sort', 'Sort projects'), iconOnly: true, icon: Lxicon.sort,
			onClick: () => {
				const choice = (order: ProjectSortOrder, label: string) => ({
					id: 'projects.sort.' + order, label, tooltip: '', enabled: true, checked: projects.state.get().sortOrder === order,
					run: () => projects.setSortOrder(order),
				});
				this.menus.showContextMenu({
					getAnchor: () => sort.element, autoSelectFirstItem: true,
					menuTarget: { element: toolbar, getExpandedTrigger: () => sort.element },
					getCheckedActionsRepresentation: () => 'radio',
					getActions: () => [
						choice('updated', localize('projects.sortUpdated', 'Last updated')),
						choice('created', localize('projects.sortCreated', 'Date created')),
						choice('name', localize('projects.sortName', 'Alphabetical')),
					],
				});
			},
		}));
		sort.element.setAttribute('aria-haspopup', 'menu');
		sort.element.setAttribute('aria-expanded', 'false');
		this.create = this._register(new Button(toolbar, {
			...defaultButtonStyles, presentation: 'primary', label: localize('projects.newProject', 'New project'),
			onClick: () => this.actions.createProject(),
		}));
		this._register(addDisposableListener(toolbar, 'keydown', event => {
			if (event.target === input || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
			const controls = [input.hidden ? search.element : input, sort.element, this.create.element];
			const index = controls.indexOf(document.activeElement as HTMLButtonElement);
			event.preventDefault();
			controls[(index + (event.key === 'ArrowLeft' ? 2 : 1)) % 3].focus();
		}));
		const page = createCatalogPage(editor.domNode, title, pageScroll);
		page.toolbar.append(toolbar);
		page.column.append(this.archivedHeading, this.body, empty);
		root.append(page.column);
		parent.append(root);

		this.actions = this._register(instantiation.createInstance(ProjectsActions, {
			showDialog: (edit?: ChatProjectEdit, restore?: () => boolean) => editor.showProjectDialog(edit, restore ?? (() => {
				if (!this.bodyVisible.get()) return false;
				this.create.element.focus();
				return true;
			})),
			isVisible: () => this.bodyVisible.get(),
		}));
		this._register(addDisposableListener(feedback, 'keydown', event => this.navigateProjects(event)));
		this._register(toDisposable(() => projectDialogs.close(this.element)));
		const snapshots = derived(reader => catalog.sources.map(source => source.snapshot.read(reader)));
		const archivedGroups = derived(reader => groupChatList(snapshots.read(reader), 'archived'));
		this._register(autorun(reader => {
			const visible = this.bodyVisible.read(reader);
			if (!visible) return;
			const state = projects.state.read(reader);

			const archived = this.showArchived.read(reader);
			this.create.enabled = !state.busy;
			const query = this.query.read(reader);
			const entries = chatList.snapshot.read(reader).sections.flatMap(section => section.projects);
			const hasProjects = !archived && entries.length > 0;
			const orderEntry = ({ key, title, preview }: SessionsCatalogProject) => ({
				id: key, name: title, createdAtMs: preview?.createdAt, updatedAtMs: preview?.updatedAt,
			});
			const initialLoad = state.loading && !state.hasLoaded;
			empty.hidden = archived || hasProjects || initialLoad || !!state.message;
			this.body.hidden = !empty.hidden;
			toolbar.hidden = archived;
			this.archivedHeading.hidden = !archived;
			const focused = this.focusedRow();
			this.content.clear();
			feedback.replaceChildren();
			this.body.setAttribute('aria-busy', String(state.loading));
			if (archived) {
				this.renderArchivedProjects(state, archivedGroups.read(reader));
			} else if (hasProjects) {
				const matches = entries.filter(project => project.title.toLocaleLowerCase().includes(query))
					.sort((a, b) => projects.compareProjectOrder(orderEntry(a), orderEntry(b)));
				const grid = h(document, 'ul', { className: 'ash-projects-grid' });
				for (const project of matches) grid.append(this.renderCard(project, state));
				if (matches.length) feedback.append(grid);
				else feedback.append(h(document, 'p', { attributes: { role: 'status' } }, localize('projects.noMatches', 'No matching projects.')));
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
			if (focused && !this.restoreRowFocus(focused)) this.focus();
		}));

		const verbosity = AccessibilityVerbositySettingId.Projects;
		const hint = accessible.getOpenAriaHint(verbosity);
		if (hint) root.setAttribute('aria-description', hint);
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 110, name: `sessionsProjectsList.${type}`,
				getProvider: (_accessor, focused) => {
					if (!isHTMLElement(focused) || !this.element.contains(focused)) return undefined;
					const row = this.focusedRow();
					return new AccessibleContentProvider(AccessibleViewProviderId.Projects, { type }, () =>
						type === AccessibleViewType.View
							? [this.showArchived.get() ? archivedTitle : title, this.body.innerText].filter(Boolean).join('\n')
							: localize('projects.listHelp', 'Use Tab to reach the project actions toolbar. Search projects filters by name. Choose Sort projects to change the order, or New project to create a project. Use the arrow keys to move between cards. Press Enter to open details and choose Back to return. Press Shift+F10 to pin a project, open Project settings or view Project memory. Run Toggle Archived Projects in the Command Palette to switch between active and archived projects.'),
						() => {
							if (focused.isConnected) focused.focus();
							else if (!this.restoreRowFocus(row)) this.focus();
						}, verbosity);
				},
			}));
		}
	}

	setVisible(visible: boolean): void {
		if (visible === this.bodyVisible.get()) return;
		this.bodyVisible.set(visible, undefined);
		if (!visible) {
			this.actions.cancelPendingEdit();
			this.projectDialogs.close(this.element);
		}
	}

	restoreProject(id: string | undefined): void {
		if (!id || !this.restoreRowFocus('open:' + id)) this.focus();
	}

	toggleArchivedProjects(): void {
		const archived = !this.showArchived.get();
		this.showArchived.set(archived, undefined);
		if (archived) this.archivedHeading.focus();
		else this.focus();
	}

	focus(): void {
		const first = this.feedback.querySelector<HTMLButtonElement>('.ash-project-card-open, ' + restoreButtonSelector);
		(first ?? this.create.element).focus();
	}

	private renderCard(project: SessionsCatalogProject, state: ProjectsState): HTMLElement {
		const document = this.body.ownerDocument;
		const { key, title, localProject, operations, preview } = project;
		const appearance = localProject ?? project.appearance;
		const icon = h(document, 'span', { className: 'ash-project-card-icon' });
		appendIcon((appearance?.icon && getRegisteredIcon(appearance.icon, document)) || Lxicon.projects, icon);
		if (appearance?.color) icon.style.color = `var(${colorCssVariable(appearance.color)})`;
		const text = h(document, 'span', { className: 'ash-project-card-text' }, h(document, 'span', { className: 'ash-project-card-name' }, title));
		const timestamp = preview?.updatedAt ?? preview?.createdAt;
		if (timestamp !== undefined) {
			text.append(h(document, 'time', { attributes: { datetime: new Date(timestamp).toISOString() } }, this.date.format(timestamp)));
		}
		const open = h(document, 'button', {
			className: 'ash-project-card-open', attributes: {
				'aria-label': title, 'data-project-control': 'open:' + key,
			}
		}, icon, text);
		const card = h(document, 'li', { className: 'ash-project-card', attributes: { 'data-project-id': key } }, open);
		this.content.add(addDisposableListener(open, 'click', () => this.editor.openProject(key, !!localProject)));
		const pinned = this.projects.isPinned(key);
		const context = this.content.add(this.context.getContextKeyService(this.body).createScoped(card));
		const target = (trigger: 'open' | 'more'): SidebarProjectMenuTarget => {
			const restore = () => this.restoreRowFocus(trigger + ':' + key);
			const toggle = () => {
				this.projects.togglePinned(key);
				if (trigger === 'open') restore();
			};
			const remove = localProject ? { removesContents: false, run: () => this.projects.remove(localProject) } : operations?.remove;
			return {
				projectId: key, actions: {
					pin: !pinned ? toggle : undefined, unpin: pinned ? toggle : undefined,
					edit: localProject || operations?.editDetails || project.appearance ? () => this.actions.editProject(
						async signal => localProject ? { project: await this.service.read(key, 'chat') }
							: readCatalogProjectEdit(title, project.appearance, operations?.editDetails, signal), restore) : undefined,
					memory: () => this.projectDialogs.showProjectMemories(this.element,
						localProject ? { localProjectId: key } : { editMemory: project.memory?.editMemory },
						reader => this.bodyVisible.read(reader) && this.chatList.snapshot.read(reader).sections.some(section =>
							section.projects.some(item => item.key === key && item.memory?.key === project.memory?.key)), restore),
					archive: localProject || operations?.archive ? async () => {
						if (await this.commands.executeCommand<boolean>(ARCHIVE_PROJECT_COMMAND, key, localProject ? 'chat' : 'catalog')) this.focus();
					} : undefined,
					remove: remove ? async () => {
						if (!await confirmProjectDelete(this.dialogs, title, remove.removesContents) || await remove.run() === false) return;
						if (this.projects.isPinned(key)) this.projects.togglePinned(key);
						this.focus();
					} : undefined,
				},
			};
		};
		const toolbarTarget = target('more');
		bindProjectMenuContext(context, toolbarTarget);
		const toolbar = this.content.add(this.instantiation.createInstance(MenuWorkbenchToolBar, card, Menus.ProjectItemToolbar, {
			ariaLabel: title,
			contextKeyService: context,
			menuOptions: { arg: toolbarTarget },
			contextMenuProvider: {
				showContextMenu: (delegate: IContextMenuDelegate) => this.menus.showContextMenu({ ...delegate, menuWidth: 'content', autoSelectFirstItem: true }),
			},
			moreActionsPlacement: { beforeActionId: pinned ? 'sessions.sidebarProject.unpin' : 'sessions.sidebarProject.pin' },
		}));
		card.classList.toggle('pinned', pinned);
		toolbar.element.classList.add('ash-project-card-actions');
		toolbar.element.inert = state.busy;
		const menu = () => showSidebarProjectMenu(this.menus, context, 'chat', target('open'), {
			getAnchor: () => open, menuTarget: { element: card },
		});
		this.content.add(addDisposableListener(open, 'contextmenu', event => {
			event.preventDefault();
			if (!state.busy) menu();
		}));
		this.content.add(addDisposableListener(open, 'keydown', event => {
			if (event.shiftKey && event.key === 'F10') {
				event.preventDefault();
				event.stopPropagation();
				if (!state.busy) menu();
			}
		}));
		return card;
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
		const document = this.feedback.ownerDocument;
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
		this.feedback.append(skeleton);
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
}
