import { expectCodePermission } from './permissionMode.js';
import { openRecentChat, openSidebarItem } from '../../../automation/sidebar.js';
import type { Locator, Page } from '@playwright/test';
import type { PlaywrightApplication } from '../../../automation/playwrightDriver.js';
import type { BaseWindow, OpenDialogOptions } from 'electron';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { createServer, type ServerResponse } from 'node:http';
import { basename, join } from 'node:path';
import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test as base } from '../../../automation/test.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from './sessionProfileFixture.js';

interface ModelFixture { readonly url: string; readonly requests: string[]; readonly held: ServerResponse[]; }
function finishModelResponse(response: ServerResponse, number: number): void {
	response.end(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: `symphony-response-${number}`, status: 'completed', output: [{ type: 'message', id: `answer-${number}`, role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'Symphony task finished' }] }], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } })}\n\n`);
}

const test = base.extend<{ symphonyModel: ModelFixture; }>({
	symphonyModel: async ({ }, use) => {
		const requests: string[] = [];
		const held: ServerResponse[] = [];
		let slowCalls = 0;
		const server = createServer(async (request, response) => {
			if (request.method !== 'POST' || request.url !== '/v1/responses') { response.writeHead(404).end(); return; }
			let text = '';
			for await (const chunk of request) { text += chunk; }
			requests.push(text);
			response.writeHead(200, { 'Content-Type': 'text/event-stream' });
			if (text.includes('symphony-cleanup') || (text.includes('symphony-slow') && ++slowCalls === 1)) { held.push(response); response.flushHeaders(); return; }
			finishModelResponse(response, requests.length);
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		if (!address || typeof address === 'string') { throw new Error('Expected fixture model address'); }
		try { await use({ url: `http://127.0.0.1:${address.port}/v1`, requests, held }); }
		finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
	},
	backendConfiguration: async ({ symphonyModel }, use) => {
		await use(`schemaVersion = 10\n[agent.model]\nprovider = "custom-symphony-fixture"\nmodel = "gpt-6-luna"\n[connections.custom-symphony-fixture]\nprovider = "custom-symphony-fixture"\nconnection = "custom-symphony-fixture"\nbaseUrl = ${JSON.stringify(symphonyModel.url)}\n[connections.custom-symphony-fixture.custom]\nprotocol = "responses"\nname = "Symphony test model"\ncontextWindow = 272000\norder = 0\nmodel = "gpt-6-luna"\n`);
	},
});

async function addProjectFolder(client: Awaited<ReturnType<typeof connectProfile>>['client'], name: string, directory: string): Promise<void> {
	const { projects } = await client.request(APP_SERVER_METHODS['symphony/project/list'], {});
	const project = projects.find(record => record.name === name)!;
	await client.request(APP_SERVER_METHODS['symphony/project/update'], {
		commandId: 'link-' + project.projectId, projectId: project.projectId, expectedRevision: project.revision,
		change: { type: 'addSourceFolder', folder: pathToFileURL(directory).href },
	});
}

async function openNewProject(page: Page, label = 'New project') {
	await page.locator('.ash-symphony-monitor').getByRole('button', { name: label, exact: true }).click();
	return page.getByRole('dialog', { name: label, exact: true });
}

async function chooseProjectFolder(application: PlaywrightApplication, form: Locator, directory: string): Promise<void> {
	if (!('windows' in application)) throw new Error('This scenario requires the desktop directory picker');
	const create = form.getByRole('button', { name: /^(New project|新建项目)$/u });
	await expect(create).toBeDisabled();
	const original = await application.evaluateHandle(({ dialog }) => dialog.showOpenDialog);
	try {
		await application.evaluate(({ dialog }, folder) => {
			dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
		}, await realpath(directory));
		await form.getByRole('button', { name: /^(Add folders|添加目录)$/u }).click();
		await expect(create).toBeEnabled();
	} finally {
		await application.evaluate(({ dialog }, showOpenDialog) => { dialog.showOpenDialog = showOpenDialog; }, original);
		await original.dispose();
	}
}

async function dispatchTask(page: Page, directory: string, title: string, instructions: string, team?: string): Promise<void> {
	await page.getByRole('button', { name: 'New issue', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'New issue', exact: true });
	await dialog.getByRole('textbox', { name: 'Issue title' }).fill(title);
	await dialog.getByRole('textbox', { name: 'Issue description' }).fill(instructions);
	await dialog.getByRole('textbox', { name: 'Execution folder' }).fill(directory);
	await expect(dialog.getByRole('combobox', { name: 'Workflow' })).toHaveText('Project maintenance');
	if (team) await expect(dialog.getByText(`Assigned to ${team} on dispatch.`, { exact: true })).toBeVisible();
	await dialog.getByRole('button', { name: 'Create and dispatch', exact: true }).click();
	await expect(dialog).toHaveCount(0);
}

for (const [theme, scheme] of [['ash-dark', 'dark'], ['ash-high-contrast-light', 'hcLight']] as const) {
	test.describe('Symphony welcome in ' + scheme, () => {
		test.use({ electronUserSettings: { 'workbench.colorTheme': theme } });

		test('keeps the project draft, assignment and actions usable in a narrow window', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace }) => {
			if (!('windows' in application)) throw new Error('Expected Electron');
			const page = await workbench.openAgentsWindow(target.kind, 'code');
			await openSidebarItem(page, 'Symphony');
			await expect(page.locator('#app')).toHaveAttribute('data-color-scheme', scheme);
			const form = await openNewProject(page);
			await expect(form.getByRole('heading', { name: 'New project' })).toBeVisible();
			const name = form.getByRole('textbox', { name: 'Project name' });
			const lead = form.getByRole('button', { name: 'Use Symphony settings' });
			const members = form.getByRole('button', { name: /Project members/ });
			const submit = form.getByRole('button', { name: 'New project', exact: true });
			const top = (item: typeof lead) => item.evaluate(element => element.getBoundingClientRect().top);
			expect(await top(lead)).toBe(await top(members));
			await page.screenshot({ path: test.info().outputPath('symphony-empty-' + scheme + '.png'), scale: 'css' });
			await name.fill('Launch notes');
			await chooseProjectFolder(application, form, testWorkspace.directory);
			await name.press('Tab');
			await expect(lead).toBeFocused();
			await lead.press('Tab');
			await expect(members).toBeFocused();
			await members.press('Enter');
			await page.getByRole('menuitemcheckbox', { name: 'Reviewer', exact: true }).click();
			const defaultBot = form.getByRole('button', { name: 'Default Bot, Ash' });
			const window = await application.browserWindow(page);
			await window.evaluate(owner => owner.setBounds({ width: 680, height: 660 }));
			await window.dispose();
			await expect.poll(async () => (await top(members)) - (await top(defaultBot))).toBe(0);
			await expect(form.getByRole('button', { name: 'Project members, Reviewer' })).toBeVisible();
			await expect(name).toHaveValue('Launch notes');
			expect(await form.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			await expect(submit).toBeInViewport({ ratio: 1 });
			await expect(members).toBeInViewport({ ratio: 1 });
			await page.screenshot({ path: test.info().outputPath('symphony-narrow-' + scheme + '.png'), scale: 'css' });
			await defaultBot.click();
			await page.getByRole('menuitemradio', { name: 'Software development team', exact: true }).click();
			const team = form.getByRole('button', { name: 'Issue team, Software development team' });
			await expect(members).toHaveCount(0);
			expect(await team.evaluate(element => element.getBoundingClientRect().width)).toBe(await form.locator('.ash-project-name').evaluate(element => element.getBoundingClientRect().width));
			await team.click();
			await page.getByRole('menuitemradio', { name: 'Ash', exact: true }).click();
			await expect(form.getByRole('button', { name: 'Project members, Reviewer' })).toBeVisible();
			const pin = form.getByRole('checkbox', { name: 'Pin to sidebar' });
			const control = (await pin.boundingBox())!;
			const check = (await form.locator('.ash-checkbox-checkmark').boundingBox())!;
			expect(check.x + check.width / 2).toBeCloseTo(control.x + control.width / 2, 0);
			await pin.press('Tab');
			await expect(form.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
			await page.keyboard.press('Tab');
			await expect(submit).toBeFocused();
			await expect(submit).toBeInViewport();
			await submit.click();
			await page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Projects', exact: true }).click();
			const metadata = page.locator('.ash-project-card-meta');
			await expect(metadata).toBeInViewport({ ratio: 1 });
			expect(await metadata.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			await page.screenshot({ path: test.info().outputPath('symphony-counts-' + scheme + '.png'), scale: 'css' });
		});
	});
}

test('Symphony creates one pinned project with the selected Bots and no issues', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace }) => {
	const agents = join(testWorkspace.directory, '.ash', 'agents');
	await mkdir(agents, { recursive: true });
	await writeFile(join(agents, 'planner.md'), '---\nname: planner\ndescription: Plans project tasks.\n---\nPlan the next step.\n');
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await openSidebarItem(page, 'Symphony');
	const form = await openNewProject(page);
	await form.getByRole('textbox', { name: 'Project name' }).fill('Roadmap');
	await chooseProjectFolder(application, form, testWorkspace.directory);
	await form.getByRole('button', { name: 'Use Symphony settings' }).click();
	await page.getByRole('menuitemradio', { name: 'planner', exact: true }).click();
	await form.getByRole('button', { name: /Project members/ }).press('Enter');
	await page.getByRole('menuitemcheckbox', { name: 'Reviewer', exact: true }).click();
	await expect(form.getByRole('button', { name: 'Project members, Reviewer' })).toBeVisible();
	await form.getByRole('button', { name: 'New project', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Roadmap', exact: true })).toBeVisible();
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const { projects } = await client.request(APP_SERVER_METHODS['symphony/project/list'], {});
		expect(projects.map(project => project.name)).toEqual(['Roadmap']);
		expect((await client.request(APP_SERVER_METHODS['project/list'], { scope: 'code' })).projects).toEqual([]);
		const projectId = projects[0]!.projectId;
		await expect.poll(async () => {
			const project = await client.request(APP_SERVER_METHODS['symphony/project/read'], { projectId });
			if (!project.defaultTeamId) return undefined;
			const { team } = await client.request(APP_SERVER_METHODS['team/read'], { teamId: project.defaultTeamId });
			return { lead: team.members.find(member => member.agentId === team.coordinatorId)?.name, names: team.members.map(member => member.name).sort() };
		}).toEqual({ lead: 'planner', names: ['Ash', 'Reviewer', 'planner'] });
		expect((await client.request(APP_SERVER_METHODS['symphony/read'], {})).conversations).toEqual([]);
		await expect(page.getByRole('button', { name: 'Workflows', exact: true })).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Pull issues' })).toBeVisible();
		const projectsTree = page.getByRole('tree', { name: 'Projects', exact: true });
		await expect(projectsTree.getByRole('treeitem')).toHaveCount(3);
		await expect(projectsTree.getByRole('treeitem', { name: 'Projects', exact: true })).not.toHaveAttribute('aria-expanded');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await expect(page.locator(`.ash-sessions-list:visible [data-project-id="${projectId}"]`)).toHaveCount(0);
	} finally { await connection.close(); }
});

test('Symphony dispatches an Issue to the selected software development team in one session', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await openSidebarItem(page, 'Symphony');
	const form = await openNewProject(page);
	await form.getByRole('textbox', { name: 'Project name' }).fill('Delivery');
	await form.getByRole('button', { name: 'Use Symphony settings' }).click();
	await page.getByRole('menuitemradio', { name: 'Software development team', exact: true }).click();
	await expect(form.getByRole('button', { name: 'Issue team, Software development team' })).toBeVisible();
	await expect(form.getByRole('button', { name: /Project members/ })).toHaveCount(0);
	await form.screenshot({ path: testInfo.outputPath('symphony-team.png') });
	await form.getByRole('button', { name: 'New project', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Delivery', exact: true })).toBeVisible();
	await dispatchTask(page, testWorkspace.directory, 'Verify export', 'Check the generated report', 'Software development team');
	await expect(page.getByRole('list', { name: 'Human review', exact: true }).getByRole('button', { name: /Verify export/ })).toBeVisible({ timeout: 20_000 });
	await page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Projects', exact: true }).click();
	await expect(page.locator('.ash-project-card-open')).toHaveAccessibleDescription('Pending 0 · Running 0 · Awaiting review 1');
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const { projects } = await client.request(APP_SERVER_METHODS['symphony/project/list'], {});
		const project = projects[0]!;
		expect(project.issueTeamId).toBe('team:builtin:software-development');
		expect(project.defaultTeamId).toBeFalsy();
		const { conversations } = await client.request(APP_SERVER_METHODS['symphony/read'], {});
		expect(conversations).toHaveLength(1);
		expect(conversations[0]!.projectId).toBe(project.projectId);
		const { runs } = await client.request(APP_SERVER_METHODS['team/run/list'], { teamId: project.issueTeamId! });
		expect(runs).toHaveLength(1);
		const run = runs[0]!;
		expect(run.members).toHaveLength(6);
		expect(run.sessionId).toBe(conversations[0]!.sessionId);
		expect(run.coordinatorThreadId).toBe(conversations[0]!.threadId);
		expect(symphonyModel.requests).toHaveLength(1);
		for (const part of ['team_run_id: ' + run.runId, 'team lead, Project manager', 'Test engineer (member_id:', 'Check the generated report']) {
			expect(symphonyModel.requests[0]).toContain(part);
		}
	} finally { await connection.close(); }
});

