import { addDisposableListener, getActiveElement, h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun, derived, observableValue } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { ViewPane, type IViewPaneOptions } from '../../../../../workbench/browser/parts/views/viewPane.js';
import { groupChatList, IChatListCatalog, IChatWorkspaceListModel, type ChatListGroup } from '../../../chat/browser/chatListModel.js';
import type { CatalogProjectCreator, SessionsCatalogProject } from '../../../sessions/browser/views/sessionsCatalogList.js';
import { SessionsList, type SessionsListPresentation } from '../../../sessions/browser/views/sessionsList.js';
import { SessionsListSearch } from '../../../sessions/browser/views/sessionsListSearch.js';
import { IEditorPart } from '../../../../../workbench/browser/parts/editor/editorPart.js';
import { IProjectDialogService } from '../projectDialogService.js';
import { ProjectsActions, type ChatProjectEdit } from '../projectsActions.js';
import { ProjectsEditor } from '../projectsEditor.js';
import { IProjectsViewService, projectsViewContainerId, type ProjectsState } from '../projectsViewService.js';
import '../media/projectsViewPane.css';

const restoreButtonSelector = 'button[data-project-control^="restore:"]:not(:disabled)';

export class ProjectsViewPane extends ViewPane {
	private readonly content = this._register(new DisposableStore());
	private readonly bodyVisible = observableValue(this, false);
	private readonly showArchived = observableValue(this, false);
	private readonly archivedHeading: HTMLHeadingElement;
	private readonly body: HTMLElement;
	private readonly actions: ProjectsActions;
	private readonly feedback: HTMLElement;
	private readonly tree: SessionsList;
	private readonly treeHost: HTMLElement;

