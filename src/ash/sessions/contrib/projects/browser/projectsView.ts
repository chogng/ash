import { getWindow } from '../../../../base/browser/dom.js';
import { constObservable } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IChatListCatalog } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import { AbstractCustomView, type ICustomViewElements, ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { IProjectsViewService } from '../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import { ProjectsList } from './views/projectsList.js';
import './projects.css';

export const projectsViewId = 'projects';
export const showProjectsCommand = 'sessions.show.projects';

export class ProjectsView extends AbstractCustomView {
	readonly title = constObservable(localize('projects.title', 'Projects'));
	private list!: ProjectsList;
	private root!: HTMLElement;
	private returnTo?: string;

	constructor(
		private readonly state: { query?: string; },
		@IProjectsViewService private readonly projects: IProjectsViewService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICustomViewService private readonly views: ICustomViewService,
		@IChatListCatalog private readonly catalog: IChatListCatalog,
		@ICommandService private readonly commands: ICommandService,
	) {
		super();
	}

	render(column: HTMLElement, { root, toolbar }: ICustomViewElements): void {
		this.root = root;
		root.setAttribute('role', 'navigation');
		this.root.classList.add('ash-projects', 'ash-projects-view', 'ash-projects-home');
		this.root.tabIndex = -1;
		this._register(this.catalog.attach(getWindow(column), () => !this.isDisposed));
		const { selectedId, conversationProjectId } = this.projects.state.get();
		this.returnTo = selectedId ?? conversationProjectId;
		this.projects.showProjects();
		this.list = this._register(this.instantiation.createInstance(ProjectsList, root, column, toolbar, this.state));
		// Creation and duplication can select a project without going through a card.
		this._register(this.projects.state.onDidChange(() => {
			const state = this.projects.state.get();
			if (!state.busy && (state.selectedId || state.conversationProjectId)) {
				void this.commands.executeCommand(showProjectsCommand);
			}
		}));

		const open = () => {
			const opening = this.views.activeCustomViewOpen.get();
			if (opening?.descriptor.id !== projectsViewId) return;
			this.list.setArchived(opening.state === 'archived');
			if (opening.source === 'explicit' && opening.state === 'create') this.list.createProject();
		};
		open();
		this._register(this.views.activeCustomViewOpen.onDidChange(open));
	}

	override focus(): void {
		const id = this.returnTo;
		this.returnTo = undefined;
		const state = this.views.activeCustomViewOpen.get()?.state;
		if (id || state === 'return' || state === 'archived') this.list.restoreProject(id);
		else this.root.focus();
	}

	layout(width: number, _height: number): void {
		this.root.classList.toggle('narrow', width < 760);
	}
}