test.describe('Symphony project menu', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN' } });

	test('dismisses the non-modal Symphony project form and persists its description, repositories and folders', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace }, testInfo) => {
		if (!('windows' in application)) throw new Error('This scenario requires the desktop directory picker');
		const workspace = await realpath(testWorkspace.directory);
		const folders = [join(workspace, 'frontend'), join(workspace, 'backend')];
		// Ash displays lower-case Windows drive letters, while the server persists canonical paths.
		const displayedFolders = folders.map(folder => folder.replace(/^[A-Z](?=:)/u, drive => drive.toLowerCase()));
		await Promise.all(folders.map(folder => mkdir(folder)));
		const originals = await application.evaluateHandle(({ dialog }) => dialog.showOpenDialog);
		const connection = await connectProfile(application, undefined, workspace, workbench.page);
		try {
			await application.evaluate(({ dialog }, filePaths) => {
				dialog.showOpenDialog = async (owner: BaseWindow | OpenDialogOptions, options?: OpenDialogOptions) => {
					const request = options ?? owner;
					if (!('properties' in request) || !request.properties?.includes('openDirectory') || !request.properties.includes('multiSelections')) {
						throw new Error('Expected a multi-folder picker');
					}
					return { canceled: false, filePaths };
				};
			}, folders);
			const page = await workbench.openAgentsWindow(target.kind, 'code');
			await openSidebarItem(page, '交响曲');
			const projects = page.getByRole('tree', { name: '项目', exact: true });
			const heading = projects.getByRole('treeitem', { name: '项目', exact: true });
			const create = heading.getByRole('button', { name: '新建项目', exact: true });
			const form = page.getByRole('dialog', { name: '新建项目', exact: true });
			const name = form.getByRole('textbox', { name: '项目名称', exact: true });
			await create.press('Enter');
			await expect(name).toBeFocused();
			const fields = form.locator('.ash-project-name, .ash-input-box');
			await expect(fields).toHaveCount(3);
			for (const field of await fields.all()) {
				await expect(field).toHaveCSS('border-radius', '8px');
			}
			// Fractional display scaling rounds the field's border to device pixels.
			await expect(fields.nth(0)).toHaveJSProperty('offsetHeight', 28);
			await expect(fields.nth(2)).toHaveJSProperty('offsetHeight', 28);
			await expect(form).toHaveClass(/ash-dialog-nonmodal/u);
			await expect(form).not.toHaveAttribute('aria-modal', 'true');
			await heading.click({ position: { x: 10, y: 10 } });
			await expect(form).toBeHidden();
			await expect(create).toBeFocused();
			await create.press('Enter');
			await page.keyboard.press('Escape');
			await expect(form).toBeHidden();
			await create.press('Enter');
			await name.fill('Delivery');
			await heading.click({ position: { x: 10, y: 10 } });
			await page.getByRole('button', { name: '继续编辑', exact: true }).click();
			await expect(name).toHaveValue('Delivery');
			const description = form.getByRole('textbox', { name: '项目描述', exact: true });
			const descriptionLines = ['协调前端和后端交付', '每周同步进度'];
			const visibleLines = await description.evaluate(input => {
				const { paddingTop, paddingBottom, lineHeight } = getComputedStyle(input);
				return (input.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom)) / parseFloat(lineHeight);
			});
			expect(visibleLines).toBeGreaterThanOrEqual(3);
			await description.fill(descriptionLines[0]!);
			await description.press('Enter');
			await page.keyboard.insertText(descriptionLines[1]!);
			await expect(description).toHaveValue(descriptionLines.join('\n'));
			await form.getByRole('button', { name: '使用交响曲设置' }).click();
			await page.getByRole('menuitemradio', { name: '软件开发团队', exact: true }).click();
			await expect(form.getByRole('button', { name: '处理 Issue 的团队，软件开发团队' })).toBeVisible();
			const repositories = ['https://example.test/team/frontend.git', 'git@example.test:team/backend.git'];
			const repositoryFields = form.getByRole('group', { name: '仓库 URL', exact: true });
			const urls = repositoryFields.getByRole('textbox');
			const addUrl = repositoryFields.getByRole('button', { name: '添加仓库链接', exact: true });
			await expect(urls).toHaveCount(1);
			await expect(urls.first()).toHaveAttribute('placeholder', 'https://github.com/owner/repo');
			const addButtonBounds = (await addUrl.boundingBox())!;
			const firstUrlBounds = (await repositoryFields.locator('.ash-input-box').first().boundingBox())!;
			expect(addButtonBounds.y + addButtonBounds.height).toBeLessThanOrEqual(firstUrlBounds.y);
			expect(addButtonBounds.x + addButtonBounds.width).toBeCloseTo(firstUrlBounds.x + firstUrlBounds.width, 0);
			await form.screenshot({ path: testInfo.outputPath('symphony-repository-placeholder-zh-cn.png') });
			const help = repositoryFields.getByRole('button', { name: '关于仓库 URL', exact: true });
			const hintText = 'Ash 只保存地址，不会克隆仓库。';
			const hint = page.getByRole('tooltip').filter({ hasText: hintText });
			await expect(repositoryFields.getByText(hintText, { exact: true })).toBeHidden();
			await expect(urls.first()).toHaveAccessibleDescription(hintText);
			// The team menu can close directly over the help button.
			await name.hover();
			await help.hover();
			await expect(hint).toBeVisible();
			const hintBounds = (await hint.boundingBox())!;
			const formBounds = (await form.boundingBox())!;
			expect(hintBounds.x).toBeGreaterThanOrEqual(formBounds.x);
			expect(hintBounds.x + hintBounds.width).toBeLessThanOrEqual(formBounds.x + formBounds.width);
			await form.screenshot({ path: testInfo.outputPath('symphony-repository-help-zh-cn.png') });
			await name.hover();
			await expect(hint).toBeHidden();
			await help.focus();
			await expect(hint).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(hint).toBeHidden();
			await expect(form).toBeVisible();
			await urls.first().fill(repositories[0]!);
			await addUrl.click();
			await expect(urls).toHaveCount(2);
			const secondUrl = repositoryFields.getByRole('textbox', { name: '仓库 URL 2', exact: true });
			await expect(secondUrl).toBeFocused();
			await secondUrl.fill(repositories[1]!);
			await addUrl.press('Enter');
			await expect(repositoryFields.getByRole('textbox', { name: '仓库 URL 3', exact: true })).toBeFocused();
			const directories = form.getByRole('group', { name: '本地工作目录', exact: true });
			const addFolders = directories.getByRole('button', { name: '添加目录', exact: true });
			await expect(directories.getByRole('button')).toHaveCount(1);
			await expect(addFolders).toHaveClass(/\bicon-only\b/u);
			const addFolderBounds = (await addFolders.boundingBox())!;
			expect(addFolderBounds.x).toBeCloseTo(addButtonBounds.x, 0);
			expect(addFolderBounds.width).toBe(addButtonBounds.width);
			await addFolders.press('Enter');
			await expect(directories.getByRole('listitem').locator('> span')).toHaveText(displayedFolders);
			await expect(addFolders).toBeFocused();
			await form.screenshot({ path: testInfo.outputPath('symphony-new-project-zh-cn.png') });
			await form.getByRole('button', { name: '新建项目', exact: true }).click();
			const item = projects.getByRole('treeitem', { name: 'Delivery', exact: true });
			await expect(item).toBeVisible();
			const { projects: saved } = await connection.client.request(APP_SERVER_METHODS['symphony/project/list'], {});
			expect(saved).toHaveLength(1);
			expect(saved[0]).toMatchObject({ name: 'Delivery', issueTeamId: 'team:builtin:software-development', description: descriptionLines.join('\n'), repositoryUrls: repositories });
			expect(saved[0]!.sourceFolders.map(folder => fileURLToPath(folder))).toEqual(folders);
			for (const folder of folders) expect(await readdir(folder)).toEqual([]);

			await item.click({ button: 'right' });
			await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
			const edit = page.getByRole('dialog', { name: '编辑项目', exact: true });
			await expect(edit.getByRole('textbox', { name: '项目描述', exact: true })).toHaveValue(descriptionLines.join('\n'));
			const editTeam = edit.getByRole('combobox', { name: '处理 Issue 的团队' });
			await expect(editTeam).toHaveText('软件开发团队');
			await editTeam.click();
			await page.getByRole('option', { name: '使用交响曲设置', exact: true }).click();
			await expect(editTeam).toHaveText('使用交响曲设置');
			const editUrls = edit.getByRole('group', { name: '仓库 URL', exact: true });
			await expect(editUrls.getByRole('textbox', { name: '仓库 URL 1', exact: true })).toHaveValue(repositories[0]!);
			await expect(editUrls.getByRole('textbox', { name: '仓库 URL 2', exact: true })).toHaveValue(repositories[1]!);
			await editUrls.getByRole('button', { name: '移除仓库链接 2', exact: true }).click();
			await expect(editUrls.getByRole('textbox')).toHaveCount(1);
			await expect(editUrls.getByRole('textbox')).toBeFocused();
			const editDirectories = edit.getByRole('group', { name: '本地工作目录', exact: true });
			await editDirectories.getByRole('button', { name: `移除 ${displayedFolders[1]}`, exact: true }).click();
			await expect(editDirectories.getByRole('listitem').locator('> span')).toHaveText(displayedFolders.slice(0, 1));
			await expect(editDirectories.getByRole('button', { name: '添加目录', exact: true })).toBeFocused();
			await edit.getByRole('button', { name: '保存更改', exact: true }).click();
			await expect(edit).toBeHidden();
			const project = await connection.client.request(APP_SERVER_METHODS['symphony/project/read'], { projectId: saved[0]!.projectId });
			expect(project.issueTeamId).toBeUndefined();
			expect(project.repositoryUrls).toEqual(repositories.slice(0, 1));
			expect(project.sourceFolders.map(folder => fileURLToPath(folder))).toEqual(folders.slice(0, 1));
		} finally {
			await application.evaluate(({ dialog }, original) => { dialog.showOpenDialog = original; }, originals);
			await connection.close();
		}
	});

	test('creates and sorts projects from the sidebar and groups pinned projects above them', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace }, testInfo) => {
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		await openSidebarItem(page, '交响曲');
		const projects = page.getByRole('tree', { name: '项目', exact: true });
		const heading = projects.getByRole('treeitem', { name: '项目', exact: true });
		const toolbar = heading.getByRole('toolbar', { name: '项目操作' });
		const create = toolbar.getByRole('button', { name: '新建项目', exact: true });
		const quick = new QuickAccess(page);
		for (const title of ['Alpha', 'Zulu', 'Delivery']) {
			await expect(create).toBeEnabled();
			if (title === 'Alpha') await quick.runCommand('sessions.symphony.createProject');
			else if (title === 'Zulu') {
				await heading.click({ button: 'right' });
				await page.getByRole('menuitem', { name: '新建项目', exact: true }).click();
			} else await create.press('Enter');
			const dialog = page.getByRole('dialog', { name: '新建项目', exact: true });
			await dialog.getByRole('checkbox', { name: '在侧栏置顶' }).uncheck();
			await dialog.getByRole('textbox', { name: '项目名称', exact: true }).fill(title);
			const directory = join(testWorkspace.directory, title);
			await mkdir(directory, { recursive: true });
			await chooseProjectFolder(application, dialog, directory);
			await dialog.getByRole('button', { name: '新建项目', exact: true }).click();
			await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
		}
		const delivery = projects.getByRole('treeitem', { name: 'Delivery', exact: true });
		await delivery.click({ button: 'right' });
		await page.getByRole('menuitem', { name: '置顶', exact: true }).click();
		const rowNames = () => projects.getByRole('treeitem').evaluateAll(rows => rows.map(row => row.getAttribute('aria-label')));
		const sort = toolbar.getByRole('button', { name: '排序方式', exact: true });
		await quick.runCommand('sessions.symphony.sortProjects');
		await page.getByRole('menuitemradio', { name: '创建时间', exact: true }).click();
		await expect.poll(rowNames).toEqual(['置顶', 'Delivery', '项目', 'Zulu', 'Alpha']);
		await heading.click({ button: 'right' });
		await page.getByRole('menuitem', { name: '排序方式', exact: true }).click();
		await expect(page.getByRole('menuitemradio', { name: '创建时间', exact: true })).toHaveAttribute('aria-checked', 'true');
		await page.keyboard.press('Escape');
		await heading.hover();
		await expect(toolbar).toHaveCSS('opacity', '1');
		const sortBounds = (await sort.boundingBox())!;
		const createBounds = (await create.boundingBox())!;
		const groupBounds = (await heading.boundingBox())!;
		expect(groupBounds.x + groupBounds.width - createBounds.x - createBounds.width).toBeCloseTo(4, 0);
		expect(sortBounds.x + sortBounds.width).toBeLessThanOrEqual(createBounds.x);
		expect(sortBounds.y).toBe(createBounds.y);
		await sort.click();
		await expect(page.getByRole('menuitemradio', { name: '创建时间', exact: true })).toHaveAttribute('aria-checked', 'true');
		await page.getByRole('menuitemradio', { name: '按名称', exact: true }).click();
		await expect.poll(rowNames).toEqual(['置顶', 'Delivery', '项目', 'Alpha', 'Zulu']);
		await sort.press('Tab');
		await expect(create).toBeFocused();
		await page.keyboard.press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/按 Tab 聚焦「项目」标题旁的「排序方式」和「新建项目」/u);
		await page.keyboard.press('Escape');
		await heading.hover();
		await expect(page.locator('[data-part="sidebar"] > .ash-pane-composite-title')).toBeHidden();
		await page.screenshot({ path: testInfo.outputPath('symphony-project-sidebar-zh-cn.png') });
		const monitor = page.locator('.ash-symphony-monitor');
		await page.locator('[data-part="titlebar"]').getByRole('button', { name: '项目', exact: true }).click();
		const cards = monitor.locator('.ash-project-card-open');
		await expect(cards).toHaveCount(3);
		await expect(cards.first()).toHaveAccessibleName('Delivery');
		await expect(cards.first().locator('time')).toBeVisible();
		await expect(cards.first()).toHaveAccessibleDescription('待处理 0 · 运行中 0 · 待审阅 0');
		await expect(cards.first()).toBeFocused();
		await expect(monitor.getByRole('button', { name: '新建 Issue' })).toHaveCount(0);
		await expect(delivery.locator('.ash-icon-kanban')).toBeVisible();
		await page.screenshot({ path: testInfo.outputPath('symphony-projects-zh-cn.png'), scale: 'css' });
		await cards.first().press('Shift+F10');
		await expect(page.getByRole('menuitem', { name: '取消置顶', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(cards.first()).toBeFocused();
		const cardToolbar = monitor.getByRole('toolbar', { name: 'Delivery', exact: true });
		const more = cardToolbar.getByRole('button', { name: '更多操作', exact: true });
		const pin = cardToolbar.getByRole('button', { name: '置顶项目', exact: true });
		const unpin = cardToolbar.getByRole('button', { name: '取消置顶项目', exact: true });
		await page.keyboard.press('Tab');
		await expect(more).toBeFocused();
		await more.press('ArrowRight');
		await expect(unpin).toBeFocused();
		await expect(unpin).toHaveAttribute('aria-pressed', 'true');
		await unpin.press('Enter');
		await expect.poll(rowNames).toEqual(['项目', 'Alpha', 'Delivery', 'Zulu']);
		await expect(pin).toBeFocused();
		await expect(pin).toHaveAttribute('aria-pressed', 'false');
		await pin.press('ArrowLeft');
		await expect(more).toBeFocused();
		await more.press('Enter');
		await expect(more).toHaveAttribute('aria-expanded', 'true');
		const cardMenu = page.getByRole('menu');
		await expect(cardMenu.getByRole('menuitem').locator('.ash-button-label')).toHaveText(['置顶', '编辑', '归档', '删除']);
		await page.screenshot({ path: testInfo.outputPath('symphony-project-card-menu-zh-cn.png'), scale: 'css' });
		await cardMenu.getByRole('menuitem', { name: '置顶', exact: true }).press('p');
		await expect.poll(rowNames).toEqual(['置顶', 'Delivery', '项目', 'Alpha', 'Zulu']);
		await expect(more).toBeFocused();
		await expect(unpin).toHaveAttribute('aria-pressed', 'true');
		await monitor.getByRole('button', { name: '搜索项目' }).click();
		const search = monitor.getByRole('searchbox', { name: '搜索项目' });
		await search.fill('zu');
		await expect(cards).toHaveCount(1);
		await search.press('Enter');
		await expect(cards).toBeFocused();
		await cards.press('Alt+F2');
		await expect(page.locator('.ash-accessible-view-content')).toHaveValue('项目\nZulu · 待处理 0 · 运行中 0 · 待审阅 0');
		await page.keyboard.press('Escape');
		await expect(cards).toBeFocused();
		await cards.press('Enter');
		await expect(page.locator('[data-part="titlebar"]').getByRole('heading', { name: 'Zulu', exact: true })).toBeVisible();
		await expect(monitor.getByRole('button', { name: '新建 Issue' })).toBeEnabled();
		const titlebar = page.locator('[data-part="titlebar"]');
		await page.screenshot({ path: testInfo.outputPath('symphony-titlebar-zh-cn.png'), scale: 'css' });
		const switcher = titlebar.getByRole('button', { name: '切换项目' });
		await titlebar.getByRole('button', { name: '项目', exact: true }).press('ArrowRight');
		await expect(switcher).toBeFocused();
		await switcher.press('ArrowRight');
		await expect(titlebar.getByRole('button', { name: '项目操作', exact: true })).toBeFocused();
		await switcher.click();
		await page.getByRole('menuitemradio', { name: 'Alpha' }).click();
		await expect(titlebar.getByRole('heading', { name: 'Alpha', exact: true })).toBeVisible();

		await quick.runCommand('sessions.open.discussions');
		await expect(page.locator('.ash-contacts-directory')).toBeVisible();
		await openSidebarItem(page, '交响曲');
		await monitor.getByRole('button', { name: 'Zulu', exact: true }).click();
		await expect(page.locator('[data-part="titlebar"]').getByRole('heading', { name: 'Zulu', exact: true })).toBeVisible();
		await delivery.click();
		await expect(page.locator('[data-part="titlebar"]').getByRole('heading', { name: 'Delivery', exact: true })).toBeVisible();
	});

	test('opens the Symphony project menu, archives the project, and restores it from settings', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace }, testInfo) => {
		const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
		try {
			const { client } = connection;
			const { project: code } = await client.request(APP_SERVER_METHODS['project/create'], {
				commandId: 'code-delivery-fixture', projectId: 'code-delivery-fixture', name: 'Delivery', description: 'Code work', materials: [], scope: 'code',
			});
			const codeProjectUnchanged = async () => expect(await client.request(APP_SERVER_METHODS['project/read'], { projectId: code.projectId, scope: 'code' })).toEqual({ project: code });
			const page = await workbench.openAgentsWindow(target.kind, 'code');
			const codeProject = page.locator(`.ash-sessions-list:visible [data-project-id="${code.projectId}"]`);
			const codeToolbar = codeProject.getByRole('toolbar');
			await codeProject.hover();
			await expect(codeToolbar).toHaveCSS('opacity', '1');
			const codeRowBounds = (await codeProject.boundingBox())!;
			const codeActionBounds = (await codeToolbar.getByRole('button').last().boundingBox())!;
			const codeActionInset = codeRowBounds.x + codeRowBounds.width - codeActionBounds.x - codeActionBounds.width;
			await page.screenshot({ path: testInfo.outputPath('code-project-row-zh-cn.png') });
			await openSidebarItem(page, '交响曲');
			const projects = page.getByRole('tree', { name: '项目', exact: true });
			const project = projects.getByRole('treeitem', { name: 'Delivery', exact: true });
			await expect(project).toHaveCount(0);
			const form = await openNewProject(page, '新建项目');
			const name = form.getByRole('textbox', { name: '项目名称' });
			await name.fill('Delivery');
			await chooseProjectFolder(application, form, testWorkspace.directory);
			await name.press('Enter');
			await expect(project).toBeVisible();
			await codeProjectUnchanged();
			const { projects: saved } = await client.request(APP_SERVER_METHODS['symphony/project/list'], {});
			expect(saved.map(project => project.name)).toEqual(['Delivery']);
			expect(saved[0]!.projectId).not.toBe(code.projectId);

			const allProjects = projects.getByRole('treeitem', { name: '全部项目', exact: true });
			const menu = page.getByRole('menu');
			const action = (name: string) => menu.getByRole('menuitem', { name, exact: true });
			await expect(allProjects).toHaveCount(0);
			const quick = new QuickAccess(page);
			await quick.open('>sessions.symphony.showAllProjects');
			await expect(quick.element.getByText('没有匹配结果', { exact: true })).toBeVisible();
			await quick.close();
			const rowToolbar = project.getByRole('toolbar', { name: '项目操作', exact: true });
			const rowMenu = rowToolbar.getByRole('button', { name: '更多项目操作', exact: true });
			const unpin = rowToolbar.getByRole('button', { name: '取消置顶', exact: true });
			await project.hover();
			await expect(rowToolbar).toHaveCSS('opacity', '1');
			const rowBounds = (await project.boundingBox())!;
			const buttonBounds = (await rowMenu.boundingBox())!;
			const pinBounds = (await unpin.boundingBox())!;
			const titleBounds = (await project.getByText('Delivery', { exact: true }).boundingBox())!;
			expect(pinBounds.x).toBeGreaterThanOrEqual(titleBounds.x + titleBounds.width);
			expect(buttonBounds.x - pinBounds.x - pinBounds.width).toBeCloseTo(4, 0);
			expect(pinBounds.y + pinBounds.height / 2).toBeCloseTo(buttonBounds.y + buttonBounds.height / 2, 0);
			expect(buttonBounds.width).toBe(codeActionBounds.width);
			expect(buttonBounds.height).toBe(codeActionBounds.height);
			expect(rowBounds.x + rowBounds.width - buttonBounds.x - buttonBounds.width).toBeCloseTo(codeActionInset, 0);
			expect(buttonBounds.y - rowBounds.y).toBeCloseTo(4, 0);
			await page.screenshot({ path: testInfo.outputPath('symphony-pinned-project-row-zh-cn.png') });
			const navigationPane = page.locator('.ash-symphony-project-navigation');
			const scrollTrack = navigationPane.locator('.ash-scrollbar-track-vertical');
			await expect(scrollTrack).toHaveAttribute('hidden', '');
			await navigationPane.evaluate(nav => { nav.style.height = '96px'; });
			await expect(scrollTrack).not.toHaveAttribute('hidden', '');
			const scrollBounds = (await scrollTrack.boundingBox())!;
			const scrolledButtonBounds = (await rowMenu.boundingBox())!;
			expect(scrolledButtonBounds.x + scrolledButtonBounds.width).toBeLessThanOrEqual(scrollBounds.x);
			await navigationPane.evaluate(nav => { nav.style.removeProperty('height'); });
			await expect(scrollTrack).toHaveAttribute('hidden', '');
			await rowMenu.click();
			await expect(rowMenu).toHaveAttribute('aria-expanded', 'true');
			await expect(menu.getByRole('menuitem').locator('.ash-button-label')).toHaveText(['取消置顶', '编辑', '归档', '删除']);
			const popup = page.locator('.ash-context-view').filter({ has: menu });
			const rowPopup = (await popup.boundingBox())!;
			expect(Math.abs(rowPopup.x + rowPopup.width - buttonBounds.x - buttonBounds.width)).toBeLessThanOrEqual(1);
			await page.screenshot({ path: testInfo.outputPath('symphony-project-menu-zh-cn.png') });
			await expect(page.getByRole('heading', { name: 'Delivery', exact: true })).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(rowMenu).toHaveAttribute('aria-expanded', 'false');
			await expect(rowMenu).toBeFocused();
			await project.click();
			await projects.press('Tab');
			await expect(unpin).toBeFocused();
			await unpin.press('ArrowRight');
			await expect(rowMenu).toBeFocused();
			await rowMenu.press('Shift+Tab');
			await expect(projects).toBeFocused();
			const projectActions = page.getByRole('button', { name: '项目操作', exact: true });
			await projectActions.press('Enter');
			await expect(menu.getByRole('menuitem').locator('.ash-button-label')).toHaveText(['取消置顶', '编辑', '归档', '删除']);
			expect(Math.abs((await popup.boundingBox())!.x - (await projectActions.boundingBox())!.x)).toBeLessThanOrEqual(1);
			await expect(menu.locator('.ash-menu-action-icon')).toHaveCount(0);
			await expect(menu.locator('.ash-menu-keybinding')).toHaveText(['P', 'E', 'A', process.platform === 'darwin' ? '⌫' : 'Delete']);
			await page.keyboard.press('p');
			await expect(unpin).toHaveCount(0);
			await project.hover();
			await expect(rowToolbar).toHaveCSS('opacity', '1');
			await page.screenshot({ path: testInfo.outputPath('symphony-project-row-zh-cn.png') });
			await project.click({ button: 'right' });
			await expect(menu.getByRole('menuitem').locator('.ash-button-label')).toHaveText(['置顶', '编辑', '归档', '删除']);
			await action('置顶').click();
			await unpin.press('Enter');
			await expect(unpin).toHaveCount(0);
			await expect(projects).toBeFocused();
			await rowMenu.press('Enter');
			await action('编辑').click();
			const edit = page.getByRole('dialog', { name: '编辑项目', exact: true });
			const projectName = edit.getByRole('textbox', { name: '项目名称' });
			await expect(projectName).toHaveValue('Delivery');
			await projectName.fill('Orchestration');
			await edit.getByRole('button', { name: '保存更改', exact: true }).click();
			const renamed = projects.getByRole('treeitem', { name: 'Orchestration', exact: true });
			await expect(renamed).toBeVisible();
			await codeProjectUnchanged();
			await renamed.click({ button: 'right' });
			await action('归档').press('Enter');
			const confirmation = page.getByRole('dialog').filter({ hasText: '归档项目“Orchestration”？' });
			await confirmation.getByRole('button', { name: '取消', exact: true }).click();
			await expect(renamed).toBeVisible();
			await renamed.click({ button: 'right' });
			await action('归档').press('Enter');
			await confirmation.getByRole('button', { name: '归档', exact: true }).click();
			await expect(renamed).toHaveCount(0);
			await expect(page.getByRole('heading', { name: '暂无项目' })).toBeVisible();
			await expect(page.getByRole('region', { name: 'Issue 看板' })).toHaveCount(0);
			await expect(page.getByRole('heading', { name: '全部项目', exact: true })).toHaveCount(0);
			expect((await client.request(APP_SERVER_METHODS['symphony/project/list'], {})).projects).toEqual([]);
			const archivedProject = (await client.request(APP_SERVER_METHODS['symphony/project/list'], { includeArchived: true })).projects[0]!;
			expect(archivedProject).toMatchObject({ projectId: saved[0]!.projectId, name: 'Orchestration', archived: true, deleted: false });

			await page.keyboard.press('ControlOrMeta+,');
			const settings = page.locator('.ash-sessions-settings');
			const navigation = sessionsSettingsNavigation(settings);
			await navigation.getByRole('button', { name: '已归档', exact: true }).click();
			const settingsToolbar = page.locator('.ash-settings-section-editor-toolbar');
			const collections = settings.getByRole('tablist', { name: '归档内容' });
			const sessions = collections.getByRole('tab', { name: '会话', exact: true });
			const archivedProjects = collections.getByRole('tab', { name: '项目', exact: true });
			const restore = settings.getByRole('button', { name: '恢复项目 Orchestration', exact: true });
			await expect(sessions).toHaveAttribute('aria-selected', 'true');
			await expect(restore).toHaveCount(0);
			await sessions.press('ArrowRight');
			await expect(archivedProjects).toBeFocused();
			await archivedProjects.press('Enter');
			await expect(restore).toBeVisible();
			await expect(settingsToolbar.getByRole('button', { name: '更多操作', exact: true })).toHaveCount(0);
			await page.screenshot({ path: testInfo.outputPath('symphony-archived-projects-zh-cn.png') });
			await restore.click();
			await expect(restore).toHaveCount(0);
			await expect(settings.getByText('暂无已归档项目', { exact: true })).toBeVisible();
			await navigation.getByRole('button', { name: '返回应用', exact: true }).click();
			await expect(renamed).toBeVisible();
			await page.locator('.ash-symphony-monitor').getByRole('button', { name: 'Orchestration', exact: true }).click();
			await expect(page.getByRole('heading', { name: 'Orchestration', exact: true })).toBeVisible();
			const restoredBoard = page.getByRole('region', { name: 'Issue 看板' });
			await expect(restoredBoard).toBeVisible();
			await expect(restoredBoard.getByRole('heading', { name: /（0）$/u })).toHaveCount(7);
			await expect(restoredBoard.getByRole('listitem')).toHaveCount(0);
			expect((await client.request(APP_SERVER_METHODS['symphony/project/list'], {})).projects[0]).toMatchObject({ projectId: archivedProject.projectId, archived: false });
			await projectActions.click();
			await action('删除').click();
			const deletion = page.getByRole('dialog').filter({ hasText: '删除项目“Orchestration”？' });
			await deletion.getByRole('button', { name: '取消', exact: true }).click();
			await expect(renamed).toBeVisible();
			await page.locator('[data-part="titlebar"]').getByRole('button', { name: '项目', exact: true }).click();
			await page.locator('.ash-project-card-open').click({ button: 'right' });
			await expect(menu.getByRole('menuitem').locator('.ash-button-label')).toHaveText(['置顶', '编辑', '归档', '删除']);
			await action('删除').click();
			await deletion.getByRole('button', { name: '删除', exact: true }).click();
			await expect(renamed).toHaveCount(0);
			await expect(page.getByRole('heading', { name: '暂无项目' })).toBeVisible();
			expect((await client.request(APP_SERVER_METHODS['symphony/project/list'], { includeArchived: true })).projects).toEqual([]);
			await codeProjectUnchanged();
		} finally { await connection.close(); }
	});
});

