import { createServer } from 'node:http';
import type { Page } from '@playwright/test';
import { expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { Workbench } from '../../../automation/workbench.js';
import { connectProfile, enableFixtureModel } from './sessionProfileFixture.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';

async function configureFixtureModel(client: Awaited<ReturnType<typeof connectProfile>>['client'], workbench: Workbench, model: { provider: string; model: string; }, port: number): Promise<void> {
	const config = await client.request(APP_SERVER_METHODS['config/read'], {});
	await client.request(APP_SERVER_METHODS['provider/configure'], {
		commandId: 'generated-files-provider', expectedRevision: config.revision,
		config: {
			connection: model.provider, provider: model.provider, baseUrl: `http://127.0.0.1:${port}/v1`,
			custom: { name: 'Isolated artifact model', protocol: 'chatCompletions', order: 0, contextWindow: 272_000 },
			modelContext: { [model.model]: { contextWindow: 272_000 } }
		},
	});
	await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: model.provider, apiKey: 'isolated-artifact-fixture-key' });
	const configured = await client.request(APP_SERVER_METHODS['config/read'], {});
	await client.request(APP_SERVER_METHODS['config/update'], { commandId: 'generated-files-default', expectedRevision: configured.revision, model });
	await enableFixtureModel(workbench, model, 'en');
}

async function chooseFixtureModel(page: Page, chat: ReturnType<Page['locator']>, modelId: string): Promise<void> {
	await chat.locator('.ash-chat-input-model-action').press('ArrowDown');
	const picker = page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
	await expect(picker).toBeVisible();
	const modelButton = picker.locator('.ash-chat-slider-model-button');
	if (await modelButton.count()) {
		if (await modelButton.getAttribute('aria-expanded') !== 'true') await modelButton.press('Enter');
		await picker.getByRole('menuitemradio', { name: modelId, exact: true }).press('Enter');
	} else {
		const automatic = picker.getByRole('switch', { name: 'Auto', exact: true });
		if (await automatic.count() && await automatic.isChecked()) await automatic.press('Space');
		const search = picker.getByRole('combobox');
		await search.fill(modelId);
		await picker.getByRole('menuitemradio', { name: modelId, exact: true }).press('Enter');
	}
}

