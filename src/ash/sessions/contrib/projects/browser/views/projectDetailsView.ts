import { observableValue, derived, type IObservable } from '../../../../../base/common/observable.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ViewPane, type IViewPaneOptions } from '../../../../../workbench/browser/parts/views/viewPane.js';
import { type IProjectsViewService, selectedProjectSummary } from '../../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import '../media/projectDetails.css';

/** The dock owns tab selection. Only its visible pane observes the opened Code project. */
export abstract class ProjectDetailsView extends ViewPane {
	protected readonly projectId: IObservable<string | undefined>;

	protected constructor(parent: HTMLElement, options: IViewPaneOptions, projects: IProjectsViewService, keys: IContextKeyService) {
		super(parent, options);
		this.contentElement.classList.add('ash-project-details');
		this.contentElement.tabIndex = -1;
		this._register(keys.createScoped(this.contentElement)).createKey('sessionsProjectsFocused', true);
		const visible = observableValue(this, this.isBodyVisible());
		this._register(this.onDidChangeBodyVisibility(value => visible.set(value)));
		this.projectId = derived(reader => {
			if (!visible.read(reader)) return undefined;
			const state = projects.state.read(reader);
			return state.scope === 'code' ? selectedProjectSummary(state)?.id : undefined;
		});
	}

	override focus(): void { this.contentElement.focus(); }
}