test('Symphony display options update the project board and save its shared default', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await openSidebarItem(page, 'Symphony');
	const name = (await openNewProject(page)).getByRole('textbox', { name: 'Project name' });
	await name.fill('Delivery');
	await name.press('Enter');
	const monitor = page.locator('.ash-symphony-monitor');
	const trigger = monitor.getByRole('button', { name: 'Display options', exact: true });
	await expect(trigger).toBeVisible();
	for (const [index, subject] of ['Review release notes', 'Audit dependencies'].entries()) {
		await monitor.getByRole('button', { name: 'New issue', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'New issue', exact: true });
		const folder = dialog.getByRole('textbox', { name: 'Execution folder' });
		if (index === 0) await folder.fill(testWorkspace.directory);
		else await expect(folder).toHaveCount(0);
		const title = dialog.getByRole('textbox', { name: 'Issue title' });
		await title.fill(subject);
		await title.press('Enter');
		await expect(dialog).toHaveCount(0);
	}
	const board = monitor.getByRole('region', { name: 'Issue board', exact: true });
	await expect(board.getByRole('heading')).toHaveText(['Backlog2']);
	const agent = monitor.getByRole('button', { name: 'Agent', exact: true });
	await monitor.screenshot({ path: testInfo.outputPath('symphony-board.png'), scale: 'css' });
	await agent.click();
	const project = page.getByRole('dialog', { name: 'Edit project' });
	await expect(project.getByRole('combobox', { name: 'Issue team' })).toBeFocused();
	await project.getByRole('button', { name: 'Cancel' }).click();
	const views = monitor.getByRole('group', { name: 'Issue views' });
	await views.getByRole('button', { name: 'Active' }).click();
	await expect(monitor.getByText('No matching issues.')).toBeVisible();
	await views.getByRole('button', { name: 'Backlog' }).click();
	await expect(board.getByRole('list', { name: 'Backlog' }).getByRole('button')).toHaveCount(2);
	await views.getByRole('button', { name: 'All issues' }).click();
	const column = board.getByRole('button', { name: 'Backlog column actions' });
	await column.press('Enter');
	await page.getByRole('menuitem', { name: 'Hide column' }).click();
	const restore = board.getByRole('button', { name: 'Show Backlog (2)' });
	await expect(restore).toBeFocused();
	await expect(board.getByRole('list')).toHaveCount(0);
	await restore.press('Enter');
	await expect(column).toBeFocused();
	await board.getByRole('heading').getByRole('button', { name: 'Create issue' }).click();
	await page.getByRole('dialog', { name: 'New issue' }).getByRole('button', { name: 'Cancel' }).click();
	await board.getByRole('button', { name: 'Show Done (0)' }).click();
	await expect(board.getByRole('heading')).toHaveText(['Backlog2', 'Done0']);
	await board.getByRole('button', { name: 'Show In progress (0)' }).click();
	await views.getByRole('button', { name: 'Active' }).click();
	await expect(monitor.getByText('No matching issues.')).toBeVisible();
	await expect(board.getByRole('heading')).toHaveText(['In progress0']);
	await views.getByRole('button', { name: 'All issues' }).click();
	await expect(board.getByRole('heading')).toHaveText(['Backlog2', 'In progress0', 'Done0']);
	await trigger.press('Enter');
	const menu = page.getByRole('dialog', { name: 'Display options', exact: true });
	const button = (name: string) => menu.getByRole('button', { name, exact: true });
	await expect(menu).toBeInViewport({ ratio: 1 });
	await expect(menu.getByRole('group', { name: 'Display properties' }).getByRole('button')).toHaveCount(14);
	const widths = await menu.getByRole('combobox').evaluateAll(fields => fields.map(field => field.getBoundingClientRect().width));
	expect(widths).toHaveLength(3);
	expect(Math.min(...widths)).toBeGreaterThan(130);
	expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1);
	const right = (element: typeof trigger) => element.evaluate(node => node.getBoundingClientRect().right);
	expect(Math.abs(await right(trigger) - await right(menu))).toBeLessThanOrEqual(3);
	expect(Math.abs(await right(agent) - await right(monitor.locator('.ash-symphony-controls')))).toBeLessThanOrEqual(2);
	await button('Updated').click();
	await expect(board.locator('[data-property="updated"]')).toHaveCount(2);
	await page.screenshot({ path: testInfo.outputPath('symphony-display.png'), scale: 'css' });
	await menu.getByRole('switch', { name: 'Show empty columns' }).press('Space');
	await expect(board.getByRole('heading')).toHaveCount(7);
	await button('Reverse group order').click();
	await expect(board.getByRole('heading').first()).toHaveText('Done0');
	await button('Reset').click();
	await expect(board.getByRole('heading')).toHaveText(['Backlog2']);
	await expect(board.locator('[data-property="updated"]')).toHaveCount(0);
	await menu.getByRole('combobox', { name: 'Rows', exact: true }).click();
	await page.getByRole('option', { name: 'Priority', exact: true }).click();
	await expect(board.getByRole('list', { name: 'No priority · Backlog' })).toBeVisible();
	await menu.getByRole('combobox', { name: 'Ordering', exact: true }).click();
	await page.getByRole('option', { name: 'Title', exact: true }).click();
	await expect(board.getByRole('list').getByRole('button').first()).toContainText('Audit dependencies');
	await button('Reverse issue order').click();
	await expect(board.getByRole('list').getByRole('button').first()).toContainText('Review release notes');
	await button('ID').click();
	await button('Time in status').click();
	await expect(board.locator('[data-property="id"]')).toHaveCount(0);
	await expect(board.locator('[data-property="timeInStatus"]')).toHaveCount(2);
	await button('List').click();
	const list = monitor.getByRole('region', { name: 'Issue list', exact: true });
	await expect(list.getByRole('button')).toHaveCount(2);
	const subgroup = list.getByRole('heading', { level: 3 });
	expect(await right(subgroup.locator('.ash-symphony-group-label'))).toBeLessThan(
		await subgroup.locator('.ash-symphony-column-count').evaluate(node => node.getBoundingClientRect().left));
	await expect(menu.getByRole('switch', { name: 'Show empty columns' })).toHaveCount(0);
	await expect(menu.getByRole('combobox', { name: 'Sub-grouping', exact: true })).toHaveText('Priority');
	await button('Set default for everyone').click();
	await expect(button('Reset')).toBeDisabled();
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { projects } = await connection.client.request(APP_SERVER_METHODS['symphony/project/list'], {});
		expect(projects[0]?.defaultDisplay).toMatchObject({ layout: 'list', ordering: 'title', reverseOrdering: true, rows: 'priority' });
	} finally { await connection.close(); }
	await button('Board').click();
	await expect(board).toBeVisible();
	await button('Reset').click();
	await expect(list).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(trigger).toBeFocused();
	await page.screenshot({ path: testInfo.outputPath('symphony-display-list.png'), scale: 'css' });
	await list.getByRole('button').first().press('ArrowDown');
	await expect(list.getByRole('button').last()).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(monitor.getByRole('region', { name: 'Issue details' }).getByRole('heading')).toHaveText('Audit dependencies');
});

