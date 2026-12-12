import { localize } from '../../../../../nls.js';
import type { HookDraft } from '../promptSyntax/hookActions.js';

export type HookTemplate = Extract<HookDraft, { recipe: string; }> & {
	readonly title: string;
	readonly description: string;
};

export function hookTemplates(): readonly HookTemplate[] {
	return [
		{
			id: 'ash-check-standards', event: 'preToolUse', toolNames: ['shell-command'], recipe: 'lint',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.lint' }, 'Check project rules before shell commands'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.lintHint' }, 'Run lint with the project package manager when defined. A failed check stops the command.'),
			message: localize({ bundle: 'ash.settings', key: 'hooks.template.lintFailed' }, 'The project lint check failed.'),
		},
		{
			id: 'ash-format-patch', event: 'postToolUse', toolNames: ['apply_patch'], recipe: 'format',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.format' }, 'Format after applying a patch'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.formatHint' }, 'Run format with the project package manager when defined. The script determines which files change.'),
		},
		{
			id: 'ash-log-failures', event: 'postToolUseFailure', recipe: 'logFailure',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.failure' }, 'Log failed tool calls'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.failureHint' }, 'Append the time, tool name and call ID to .ash/hook-logs/failures.jsonl.'),
		},
		{
			id: 'ash-verify-turn', event: 'stop', recipe: 'verify',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.check' }, 'Check types and run tests after each turn'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.checkHint' }, 'Run the available typecheck and test scripts with the project package manager within 30 seconds.'),
		},
		{
			id: 'ash-save-progress', event: 'preCompact', recipe: 'saveProgress',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.progress' }, 'Save progress before compaction'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.progressHint' }, 'Record the turn and available Git branch and file status in .ash/hook-logs/progress.jsonl.'),
		},
		{
			id: 'ash-session-summary', event: 'sessionEnd', recipe: 'sessionSummary',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.session' }, 'Summarize changes at session end'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.sessionHint' }, 'Record the session ID and available Git change statistics relative to HEAD in .ash/hook-logs/sessions.jsonl.'),
		},
		{
			id: 'ash-prepare-worktree', event: 'worktreeCreate', recipe: 'prepareWorktree',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.worktree' }, 'Prepare the environment before creating a worktree'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.worktreeHint' }, 'Run worktree:prepare with the current directory’s package manager when defined.'),
		},
		{
			id: 'ash-notify-task', event: 'taskCompleted', recipe: 'notify',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.notify' }, 'Notify when a plan step is complete'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.notifyHint' }, 'Requires a desktop notification service on the Hook host. The step text stays private.'),
			message: localize({ bundle: 'ash.settings', key: 'hooks.template.notificationMessage' }, 'A plan step is complete.'),
		},
	];
}
