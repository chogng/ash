import { equals } from '../../../../base/common/arrays.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ProjectCatalog } from '../../projects/browser/views/projectCatalog.js';
import { symphonyIcon } from './symphonyDisplay.js';
import { SymphonyProjectCommands } from './symphonyProjectCommands.js';
import { ISymphonyService, projectIssueCounts, sortedProjects, type SymphonyProject, type SymphonySidebarPreferences } from './symphonyService.js';

export function issueCountLabels({ pending, running, review }: { pending: number; running: number; review: number; }) {
	return [
		localize('symphony.projectPending', 'Pending {0}', pending),
		localize('symphony.projectRunning', 'Running {0}', running),
		localize('symphony.projectReview', 'Awaiting review {0}', review),
	];
}

export class SymphonyProjectList extends ProjectCatalog {
	get searchQuery(): string { return this.query.get(); }

	constructor(
		parent: HTMLElement, focusBoard: () => void,
		@ISymphonyService symphony: ISymphonyService,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextMenuService menus: IContextMenuService,
		@IContextKeyService context: IContextKeyService,
		@ICommandService commands: ICommandService,
	) {
		super(parent, instantiation, menus, context, {
			emptyDescription: localize('symphony.welcomeDescription', 'Create a project to add issues or pull them from GitHub.'),
			create: () => commands.executeCommand<void>(SymphonyProjectCommands.create),
			sort: order => symphony.setProjectSortOrder(order),
		});
		let rendered: { projects: readonly SymphonyProject[]; preferences: SymphonySidebarPreferences; query: string; } | undefined;
		this._register(autorun(reader => {
			const state = symphony.state.read(reader);
			if (!state.canCreateProject || state.project) return;
			this.canCreate.set(!state.loading);
			const preferences = symphony.sidebarPreferences.read(reader);
			this.sortOrder.set(preferences.sortOrder);
			const query = this.query.read(reader);
			const counts = projectIssueCounts(state.projects, state.conversations);
			// Polls rebuild the boards, but reuse the catalog records. Keep the focused controls mounted.
			if (rendered && rendered.preferences === preferences && rendered.query === query
				&& equals(rendered.projects, state.projects, (a, b) => a.projectRecord === b.projectRecord)) {
				for (const { id, projectRecord } of state.projects) {
					this.updateCardDetails(id, issueCountLabels(counts.get(projectRecord.id)!));
				}
				return;
			}
			rendered = { projects: state.projects, preferences, query };
			this.renderContent(!state.projects.length, () => {
				const matches = sortedProjects(state.projects, preferences, query);
				this.renderCards(matches, ({ id, projectRecord }) => {
					const pinned = preferences.pinned.includes(id);
					return {
						key: id, title: projectRecord.name, timestamp: projectRecord.updatedAtMs ?? projectRecord.createdAtMs,
						icon: symphonyIcon, pinned, details: issueCountLabels(counts.get(projectRecord.id)!),
						open: () => {
							symphony.selectProject(id);
							focusBoard();
						},
						togglePinned: () => commands.executeCommand<void>(pinned ? SymphonyProjectCommands.unpin : SymphonyProjectCommands.pin, id),
						actions: () => ({
							edit: () => commands.executeCommand<void>(SymphonyProjectCommands.edit, id),
							archive: () => commands.executeCommand<void>(SymphonyProjectCommands.archive, id),
							remove: () => commands.executeCommand<void>(SymphonyProjectCommands.remove, id),
						}),
					};
				});
			});
		}));
	}
}
