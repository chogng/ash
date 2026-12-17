import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { APP_SERVER_METHODS as methods } from '../../../../.build/protocol/typescript/index.js';
import { Editor } from '../../../automation/editor.js';
import { expect, test } from '../../../automation/test.js';
import { openSidebarItem } from '../../../automation/sidebar.js';
import { expandChatModelList } from './chatModelPicker.js';
import { connectProfile } from './sessionProfileFixture.js';

test('Scheduled opens an unsent Ash draft in Code and preserves the Chat draft', { tag: ['@electron-app-server'] }, async ({ workbench, target }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const composer = new Editor(page.locator(':is(.chat-composer, .native-chat-composer):visible'));
	const original = 'Keep this Chat draft';
	await composer.waitForEditorFocus();
	await composer.waitForTypeInEditor(original);
	const modes = page.locator('.ash-window-mode-control');
	await modes.getByRole('button', { name: 'Code', exact: true }).click();
	await openSidebarItem(page, 'Scheduled');
	const newTask = page.getByRole('button', { name: 'New task', exact: true });
	await newTask.click();
	const create = page.getByRole('menuitem', { name: 'Create with Ash', exact: true });
	await expect(create).toBeVisible();
	const button = (await newTask.boundingBox())!;
	const popup = (await page.locator('.ash-context-view-menu:visible').boundingBox())!;
	expect(Math.abs(popup.x + popup.width - button.x - button.width)).toBeLessThanOrEqual(1);
	expect(popup.y - button.y - button.height).toBeCloseTo(8, 0);
	await page.screenshot({
		path: testInfo.outputPath('new-task-menu.png'), clip: {
			x: popup.x - 20, y: button.y - 16, width: popup.width + 40, height: popup.y + popup.height - button.y + 36,
		}
	});
	await create.click();
	await expect(modes.getByRole('button', { name: 'Code', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(composer.input).toBeFocused();
	await composer.waitForEditorContents(text => text.includes('Help me create a scheduled task.'));
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await modes.getByRole('button', { name: 'Chat / Agents', exact: true }).click();
	await composer.waitForEditorContents(text => text === original);
});

test('Scheduled dispatches Chat and Code at the same deadline and opens both results across modes', { tag: ['@electron-app-server'] }, async ({ workbench, target, application, webAppServer, testWorkspace }, testInfo) => {
	test.setTimeout(180_000);
	const model = { provider: 'custom-scheduled-fixture', model: 'scheduled-model' };
	const defaultModel = { ...model, model: 'default-fixture' };
	const tasks = [
		{ kind: 'chat', title: 'Chat check', prompt: 'Check the morning agenda.', answer: 'Your agenda is clear.', action: 'Open chat', mode: 'Chat / Agents' },
		{ kind: 'code', title: 'Code check', prompt: 'Check the workspace build.', answer: 'The build report is ready.', action: 'Open session', mode: 'Code' },
	] as const;
	// Only the model is simulated. Each reply depends on the instructions the scheduler actually sent.
	const server = createServer(async (request, response) => {
		if (request.method === 'GET') {
			response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: model.model }, { id: defaultModel.model }] }));
			return;
		}
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		const body = Buffer.concat(chunks).toString('utf8');
		const content = tasks.find(task => body.includes(task.prompt))?.answer ?? 'Unknown request';
		const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
			id: 'scheduled', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
		}) + '\n\n';
		response.writeHead(200, { 'content-type': 'text/event-stream' });
		response.end(chunk({ content }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	let connection: Awaited<ReturnType<typeof connectProfile>> | undefined;
	try {
		connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page);
		const { client } = connection;
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Missing fixture port');
		const revision = async () => (await client.request(methods['config/read'], {})).revision;
		await client.request(methods['provider/configure'], {
			commandId: 'scheduled-provider', expectedRevision: await revision(),
			config: {
				connection: model.provider, provider: model.provider, baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
				custom: { name: 'Scheduled fixture', protocol: 'chatCompletions', order: 0, contextWindow: 272_000 },
				modelContext: { [model.model]: { contextWindow: 272_000 }, [defaultModel.model]: { contextWindow: 272_000 } },
			},
		});
		await client.request(methods['provider/apiKey/set'], { connection: model.provider, apiKey: 'fixture-key' });
		await client.request(methods['config/update'], { commandId: 'scheduled-default', expectedRevision: await revision(), model: defaultModel });

		await client.request(methods['project/create'], {
			commandId: 'scheduled-project', projectId: 'briefings', name: 'Briefings', description: '', materials: [], scope: 'chat',
		});
		const page = await workbench.openAgentsWindow(target.kind, 'chat');
		await page.setViewportSize({ width: 1280, height: 960 });
		const chatModel = page.locator('.ash-chat-input-model-action:visible');
		await chatModel.press('ArrowDown');
		const picker = page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
		await expandChatModelList(picker);
		await picker.getByRole('menuitemradio', { name: model.model, exact: true }).click();
		if (await picker.isVisible()) await page.keyboard.press('Escape');
		await expect(chatModel).toHaveText(model.model);
		const chatScheduled = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Scheduled', exact: true });
		await chatScheduled.click();
		const newTask = page.getByRole('button', { name: 'New task', exact: true });
		await expect(newTask).toBeVisible();
		await page.getByRole('tab', { name: 'Templates', exact: true }).click();
		await page.getByRole('button', { name: 'Daily briefing', exact: true }).click();
		await expect(page.locator('.ash-automation-form')).toHaveAttribute('data-automation-kind', 'chat');
		await page.keyboard.press('Escape');
		await page.getByRole('tab', { name: 'Yours', exact: true }).click();
		// The dialog accepts local times with minute precision. Leave time to save both plans.
		const due = Math.ceil((Date.now() + 25_000) / 60_000) * 60_000;
		const date = new Date(due);
		const localTime = date.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }) + ' '
			+ date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
		for (const task of tasks) {
			if (task.kind === 'code') {
				await page.locator('.ash-window-mode-control').getByRole('button', { name: task.mode, exact: true }).click();
				await openSidebarItem(page, 'Scheduled');
			}
			await newTask.click();
			await page.getByRole('menuitem', { name: 'Set up manually', exact: true }).click();
			const form = page.locator('.ash-automation-form');
			await expect(form).toHaveAttribute('data-automation-kind', task.kind);
			await form.getByLabel('Title', { exact: true }).fill(task.title);
			await form.getByLabel('Instructions').fill(task.prompt);
			if (task.kind === 'code') await form.getByLabel('Directory').fill(testWorkspace.directory);
			await expect(form.locator('.ash-chat-input-model-action')).toHaveText(task.kind === 'chat' ? model.model : defaultModel.model);
			if (task.kind === 'chat') {
				await page.getByRole('dialog').screenshot({ path: testInfo.outputPath('scheduled-chat.png') });
				await form.getByRole('combobox', { name: 'Project' }).click();
				await page.locator('.ash-select-box-list').getByText('Briefings', { exact: true }).click();
				await page.getByRole('dialog').screenshot({ path: testInfo.outputPath('scheduled-chat-selected.png') });
			}
			await form.getByRole('combobox', { name: 'Schedule' }).click();
			await page.locator('.ash-select-box-list').getByText('Once', { exact: true }).click();
			await form.getByLabel('Date and time', { exact: true }).fill(localTime);
			await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click();
			await expect(form).toHaveCount(0);
			await expect(page.getByRole('article', { name: task.title }).getByRole('img', { name: 'Enabled' }).locator('.ash-icon-clockface')).toBeVisible();
		}
		const { automations } = await client.request(methods['automation/list'], { includeChat: true });
		expect(automations).toHaveLength(2);
		for (const plan of automations) expect(plan.nextRunAt).toBe(due);
		await page.screenshot({ path: testInfo.outputPath('scheduled.png') });
		const readRuns = async () => Promise.all(automations.map(async plan => (await client.request(methods['automation/runs'], { id: plan.id, limit: 2 })).runs));
		await expect.poll(async () => (await readRuns()).map(runs => runs[0]?.status), {
			timeout: due - Date.now() + 35_000, intervals: [1000],
		}).toEqual(['completed', 'completed']);
		const runs = (await readRuns()).flat();
		expect(runs).toHaveLength(2);
		expect(new Set(runs.map(run => run.sessionId)).size).toBe(2);
		await writeFile(testInfo.outputPath('runs.json'), JSON.stringify({ electron: await page.evaluate(() => navigator.userAgent), due, runs }, null, 2));
		const row = (title: string) => page.locator('.ash-automation-run').filter({ hasText: title });
		for (const task of tasks) {
			const run = runs.find(item => item.definition.title === task.title);
			if (!run?.sessionId || !run.threadId) throw new Error('Missing destination for ' + task.title);
			if (task.kind === 'chat') {
				expect(run.definition).toMatchObject({ projectId: 'briefings' });
				const { project } = await client.request(methods['project/read'], { projectId: 'briefings' });
				expect(project.sessionIds).toContain(run.sessionId);
			}
			expect(run.definition.model).toEqual(task.kind === 'chat' ? model : defaultModel);
			expect(run.scheduledAt).toBe(due);
			expect(run.startedAt).toBeGreaterThanOrEqual(due);
			expect(run.definition.session.type).toBe(task.kind === 'chat' ? 'newChat' : 'new');
			const { sessionId, threadId } = run;
			const { session } = await client.request(methods['session/read'], { sessionId });
			expect(session).toMatchObject({ kind: task.kind, source: 'automation' });
			if (task.kind === 'code') expect(session.executionTarget).toEqual({ type: 'local', root: testWorkspace.directory });
			const { thread } = await client.request(methods['session/thread/read'], { sessionId, threadId });
			const turn = thread.turns.find(turn => turn.turnId === run.turnId);
			expect(turn?.status).toBe('completed');
			expect(turn?.model).toEqual(task.kind === 'chat' ? model : defaultModel);
			expect(turn?.items.filter(item => item.type === 'agentMessage').map(item => item.text).join('')).toBe(task.answer);
			await expect(row(task.title)).toHaveAttribute('data-status', 'completed');
			const status = row(task.title).locator('.ash-automation-run-status');
			await expect(status).toHaveText('Completed');
			await expect(status.locator('.ash-icon-pass-filled')).toBeVisible();
			await expect(row(task.title).locator('.ash-automation-run-metadata span')).toHaveText(task.kind === 'chat' ? 'Chat' : 'Code');
			const card = page.getByRole('article', { name: task.title });
			await expect(card.getByRole('img', { name: 'Completed' }).locator('.ash-icon-pass-filled')).toBeVisible();
			await expect(card.getByRole('button', { name: 'More Actions', exact: true })).toBeVisible();
			await expect(card).toContainText(task.kind === 'chat' ? 'Run in Chat · Briefings' : 'Run in Code');
			await expect(card).not.toContainText(testWorkspace.directory);
			await expect(card.getByRole('button', { name: 'Run now', exact: true })).toBeEnabled();
		}
		const filter = page.getByRole('button', { name: 'Filter scheduled tasks' });
		await page.screenshot({ path: testInfo.outputPath('history.png') });
		await filter.click();
		await expect(page.getByRole('menuitemradio')).toHaveText(['All', 'Running', 'Disabled', 'Completed']);
		await page.screenshot({ path: testInfo.outputPath('scheduled-filters.png') });
		await page.getByRole('menuitemradio', { name: 'Running', exact: true }).click();
		await expect(page.getByRole('article')).toHaveCount(0);
		await filter.click();
		await page.getByRole('menuitemradio', { name: 'Completed', exact: true }).click();
		await expect(page.getByRole('article')).toHaveCount(2);
		await page.getByRole('article', { name: tasks[0].title }).getByRole('button', { name: tasks[0].title }).click();
		await expect(page.locator('.ash-automation-details .ash-automation-state')).toHaveText('Completed');
		await page.getByRole('button', { name: 'Back to scheduled tasks' }).click();
		for (const task of tasks) {
			if (task.kind === 'code') await chatScheduled.click();
			await row(task.title).getByRole('button', { name: task.action, exact: true }).click();
			await expect(page.locator('.ash-window-mode-control').getByRole('button', { name: task.mode, exact: true })).toHaveAttribute('aria-pressed', 'true');
			await expect(page.locator('.ash-chat-item-agentMessage').filter({ hasText: task.answer })).toBeVisible();
			await page.screenshot({ path: testInfo.outputPath(task.kind + '.png') });
		}
	} finally {
		server.close();
		server.closeAllConnections();
		await connection?.close();
	}
});
