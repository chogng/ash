import * as ash from '@ash/sdk';
import { addRustCommand, addRustTool, buildTask, rustConfigurations } from './rust.js';

type Target = 'ide' | 'agents' | 'both';
type Template = 'rust' | 'rust-ide' | 'hybrid' | 'ide' | 'typescript' | 'agents' | 'both' | 'mcp' | 'skill';

function configurations(path: string, targets: readonly string[], rust: boolean): ash.DebugConfiguration[] {
	const choices: { target: Target; name: string; }[] = [];
	if (targets.includes('agents')) choices.push({ target: 'agents', name: ash.l10n.t('Launch Agent Window') });
	if (targets.includes('ide')) choices.push({ target: 'ide', name: ash.l10n.t('Launch IDE Window') });
	if (choices.length === 2) choices.push({ target: 'both', name: ash.l10n.t('Launch Both Windows') });
	return choices.map(choice => ({ ...choice, request: 'launch', type: 'ashExtension', extensionPath: path, ...(rust ? { preLaunchTask: buildTask } : {}) }));
}

async function chooseFolder(): Promise<ash.WorkspaceFolder | undefined> {
	const folders = ash.workspace.workspaceFolders ?? [];
	if (!folders.length) throw new Error(ash.l10n.t('Open a local folder first.'));
	if (folders.length === 1) return folders[0];
	const selection = await ash.window.showQuickPick(folders.map(folder => ({ label: folder.name, description: folder.uri.fsPath, folder })), {
		placeHolder: ash.l10n.t('Select the workspace folder'),
	});
	return selection?.folder;
}

function json(value: unknown): string {
	return JSON.stringify(value, null, 2) + '\n';
}

async function create(request?: { template: Exclude<Template, 'mcp'>; }) {
	const folder = request ? undefined : await chooseFolder();
	if (!request && !folder) return;
	const templates: { label: string; type: Template; }[] = [
		{ label: ash.l10n.t('Rust Agent tool (recommended)'), type: 'rust' },
		{ label: ash.l10n.t('Rust + TypeScript tool and UI'), type: 'hybrid' },
		{ label: ash.l10n.t('Rust tool for IDE chat'), type: 'rust-ide' },
		{ label: ash.l10n.t('Agent plugin'), type: 'agents' },
		{ label: ash.l10n.t('IDE extension'), type: 'ide' },
		{ label: ash.l10n.t('TypeScript IDE extension'), type: 'typescript' },
		{ label: ash.l10n.t('Universal extension'), type: 'both' },
		{ label: ash.l10n.t('MCP server'), type: 'mcp' },
		{ label: ash.l10n.t('Skill'), type: 'skill' },
	];
	const selected = request
		? templates.find(template => template.type !== 'mcp' && template.type === request.template)
		: await ash.window.showQuickPick(templates, { placeHolder: ash.l10n.t('Choose an extension template') });
	if (!selected) return;
	const kind = selected.type;
	const hybrid = kind === 'hybrid';
	const rust = kind === 'rust' || kind === 'rust-ide' || hybrid;
	const typescript = kind === 'typescript' || hybrid;
	const uiTargets = kind === 'ide' || kind === 'typescript' || kind === 'rust-ide' ? ['ide']
		: kind === 'agents' || kind === 'rust' ? ['agents'] : ['agents', 'ide'];
	const contributions: Record<string, unknown[]> = {};
	const files: Record<string, string> = {};
	const permissions = [];
	if (rust) addRustTool(files, json);
	if (kind === 'ide' || typescript || kind === 'both') {
		const command = 'local.__extension_name__.' + (hybrid ? 'countWords' : 'hello');
		contributions.editorExtensions = [{
			id: hybrid ? 'word-count' : 'hello', runtime: 'javascript', api: 'ash', runtimeApiVersion: 1,
			entrypoint: 'extension.js', activationEvents: [{ type: 'onCommand', id: command }], capabilities: ['command'],
		}];
		files['extension/package.json'] = json({
			name: '__extension_name__', publisher: 'local', version: '0.1.0', type: 'module', main: './extension.js',
			engines: { ash: '*' }, l10n: 'l10n', activationEvents: ['onCommand:' + command],
			contributes: {
				commands: [{ command, title: '%title%' }],
				...(hybrid ? { menus: { 'editor/title': [{ command, when: 'resourceScheme == file' }] } } : {}),
			},
		});
		files['extension/package.nls.json'] = json({ title: hybrid ? 'Count Words with __extension_name__' : 'Hello from __extension_name__' });
		files['extension/package.nls.zh-CN.json'] = json({ title: hybrid ? '使用 __extension_name__ 统计词数' : '来自 __extension_name__ 的问候' });
		if (hybrid) {
			permissions.push({ type: 'directory', access: 'read' });
			addRustCommand(files, json);
		} else {
			// The manifest always points at JavaScript. The managed Node host can
			// load erasable TypeScript directly without an installation or build.
			files['extension/l10n/bundle.l10n.zh-cn.json'] = json({ 'Hello from {0}': '来自 {0} 的问候' });
			if (typescript) files['extension/extension.js'] = "export { activate } from './main.ts';\n";
			files[typescript ? 'extension/main.ts' : 'extension/extension.js'] = [
				"import * as ash from '@ash/sdk';",
				'',
				...(typescript ? ['export function activate(context: ash.ExtensionContext): void {']
					: ['/** @param {ash.ExtensionContext} context */', 'export function activate(context) {']),
				"  context.subscriptions.push(ash.commands.register('local.__extension_name__.hello', async () => {",
				"    const message = ash.l10n.t('Hello from {0}', '__extension_name__');",
				"    console.log(message);",
				"    await ash.window.showInformationMessage(message);",
				'  }));',
				'}', '',
			].join('\n');
		}
	}
	if (kind === 'mcp') {
		const url = await ash.commands.execute<string>('ash.extensions.requestDevelopmentEndpoint');
		if (!url) return;
		files['extension/mcp.json'] = json({
			$schema: 'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json',
			mcpServers: { tools: { type: 'streamable-http', url } },
		});
	}
	if (kind === 'agents' || kind === 'skill' || kind === 'both') {
		files['extension/skills/__extension_name__/SKILL.md'] = [
			'---', 'name: __extension_name__',
			'description: Summarize the selected project when asked for a project overview.',
			'---', '', 'Summarize the project from its README. Cite the file and identify any missing information.', '',
		].join('\n');
	}
	files['extension/plugin.json'] = json({
		$schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json', name: '__extension_name__', version: '0.1.0',
		extensions: kind === 'skill' || kind === 'mcp' ? undefined : {
			'io.github.chogng.ash': {
				id: 'local/__extension_name__', compatibility: { ash: '>=0.1.0' },
				uiTargets, contributions, permissions: permissions.length ? permissions : undefined,
			},
		},
	});
	const launches = configurations('extension', uiTargets, rust);
	if (rust) launches.push(...rustConfigurations());
	files['.vscode/launch.json'] = json({ version: '0.2.0', configurations: launches });
	// The IDE owns the reviewed destination and writes. The agent cannot supply files or tasks.
	if (request) return { files, toolchain: rust ? 'rust' : null };
	await ash.commands.execute('ash.extensions.createDevelopmentProject', folder!.uri.toString(), files, rust ? 'rust' : null);
}

