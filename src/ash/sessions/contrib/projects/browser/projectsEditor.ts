import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import type { IResourceEditorInput, IEditorPane } from '../../../../workbench/common/editor.js';
import { textMenuProvider } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, getActiveElement, getWindow, h, isHTMLElement, type IDimension } from '../../../../base/browser/dom.js';
import { Button, type IButtonOptions } from '../../../../base/browser/ui/button/button.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { TabList, type TabListItem } from '../../../../base/browser/ui/tablist/tabList.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Action, type IAction } from '../../../../base/common/actions.js';
import { DisposableMap, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, observableValue, type IReader } from '../../../../base/common/observable.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import type { Project } from '../../../../platform/projects/common/projectService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { getFlatContextMenuActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IMenuService } from '../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { Menus } from '../../../browser/menus.js';
import { groupChatList, IChatListCatalog, type CatalogProjectDetails, type ChatListGroup } from '../../chat/browser/chatListModel.js';
import type { CatalogProjectMemoryMode } from '../../sessions/browser/views/sessionsCatalogList.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { IProjectsViewService, type ProjectsState } from './projectsViewService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ProjectChatInput } from './projectChatInput.js';
import { IProjectDialogService } from './projectDialogService.js';
import { ProjectMaterials } from './projectMaterials.js';
import { ProjectsActions, bindProjectMenuContext, readCatalogProjectEdit, type ChatProjectEdit, type ProjectRenameTarget, type SidebarProjectMenuTarget } from './projectsActions.js';
import { resolveProjectAppearance } from './projectAppearance.js';
import { ProjectsList } from './views/projectsList.js';
import './projects.css';

type ProjectTab = 'overview' | 'sources';

interface ProjectDetail extends IDisposable {
	readonly element: HTMLElement;
	readonly panels: Record<ProjectTab, HTMLElement>;
	readonly instructions: HTMLElement;
	readonly memory: HTMLElement;
	readonly files: HTMLElement;
}

/** Hosts the Projects overview and opened project details. */
export class ProjectsEditor extends EditorPane implements IEditorPane {
	public readonly id = 'sessions.editor.projects';
	public readonly showEditorTab = false;
	readonly projectTitle = observableValue<{ id: string; name: string; rename?: ProjectRenameTarget; hasActions: boolean; busy: boolean; } | undefined>(this, undefined);
	public domNode!: HTMLElement;
	private readonly content = this._register(new DisposableStore());
	private readonly projectDetail = this._register(new MutableDisposable<ProjectDetail>());
	private projectMaterials!: ProjectMaterials;
	private projectActions!: ProjectsActions;
	private home!: HTMLElement;
	private list!: ProjectsList;
	private body!: HTMLElement;
	private message!: HTMLElement;
	private retry!: Button;
	private pageHeader!: HTMLElement;
	private tabs!: TabList<ProjectTab>;
	private readonly tabPrefix = generateUuid();
	private activeTab: ProjectTab = 'overview';
	private tabItems!: readonly TabListItem<ProjectTab>[];
	private pinAction!: Action;
	private moreAction!: Action;
	private more!: DropdownMenuActionViewItem;
	private projectMenuTarget: SidebarProjectMenuTarget | undefined;
	private readonly projectInputs = this._register(new DisposableMap<string, ProjectChatInput>());
	private readonly catalogDetailsRequest = this._register(new MutableDisposable());
	private readonly catalogDetailsLoad = observableValue<{ readonly key: string; readonly phase: 'loading' | 'loaded' | 'error'; } | undefined>(this, undefined);
	private catalogHistoryKey: string | undefined;
	private catalogMaterialSyncKey: string | undefined;
	private activeProjectInput: ProjectChatInput | undefined;
	private readonly conversationProjects = derived(reader =>
		this.chatCatalog.sources.map(source => source.snapshot.read(reader)));
	private readonly projectGroups = derived(reader => groupChatList(this.conversationProjects.read(reader), 'projects'));
	private readonly shown = observableValue(this, false);

	constructor(
		@IProjectsViewService private readonly projects: IProjectsViewService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChatListCatalog private readonly chatCatalog: IChatListCatalog,
		@IProjectDialogService private readonly projectDialogs: IProjectDialogService,
		@IMenuService private readonly menus: IMenuService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
	) {
		super('sessions.editor.projects', themeService, storageService);
	}

