import { addDisposableListener, getActiveElement, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, type DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { ChatListGroup } from '../../chat/browser/chatListModel.js';
import type { ProjectsActions } from './projectsActions.js';
import { IProjectsViewService, type ProjectsState } from './projectsViewService.js';

export class ProjectsList extends Disposable {
	constructor(private readonly body: HTMLElement, private readonly actions: ProjectsActions,
		@IProjectsViewService private readonly projects: IProjectsViewService,
	) {
		super();
		this._register(addDisposableListener(body, 'keydown', event => this.navigateArchivedProjects(event)));
	}

	focusArchivedProject(): boolean {
		const button = this.body.querySelector<HTMLButtonElement>('button[data-project-control^="restore:"]:not(:disabled)');
		button?.focus();
		return !!button;
	}

	renderArchivedProjects(state: ProjectsState, groups: readonly ChatListGroup[], query: string, content: DisposableStore): void {
		const document = this.body.ownerDocument;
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
			this.body.append(h(document, 'p', { attributes: { role: 'status' } }, query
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
			const button = content.add(new Button(row, {
				...defaultButtonStyles,
				label: localize('projects.restoreNamed', 'Unarchive {0}', project.title),
				icon: Lxicon.archive,
				onClick: () => {
					this.actions.restoreProject(project.restore);
				},
			}));
			button.enabled = !state.busy;
			button.element.dataset.projectControl = `restore:${project.id}`;
			list.append(row);
		}
		this.body.append(list);
	}

	renderLoading(): void {
		const document = this.body.ownerDocument;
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
		this.body.append(skeleton);
	}

	private navigateArchivedProjects(event: KeyboardEvent): void {
		if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const rows = Array.from(this.body.querySelectorAll<HTMLButtonElement>('button[data-project-control^="restore:"]:not(:disabled)'));
		const index = rows.indexOf(getActiveElement(this.body.ownerDocument) as HTMLButtonElement);
		if (index < 0) return;
		event.preventDefault();
		const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : index + (event.key === 'ArrowUp' ? -1 : 1);
		rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
	}
}
