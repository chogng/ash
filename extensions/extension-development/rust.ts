import * as ash from '@ash/sdk';

export const buildTask = 'cargo run -p xtask';
const executable = 'bin/ash-tools__exe_suffix__';

export function rustConfigurations(): ash.DebugConfiguration[] {
	return [{
		name: ash.l10n.t('Debug Rust tool sample (LLDB)'),
		type: 'lldb', request: 'launch', preLaunchTask: buildTask,
		program: '${workspaceFolder}/target/debug/ash-tools__exe_suffix__',
		args: ['--sample'], cwd: '${workspaceFolder}', sourceLanguages: ['rust'],
	}];
}

export function addRustTool(
	files: Record<string, string>,
	contributions: Record<string, unknown[]>,
	json: (value: unknown) => string,
) {
	contributions.mcpServers = [{ id: 'tools', definition: 'mcp/tools.json' }];
	files['extension/mcp/tools.json'] = json({ transport: { type: 'stdio', executable, args: [] } });
	return { type: 'process', executable };
}

// Keep Node-only imports in the JavaScript entrypoint. The TypeScript author
// file only needs @ash/sdk declarations, even without a local npm install.
export function addRustCommand(files: Record<string, string>, json: (value: unknown) => string): void {
	files['extension/extension.js'] = [
		"import { execFile } from 'node:child_process';",
		"import { activateCommand } from './main.ts';",
		'',
		'export function activate(context) {',
		"  const program = context.asAbsolutePath('" + executable + "');",
		'  activateCommand(context, text => new Promise((resolve, reject) => {',
		"    const child = execFile(program, ['--count'], { timeout: 5000, maxBuffer: 1024 }, (error, stdout) => {",
		'      if (error) reject(error);',
		'      else if (/^[0-9]+$/u.test(stdout.trim()) && Number(stdout) <= 65536) resolve(Number(stdout));',
		"      else reject(new TypeError('Invalid count from Rust'));",
		'    });',
		"    child.stdin.on('error', reject);",
		'    child.stdin.end(text);',
		'  }));',
		'}', '',
	].join('\n');
	files['extension/main.ts'] = [
		"import * as ash from '@ash/sdk';",
		'',
		'export function activateCommand(context: ash.ExtensionContext, count: (text: string) => Promise<number>): void {',
		"  context.subscriptions.push(ash.commands.register('local.__extension_name__.countWords', async () => {",
		'    const file = ash.window.activeTextEditor?.document.uri;',
		"    let text = 'Hello from Ash';",
		"    if (file?.scheme === 'file') {",
		'      const folder = ash.workspace.getWorkspaceFolder(file);',
		'      if (!folder || ash.workspace.workspaceFolders?.length !== 1) {',
		"        await ash.window.showWarningMessage(ash.l10n.t('Open a saved file in a single workspace folder.'));",
		'        return;',
		'      }',
		"      const relative = file.path.slice(folder.uri.path.length).replace(/^\\//u, '');",
		'      text = await ash.files.readTextFile(relative);',
		'    }',
		'    if ([...text].length > 65536) {',
		"      await ash.window.showWarningMessage(ash.l10n.t('Choose a file with up to 65,536 characters.'));",
		'      return;',
		'    }',
		'    const words = await count(text);',
		"    const message = file?.scheme === 'file' ? ash.l10n.t('Saved file · {0} words', words) : ash.l10n.t('Sample · {0} words', words);",
		'    console.log(message);',
		'    await ash.window.showInformationMessage(message);',
		'  }));',
		'}', '',
	].join('\n');
	files['extension/l10n/bundle.l10n.zh-cn.json'] = json({
		'Open a saved file in a single workspace folder.': '请在单文件夹工作区中打开已保存的文件。',
		'Choose a file with up to 65,536 characters.': '请选择不超过 65,536 个字符的文件。',
		'Saved file · {0} words': '已保存的文件 · {0} 个词',
		'Sample · {0} words': '示例 · {0} 个词',
	});
}
