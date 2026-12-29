import { getActiveElement, h } from '../../../../../base/browser/dom.js';
import { Button, type IButtonOptions } from '../../../../../base/browser/ui/button/button.js';
import { ScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun, autorunWithStore, type IReader } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import type { IViewPaneOptions } from '../../../../../workbench/browser/parts/views/viewPane.js';
import { ProjectDetailsView } from './projectDetailsView.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ILearningService } from '../../../../../platform/learning/common/learningService.js';
import { openProjectKnowledge } from '../../../learning/common/learning.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IProjectsViewService } from '../../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import type { CatalogProjectMemoryMode } from '../../../../../workbench/contrib/sessions/browser/views/sessionsCatalogList.js';
import { IProjectDialogService } from '../projectDialogService.js';
import { ProjectMaterials } from '../projectMaterials.js';

export function projectKnowledgeAction(services: IInstantiationService, project: { id: string; archived: boolean; } | undefined, isCurrent: () => boolean): (() => void) | undefined {
	if (!project || project.archived || !services.getOptional(ILearningService)) return undefined;
	return () => {
		if (isCurrent()) void services.get(ICommandService).executeCommand(openProjectKnowledge, project.id);
	};
}

/** Shared by Chat's overview and the Code context panel. */
export class ProjectContextSections {
	constructor(private readonly domNode: HTMLElement, private readonly content: DisposableStore) { }

	private button(parent: HTMLElement, options: IButtonOptions, key?: string): Button {
		const button = this.content.add(new Button(parent, { ...defaultButtonStyles, presentation: 'secondary', ...options }));
		if (key) {
			button.element.dataset.projectControl = key;
		}
		return button;
	}

	renderProjectMemory(section: HTMLElement, openMemory: (() => void) | undefined, mode?: CatalogProjectMemoryMode, knowledge?: () => void): void {
		const document = section.ownerDocument;
		section.hidden = false;
		section.setAttribute('aria-label', localize('projects.projectMemories', 'Project memory'));
		const heading = h(document, 'div', { className: 'ash-projects-section-heading' },
			h(document, 'h2', {}, localize('projects.memoryHeading', 'Memory')));
		this.button(heading, { label: localize('projects.viewMemory', 'View memory'), size: 'small', enabled: !!openMemory, onClick: openMemory }, 'memory');
		if (knowledge) this.button(heading, { label: localize('learning.viewProject', 'View knowledge'), size: 'small', onClick: knowledge }, 'knowledge');
		section.append(heading);
		if (mode) section.append(h(document, 'p', { className: 'ash-projects-muted' },
			mode === 'default' ? localize('projects.defaultMemory', 'Default memory') : localize('projects.projectOnlyMemory', 'Project-only memory')));
	}

	renderProjectInstructions(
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
				icon: description ? Lxicon.edit : Lxicon.addLarge,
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
}

/** Project instructions, memory and sources share the same project revision. */
export class ProjectContextView extends ProjectDetailsView {
	constructor(
		parent: HTMLElement, options: IViewPaneOptions,
		@IContextKeyService keys: IContextKeyService,
		@IProjectsViewService projects: IProjectsViewService,
		@IProjectDialogService dialogs: IProjectDialogService,
		@IInstantiationService services: IInstantiationService,
		@INotificationService notifications: INotificationService,
	) {
		super(parent, options, projects, keys);
		this._register(autorunWithStore((reader, store) => {
			const id = this.projectId.read(reader);
			if (!id) return;
			const document = this.contentElement.ownerDocument;
			const parent = h(document, 'div', { className: 'ash-project-context', properties: { tabIndex: -1 } });
			this.contentElement.append(parent);
			store.add(toDisposable(() => parent.remove()));
			const scroll = store.add(new ScrollableElement(parent, { direction: 'vertical', tabIndex: -1 }));
			scroll.element.classList.add('ash-projects-detail-content');
			const card = h(document, 'div', { className: 'ash-projects-detail-card' });
			scroll.append(card);
			const content = store.add(new DisposableStore());
			const sections = new ProjectContextSections(parent, content);
			const materials = store.add(services.createInstance(ProjectMaterials, parent, (message: string) => notifications.error(message)));
			store.add(toDisposable(() => dialogs.close(parent)));
			const isCurrent = (reader?: IReader) => {
				return !store.isDisposed && this.projectId.read(reader) === id;
			};
			const restore = (key: string) => {
				const control = [...card.querySelectorAll<HTMLElement>('[data-project-control]')].find(node => node.dataset.projectControl === key);
				(control ?? parent).focus({ preventScroll: true });
			};
			store.add(autorun(reader => {
				const { selected, busy } = projects.state.read(reader);
				if (!isCurrent(reader) || selected?.id !== id) return;
				materials.setProject('local:' + id, materials.directory.read(reader));
				const focus = getActiveElement(document) as HTMLElement;
				const key = card.contains(focus) ? focus.dataset.projectControl : undefined;
				content.clear();
				const instructions = h(document, 'div', { className: 'ash-projects-instructions-content' },
					sections.renderProjectInstructions(selected.description, () => {
						if (isCurrent()) dialogs.showChatProjectDialog(parent, () => restore('instructions'), { project: selected, instructionsOnly: true });
					}));
				const memory = h(document, 'section', { className: 'ash-projects-memory-content' });
				sections.renderProjectMemory(memory, () => dialogs.showProjectMemories(parent,
					{ localProjectId: id }, isCurrent, () => restore('memory')));
				const files = h(document, 'div', { className: 'ash-projects-file-content' });
				files.append(materials.renderLocal(files, selected, busy, isCurrent, content, localize('projects.sources', 'Sources')));
				card.replaceChildren(instructions, memory, files);
				if (selected.repositoryUrls?.length) {
					card.append(h(document, 'section', { className: 'ash-project-repositories' },
						h(document, 'div', { className: 'ash-projects-section-heading' },
							h(document, 'h2', {}, localize('projects.repositories', 'Repositories'))),
						...selected.repositoryUrls.map(url => h(document, 'p', { className: 'ash-projects-description' }, url))));
				}
				if (key) restore(key);
			}));
		}));
	}
}