async function inspect(folder: Pick<ash.WorkspaceFolder, 'uri'>) {
	const entries = await ash.workspace.fs.readDirectory(folder.uri);
	const path = entries.some(([name]) => name === 'plugin.json') ? '.' : 'extension';
	const root = ash.Uri.joinPath(folder.uri, path);
	const resolve = (relative: unknown) => {
		if (typeof relative !== 'string' || relative.split('/').some(part => !part || part === '..' || part === '.' || /[\\:\0]/u.test(part))) {
			throw new Error(ash.l10n.t('Expected a relative path inside the extension.'));
		}
		return ash.Uri.joinPath(root, relative);
	};
	const read = async (relative: string) => {
		const resource = resolve(relative);
		try {
			return new TextDecoder().decode(await ash.workspace.fs.readFile(resource));
		} catch {
			throw new Error(ash.l10n.t('Cannot read {0}.', resource.fsPath));
		}
	};
	const plugin = JSON.parse(await read('plugin.json'));
	const settings = plugin?.extensions?.['io.github.chogng.ash'] ?? {};
	if (plugin?.$schema !== 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json' || typeof plugin.name !== 'string'
		|| !/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/u.test(plugin.name)) {
		throw new Error(ash.l10n.t('Check the schema, name, version and Ash settings in plugin.json.'));
	}
	let id = settings.id;
	if (id === undefined) {
		id = 'agent/' + plugin.name;
		if (plugin.name.includes('.')) {
			const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(plugin.name));
			id = 'agent-dot/' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
		}
	}
	const manifest = { ...settings, id, version: plugin.version === undefined ? '0.0.0' : plugin.version, contributions: { ...settings.contributions } };
	const targets = settings.supported_windows ?? settings.uiTargets ?? ['ide', 'agents'];
	if (typeof manifest.id !== 'string' || manifest.id.length > 128
		|| !/^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(manifest.id)
		|| typeof manifest.version !== 'string'
		|| (settings.compatibility !== undefined && typeof settings.compatibility?.ash !== 'string')
		|| !Array.isArray(targets) || !targets.length || targets.some(target => target !== 'ide' && target !== 'agents')
		|| new Set(targets).size !== targets.length || Array.isArray(settings.contributions)) {
		throw new Error(ash.l10n.t('Check the schema, name, version and Ash settings in plugin.json.'));
	}
	const { mcpServers = [], editorExtensions = [], assets = [], declarativeExtensions = [] } = manifest.contributions;
	const files = path === '.' ? entries : await ash.workspace.fs.readDirectory(root);
	if (files.some(([name]) => name === 'skills')) {
		const skills = [];
		for (const [id, type] of await ash.workspace.fs.readDirectory(resolve('skills'))) {
			if (type !== ash.FileType.Directory) continue;
			const dir = resolve('skills/' + id);
			if ((await ash.workspace.fs.readDirectory(dir)).some(([name]) => name === 'SKILL.md')) skills.push({ id });
		}
		if (skills.length) manifest.contributions.skills = skills;
	}
	const programs = new Set<string>();
	if (files.some(([name]) => name === 'mcp.json')) {
		const config = JSON.parse(await read('mcp.json'));
		if (config?.$schema === 'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json') {
			for (const server of Object.values<{ type?: string; command?: string; }>(config.mcpServers ?? {})) {
				if (server?.type === 'stdio' && typeof server.command === 'string' && server.command.startsWith('./')) {
					programs.add(server.command.slice(2));
				}
			}
			manifest.contributions.mcpServers = [...mcpServers, ...Object.keys(config.mcpServers ?? {}).map(id => ({ id }))];
		}
	}
	const groups = Object.values(manifest.contributions);
	if (!groups.every(group => Array.isArray(group) && group.every(item => typeof item?.id === 'string'))
		|| !groups.some(group => Array.isArray(group) && group.length)) {
		throw new Error(ash.l10n.t('Declare at least one contribution and use arrays of entries with an id.'));
	}
	let rust = false;
	for (const server of mcpServers) {
		const { transport } = JSON.parse(await read(server.definition));
		if (transport?.type !== 'stdio') continue;
		if (!Array.isArray(manifest.permissions) || !manifest.permissions.some((p: { type: string; executable?: string; }) =>
			p.type === 'process' && p.executable === transport.executable)) {
			throw new Error(ash.l10n.t('Declare a matching process permission for {0}.', transport.executable));
		}
		programs.add(transport.executable);
	}
	for (const executable of programs) {
		const file = resolve(executable);
		if (path === 'extension' && /^bin\/ash-tools(?:\.exe)?$/u.test(executable) && entries.some(([name]) => name === 'Cargo.toml')) {
			for (const file of ['src/main.rs', 'xtask/Cargo.toml', 'xtask/src/main.rs', '.vscode/tasks.json']) await ash.workspace.fs.stat(ash.Uri.joinPath(folder.uri, file));
			rust = true;
		} else {
			await ash.workspace.fs.stat(file);
		}
	}
	for (const extension of editorExtensions) await ash.workspace.fs.stat(resolve(extension.entrypoint));
	for (const item of [...assets, ...declarativeExtensions]) await ash.workspace.fs.stat(resolve(item.path));
	return { manifest, path, rust, configurations: configurations(path, targets, rust) };
}