test('Symphony uses the built-in workflow and moves a backlog task through review and acceptance', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const openSymphony = async (): Promise<void> => {
		await openSidebarItem(page, 'Symphony');
	};
	await openSymphony();
	const board = page.getByRole('region', { name: 'Issue board', exact: true });
	const notice = page.getByRole('region', { name: 'Board status', exact: true });
	const monitor = page.locator('.ash-symphony-monitor');
	const details = page.getByRole('region', { name: 'Issue details', exact: true });
	await expect(monitor.getByRole('heading', { name: 'No projects', exact: true })).toBeVisible();
	await expect(monitor.getByRole('button', { name: 'New issue' })).toHaveCount(0);
	const welcome = await openNewProject(page);
	const name = welcome.getByRole('textbox', { name: 'Project name' });
	await expect(name).toBeVisible();
	await expect(board).toHaveCount(0);
	await expect(monitor.getByRole('heading', { name: 'All projects' })).toHaveCount(0);
	await name.fill('Delivery');
	await expect(welcome.getByRole('checkbox', { name: 'Pin to sidebar', exact: true })).toBeChecked();
	await name.press('Enter');
	await expect(welcome).toHaveCount(0);
	await expect(page.locator('[data-part="titlebar"]').getByRole('heading', { name: 'Delivery', exact: true })).toBeVisible();
	await expect(notice.getByRole('heading', { name: 'No issues yet' })).toBeVisible();
	await expect(board).toHaveCount(0);
	await expect(monitor.getByRole('searchbox', { name: 'Filter issues' })).toHaveCount(0);
	await expect(monitor.getByRole('combobox', { name: 'Issue source' })).toHaveCount(0);
	await expect(notice.getByRole('button', { name: 'Pull issues' })).toBeEnabled();
	await expect(monitor.getByRole('button', { name: 'Workflows', exact: true })).toHaveCount(0);
	await monitor.screenshot({ path: test.info().outputPath('symphony-first-issue.png') });
	const projects = page.getByRole('tree', { name: 'Projects', exact: true });
	await expect(projects.getByRole('treeitem', { name: 'Projects', exact: true })).toBeVisible();
	const newTask = notice.getByRole('button', { name: 'New issue', exact: true });
	await expect(newTask).toBeFocused();
	await newTask.press('Enter');
	const dialog = page.getByRole('dialog', { name: 'New issue', exact: true });
	const title = dialog.getByRole('textbox', { name: 'Issue title' });
	await expect(title).toBeFocused();
	await expect(dialog.getByRole('combobox', { name: 'Workflow' })).toHaveText('Project maintenance');
	const folder = dialog.getByRole('textbox', { name: 'Execution folder' });
	if (await folder.inputValue()) {
		expect(await realpath(await folder.inputValue())).toBe(await realpath(testWorkspace.directory));
	} else {
		await folder.fill(testWorkspace.directory);
	}
	await expect(dialog.getByText('Assigned to Software development team on dispatch.', { exact: true })).toBeVisible();
	await title.fill('Review the delivery');
	await dialog.getByRole('textbox', { name: 'Issue description' }).fill('Check the synthetic report');
	await expect(dialog.getByRole('button', { name: 'Add to backlog', exact: true })).toBeEnabled();
	await dialog.screenshot({ path: test.info().outputPath('symphony-new-task.png') });
	await title.press('Enter');
	await expect(dialog).toHaveCount(0);
	await expect(notice).toHaveCount(0);
	await expect(monitor.getByRole('button', { name: 'Pull issues', exact: true })).toBeVisible();
	await expect(monitor.getByRole('button', { name: 'New issue', exact: true })).toBeVisible();
	const filter = monitor.getByRole('searchbox', { name: 'Filter issues' });
	await expect(monitor.getByRole('combobox', { name: 'Issue source' })).toHaveCount(0);
	await expect(monitor.getByRole('button', { name: 'Workflows', exact: true })).toHaveCount(0);
	await expect(board.getByRole('heading').first()).toHaveText('Backlog1');
	await filter.fill('no match');
	await expect(notice.getByText('No matching issues.')).toBeVisible();
	await expect(notice.getByRole('button', { name: 'Pull issues' })).toHaveCount(0);
	await expect(board.getByRole('heading')).toHaveCount(0);
	await expect(board.getByRole('button')).toHaveCount(0);
	await notice.getByRole('button', { name: 'Clear filter' }).click();
	await expect(filter).toBeFocused();
	await expect(filter).toHaveValue('');
	const directoryRow = projects.getByRole('treeitem', { name: basename(testWorkspace.directory), exact: true });
	await expect(directoryRow).toHaveCount(0);
	await expect(projects.getByRole('treeitem', { name: 'All projects', exact: true })).toHaveCount(0);
	const delivery = projects.getByRole('treeitem', { name: 'Delivery', exact: true });
	await expect(delivery).toHaveAttribute('aria-selected', 'true');
	await expect(delivery.locator('.ash-icon-pin-filled')).toBeVisible();
	const backlogCard = board.getByRole('list', { name: 'Backlog', exact: true }).getByRole('button', { name: /Review the delivery/ });
	await expect(backlogCard).toContainText('Not dispatched');
	expect(await readdir(testWorkspace.directory)).not.toContain('WORKFLOW.md');
	expect(symphonyModel.requests).toHaveLength(0);
	await backlogCard.press('Enter');
	await expect(backlogCard).toHaveAttribute('aria-pressed', 'true');
	await expect(details).toContainText('Check the synthetic report');
	await details.getByRole('button', { name: 'Dispatch issue', exact: true }).click();
	const reviewCard = board.getByRole('list', { name: 'Human review', exact: true }).getByRole('button', { name: /Review the delivery/ });
	await expect(reviewCard).toBeVisible({ timeout: 20_000 });
	expect(symphonyModel.requests[0]).toContain('team lead, Project manager');
	expect(symphonyModel.requests[0]).toContain('explicit human confirmation');
	await expect(details.getByRole('button', { name: 'Open session', exact: true })).toBeVisible();
	await expect(details.getByRole('button', { name: 'Link pull request', exact: true })).toBeVisible();
	await expect(details.getByRole('region', { name: 'Messages', exact: true })).toContainText('Symphony task finished');

	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const snapshot = await connection.client.request(APP_SERVER_METHODS['symphony/read'], {});
		const conversation = snapshot.conversations.find(item => item.title === 'Review the delivery');
		expect(snapshot.workflows.find(workflow => workflow.id === conversation?.workflowId)).toMatchObject({ tracker: 'local', planFirst: false });
		const sessionId = conversation?.sessionId;
		expect(sessionId).toBeTruthy();
		await connection.client.request(APP_SERVER_METHODS['github/session/pullRequest/attach'], {
			sessionId: sessionId!,
			reference: { repository: { host: 'github.com', owner: 'ash-fixture', name: 'delivery' }, number: 7, isArtifact: true },
		});
		await expect(details.getByRole('list', { name: 'Pull requests', exact: true })).toContainText('ash-fixture/delivery #7');
		await expect(reviewCard).toContainText('ash-fixture/delivery #7');
		const screenshot = test.info().outputPath('symphony-board.png');
		await page.locator('.ash-symphony-monitor').screenshot({ path: screenshot });
		await test.info().attach('symphony-board', { path: screenshot, contentType: 'image/png' });
	} finally { await connection.close(); }

	await details.getByRole('button', { name: /ash-fixture\/delivery #7/ }).click();
	const review = page.getByRole('tabpanel', { name: /ash-fixture\/delivery #7/ });
	await expect(review.getByRole('alert')).toContainText('Sign in to GitHub, then reload the repository.');
	await expect(review.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
	await openSymphony();
	const projectCard = monitor.getByRole('button', { name: 'Delivery', exact: true });
	await expect(projectCard.locator('time')).toBeVisible();
	await expect(projectCard).toContainText(/Pending 0.*Running 0.*Awaiting review 1/);
	await projectCard.click();
	await expect(reviewCard).toBeVisible();
	await details.getByRole('button', { name: 'Complete', exact: true }).click();
	await expect(board.getByRole('list', { name: 'Done', exact: true }).getByRole('button', { name: /Review the delivery/ })).toBeVisible();
	await expect(reviewCard).toHaveCount(0);
	await details.getByRole('button', { name: 'Open session', exact: true }).click();
	const transcript = page.getByRole('region', { name: 'Review the delivery', exact: true }).getByRole('log', { name: 'Chat transcript' });
	await expect(transcript.getByText('Symphony task finished', { exact: true })).toBeVisible();
});

test('Symphony settings apply issue rules before project creation and control manual label fetching', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await openSidebarItem(page, 'Symphony');
	await expect(page.getByRole('heading', { name: 'No projects' })).toBeVisible();
	await page.keyboard.press('ControlOrMeta+,');
	const settings = page.locator('.ash-sessions-settings');
	const navigation = sessionsSettingsNavigation(settings);
	const category = navigation.getByRole('button', { name: 'Symphony', exact: true });
	await category.click();
	const initial = settings.getByRole('combobox', { name: 'Sync interval' });
	const sync = settings.getByRole('switch', { name: 'Automatic sync' });
	const labels = settings.getByRole('switch', { name: 'Fetch labels automatically' });
	const limit = settings.getByRole('spinbutton', { name: 'Maximum concurrent tasks' });
	const rework = settings.getByRole('spinbutton', { name: 'Maximum rework rounds' });
	const worktrees = settings.getByRole('switch', { name: 'Create a worktree for each issue' });
	const team = settings.getByRole('combobox', { name: 'Execution team' });
	const confirmation = settings.getByRole('switch', { name: 'Require human confirmation before merging' });
	const merge = settings.getByRole('switch', { name: 'Allow merging after tests pass' });
	await expect(category).toHaveAttribute('aria-current', 'page');
	await expect(sync).toBeChecked();
	await expect(initial).toHaveText('Every 30 minutes');
	await expect(labels).toBeChecked();
	await expect(settings.getByRole('textbox', { name: 'Filter by labels' })).toHaveCount(0);
	await expect(settings.getByRole('switch', { name: 'Assign issues automatically' })).toBeChecked();
	await expect(team).toHaveText('Software development team');
	await expect(limit).toHaveValue('3');
	await expect(rework).toHaveValue('3');
	await expect(rework).toHaveAccessibleDescription(/Choose 0–10 rounds. Set to 0 to turn off automatic rework\./);
	await expect(settings.getByRole('button', { name: 'About rework rounds' })).toBeVisible();
	await expect(worktrees).toBeChecked();
	await expect(settings.getByRole('switch', { name: 'Independent code review' })).toBeChecked();
	await expect(merge).toBeChecked();
	await expect(confirmation).toBeChecked();
	await expect(settings.getByText(/Saving an issue sends changes immediately, even when automatic sync is off/)).toBeVisible();
	await expect(settings.getByText(/Create a project in Symphony|Default workflow for new issues/)).toHaveCount(0);
	await settings.screenshot({ path: test.info().outputPath('symphony-issue-settings.png') });
	await initial.click();
	await expect(page.getByRole('option', { name: 'Every 5 minutes', exact: true })).toHaveCount(0);
	await page.getByRole('option', { name: 'Every 15 minutes' }).click();
	await expect(initial).toHaveText('Every 15 minutes');
	await sync.press('Space');
	await expect(initial).toBeDisabled();
	await sync.press('Space');
	await expect(initial).toBeEnabled();
	await expect(initial).toHaveText('Every 15 minutes');
	await worktrees.press('Space');
	await expect(worktrees).not.toBeChecked();
	await rework.fill('11');
	await rework.press('Enter');
	await expect(settings.getByText('Enter a whole number from 0 to 10.')).toBeVisible();
	await rework.fill('0');
	await rework.press('Enter');
	await limit.fill('33');
	await limit.press('Enter');
	await expect(settings.getByText('Enter a whole number from 1 to 32.')).toBeVisible();
	await limit.fill('2');
	await limit.press('Enter');
	await labels.press('Space');
	await expect(labels).not.toBeChecked();
	await team.click();
	await page.getByRole('option', { name: 'Default agent', exact: true }).click();
	await expect(team).toHaveText('Default agent');
	await merge.press('Space');
	await expect(confirmation).toBeDisabled();
	const linked = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		await expect.poll(async () => (await linked.client.request(APP_SERVER_METHODS['symphony/read'], {})).issueSettings).toMatchObject({
			autoSync: true, intervalMinutes: 15, autoFetchLabels: false, maxConcurrentAgents: 2, teamId: null, useIssueWorktrees: false,
			independentReview: true, maxReworkRounds: 0, mergeAfterTests: false, confirmBeforeMerge: true
		});
	} finally { await linked.close(); }
	const search = navigation.getByRole('searchbox', { name: 'Search settings' });
	await search.fill('@id:sessions.symphony.maxReworkRounds');
	await expect(rework).toBeVisible();
	await expect(rework).toHaveValue('0');
	await expect(merge).toHaveCount(0);
	await search.fill('@id:sessions.symphony.useIssueWorktrees');
	await expect(worktrees).toBeVisible();
	await expect(limit).toHaveCount(0);
	await search.fill('@id:sessions.symphony.autoFetchLabels');
	await expect(labels).toBeVisible();
	await expect(labels).not.toBeChecked();
	await expect(sync).toHaveCount(0);
	await search.clear();
	await navigation.getByRole('button', { name: 'Return to App', exact: true }).click();
	const form = await openNewProject(page);
	const name = form.getByRole('textbox', { name: 'Project name' });
	await name.fill('Release tools');
	await chooseProjectFolder(application, form, testWorkspace.directory);
	await name.press('Enter');
	const monitor = page.locator('.ash-symphony-monitor');
	await expect(page.locator('[data-part="titlebar"]').getByRole('heading', { name: 'Release tools', exact: true })).toBeVisible();
	await monitor.getByRole('button', { name: 'Pull issues', exact: true }).click();
	const pullDialog = page.getByRole('dialog', { name: 'Pull issues' });
	const source = pullDialog.getByRole('textbox', { name: 'GitHub repository' });
	await source.fill('ash-fixture/delivery');
	await expect(pullDialog.getByText('Fetch labels to choose which issues to pull.')).toBeVisible();
	await expect(pullDialog.getByRole('button', { name: 'Pull issues' })).toBeDisabled();
	await pullDialog.getByRole('button', { name: 'Fetch labels' }).click();
	await expect(pullDialog.getByText(/Could not fetch labels/)).toBeVisible();
	await source.clear();
	await pullDialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(pullDialog).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+,');
	await category.click();
	await expect(labels).not.toBeChecked();
	await expect(category).toHaveAttribute('aria-current', 'page');
	await expect(limit).toHaveValue('2');
	await expect(rework).toHaveValue('0');
	await expect(worktrees).not.toBeChecked();
	await worktrees.locator('..').locator('.ash-switch-track').click();
	await expect(worktrees).toBeChecked();
	await expect(merge).not.toBeChecked();
	await expect(settings.getByText('Release tools', { exact: true })).toHaveCount(0);
	await expect(settings.getByText('Markdown workflows')).toHaveCount(0);
	await expect(settings.getByRole('button', { name: /Add workflow file/ })).toHaveCount(0);
	await settings.screenshot({ path: test.info().outputPath('symphony-settings.png') });
	await navigation.getByRole('button', { name: 'Return to App', exact: true }).click();
	await monitor.getByRole('button', { name: 'New issue', exact: true }).click();
	const issue = page.getByRole('dialog', { name: 'New issue', exact: true });
	const status = issue.getByRole('combobox', { name: 'Status' });
	await expect(status).toHaveText('Backlog');
	await expect(issue.getByRole('combobox', { name: 'Priority' })).toHaveText('No priority');
	await expect(issue.getByRole('button', { name: 'Select labels' })).toBeVisible();
	await status.click();
	await page.getByRole('option', { name: 'To do', exact: true }).click();
	await expect(status).toHaveText('To do');
	await issue.getByRole('button', { name: 'Cancel' }).click();
	await page.getByRole('button', { name: 'Discard', exact: true }).click();
	await expect(issue).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+,');
	await category.click();
	await expect(initial).toHaveText('Every 15 minutes');
});

test('Workflow returns a Symphony plan and its implementation to the main conversation', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const workflowId = 'export';
		await client.request(APP_SERVER_METHODS['symphony/project/create'], {
			commandId: 'project', projectId: 'desktop', name: 'Desktop', sourceFolders: [pathToFileURL(testWorkspace.directory).href],
		});
		const main = await client.request(APP_SERVER_METHODS['workflow/write'], {
			commandId: 'create', expectedRevision: 0, workflowId,
			definition: { name: 'Ship export', goal: 'Add an export option', projectIds: ['desktop'], targets: [] },
		});
		const page = await workbench.openAgentsWindow(target.kind);
		const quick = new QuickAccess(page);
		const open = () => openRecentChat(page, main.sessionId);
		await open();
		await page.locator('.ash-workflow-overview').getByRole('button', { name: 'Dispatch task' }).click();
		await quick.select('Local Symphony issue');
		const objective = page.getByPlaceholder('Describe the deliverable and how to verify it');
		await objective.fill('Implement export');
		await objective.press('Enter');
		await quick.select('Desktop');
		await quick.select('Development · Queue');
		expect(symphonyModel.requests).toHaveLength(0);
		await page.getByRole('dialog').getByRole('button', { name: 'Dispatch', exact: true }).click();
		const receipt = page.locator('.ash-native-chat-widget:visible .ash-chat-workflow-notice');
		await expect(receipt).toContainText('Approval required', { timeout: 30_000 });
		await expect(receipt).toContainText('Symphony task finished');
		const report = async () => (await client.request(APP_SERVER_METHODS['workflow/activity'], { workflowId })).reports[0];
		const plan = await report();
		expect(plan.target.type).toBe('issue');
		expect(symphonyModel.requests).toHaveLength(1);
		await receipt.getByRole('button', { name: 'Open task' }).click();
		const details = page.locator('.ash-symphony-details');
		await details.getByRole('button', { name: 'Approve plan and start' }).click();
		await expect(details).toContainText('Run finished', { timeout: 30_000 });
		await open();
		await expect(receipt).toHaveCount(1);
		await expect(receipt).toContainText('Result received', { timeout: 30_000 });
		const result = await report();
		expect(result.target).toEqual(plan.target);
		expect(result.turnId).not.toBe(plan.turnId);
		expect(result.excerpt).toContain('Symphony task finished');
	} finally { await connection.close(); }
});

test('Symphony keeps feature development behind plan approval', { tag: ['@electron-app-server'] }, async ({ target, workbench, testWorkspace, symphonyModel }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await openSidebarItem(page, 'Symphony');
	const name = (await openNewProject(page)).getByRole('textbox', { name: 'Project name' });
	await name.fill('Products');
	await name.press('Enter');
	const monitor = page.locator('.ash-symphony-monitor');
	const newIssue = monitor.getByRole('button', { name: 'New issue', exact: true });
	await newIssue.click();
	const dialog = page.getByRole('dialog', { name: 'New issue', exact: true });
	await dialog.getByRole('textbox', { name: 'Issue title' }).fill('Plan export');
	await dialog.getByRole('textbox', { name: 'Execution folder' }).fill(testWorkspace.directory);
	await dialog.getByRole('combobox', { name: 'Workflow' }).click();
	await page.getByRole('option', { name: 'Feature development' }).click();
	await expect(dialog).toContainText('Implementation waits for plan approval.');
	await dialog.screenshot({ path: test.info().outputPath('symphony-development.png') });
	await dialog.getByRole('button', { name: 'Create and dispatch' }).click();
	const details = monitor.getByRole('region', { name: 'Issue details' });
	const approve = details.getByRole('button', { name: 'Approve plan and start' });
	await expect(approve).toBeEnabled({ timeout: 30_000 });
	await expect(details).toContainText('Feature development');
	await expect(details.getByRole('button', { name: 'Complete', exact: true })).toHaveCount(0);
	await expect(details).toContainText('Symphony task finished');
	expect(symphonyModel.requests.filter(text => text.includes('Break the work into ordered tasks'))).toHaveLength(1);
	await approve.click();
	await expect(details).toContainText('Implement the approved plan', { timeout: 30_000 });
	await expect(details).toContainText('Run finished', { timeout: 30_000 });
	await details.getByRole('button', { name: 'Complete', exact: true }).click();
	await expect(monitor.getByRole('list', { name: 'Done' })).toContainText('Plan export');
});

test('Symphony publishes local issues individually or in a batch only after repository selection and confirmation', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace }) => {
	const linked = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = linked;
		const sourceFolders = [pathToFileURL(testWorkspace.directory).href];
		const projectId = 'local-drafts';
		const name = 'Local drafts';
		await client.request(APP_SERVER_METHODS['symphony/project/create'], { commandId: 'create-drafts', projectId, name, sourceFolders });
		for (const title of ['First draft', 'Second draft']) {
			await client.request(APP_SERVER_METHODS['symphony/submit'], {
				commandId: title, projectId, directory: testWorkspace.directory, title, prompt: 'Private notes', mode: 'backlog',
			});
		}
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		await openSidebarItem(page, 'Symphony');
		const monitor = page.locator('.ash-symphony-monitor');
		await monitor.getByRole('button', { name, exact: true }).click();
		await monitor.getByRole('button', { name: 'All issues', exact: true }).click();
		const first = monitor.locator('.ash-symphony-card').filter({ hasText: 'First draft' });
		await first.click();
		const batch = monitor.getByRole('button', { name: 'Publish issues', exact: true });
		const more = monitor.getByRole('button', { name: 'More issue actions' });
		await expect(batch).toHaveCount(0);
		await expect(more).toHaveCount(0);
		await client.request(APP_SERVER_METHODS['symphony/project/update'], {
			commandId: 'bind-drafts', projectId, expectedRevision: 1,
			change: { type: 'edit', name, description: '', sourceFolders, repositoryUrls: ['https://github.com/team/repo', 'git@github.com:team/other.git'] },
		});
		await expect(batch).toBeVisible();
		await more.click();
		const publish = page.getByRole('menuitem', { name: 'Publish to GitHub' });
		await publish.click();
		const dialog = page.getByRole('dialog', { name: 'Publish to GitHub' });
		const confirm = dialog.getByRole('button', { name: 'Publish to GitHub', exact: true });
		const cancel = dialog.getByRole('button', { name: 'Cancel' });
		const destination = dialog.getByRole('combobox', { name: 'GitHub repository' });
		await expect(dialog).toContainText('First draft');
		await expect(dialog).not.toContainText('Second draft');
		await expect(confirm).toBeDisabled();
		await destination.click();
		await page.getByRole('option', { name: 'team/repo' }).click();
		await expect(confirm).toBeEnabled();
		await cancel.click();
		await first.click({ button: 'right' });
		await publish.click();
		await expect(dialog).toContainText('First draft');
		await cancel.click();
		await batch.click();
		await expect(dialog.getByRole('checkbox')).toHaveCount(3);
		await destination.click();
		await page.getByRole('option', { name: 'team/other' }).click();
		await expect(confirm).toBeDisabled();
		await dialog.getByRole('checkbox', { name: 'Select all local issues' }).check();
		await expect(dialog).toContainText('2 selected');
		await dialog.getByRole('checkbox', { name: /First draft/ }).uncheck();
		await expect(dialog).toContainText('1 selected');
		await expect(confirm).toBeEnabled();
		await cancel.click();
		const updateRepositories = (expectedRevision: number, repositoryUrls: string[]) => client.request(APP_SERVER_METHODS['symphony/project/update'], {
			commandId: 'update-drafts-' + expectedRevision, projectId, expectedRevision,
			change: { type: 'edit', name, description: '', sourceFolders, repositoryUrls },
		});
		await updateRepositories(2, []);
		await expect(batch).toHaveCount(0);
		await updateRepositories(3, ['https://github.com/team/repo']);
		await batch.click();
		await expect(destination).toHaveText('team/repo');
		await dialog.getByRole('checkbox', { name: 'Select all local issues' }).check();
		// Removing the binding in another window invalidates the selection before any GitHub request.
		await updateRepositories(4, []);
		await expect(batch).toHaveCount(0);
		await confirm.click();
		await expect(dialog).toContainText('0 published, 2 failed, 2 selected');
		await expect(dialog.getByText('This issue is no longer available for publication in this project.')).toHaveCount(2);
		await cancel.click();
		const snapshot = await client.request(APP_SERVER_METHODS['symphony/read'], {});
		expect(snapshot.conversations).toHaveLength(2);
		expect(snapshot.conversations.every(item => item.identifier.startsWith('ASH-'))).toBe(true);
	} finally { await linked.close(); }
});

test('Symphony requires a destination for multiple repositories and deletes local issues with the project', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel }) => {
	const linked = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = linked;
		await client.request(APP_SERVER_METHODS['symphony/project/create'], {
			commandId: 'create-bound', projectId: 'bound', name: 'Bound project',
			repositoryUrls: ['https://github.com/Team/Repo.git', 'git@github.com:team/repo', 'https://github.com/team/other'],
		});
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		await openSidebarItem(page, 'Symphony');
		const monitor = page.locator('.ash-symphony-monitor');
		await monitor.getByRole('button', { name: 'Bound project', exact: true }).click();
		await monitor.getByRole('button', { name: 'New issue', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'New issue', exact: true });
		const destination = dialog.getByRole('combobox', { name: 'Issue destination' });
		const submit = dialog.getByRole('button', { name: 'Add to backlog' });
		const title = dialog.getByRole('textbox', { name: 'Issue title' });
		const description = dialog.getByRole('textbox', { name: 'Issue description' });
		const folder = dialog.getByRole('textbox', { name: 'Execution folder' });
		await title.fill('Private draft');
		await description.fill('symphony-cleanup');
		// Invalid execution paths fail before the App Server contacts GitHub.
		await folder.fill('relative-folder');
		await expect(destination).toHaveText('Choose a destination');
		await expect(submit).toBeDisabled();
		await expect(dialog.getByRole('button', { name: 'Create and dispatch' })).toBeDisabled();
		await destination.click();
		await expect(page.getByRole('option', { name: /GitHub/ })).toHaveCount(2);
		await page.getByRole('option', { name: 'GitHub · team/other' }).click();
		await expect(dialog.getByText(/publish the title and description to team\/other/)).toBeVisible();
		await expect(submit).toBeEnabled();
		await submit.click();
		await expect(dialog.getByText(/Check the project repository/)).toBeVisible();
		await expect(description).toHaveValue('symphony-cleanup');
		expect((await client.request(APP_SERVER_METHODS['symphony/read'], {})).conversations).toEqual([]);
		await destination.click();
		await page.getByRole('option', { name: 'Local only' }).click();
		await folder.fill(testWorkspace.directory);
		await expect(title).toHaveValue('Private draft');
		await submit.click();
		await expect(dialog).toHaveCount(0);
		const snapshot = await client.request(APP_SERVER_METHODS['symphony/read'], {});
		expect(snapshot.conversations).toHaveLength(1);
		expect(snapshot.conversations[0]).toMatchObject({ projectId: 'bound', title: 'Private draft', status: 'paused' });
		expect(snapshot.workflows[0].tracker).toBe('local');
		await monitor.getByRole('button', { name: 'Dispatch issue', exact: true }).click();
		await expect.poll(() => symphonyModel.held.length).toBe(1);
		expect(symphonyModel.held[0].destroyed).toBe(false);
		await page.getByRole('treeitem', { name: 'Bound project', exact: true }).click({ button: 'right' });
		await page.getByRole('menuitem', { name: /^Delete/ }).click();
		const confirmation = page.getByRole('dialog').filter({ hasText: 'Delete project "Bound project"?' });
		await expect(confirmation).toContainText('GitHub issues, repositories and local files will be kept.');
		await confirmation.getByRole('button', { name: 'Delete', exact: true }).click();
		await expect(monitor.getByRole('button', { name: 'New project', exact: true })).toBeVisible();
		expect((await client.request(APP_SERVER_METHODS['symphony/read'], {})).conversations).toEqual([]);
		await expect.poll(() => symphonyModel.held[0].destroyed).toBe(true);
	} finally { await linked.close(); }
});

