import { ISymphonyBackendService, type ISymphonyBackend } from '../../../../../platform/symphony/common/symphonyService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { menuDeleteKey } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun, autorunWithStore, derived, observableValue } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { groupChatList, IChatListCatalog, IChatWorkspaceListModel, type ChatListGroup } from '../../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import type { SessionsCatalogProject } from '../../../../../workbench/contrib/sessions/browser/views/sessionsCatalogList.js';
import { getRegisteredIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { colorCssVariable } from '../../../../../platform/theme/common/colorUtils.js';
import { IProjectDialogService } from '../projectDialogService.js';
import { ProjectsActions, type ChatProjectEdit } from '../../../../../workbench/contrib/sessions/browser/projects/projectsActions.js';
import type { ProjectsEditor } from '../projectsEditor.js';
import { IProjectsViewService, type ProjectsState } from '../../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import { ProjectCatalog, type ProjectCardOptions } from './projectCatalog.js';

export class ProjectsList extends ProjectCatalog {
	private readonly bodyVisible = observableValue(this, false);
	private readonly showArchived = observableValue(this, false);
	private readonly scheduled = observableValue<ReadonlySet<string> | undefined>(this, undefined);
	private readonly archivedHeading: HTMLHeadingElement;
	private readonly actions: ProjectsActions;

	readonly sortedProjects = derived(reader => {
		if (this.projects.state.read(reader).scope === 'code') {
			return this.projects.getProjects().map((localProject): SessionsCatalogProject => ({
				key: localProject.id, title: localProject.name, localProject,
				rows: [], loading: false, historyComplete: true,
				preview: { createdAt: localProject.createdAtMs, updatedAt: localProject.updatedAtMs, conversationCount: localProject.sessionCount },
			}));
		}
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
		@IInstantiationService instantiation: IInstantiationService,
		@IProjectDialogService private readonly projectDialogs: IProjectDialogService,
		@IContextMenuService menus: IContextMenuService,
		@ISymphonyBackendService private readonly scheduler: ISymphonyBackend | undefined,
		@INotificationService private readonly notifications: INotificationService,
		@IContextKeyService context: IContextKeyService,
	) {
		super(parent, instantiation, menus, context, {
			emptyDescription: localize('projects.welcomeDescription', 'Projects keep chats, files, and instructions together.'),
			create: () => this.actions.createProject(),
			sort: order => projects.setSortOrder(order),
		});
		const document = parent.ownerDocument;
		const title = localize('projects.title', 'Projects');
		const archivedTitle = localize('projects.archived', 'Archived');
		const root = this.element;
		this.archivedHeading = h(document, 'h2', {
			className: 'ash-projects-archived-heading',
			properties: { tabIndex: -1, hidden: true },
		}, archivedTitle);
		this.body.before(this.archivedHeading);
		const { toolbar, feedback } = this;

		this.actions = this._register(instantiation.createInstance(ProjectsActions, {
			showDialog: (edit?: ChatProjectEdit, restore?: () => boolean) => editor.showProjectDialog(edit, restore ?? (() => {
				if (!this.bodyVisible.get()) return false;
				this.createItem.focus();
				return true;
			})),
			isVisible: () => this.bodyVisible.get(),
		}));
		this._register(toDisposable(() => projectDialogs.close(this.element)));
		this._register(autorunWithStore((reader, store) => {
			if (!this.bodyVisible.read(reader) || !scheduler) return;
			let generation = 0;
			const refresh = async () => {
				const request = ++generation;
				try {
					const scope = await scheduler.projects?.list();
					if (request !== generation) return;
					const current = this.scheduled.get();
					if (current && scope && current.size === scope.length && scope.every(project => current.has(project.id))) return;
					this.scheduled.set(scope && new Set(scope.map(project => project.id)), undefined);
				} catch {
					if (request === generation) this.scheduled.set(undefined, undefined);
				}
			};
			store.add(toDisposable(() => { generation++; }));
			store.add(scheduler.onDidChange(() => void refresh()));
			void refresh();
		}));
		const snapshots = derived(reader => catalog.sources.map(source => source.snapshot.read(reader)));
		const archivedGroups = derived(reader => groupChatList(snapshots.read(reader), 'archived'));
		this._register(autorun(reader => {
			const visible = this.bodyVisible.read(reader);
			if (!visible) return;
			const state = projects.state.read(reader);

			const archived = this.showArchived.read(reader);
			this.canCreate.set(!state.busy);
			this.sortOrder.set(state.sortOrder);
			const query = this.query.read(reader);
			const entries = this.sortedProjects.read(reader);
			const hasProjects = !archived && entries.length > 0;
			const initialLoad = state.loading && !state.hasLoaded;
			toolbar.hidden = archived;
			this.archivedHeading.hidden = !archived;
			this.body.setAttribute('aria-busy', String(state.loading));
			const empty = !archived && !hasProjects && !initialLoad && !state.message;
			this.renderContent(empty, () => {
				if (archived) {
					this.renderArchivedProjects(state, state.scope === 'chat' ? archivedGroups.read(reader) : []);
				} else if (hasProjects) {
					const matches = entries.filter(project => project.title.toLocaleLowerCase().includes(query));
					const scheduled = this.scheduled.read(reader);
					this.renderCards(matches, project => this.cardOptions(project, state, scheduled));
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

	private cardOptions(project: SessionsCatalogProject, state: ProjectsState, scheduled: ReadonlySet<string> | undefined): ProjectCardOptions {
		const document = this.body.ownerDocument;
		const { key, title, localProject, preview } = project;
		const appearance = localProject ?? project.appearance;
		return {
			key, title, timestamp: preview?.updatedAt ?? preview?.createdAt,
			icon: (appearance?.icon && getRegisteredIcon(appearance.icon, document)) || Lxicon.projects,
			color: appearance?.color ? `var(${colorCssVariable(appearance.color)})` : undefined,
			busy: state.busy, pinned: this.projects.isPinned(key),
			open: () => this.editor.openProject(key, !!localProject),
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
					if (await this.projects.duplicate(key) && this.editor.isVisible()) this.editor.focus();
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
