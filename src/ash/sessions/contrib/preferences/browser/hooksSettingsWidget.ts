import { h } from '../../../../base/browser/dom.js';
import { Event } from '../../../../base/common/event.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IProjectService } from '../../../../platform/projects/common/projectService.js';
import { HooksManagementWidget } from '../../../../workbench/contrib/chat/browser/aiCustomization/hooksManagementWidget.js';
import { SettingsPageRenderer } from '../../../../workbench/contrib/preferences/browser/settingsRenderers.js';
import type { SettingsSectionReference, SettingsTreeNode } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { ISessionsService } from '../../../services/sessions/browser/sessionsService.js';
import { projectFolders } from '../../chat/browser/sessionWorkspaceProjects.js';

export class HooksSettingsWidget extends SettingsPageRenderer<SettingsSectionReference> {
	readonly categoryId = 'hooks';
	readonly onDidChange = Event.None;
	private readonly domNode: HTMLElement;
	private widget: HooksManagementWidget | undefined;

	constructor(
		document: Document,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IProjectService private readonly projects: IProjectService,
		@ISessionsService private readonly sessions: ISessionsService,
	) {
		super();
		this.domNode = h(document, 'div');
	}

	protected override buildNodes(): readonly SettingsTreeNode<SettingsSectionReference>[] {
		return [this.retainSection({ id: 'sessions.hooks', title: localize('sessions.settings.hooks', 'Hooks'), description: localize({ bundle: 'ash.settings', key: 'hooks.aria' }, 'Agent Hooks') }, this.domNode)];
	}

	override setVisible(visible: boolean): void {
		const mounted = visible && this.domNode.isConnected;
		if (mounted && !this.widget) {
			this.widget = this._register(this.instantiation.createInstance(HooksManagementWidget, this.domNode, {
				embedded: true,
				session: {
					onDidChange: this.sessions.onDidChange,
					getId: () => {
						// Settings covers the chat surface while retaining its selected Code session.
						const selected = this.sessions.activeSelection;
						return selected?.kind === 'session' && selected.active.session.kind === 'code'
							? selected.active.session.sessionId : undefined;
					},
				},
				projects: {
					onDidChange: this.projects.onDidChange,
					list: async () => {
						const summaries = await this.projects.list('code');
						const projects = await Promise.all(summaries.filter(project => !project.archived).map(project =>
							project.folders ? project : this.projects.read(project.id, 'code')));
						return projects.filter(project => !project.archived).map(project => ({
							id: project.id,
							name: project.name,
							folders: projectFolders(project),
						}));
					},
				},
				editorTarget: 'modalGroup',
			}));
		}
		this.widget?.setVisible(mounted);
	}

	setControlsContainer(container: HTMLElement | undefined): void {
		this.widget?.setControlsContainer(container);
	}

	focus(): void {
		this.widget?.focus();
	}
}
