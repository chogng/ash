import { structuralEquals } from '../../../../base/common/equals.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { SymphonyIssueSettingChange } from '../../../../platform/symphony/common/symphonyService.js';
import type { SettingsSectionContext } from '../../../../workbench/contrib/preferences/browser/settingsTree.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import type { ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';
import { SymphonyDialogs } from './symphonyDialogs.js';
import { configurableSources, ISymphonyService, type SymphonyProject, type SymphonyRepositorySource } from './symphonyService.js';

const issueGroups = {
	sync: localize('symphony.issueSync', 'Issue sync'),
	dispatch: localize('symphony.taskDispatch', 'Task dispatch'),
	review: localize('symphony.reviewAndMerge', 'Review and merge'),
};

class IssueSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'symphony';
	readonly groupId = null;
	readonly description = '';
	readonly keywords = ['Symphony', 'Issue', localize('symphony.title', 'Symphony')];
	readonly help = localize('symphony.issueSettingsHelp', 'Use Tab to move between settings and Space to change a switch. Press Enter to save a numeric limit. Focus the question mark for the rework range. Sync applies to connected sources. Project assignments and repository settings take precedence.');
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly watching = this._register(new MutableDisposable<DisposableStore>());
	private validation: { value: string; message: string; } | undefined;

	constructor(
		private readonly group: keyof typeof issueGroups,
		@ISymphonyService private readonly symphony: ISymphonyService,
		@ITeamsManagementService private readonly teams: ITeamsManagementService,
		@INotificationService private readonly notifications: INotificationService,
	) { super(); }

	get itemId(): string { return 'sessions.symphony.' + this.group; }
	get title(): string { return issueGroups[this.group]; }

	setVisible(visible: boolean): void {
		if (!visible) { this.watching.clear(); return; }
		if (this.watching.value || !this.symphony.available) return;
		const store = this.watching.value = new DisposableStore();
		let previous = this.symphony.state.get();
		store.add(this.symphony.state.onDidChange(state => {
			const changed = previous.loaded !== state.loaded || previous.error !== state.error || previous.canCreateProject !== state.canCreateProject
				|| !structuralEquals(previous.issueSettings, state.issueSettings);
			previous = state;
			if (changed) this.changed.fire();
		}));
		if (this.group === 'dispatch') {
			store.add(this.teams.teams.onDidChange(() => this.changed.fire()));
			void this.teams.refresh().catch(() => {
				if (!store.isDisposed && this.symphony.state.get().canCreateProject) this.notifications.error(localize('symphony.teamsUnavailable', 'Could not refresh teams.'));
			});
		}
		store.add(this.symphony.watch());
	}

	private save(change: SymphonyIssueSettingChange): void {
		void this.symphony.updateIssueSetting(change).catch(error => {
			if (!isCancellationError(error)) this.notifications.error(error);
		}).finally(() => { if (!this.isDisposed) this.changed.fire(); });
	}

	get fields(): readonly ManagementFormField[] {
		const state = this.symphony.state.get();
		const settings = state.issueSettings;
		const enabled = !!settings && state.canCreateProject;
		const toggle = (type: 'autoSync' | 'autoFetchLabels' | 'autoDispatch' | 'useIssueWorktrees' | 'independentReview' | 'mergeAfterTests' | 'confirmBeforeMerge', label: string, description?: string): ManagementFormField => ({
			id: type, nodeId: 'sessions.symphony.' + type, kind: 'boolean', label, description,
			enabled: enabled && (type !== 'confirmBeforeMerge' || !!settings?.mergeAfterTests),
			value: settings?.[type] ?? false, setValue: value => this.save({ type, value }),
		});

		const limitField = (type: 'maxConcurrentAgents' | 'maxReworkRounds', label: string, min: number, max: number): Extract<ManagementFormField, { kind: 'text'; }> => ({
			id: type, nodeId: 'sessions.symphony.' + type, kind: 'text', label,
			enabled, inputType: 'number', placeholder: min + '–' + max, commitOnChange: true, validationMessage: this.validation?.message,
			value: this.validation?.value ?? settings?.[type].toString() ?? '',
			setValue: value => {
				const limit = Number(value);
				if (!value.trim() || !Number.isInteger(limit) || limit < min || limit > max) {
					this.validation = { value, message: localize('symphony.invalidLimit', 'Enter a whole number from {0} to {1}.', min, max) };
					this.changed.fire();
					return;
				}
				this.validation = undefined;
				this.save({ type, value: limit });
			},
		});

		switch (this.group) {
			case 'sync': {
				const interval = settings?.intervalMinutes;
				const status = !this.symphony.available ? localize('symphony.backendUnavailable', 'This host does not support the built-in Symphony scheduler.')
					: state.error ?? (!state.loaded ? localize('symphony.loadingSettings', 'Loading issue settings…')
						: !state.canCreateProject ? localize('symphony.projectsUnavailable', 'Symphony projects are unavailable on this connection.') : '');
				return [
					toggle('autoSync', localize('symphony.autoSync', 'Automatic sync'), localize('symphony.syncHint', 'Check GitHub for changes at the selected interval. Saving an issue sends changes immediately, even when automatic sync is off.')),
					{
						id: 'intervalMinutes', nodeId: 'sessions.symphony.intervalMinutes', kind: 'select', label: localize('symphony.syncInterval', 'Sync interval'),
						enabled: enabled && !!settings?.autoSync, value: interval?.toString(),
						options: [...new Set([5, 10, 15, 30, 60, ...(interval ? [interval] : [])])].sort((a, b) => a - b)
							.map(minutes => ({ value: String(minutes), label: localize('symphony.syncMinutes', 'Every {0} minutes', minutes) })),
						setValue: value => this.save({ type: 'intervalMinutes', value: Number(value) }),
					},
					toggle('autoFetchLabels', localize('symphony.autoFetchLabels', 'Fetch labels automatically'), localize('symphony.autoFetchLabelsHint', 'Load all repository labels when choosing which issues to pull.')),
					{ id: 'status', kind: 'status', text: status, error: !!state.error },
				];
			}
			case 'dispatch': {
				const teamId = settings?.teamId ?? '';
				const options = this.teams.teams.get().filter(team => team.status === 'active').map(team => ({ value: team.teamId, label: team.name }));
				if (teamId && !options.some(option => option.value === teamId)) options.push({ value: teamId, label: localize('symphony.teamUnavailable', 'Unavailable team') });
				return [
					toggle('autoDispatch', localize('symphony.autoDispatch', 'Assign issues automatically'), localize('symphony.dispatchHint', 'Automatically assign pending issues to agents.')),
					{
						id: 'teamId', nodeId: 'sessions.symphony.teamId', kind: 'select', label: localize('symphony.executionTeam', 'Execution team'),
						description: localize('symphony.teamHint', 'Used when the project has no team or Bots assigned.'),
						enabled, value: teamId, options: [{ value: '', label: localize('symphony.defaultAgent', 'Default agent') }, ...options],
						setValue: value => this.save({ type: 'teamId', value: value || null }),
					},
					limitField('maxConcurrentAgents', localize('symphony.maxTasks', 'Maximum concurrent tasks'), 1, 32),
					toggle('useIssueWorktrees', localize('symphony.useIssueWorktrees', 'Create a worktree for each issue'), localize('symphony.issueWorktreesHint', 'Built-in workflows keep changes separate. When off, new tasks share the project folder.')),
				];
			}
			case 'review': {
				const maxRounds = 10;
				return [
					toggle('independentReview', localize('symphony.independentReview', 'Independent code review')),
					{
						...limitField('maxReworkRounds', localize('symphony.maxReworkRounds', 'Maximum rework rounds'), 0, maxRounds),
						description: localize('symphony.maxReworkRoundsHint', 'Limit automatic rework per issue after review feedback or failed checks.'),
						help: {
							label: localize('symphony.reworkRangeHelp', 'About rework rounds'),
							content: localize('symphony.reworkRange', 'Choose 0–{0} rounds.\nSet to 0 to turn off automatic rework.', maxRounds),
						},
					},
					toggle('mergeAfterTests', localize('symphony.mergeAfterTests', 'Allow merging after tests pass'), localize('symphony.mergeHint', 'Built-in workflows instruct the agent to wait for passing tests. When off, only a person may merge.')),
					toggle('confirmBeforeMerge', localize('symphony.confirmBeforeMerge', 'Require human confirmation before merging')),
				];
			}
		}
	}
}

