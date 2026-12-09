import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IAgentModelsService } from '../../../../platform/models/common/agentModels.js';
import type { SettingsSectionField, SettingsSectionModel } from '../../../../workbench/services/preferences/common/preferences.js';
import { parseGitInstructions, sessionsPullRequestInstructions } from '../../../common/configuration.js';

type InstructionKind = 'commit' | 'pullRequest';

export class GitInstructionsSettings extends Disposable implements SettingsSectionModel {
	readonly categoryId = 'git';
	readonly groupId = null;
	get title(): string { return localize('sessions.git.instructions', 'Commit message'); }
	get description(): string { return ''; }
	get help(): string {
		return localize('sessions.git.instructions.help', 'Use Tab to reach Commit instructions and Pull request instructions. Enter inserts a new line. Changes save when focus leaves the field. If saving fails, the field keeps the draft and shows an error. Focus the field and leave it again to retry. Commit instructions apply to generated commit messages. Pull request instructions apply when Ash generates a title or description through Send to agent.');
	}

	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly drafts: Partial<Record<InstructionKind, { readonly value: string; readonly error?: string; }>> = {};
	private commitInstructions: string | undefined;
	private status = '';
	private generation = 0;
	private visible = false;

	constructor(
		@IAgentModelsService private readonly models: IAgentModelsService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(sessionsPullRequestInstructions)) this.changed.fire();
		}));
		this._register(models.onDidChangeModels(event => {
			if (event.reason === 'configuration' && this.visible && !this.isSaving('commit')) void this.refresh();
		}));
	}

	get fields(): readonly SettingsSectionField[] {
		const { commit, pullRequest } = this.drafts;
		return [{
			kind: 'text', id: 'commit-instructions',
			label: localize('sessions.git.commitInstructions', 'Commit instructions'),
			description: localize('sessions.git.commitInstructions.description', 'Guide the format and content of generated commit messages.'),
			multiline: true, commitOnChange: true, placeholder: '',
			enabled: (this.commitInstructions !== undefined || commit !== undefined) && !this.isSaving('commit'),
			value: commit?.value ?? this.commitInstructions ?? '',
			validationMessage: commit?.error,
			setValue: value => { void this.saveInstructions('commit', value); },
		}, {
			kind: 'text', id: 'pull-request-instructions',
			label: localize('sessions.git.pullRequestInstructions', 'Pull request instructions'),
			description: localize('sessions.git.pullRequestInstructions.description', 'Guide the title and description generated when sending a pull request to the agent.'),
			multiline: true, commitOnChange: true, placeholder: '',
			enabled: !this.isSaving('pullRequest'),
			value: pullRequest?.value ?? this.configuration.getValue<string>(sessionsPullRequestInstructions),
			validationMessage: pullRequest?.error,
			setValue: value => { void this.saveInstructions('pullRequest', value); },
		}, { kind: 'status', id: 'commit-instructions-status', text: this.status }];
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (!visible) this.generation++;
		else if (!this.isSaving('commit')) void this.refresh();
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

	private isSaving(kind: InstructionKind): boolean {
		const draft = this.drafts[kind];
		return draft !== undefined && draft.error === undefined;
	}

	private async saveInstructions(kind: InstructionKind, value: string): Promise<void> {
		if (this.isDisposed || this.isSaving(kind)) return;
		try {
			parseGitInstructions(value);
		} catch (error) {
			this.drafts[kind] = { value, error: toErrorMessage(error) };
			this.changed.fire();
			return;
		}
		const savedValue = kind === 'commit' ? this.commitInstructions : this.configuration.getValue<string>(sessionsPullRequestInstructions);
		if (value === savedValue) {
			delete this.drafts[kind];
			this.changed.fire();
			return;
		}
		if (kind === 'commit') this.generation++;
		this.drafts[kind] = { value };
		this.changed.fire();
		try {
			if (kind === 'commit') {
				const { revision } = await this.models.readDefaults();
				await this.models.configureDefaults({ commitMessageInstructions: value }, revision);
				this.commitInstructions = value;
			} else {
				await this.configuration.updateValue(sessionsPullRequestInstructions, value, ConfigurationTarget.USER);
			}
			delete this.drafts[kind];
		} catch (error) {
			this.drafts[kind] = { value, error: localize('sessions.git.instructions.saveFailed', 'Could not save instructions. {0}', toErrorMessage(error)) };
		}
		if (this.isDisposed) return;
		this.changed.fire();
		if (kind === 'commit' && this.visible && !this.isSaving('commit')) void this.refresh();
	}
}
