import { chromium, type ElectronApplication, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { APP_SERVER_METHODS as methods } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from '../sessions/sessionProfileFixture.js';
import { execFile } from 'node:child_process';
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { directoryPermissionPrompt } from '../../../automation/dialogs.js';
import { pluginFixture, expect, test } from '../../../automation/test.js';
import { Workbench } from '../../../automation/workbench.js';

const chinese = test.extend({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });

chinese('IDE extension details show available authoring tools and the bundled skill', { tag: '@electron-app-server' }, async ({ application, workbench }) => {
	if (!('windows' in application)) return;
	const page = workbench.page;
	await workbench.quickaccess.runCommand('ash.extensions.manageLocal');
	const search = page.getByRole('searchbox', { name: '搜索扩展', exact: true });
	await search.fill('@installed ash.extension-development');
	await search.press('Enter');
	const item = page.locator('[data-package-id="ash.extension-development"]');
	await item.click();
	await page.keyboard.press('Enter');
	const details = page.locator('.ash-extension-editor:visible');
	await details.getByRole('tab', { name: '功能', exact: true }).click();
	for (const name of ['ash_extension_create', 'ash_extension_check', 'ash_extension_run']) {
		await expect(details.locator('.extension-capabilities')).toContainText(name);
	}
	await expect(details.locator('.extension-capabilities')).toContainText('保留当前聊天');
	await details.getByRole('tab', { name: '技能', exact: true }).click();
	await details.getByRole('button', { name: 'ash-extension-development', exact: true }).press('Enter');
	await details.getByRole('tab', { name: '说明', exact: true }).click();
	await expect(details).toContainText('Create and inspect');
});

test('a running extension updates its own template picker when the language changes', { tag: '@electron-app-server' }, async ({ workbench }) => {
	const checkTemplate = async (label: string) => {
		await workbench.quickaccess.runCommand('ash.extensionDevelopment.create');
		await expect(workbench.quickaccess.items.first()).toContainText(label);
		await workbench.quickaccess.close();
	};
	await checkTemplate('Rust Agent tool (recommended)');
	await workbench.quickaccess.runCommand('ash.extensions.manageLocal');
	const search = workbench.page.locator('.ash-extensions-view-container').getByRole('searchbox');
	await search.fill('@installed ash.extension-development');
	await search.press('Enter');
	const row = workbench.page.locator('[data-package-id="ash.extension-development"]');
	await expect(row).toContainText('Ash Extension Development');
	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
	await language.fill('简体中文');
	await language.press('Enter');
	await expect(workbench.page.locator('html')).toHaveAttribute('lang', 'zh-CN');
	await expect(search).toHaveAccessibleName('搜索扩展');
	await expect(search).toHaveValue('@installed ash.extension-development');
	await expect(row).toContainText('Ash 扩展开发');
	await checkTemplate('Rust 智能体工具（推荐）');
	await workbench.quickaccess.runCommand('workbench.action.clearLocalePreference');
	await expect(workbench.page.locator('html')).toHaveAttribute('lang', 'en');
	await expect(search).toHaveAccessibleName('Search extensions');
	await expect(row).toContainText('Ash Extension Development');
	await checkTemplate('Rust Agent tool (recommended)');
});

chinese('Create an MCP template with localized prompts and a scoped host permission', { tag: '@electron-app-server' }, async ({ application, testWorkspace, workbench }) => {
	if (!('windows' in application)) return;
	await workbench.quickaccess.runCommand('ash.extensionDevelopment.create');
	await expect(workbench.quickaccess.items.first()).toContainText('Rust 智能体工具（推荐）');
	await expect(workbench.quickaccess.items.filter({ hasText: '技能' })).toHaveCount(1);
	await workbench.quickaccess.select('MCP 服务器');
	await workbench.page.getByPlaceholder('https://example.com/mcp').fill('https://mcp.example.invalid/tools');
	await workbench.page.getByRole('button', { name: '继续', exact: true }).click();
	await workbench.page.getByPlaceholder('my-extension').fill('example-server');
	const opened = application.waitForEvent('window');
	await workbench.page.getByRole('button', { name: '创建并打开', exact: true }).click();
	await opened;
	const root = join(testWorkspace.directory, 'example-server/extension');
	expect(JSON.parse(await readFile(join(root, 'mcp.json'), 'utf8'))).toEqual({
		$schema: 'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json',
		mcpServers: { tools: { type: 'streamable-http', url: 'https://mcp.example.invalid/tools' } },
	});
});

for (const [template, target, compiled] of [
	['Agent plugin', 'agents'], ['IDE extension', 'ide'], ['TypeScript IDE extension', 'ide'],
	['TypeScript IDE extension', 'ide', true], ['Universal extension', 'both'],
] as const) {
	const typescript = template === 'TypeScript IDE extension';
	const scenario = compiled ? 'source map' : typescript ? 'typescript' : target;
	test(`Create and run an Ash extension in an isolated development window (${scenario})`, { tag: '@electron-app-server' }, async ({ application, testWorkspace, workbench }) => {
		if (!('windows' in application)) return;
		test.setTimeout(target === 'both' ? 100_000 : 60_000);
		await workbench.quickaccess.runCommand('ash.extensionDevelopment.create');
		await workbench.quickaccess.select(template);
		const name = 'sample-' + scenario.replace(' ', '-');
		const project = join(testWorkspace.directory, name);
		const opened = application.waitForEvent('window');
		await workbench.page.getByPlaceholder('my-extension').fill(name);
		await workbench.page.getByRole('button', { name: 'Create and Open' }).click();
		const page = await opened;
		const manifestFile = join(project, 'extension/plugin.json');
		const originalManifest = await readFile(manifestFile, 'utf8');
		const plugin = JSON.parse(originalManifest);
		const manifest = plugin.extensions['io.github.chogng.ash'];
		expect(manifest.id).toBe('local/' + name);
		expect(manifest.uiTargets).toEqual(target === 'both' ? ['agents', 'ide'] : [target]);
		const skill = join(project, 'extension/skills', name, 'SKILL.md');
		if (target !== 'ide') expect(await readFile(skill, 'utf8')).toContain('name: ' + name);
		const launch = JSON.parse(await readFile(join(project, '.vscode/launch.json'), 'utf8'));
		expect(launch.configurations.map((entry: { target: string; }) => entry.target)).toEqual(target === 'both' ? ['agents', 'ide', 'both'] : [target]);
		const ide = new Workbench(page);
		const ready = ide.waitForReady();
		const trust = directoryPermissionPrompt(page);
		await Promise.race([ready, trust.waitFor({ state: 'visible' })]);
		if (await trust.isVisible()) await trust.getByRole('button', { name: 'Trust Folder', exact: true }).click();
		await ready;
		await ide.quickaccess.runCommand('ash.extensionDevelopment.validate');
		await expect(page.getByText('Checked the manifest and entry files for local/' + name + ' 0.1.0.', { exact: true }).first()).toBeVisible();
		const debugFile = typescript ? 'main.ts' : 'extension.js';
		if (target === 'both' || typescript) {
			expect(await readFile(join(project, 'types/ash-sdk.d.ts'), 'utf8')).toContain('interface ExtensionContext');
			const compiler = resolve('node_modules/@ash/typescript-compiler/bin/tsc');
			const config = join(project, typescript ? 'tsconfig.json' : 'jsconfig.json');
			await promisify(execFile)(process.execPath, [compiler, '-p', config, ...(compiled ? [
				'--noEmit', 'false', '--allowImportingTsExtensions', 'false', '--sourceMap', '--rootDir', join(project, 'extension'), '--outDir', join(project, 'extension/dist'),
			] : [])]);
			if (compiled) {
				const packageFile = join(project, 'extension/package.json');
				const pkg = JSON.parse(await readFile(packageFile, 'utf8'));
				pkg.main = './dist/main.js';
				manifest.contributions.editorExtensions[0].entrypoint = 'dist/main.js';
				await writeFile(packageFile, JSON.stringify(pkg));
				await writeFile(manifestFile, JSON.stringify(plugin));
			}
			await setSourceBreakpoint(ide, join(project, 'extension', debugFile), 'console.log(message)');
		}
		await observeDevelopmentChild(application);
		if (target === 'both') {
			await ide.quickaccess.runCommand('ash.extensionDevelopment.run');
			await ide.quickaccess.select('Launch Both Windows');
		} else {
			await page.keyboard.press('F5');
		}
		await ide.quickaccess.runCommand('workbench.debug.action.focusRepl');
		const output = page.getByRole('log', { name: 'Debug Console output', exact: true });
		await expect(output).toContainText('Starting Ash in a temporary profile.');
		const data = await application.evaluate(() => (globalThis as { developmentData?: string; }).developmentData!);
		const readPort = () => application.evaluate(() => (globalThis as { developmentPort?: string; }).developmentPort);
		await expect.poll(readPort).toBeTruthy();
		const port = await readPort();
		const child = await chromium.connectOverCDP('http://127.0.0.1:' + port);
		try {
			const context = child.contexts()[0];
			const preview = await trustDevelopmentFolder(context, target === 'agents');
			await expect(output).toContainText('Extension development window');
			if (target !== 'agents') {
				const grant = preview.getByRole('button', { name: 'Grant permissions', exact: true });
				await grant.click({ timeout: 10000 });
				await expect(grant).toBeHidden();
			}
			const loaded = 'Loaded local/' + name + ' 0.1.0';
			await expect(output).toContainText(loaded, { timeout: 20000 });
			if (target === 'agents') {
				const initial = await output.innerText();
				await writeFile(manifestFile, '{');
				await expect(output).toContainText('Extension development failed.');
				await appendFile(skill, '\nInclude the project name.\n');
				await writeFile(manifestFile, originalManifest);
				await expect.poll(async () => (await output.innerText()).split(loaded).length).toBe(3);
				expect((await output.innerText()).trim().split('\n').at(-1)).not.toBe(initial.trim().split('\n').at(-1));
				await ide.quickaccess.runCommand('ash.extensionDevelopment.run');
				await ide.quickaccess.runCommand('workbench.debug.action.focusRepl');
				const sessions = page.getByRole('combobox', { name: 'Debug Console session', exact: true });
				await expect(sessions.locator('option', { hasText: 'running' })).toHaveCount(2);
				await expect.poll(async () => (await output.innerText()).split(loaded).length).toBe(2);
				await ide.quickaccess.runCommand('workbench.action.debug.stop');
				await expect(sessions.locator('option', { hasText: 'terminated' })).toHaveCount(1);
				await expect(sessions.locator('option:checked')).toContainText('running');
				await expect.poll(async () => (await output.innerText()).split(loaded).length).toBe(4);
				expect(child.isConnected()).toBe(true);
				await appendFile(skill, '\nInclude the project version.\n');
				await expect.poll(async () => (await output.innerText()).split(loaded).length).toBe(5);
			} else {
				const command = 'local.' + name + '.hello';
				if (target === 'both') await expect.poll(() => context.pages().length).toBe(2);
				const development = new Workbench(preview);
				if (target === 'ide' && !typescript) {
					// Like the parent Electron fixture, leave beforeunload to Ash's main process.
					preview.on('dialog', dialog => {
						if (dialog.type() !== 'beforeunload') void dialog.dismiss().catch(() => { });
					});
					await preview.reload();
					await development.waitForReady();
					await expect.poll(async () => (await output.innerText()).split(loaded).length).toBe(3);
					// The package authority must reject the new files before retiring the running snapshot.
					manifest.contributions.editorExtensions[0].entrypoint = 'missing.js';
					await writeFile(manifestFile, JSON.stringify(plugin));
					await expect(output).toContainText('Extension development failed.');
				}
				const pane = page.locator('[data-view-container-id="ash.debug"]');
				if ((target === 'both' || typescript) && !await pane.isVisible()) {
					await page.getByRole('tab', { name: 'Run and Debug', exact: true }).first().click();
					await expect(pane).toBeVisible();
				}
				await development.quickaccess.runCommand(command);
				if (target === 'both' || typescript) {
					const frame = pane.locator('.ash-debug-frame.selected');
					await expect(frame).toContainText(debugFile + ':', { timeout: 12000 });
					const scope = pane.locator('.ash-debug-variable').filter({ hasText: /^[▸▾] Local(?::.*)?$/u }).first();
					await expect(scope).toBeVisible();
					if (await scope.getAttribute('aria-expanded') === 'false') await scope.click();
					await expect(pane.locator('.ash-debug-variables')).toContainText(name);
					const before = await frame.innerText();
					// Cross the normal 30 s Host RPC deadline. A stopped isolate must
					// retain this exact invocation, frame and grant until it resumes.
					if (target === 'both') await delay(32_000);
					await expect(frame).toHaveText(before);
					await ide.quickaccess.runCommand('workbench.action.debug.stepOver');
					await expect(frame).toContainText(debugFile + ':');
					await expect(frame).not.toHaveText(before);
					await ide.quickaccess.runCommand('workbench.action.debug.continue');
				}
				await expect(preview.locator('.ash-notification-message').filter({ hasText: new RegExp('^Hello from ' + name + '$') }).first()).toBeVisible();
				if (typescript) {
					// Stop while the real extension thread is paused on its next invocation.
					await development.quickaccess.runCommand(command);
					await expect(pane.locator('.ash-debug-frame.selected')).toContainText('main.ts:');
				}
				if (target === 'ide' && !typescript) {
					const entry = join(project, 'extension/extension.js');
					const source = await readFile(entry, 'utf8');
					await writeFile(entry, source.replace("'" + name + "'", "'updated-example'"));
					await writeFile(manifestFile, originalManifest);
					await preview.getByRole('button', { name: 'Grant permissions', exact: true }).click({ timeout: 10000 });
					await expect.poll(async () => (await output.innerText()).split(loaded).length).toBe(4);
					await development.quickaccess.runCommand(command);
					const english = preview.locator('.ash-notification-message').filter({ hasText: /^Hello from updated-example$/ });
					await expect(english.first()).toBeVisible();
					await development.quickaccess.runCommand('notifications.clearAll');
					await expect(english).toHaveCount(0);
					await development.quickaccess.runCommand('workbench.action.configureLocale');
					const language = preview.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
					await language.fill('简体中文');
					await language.press('Enter');
					await expect(preview.locator('html')).toHaveAttribute('lang', 'zh-CN');
					await development.quickaccess.runCommand(command);
					await expect(preview.locator('.ash-notification-message').filter({ hasText: '来自 updated-example 的问候' }).first()).toBeVisible();
					await development.quickaccess.runCommand('workbench.action.clearLocalePreference');
					await expect(preview.locator('html')).toHaveAttribute('lang', 'en');
					await development.quickaccess.runCommand(command);
					await expect(english.first()).toBeVisible();
				}
				await ide.quickaccess.open('>' + command);
				await expect(ide.quickaccess.items.filter({ hasText: command })).toHaveCount(0);
				await ide.quickaccess.close();
			}
		} finally {
			await child.close();
			if (target === 'both') await page.reload();
			else await ide.quickaccess.runCommand('workbench.action.debug.stop');
			await expect.poll(() => stat(data).then(() => true, () => false), { timeout: 20000 }).toBe(false);
		}
	});
}

const codeLldb = process.env.ASH_TEST_CODELLDB_PATH;
const rustTest = test.extend({ electronUserSettings: codeLldb ? { 'debug.lldb.codeLldbPath': codeLldb } : {} });
for (const hybrid of [false, true]) {
	const scenario = hybrid ? 'TypeScript UI' : codeLldb ? 'Agent Window and LLDB' : 'Agent Window';
	rustTest(`Develop a Rust tool with ${scenario}`, { tag: '@electron-app-server' }, async ({ application, testWorkspace, workbench }) => {
		if (!('windows' in application)) return;
		test.setTimeout(180_000);
		await workbench.quickaccess.runCommand('ash.extensionDevelopment.create');
		await workbench.quickaccess.select(hybrid ? 'Rust + TypeScript tool and UI' : 'Rust Agent tool (recommended)');
		const name = hybrid ? 'word-count-ui' : 'word-count';
		const root = join(testWorkspace.directory, name);
		const opened = application.waitForEvent('window');
		await workbench.page.getByPlaceholder('my-extension').fill(name);
		await workbench.page.getByRole('button', { name: 'Create and Open' }).click();
		const page = await opened;
		const ide = new Workbench(page);
		const ready = ide.waitForReady();
		const trust = directoryPermissionPrompt(page);
		await Promise.race([ready, trust.waitFor({ state: 'visible' })]);
		if (await trust.isVisible()) await trust.getByRole('button', { name: 'Trust Folder', exact: true }).click();
		await ready;
		const pkg = join(root, 'extension');
		const manifest = JSON.parse(await readFile(join(pkg, 'plugin.json'), 'utf8')).extensions['io.github.chogng.ash'];
		expect(manifest.uiTargets).toEqual(hybrid ? ['agents', 'ide'] : ['agents']);
		expect(!!manifest.contributions.editorExtensions).toBe(hybrid);
		const config = JSON.parse(await readFile(join(pkg, 'mcp.json'), 'utf8'));
		expect(config.$schema).toBe('https://agent-plugins.org/schemas/1.1.0/mcp.schema.json');
		const server = config.mcpServers.tools;
		expect(server.type).toBe('stdio');
		expect(server.command).toMatch(/^\.\/bin\/ash-tools(?:\.exe)?$/u);
		expect(manifest.permissions ?? []).not.toContainEqual(expect.objectContaining({ type: 'process' }));
		const binary = join(pkg, server.command);
		const launch = JSON.parse(await readFile(join(root, '.vscode/launch.json'), 'utf8'));
		expect(launch.configurations.at(-1)).toMatchObject({ type: 'lldb', args: ['--sample'], preLaunchTask: 'cargo run -p xtask' });
		await ide.quickaccess.runCommand('ash.extensionDevelopment.validate');
		await expect(page.getByText('Checked the manifest and entry files for local/' + name + ' 0.1.0.', { exact: true }).first()).toBeVisible();
		if (hybrid) {
			await promisify(execFile)(process.execPath, [resolve('node_modules/@ash/typescript-compiler/bin/tsc'), '-p', join(root, 'tsconfig.json')]);
			// A cold Cargo build can exceed the extension command's deadline.
			await writeFile(join(root, 'build.rs'), 'fn main() { std::thread::sleep(std::time::Duration::from_secs(32)); }\n');
		}
		await observeDevelopmentChild(application);
		if (hybrid) {
			await ide.quickaccess.runCommand('ash.extensionDevelopment.run');
			await ide.quickaccess.select('Launch Both Windows');
		} else {
			await page.keyboard.press('F5');
		}
		const readPort = () => application.evaluate(() => (globalThis as { developmentPort?: string; }).developmentPort);
		await expect.poll(readPort, { timeout: 100_000 }).toBeTruthy();
		await ide.quickaccess.runCommand('workbench.debug.action.focusRepl');
		const output = page.getByRole('log', { name: 'Debug Console output', exact: true });
		const child = await chromium.connectOverCDP('http://127.0.0.1:' + await readPort());
		try {
			const context = child.contexts()[0];
			const preview = await trustDevelopmentFolder(context, !hybrid);
			const grant = preview.getByRole('button', { name: 'Grant permissions', exact: true });
			await grant.click({ timeout: 15000 });
			await expect(output).toContainText('Loaded local/' + name + ' 0.1.0', { timeout: 20000 });
			await expect(output).toContainText('count_words', { timeout: 15000 });
			if (hybrid) {
				const development = new Workbench(preview);
				await development.quickaccess.runCommand('local.' + name + '.countWords');
				await expect(output).toContainText('Sample · 3 words');
				await writeFile(join(root, 'count.txt'), 'One two three four.');
				await development.quickaccess.open('count.txt');
				await development.quickaccess.select('count.txt');
				await development.editors.groupAt(0).editor.waitForEditorContents(value => value.includes('One two'));
				await development.quickaccess.runCommand('local.' + name + '.countWords');
				await expect(output).toContainText('Saved file · 4 words');
			} else {
				await exerciseRustTool(application, preview, root);
				const source = join(root, 'src/main.rs');
				const original = await readFile(source, 'utf8');
				const run = async () => (await promisify(execFile)(binary, ['--sample'])).stdout.trim();
				expect(await run()).toBe('3');
				await writeFile(source, original.replace('count_words', 'word_total'));
				await ide.quickaccess.runCommand('workbench.action.tasks.build');
				await expect.poll(async () => (await stat(binary)).mtimeMs > (await stat(source)).mtimeMs, { timeout: 15000 }).toBe(true);
				await ide.quickaccess.runCommand('workbench.debug.action.focusRepl');
				await grant.click({ timeout: 15000 });
				await expect(output).toContainText('word_total', { timeout: 15000 });
			}
		} finally {
			await child.close();
			await ide.quickaccess.runCommand('workbench.action.debug.stop');
		}
		if (codeLldb && !hybrid) {
			await setSourceBreakpoint(ide, join(root, 'src/main.rs'), 'text.split_whitespace()');
			await ide.quickaccess.runCommand('workbench.action.debug.selectandstart');
			const picker = page.getByRole('dialog', { name: 'Select a debug configuration', exact: true });
			await picker.getByRole('option').filter({ hasText: 'Debug Rust tool sample (LLDB)' }).click();
			const pane = page.locator('[data-view-container-id="ash.debug"]');
			if (!await pane.isVisible()) await page.getByRole('tab', { name: 'Run and Debug', exact: true }).first().click();
			await expect(pane.locator('.ash-debug-frame.selected')).toContainText('main.rs:', { timeout: 20000 });
			await ide.quickaccess.runCommand('workbench.action.debug.continue');
		}
	});
}

async function trustDevelopmentFolder(context: ReturnType<Page['context']>, agents: boolean): Promise<Page> {
	// The initial blank renderer may be replaced during Agent Window startup.
	const button = (page: Page) => page.getByRole('button', { name: agents ? 'Trust and Open' : 'Trust Folder', exact: true });
	let preview: Page | undefined;
	await expect.poll(async () => {
		for (const page of context.pages()) {
			if (await button(page).isVisible()) {
				preview = page;
				return 'ready';
			}
		}
		return context.pages().map(page => page.url().split(/[?#]/u)[0] || 'loading');
	}, { timeout: 30000 }).toBe('ready');
	await button(preview!).click();
	return preview!;
}

// Only the model is synthetic. Drive real IDE / Agent turns, approval and tool execution.
async function exerciseDevelopmentTools(
	profile: Awaited<ReturnType<typeof connectProfile>>, page: Page, root: string,
	window: 'ide' | 'agents', calls: { tool: string; args: object; decision?: 'Decline' | 'Approve once'; }[],
) {
	const { client } = profile;
	const provider = 'custom-rust-tool-fixture';
	const model = { provider, model: 'rust-tool-model' };
	const results = new Map<string, unknown>();
	let next = 0;
	let exposed: string[] = [];
	let skillLoaded = false;
	const server = createServer(async (request, response) => {
		try {
			if (request.method === 'GET') {
				response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: model.model }] }));
				return;
			}
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(Buffer.from(chunk));
			const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
				tools?: { name?: string; }[];
				input?: { type: string; call_id?: string; output?: unknown; }[];
			};
			if (!next && body.tools?.length) exposed = body.tools.map(tool => tool.name ?? '');
			if (JSON.stringify(body).includes('## Create and inspect')) skillLoaded = true;
			for (const part of body.input ?? []) {
				if (part.type === 'function_call_output' && part.call_id) results.set(part.call_id, part.output);
			}
			const call = calls[next];
			const tool = call && (next === 0 || results.has('step' + next)) && body.tools?.find(tool => tool.name?.includes(call.tool));
			const id = 'step' + (next + 1);
			const output = tool
				? [{ type: 'function_call', id, call_id: id, name: tool.name, arguments: JSON.stringify(call.args) }]
				: [{ type: 'message', id: 'done', role: 'assistant', content: [{ type: 'output_text', text: 'Finished.' }] }];
			if (tool) next++;
			const completed = { type: 'response.completed', response: { id: crypto.randomUUID(), status: 'completed', output, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } };
			response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('event: response.completed\ndata: ' + JSON.stringify(completed) + '\n\n');
		} catch (error) { response.writeHead(500).end(String(error)); }
	});
	try {
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Missing test model address');
		const revision = async () => (await client.request(methods['config/read'], {})).revision;
		await client.request(methods['provider/configure'], {
			commandId: 'rust-provider', expectedRevision: await revision(), config: {
				connection: provider, provider, baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
				custom: { name: 'Rust tool test', protocol: 'responses', order: 0, contextWindow: 272_000 },
				modelContext: { [model.model]: { contextWindow: 272_000 } },
			}
		});
		await client.request(methods['provider/apiKey/set'], { connection: provider, apiKey: 'synthetic-rust-test' });
		await client.request(methods['config/update'], { commandId: 'rust-model', expectedRevision: await revision(), model });
		await client.request(methods['session/create'], { commandId: 'rust-session', access: 'workspace', title: 'Rust tool test', agent: { type: 'default' }, executionTarget: { type: 'local', root } });
		if (window === 'agents') {
			await page.locator('.ash-sessions-list-item').filter({ hasText: 'Rust tool test' }).click({ timeout: 10000 });
		} else {
			const welcome = page.getByRole('button', { name: 'Close Agent Sessions Welcome', exact: true });
			if (await welcome.isVisible()) await welcome.click();
			await new Workbench(page).quickaccess.runCommand('workbench.action.chat.open');
			await page.locator('[data-action-id="workbench.action.chat.showHistory"] button').click();
			await page.getByRole('option').filter({ hasText: 'Rust tool test' }).click();
		}
		const chat = page.locator(window === 'agents' ? '.ash-sessions-chat-slot.active:visible .ash-chat' : '.ash-chat-view-pane .ash-chat:visible');
		const input = chat.locator('.ash-chat-input-part .stanza-editor-input');
		await input.focus();
		if (window === 'ide') {
			await input.pressSequentially('$ash-extension-development');
			await expect(chat.locator('.stanza-editor-completion-label').filter({ hasText: '$ash-extension-development' })).toBeVisible();
			await input.press('Tab');
			await page.keyboard.insertText('Create a Rust Agent tool, check it and launch the extension open in this IDE.');
		} else {
			await page.keyboard.insertText('Count the words in one two three four five using count_words.');
		}
		await input.press('Enter');
		for (const [index, call] of calls.entries()) {
			await expect.poll(() => next > index ? 'called' : { exposed: exposed.filter(name => /ash_extension|tool_search|count_words/.test(name)), results: [...results] }, { timeout: 14000 }).toBe('called');
			const key = 'step' + (index + 1);
			const decision = chat.getByRole('button', { name: call.decision ?? 'Approve once', exact: true });
			await expect.poll(async () => results.has(key) || await decision.isVisible() ? 'ready' : { key, results: [...results] }, { timeout: 14000 }).toBe('ready');
			if (call.decision) expect(results.has(key), JSON.stringify([...results])).toBe(false);
			if (!results.has(key)) await decision.click({ timeout: 3500 });
			await expect.poll(() => results.has(key) ? 'finished' : { key, results: [...results] }, { timeout: 15000 }).toBe('finished');
		}
		if (window === 'ide') expect(skillLoaded).toBe(true);
		else expect(exposed.filter(name => name.includes('ash_extension_'))).toEqual([]);
		return calls.map((_, index) => JSON.stringify(results.get('step' + (index + 1))));
	} finally {
		await profile.close();
		server.close();
	}
}