test('Symphony keeps saved repository labels editable when automatic fetching is off', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace }) => {
	const linked = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = linked;
		const projectId = 'labels-project';
		const repository = 'ash-fixture/delivery';
		await client.request(APP_SERVER_METHODS['symphony/project/create'], {
			commandId: 'create-labels-project', projectId, name: 'Delivery', repositoryUrls: ['https://github.com/' + repository],
			sourceFolders: [pathToFileURL(testWorkspace.directory).href],
		});
		await client.request(APP_SERVER_METHODS['symphony/issueSettings/update'], {
			commandId: 'manual-label-fetch', change: { type: 'autoFetchLabels', value: false },
		});
		await client.request(APP_SERVER_METHODS['symphony/issueSettings/update'], {
			commandId: 'manual-issue-dispatch', change: { type: 'autoDispatch', value: false },
		});
		await client.request(APP_SERVER_METHODS['symphony/pull'], {
			projectId, repository, directory: testWorkspace.directory, requiredLabels: ['documentation', '前端', 'needs review'],
		});
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		await openSidebarItem(page, 'Symphony');
		await page.locator('.ash-symphony-monitor').getByRole('button', { name: 'Delivery', exact: true }).click();
		await page.getByRole('button', { name: 'Pull issues', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Pull issues' });
		await expect(dialog.getByText(repository, { exact: true })).toBeVisible();
		await expect(dialog.getByRole('checkbox', { name: 'All open issues' })).not.toBeChecked();
		await expect(dialog.getByRole('checkbox', { name: '前端' })).toBeChecked();
		await dialog.getByRole('checkbox', { name: 'documentation' }).press('Space');
		await dialog.screenshot({ path: test.info().outputPath('symphony-repository-labels.png') });
		await dialog.getByRole('button', { name: 'Pull issues' }).click();
		await expect(dialog).toHaveCount(0);
		const snapshot = await client.request(APP_SERVER_METHODS['symphony/read'], {});
		expect(snapshot.workflows.find(source => source.repository === repository)?.requiredLabels).toEqual(['前端', 'needs review']);
		const failure = page.locator('.ash-notification-host [data-notification-id]').filter({ hasText: repository });
		await expect(failure).toHaveText(/Could not pull issues\. GitHub|Could not pull issues\. The GitHub request timed out/, { timeout: 35000 });
		await expect(page.locator('.ash-symphony-monitor .ash-symphony-error')).toBeHidden();
	} finally { await linked.close(); }
});

test('Symphony scopes issues to project folders and pulls GitHub issues without a workflow file', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace }) => {
	const primary = join(testWorkspace.directory, 'first-project');
	const secondary = join(testWorkspace.directory, 'second-project');
	await mkdir(primary);
	await mkdir(secondary);
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		await connection.client.request(APP_SERVER_METHODS['symphony/submit'], {
			commandId: 'standalone-task', directory: testWorkspace.directory, title: 'Standalone task', prompt: '', mode: 'backlog',
		});
	} finally { await connection.close(); }
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await openSidebarItem(page, 'Symphony');
	const projects = page.getByRole('tree', { name: 'Projects', exact: true });
	const firstProject = projects.getByRole('treeitem', { name: 'first-project', exact: true });
	const secondProject = projects.getByRole('treeitem', { name: 'second-project', exact: true });
	const projectGroup = projects.getByRole('treeitem', { name: 'Projects', exact: true });
	const projectToolbar = projectGroup.getByRole('toolbar', { name: 'Project actions' });
	const allProjects = projects.getByRole('treeitem', { name: 'All projects', exact: true });
	const monitor = page.locator('.ash-symphony-monitor');
	const board = monitor.getByRole('region', { name: 'Issue board', exact: true });
	const standaloneTask = board.getByRole('button', { name: /Standalone task/ });
	const backlog = async (title: string, hasRepository: boolean) => {
		await monitor.getByRole('button', { name: 'New issue', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'New issue', exact: true });
		await dialog.getByRole('textbox', { name: 'Issue title' }).fill(title);
		await expect(dialog.getByRole('combobox', { name: 'Status' })).toHaveText('Backlog');
		const folder = dialog.getByRole('textbox', { name: 'Execution folder' });
		const destination = dialog.getByRole('combobox', { name: 'Issue destination' });
		await expect(folder).toHaveCount(0);
		if (!hasRepository) {
			await expect(destination).toHaveCount(0);
		} else {
			await expect(destination).toHaveText('GitHub · ash-fixture/delivery');
			await expect(dialog.getByText(/Both actions publish/)).toBeVisible();
			await destination.click();
			await page.getByRole('option', { name: 'Local only', exact: true }).click();
			await expect(dialog.getByText(/Both actions publish/)).toHaveCount(0);
		}
		await dialog.getByRole('button', { name: 'Add to backlog', exact: true }).click();
		await expect(dialog).toHaveCount(0);
	};
	const createProject = async (name: string, directory: string) => {
		await projectToolbar.getByRole('button', { name: 'New project', exact: true }).press('Enter');
		const dialog = page.getByRole('dialog', { name: 'New project', exact: true });
		await dialog.getByRole('checkbox', { name: 'Pin to sidebar' }).uncheck();
		await dialog.getByRole('textbox', { name: 'Project name', exact: true }).fill(name);
		await chooseProjectFolder(application, dialog, directory);
		await dialog.getByRole('button', { name: 'New project', exact: true }).click();
		await expect(page.locator('[data-part="titlebar"]').getByRole('heading', { name, exact: true })).toBeVisible();
	};
	await expect(monitor.getByRole('button', { name: 'New project', exact: true })).toBeVisible();
	await expect(monitor.getByRole('heading', { name: 'All projects', exact: true })).toHaveCount(0);
	await expect(allProjects).toHaveCount(0);
	await expect(projects.getByRole('treeitem')).toHaveCount(1);
	await expect(projectGroup).not.toHaveAttribute('aria-expanded');
	await expect(standaloneTask).toHaveCount(0);
	await createProject('first-project', primary);
	const pull = monitor.getByRole('button', { name: 'Pull issues', exact: true });
	await pull.click();
	const setup = page.getByRole('dialog', { name: 'Pull issues' });
	const repository = setup.getByRole('textbox', { name: 'GitHub repository' });
	await repository.fill('ash-fixture/delivery');
	await expect(setup.getByRole('textbox', { name: 'Execution folder' })).toHaveCount(0);
	const submitPull = setup.getByRole('button', { name: 'Pull issues' });
	const all = setup.getByRole('checkbox', { name: 'All open issues' });
	await expect(setup.getByText(/Could not fetch labels/)).toBeVisible();
	await expect(submitPull).toBeDisabled();
	await all.check();
	await submitPull.click();
	await expect(setup).toHaveCount(0);
	await expect(pull).toBeEnabled();
	await expect(pull).toHaveAttribute('aria-haspopup', 'dialog');
	await pull.press('Enter');
	await expect(all).toBeChecked();
	await submitPull.click();
	await expect(setup).toHaveCount(0);
	await expect(pull).toBeEnabled();
	await expect(board).toBeVisible();
	await expect(board.locator('[data-conversation]')).toHaveCount(0);
	expect(await readdir(primary)).not.toContain('WORKFLOW.md');
	await expect(projects.getByRole('treeitem')).toHaveCount(2);
	await expect(firstProject).toHaveAttribute('aria-selected', 'true');
	await backlog('First project task', true);
	await expect(standaloneTask).toHaveCount(0);
	await createProject('second-project', secondary);
	await expect(secondProject).toHaveAttribute('aria-selected', 'true');
	await backlog('Second project task', false);
	await expect(board.getByRole('button', { name: /Second project task/ })).toBeVisible();
	await expect(board.getByRole('button', { name: /First project task/ })).toHaveCount(0);
	await expect(monitor.getByRole('region', { name: 'Issue details' })).toContainText('Second project task');

	await projectToolbar.getByRole('button', { name: 'Sort By', exact: true }).press('Enter');
	await page.getByRole('menuitemradio', { name: 'Alphabetical', exact: true }).click();
	await projects.focus();
	await projects.press('ArrowUp');
	await projects.press('Enter');
	await expect(firstProject).toHaveAttribute('aria-selected', 'true');
	await expect(page.locator('[data-part="titlebar"]').getByRole('heading', { name: 'first-project', exact: true })).toBeVisible();
	await expect(board.getByRole('button', { name: /First project task/ })).toBeVisible();
	await expect(board.getByRole('button', { name: /Second project task/ })).toHaveCount(0);
	await expect(monitor.getByRole('region', { name: 'Issue details' })).toContainText('First project task');
	await expect(firstProject.locator('.ash-tree-twistie')).toBeHidden();
	const chevron = projectGroup.locator('.ash-sidebar-group-chevron');
	await page.locator('[data-part="titlebar"]').getByRole('heading', { name: 'first-project', exact: true }).hover();
	await expect(chevron.locator('[data-ash-icon-id="chevron-down-compact"]')).toBeVisible();
	await page.screenshot({ path: test.info().outputPath('symphony-project-board.png') });
	await projects.press('Home');
	await expect(chevron).toHaveCSS('visibility', 'visible');
	await projects.press('Enter');
	await expect(projectGroup).toHaveAttribute('aria-expanded', 'false');
	await expect(firstProject).toHaveCount(0);
	await expect(board.getByRole('button', { name: /First project task/ })).toBeVisible();
	await projects.press('ArrowRight');
	await expect(firstProject).toHaveAttribute('aria-selected', 'true');
	const linked = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const snapshot = await linked.client.request(APP_SERVER_METHODS['symphony/read'], {});
		const github = snapshot.workflows.filter(source => source.tracker === 'github');
		expect(github).toHaveLength(1);
		expect(github[0]).toMatchObject({ repository: 'ash-fixture/delivery', requiredLabels: [], autoDispatch: true, customAutomation: false });
		const task = snapshot.conversations.find(item => item.title === 'First project task')!;
		expect(snapshot.workflows.find(source => source.id === task.workflowId)).toMatchObject({ tracker: 'local' });
		await addProjectFolder(linked.client, 'first-project', testWorkspace.directory);
	} finally { await linked.close(); }
	await expect(standaloneTask).toBeVisible();
	await expect(board.getByRole('button', { name: /Second project task/ })).toHaveCount(0);
	const filter = monitor.getByRole('searchbox', { name: 'Filter issues' });
	await filter.fill('GitHub');
	await expect(monitor.getByRole('region', { name: 'Board status' })).toContainText('No matching issues.');
	await monitor.getByRole('button', { name: 'Clear filter', exact: true }).click();
	await expect(board.getByRole('button', { name: /First project task/ })).toBeVisible();
	await page.keyboard.press('ControlOrMeta+,');
	const preferences = page.locator('.ash-sessions-settings');
	await sessionsSettingsNavigation(preferences).getByRole('button', { name: 'Symphony', exact: true }).click();
	const configure = preferences.getByRole('button', { name: 'Configure ash-fixture/delivery in first-project' });
	await expect(configure).toBeVisible();
	await expect(preferences.getByText('second-project', { exact: true })).toHaveCount(0);
	const node = await preferences.locator('[data-settings-tree-item-id*=".workflow."]').getAttribute('data-settings-tree-item-id');
	expect(node).toBeTruthy();
	const search = sessionsSettingsNavigation(preferences).getByRole('searchbox', { name: 'Search settings' });
	await search.fill('@id:' + node);
	await expect(configure).toBeVisible();
	await expect(preferences.getByRole('combobox', { name: 'Sync interval' })).toHaveCount(0);
	await search.clear();
	await configure.click();
	const settings = page.getByRole('dialog', { name: 'Repository settings' });
	await expect(settings.getByRole('combobox', { name: 'Sync and dispatch' })).toHaveText('Use Symphony settings');
	await settings.getByRole('combobox', { name: 'Sync and dispatch' }).click();
	await page.getByRole('option', { name: 'Customize for this source' }).click();
	await expect(settings.getByRole('combobox', { name: 'After sync' })).toHaveText('Assign issues automatically');
	await settings.getByRole('combobox', { name: 'After sync' }).click();
	await page.getByRole('option', { name: 'Keep in To do' }).click();
	await settings.getByRole('button', { name: 'Save changes' }).click();
	await expect(settings).toHaveCount(0);
	await expect(preferences.getByText(/Every 30 minutes · Keep in To do/)).toBeVisible();
	await configure.click();
	await expect(settings.getByRole('combobox', { name: 'Sync issues' })).toHaveText('Every 30 minutes');
	await expect(settings.getByRole('combobox', { name: 'After sync' })).toHaveText('Keep in To do');
	await settings.screenshot({ path: test.info().outputPath('symphony-sync-settings.png') });
	await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('built-in Symphony concurrently runs tasks, pauses, resumes and preserves cumulative conversation totals', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel }) => {
	await writeFile(join(testWorkspace.directory, 'WORKFLOW.md'), 'This file must not control Symphony.');
	let page = await workbench.openAgentsWindow(target.kind, 'code');
	await openSidebarItem(page, 'Symphony');
	const board = () => page.getByRole('region', { name: 'Issue board', exact: true });
	const slow = () => board().getByRole('button', { name: /Slow task/ });
	const fast = () => board().getByRole('button', { name: /Fast task/ });
	const name = (await openNewProject(page)).getByRole('textbox', { name: 'Project name' });
	await name.fill('Concurrent workflows');
	await name.press('Enter');
	await expect(page.getByRole('heading', { name: 'Concurrent workflows', exact: true })).toBeVisible();
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		await addProjectFolder(connection.client, 'Concurrent workflows', testWorkspace.directory);
		const submit = async (title: string, prompt: string) => {
			await connection.client.request(APP_SERVER_METHODS['symphony/submit'], { commandId: prompt, directory: testWorkspace.directory, title, prompt });
			await board().getByRole('button', { name: new RegExp(title) }).click();
		};
		await submit('Slow task', 'symphony-slow');
		await expect(slow()).toContainText('Running');
		await expect.poll(() => symphonyModel.held.length).toBe(1);
		await submit('Fast task', 'symphony-fast');
		await expect(fast()).toContainText('Run finished');
		await expect(page.locator('.ash-symphony-monitor')).toContainText('15 tokens');
		await expect(fast()).toHaveAttribute('aria-pressed', 'true');
		await slow().click();
		await expect(slow()).toHaveAttribute('aria-pressed', 'true');
		await expect(fast()).toHaveAttribute('aria-pressed', 'false');
		await slow().press('ArrowRight');
		await expect(fast()).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(fast()).toHaveAttribute('aria-pressed', 'true');
		await fast().press('ArrowLeft');
		await expect(slow()).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(slow()).toHaveAttribute('aria-pressed', 'true');
		await page.locator('.ash-symphony-monitor').getByRole('button', { name: 'Pause', exact: true }).click();
		await expect(slow()).toContainText('Paused');
		await expect(board().getByRole('list', { name: 'Needs attention' })).toContainText('Slow task');
		await page.locator('.ash-symphony-monitor').getByRole('button', { name: 'Resume', exact: true }).click();
		await expect(slow()).toContainText('Run finished');
		await expect(board().getByRole('list', { name: 'Needs attention' })).toHaveCount(0);
		await expect(page.locator('.ash-symphony-messages')).toContainText('Symphony task finished');
		await expect(page.locator('.ash-symphony-monitor')).toContainText('15 tokens');
		await page.locator('.ash-symphony-monitor').getByRole('button', { name: 'Resume', exact: true }).click();
		await expect(slow()).toContainText('Run finished');
		await expect(page.locator('.ash-symphony-monitor')).toContainText('30 tokens');
		await expect(board().getByRole('list', { name: 'Human review', exact: true }).getByRole('button')).toHaveCount(2);
		await slow().press('Home');
		await expect(board().getByRole('list', { name: 'Human review', exact: true }).getByRole('button').first()).toBeFocused();
		await page.keyboard.press('End');
		await expect(board().getByRole('list', { name: 'Human review', exact: true }).getByRole('button').last()).toBeFocused();
		await slow().click();
		const calls = symphonyModel.requests.length;
		page = await workbench.reopenAgentsWindow(application, page);
		await expect(slow()).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('.ash-symphony-monitor')).toContainText('30 tokens');
		expect(symphonyModel.requests.length).toBe(calls);
		await expect(page.getByRole('button', { name: /Open dashboard|Open in VS Code|View changes|Commit/ })).toHaveCount(0);
		expect(symphonyModel.requests.every(text => !text.includes('This file must not control Symphony.'))).toBe(true);
		await submit('Cleanup task', 'symphony-cleanup');
		await expect.poll(() => symphonyModel.held.length).toBe(2);
		await page.locator('.ash-symphony-monitor').getByRole('button', { name: 'Complete', exact: true }).click();
		await expect(board().getByRole('list', { name: 'Done', exact: true }).getByRole('button', { name: /Cleanup task/ })).toBeVisible();
		const snapshot = await connection.client.request(APP_SERVER_METHODS['symphony/read'], {});
		expect(snapshot.workflows).toHaveLength(1);
		expect(snapshot.workflows[0]).toMatchObject({ tracker: 'local', planFirst: false });
	} finally { await connection.close(); }
});

