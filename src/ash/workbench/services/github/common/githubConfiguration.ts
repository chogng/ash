import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { GitHubMergeMethod } from '../../../../platform/github/common/githubService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';

const registry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);

export const gitHubPullRequestMergeMethod = registry.registerConfiguration<GitHubMergeMethod.Merge | GitHubMergeMethod.Squash>({
	key: 'github.pullRequest.mergeMethod',
	defaultValue: GitHubMergeMethod.Squash,
	scope: ConfigurationScope.APPLICATION,
	schema: { type: 'string', enum: [GitHubMergeMethod.Merge, GitHubMergeMethod.Squash] },
	parse(value) {
		if (value === GitHubMergeMethod.Merge || value === GitHubMergeMethod.Squash) return value;
		throw new TypeError(localize('github.settings.mergeMethod.invalid', 'Choose Merge or Squash merge.'));
	},
	setting: {
		included: false,
		valueType: 'select',
		get title() { return localize('github.settings.mergeMethod', 'Pull request merge method'); },
		get description() { return localize('github.settings.mergeMethod.description', 'Choose the preferred merge method when the repository supports it.'); },
		get options() {
			return [
				{ value: GitHubMergeMethod.Merge, label: localize('github.settings.mergeMethod.merge', 'Merge') },
				{ value: GitHubMergeMethod.Squash, label: localize('github.settings.mergeMethod.squash', 'Squash merge') },
			] as const;
		},
	},
});

export const gitHubPullRequestDraft = registry.registerConfiguration<boolean>({
	key: 'github.pullRequest.draft',
	defaultValue: true,
	scope: ConfigurationScope.APPLICATION,
	schema: { type: 'boolean' },
	parse(value) {
		if (typeof value === 'boolean') return value;
		throw new TypeError(localize('github.settings.defaultDraft.invalid', 'Choose whether to create draft pull requests by default.'));
	},
	setting: {
		included: false,
		valueType: 'boolean',
		get title() { return localize('github.settings.defaultDraft', 'Create draft pull requests'); },
		get description() { return localize('github.settings.defaultDraft.description', 'When creating a pull request from Ash, start with Draft selected.'); },
	},
});
