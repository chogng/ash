import { addDisposableListener, getActiveElement, h } from '../../../../../base/browser/dom.js';
import { ScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { SegmentedControl } from '../../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun, autorunWithStore, derived, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import type { IViewPaneOptions, PartTitleProjection } from '../../../../../workbench/browser/parts/views/viewPane.js';
import { compositePanelId } from '../../../../../workbench/browser/parts/compositeBar.js';
import { ViewContainerLocation } from '../../../../../workbench/common/views.js';
import { ProjectDetailsView } from './projectDetailsView.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ISessionEditorWorkingSetService } from '../../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import type { WorkflowTarget } from '../../../../../platform/workflows/common/workflowService.js';
import { IProjectsViewService, projectThreadsId } from '../../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { getSessionWindowMode } from '../../../../../workbench/services/sessions/common/session.js';
import { ISymphonyService, projectIssues } from '../../../symphony/browser/symphonyService.js';
import { registerBoardNavigation } from '../../../workflows/browser/taskBoard.js';
import { IWorkflowCatalog } from '../../../workflows/browser/workflowCatalog.js';
import { issueGroup, sessionGroup, taskGroups } from '../../../workflows/browser/workflowTasks.js';

type Layout = 'list' | 'board';

interface ProjectThread {
	readonly target: WorkflowTarget;
	readonly title: string;
	readonly group: keyof typeof taskGroups;
	readonly updated: number;
	readonly detail?: string;
}

/** List and board project the same targets. A scheduled issue owns its execution thread. */
export class ProjectThreadsView extends ProjectDetailsView {
	private readonly tools: HTMLElement;
	private readonly scroll: ScrollableElement;
	private readonly body: HTMLElement;
	private snapshot?: string;

	constructor(
		parent: HTMLElement, options: IViewPaneOptions,
		@IContextKeyService keys: IContextKeyService,
		@IProjectsViewService projects: IProjectsViewService,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@ISessionsService view: ISessionsService,
		@IWorkflowCatalog workflows: IWorkflowCatalog,
		@ISymphonyService symphony: ISymphonyService,
		@ICommandService commands: ICommandService,
		@ISessionEditorWorkingSetService workingSets: ISessionEditorWorkingSetService,
		@INotificationService notifications: INotificationService,
	) {
		super(parent, options, projects, keys);
		this.tools = h(parent.ownerDocument, 'div');
		const selection = derived(reader => {
			if (!this.projectId.read(reader)) return undefined;
			const id = projects.pageWorkingSet.read(reader).id;
			return id ? workingSets.getViewState(id, projectThreadsId) : undefined;
		});
		const layout = derived<Layout>(reader => selection.read(reader)?.read(reader) === 'board' ? 'board' : 'list');
		const control = this._register(new SegmentedControl<Layout>(this.tools, {
			ariaLabel: localize('projects.threadLayout', 'Thread layout'), ariaControls: compositePanelId(ViewContainerLocation.AuxiliaryBar, projectThreadsId), presentation: 'icon',
			items: [
				{ id: 'list', label: localize('sessions.artifacts.layoutList', 'List view'), icon: Lxicon.listUnordered },
				{ id: 'board', label: localize('projects.threadBoard', 'Kanban view'), icon: Lxicon.kanban },
			],
			selectedId: layout.get(),
			onActivate: value => selection.get()?.set(value),
		}));
		this._register(autorun(reader => control.setSelection(layout.read(reader))));
		this.scroll = this._register(new ScrollableElement(this.contentElement, { scrollbarTabStop: false, wheel: { scrollYToX: false } }));
		this.scroll.element.classList.add('ash-project-threads');
		this.body = this.scroll.contentElement;
		this._register(registerBoardNavigation(this.body));
		const members = derived(reader => {
			const id = this.projectId.read(reader);
			if (!id) return undefined;
			const { selected } = projects.state.read(reader);
			if (selected?.id !== id) return undefined;
			const ids = new Set(selected.sessionIds);
			const links = new Map<string, string>();
			for (const { definition } of workflows.records.read(reader)) {
				if (!definition.projectIds.includes(id)) continue;
				for (const target of definition.targets) {
					if (target.type !== 'session') continue;
					ids.add(target.sessionId);
					links.set(JSON.stringify([target.sessionId, target.threadId]), definition.name);
				}
			}
			return { ids: [...ids], links, project: selected };
		});
		const changed = observableSignalFromEvent(this, sessions.onDidChangeSessions);
		const resolving = observableValue(this, false);
		this._register(autorun(reader => {
			const selection = members.read(reader);
			if (!selection) return;
			const missing = selection.ids.filter(key => !sessions.getSession(key));
			resolving.set(!!missing.length && !!sessions.resolveSessions);
			if (missing.length) void sessions.resolveSessions?.(missing).catch(error => {
				if (selection === members.get()) notifications.error(error);
			}).finally(() => { if (selection === members.get()) resolving.set(false); });
		}));
		this._register(autorunWithStore((reader, store) => {
			if (this.projectId.read(reader) && symphony.available) store.add(symphony.watch());
		}));
		let targets = new Map<string, WorkflowTarget>();
		this._register(autorun(reader => {
			const selection = members.read(reader);
			if (!selection) {
				targets.clear();
				this.snapshot = undefined;
				this.body.replaceChildren();
				return;
			}
			const { id } = selection.project;
			changed.read(reader);
			const state = symphony.state.read(reader);
			const project = state.projects.find(item => item.projectRecord.id === id);
			const issues = projectIssues(state.conversations, project);
			const rows: ProjectThread[] = [];
			const owned = new Set<string>();
			for (const issue of issues) {
				if (issue.projectId !== id) continue;
				if (issue.sessionId && issue.threadId) owned.add(JSON.stringify([issue.sessionId, issue.threadId]));
				rows.push({
					target: { type: 'issue', projectId: id, jobId: issue.id },
					title: issue.title, group: issueGroup(issue), updated: issue.updatedAtMs ?? issue.createdAtMs ?? 0,
					detail: issue.identifier,
				});
			}
			const direct = new Set(selection.project.sessionIds);
			for (const sessionId of selection.ids) {
				const session = sessions.getSession(sessionId);
				if (!session || getSessionWindowMode(session) !== 'code' || session.isArchived.read(reader)) continue;
				for (const chat of session.chats.read(reader)) {
					const threadId = chat.threadId;
					const key = JSON.stringify([sessionId, threadId]);
					if (owned.has(key) || chat.isArchived.read(reader) || !direct.has(sessionId) && !selection.links.has(key)) continue;
					rows.push({
						target: { type: 'session', sessionId, threadId },
						title: chat.title.read(reader) || session.title.read(reader),
						group: sessionGroup((chat.management.read(reader) ?? session.management.read(reader))?.status),
						updated: chat.updatedAt.read(reader)?.getTime() ?? session.updatedAt.read(reader)?.getTime() ?? 0,
						detail: selection.links.get(key),
					});
				}
			}
			rows.sort((a, b) => b.updated - a.updated);
			targets = new Map(rows.map(row => [JSON.stringify(row.target), row.target]));
			this.render(rows, layout.read(reader), resolving.read(reader) || symphony.available && !state.loaded && !state.error);
		}));
		this._register(addDisposableListener(this.body, 'click', event => {
			const key = (event.target as HTMLElement).closest<HTMLElement>('[data-task]')?.dataset.task;
			const target = key && targets.get(key);
			if (!target || !members.get()) return;
			const open = target.type === 'session'
				? view.openSession(target.sessionId, target.threadId, { reveal: 'code' })
				: commands.executeCommand('sessions.open.symphonyIssue', target.projectId, target.jobId);
			void open.catch(error => notifications.error(error));
		}));
	}

	override get partTitleProjection(): PartTitleProjection { return { actions: this.tools }; }

	private render(rows: readonly ProjectThread[], layout: Layout, loading: boolean): void {
		const snapshot = JSON.stringify([rows, layout, !rows.length && loading]);
		if (snapshot === this.snapshot) return;
		this.snapshot = snapshot;
		const document = this.body.ownerDocument;
		const active = getActiveElement(document) as HTMLElement;
		const focus = this.body.contains(active) ? active.dataset.task : undefined;
		this.body.classList.toggle('ash-task-list', layout === 'list');
		this.body.classList.toggle('ash-project-kanban', layout === 'board' && !!rows.length);
		const content = document.createDocumentFragment();
		let restore: HTMLButtonElement | undefined;
		if (!rows.length) {
			content.append(h(document, 'p', { className: 'ash-projects-muted', attributes: { role: 'status' } },
				loading ? localize('projects.loadingThreads', 'Loading threads…') : localize('projects.noThreads', 'No threads in this project yet.')));
		}
		for (const [key, label] of Object.entries(taskGroups)) {
			const items = rows.filter(row => row.group === key);
			if (!items.length) continue;
			const list = h(document, 'ul', { attributes: { 'aria-label': label, 'data-column': layout === 'list' ? '0' : key, 'data-row': '0' } });
			content.append(h(document, 'section', {},
				h(document, 'h2', {}, label, h(document, 'span', {}, String(items.length))), list));
			for (const row of items) {
				const task = JSON.stringify(row.target);
				const card = h(document, 'button', { className: 'ash-task-card', attributes: { type: 'button', 'data-task': task } },
					h(document, 'span', {}, row.title));
				if (row.detail) card.append(h(document, 'small', {}, row.detail));
				if (task === focus) restore = card;
				list.append(h(document, 'li', {}, card));
			}
		}
		this.body.replaceChildren(content);
		this.scroll.layout();
		restore?.focus({ preventScroll: true });
	}
}
