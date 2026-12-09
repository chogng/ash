import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IAgentModelsService } from '../../../../platform/models/common/agentModels.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { SettingsSectionField, SettingsSectionModel } from '../../../../workbench/services/preferences/common/preferences.js';
import { parseGitInstructions, sessionsPullRequestInstructions } from '../../../common/configuration.js';

export class GitInstructionsSettings extends Disposable implements SettingsSectionModel {
	readonly categoryId = 'git';
	readonly groupId = null;
	get title(): string { return localize('sessions.git.instructions', 'Instructions'); }
	get description(): string { return ''; }
	get help(): string {
		return localize('sessions.git.instructions.help', 'Use Tab to reach Commit instructions and Pull request instructions. Enter inserts a new line. Changes save when focus leaves the field. Commit instructions apply to generated commit messages. Pull request instructions apply when Ash generates a title or description through Send to agent.');
	}

	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private commitInstructions: string | undefined;
	private status = '';
	private generation = 0;
	private visible = false;
	private saving = false;

	constructor(
		@IAgentModelsService private readonly models: IAgentModelsService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(sessionsPullRequestInstructions)) this.changed.fire();
		}));
		this._register(models.onDidChangeModels(event => {
			if (event.reason === 'configuration' && this.visible && !this.saving) void this.refresh();
		}));
	}

	get fields(): readonly SettingsSectionField[] {
		return [{
			kind: 'text', id: 'commit-instructions',
			label: localize('sessions.git.commitInstructions', 'Commit instructions'),
			description: localize('sessions.git.commitInstructions.description', 'Guide the format and content of generated commit messages.'),
			multiline: true, commitOnChange: true, placeholder: '',
			enabled: this.commitInstructions !== undefined && !this.saving,
			value: this.commitInstructions ?? '',
			setValue: value => { void this.saveCommitInstructions(value); },
		}, {
			kind: 'text', id: 'pull-request-instructions',
			label: localize('sessions.git.pullRequestInstructions', 'Pull request instructions'),
			description: localize('sessions.git.pullRequestInstructions.description', 'Guide the title and description generated when sending a pull request to the agent.'),
			multiline: true, commitOnChange: true, placeholder: '',
			enabled: true, value: this.configuration.getValue<string>(sessionsPullRequestInstructions),
			setValue: value => {
				void this.configuration.updateValue(sessionsPullRequestInstructions, value, ConfigurationTarget.USER)
					.catch(error => this.notifications.error(error));
			},
		}, { kind: 'status', id: 'commit-instructions-status', text: this.status }];
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (visible && !this.saving) void this.refresh();
		else if (!visible) this.generation++;
	}

	private async refresh(): Promise<void> {
		const generation = ++this.generation;
		try {
			const defaults = await this.models.readDefaults();
			if (this.isDisposed || generation !== this.generation) return;
			this.commitInstructions = defaults.commitMessageInstructions ?? '';
			this.status = '';
		} catch {
			if (this.isDisposed || generation !== this.generation) return;
			this.commitInstructions = undefined;
			this.status = localize('sessions.git.commitInstructions.loadFailed', 'Could not load commit instructions.');
		}
		this.changed.fire();
	}

	private async saveCommitInstructions(value: string): Promise<void> {
		if (this.saving) return;
		try {
			parseGitInstructions(value);
		} catch (error) {
			this.notifications.error(String(error));
			// Refresh even when the stored value is unchanged so the editor can restore it.
			this.commitInstructions = undefined;
			this.changed.fire();
			await this.refresh();
			return;
		}
		this.generation++;
		this.saving = true;
		const previous = this.commitInstructions;
		this.commitInstructions = value;
		this.changed.fire();
		try {
			const { revision } = await this.models.readDefaults();
			await this.models.configureDefaults({ commitMessageInstructions: value }, revision);
		} catch (error) {
			this.commitInstructions = previous;
			if (!this.isDisposed) this.notifications.error(localize('sessions.git.commitInstructions.saveFailed', 'Could not save commit instructions: {0}', String(error)));
		} finally {
			this.saving = false;
			if (!this.isDisposed) {
				this.changed.fire();
				if (this.visible) void this.refresh();
			}
		}
	}
}
