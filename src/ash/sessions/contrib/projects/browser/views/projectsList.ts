import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuWorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { menuDeleteKey, Menus } from '../../../../browser/menus.js';
import { textMenuProvider } from '../../../../../base/browser/contextmenu.js';
import { addDisposableListener, h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun, derived, observableValue } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { groupChatList, IChatListCatalog, IChatWorkspaceListModel, type ChatListGroup } from '../../../chat/browser/chatListModel.js';
import type { SessionsCatalogProject } from '../../../sessions/browser/views/sessionsCatalogList.js';
import { getRegisteredIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { colorCssVariable } from '../../../../../platform/theme/common/colorUtils.js';
import { IProjectDialogService } from '../projectDialogService.js';
import { ProjectsActions, bindProjectMenuContext, type SidebarProjectMenuTarget, type ChatProjectEdit } from '../projectsActions.js';
import type { ProjectsEditor } from '../projectsEditor.js';
import { IProjectsViewService, type ProjectsState } from '../projectsViewService.js';
import { ProjectCatalog } from './projectCatalog.js';

export class ProjectsList extends ProjectCatalog {
	private readonly bodyVisible = observableValue(this, false);
	private readonly showArchived = observableValue(this, false);
	private readonly archivedHeading: HTMLHeadingElement;
	private readonly actions: ProjectsActions;

	readonly sortedProjects = derived(reader => {
		const orderEntry = ({ key, title, preview }: SessionsCatalogProject) => ({
			id: key, name: title, createdAtMs: preview?.createdAt, updatedAtMs: preview?.updatedAt,
		});
		return this.chatList.snapshot.read(reader).sections.flatMap(section => section.projects)
			.sort((a, b) => this.projects.compareProjectOrder(orderEntry(a), orderEntry(b)));
	});

	constructor(
		parent: HTMLElement,
		private readonly editor: ProjectsEditor,
		@IProjectsViewService private readonly projects: IProjectsViewService,
		@IChatListCatalog catalog: IChatListCatalog,
		@IChatWorkspaceListModel private readonly chatList: IChatWorkspaceListModel,
		@IAccessibleViewService accessible: IAccessibleViewService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IProjectDialogService private readonly projectDialogs: IProjectDialogService,
		@IMenuService menuService: IMenuService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IContextKeyService private readonly context: IContextKeyService,
	) {
		super(parent, menus, menuService, context, {
			emptyDescription: localize('projects.welcomeDescription', 'Projects keep chats, files, and instructions together.'),
			create: () => this.actions.createProject(),
			sortOrder: () => projects.state.get().sortOrder,
			sort: order => projects.setSortOrder(order),
		});
		const document = parent.ownerDocument;
		this._register(context.createScoped(parent)).createKey('sessionsProjectsListFocused', true);
		const title = localize('projects.title', 'Projects');
		const archivedTitle = localize('projects.archived', 'Archived');
		const root = this.element;
		this.archivedHeading = h(document, 'h2', {
			className: 'ash-projects-archived-heading',
			properties: { tabIndex: -1, hidden: true },
		}, archivedTitle);
		this.body.before(this.archivedHeading);
		const { empty, toolbar, feedback } = this;

		this.actions = this._register(instantiation.createInstance(ProjectsActions, {
			showDialog: (edit?: ChatProjectEdit, restore?: () => boolean) => editor.showProjectDialog(edit, restore ?? (() => {
				if (!this.bodyVisible.get()) return false;
				this.create.element.focus();
				return true;
			})),
			isVisible: () => this.bodyVisible.get(),
		}));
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
			const entries = this.sortedProjects.read(reader);
			const hasProjects = !archived && entries.length > 0;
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
				const matches = entries.filter(project => project.title.toLocaleLowerCase().includes(query));
				this.renderCards(matches, project => this.renderCard(project, state));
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

	setVisible(visible: boolean): void {
		if (visible === this.bodyVisible.get()) return;
		this.bodyVisible.set(visible, undefined);
		if (!visible) {
			this.actions.cancelPendingEdit();
			this.projectDialogs.close(this.element);
		}
	}

	toggleArchivedProjects(): void {
		const archived = !this.showArchived.get();
		this.showArchived.set(archived, undefined);
		if (archived) this.archivedHeading.focus();
		else this.focus();
	}

	private renderCard(project: SessionsCatalogProject, state: ProjectsState): HTMLElement {
		const document = this.body.ownerDocument;
		const { key, title, localProject, preview } = project;
		const appearance = localProject ?? project.appearance;
		const { card, open } = this.createCard(key, title, preview?.updatedAt ?? preview?.createdAt,
			(appearance?.icon && getRegisteredIcon(appearance.icon, document)) || Lxicon.projects,
			appearance?.color ? `var(${colorCssVariable(appearance.color)})` : undefined);
		this.content.add(addDisposableListener(open, 'click', () => this.editor.openProject(key, !!localProject)));
		const pinned = this.projects.isPinned(key);
		const context = this.content.add(this.context.getContextKeyService(this.body).createScoped(card));
		const target = (trigger: 'open' | 'more'): SidebarProjectMenuTarget => {
			const restore = () => this.restoreRowFocus(trigger + ':' + key);
			const toggle = () => {
				this.projects.togglePinned(key);
				if (trigger === 'open') restore();
			};
			return {
				projectId: key,
				actions: {
					pin: pinned ? undefined : toggle,
					unpin: pinned ? toggle : undefined,
					copy: localProject && (async () => {
						if (await this.projects.duplicate(key) && this.editor.isVisible()) this.editor.focus();
					}),
					...this.actions.projectMenuActions(project, restore, () => this.focus()),
				},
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
		toolbar.element.inert = state.busy;
		const menu = (keyboard: boolean) => this.menus.showContextMenu({
			menuId: Menus.ProjectCardContext, contextKeyService: context,
			menuActionOptions: { arg: target('open') }, iconPlacement: 'none',
			getAnchor: () => open, menuTarget: { element: card }, autoSelectFirstItem: keyboard,
		});
		this.bindCardMenu(open, keyboard => { if (!state.busy) menu(keyboard); });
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
}
