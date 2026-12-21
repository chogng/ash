import { IMenuService } from '../../../../platform/actions/common/actions.js';
import type { ContextMenuAnchor, IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { equals } from '../../../../base/common/arrays.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { Menus } from '../../../browser/menus.js';
import { ProjectCatalog } from '../../projects/browser/views/projectCatalog.js';
import { symphonyIcon } from './symphonyDisplay.js';
import { SymphonyProjectCommands, SymphonyProjectPinnedContext } from './symphonyProjectCommands.js';
import { ISymphonyService, projectIssueCounts, sortedProjects, type SymphonyProject, type SymphonySidebarPreferences } from './symphonyService.js';

export function createSymphonyProjectMenu(context: IContextKeyService, menus: IContextMenuService, symphony: ISymphonyService) {
	const pinned = SymphonyProjectPinnedContext.bindTo(context);
	return (project: SymphonyProject, anchor: ContextMenuAnchor, menuTarget?: IContextMenuDelegate['menuTarget']): void => {
		pinned.set(symphony.sidebarPreferences.get().pinned.includes(project.id));
		menus.showContextMenu({
			menuId: Menus.SymphonyProjectContext, contextKeyService: context, menuActionOptions: { arg: project.id },
			getAnchor: () => anchor, menuTarget, autoSelectFirstItem: !('x' in anchor), iconPlacement: 'none',
		});
	};
}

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
		@IMenuService menuService: IMenuService,
		@IContextMenuService menus: IContextMenuService,
		@IContextKeyService context: IContextKeyService,
		@ICommandService commands: ICommandService,
	) {
		super(parent, menus, menuService, context, {
			emptyDescription: localize('symphony.welcomeDescription', 'Create a project to add issues or pull them from GitHub.'),
			create: () => commands.executeCommand(SymphonyProjectCommands.create),
			sortOrder: () => symphony.sidebarPreferences.get().sortOrder,
			sort: order => symphony.setProjectSortOrder(order),
		});
		const document = parent.ownerDocument;
		const showMenu = createSymphonyProjectMenu(this._register(context.createScoped(this.element)), menus, symphony);
		const summaries = new Map<string, { open: HTMLElement; labels: HTMLElement[]; }>();
		let rendered: { projects: readonly SymphonyProject[]; preferences: SymphonySidebarPreferences; query: string; } | undefined;
		this._register(autorun(reader => {
			const state = symphony.state.read(reader);
			if (!state.canCreateProject || state.project) return;
			this.create.enabled = !state.loading;
			const preferences = symphony.sidebarPreferences.read(reader);
			const query = this.query.read(reader);
			const counts = projectIssueCounts(state.projects, state.conversations);
			const update = (id: string, open: HTMLElement, labels: HTMLElement[]) => {
				const values = issueCountLabels(counts.get(id)!);
				if (values.every((value, index) => labels[index].textContent === value)) return;
				values.forEach((value, index) => labels[index].textContent = value);
				open.setAttribute('aria-description', values.join(' · '));
			};
			// Polls rebuild the boards, but reuse the catalog records. Keep the focused controls mounted.
			if (rendered && rendered.preferences === preferences && rendered.query === query
				&& equals(rendered.projects, state.projects, (a, b) => a.projectRecord === b.projectRecord)) {
				for (const [id, { open, labels }] of summaries) update(id, open, labels);
				return;
			}
			summaries.clear();
			rendered = { projects: state.projects, preferences, query };
			const matches = sortedProjects(state.projects, preferences, query);
			const focused = this.focusedRow();
			this.content.clear();
			this.feedback.replaceChildren();
			this.empty.hidden = !!state.projects.length;
			this.body.hidden = !this.empty.hidden;
			if (state.projects.length) this.renderCards(matches, project => {
				const { id, projectRecord } = project;
				const { card, open, text, date } = this.createCard(id, projectRecord.name, projectRecord.updatedAtMs ?? projectRecord.createdAtMs, symphonyIcon);
				const metadata = h(document, 'span', { className: 'ash-symphony-project-meta' });
				if (date) metadata.append(date);
				const labels = [h(document, 'span'), h(document, 'span'), h(document, 'span')];
				metadata.append(...labels);
				text.append(metadata);
				summaries.set(projectRecord.id, { open, labels });
				update(projectRecord.id, open, labels);
				this.content.add(addDisposableListener(open, 'click', () => {
					symphony.selectProject(id);
					focusBoard();
				}));
				const actions = h(document, 'div', {
					className: 'ash-project-card-actions', attributes: { role: 'group', 'aria-label': projectRecord.name },
				});
				card.append(actions);
				const more = this.content.add(new Button(actions, {
					...defaultButtonStyles, presentation: 'quiet', icon: Lxicon.ellipsis, iconOnly: true,
					label: localize('symphony.moreProjectActions', 'More project actions'),
					onClick: () => showMenu(project, more.element, { element: card, getExpandedTrigger: () => more.element }),
				}));
				more.element.setAttribute('aria-haspopup', 'menu');
				more.element.setAttribute('aria-expanded', 'false');
				const pinned = preferences.pinned.includes(id);
				const pin = this.content.add(new Button(actions, {
					...defaultButtonStyles, presentation: 'quiet', icon: pinned ? Lxicon.pinFilled : Lxicon.pin, iconOnly: true,
					label: pinned ? localize('symphony.unpinProject', 'Unpin') : localize('symphony.pinProject', 'Pin'),
					onClick: () => symphony.setProjectPinned(id, !pinned),
				}));
				pin.checked = pinned;
				this.bindCardMenu(open, () => showMenu(project, open, { element: card }));
				return card;
			});
			if (focused && !this.restoreRowFocus(focused)) this.focus();
		}));
	}
}