test('Symphony keyboard help and controls use Chinese in the Agents Window', async ({ target, application, workbench, restartWorkbench, webAppServer, testWorkspace }) => {
	await workbench.page.keyboard.press('ControlOrMeta+,');
	const settings = workbench.page.locator('.ash-settings-editor');
	await settings.locator('[data-settings-category-id="display-language"]').click();
	const language = settings.locator('[data-settings-item-id="workbench.locale"]').getByRole('combobox');
	await language.click(); await workbench.page.keyboard.press('End'); await workbench.page.keyboard.press('Enter');
	await expect(language).toHaveText('简体中文');
	({ application, workbench } = await restartWorkbench());
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await openSidebarItem(page, '交响曲');
	if (webAppServer) {
		const monitor = page.locator('.ash-symphony-monitor');
		await expect(monitor.getByRole('heading', { name: '当前连接无法访问交响曲项目。', exact: true })).toBeVisible();
		await expect(monitor.getByRole('button', { name: '新建 Issue', exact: true })).toHaveCount(0);
		await expect(monitor.getByRole('region', { name: 'Issue 看板', exact: true })).toHaveCount(0);
		await monitor.focus();
		await page.keyboard.press('Alt+F1');
		await expect(page.getByRole('dialog', { name: '无障碍帮助' }).getByRole('textbox')).toHaveValue(/交响曲在 Ash 内派发 Issue/u);
		await page.keyboard.press('Escape');
		await expect(monitor).toBeFocused();
		return;
	}
	await expect(page.getByRole('heading', { name: '暂无项目', exact: true })).toBeVisible();
	await page.screenshot({ path: test.info().outputPath('symphony-empty-zh-cn.png'), scale: 'css' });
	const welcome = await openNewProject(page, '新建项目');
	const name = welcome.getByRole('textbox', { name: '项目名称' });
	await expect(name).toHaveAttribute('placeholder', '为项目命名');
	await expect(welcome.getByRole('button', { name: '使用交响曲设置' })).toBeVisible();
	await expect(page.getByRole('tree', { name: '项目', exact: true }).getByRole('treeitem', { name: '项目', exact: true })).toBeVisible();
	await expect(welcome.getByRole('heading', { name: '新建项目' })).toBeVisible();
	await welcome.screenshot({ path: test.info().outputPath('symphony-form-zh-cn.png') });
	await name.fill('交响曲示例');
	const pin = welcome.getByRole('checkbox', { name: '在侧栏置顶', exact: true });
	await pin.press('Space');
	await expect(pin).not.toBeChecked();
	await expect(welcome.getByRole('button', { name: '更多操作', exact: true })).toHaveCount(0);
	await name.focus();
	await page.keyboard.press('Alt+F1');
	await expect(page.getByRole('dialog', { name: '无障碍帮助' }).getByRole('textbox')).toHaveValue(/交响曲在 Ash 内派发 Issue/u);
	await page.keyboard.press('Escape');
	await expect(name).toBeFocused();
	await expect(name).toHaveValue('交响曲示例');
	await expect(pin).not.toBeChecked();
	await chooseProjectFolder(application, welcome, testWorkspace.directory);
	await welcome.getByRole('button', { name: '新建项目', exact: true }).click();
	await expect(page.getByRole('heading', { name: '交响曲示例', exact: true })).toBeVisible();
	const board = page.getByRole('region', { name: 'Issue 看板', exact: true });
	await expect(board).toBeVisible();
	await expect(board.getByRole('heading', { name: '储备池（0）', exact: true })).toBeVisible();
	const pull = page.getByRole('button', { name: '拉取 Issue', exact: true });
	await expect(pull).toHaveAttribute('aria-haspopup', 'dialog');
	await page.screenshot({ path: test.info().outputPath('symphony-project-zh-cn.png'), scale: 'css' });
	const display = page.getByRole('button', { name: '显示选项', exact: true });
	await display.press('Enter');
	const options = page.getByRole('dialog', { name: '显示选项', exact: true });
	await expect(options.getByRole('combobox', { name: '列', exact: true })).toHaveText('状态');
	await expect(options.getByRole('switch', { name: '显示子 Issue' })).toBeChecked();
	await expect(options.getByRole('button', { name: '设为所有人的默认值' })).toBeVisible();
	await options.getByRole('button', { name: '更新时间', exact: true }).click();
	await page.screenshot({ path: test.info().outputPath('symphony-display-zh-cn.png'), scale: 'css' });
	await options.getByRole('button', { name: '重置', exact: true }).click();
	await page.keyboard.press('Escape');
	await expect(display).toBeFocused();
	await pull.press('Enter');
	const setup = page.getByRole('dialog', { name: '拉取 Issue', exact: true });
	await expect(setup.getByRole('textbox', { name: 'GitHub 仓库' })).toBeFocused();
	await expect(setup.getByRole('button', { name: '拉取 Issue' })).toBeDisabled();
	const repository = setup.getByRole('textbox', { name: 'GitHub 仓库' });
	await repository.fill('ash-fixture/delivery');
	await expect(setup.getByRole('button', { name: '拉取标签' })).toBeVisible();
	await expect(setup.getByRole('checkbox', { name: '所有未关闭的 Issue' })).not.toBeChecked();
	await expect(setup.getByText(/无法拉取标签/)).toBeVisible();
	await expect(setup.getByRole('button', { name: '拉取 Issue' })).toBeDisabled();
	await setup.screenshot({ path: test.info().outputPath('symphony-pull-zh-cn.png') });
	await repository.clear();
	await setup.getByRole('button', { name: '取消', exact: true }).click();
	await expect(pull).toBeFocused();
	await expect(page.getByRole('treeitem', { name: '交响曲示例' }).locator('.ash-icon-kanban')).toBeVisible();
	const newIssue = page.getByRole('button', { name: '新建 Issue', exact: true });
	await newIssue.press('Enter');
	const taskForm = page.getByRole('dialog', { name: '新建 Issue', exact: true });
	await expect(taskForm.getByRole('textbox', { name: '执行目录' })).toHaveCount(0);
	await expect(taskForm.getByRole('combobox', { name: '状态' })).toHaveText('储备池');
	await expect(taskForm.getByRole('combobox', { name: '优先级' })).toHaveText('无优先级');
	await expect(taskForm.getByRole('button', { name: '选择标签' })).toBeVisible();
	await taskForm.getByRole('button', { name: '取消', exact: true }).click();
	await expect(newIssue).toBeFocused();
	await expect(page.getByRole('button', { name: '工作流', exact: true })).toHaveCount(0);
	await newIssue.click();
	await taskForm.getByRole('textbox', { name: 'Issue 标题' }).fill('检查发布说明');
	await taskForm.getByRole('button', { name: '加入储备池' }).click();
	await expect(page.getByRole('group', { name: 'Issue 视图' }).getByRole('button', { name: '全部 Issue', pressed: true })).toBeVisible();
	await expect(board.getByRole('list', { name: '储备池' }).getByRole('button', { name: /检查发布说明/ })).toBeInViewport({ ratio: 1 });
	await expect(board.locator('[data-property="project"] .ash-icon-kanban')).toBeVisible();
	await page.locator('.ash-symphony-monitor').screenshot({ path: test.info().outputPath('symphony-board-zh-cn.png'), scale: 'css' });
	const done = board.getByRole('heading', { name: '已完成（0）', exact: true });
	await done.scrollIntoViewIfNeeded();
	await expect(done.getByRole('button', { name: '创建 Issue' })).toBeInViewport({ ratio: 1 });
	await page.keyboard.press('ControlOrMeta+,');
	const execution = page.locator('.ash-sessions-settings');
	await sessionsSettingsNavigation(execution).getByRole('button', { name: '交响曲', exact: true }).click();
	await expect(execution.getByRole('switch', { name: '自动同步' })).toBeChecked();
	await expect(execution.getByRole('combobox', { name: '同步间隔' })).toHaveText('每 30 分钟');
	const labels = execution.getByRole('switch', { name: '自动拉取标签' });
	await expect(labels).toBeChecked();
	await expect(execution.getByText('选择要拉取的 Issue 时，自动获取仓库的全部标签。')).toBeVisible();
	await expect(execution.getByRole('switch', { name: '自动指派 Issue' })).toBeChecked();
	await expect(execution.getByText('将待处理的 Issue 自动指派给智能体。')).toBeVisible();
	await expect(execution.getByRole('combobox', { name: '执行团队' })).toHaveText('软件开发团队');
	await expect(execution.getByRole('spinbutton', { name: '最大并发任务' })).toHaveValue('3');
	const rework = execution.getByRole('spinbutton', { name: '最大返工轮数' });
	await expect(rework).toHaveValue('3');
	const reworkHelp = execution.getByRole('button', { name: '关于返工轮数', exact: true });
	const range = '可设置 0 到 10 轮。\n设为 0 可关闭自动返工。';
	const tooltip = page.getByRole('tooltip').filter({ hasText: range });
	await expect(execution.getByText(range, { exact: true })).toBeHidden();
	await expect(rework).toHaveAccessibleDescription(/可设置 0 到 10 轮。\s+设为 0 可关闭自动返工。/);
	await execution.getByRole('switch', { name: '合并前人工确认' }).scrollIntoViewIfNeeded();
	const description = execution.getByText('每个 Issue 因审查意见或检查失败而自动返工的上限。', { exact: true });
	await rework.hover();
	await expect(reworkHelp).toHaveCSS('color', await description.evaluate(element => getComputedStyle(element).color));
	await reworkHelp.hover();
	await expect(tooltip).toBeVisible();
	await expect(reworkHelp).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	const reworkTitle = execution.getByText('最大返工轮数', { exact: true });
	await expect(reworkHelp).toHaveCSS('color', await reworkTitle.evaluate(element => getComputedStyle(element).color));
	expect(await tooltip.innerText()).toBe(range);
	const helpBounds = (await reworkHelp.boundingBox())!;
	const tooltipBounds = (await tooltip.boundingBox())!;
	const inputBounds = (await rework.boundingBox())!;
	const inputGap = inputBounds.x - (helpBounds.x + helpBounds.width);
	expect(inputGap).toBeGreaterThanOrEqual(0);
	expect(inputGap).toBeLessThanOrEqual(8);
	expect(Math.abs(tooltipBounds.x + tooltipBounds.width / 2 - (helpBounds.x + helpBounds.width / 2))).toBeLessThanOrEqual(1);
	expect(Math.abs(helpBounds.y + helpBounds.height / 2 - (inputBounds.y + inputBounds.height / 2))).toBeLessThanOrEqual(1);
	await execution.screenshot({ path: test.info().outputPath('symphony-rework-help-zh-cn.png') });
	await rework.hover();
	await expect(tooltip).toBeHidden();
	await rework.focus();
	await page.keyboard.press('Shift+Tab');
	await expect(reworkHelp).toBeFocused();
	await expect(tooltip).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(tooltip).toBeHidden();
	await expect(reworkHelp).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(rework).toBeFocused();
	await expect(execution.getByText('内置工作流使用独立工作树，避免不同 Issue 的改动相互影响。关闭后，新任务直接在项目目录中运行。')).toBeVisible();
	for (const label of ['为每个 Issue 创建独立工作树', '独立代码审查', '测试通过后允许合并', '合并前人工确认']) {
		await expect(execution.getByRole('switch', { name: label })).toBeChecked();
	}
	await execution.screenshot({ path: test.info().outputPath('symphony-settings-zh-cn.png') });
	await sessionsSettingsNavigation(execution).getByRole('button', { name: '工作树', exact: true }).click();
	await execution.screenshot({ path: test.info().outputPath('worktrees-settings-zh-cn.png') });
	await sessionsSettingsNavigation(execution).getByRole('button', { name: '交响曲', exact: true }).click();
	await expect(execution.getByRole('switch', { name: '自动指派 Issue' })).toBeVisible();
	await expect(execution.getByText('交响曲示例', { exact: true })).toHaveCount(0);
	await expect(execution.getByRole('button', { name: /添加工作流文件/ })).toHaveCount(0);
	await sessionsSettingsNavigation(execution).getByRole('button', { name: '环境', exact: true }).click();
	const approval = execution.getByRole('combobox', { name: '默认审批模式' });
	await expect(approval).toBeVisible(); await approval.focus(); await page.keyboard.press('Alt+F1');
	await expect(page.getByRole('dialog', { name: '无障碍帮助' }).getByRole('textbox')).toHaveValue(/执行与权限设置/u);
	await page.keyboard.press('Escape'); await expect(approval).toBeFocused();
});

test('Execution and permissions settings persist defaults, govern ordinary chats and Symphony, and edit host directory grants', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, webAppServer }) => {
	const host = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page, { directoryGrantsHost: true });
	try {
		// Browser transport does not acquire directory permission authority.
		if (webAppServer) {
			const grants = await host.client.request(APP_SERVER_METHODS['config/directoryGrants/list'], {});
			await host.client.request(APP_SERVER_METHODS['config/directoryGrants/set'], { commandId: 'execution-fixture-workspace', expectedRevision: grants.revision, path: testWorkspace.directory, permissions: ['readFiles', 'writeFiles', 'executeCommands', 'watchFiles', 'browseFiles', 'searchFiles', 'inspectRepository', 'mutateRepository'] });
		}
		let page = await workbench.openAgentsWindow(target.kind, 'code');
		await page.keyboard.press('ControlOrMeta+,');
		let settings = page.locator('.ash-sessions-settings');
		await expect(settings).toBeVisible();
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Environment', exact: true }).click();
		const approval = settings.getByRole('combobox', { name: 'Default approval mode' });
		await expect(approval).toBeEnabled();
		await approval.focus(); await page.keyboard.press('Alt+F1');
		await expect(page.getByRole('dialog', { name: 'Accessibility Help', exact: true }).getByRole('textbox')).toHaveValue(/New chats, sessions, and workflows/);
		await page.keyboard.press('Escape'); await expect(approval).toBeFocused();
		await approval.click(); await page.getByRole('option', { name: 'Auto', exact: true }).click();
		const files = settings.getByRole('combobox', { name: 'Command file access' });
		await files.click(); await page.getByRole('option', { name: 'Read only', exact: true }).click();
		const network = settings.getByRole('combobox', { name: 'Command network access' });
		await network.click(); await page.getByRole('option', { name: 'Allowed', exact: true }).click();
		await settings.getByRole('button', { name: 'Save execution defaults', exact: true }).click();
		await expect(settings.getByRole('button', { name: 'Save execution defaults', exact: true })).toBeDisabled();
		expect((await host.client.request(APP_SERVER_METHODS['config/read'], {})).execution).toEqual({ approvalMode: 'auto', commandFileAccess: 'readOnly', commandNetworkAccess: 'allowed' });
		const directory = settings.getByRole('textbox', { name: 'Directory path on the App Server host' });
		if (webAppServer) {
			await expect(directory).toBeDisabled();
		} else {
			const extra = join(testWorkspace.directory, 'execution-grant');
			await mkdir(extra);
			await directory.fill(extra);
			const access = settings.getByRole('combobox', { name: 'Directory file and command permissions' });
			await access.click(); await page.getByRole('option', { name: 'Read, write and run commands', exact: true }).click();
			await settings.getByRole('button', { name: 'Save directory permissions', exact: true }).click();
			await expect(settings).toContainText('Saved capabilities: Read files');
			const grants = await host.client.request(APP_SERVER_METHODS['config/directoryGrants/list'], {});
			const canonicalExtra = await realpath(extra);
			expect(grants.entries.find(entry => entry.path === canonicalExtra)?.permissions).toContain('executeCommands');
			await settings.getByRole('button', { name: 'Revoke directory grant', exact: true }).click();
			await expect(settings.getByRole('button', { name: 'Revoke directory grant', exact: true })).toBeDisabled();
			expect((await host.client.request(APP_SERVER_METHODS['config/directoryGrants/list'], {})).entries.some(entry => entry.path === canonicalExtra)).toBe(false);
		}
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Return to App', exact: true }).click();
		await expect(settings).toBeHidden();
		const input = page.locator(':is(.ash-sessions-chat-input,.ash-sessions-native-chat-input)').first();
		await expectCodePermission(input, 'Auto');
		await expect(input.getByRole('button', { name: 'Add context', exact: true })).toHaveAccessibleDescription('Permissions: Auto');
		await openSidebarItem(page, 'Symphony');
		if (webAppServer) {
			await expect(page.getByRole('heading', { name: 'Symphony projects are unavailable on this connection.', exact: true })).toBeVisible();
		} else {
			const name = (await openNewProject(page)).getByRole('textbox', { name: 'Project name' });
			await name.fill('Execution settings');
			await name.press('Enter');
			await expect(page.locator('[data-part="titlebar"]').getByRole('heading', { name: 'Execution settings', exact: true })).toBeVisible();
			await dispatchTask(page, testWorkspace.directory, 'Execution defaults', 'execution-settings');
			await expect(page.getByRole('list', { name: 'Human review', exact: true }).getByRole('button', { name: /Execution defaults/ })).toBeVisible();
			const state = await host.client.request(APP_SERVER_METHODS['symphony/read'], {});
			const conversation = state.conversations.find(item => item.title === 'Execution defaults')!;
			const catalog = await host.client.request(APP_SERVER_METHODS['session/list'], {});
			const session = catalog.sessions.find(item => item.threads.some(thread => thread.threadId === conversation.threadId))!;
			const thread = await host.client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: session.sessionId, threadId: conversation.threadId! });
			expect(thread.thread.turns.at(-1)?.approvalMode).toBe('auto');
		}
		page = await workbench.reopenAgentsWindow(application, page);
		await expect(page.getByRole('tree', { name: 'Projects', exact: true })).toBeVisible();
		if (target.kind === 'browser') {
			await page.locator('.ash-sessions-activity-bottom button').last().click();
			await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
		} else { await page.keyboard.press('ControlOrMeta+,'); }
		settings = page.locator('.ash-sessions-settings');
		await expect(settings).toBeVisible();
		await sessionsSettingsNavigation(settings).getByRole('button', { name: 'Environment', exact: true }).click();
		await expect(settings.getByRole('combobox', { name: 'Default approval mode' })).toHaveText('Auto');
		await expect(settings.getByRole('combobox', { name: 'Command file access' })).toHaveText('Read only');
		await expect(settings.getByRole('combobox', { name: 'Command network access' })).toHaveText('Allowed');
	} finally { await host.close(); }
});