	constructor(
		parent: HTMLElement,
		options: IViewPaneOptions,
		@IProjectsViewService private readonly projects: IProjectsViewService,
		@IChatListCatalog catalog: IChatListCatalog,
		@IChatWorkspaceListModel chatList: IChatWorkspaceListModel,
		@IAccessibleViewService accessible: IAccessibleViewService,
		@IEditorPart editors: IEditorPart,
		@ICommandService commands: ICommandService,
		@IInstantiationService instantiation: IInstantiationService,
		@IProjectDialogService projectDialogs: IProjectDialogService,
	) {
		super(parent, options);
		const document = parent.ownerDocument;
		const title = localize('projects.title', 'Projects');
		const archivedTitle = localize('projects.archived', 'Archived');
		const root = h(document, 'nav', { className: 'ash-projects-view', attributes: { 'aria-label': title } });
		this.archivedHeading = h(document, 'h2', {
			className: 'ash-projects-archived-heading',
			properties: { tabIndex: -1, hidden: true },
		}, archivedTitle);
		this.body = h(document, 'div', { className: 'ash-projects-view-list', properties: { tabIndex: -1 } });
		this.treeHost = h(document, 'div', { className: 'ash-sessions-navigation-view ash-projects-active-list', properties: { hidden: true } });
		const feedback = this.feedback = h(document, 'div', { className: 'ash-projects-list-feedback' });
		this.body.append(this.treeHost, feedback);
		root.append(this.archivedHeading, this.body);
		this.contentElement.append(root);

		const revealProjectPage = async (): Promise<ProjectsEditor | undefined> => {
			if (!this.isBodyVisible()) return;
			if (!(editors.activePane instanceof ProjectsEditor) || !editors.activePane.isVisible()) {
				await commands.executeCommand('sessions.show.projects');
			}
			const pane = editors.activePane;
			if (this.isBodyVisible() && pane instanceof ProjectsEditor && pane.isVisible()) return pane;
		};
		const showDialog = (edit?: ChatProjectEdit, creator?: CatalogProjectCreator): void => {
			const focused = getActiveElement(document);
			const row = this.focusedRow();
			void revealProjectPage().then(pane => pane?.showProjectDialog(edit, () => {
				if (!this.isBodyVisible() || !this.element.getClientRects().length) return false;
				if (isHTMLElement(focused) && focused.isConnected && !focused.matches(':disabled')) {
					focused.focus();
				} else if (!edit && !creator) {
					this.tree.focusCreateProject();
				} else if (!this.restoreRowFocus(row)) {
					this.focus();
				}
				return true;
			}, creator)).catch(onUnexpectedError);
		};
		const actions = this.actions = this._register(instantiation.createInstance(ProjectsActions, {
			showDialog,
			isVisible: () => this.isBodyVisible(),
		}));
		this._register(addDisposableListener(feedback, 'keydown', event => this.navigateArchivedProjects(event)));
		const search = this._register(new SessionsListSearch(root, this.archivedHeading, () => projects.setQuery(search.query ?? ''), () => this.focus(), {
			label: localize('projects.search', 'Search projects'), toolbar: this.headerActionsElement,
		}));
		const savedQuery = projects.state.get().query;
		if (savedQuery) search.restore(savedQuery, false);
		const snapshot = derived(reader => {
			const state = projects.state.read(reader);
			const { sections, forkEntries } = chatList.snapshot.read(reader);
			const query = state.query.trim().toLocaleLowerCase();
			const orderEntry = ({ key, title, preview }: SessionsCatalogProject) => ({
				id: key, name: title, createdAtMs: preview?.createdAt, updatedAtMs: preview?.updatedAt,
			});
			const matches = this.showArchived.read(reader) ? [] : sections.flatMap(section => section.projects)
				.filter(project => project.title.toLocaleLowerCase().includes(query))
				.sort((left, right) => projects.compareProjectOrder(orderEntry(left), orderEntry(right)));
			return {
				sections: [{ key: 'projects', rows: [], projects: matches }],
				forkEntries: [...(forkEntries ?? []), ...sections.flatMap(section => section.rows)],
				loading: state.loading,
			};
		});
		this.tree = this._register(instantiation.createInstance(SessionsList, this.treeHost, title, {
			catalog: { snapshot },
			projectsOnly: true,
			containerId: projectsViewContainerId,
			revealProjectPage,
			toolbarHost: this.headerActionsElement,
			createChatProject: async () => actions.createProject(),
			openSearch: () => search.open(),
			createProjectForConversation: (creator, restoreFocus) => {
				restoreFocus();
				showDialog(undefined, creator);
			},
			editProject: (read: (signal: AbortSignal) => Promise<ChatProjectEdit>) => actions.editProject(read),
			openProjectMemory: (target, isCurrent, restoreFocus) => projectDialogs.showProjectMemories(this.element, target,
				reader => this.bodyVisible.read(reader) && isCurrent(reader), restoreFocus),
		} satisfies SessionsListPresentation));
		this._register(toDisposable(() => projectDialogs.close(this.element)));
		this._register(this.onDidChangeBodyVisibility(visible => {
			this.bodyVisible.set(visible, undefined);
			if (!visible) {
				actions.cancelPendingEdit();
				this.tree.closePopups();
				this.content.clear();
				feedback.replaceChildren();
			}
		}));

		const snapshots = derived(reader => catalog.sources.map(source => source.snapshot.read(reader)));
		const archivedGroups = derived(reader => groupChatList(snapshots.read(reader), 'archived'));
		this._register(autorun(reader => {
			const visible = this.bodyVisible.read(reader);
			const state = projects.state.read(reader);
			if (!visible) return;

			const archived = this.showArchived.read(reader);
			const hasProjects = !archived && snapshot.read(reader).sections[0].projects.length > 0;
			this.treeHost.hidden = !hasProjects;
			this.archivedHeading.hidden = !archived;
			const focused = this.focusedRow();
			this.content.clear();
			feedback.replaceChildren();
			this.body.setAttribute('aria-busy', String(state.loading));
			const query = state.query.trim().toLocaleLowerCase();
			if (archived) {
				this.renderArchivedProjects(state, archivedGroups.read(reader), query);
			} else if (!hasProjects) {
				if (state.loading && !state.projects.length) {
					feedback.append(h(document, 'p', { className: 'ash-projects-feedback loading', attributes: { role: 'status' } },
						localize('projects.loading', 'Loading projects…')));
					this.renderLoading();
				} else if (!state.message) {
					feedback.append(h(document, 'p', { className: 'ash-projects-view-status', attributes: { role: 'status' } }, query
						? localize('projects.noResults', 'No matching projects')
						: localize('projects.noProjects', 'No projects')));
				}
			}
			if (state.message && !state.selectedId && !state.conversationProjectId) {
				feedback.append(h(document, 'p', { className: 'ash-projects-view-status', attributes: { role: 'status' } }, state.message));
				this.content.add(new Button(feedback, {
					...defaultButtonStyles, label: localize('projects.retry', 'Try again'), onClick: () => { void projects.reload(); },
				}));
			}
			if (focused && !this.restoreRowFocus(focused)) this.focus();
		}));

		const verbosity = AccessibilityVerbositySettingId.Projects;
		const hint = accessible.getOpenAriaHint(verbosity);
		if (hint) root.setAttribute('aria-description', hint);
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 110, name: `sessionsProjectsSidebar.${type}`,
				getProvider: (_accessor, focused) => {
					// The tree scopes its own menus and the merged toolbar can live outside the pane.
					if (!isHTMLElement(focused) || (!this.element.contains(focused) && !this.headerActionsElement.contains(focused))) return undefined;
					const row = this.focusedRow();
					return new AccessibleContentProvider(AccessibleViewProviderId.Projects, { type }, () =>
						type === AccessibleViewType.View
							? [this.showArchived.get() ? archivedTitle : title, this.body.innerText].filter(Boolean).join('\n')
							: localize('projects.sidebarHelp', 'Use Tab to reach the project actions toolbar, then Left or Right Arrow to move between its buttons. Use Expand All Projects or Collapse All Projects to show or hide project conversations. Use Search projects to filter the list by name. Open Filter projects to choose a sort order. The selected sort order is saved for this profile. Press Control or Command+F to search, and Escape to clear the search and return focus. In the project tree, use Up and Down Arrow, Home or End to move between rows. Press Right Arrow to expand a project or move to its first item. Press Left Arrow to move back to the project or collapse it. Press Enter on a project to open its details and toggle expansion. Press Enter on a conversation to open it. Press Shift+F10 for conversation actions. Select a project to show its files and details. Press Tab on a project to reach More project actions, or press Shift+F10 to open the menu. Use the menu to pin or unpin a project, open Project settings, or view Project memory. Run Toggle Archived Projects in the Command Palette to switch between active and archived projects.'),
						() => {
							if (focused.isConnected) focused.focus();
							else if (!this.restoreRowFocus(row)) this.focus();
						}, verbosity);
				},
			}));
		}
	}

	createProject(): void {
		this.tree.focusCreateProject();
		this.actions.createProject();
	}

	toggleArchivedProjects(): void {
		const archived = !this.showArchived.get();
		this.showArchived.set(archived, undefined);
		if (archived) this.archivedHeading.focus();
		else this.focus();
	}

	override focus(): void {
		if (!this.treeHost.hidden) {
			this.tree.focus();
			return;
		}
		const state = this.projects.state.get();
		const restoreButton = this.feedback.querySelector<HTMLButtonElement>(restoreButtonSelector);
		if (restoreButton) {
			restoreButton.focus();
			return;
		}
		if (state.busy) this.body.focus();
		else this.tree.focusCreateProject();
	}

	private renderArchivedProjects(state: ProjectsState, groups: readonly ChatListGroup[], query: string): void {
		const document = this.feedback.ownerDocument;
		const projects = [
			...state.projects.filter(project => project.archived).map(project => ({
				id: project.id, title: project.name, restore: () => this.projects.restore(project),
			})),
			...groups.flatMap(group => group.project?.restore ? [{
				id: group.key, title: group.title, restore: group.project.restore,
			}] : []),
		].filter(project => project.title.toLocaleLowerCase().includes(query))
			.sort((left, right) => left.title.localeCompare(right.title));
		if (!projects.length) {
			this.feedback.append(h(document, 'p', { attributes: { role: 'status' } }, query
				? localize('projects.noMatchingArchived', 'No matching archived projects.')
				: localize('projects.noArchived', 'No archived projects.')));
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
			const card = h(
				document,
				'div',
				{ className: 'ash-sessions-list-section-toggle ash-projects-skeleton-card' },
				placeholder('ash-sessions-list-section-icon'),
				placeholder('ash-projects-skeleton-name'),
			);
			skeleton.append(h(document, 'div', { className: 'ash-sessions-list-project-row ash-sessions-list-project-navigation ash-sessions-list-subgroup' },
				h(document, 'div', { className: 'ash-sessions-list-section-heading' }, card),
			));
		}
		this.feedback.append(skeleton);
	}

	private navigateArchivedProjects(event: KeyboardEvent): void {
		if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const rows = Array.from(this.feedback.querySelectorAll<HTMLButtonElement>(restoreButtonSelector));
		const index = rows.indexOf(getActiveElement(this.feedback.ownerDocument) as HTMLButtonElement);
		if (index < 0) return;
		event.preventDefault();
		const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : index + (event.key === 'ArrowUp' ? -1 : 1);
		rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
	}

	private focusedRow(): string | undefined {
		const focused = getActiveElement(this.body.ownerDocument);
		return isHTMLElement(focused) && this.body.contains(focused) ? focused.dataset.projectControl : undefined;
	}

	private restoreRowFocus(row: string | undefined): boolean {
		if (!row) return false;
		const replacement = Array.from(this.body.querySelectorAll<HTMLButtonElement>('[data-project-control]'))
			.find(node => node.dataset.projectControl === row && !node.disabled);
		replacement?.focus({ preventScroll: true });
		return !!replacement;
	}
}