async function exerciseRustTool(application: ElectronApplication, page: Page, root: string): Promise<void> {
	await new Workbench(page).switchAgentWindowMode('code');
	const data = await application.evaluate(() => (globalThis as { developmentData?: string; }).developmentData!);
	const profile = await connectProfile(application, undefined, root, page, { profileRoot: join(data, '..', 'profile') });
	const [result] = await exerciseDevelopmentTools(profile, page, root, 'agents', [
		{ tool: 'count_words', args: { text: 'one two three four five' } },
	]);
	expect(result).toMatch(/\b5\b/u);
}

test('IDE chat uses the extension development skill and reviewed project tools', { tag: '@electron-app-server' }, async ({ application, testWorkspace, workbench }) => {
	if (!('windows' in application)) return;
	test.setTimeout(100_000);
	const directory = testWorkspace.directory;
	const project = join(directory, 'from-chat');
	const pkg = join(directory, 'extension');
	await mkdir(pkg, { recursive: true });
	await mkdir(join(pkg, 'skills/demo'), { recursive: true });
	await writeFile(join(pkg, 'skills/demo/SKILL.md'), '---\nname: demo\ndescription: Sample extension skill.\n---\nList files.\n');
	await writeFile(join(pkg, 'plugin.json'), pluginFixture({
		id: 'local/demo', version: '0.1.0', displayName: 'Demo', compatibility: { ash: '*' },
		uiTargets: ['agents'],
	}));
	await observeDevelopmentChild(application);
	const profile = await connectProfile(application, undefined, directory, workbench.page);
	const results = await exerciseDevelopmentTools(profile, workbench.page, directory, 'ide', [
		{ tool: 'ash_extension_create', args: { directory, template: 'rust', name: 'declined' }, decision: 'Decline' },
		{ tool: 'ash_extension_create', args: { directory, template: 'rust', name: 'from-chat' }, decision: 'Approve once' },
		{ tool: 'ash_extension_check', args: { directory: project } },
		{ tool: 'ash_extension_run', args: { directory, target: 'agents' }, decision: 'Approve once' },
	]);
	await expect(stat(join(directory, 'declined'))).rejects.toMatchObject({ code: 'ENOENT' });
	expect(results[1]).toContain('created');
	expect(await readFile(join(project, 'src/main.rs'), 'utf8')).toContain('count_words');
	expect(results[2]).toContain('local/from-chat');
	expect(results[2]).toContain('cargo run -p xtask');
	expect(results[3]).toContain('launchRequested');
	await expect.poll(() => application.evaluate(() => (globalThis as { developmentPort?: string; }).developmentPort)).toBeTruthy();
	await workbench.quickaccess.runCommand('workbench.action.debug.stop');
});