test('Workflow schedules wake the coordinator or send work directly to a team or Symphony', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel }, testInfo) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const workflowId = 'weekly';
		await client.request(APP_SERVER_METHODS['symphony/project/create'], {
			commandId: 'project', projectId: 'desktop', name: 'Desktop', sourceFolders: [pathToFileURL(testWorkspace.directory).href],
		});
		const main = await client.request(APP_SERVER_METHODS['workflow/write'], {
			commandId: 'create', expectedRevision: 0, workflowId,
			definition: { name: 'Release checks', goal: 'Prepare the release', projectIds: ['desktop'], targets: [] },
		});
		const page = await workbench.openAgentsWindow(target.kind);
		const quick = new QuickAccess(page);
		const overview = page.locator('.ash-workflow-overview');
		const open = () => openRecentChat(page, main.sessionId);
		await open();
		const schedule = async (choices: string[], title: string, prompt: string) => {
			await overview.getByRole('button', { name: 'Add schedule' }).click();
			for (const choice of choices) await quick.select(choice);
			const form = page.locator('.ash-automation-form');
			await expect(form).toHaveAttribute('data-automation-kind', 'workflow');
			await expect(form).toContainText('Release checks');
			await form.getByLabel('Title', { exact: true }).fill(title);
			await form.getByLabel('Instructions').fill(prompt);
			await form.getByRole('combobox', { name: 'Schedule' }).click();
			await page.locator('.ash-select-box-list').getByText('Manual', { exact: true }).click();
			await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click();
			await expect(overview.getByRole('button', { name: title, exact: true })).toBeVisible();
			const plans = await client.request(APP_SERVER_METHODS['automation/list'], { includeChat: true, includeWorkflows: true });
			return plans.automations.find(item => item.definition.title === title)!;
		};
		await schedule(['Wake main chat'], 'Daily briefing', 'Summarize outstanding reviews');
		await overview.getByRole('button', { name: 'Daily briefing', exact: true }).click();
		const details = page.getByRole('region', { name: 'Scheduled task details' });
		await expect(details).toContainText('Release checks · Wake main chat');
		await expect(details).not.toContainText('Workflows');
		await page.getByRole('navigation', { name: 'Scheduled', exact: true }).getByRole('button', { name: 'Scheduled', exact: true }).click();
		const card = page.getByRole('article', { name: 'Daily briefing' });
		await card.getByRole('button', { name: 'More Actions' }).click();
		await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
		await expect(page.locator('.ash-automation-form')).toContainText('Release checks · Wake main chat');
		await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
		await card.getByRole('button', { name: 'Daily briefing', exact: true }).click();
		await details.getByRole('button', { name: 'Run now' }).click();
		await expect(details.locator('.ash-automation-detail-history')).toContainText('Delivered', { timeout: 20_000 });
		await details.locator('.ash-automation-run-title').first().click();
		await details.getByRole('button', { name: 'Open chat' }).click();
		await expect(overview).toContainText('Daily briefing');
		const mainTurns = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: main.sessionId, threadId: main.threadId })).thread.turns;
		await expect.poll(async () => (await mainTurns())[0]?.status).toBe('completed');
		expect(symphonyModel.requests).toHaveLength(1);
		expect(symphonyModel.requests[0]).toContain('Summarize outstanding reviews');
		expect((await client.request(APP_SERVER_METHODS['automation/list'], { includeChat: true })).automations).toHaveLength(0);
		const run = async (id: string, commandId: string) => {
			const params = { id, commandId, includeWorkflows: true };
			const started = await client.request(APP_SERVER_METHODS['automation/run'], params);
			expect((await client.request(APP_SERVER_METHODS['automation/run'], params)).id).toBe(started.id);
			const read = () => client.request(APP_SERVER_METHODS['automation/run/read'], { runId: started.id, includeWorkflows: true });
			await expect.poll(async () => (await read()).finishedAt, { timeout: 20_000 }).not.toBeNull();
			return read();
		};
		const { team } = await client.request(APP_SERVER_METHODS['team/command'], {
			commandId: 'team', teamId: 'qa', expectedRevision: 0,
			command: {
				type: 'create', name: 'Quality', description: '', coordinatorId: 'lead', members: [
					{ agentId: 'lead', role: { type: 'default' }, name: 'Lead', responsibility: 'Verify the build' },
				]
			},
		});
		const base = { directory: '', schedule: { type: 'manual' }, title: 'Verify installer', prompt: 'Verify installer' } as const;
		const teamPlan = await schedule(['Team task', 'Chat without a folder', 'Quality'], 'Verify installer', 'Verify installer');
		expect(teamPlan.definition.session).toMatchObject({
			type: 'workflow', workflowId, destination: { type: 'session', team: { teamId: team.teamId, revision: team.revision } },
		});
		const staffed = await run(teamPlan.id, 'staff');
		expect(staffed.workflowTarget, JSON.stringify(staffed)).toMatchObject({ type: 'session' });
		const reports = async () => (await client.request(APP_SERVER_METHODS['workflow/activity'], { workflowId })).reports;
		await expect.poll(reports, { timeout: 20_000 }).toContainEqual(expect.objectContaining({ target: staffed.workflowTarget, excerpt: 'Symphony task finished' }));
		const board = await schedule(['Local Symphony issue', 'Desktop', 'Development · Queue'], 'Plan release', 'Plan release');
		expect(board.definition.session).toMatchObject({
			type: 'workflow', workflowId, destination: { type: 'issue', projectId: 'desktop', directory: testWorkspace.directory, template: 'development', mode: 'queue' },
		});
		const issue = await run(board.id, 'send');
		expect(issue.workflowTarget, JSON.stringify(issue)).toMatchObject({ type: 'issue' });
		await expect.poll(reports, { timeout: 20_000 }).toContainEqual(expect.objectContaining({ target: issue.workflowTarget, status: 'waitingForApproval' }));
		await expect(page.locator('.ash-native-chat-widget:visible')).toContainText('Approval required · Plan release');
		expect(await mainTurns()).toHaveLength(1);
		await page.screenshot({ path: testInfo.outputPath('workflow-schedules.png') });
		await overview.locator('.ash-workflow-schedule').getByRole('button', { name: 'Plan release', exact: true }).click();
		await details.locator('.ash-automation-run-title').filter({ hasText: 'Delivered' }).first().click();
		await details.getByRole('button', { name: 'Open task', exact: true }).click();
		await expect(page.locator('.ash-symphony-details').getByRole('button', { name: 'Approve plan and start' })).toBeVisible();
		await open();
		await overview.getByRole('button', { name: 'Pause dispatch' }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Pause dispatch' }).click();
		await expect(overview).toContainText('Resume dispatch');
		expect((await run(board.id, 'paused')).status).toBe('skipped');
		expect((await client.request(APP_SERVER_METHODS['workflow/list'], {})).workflows[0].definition.targets).toHaveLength(2);
		await overview.getByRole('button', { name: 'Resume dispatch' }).click();
		await expect(overview).toContainText('Pause dispatch');
		const session = { type: 'workflow', workflowId, destination: null } as const;
		const condition = { type: 'gitHubChecks', host: 'github.com', owner: 'ash-fixture', repository: 'release', number: 1, accountId: 'fixture', credentialRevision: '1' } as const;
		await expect(client.request(APP_SERVER_METHODS['automation/write'], {
			id: 'invalid', commandId: 'invalid', expectedRevision: 0, status: 'enabled', definition: { ...base, session, condition },
		})).rejects.toThrow('InvalidParams');
		const window = await application.browserWindow(page);
		const closed = page.waitForEvent('close');
		await window.evaluate(window => window.close());
		await closed;
		await client.request(APP_SERVER_METHODS['automation/write'], {
			id: 'timer', commandId: 'timer', expectedRevision: 0, status: 'enabled',
			definition: { ...base, session, prompt: 'Summarize after closing', schedule: { type: 'once', at: Date.now() + 2200 } },
		});
		await expect.poll(async () => (await mainTurns()).filter(turn => turn.status === 'completed').length, { timeout: 20_000 }).toBe(2);
		expect(symphonyModel.requests.at(-1)).toContain('Summarize after closing');
		expect(symphonyModel.requests.at(-1)).toContain('Symphony task finished');
		const history = await client.request(APP_SERVER_METHODS['automation/runs'], { id: 'timer', includeWorkflows: true, limit: 2 });
		expect(history.runs).toHaveLength(1);
		expect(history.runs[0]).toMatchObject({ status: 'completed', sessionId: main.sessionId, threadId: main.threadId });
		// Keep the coordinator busy. A second wake must be queued exactly once, even without a window.
		for (const [id, prompt] of [['hold', 'symphony-slow'], ['follow', 'Report after the ongoing check']] as const) {
			await client.request(APP_SERVER_METHODS['automation/write'], {
				id, commandId: id, expectedRevision: 0, status: 'enabled', definition: { ...base, session, prompt },
			});
			const receipt = await run(id, 'run-' + id);
			expect(receipt.status, JSON.stringify(receipt)).toBe('completed');
			await expect.poll(() => symphonyModel.held.length).toBe(1);
		}
		expect(await mainTurns()).toHaveLength(3);
		finishModelResponse(symphonyModel.held[0], symphonyModel.requests.length);
		await expect.poll(async () => (await mainTurns()).filter(turn => turn.status === 'completed').length, { timeout: 20_000 }).toBe(4);
		expect(symphonyModel.requests.filter(text => text.includes('Report after the ongoing check'))).toHaveLength(1);
	} finally { await connection.close(); }
});

test('Workflow advances an accepted implementation once and asks before the next handoff', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel }, testInfo) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const workflowId = 'handoffs';
		await client.request(APP_SERVER_METHODS['symphony/project/create'], {
			commandId: 'project', projectId: 'desktop', name: 'Desktop', sourceFolders: [pathToFileURL(testWorkspace.directory).href],
		});
		const main = await client.request(APP_SERVER_METHODS['workflow/write'], {
			commandId: 'create', expectedRevision: 0, workflowId,
			definition: { name: 'Launch performance', goal: 'Verify cold startup', projectIds: ['desktop'], targets: [] },
		});
		await client.request(APP_SERVER_METHODS['team/command'], {
			commandId: 'team', teamId: 'docs', expectedRevision: 0,
			command: {
				type: 'create', name: 'Documentation', description: '', coordinatorId: 'lead', members: [
					{ agentId: 'lead', role: { type: 'default' }, name: 'Lead', responsibility: 'Document measurements' },
				]
			},
		});
		const source = await client.request(APP_SERVER_METHODS['workflow/dispatch'], {
			commandId: 'source', workflowId, expectedRevision: 1, objective: 'Improve cold start',
			destination: { type: 'issue', projectId: 'desktop', directory: testWorkspace.directory, template: 'development', mode: 'queue' },
		});
		if (source.type !== 'issue') throw new Error('Expected an issue');
		const activity = () => client.request(APP_SERVER_METHODS['workflow/activity'], { workflowId });
		const current = async () => (await activity()).steps ?? [];
		const turns = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: main.sessionId, threadId: main.threadId })).thread.turns;
		const page = await workbench.openAgentsWindow(target.kind);
		const quick = new QuickAccess(page);
		const overview = page.locator('.ash-workflow-overview');
		const open = () => openRecentChat(page, main.sessionId);
		const fill = async (placeholder: string, text: string) => {
			const input = page.getByPlaceholder(placeholder);
			await input.fill(text);
			await input.press('Enter');
		};
		const agree = async (name: string) => page.getByRole('dialog').getByRole('button', { name, exact: true }).click();
		await open();
		await expect(page.locator('.ash-chat-workflow-notice:visible')).toContainText('Approval required', { timeout: 30_000 });
		await overview.getByRole('button', { name: 'Add follow-up' }).click();
		await quick.select('Improve cold start');
		await quick.select('Accepted result and p95 retest');
		await fill('Maximum p95 in milliseconds', '1500');
		await quick.select('Team task');
		await fill('Describe the deliverable and how to verify it', 'Update performance notes');
		await quick.select('Chat without a folder');
		await quick.select('Documentation');
		await quick.select('Dispatch automatically');
		await agree('Add follow-up');
		const first = overview.locator('.ash-workflow-step').filter({ has: page.locator('strong').filter({ hasText: /^Update performance notes$/ }) });
		await expect(first).toContainText('Awaiting acceptance in Symphony');
		const initial = (await current())[0];
		const repeat = (stepId: string) => client.request(APP_SERVER_METHODS['workflow/step'], {
			workflowId, stepId, expectedRevision: 0, action: { type: 'create', rule: initial.rule },
		});
		await repeat(initial.stepId);
		await expect(repeat('duplicate')).rejects.toThrow();
		expect(await current()).toHaveLength(1);
		await overview.getByRole('button', { name: 'Pause dispatch' }).click();
		await agree('Pause dispatch');
		await expect(overview).toContainText('Resume dispatch');
		await first.getByRole('button', { name: 'Open source' }).click();
		const details = page.locator('.ash-symphony-details');
		await details.getByRole('button', { name: 'Approve plan and start' }).click();
		await expect(details).toContainText('Run finished', { timeout: 30_000 });
		expect((await current())[0].status).toBe('waiting');
		const old = (await current())[0];
		await expect(client.request(APP_SERVER_METHODS['workflow/step'], {
			workflowId, stepId: old.stepId, expectedRevision: old.revision,
			action: { type: 'accept', version: 'wrong-turn', p95Ms: 1500, report: 'unverified' },
		})).rejects.toThrow();
		await details.getByRole('button', { name: 'Complete', exact: true }).click();
		await expect.poll(async () => (await current())[0]?.status).toBe('needsEvidence');
		await open();
		await expect(first).toContainText('Retest report required');
		await expect(first.getByRole('button', { name: 'Record retest' })).toBeDisabled();
		expect((await current())[0].target).toBeNull();
		await overview.getByRole('button', { name: 'Resume dispatch' }).click();
		await expect.poll(async () => (await current())[0].evidence?.turnId).toBeTruthy();
		const retest = async (value: string) => {
			await first.getByRole('button', { name: 'Record retest' }).click();
			await fill('Measured p95 in milliseconds', value);
			await fill('Report link, path or run ID', 'cold-start/' + value);
			await agree('Record retest');
		};
		await retest('1501');
		await expect(first).toContainText('Retest above the limit');
		expect((await current())[0].target).toBeNull();
		const before = (await current())[0];
		await retest('1420');
		await expect(first).toContainText('Dispatched', { timeout: 20_000 });
		const sent = (await current())[0];
		expect(sent.target).toMatchObject({ type: 'session' });
		expect(sent.evidence).toMatchObject({ p95Ms: 1420, report: 'cold-start/1420' });
		await expect(client.request(APP_SERVER_METHODS['workflow/step'], {
			workflowId, stepId: before.stepId, expectedRevision: before.revision,
			action: { type: 'accept', version: before.resultVersion!, p95Ms: 1420, report: 'cold-start/1420' },
		})).rejects.toThrow();
		expect(await turns()).toHaveLength(0);
		await expect.poll(async () => (await activity()).reports.some(report => report.target.type === 'session' && report.status === 'completed')).toBe(true);
		await overview.getByRole('button', { name: 'Add follow-up' }).click();
		await quick.select('Update performance notes');
		await quick.select('Accepted result');
		await quick.select('Local Symphony issue');
		await fill('Describe the deliverable and how to verify it', 'Verify release packaging');
		await quick.select('Desktop');
		await quick.select('Maintenance · Backlog');
		await quick.select('Ask before dispatch');
		await agree('Add follow-up');
		const second = overview.locator('.ash-workflow-step').filter({ hasText: 'Verify release packaging' });
		await second.getByRole('button', { name: 'Accept result' }).click();
		await agree('Accept result');
		await expect.poll(async () => (await turns())[0]?.status, { timeout: 20_000 }).toBe('completed');
		await expect(second).toContainText('Confirm dispatch');
		expect((await current())[1].target).toBeNull();
		expect(symphonyModel.requests.at(-1)).toContain('Verify release packaging');
		await expect(page.getByText('Task accepted. Confirmation requested for the follow-up.', { exact: true })).toBeVisible();
		await expect(page.getByText('Briefly flag the pending follow-up')).toHaveCount(0);
		await page.getByRole('button', { name: 'Review follow-up' }).click();
		await expect(second.getByRole('button', { name: 'Confirm dispatch' })).toBeFocused();
		await page.screenshot({ path: testInfo.outputPath('workflow-acceptance.png') });
		const prompt = (await current())[1];
		await second.getByRole('button', { name: 'Confirm dispatch' }).click();
		await agree('Confirm dispatch');
		await expect(second).toContainText('Dispatched', { timeout: 20_000 });
		expect((await current())[1].target).toMatchObject({ type: 'issue' });
		await expect(client.request(APP_SERVER_METHODS['workflow/step'], {
			workflowId, stepId: prompt.stepId, expectedRevision: prompt.revision, action: { type: 'confirm', version: prompt.resultVersion! },
		})).rejects.toThrow();
		await client.request(APP_SERVER_METHODS['workflow/step'], {
			workflowId, stepId: 'pending-retest', expectedRevision: 0,
			action: { type: 'create', rule: { ...initial.rule, objective: 'Verify the release notes' } },
		});
		await expect.poll(async () => (await current())[2]?.evidence?.turnId).toBe(sent.evidence!.turnId);
		const stale = (await current())[2];
		// A pre-authorized issue can use the accepted implementation directly.
		const direct = {
			workflowId, stepId: 'local-backlog', expectedRevision: 0,
			action: {
				type: 'create', rule: {
					...prompt.rule, source, automatic: true, objective: 'Check packaging on the next release',
				}
			},
		} as const;
		await client.request(APP_SERVER_METHODS['workflow/step'], direct);
		await expect.poll(async () => (await current())[3]?.target?.type).toBe('issue');
		await client.request(APP_SERVER_METHODS['workflow/step'], direct);
		expect(await current()).toHaveLength(4);
		await client.request(APP_SERVER_METHODS['symphony/control'], { id: source.jobId, commandId: 'reopen', control: 'run' });
		await expect(first).toContainText('Source changed');
		expect((await current())[2].status).toBe('stale');
		await expect(client.request(APP_SERVER_METHODS['workflow/step'], {
			workflowId, stepId: stale.stepId, expectedRevision: stale.revision,
			action: { type: 'accept', version: stale.resultVersion!, p95Ms: 1410, report: 'old-result' },
		})).rejects.toThrow();
		expect((await current())[0].target).toEqual(sent.target);
		expect((await client.request(APP_SERVER_METHODS['workflow/list'], {})).workflows[0].definition.targets).toHaveLength(4);
		expect(await turns()).toHaveLength(1);
	} finally { await connection.close(); }
});

test('Workflow verifies joint results against a versioned retest before dispatch', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel }, testInfo) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const workflowId = 'joint-acceptance';
		await client.request(APP_SERVER_METHODS['symphony/project/create'], {
			commandId: 'project', projectId: 'desktop', name: 'Desktop', sourceFolders: [pathToFileURL(testWorkspace.directory).href],
		});
		const main = await client.request(APP_SERVER_METHODS['workflow/write'], {
			commandId: 'create', expectedRevision: 0, workflowId,
			definition: { name: 'Release readiness', goal: 'Verify startup and memory', projectIds: ['desktop'], targets: [] },
		});
		const latest = async () => (await client.request(APP_SERVER_METHODS['workflow/list'], {})).workflows.find(item => item.workflowId === workflowId)!;
		const activity = () => client.request(APP_SERVER_METHODS['workflow/activity'], { workflowId });
		const first = async () => (await activity()).steps![0];
		const turns = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: main.sessionId, threadId: main.threadId })).thread.turns;
		for (const [commandId, objective] of [['startup', 'Check startup'], ['memory', 'Check memory']]) {
			await client.request(APP_SERVER_METHODS['workflow/dispatch'], {
				commandId, workflowId, expectedRevision: (await latest()).revision, objective,
				destination: { type: 'session', projectId: null, root: null, team: null },
			});
		}
		await expect.poll(async () => (await activity()).reports.filter(r => r.status === 'completed').length).toBe(2);
		const page = await workbench.openAgentsWindow(target.kind);
		const quick = new QuickAccess(page);
		const overview = page.locator('.ash-workflow-overview');
		const fill = async (placeholder: string, text: string) => {
			const input = page.getByPlaceholder(placeholder);
			await input.fill(text);
			await input.press('Enter');
		};
		const agree = async (name: string) => page.getByRole('dialog').getByRole('button', { name, exact: true }).click();
		await openRecentChat(page, main.sessionId);
		await overview.getByRole('button', { name: 'Add follow-up' }).click();
		await quick.select('Combine results…');
		await quick.select('Check startup');
		await quick.select('Check memory');
		await quick.input.press('Enter');
		await quick.select('Acceptance and JSON retest');
		await fill('Maximum p95 in milliseconds', '1500');
		await quick.select('Desktop');
		await fill('Relative path to a JSON file', 'retest.json');
		await quick.select('Local Symphony issue');
		await fill('Describe the deliverable and how to verify it', 'Validate the release candidate');
		await quick.select('Desktop');
		await quick.select('Maintenance · Backlog');
		await quick.select('Ask before dispatch');
		await agree('Add follow-up');
		const row = overview.locator('.ash-workflow-step').filter({ hasText: 'Validate the release candidate' });
		await expect(row).toContainText('Results ready (2/2)');
		await expect(row.getByRole('button', { name: 'Copy report template' })).toBeVisible();
		await expect.poll(async () => (await first()).verification?.report).toBe('pending');
		const initial = await first();
		const report = { version: 1, turnIds: initial.sourceTurns, heads: [], p95Ms: 1500 };
		const check = async (value: unknown) => {
			await writeFile(join(testWorkspace.directory, 'retest.json'), JSON.stringify(value));
			await row.getByRole('button', { name: 'Check again' }).click();
		};
		const submit = (action: typeof initial.rule, stepId: string) => client.request(APP_SERVER_METHODS['workflow/step'], {
			workflowId, stepId, expectedRevision: 0, action: { type: 'create', rule: action },
		});
		await expect(submit({ ...initial.rule, source: initial.rule.additionalSources![0], additionalSources: [initial.rule.source] }, 'duplicate')).rejects.toThrow();
		await expect(submit({ ...initial.rule, objective: 'Invalid path', reportFile: { ...initial.rule.reportFile!, path: '../retest.json' } }, 'invalid')).rejects.toThrow();
		await check({ ...report, turnIds: report.turnIds.slice(0, 1) });
		await expect(row).toContainText('Check the JSON format');
		await check({ ...report, p95Ms: 1501 });
		await expect(row).toContainText('Retest above the limit');
		expect(await turns()).toHaveLength(0);
		expect((await first()).target).toBeNull();
		await expect(client.request(APP_SERVER_METHODS['workflow/step'], {
			workflowId, stepId: initial.stepId, expectedRevision: (await first()).revision,
			action: { type: 'accept', version: initial.resultVersion!, p95Ms: 999, report: 'manual override' },
		})).rejects.toThrow();
		await check(report);
		await row.getByRole('button', { name: 'Accept results together' }).click();
		await agree('Accept results together');
		await expect.poll(async () => (await turns())[0]?.status, { timeout: 20_000 }).toBe('completed');
		await expect(row).toContainText('Awaiting dispatch confirmation');
		expect(symphonyModel.requests.at(-1)).toMatch(/upstreamCount\\+":2/);
		await page.getByRole('button', { name: 'Review follow-up' }).click();
		await expect(row.getByRole('button', { name: 'Confirm dispatch' })).toBeFocused();
		await page.screenshot({ path: testInfo.outputPath('workflow-joint.png') });
		await row.getByRole('button', { name: 'Confirm dispatch' }).click();
		await agree('Confirm dispatch');
		await expect(row).toContainText('Dispatched');
		expect((await first()).evidence).toMatchObject({ report: 'retest.json', p95Ms: 1500 });
		expect((await latest()).definition.targets).toHaveLength(3);
		const ci = await submit({ ...initial.rule, objective: 'Unlinked check', ciSources: [initial.rule.source], automatic: true }, 'ci');
		expect(ci).toEqual({});
		await expect.poll(async () => (await activity()).steps?.[1].verification?.ci).toMatch(/invalid|unavailable/);
		expect((await activity()).steps?.[1].target).toBeNull();
		await submit({ ...initial.rule, objective: 'Verify a replacement report', automatic: true }, 'changed-file');
		const replacement = async () => (await activity()).steps![2];
		await expect.poll(async () => (await replacement()).status).toBe('review');
		const reviewed = await replacement();
		// Simulate a rewrite while the accept dialog is open. Even another passing
		// measurement cannot be substituted for what the user reviewed.
		await writeFile(join(testWorkspace.directory, 'retest.json'), JSON.stringify({ ...report, p95Ms: 1400 }));
		await client.request(APP_SERVER_METHODS['workflow/step'], {
			workflowId, stepId: reviewed.stepId, expectedRevision: reviewed.revision,
			action: { type: 'accept', version: reviewed.resultVersion!, p95Ms: null, report: null },
		});
		await expect.poll(async () => (await replacement()).status).toBe('stale');
		expect((await replacement()).target).toBeNull();
		expect((await latest()).definition.targets).toHaveLength(3);
		expect(await turns()).toHaveLength(1);
	} finally { await connection.close(); }
});