async function validate(request?: { uri: string; }) {
	const folder = request ? { uri: ash.Uri.parse(request.uri) } : await chooseFolder();
	if (!folder) return;
	const project = await inspect(folder);
	if (request) {
		return {
			id: project.manifest.id, version: project.manifest.version, packagePath: project.path,
			targets: project.configurations.map(config => config.target),
			buildTask: project.rust ? buildTask : null,
			contributions: Object.keys(project.manifest.contributions),
		};
	}
	await ash.window.showInformationMessage(ash.l10n.t('Checked the manifest and entry files for {0} {1}.', project.manifest.id, project.manifest.version));
}

async function run(request?: { uri: string; target: Target; }) {
	const folder = request ? ash.workspace.workspaceFolders?.find(entry => entry.uri.toString() === request.uri) : await chooseFolder();
	if (!folder) return;
	const project = await inspect(folder);
	const choices = project.configurations.map(config => ({ label: config.name, config }));
	const selected = request ? choices.find(choice => choice.config.target === request.target)
		: choices.length === 1 ? choices[0] : await ash.window.showQuickPick(choices, { placeHolder: ash.l10n.t('Choose a development window') });
	if (!selected) return;
	if (selected.config.preLaunchTask) {
		await ash.commands.execute('ash.extensions.runDevelopmentBuild', folder.uri.toString(), selected.config.target);
	} else {
		if (!await ash.debug.startDebugging(folder, selected.config)) return;
	}
	if (request) return { status: 'launchRequested', id: project.manifest.id, target: selected.config.target, buildTask: selected.config.preLaunchTask ?? null };
}

export function activate(context: ash.ExtensionContext): void {
	context.subscriptions.push(
		ash.commands.register('ash.extensionDevelopment.create', create),
		ash.commands.register('ash.extensionDevelopment.run', run),
		ash.commands.register('ash.extensionDevelopment.validate', validate),
	);
}
