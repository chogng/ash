import { structuralEquals } from '../../../../base/common/equals.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IPathService } from '../../../../platform/path/common/pathService.js';
import { createSshRemoteWorkspaceUri } from '../../../../platform/remote/common/remote.js';
import type { SymphonyWorkflow } from '../../../../platform/symphony/common/symphonyService.js';
import type { SettingsSectionContext } from '../../../../workbench/contrib/preferences/browser/settingsTree.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import type { ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { IAppServerRemoteAgentService } from '../../../../workbench/services/remote/common/appServerRemoteAgentService.js';
import { SymphonyDialogs } from './symphonyDialogs.js';
import { configurableWorkflows, ISymphonyService, sourceName, type SymphonyProject, type SymphonyViewState } from './symphonyService.js';

class SymphonySettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'symphony';
	readonly itemId = 'sessions.symphony.workflows';
	readonly groupId = null;
	readonly hideInnerTitle = true;
	readonly loadForSearch = true;
	readonly title = localize('symphony.projectWorkflows', 'Project workflows');
	readonly description = '';
	readonly keywords = ['Symphony', 'GitHub', 'WORKFLOW.md', localize('symphony.title', 'Symphony')];
	readonly help = localize('symphony.settingsHelp', 'Choose the initial workflow for new issues. Use Tab to reach each project. Add a Markdown file or configure dispatch. Pull issues on the project board first to configure GitHub sync.');
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly watching = this._register(new MutableDisposable<DisposableStore>());
	private dialogs: SymphonyDialogs | undefined;

	constructor(
		private readonly context: SettingsSectionContext,
		@ISymphonyService private readonly symphony: ISymphonyService,
		@IAppServerRemoteAgentService private readonly remote: IAppServerRemoteAgentService,
		@IPathService private readonly paths: IPathService,
		@INotificationService private readonly notifications: INotificationService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) { super(); }

	setVisible(visible: boolean): void {
		if (!visible) { this.watching.clear(); return; }
		if (this.watching.value || !this.symphony.available) return;
		const store = this.watching.value = new DisposableStore();
		// A conversation update must not rebuild the settings tree or disturb keyboard focus.
		let previous = this.symphony.state.get();
		store.add(this.symphony.state.onDidChange(state => {
			const changed = previous.loaded !== state.loaded || previous.loading !== state.loading || previous.error !== state.error
				|| !structuralEquals(previous.projects, state.projects);
			previous = state;
			if (changed) this.changed.fire();
		}));
		store.add(this.remote.onDidChangeConnection(() => this.changed.fire()));
		store.add(this.symphony.watch());
	}

	get fields(): readonly ManagementFormField[] {
		const state = this.symphony.state.get();
		return [
			{
				id: 'refresh', nodeId: this.itemId, kind: 'action', presentation: 'setting', label: this.title, description: this.status(state),
				actionLabel: localize('symphony.refreshWorkflows', 'Refresh'), enabled: this.symphony.available && !state.loading, run: () => this.symphony.refresh()
			},
			{
				id: 'projects', kind: 'list', label: this.title, projectRows: true, actionsEnabled: !state.loading,
				rows: state.projects.flatMap(project => this.rows(project))
			},
		];
	}

	private status(state: SymphonyViewState): string {
		if (!this.symphony.available) return localize('symphony.backendUnavailable', 'This host does not support the built-in Symphony scheduler.');
		if (state.error) return state.error;
		if (!state.loaded) return localize('symphony.loadingProjects', 'Loading projects…');
		if (!state.canCreateProject) return localize('symphony.projectsUnavailable', 'Symphony projects are unavailable on this connection.');
		if (!state.projects.length) return localize('symphony.noWorkflowProjects', 'Create a project in Symphony to add workflow files and manage GitHub sync.');
		return localize('symphony.workflowSources', 'Add Markdown files here. GitHub sync settings appear after the first pull on the project board.');
	}

	private get forms(): SymphonyDialogs {
		return this.dialogs ??= this._register(this.instantiation.createInstance(SymphonyDialogs));
	}

	private rows(project: SymphonyProject): ManagementFormListRow[] {
		const record = project.projectRecord;
		const id = 'sessions.symphony.project.' + encodeURIComponent(record.id);
		const host = this.context.overlayContainer ?? this.context.container;
		const group = { id: id + '.group', label: record.name };
		const rows: ManagementFormListRow[] = [{
			nodeId: id, group, label: localize('symphony.workflowFiles', 'Markdown workflows'), description: project.directory,
			actions: [{
				label: localize('symphony.addWorkflow', 'Add workflow file'),
				ariaLabel: localize('symphony.addToProject', 'Add workflow file to {0}', record.name),
				run: async () => { await this.forms.addWorkflow(host, record); },
			}],
		}];
		for (const source of configurableWorkflows(project)) {
			const name = source.repository ?? source.path;
			const actions: ManagementFormListRow['actions'][number][] = [];
			const connection = this.remote.connection;
			const open = this.context.openResource;
			if (!source.builtin && open && connection && connection.kind !== 'remote') {
				actions.push({
					label: localize('symphony.openFile', 'Open file'), ariaLabel: localize('symphony.openWorkflowFile', 'Open {0}', source.path),
					run: async () => {
						try {
							const resource = connection.kind === 'ssh'
								? createSshRemoteWorkspaceUri(connection.host, source.path) : await this.paths.fileURI(source.path);
							await open(resource);
						} catch (error) {
							if (!isCancellationError(error)) this.notifications.error(error instanceof Error ? error : String(error));
						}
					},
				});
			}
			actions.push({
				label: localize('symphony.configure', 'Configure'), ariaLabel: localize('symphony.configureSource', 'Configure {0} in {1}', name, record.name),
				run: async () => { await this.forms.workflowSettings(host, record, source); },
			});
			rows.push({ nodeId: id + '.workflow.' + encodeURIComponent(source.id), group, label: sourceName(source), description: workflowSummary(source), actions });
		}
		return rows;
	}
}

function workflowSummary(source: SymphonyWorkflow): string {
	const parts = [source.enabled ? localize('symphony.dispatchEnabled', 'Dispatch active') : localize('symphony.dispatchPaused', 'Dispatch paused')];
	if (source.automation) {
		const minutes = source.automation.intervalMinutes;
		parts.push(minutes ? localize('symphony.syncMinutes', 'Every {0} minutes', minutes) : localize('symphony.manualSync', 'On demand'),
			source.automation.autoDispatch ? localize('symphony.autoDispatch', 'Dispatch automatically') : localize('symphony.keepTodo', 'Keep in To do'));
	}
	parts.push(source.path);
	if (source.error) parts.push(source.error);
	return parts.join(' · ');
}

registerSettingsSection({
	id: 'sessions.symphony.workflows', categoryId: 'symphony', host: 'sessions',
	accessibleViewProviderId: AccessibleViewProviderId.Symphony,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.Symphony,
	createForm: (instantiation, context, owner) => owner.add(instantiation.createInstance(SymphonySettingsModel, context)),
});
