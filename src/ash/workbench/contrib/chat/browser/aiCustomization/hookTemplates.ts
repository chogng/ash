import { localize } from '../../../../../nls.js';
import type { HookDraft } from '../promptSyntax/hookActions.js';

export interface HookTemplate extends HookDraft {
	readonly title: string;
	readonly description: string;
}

// These are editable process declarations. They run on the Hook host with its normal
// policy, never in the renderer. Each argument must be one line, stdout is reserved
// for the Hook decision, and event data must never be interpolated into a command.
function node(...lines: string[]): string[] {
	return ['--input-type=commonjs', '-e', lines.join(' ')];
}

function npm(scripts: readonly string[], denyReason?: string): string[] {
	const args = node(
		"const fs = require('node:fs');",
		"if (!fs.existsSync('package.json')) process.exit(0);",
		"const scripts = JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts || {};",
		'for (const name of ' + JSON.stringify(scripts) + ') {',
		'if (!Object.hasOwn(scripts, name)) continue;',
		"const run = require('node:child_process').spawnSync('npm', ['run', name], { shell: process.platform === 'win32', stdio: ['ignore', 2, 2] });",
		'if (run.error) throw run.error;',
		'if (run.status !== 0) {',
		denyReason ? "console.log(JSON.stringify({ decision: 'deny', reason: process.argv[1] })); break;" : 'process.exit(1);',
		'} }',
	);
	if (denyReason) args.push(denyReason);
	return args;
}

function record(kind: 'failures' | 'progress' | 'sessions', gitArgs?: readonly string[]): string[] {
	return node(
		"const fs = require('node:fs');",
		"const { event } = JSON.parse(fs.readFileSync(0, 'utf8'));",
		'const entry = { time: new Date().toISOString(), event };',
		...(gitArgs ? [
			"const git = require('node:child_process').spawnSync('git', " + JSON.stringify(['--no-optional-locks', '-c', 'core.fsmonitor=false', ...gitArgs]) + ", { encoding: 'utf8', maxBuffer: 65536 });",
			"if (git.status === 0) entry.git = git.stdout.trimEnd();",
		] : []),
		"for (const dir of ['.ash', '.ash/hook-logs']) {",
		"fs.mkdirSync(dir, { recursive: true, mode: 0o700 });",
		"if (!fs.lstatSync(dir).isDirectory()) process.exit(1); }",
		"const file = '.ash/hook-logs/" + kind + ".jsonl';",
		"const stat = fs.lstatSync(file, { throwIfNoEntry: false });",
		'if (stat && (!stat.isFile() || stat.nlink !== 1)) process.exit(1);',
		"fs.appendFileSync(file, JSON.stringify(entry) + '\\n', { mode: 0o600 });",
	);
}

function notification(): string[] {
	const args = node(
		"const run = require('node:child_process').execFileSync;",
		"const message = process.argv[1];",
		"const options = { stdio: 'ignore' };",
		"if (process.platform === 'darwin') run('osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title \"Ash\"', '-e', 'end run', message], options);",
		"else if (process.platform === 'win32') run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',",
		"'Add-Type -AssemblyName System.Windows.Forms; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; $n.ShowBalloonTip(3000, \"Ash\", $env:ASH_TASK_MESSAGE, 1); Start-Sleep -Seconds 3; $n.Dispose()'],",
		"{ ...options, env: { ...process.env, ASH_TASK_MESSAGE: message } });",
		"else run('notify-send', ['--', 'Ash', message], options);",
	);
	args.push(localize({ bundle: 'ash.settings', key: 'hooks.template.notificationMessage' }, 'A plan step is complete.'));
	return args;
}

export function hookTemplates(): readonly HookTemplate[] {
	return [
		{
			id: 'ash-check-standards', event: 'preToolUse', toolNames: ['shell-command'], program: 'node',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.lint' }, 'Check project rules before shell commands'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.lintHint' }, 'Run npm run lint when available. A failed check stops the command.'),
			args: npm(['lint'], localize({ bundle: 'ash.settings', key: 'hooks.template.lintFailed' }, 'The project lint check failed.')),
		},
		{
			id: 'ash-format-patch', event: 'postToolUse', toolNames: ['apply_patch'], program: 'node',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.format' }, 'Format after applying a patch'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.formatHint' }, 'Run npm run format when available. The project script determines which files change.'),
			args: npm(['format']),
		},
		{
			id: 'ash-log-failures', event: 'postToolUseFailure', program: 'node',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.failure' }, 'Log failed tool calls'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.failureHint' }, 'Append the time, tool name and call ID to .ash/hook-logs/failures.jsonl.'),
			args: record('failures'),
		},
		{
			id: 'ash-verify-turn', event: 'stop', program: 'node',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.check' }, 'Check types and run tests after each turn'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.checkHint' }, 'Run the available typecheck and test npm scripts within the 30-second Hook timeout.'),
			args: npm(['typecheck', 'test']),
		},
		{
			id: 'ash-save-progress', event: 'preCompact', program: 'node',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.progress' }, 'Save progress before compaction'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.progressHint' }, 'Record the turn and available Git branch and file status in .ash/hook-logs/progress.jsonl.'),
			args: record('progress', ['status', '--short', '--branch', '--untracked-files=no']),
		},
		{
			id: 'ash-session-summary', event: 'sessionEnd', program: 'node',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.session' }, 'Summarize changes at session end'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.sessionHint' }, 'Record the session ID and available Git change statistics relative to HEAD in .ash/hook-logs/sessions.jsonl.'),
			args: record('sessions', ['diff', '--no-ext-diff', '--no-textconv', '--stat', 'HEAD', '--']),
		},
		{
			id: 'ash-prepare-worktree', event: 'worktreeCreate', program: 'node',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.worktree' }, 'Prepare the environment before creating a worktree'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.worktreeHint' }, 'Run npm run worktree:prepare in the current directory when the script exists.'),
			args: npm(['worktree:prepare']),
		},
		{
			id: 'ash-notify-task', event: 'taskCompleted', program: 'node',
			title: localize({ bundle: 'ash.settings', key: 'hooks.template.notify' }, 'Notify when a plan step is complete'),
			description: localize({ bundle: 'ash.settings', key: 'hooks.template.notifyHint' }, 'Show a desktop notification on the Hook host without including the step text.'),
			args: notification(),
		},
	];
}