function workflowIssueRunner(client: Awaited<ReturnType<typeof connectProfile>>['client'], workflowId: string, directory: string) {
	const latest = async () => (await client.request(APP_SERVER_METHODS['workflow/list'], {})).workflows.find(item => item.workflowId === workflowId)!;
	const item = async () => (await client.request(APP_SERVER_METHODS['workflow/activity'], { workflowId })).steps![0];
	const destination = { type: 'issue', projectId: 'app', directory, template: 'maintenance', mode: 'queue' } as const;
	const upstream = async (id: string) => {
		const source = await client.request(APP_SERVER_METHODS['workflow/dispatch'], {
			commandId: id, workflowId, expectedRevision: (await latest()).revision, objective: 'Verify ' + id, destination,
		});
		if (source.type !== 'issue') throw new Error('Expected a local issue');
		const task = async () => (await client.request(APP_SERVER_METHODS['symphony/read'], {})).conversations.find(i => i.id === source.jobId);
		await expect.poll(async () => {
			const item = await task();
			if (item?.stage === 'attention') throw new Error([id, item.status, item.error].join(' · '));
			return item?.stage;
		}, { timeout: 20_000 }).toBe('inReview');
		const planTurnId = (await task())?.pendingPlanTurnId;
		if (planTurnId) await client.request(APP_SERVER_METHODS['symphony/control'], {
			id: source.jobId, commandId: 'plan-' + id, control: 'run', planTurnId,
		});
		await expect.poll(task, { timeout: 15_000 }).toMatchObject({ reviewTurnId: expect.any(String) });
		const resultTurnId = (await task())!.reviewTurnId!;
		return {
			source, task, resultTurnId, accept: () => client.request(APP_SERVER_METHODS['symphony/control'], {
				id: source.jobId, commandId: 'accept-' + id, control: 'complete', resultTurnId,
			})
		};
	};
	return { latest, item, destination, upstream };
}

test('Workflow waits for both Symphony acceptances and a matching report without waking the coordinator', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const workflowId = 'automatic-join';
		await client.request(APP_SERVER_METHODS['symphony/project/create'], {
			commandId: 'project', projectId: 'app', name: 'App', sourceFolders: [pathToFileURL(testWorkspace.directory).href],
		});
		const main = await client.request(APP_SERVER_METHODS['workflow/write'], {
			commandId: 'create', expectedRevision: 0, workflowId,
			definition: { name: 'Startup', goal: 'Retest startup', projectIds: ['app'], targets: [] },
		});
		// The Agent Window provisions the localized default team for a new profile.
		const page = await workbench.openAgentsWindow(target.kind);
		await openRecentChat(page, main.sessionId);
		await expect.poll(async () => (await client.request(APP_SERVER_METHODS['team/list'], {})).teams.map(team => team.teamId)).toContain('team:builtin:software-development');
		const { latest, item, destination, upstream } = workflowIssueRunner(client, workflowId, testWorkspace.directory);
		const fix = await upstream('startup');
		const benchmark = await upstream('benchmark');
		const request = {
			workflowId, stepId: 'accept-both', expectedRevision: 0,
			action: {
				type: 'create' as const, rule: {
					source: fix.source, additionalSources: [benchmark.source], automatic: true, maxP95Ms: 1500,
					reportFile: { projectId: 'app', root: testWorkspace.directory, path: 'bench.json' },
					objective: 'Prepare release notes', destination: { ...destination, mode: 'backlog' as const },
				}
			},
		};
		await client.request(APP_SERVER_METHODS['workflow/step'], request);
		await writeFile(join(testWorkspace.directory, 'bench.json'), JSON.stringify({
			version: 1, turnIds: [fix.resultTurnId, benchmark.resultTurnId], p95Ms: 1420,
		}));
		const inputCount = symphonyModel.requests.length;
		await fix.accept();
		expect(await item()).toMatchObject({ status: 'waiting', sourceTurns: [fix.resultTurnId, null], target: null });
		await benchmark.accept();
		await expect.poll(async () => (await item()).status, { timeout: 20_000 }).toBe('dispatched');
		const sent = await item();
		expect(sent).toMatchObject({ evidence: { p95Ms: 1420 }, verification: { report: 'passed' }, target: { type: 'issue' } });
		await client.request(APP_SERVER_METHODS['workflow/step'], request);
		await benchmark.accept();
		expect((await item()).target).toEqual(sent.target);
		expect((await latest()).definition.targets).toHaveLength(3);
		expect((await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: main.sessionId, threadId: main.threadId })).thread.turns).toHaveLength(0);
		expect(symphonyModel.requests).toHaveLength(inputCount);
	} finally { await connection.close(); }
});

test('Workflow repairs the original session once, waits for a fresh retest and wakes the main conversation once at the limit', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel }, testInfo) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const workflowId = 'repair-session';
		await client.request(APP_SERVER_METHODS['symphony/project/create'], {
			commandId: 'project', projectId: 'desktop', name: 'Desktop', sourceFolders: [pathToFileURL(testWorkspace.directory).href],
		});
		const main = await client.request(APP_SERVER_METHODS['workflow/write'], {
			commandId: 'create', expectedRevision: 0, workflowId,
			definition: { name: 'Startup latency', goal: 'Improve startup', projectIds: ['desktop'], targets: [] },
		});
		const activity = () => client.request(APP_SERVER_METHODS['workflow/activity'], { workflowId });
		const step = async () => (await activity()).steps![0];
		const turns = async (item: { sessionId: string; threadId: string; }) => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: item.sessionId, threadId: item.threadId })).thread.turns;
		const task = await client.request(APP_SERVER_METHODS['workflow/dispatch'], {
			commandId: 'optimize', workflowId, expectedRevision: main.revision, objective: 'Optimize startup',
			destination: { type: 'session', projectId: null, root: null, team: null },
		});
		if (task.type !== 'session') throw new Error('Expected session');
		await expect.poll(async () => (await activity()).reports[0]?.status).toBe('completed');
		const page = await workbench.openAgentsWindow(target.kind);
		const quick = new QuickAccess(page);
		const overview = page.locator('.ash-workflow-overview');
		const fill = async (placeholder: string, value: string) => {
			const input = page.getByPlaceholder(placeholder);
			await input.fill(value);
			await input.press('Enter');
		};
		await openRecentChat(page, main.sessionId);
		await overview.getByRole('button', { name: 'Add follow-up' }).click();
		await quick.select('Optimize startup');
		await quick.select('Acceptance and JSON retest');
		await fill('Maximum p95 in milliseconds', '1500');
		await quick.select('Desktop');
		await fill('Relative path to a JSON file', 'startup.json');
		await quick.select('Local Symphony issue');
		await fill('Describe the deliverable and how to verify it', 'Check release notes');
		await quick.select('Desktop');
		await quick.select('Maintenance · Backlog');
		await quick.select('Repair and retest…');
		await quick.select('1 repair');
		await quick.select('Dispatch automatically');
		const dialog = page.getByRole('dialog');
		await expect(dialog).toContainText('Repair limit is 1');
		await dialog.getByRole('button', { name: 'Add follow-up', exact: true }).click();
		const row = overview.locator('.ash-workflow-step').filter({ hasText: 'Check release notes' });
		await expect(row).toContainText('Automatic repairs (0/1)');
		await expect.poll(async () => (await step()).verification?.report).toBe('pending');
		const first = await step();
		const report = async (turnIds: (string | null)[], p95Ms: number) => {
			await writeFile(join(testWorkspace.directory, 'startup.json'), JSON.stringify({ version: 1, turnIds, p95Ms }));
			await row.getByRole('button', { name: 'Check again' }).click();
		};
		await report(first.sourceTurns, 1900);
		await expect.poll(async () => (await turns(task))[1]?.status, { timeout: 20_000 }).toBe('completed');
		await expect.poll(async () => (await step()).verification?.report).toBe('invalid');
		const repaired = await step();
		expect(repaired).toMatchObject({ status: 'retesting', repairAttempts: 1, target: null });
		expect(repaired.sourceTurns).not.toEqual(first.sourceTurns);
		expect(symphonyModel.requests.at(-1)).toContain('Workflow verification failed');
		expect(await turns(main)).toHaveLength(0);
		await report(repaired.sourceTurns, 1600);
		await expect(row).toContainText('Repair limit reached');
		await expect.poll(async () => (await turns(main))[0]?.status, { timeout: 20_000 }).toBe('completed');
		await expect.poll(async () => (await step()).intervention).toBe('attemptsExhausted');
		expect(symphonyModel.requests.at(-1)).toContain('attemptsExhausted');
		await page.getByRole('button', { name: 'Review follow-up' }).click();
		await expect(row.getByRole('button', { name: 'Check again' })).toBeFocused();
		await page.screenshot({ path: testInfo.outputPath('workflow-repair.png') });
		const stopped = await step();
		await row.getByRole('button', { name: 'Check again' }).click();
		await expect.poll(async () => {
			const current = await step();
			return current.revision > stopped.revision && current.intervention;
		}).toBe('attemptsExhausted');
		expect(await turns(task)).toHaveLength(2);
		expect(await turns(main)).toHaveLength(1);
		expect((await step()).target).toBeNull();
		await report(repaired.sourceTurns, 1400);
		await row.getByRole('button', { name: 'Accept result', exact: true }).click();
		await dialog.getByRole('button', { name: 'Accept result', exact: true }).click();
		await expect(row).toContainText('Dispatched');
		expect(await step()).toMatchObject({ repairAttempts: 1, evidence: { p95Ms: 1400 }, target: { type: 'issue' } });

		// Without an authorized, linked PR, a named check cannot spend repair budget.
		await overview.getByRole('button', { name: 'Add follow-up' }).click();
		await quick.select('Optimize startup');
		await quick.select('Acceptance, GitHub CI and a retest check');
		await fill('Maximum p95 in milliseconds', '1500');
		await fill('Exact check name', 'Startup timings');
		await fill('GitHub App slug', 'bench');
		await quick.select('Local Symphony issue');
		await fill('Describe the deliverable and how to verify it', 'Verify the remote report');
		await quick.select('Desktop');
		await quick.select('Maintenance · Backlog');
		await quick.select('Repair and retest…');
		await quick.select('2 repairs');
		await quick.select('Ask before dispatch');
		await expect(dialog).toContainText('Startup timings');
		await dialog.getByRole('button', { name: 'Add follow-up', exact: true }).click();
		const remote = async () => (await activity()).steps![1];
		await expect.poll(async () => (await remote())?.verification?.ci).toMatch(/invalid|unavailable/);
		expect(await remote()).toMatchObject({
			status: 'checking', repairAttempts: 0, target: null,
			rule: { reportCheck: { name: 'Startup timings', appSlug: 'bench' }, repair: { source: task, maxAttempts: 2 } }
		});
		await expect(overview).toContainText('bench / Startup timings');
		await overview.getByRole('button', { name: 'Add follow-up' }).click();
		await quick.select('Optimize startup');
		await quick.select('Acceptance, GitHub CI and an Actions artifact');
		await fill('Maximum p95 in milliseconds', '1500');
		await fill('retest.yml', 'perf.yml');
		await fill('ash-retest', 'startup-report');
		await quick.select('Local Symphony issue');
		await fill('Describe the deliverable and how to verify it', 'Record release notes');
		await quick.select('Desktop');
		await quick.select('Maintenance · Backlog');
		await quick.select('Repair and retest…');
		await quick.select('1 repair');
		await quick.select('Dispatch automatically');
		await quick.select('Push one repair commit to the PR branch');
		await quick.select('Squash merge automatically with approval on this commit');
		await expect(dialog).toContainText('perf.yml · startup-report · retest.json');
		await dialog.getByRole('button', { name: 'Add follow-up', exact: true }).click();
		const actions = async () => (await activity()).steps![2];
		await expect.poll(async () => (await actions())?.verification?.ci).toMatch(/invalid|unavailable/);
		expect(await actions()).toMatchObject({
			status: 'checking', repairAttempts: 0, target: null, actions: null, publishedHead: null, mergedHead: null,
			rule: { actions: { workflow: 'perf.yml', artifact: 'startup-report', push: true, merge: 'automatic' } },
		});
		await expect(overview).toContainText('perf.yml · startup-report');
		await overview.getByRole('button', { name: 'Add follow-up' }).click();
		await quick.select('Optimize startup');
		await quick.select('Ash CI, workflow/list retest and PR review');
		await fill('Maximum p95 in milliseconds', '250');
		await quick.select('Local Symphony issue');
		await fill('Describe the deliverable and how to verify it', 'Check workflow latency');
		await quick.select('Desktop');
		await quick.select('Maintenance · Backlog');
		await quick.select('Repair and retest…');
		await quick.select('1 repair');
		await quick.select('Dispatch automatically');
		await quick.select('Push one repair commit to the PR branch');
		await quick.select('Ask the original reviewers to review again');
		await quick.select('Squash merge automatically with approval on this commit');
		await expect(dialog).toContainText('GitHub may notify up to 10 people');
		await expect(dialog).toContainText('blocking-ci.yml · ash-workflow-retest · retest.json');
		await expect(dialog).toContainText('20 workflow/list measurements');
		await expect(dialog).toContainText('same repair limit');
		await dialog.getByRole('button', { name: 'Add follow-up', exact: true }).click();
		await expect(overview).toContainText('Check reviews, conflicts and base updates');
		expect((await activity()).steps![3]).toMatchObject({
			status: 'checking', repairAttempts: 0, target: null,
			rule: { maxP95Ms: 250, actions: { workflow: 'blocking-ci.yml', artifact: 'ash-workflow-retest', prGate: true, requestReview: true, push: true, merge: 'automatic' } },
		});
		expect(await turns(task)).toHaveLength(2);
		expect(await turns(main)).toHaveLength(1);
	} finally { await connection.close(); }
});

test('Workflow repairs an accepted Symphony issue and requires explicit acceptance of the replacement', { tag: ['@electron-app-server'] }, async ({ target, application, workbench, testWorkspace, symphonyModel }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const workflowId = 'repair-issue';
		await client.request(APP_SERVER_METHODS['symphony/project/create'], {
			commandId: 'project', projectId: 'app', name: 'App', sourceFolders: [pathToFileURL(testWorkspace.directory).href],
		});
		const main = await client.request(APP_SERVER_METHODS['workflow/write'], {
			commandId: 'create', expectedRevision: 0, workflowId,
			definition: { name: 'Startup', goal: 'Retest startup', projectIds: ['app'], targets: [] },
		});
		// The Agent Window provisions the localized default team for a new profile.
		const page = await workbench.openAgentsWindow(target.kind);
		await openRecentChat(page, main.sessionId);
		await expect.poll(async () => (await client.request(APP_SERVER_METHODS['team/list'], {})).teams.map(team => team.teamId)).toContain('team:builtin:software-development');
		const { latest, item, destination, upstream } = workflowIssueRunner(client, workflowId, testWorkspace.directory);
		const fix = await upstream('startup');
		await fix.accept();
		const file = join(testWorkspace.directory, 'verify.json');
		await writeFile(file, JSON.stringify({ version: 1, turnIds: [fix.resultTurnId], p95Ms: 2010 }));
		const request = {
			workflowId, stepId: 'fix-again', expectedRevision: 0,
			action: {
				type: 'create' as const, rule: {
					source: fix.source, automatic: true, maxP95Ms: 1500, repair: { source: fix.source, maxAttempts: 2 },
					reportFile: { projectId: 'app', root: testWorkspace.directory, path: 'verify.json' },
					objective: 'Verify delivery', destination: { ...destination, mode: 'backlog' as const },
				}
			}
		};
		await client.request(APP_SERVER_METHODS['workflow/step'], request);
		await expect.poll(async () => (await item()).repairAttempts, { timeout: 20_000 }).toBe(1);
		await expect.poll(fix.task, { timeout: 25_000 }).toMatchObject({ reviewTurnId: expect.any(String) });
		const resultTurnId = (await fix.task())!.reviewTurnId!;
		expect(resultTurnId).not.toBe(fix.resultTurnId);
		expect(symphonyModel.requests.at(-1)).toContain('Workflow verification failed');
		const repairId = symphonyModel.requests.at(-1)?.match(/workflow-step:repair-1:[a-f0-9]{64}/)?.[0];
		expect(repairId).toBeDefined();
		// Use the receipt exposed to the producer, before the replacement is accepted.
		const samples: number[] = [];
		for (let i = 0; i < 20; i++) {
			const start = performance.now();
			await latest();
			samples.push(performance.now() - start);
		}
		const p95Ms = Math.ceil(samples.sort((a, b) => a - b)[18]);
		await writeFile(file, JSON.stringify({ version: 2, repairId, heads: [], p95Ms }));
		await client.request(APP_SERVER_METHODS['workflow/step'], request);
		expect(await item()).toMatchObject({ status: 'repairing', repairAttempts: 1, target: null });
		await client.request(APP_SERVER_METHODS['symphony/control'], {
			id: fix.source.jobId, commandId: 'accept-fix', control: 'complete', resultTurnId,
		});
		await expect.poll(async () => (await item()).status, { timeout: 20_000 }).toBe('dispatched');
		expect(await item()).toMatchObject({ repairAttempts: 1, evidence: { p95Ms }, target: { type: 'issue' } });
		expect((await latest()).definition.targets).toHaveLength(2);
		expect((await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: main.sessionId, threadId: main.threadId })).thread.turns).toHaveLength(0);
		const output = process.env.ASH_WORKFLOW_SAMPLES;
		if (output) await writeFile(output, JSON.stringify(samples));
	} finally { await connection.close(); }
});