test('A Docs card opens a blank document and both turns update the bound document', { tag: ['@electron-app-server', '@browser-app-server'] }, async ({ target, application, workbench, webAppServer, testWorkspace }) => {
	test.setTimeout(120_000);
	const original = '# Bound document\n\nOriginal content';
	const edited = original + '\n\nUser edit';
	const updated = edited + '\n\nFollow-up content';
	const model = { provider: 'custom-artifacts-fixture', model: 'gpt-6-luna' };
	const observations: string[] = [];
	const toolScopes: string[][] = [];
	const modelServer = createServer(async (request, response) => {
		if (request.method === 'GET') {
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end(JSON.stringify({ data: [{ id: model.model }] }));
			return;
		}
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		const { messages, tools } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
			tools?: Array<{ function?: { name: string; }; }>;
			messages: Array<{ role: string; tool_call_id?: string; content: string | Array<{ text?: string; }>; }>;
		};
		toolScopes.push((tools ?? []).flatMap(tool => tool.function?.name ?? []).sort());
		const followUp = messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes('Append a follow-up'));
		const turn = followUp ? 'follow-up' : 'first';
		const toolResult = (id: string) => {
			const content = messages.find(message => message.role === 'tool' && message.tool_call_id === id)?.content;
			return typeof content === 'string' ? content : content?.map(part => part.text ?? '').join('\n');
		};
		const read = toolResult(`read-${turn}`);
		const write = toolResult(`write-${turn}`);
		let delta: object;
		let finish: string;
		const revision = read && /"revision"\s*:\s*"([a-f0-9]{64})"/u.exec(read)?.[1];
		if (!write && (!read || revision)) {
			const name = revision ? 'edit_bound_document' : 'read_bound_artifact';
			if (revision && read) observations.push(read);
			delta = {
				tool_calls: [{
					index: 0, id: `${revision ? 'write' : 'read'}-${turn}`, type: 'function', function: {
						name, arguments: JSON.stringify(revision ? { revision, edits: [{ type: 'append', text: followUp ? updated.slice(edited.length) : original }] } : {}),
					}
				}]
			};
			finish = 'tool_calls';
		} else {
			delta = { content: write && /"saved"\s*:\s*true/u.test(write) ? 'Updated the document.' : write ?? read };
			finish = 'stop';
		}
		response.writeHead(200, { 'content-type': 'text/event-stream' });
		const chunk = (delta: object, finish: string | null) => `data: ${JSON.stringify({
			id: 'bound-artifact', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }],
		})}\n\n`;
		response.end(chunk(delta, null) + chunk({}, finish) + 'data: [DONE]\n\n');
	});
	await new Promise<void>(resolve => modelServer.listen(0, '127.0.0.1', resolve));
	const address = modelServer.address();
	if (!address || typeof address === 'string') throw new Error('Artifact model fixture has no port');
	let connection: Awaited<ReturnType<typeof connectProfile>> | undefined;
	try {
		connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page);
		await configureFixtureModel(connection.client, workbench, model, address.port);
		let agentsWorkbench = workbench;
		if (target.kind === 'browser') {
			const page = await workbench.page.context().newPage();
			await page.goto(workbench.page.url(), { waitUntil: 'domcontentloaded' });
			agentsWorkbench = new Workbench(page);
			await agentsWorkbench.waitForReady();
		}
		const page = await agentsWorkbench.openAgentsWindow(target.kind);
		const quick = new QuickAccess(page);
		await quick.runCommand('sessions.docs.chooseEditor');
		await quick.select('Markdown source');
		const showArtifacts = () => page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
		await showArtifacts();
		await page.locator('.ash-new-artifact').getByRole('button', { name: 'Docs', exact: true }).press('Enter');
		const chat = () => page.locator('[data-part="sessions"] :is(.chat-composer, .native-chat-composer):visible');
		const document = () => new Editor(page.locator('.ash-docs-workspace[data-docs-format="markdown"]:visible'));
		await document().waitForEditorContents(text => text === '');
		await new Editor(chat()).waitForEditorFocus();
		await chooseFixtureModel(page, chat(), model.model);
		const send = async (message: string) => {
			const editor = new Editor(chat());
			await editor.waitForEditorFocus();
			await editor.waitForTypeInEditor(message);
			await page.keyboard.press('Enter');
		};
		await send('Write a short document about preserving edits.');
		await document().waitForEditorContents(text => text === original);
		expect(observations[0]).toContain('"content":""');
		await document().waitForEditorFocus();
		await page.keyboard.press('ControlOrMeta+End');
		await page.keyboard.insertText('\n\nUser edit');
		await document().waitForEditorContents(text => text === edited);
		await showArtifacts();
		const card = page.locator('[data-artifact-id]').filter({ hasText: 'Untitled Docs' });
		await expect(card).toHaveCount(1);
		const id = await card.getAttribute('data-artifact-id');
		await page.locator('.ash-new-artifact').getByRole('button', { name: 'Sheet', exact: true }).press('Enter');
		await expect(page.locator('.ash-artifact-table-editor:visible')).toBeVisible();
		await showArtifacts();
		await card.press('Enter');
		await document().waitForEditorContents(text => text === edited);
		await expect(page.locator('[data-part="sessions"]').getByText('Write a short document about preserving edits.', { exact: true }).first()).toBeVisible();
		await new Editor(chat()).waitForEditorFocus();
		await send('Append a follow-up and preserve my edit.');
		await document().waitForEditorContents(text => text === updated);
		expect(observations.at(-1)).toContain('User edit');
		expect(toolScopes.length).toBeGreaterThan(1);
		for (const scope of toolScopes) expect(scope).toEqual(['edit_bound_document', 'read_bound_artifact']);
		await showArtifacts();
		await expect(card).toHaveAttribute('data-artifact-id', id!);
	} finally {
		try { await connection?.close(); }
		finally { await new Promise<void>(resolve => modelServer.close(() => resolve())); }
	}
});