for (const group of ['sync', 'dispatch', 'review'] as const) {
	registerSettingsSection({
		id: 'sessions.symphony.' + group, categoryId: 'symphony', host: 'sessions',
		accessibleViewProviderId: AccessibleViewProviderId.Symphony,
		accessibilityVerbositySettingId: AccessibilityVerbositySettingId.Symphony,
		createForm: (instantiation, _context, owner) => owner.add(instantiation.createInstance(IssueSettingsModel, group)),
	});
}

class SymphonySettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'symphony';
	readonly itemId = 'sessions.symphony.workflows';
	readonly groupId = null;
	readonly hideInnerTitle = true;
	readonly loadForSearch = true;
	readonly title = localize('symphony.connectedRepositories', 'Connected repositories');
	readonly description = '';
	readonly keywords = ['Symphony', 'GitHub', localize('symphony.title', 'Symphony')];
	readonly help = localize('symphony.settingsHelp', 'Use Tab to reach a connected repository and configure sync and dispatch.');
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly watching = this._register(new MutableDisposable<DisposableStore>());
	private dialogs: SymphonyDialogs | undefined;

	constructor(
		private readonly context: SettingsSectionContext,
		@ISymphonyService private readonly symphony: ISymphonyService,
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
		store.add(this.symphony.watch());
	}

	get fields(): readonly ManagementFormField[] {
		const state = this.symphony.state.get();
		return [
			{
				id: 'projects', kind: 'list', label: this.title, projectRows: true, actionsEnabled: !state.loading,
				rows: state.projects.flatMap(project => this.rows(project))
			},
		];
	}

	private get forms(): SymphonyDialogs {
		return this.dialogs ??= this._register(this.instantiation.createInstance(SymphonyDialogs));
	}

	private rows(project: SymphonyProject): ManagementFormListRow[] {
		const record = project.projectRecord;
		const id = 'sessions.symphony.project.' + encodeURIComponent(record.id);
		const host = this.context.overlayContainer ?? this.context.container;
		const group = { id: id + '.group', label: record.name };
		return configurableSources(project).map(source => ({
			nodeId: id + '.workflow.' + encodeURIComponent(source.id), group, label: source.repository, description: sourceSummary(source),
			actions: [{
				label: localize('symphony.configure', 'Configure'), ariaLabel: localize('symphony.configureSource', 'Configure {0} in {1}', source.repository, record.name),
				run: async () => { await this.forms.sourceSettings(host, source); },
			}],
		}));
	}
}

function sourceSummary(source: SymphonyRepositorySource): string {
	const parts = [source.enabled ? localize('symphony.dispatchEnabled', 'Dispatch active') : localize('symphony.dispatchPaused', 'Dispatch paused')];
	if (source.requiredLabels.length) parts.push(localize('symphony.selectedLabels', 'Labels: {0}', source.requiredLabels.join(', ')));
	const minutes = source.automation.intervalMinutes;
	parts.push(minutes ? localize('symphony.syncMinutes', 'Every {0} minutes', minutes) : localize('symphony.manualSync', 'On demand'),
		source.automation.autoDispatch ? localize('symphony.autoDispatch', 'Assign issues automatically') : localize('symphony.keepTodo', 'Keep in To do'));
	parts.push(source.directory);
	if (source.error) parts.push(source.error);
	return parts.join(' · ');
}

registerSettingsSection({
	id: 'sessions.symphony.workflows', categoryId: 'symphony', host: 'sessions',
	accessibleViewProviderId: AccessibleViewProviderId.Symphony,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.Symphony,
	createForm: (instantiation, context, owner) => owner.add(instantiation.createInstance(SymphonySettingsModel, context)),
});