	public override create(parent: HTMLElement): void {
		const document = parent.ownerDocument;
		const title = localize('projects.title', 'Projects');
		// Projects restores its catalogue even when the previous window closed in a detail view.
		this.domNode = h(document, 'section', {
			className: 'ash-projects',
			properties: { tabIndex: -1 },
			attributes: { 'aria-label': title },
		});
		this.projectMaterials = this._register(
			this.instantiationService.createInstance(ProjectMaterials, this.domNode, (message: string) => this.showError(message)),
		);
		parent.append(this.domNode);
		super.create(this.domNode);
		this._register(this.chatCatalog.attach(getWindow(this.domNode), () => this.isVisible()));
		this._register(toDisposable(() => this.projectDialogs.close(this.domNode)));
		this._register(this.contextKeys.createScoped(this.domNode)).createKey('sessionsProjectsFocused', true);
		const main = h(document, 'div', { className: 'ash-projects-main' });
		this.projectActions = this._register(this.instantiationService.createInstance(ProjectsActions, {
			showDialog: (edit?: ChatProjectEdit, restoreFocus?: () => boolean) => this.showProjectDialog(edit, restoreFocus),
			isVisible: () => this.isVisible(),
		}));
		const feedback = h(document, 'div', { className: 'ash-projects-feedback ash-catalog-content' });
		this.message = h(document, 'p', { attributes: { role: 'status', 'aria-live': 'polite' } });
		this.retry = this._register(
			new Button(feedback, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('projects.retry', 'Try again'),
				onClick: () => {
					void this.projects.reload();
				},
			}),
		);
		feedback.prepend(this.message);
		this.body = h(document, 'div', { className: 'ash-projects-body' });
		this.home = h(document, 'div', { className: 'ash-projects-home', properties: { hidden: true } });
		this.createPageHeader(main);
		main.append(feedback, this.home, this.body);
		this.domNode.append(main);
		this.list = this._register(this.instantiationService.createInstance(ProjectsList, this.home, this, this.createEmptyState(document)));
		this._register(addDisposableListener(this.domNode, 'focusin', event => {
			const from = event.relatedTarget;
			if (isHTMLElement(from) && this.domNode.contains(from)) return;
			if (this.configuration.getValue<boolean>(AccessibilityVerbositySettingId.Projects)) {
				status(localize('projects.helpHint', 'Press Alt+F1 for Projects accessibility help.'));
			}
		}));
		const refreshCatalogProject = () => {
			if (!this.shown.get() || document.visibilityState !== 'visible') return;
			const id = this.projects.state.get().conversationProjectId;
			const project = this.projectGroups.get().find(group => group.key === id)?.project;
			project?.refreshHistory?.();
			const details = project?.details;
			if (details?.load && !this.catalogDetailsRequest.value) this.loadCatalogDetails(details);
		};
		this._register(addDisposableListener(getWindow(this.domNode), 'focus', refreshCatalogProject));
		this._register(addDisposableListener(document, 'visibilitychange', refreshCatalogProject));
		this._register(autorun(reader => {
			const state = this.projects.state.read(reader);
			const id = state.conversationProjectId;
			const groups = this.projectGroups.read(reader);
			const selected = groups.find(group => group.key === id);
			const details = selected?.project?.details;
			const load = this.catalogDetailsLoad.read(reader);
			const data = details?.data.read(reader);
			const directory = this.projectMaterials.directory.read(reader);
			const shown = this.shown.read(reader);
			const materialsKey = state.selected ? `local:${state.selected.id}` : details?.key;
			this.projectMaterials.setProject(shown ? materialsKey : undefined, directory);
			const loadedMaterials = shown && load?.key === details?.key && load?.phase === 'loaded'
				? data?.materials?.filter(file => file.kind === 'file') : undefined;
			this.render(state, groups, selected, data, load?.key === details?.key ? load?.phase : undefined);
			const readableMaterials = loadedMaterials?.filter(file => file.read);
			const materialSyncKey = directory && details && readableMaterials?.length
				? JSON.stringify([directory.root.toString(), directory.authority, details.key, readableMaterials.map(file => [file.id, file.name])]) : undefined;
			if (materialSyncKey !== this.catalogMaterialSyncKey) {
				this.catalogMaterialSyncKey = materialSyncKey;
				if (directory && details && readableMaterials?.length) {
					void this.projectMaterials.syncCatalog(readableMaterials);
				}
			}
			if (shown && details?.load && load?.key !== details.key) {
				this.projectActions.cancelPendingEdit();
				this.loadCatalogDetails(details);
			} else if (!details?.load && load) {
				this.catalogDetailsRequest.clear();
				this.catalogDetailsLoad.set(undefined);
				this.projectActions.cancelPendingEdit();
			}
			const project = (selected ?? groups.find(group => group.key === state.selectedId))?.project;
			const history = project?.history;
			const historyKey = shown && project?.refreshHistory ? project.preferenceKey ?? project.id : undefined;
			const refreshHistory = historyKey !== undefined && historyKey !== this.catalogHistoryKey;
			this.catalogHistoryKey = historyKey;
			if (shown && history?.state === 'idle') {
				history.load();
			} else if (refreshHistory) {
				project?.refreshHistory?.();
			}
		}));
	}

	public backToProjects(): void {
		const { selectedId, conversationProjectId } = this.projects.state.get();
		this.projects.showProjects();
		this.list.restoreProject(selectedId ?? conversationProjectId);
	}

	public getTitleActions(rename: () => void, restore: () => boolean): IAction[] {
		const title = this.projectTitle.get();
		if (!title || title.busy || !this.isVisible()) return [];
		const current = this.list.sortedProjects.get().find(project => project.key === title.id);
		if (!current) return [];
		const target: SidebarProjectMenuTarget = {
			projectId: title.id,
			actions: {
				rename: title.rename && rename,
				copy: current.localProject && (async () => {
					if (await this.projects.duplicate(title.id) && this.isVisible()) this.focusPage();
				}),
				...this.projectActions.projectMenuActions(current, restore, () => {
					if (!this.isVisible()) return;
					const { selectedId, conversationProjectId } = this.projects.state.get();
					if (conversationProjectId === title.id) this.backToProjects();
					else if (!selectedId && !conversationProjectId) this.list.focus();
				}),
			},
		};
		using context = this.contextKeys.createScoped(this.pageHeader);
		bindProjectMenuContext(context, target);
		return getFlatContextMenuActions(this.menus.getMenuActions(Menus.SidebarChatProjectContext, { arg: target }, context));
	}

	public getProjectChoices(): IAction[] {
		const title = this.projectTitle.get();
		if (!title || title.busy || !this.isVisible()) return [];
		return this.list.sortedProjects.get().map(({ key, title: name, localProject, appearance }) => {
			const { icon, color } = resolveProjectAppearance(this.domNode.ownerDocument, localProject ?? appearance);
			return {
				id: 'projects.open.' + key, label: name, tooltip: '', enabled: true, checked: key === title.id,
				icon: icon ?? Lxicon.projects, iconColor: color,
				run: () => {
					if (key !== title.id && this.isVisible()) this.openProject(key, !!localProject);
				},
			};
		});
	}

	private createPageHeader(main: HTMLElement): void {
		const document = main.ownerDocument;
		this.pageHeader = h(document, 'header', { className: 'ash-projects-page-header ash-catalog-content', properties: { hidden: true } });
		main.append(this.pageHeader);
		const navigation = h(document, 'div', { className: 'ash-projects-page-tabs' });
		const actions = h(document, 'div', { className: 'ash-projects-page-actions' });
		this.pageHeader.append(navigation, actions);
		this.tabs = this._register(new TabList<ProjectTab>(navigation, {
			ariaLabel: localize('projects.tabs', 'Project pages'),
			presentation: 'navigation',
			onActivate: tab => this.selectTab(tab),
		}));
		this.tabItems = ([
			{ value: 'overview', label: localize('projects.overview', 'Overview') },
			{ value: 'sources', label: localize('projects.sources', 'Sources') },
		] as const).map(({ value, label }) => ({
			id: value, value, label, tabId: `${this.tabPrefix}-${value}`, panelId: `${this.tabPrefix}-${value}-panel`,
		}));
		this.pinAction = this._register(new Action('projects.toggleCurrentPin', '', '', false, () => {
			const { selected, conversationProjectId, busy } = this.projects.state.get();
			const id = selected?.id ?? conversationProjectId;
			if (id && !busy) this.projects.togglePinned(id);
		}));
		this.pinAction.icon = Lxicon.pin;
		const moreLabel = localize('projects.more', 'More project actions');
		this.moreAction = this._register(new Action('projects.more', moreLabel));
		this.moreAction.icon = Lxicon.toolBarMore;
		this.moreAction.tooltip = moreLabel;
		const toolbar = this._register(new WorkbenchToolBar(actions, this.contextMenus, {
			ariaLabel: localize('projects.toolbar', 'Project actions'),
			actionViewItemProvider: (action, options) => action === this.moreAction
				? this.more = new DropdownMenuActionViewItem(action, () => {
					const target = this.projectMenuTarget;
					if (!target) return [];
					using context = this.contextKeys.createScoped(this.pageHeader);
					bindProjectMenuContext(context, target);
					context.setContext('sidebarProject.busy', this.projects.state.get().busy);
					return getFlatContextMenuActions(this.menus.getMenuActions(Menus.SidebarChatProjectContext, { arg: target }, context));
				}, textMenuProvider(this.contextMenus), options, () => ({ anchorAlignment: AnchorAlignment.Right }))
				: undefined,
		}));
		toolbar.setActions([this.pinAction, this.moreAction]);
	}

	private createEmptyState(document: Document): HTMLElement {
		const emptyState = h(document, 'div', { className: 'ash-projects-empty' },
			h(document, 'div', { className: 'ash-projects-illustration', attributes: { 'aria-hidden': 'true' } },
				h(document, 'span'), h(document, 'span'), h(document, 'span'),
			),
			h(document, 'h2', {}, localize('projects.noProjects', 'No projects')),
			h(document, 'p', {}, localize('projects.welcomeDescription', 'Projects keep chats, files, and instructions together.')),
		);
		return emptyState;
	}

	private selectTab(tab: ProjectTab): void {
		const detail = this.projectDetail.value;
		if (!detail) return;
		this.activeTab = tab;
		this.tabs.setTabs(this.tabItems, tab);
		for (const item of this.tabItems) detail.panels[item.value].hidden = item.value !== tab;
		this.activeProjectInput?.setVisible(this.isVisible() && tab === 'overview');
	}

	public openProject(id: string, local: boolean): void {
		if (local) void this.projects.openProject(id);
		else this.projects.openConversationProject(id);
		this.focusPage();
	}

	public toggleArchivedProjects(): void {
		if (this.home.hidden) this.projects.showProjects();
		this.list.toggleArchivedProjects();
	}

	public createProject(): void {
		this.projectActions.createProject();
	}

	public showProjectDialog(edit?: ChatProjectEdit, restoreFocus?: () => boolean): void {
		const instructionsProject = edit && 'instructionsOnly' in edit && edit.instructionsOnly
			? this.body.querySelector<HTMLElement>('[data-project-detail]')?.dataset.projectDetail
			: undefined;
		this.projectDialogs.showChatProjectDialog(this.domNode, () => {
			if (this.isDisposed || !this.isVisible()) return;
			if (restoreFocus) {
				if (!restoreFocus()) this.focusPage();
				return;
			}
			if (instructionsProject) {
				const current = this.body.querySelector<HTMLElement>('[data-project-detail]');
				const trigger = current?.dataset.projectDetail === instructionsProject
					? current.querySelector<HTMLButtonElement>('[data-project-control="instructions"]')
					: undefined;
				if (trigger) {
					trigger.focus();
					return;
				}
			}
			this.focus();
		}, edit);
	}

	public override async setInput(_input: IResourceEditorInput, _signal: AbortSignal): Promise<void> { }
	public override clearInput(): void { }
	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.activeProjectInput?.setVisible(visible && this.activeTab === 'overview');
		if (!visible && this.activeProjectInput?.submitted) this.activeProjectInput = undefined;
		this.shown.set(visible, undefined);
		if (visible) {
			const state = this.projects.state.get();
			if (!state.loading) void this.projects.reload();
		} else {
			this.more.hide();
			this.catalogDetailsRequest.clear();
			this.catalogDetailsLoad.set(undefined);
			this.projectActions.cancelPendingEdit();
			this.projectDialogs.close(this.domNode);
		}
	}
	public override layout(dimension: IDimension): void {
		this.domNode.classList.toggle('narrow', dimension.width < 760);
	}
	public override focus(): void {
		const { selectedId, conversationProjectId } = this.projects.state.get();
		if ((selectedId || conversationProjectId) && this.activeTab === 'overview' && this.activeProjectInput) {
			this.activeProjectInput.focus();
		} else {
			this.focusPage();
		}
	}

	private focusPage(): void {
		this.domNode.focus();
	}

	private loadCatalogDetails(details: CatalogProjectDetails): void {
		if (!details.load) return;
		const controller = new AbortController();
		this.catalogDetailsRequest.value = toDisposable(() => controller.abort());
		const setPhase = (phase: 'loading' | 'loaded' | 'error') => {
			const current = this.catalogDetailsLoad.get();
			if (current?.key !== details.key || current.phase !== phase) this.catalogDetailsLoad.set({ key: details.key, phase });
		};
		const finish = (phase: 'loaded' | 'error') => {
			if (controller.signal.aborted) return;
			this.catalogDetailsRequest.clear();
			setPhase(phase);
		};
		const current = this.catalogDetailsLoad.get();
		if (current?.key !== details.key || current.phase !== 'loaded') setPhase('loading');
		void details.load(controller.signal).then(() => finish('loaded'), () => finish('error'));
	}

	private render(state: ProjectsState, groups: readonly ChatListGroup[], selected: ChatListGroup | undefined,
		data: ReturnType<CatalogProjectDetails['data']['get']>, detailsPhase: 'loading' | 'loaded' | 'error' | undefined): void {
		const pendingId = state.loading && !state.selected ? state.selectedId : undefined;
		const loadingProject = pendingId !== undefined;
		const projectName = selected?.title ?? state.selected?.name
			?? (pendingId && state.projects.find(project => project.id === pendingId && !project.archived)?.name);
		const projectId = selected?.key ?? state.selected?.id ?? pendingId;
		// Metadata can refresh while the editor has a selection or an IME composition.
		// Keep the same detail DOM and composer in that case, replacing only its supporting content.
		const focused = getActiveElement(this.domNode.ownerDocument) as HTMLElement;
		const focusedInComposer = this.activeProjectInput?.element.contains(focused) ?? false;
		const focusKey = this.body.contains(focused) ? focused.dataset.projectControl : undefined;
		const detail = this.projectDetail.value;
		const sameProject = detail !== undefined && detail.element.dataset.projectDetail === projectId;
		if (!sameProject) {
			this.more.hide();
			this.projectActions.cancelPendingEdit();
			this.projectMaterials.clearSelection();
			this.projectDetail.clear();
		}
		const scrollport = sameProject ? detail.panels[this.activeTab].querySelector('.ash-projects-detail-viewport') : undefined;
		const scrollTop = scrollport?.scrollTop;
		this.content.clear();
		const catalogInputs = new Set(groups.flatMap(group => group.project?.composer ? [group.project.composer.key] : []));
		for (const [key, input] of this.projectInputs) {
			if (!key.startsWith('local:') && !catalogInputs.has(key)) {
				if (this.activeProjectInput === input) this.activeProjectInput = undefined;
				this.projectInputs.deleteAndDispose(key);
			}
		}
		if (!sameProject) this.body.replaceChildren();
		this.projectTitle.set(projectId && projectName ? {
			id: projectId, name: projectName, rename: state.selected ?? selected?.project?.editDetails,
			hasActions: !!(state.selected || selected?.project?.editDetails || selected?.project?.preferenceKey || selected?.project?.archive || selected?.project?.remove),
			busy: state.busy || loadingProject || !this.shown.get(),
		} : undefined);
		this.pageHeader.hidden = projectId === undefined;
		this.domNode.classList.toggle('project-detail-open', projectId !== undefined);
		this.domNode.setAttribute('aria-label', projectName ?? localize('projects.title', 'Projects'));
		const hasSelection = state.selectedId !== undefined || state.conversationProjectId !== undefined;
		const message = hasSelection ? state.message : undefined;
		this.message.textContent = message ?? (loadingProject ? localize('projects.loading', 'Loading projects…') : '');
		this.message.parentElement!.hidden = !message && !loadingProject;
		// Keep loading announcements available without adding a row that shifts the page.
		this.message.parentElement!.classList.toggle('loading', loadingProject && !message);
		this.retry.element.hidden = !message;
		this.retry.enabled = !state.loading && !state.busy;
		this.body.setAttribute('aria-busy', String(hasSelection && state.loading));
		this.home.hidden = projectId !== undefined;
		this.list.setVisible(this.shown.get() && !this.home.hidden);
		if (projectId !== undefined) {
			const project = selected ?? groups.find(group => group.key === state.selectedId);
			this.renderProject(projectId, project, state, data, detailsPhase);
		} else {
			this.projectMenuTarget = undefined;
			this.activeProjectInput?.setVisible(false);
			this.activeProjectInput = undefined;
		}
		if (focusKey && !focusedInComposer) {
			const replacement = Array.from(this.body.querySelectorAll<HTMLElement>('[data-project-control]')).find(
				node => node.dataset.projectControl === focusKey,
			);
			if (replacement) replacement.focus({ preventScroll: sameProject });
			else if (sameProject) this.domNode.focus({ preventScroll: true });
			else this.focusPage();
		}
		if (scrollport && scrollTop) scrollport.scrollTop = scrollTop;
	}

	private button(parent: HTMLElement, options: IButtonOptions, key?: string): Button {
		const button = this.content.add(new Button(parent, { ...defaultButtonStyles, presentation: 'secondary', ...options }));
		if (key) {
			button.element.dataset.projectControl = key;
		}
		return button;
	}

	private renderProject(id: string, group: ChatListGroup | undefined, state: ProjectsState,
		data: ReturnType<CatalogProjectDetails['data']['get']>, detailsPhase: 'loading' | 'loaded' | 'error' | undefined): void {
		const detail = this.projectDetail.value ?? this.createProjectDetail(id);
		const { panels, instructions, memory, files } = detail;
		const localProject = state.selected;
		const conversationProject = group?.project;
		const details = conversationProject?.details;
		files.replaceChildren();
		memory.replaceChildren();
		memory.hidden = true;
		// The local draft belongs to the project ID and survives the details read.
		const isLocal = state.selectedId === id;
		this.renderProjectComposer(panels.overview, id, isLocal ? undefined : conversationProject?.composer, isLocal);
		if (isLocal && !localProject) {
			this.updatePinAction(id, true);
			this.projectMenuTarget = undefined;
			this.moreAction.enabled = false;
			instructions.replaceChildren(this.renderProjectInstructions(undefined, undefined, true));
			this.renderProjectMemory(memory, undefined);
			files.append(h(files.ownerDocument, 'p', { className: 'ash-projects-muted' },
				localize('projects.loadingDetails', 'Loading project details…')));
			return;
		}
		const isCurrent = (reader?: IReader) => {
			if (!this.shown.read(reader)) return false;
			const state = this.projects.state.read(reader);
			if (localProject) return state.selectedId === id;
			return state.conversationProjectId === id && this.projectGroups.read(reader).some(group =>
				group.key === id && group.project?.preferenceKey === conversationProject?.preferenceKey
				&& group.project?.details?.key === details?.key);
		};
		const memoryTarget = localProject && !localProject.archived ? { localProjectId: localProject.id } : { editMemory: details?.editMemory };
		const openMemory = (restoreFocus: () => void) => {
			this.projectDialogs.showProjectMemories(this.domNode, memoryTarget, isCurrent, restoreFocus);
		};
		if (localProject || conversationProject) this.renderProjectMemory(memory, () => {
			openMemory(() => memory.querySelector<HTMLButtonElement>('[data-project-control="memory"]')?.focus());
		}, data?.memoryMode);
		this.updateProjectActions(id, group, localProject, state.busy, isCurrent);
		if (localProject) {
			instructions.replaceChildren(this.renderProjectInstructions(localProject.description,
				() => this.showProjectDialog({ project: localProject, instructionsOnly: true })));
			files.append(this.projectMaterials.renderLocal(files, localProject, this.projects.state.get().busy, isCurrent, this.content));
		} else if (details) {
			const failed = detailsPhase === 'error' || detailsPhase === 'loaded' && !data?.materials;
			const editDetails = conversationProject?.editDetails;
			instructions.replaceChildren(this.renderProjectInstructions(data?.description,
				data?.canEdit && editDetails ? () => { void this.projectActions.editConversationProject(editDetails, true); } : undefined));
			files.append(this.projectMaterials.renderCatalog(files, details.key, {
				rows: data?.materials,
				details,
				upload: data?.canEdit && data.materials ? details.upload : undefined,
				isCurrent,
				status: !details.load ? undefined : failed ? {
					text: localize('projects.detailsLoadFailed', 'Could not load all project details.'), retry: () => this.loadCatalogDetails(details),
				} : data?.materials ? undefined : { text: localize('projects.loadingDetails', 'Loading project details…') },
			}, this.content));
		} else {
			instructions.replaceChildren();
			files.append(this.projectMaterials.renderCatalog(files, id, {
				rows: [], isCurrent: () => false,
			}, this.content));
		}
	}

	private updatePinAction(id: string, busy: boolean): void {
		const pinned = this.projects.isPinned(id);
		this.pinAction.label = pinned ? localize('projects.unpin', 'Unpin project') : localize('projects.pin', 'Pin project');
		this.pinAction.tooltip = this.pinAction.label;
		this.pinAction.icon = pinned ? Lxicon.pinFilled : Lxicon.pin;
		this.pinAction.checked = pinned;
		this.pinAction.enabled = !busy;
	}

	private updateProjectActions(id: string, group: ChatListGroup | undefined, localProject: Project | undefined,
		busy: boolean, isCurrent: () => boolean): void {
		this.updatePinAction(id, busy);
		const catalog = group?.project;
		const preferenceKey = catalog?.preferenceKey;
		const restoreFocus = () => {
			if (!isCurrent()) return false;
			this.more.focus();
			return true;
		};
		const edit = localProject
			? () => this.showProjectDialog({ project: localProject }, restoreFocus)
			: group && (catalog?.editDetails || preferenceKey)
				? () => this.projectActions.editProject(signal => readCatalogProjectEdit(id, group.title,
					preferenceKey ? this.projects.getCatalogProjectAppearance(preferenceKey) : undefined,
					catalog?.editDetails, signal), restoreFocus)
				: undefined;
		const rename = localProject ?? catalog?.editDetails;
		this.projectMenuTarget = {
			projectId: id,
			actions: {
				rename: rename && (() => {
					if (isCurrent() && !this.projects.state.get().busy) return this.projectActions.renameProject(localProject?.name ?? group!.title, rename, restoreFocus);
				}),
				edit: edit && (() => {
					if (isCurrent() && !this.projects.state.get().busy) return edit();
				}),
			},
		};
		this.moreAction.enabled = !!edit;
	}

	private renderProjectMemory(section: HTMLElement, openMemory: (() => void) | undefined, mode?: CatalogProjectMemoryMode): void {
		const document = section.ownerDocument;
		section.hidden = false;
		section.setAttribute('aria-label', localize('projects.projectMemories', 'Project memory'));
		const heading = h(document, 'div', { className: 'ash-projects-section-heading' },
			h(document, 'h2', {}, localize('projects.memoryHeading', 'Memory')));
		this.button(heading, { label: localize('projects.viewMemory', 'View memory'), size: 'small', enabled: !!openMemory, onClick: openMemory }, 'memory');
		section.append(heading);
		if (mode) section.append(h(document, 'p', { className: 'ash-projects-muted' },
			mode === 'default' ? localize('projects.defaultMemory', 'Default memory') : localize('projects.projectOnlyMemory', 'Project-only memory')));
	}

	private createProjectDetail(id: string): ProjectDetail {
		const document = this.domNode.ownerDocument;
		const element = h(document, 'div', { className: 'ash-projects-detail' });
		element.dataset.projectDetail = id;
		const instructions = h(document, 'div', { className: 'ash-projects-instructions-content' });
		const memory = h(document, 'section', { className: 'ash-projects-memory-content', properties: { hidden: true } });
		const files = h(document, 'div', { className: 'ash-projects-file-content' });
		const lifetime = new DisposableStore();
		lifetime.add(toDisposable(() => element.remove()));
		const createPanel = (tab: ProjectTab, ...sections: HTMLElement[]) => {
			const panel = h(document, 'div', {
				className: 'ash-projects-tab-panel',
				properties: { id: `${this.tabPrefix}-${tab}-panel`, tabIndex: 0 },
				attributes: { role: 'tabpanel', 'aria-labelledby': `${this.tabPrefix}-${tab}` },
			});
			const scroll = lifetime.add(new ScrollableElement(panel, { direction: 'vertical', tabIndex: -1 }));
			scroll.element.classList.add('ash-projects-detail-content');
			scroll.scrollableElement.classList.add('ash-projects-detail-viewport');
			scroll.contentElement.classList.add('ash-projects-detail-grid');
			scroll.append(h(document, 'div', { className: 'ash-projects-detail-card ash-catalog-content' }, ...sections));
			return panel;
		};
		const panels = { overview: createPanel('overview', instructions, memory), sources: createPanel('sources', files) };
		element.append(panels.overview, panels.sources);
		this.body.append(element);
		const detail: ProjectDetail = Object.assign(lifetime, { element, panels, instructions, memory, files });
		this.projectDetail.value = detail;
		this.selectTab('overview');
		return detail;
	}

	private renderProjectComposer(layout: HTMLElement, id: string, composer: NonNullable<ChatListGroup['project']>['composer'], isLocal: boolean): void {
		if (!isLocal && !composer) {
			this.activeProjectInput?.setVisible(false);
			this.activeProjectInput = undefined;
			layout.querySelector('.ash-projects-composer')?.remove();
			return;
		}
		const key = composer?.key ?? `local:${id}`;
		let input = this.projectInputs.get(key);
		// Only start a fresh composer on return. A late project refresh must not
		// dispose a successful sender before its scheduled conversation navigation.
		if (!input || input.submitted && this.activeProjectInput !== input) {
			this.projectInputs.deleteAndDispose(key);
			input = this.instantiationService.createInstance(ProjectChatInput, layout.ownerDocument, composer ?? { projectId: id }, () => {
				if (this.activeProjectInput !== input) return;
				this.activeProjectInput = undefined;
				this.projectInputs.deleteAndDispose(key);
				if (isLocal) void this.projects.openProject(id);
				else this.projects.openConversationProject(id);
			}, () => this.isVisible() && this.activeProjectInput === input);
			this.projectInputs.set(key, input);
		}
		if (this.activeProjectInput !== input) this.activeProjectInput?.setVisible(false);
		this.activeProjectInput = input;
		if (input.element.parentElement !== layout) {
			layout.querySelector('.ash-projects-composer')?.remove();
			layout.append(input.element);
		}
		input.setVisible(this.isVisible() && this.activeTab === 'overview');
	}

	private renderProjectInstructions(
		description: string | undefined,
		edit: (() => void) | undefined,
		loading = false,
	): HTMLElement {
		const document = this.domNode.ownerDocument;
		const label = localize('projects.instructions', 'Instructions');
		const heading = h(
			document,
			'div',
			{ className: 'ash-projects-section-heading' },
			h(document, 'h2', {}, label),
		);
		if (edit || loading) {
			const editLabel = description
				? localize('projects.editInstructions', 'Edit instructions')
				: localize('projects.addInstructions', 'Add instructions');
			this.button(heading, {
				label: editLabel,
				title: editLabel,
				icon: description ? Lxicon.edit : Lxicon.add,
				iconOnly: true,
				enabled: !!edit,
				onClick: edit,
			}, 'instructions');
		}
		const guidance = h(document, 'section', {
			className: 'ash-projects-guidance', attributes: { 'aria-label': label },
		}, heading);
		if (loading) {
			guidance.append(h(document, 'p', { className: 'ash-projects-muted', attributes: { 'aria-hidden': 'true' } }));
		} else if (description) {
			guidance.append(h(document, 'p', { className: 'ash-projects-description' }, description));
		} else if (edit) {
			guidance.append(h(document, 'p', { className: 'ash-projects-muted' },
				localize('projects.noInstructions', 'Add instructions for this project.')));
		}
		return guidance;
	}

	private showError(message: string): void {
		if (this.isDisposed) {
			return;
		}
		this.message.textContent = message;
		this.message.parentElement!.hidden = false;
		this.retry.element.hidden = true;
	}
}
