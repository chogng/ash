import { chooseFixtureModel } from './chatModelPicker.js';
import { createServer } from 'node:http';
import { expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { Workbench } from '../../../automation/workbench.js';
import { connectProfile } from './sessionProfileFixture.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';

async function configureFixtureModel(client: Awaited<ReturnType<typeof connectProfile>>['client'], model: { provider: string; model: string; }, port: number): Promise<void> {
	const config = await client.request(APP_SERVER_METHODS['config/read'], {});
	await client.request(APP_SERVER_METHODS['provider/configure'], {
		commandId: 'sheet-slides-provider', expectedRevision: config.revision,
		config: {
			connection: model.provider, provider: model.provider, baseUrl: `http://127.0.0.1:${port}/v1`,
			custom: { name: 'Isolated artifact model', protocol: 'chatCompletions', order: 0, contextWindow: 272_000 },
			modelContext: { [model.model]: { contextWindow: 272_000 } }
		},
	});
	await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: model.provider, apiKey: 'isolated-artifact-fixture-key' });
	const configured = await client.request(APP_SERVER_METHODS['config/read'], {});
	await client.request(APP_SERVER_METHODS['config/update'], { commandId: 'sheet-slides-default', expectedRevision: configured.revision, model });
}

test('Sheet and Slides preserve creation intent and Data uses its own dashboard skill and tools', { tag: ['@electron-app-server', '@browser-app-server'] }, async ({ target, application, workbench, webAppServer, testWorkspace }, testInfo) => {
	test.setTimeout(120_000);
	const model = { provider: 'custom-creation-intent-fixture', model: 'creation-intent-model' };
	const posts: string[] = [];
	const sheetResults: string[] = [];
	const releaseSlides = Promise.withResolvers<void>();
	const modelServer = createServer(async (request, response) => {
		if (request.method === 'GET') {
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end(JSON.stringify({ data: [{ id: model.model }] }));
			return;
		}
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		const body = Buffer.concat(chunks).toString('utf8');
		const { messages } = JSON.parse(body) as { messages: { role: string; content: string; tool_call_id?: string; }[]; };
		const results = messages.filter(message => message.role === 'tool');
		const result = results.length > 0;
		if (!result) posts.push(body);
		const slides = body.includes('Create a plan for the launch');
		const sheet = body.includes('Create a budget for the launch');
		if (sheet) sheetResults.splice(0, sheetResults.length, ...results.map(item => item.content));
		const data = body.includes('Analyze the launch spend');
		if (slides) await releaseSlides.promise;
		const create = !result && (slides || sheet || data);
		const seed = data ? {
			kind: 'data', title: 'Launch spend', content: {
				type: 'data', rows: [['Category', 'Cost'], ['Marketing', '500'], ['Events', '650']], header: true,
				queries: [{ id: 'total', sourceId: 'source', field: 2, aggregate: 'sum', group: null, filters: [] }],
				widgets: [{ id: 'spend', type: 'metric', queryId: 'total', title: 'Total launch spend' }],
			},
		} : slides ? {
			kind: 'slides', title: 'Launch plan', content: {
				type: 'canvas', edits: [{
					type: 'add', parent: null, id: '5d9c5d33-740e-4e6b-9dd6-e65fb997c713',
					shape: { kind: 'frame', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, fill: '#112233', clip: true },
				}]
			},
		} : { kind: 'sheet', title: 'Launch budget', content: { type: 'sheet', rows: [['Category', 'Cost'], ['Marketing', '500']] } };
		const revision = data && results.length === 2 && /"revision"\s*:\s*"([^"]+)"/u.exec(results[1].content)?.[1];
		const sheetRevision = sheet && results.length && /"revision"\s*:\s*"([^"]+)"/u.exec(results[0].content)?.[1];
		// Reuse the creation revision after a rejected batch. Even the first
		// valid cell in that batch must remain unchanged.
		const sheetEdit = sheetRevision && results.length <= 2 ? {
			name: 'edit_bound_sheet', args: {
				revision: sheetRevision, edits: results.length === 1 ? [
					{ type: 'cells', row: 2, column: 1, rows: [['Rejected']] },
					{ type: 'cells', row: 513, column: 512, rows: [['Too large']] },
				] : [
					{ type: 'cells', row: 2, column: 2, rows: [['625']] },
					// Over 512 KiB of rows JSON, even with the intervening cells blank.
					{ type: 'cells', row: 500, column: 400, rows: [['edge']] },
				]
			},
		} : undefined;
		const sheetPage = sheet && results.length === 3
			? { range: 'B1:B2', limit: 1, offset: 0, columnOffset: null, textOffset: null, revision: null }
			: sheet && results.length === 4 && sheetResult(3)?.sheet?.next;
		const call = create ? { name: 'create_artifact', args: seed }
			: sheetPage ? { name: 'read_bound_artifact', args: { object_id: null, sheet: sheetPage } }
				: sheetEdit ?? (data && results.length === 1 ? { name: 'read_bound_data', args: { offset: 0 } }
					: revision ? { name: 'edit_bound_data', args: { revision, edits: [{ type: 'setFilters', filters: [{ type: 'in', column: 1, values: ['Events'] }] }] } }
						: undefined);
		const delta = call ? { tool_calls: [{ index: 0, id: call.name + results.length, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: 'Fixture response' };
		response.writeHead(200, { 'content-type': 'text/event-stream' });
		const chunk = (delta: object, finish: string | null) => JSON.stringify({
			id: 'creation-intent', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }],
		});
		response.end(`data: ${chunk(delta, null)}\n\ndata: ${chunk({}, call ? 'tool_calls' : 'stop')}\n\ndata: [DONE]\n\n`);
	});
	function sheetResult(index: number) {
		const value = sheetResults[index] ?? '';
		try { return JSON.parse(value.slice(value.indexOf('{'), value.lastIndexOf('}') + 1)); }
		catch { return undefined; }
	}
	await new Promise<void>(resolve => modelServer.listen(0, '127.0.0.1', resolve));
	let connection: Awaited<ReturnType<typeof connectProfile>> | undefined;
	let page = workbench.page;
	try {
		const address = modelServer.address();
		if (!address || typeof address === 'string') throw new Error('Creation intent fixture has no port');
		connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page);
		await configureFixtureModel(connection.client, model, address.port);
		let agentsWorkbench = workbench;
		if (target.kind === 'browser') {
			page = await workbench.page.context().newPage();
			await page.goto(workbench.page.url(), { waitUntil: 'domcontentloaded' });
			agentsWorkbench = new Workbench(page);
			await agentsWorkbench.waitForReady();
		}
		page = await agentsWorkbench.openAgentsWindow(target.kind);
		const chat = page.locator('[data-part="sessions"] :is(.chat-composer, .native-chat-composer):visible');
		const pill = chat.locator('.ash-chat-input-artifact-pill:visible');
		const editor = new Editor(chat);
		const select = async (kind: 'sheet' | 'slides' | 'data') => {
			await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
			await page.locator(`.ash-new-artifact-button[data-creation-kind="${kind}"]`).press('Enter');
			await expect(pill).toHaveAttribute('data-artifact-kind', kind);
		};
		const replacePrompt = async (prompt: string) => {
			await editor.waitForEditorFocus();
			await page.keyboard.press('ControlOrMeta+A');
			await editor.waitForTypeInEditor(prompt);
		};
		const send = async (prompt: string) => {
			await editor.waitForEditorFocus();
			await editor.waitForEditorContents(text => text === prompt);
			await page.keyboard.press('Enter');
		};

		await select('sheet');
		await select('slides');
		await replacePrompt('Create a plan for the launch');
		await chooseFixtureModel(page, chat, model.model);
		await send('Create a plan for the launch');
		await expect.poll(() => posts[0]).toContain('ash.artifactRequest.slides');
		await expect(page.locator('.ash-sessions-design-stage:visible')).toHaveCount(0);
		expect(posts[0]).toContain('create_artifact');
		expect(posts[0]).toContain('edit_bound_canvas');
		expect(posts[0]).toContain('Create a plan for the launch');
		expect(posts[0]).not.toMatch(/ash\.creation\.|edit_bound_sheet/u);

		// Open another composer while the first provider request is still streaming.
		await select('sheet');
		releaseSlides.resolve();
		await replacePrompt('Create a budget for the launch');
		await chooseFixtureModel(page, chat, model.model);
		await expect(pill).toHaveAttribute('data-artifact-kind', 'sheet');
		await send('Create a budget for the launch');
		await expect.poll(() => posts[1]).toContain('ash.artifactRequest.sheet');
		await expect(pill).toHaveCount(0);
		await expect(page.locator('.ash-sheets-editor:visible')).toBeVisible();
		await expect.poll(() => sheetResults[1]).toContain('262144');
		await expect.poll(() => sheetResults[2]).toMatch(/"saved"\s*:\s*true/u);
		await expect.poll(() => sheetResult(3)).toMatchObject({
			content: '[["Cost"]]', sheet: { range: 'B1', rowCount: 500, columnCount: 400, next: { offset: 1 } },
		});
		await expect.poll(() => sheetResult(4)).toMatchObject({
			content: '[["625"]]', revision: sheetResult(3).revision, sheet: { range: 'B2' },
		});
		expect(sheetResult(4).sheet.next).toBeUndefined();
		const grid = page.locator('.ash-sheets-editor:visible');
		await expect(grid.getByRole('textbox', { name: 'Cell A2', exact: true })).toHaveValue('Marketing');
		await expect(grid.getByRole('textbox', { name: 'Cell B2', exact: true })).toHaveValue('625');
		await expect(page.locator('.ash-chat-created-artifact:visible')).toContainText('Launch budget');
		await expect(page.locator('.ash-sessions-design-stage:visible')).toHaveCount(0);
		expect(posts[1]).toContain('create_artifact');
		expect(posts[1]).toContain('edit_bound_sheet');
		expect(posts[1]).toContain('Create a budget for the launch');
		expect(posts[1]).not.toMatch(/ash\.creation\.|edit_bound_canvas/u);
		expect(posts[1]).not.toContain('Create a plan for the launch');

		await select('slides');
		await replacePrompt('Discuss the launch');
		await pill.getByRole('button', { name: 'Remove Ash Slides', exact: true }).press('Enter');
		await expect(pill).toHaveCount(0);
		await chooseFixtureModel(page, chat, model.model);
		await send('Discuss the launch');
		await expect.poll(() => posts[2]).toContain('Discuss the launch');
		expect(posts[2]).not.toContain('ash.boundArtifact');
		expect(posts[2]).not.toMatch(/ash\.artifactRequest|create_artifact|edit_bound_sheet/u);
		await expect(page.getByText('Fixture response', { exact: true }).first()).toBeVisible();
		await select('data');
		await replacePrompt('Analyze the launch spend');
		await chooseFixtureModel(page, chat, model.model);
		await send('Analyze the launch spend');
		await expect.poll(() => posts[3]).toContain('ash.artifactRequest.data');
		const names = JSON.parse(posts[3]).tools.map((tool: { function: { name: string; }; }) => tool.function.name);
		expect(names).toEqual(expect.arrayContaining(['create_artifact', 'read_bound_data', 'edit_bound_data']));
		expect(names).not.toContain('edit_bound_sheet');
		expect(names).not.toContain('read_bound_artifact');
		expect(posts[3]).toContain('# Ash Data dashboards');
		await expect(page.locator('.ash-data-editor-pane:visible .ash-data-value')).toHaveText('650');
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
		await expect(page.locator('[data-artifact-id]').filter({ hasText: 'Launch plan' })).toHaveCount(1);
	} catch (error) {
		if (!page.isClosed()) await testInfo.attach('creation-intent-sessions', { body: await page.screenshot(), contentType: 'image/png' });
		throw error;
	} finally {
		releaseSlides.resolve();
		try { await connection?.close(); }
		finally { await new Promise<void>(resolve => modelServer.close(() => resolve())); }
	}
});