async function setSourceBreakpoint(ide: Workbench, path: string, statement: string): Promise<void> {
	const lines = (await readFile(path, 'utf8')).split('\n');
	const line = lines.findIndex(text => text.includes(statement)) + 1;
	expect(line).toBeGreaterThan(0);
	await ide.quickaccess.open(path);
	await ide.quickaccess.select(path.split(/[\\/]/).at(-1)!);
	const editor = ide.editors.groupAt(0).editor;
	await editor.waitForEditorContents(contents => contents.includes(lines[0]!));
	await editor.waitForEditorFocus();
	await editor.input.press('ControlOrMeta+Home');
	for (let index = 1; index < line; index++) await editor.input.press('ArrowDown');
	await editor.waitForEditorContents(contents => contents.includes(statement));
	await editor.input.focus();
	await ide.page.keyboard.press('F9');
}

// Playwright owns the original Electron process. Attach to the actual child
// through a test-only loopback port and keep its native windows hidden.
async function observeDevelopmentChild(application: ElectronApplication): Promise<void> {
	await application.evaluate(({ app }) => {
		const processes = process.getBuiltinModule('child_process');
		const modules = process.getBuiltinModule('module');
		const spawn = processes.spawn;
		processes.spawn = ((file: string, args: string[], options: import('node:child_process').SpawnOptions) => {
			if (!options?.env?.ASH_EXTENSION_DEVELOPMENT) return spawn(file, args, options);
			processes.spawn = spawn;
			modules.syncBuiltinESMExports();
			const data = args.find(arg => arg.startsWith('--user-data-dir='))!.slice('--user-data-dir='.length);
			(globalThis as { developmentData?: string; }).developmentData = data;
			const child = spawn(file, ['--disable-gpu', '--in-process-gpu', '--require', app.getAppPath() + '/test/automation/electronWindow.cjs',
				...args, '--remote-debugging-port=0', '--use-mock-keychain'], { ...options, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
			child.stderr!.on('data', chunk => {
				const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//u.exec(String(chunk))?.[1];
				if (port) (globalThis as { developmentPort?: string; }).developmentPort = port;
			});
			return child;
		}) as typeof spawn;
		modules.syncBuiltinESMExports();
	});
}
