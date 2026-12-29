import { chooseFixtureModel } from './chatModelPicker.js';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { Workbench } from '../../../automation/workbench.js';
import { connectProfile } from './sessionProfileFixture.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';

async function configureFixtureModel(client: Awaited<ReturnType<typeof connectProfile>>['client'], model: { provider: string; model: string; }, port: number): Promise<void> {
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
}

test('Docs waits through clarification, opens saved content and preserves edits on follow-up', { tag: ['@electron-app-server', '@browser-app-server'] }, async ({ target, application, workbench, webAppServer, testWorkspace }, testInfo) => {
	test.setTimeout(120_000);
	const original = 'Bound document\n\nOriginal content';
	const edited = original + '\n\nUser edit';
	const updated = edited + '\n\nFollow-up content';
	const model = { provider: 'custom-artifacts-fixture', model: 'gpt-6-luna' };
	const observations: string[] = [];
	let firstRequest: string | undefined;
	let sourceOutput = '';
	const releaseBackground = Promise.withResolvers<void>();
	// Keep the turn live until the card has displayed its active title.
	const releaseFollowUp = Promise.withResolvers<void>();
	const titleRequests: string[] = [];
	let backgroundRequested = false;
	let backgroundSaved = '';
	const toolScopes: string[][] = [];
	const modelServer = createServer(async (request, response) => {
		if (request.method === 'GET') {
			response.writeHead(200, { 'content-type': 'application/json' });
			response.end(JSON.stringify({ data: [{ id: model.model }] }));
			return;
		}
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		const { messages, tools, model: requestedModel, stream } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
			model: string;
			stream?: boolean;
			tools?: Array<{ function?: { name: string; }; }>;
			messages: Array<{ role: string; tool_call_id?: string; content: string | Array<{ text?: string; }>; }>;
		};
		const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({
			id: 'bound-artifact', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }],
		})}\n\n`;
		if (!tools?.length) {
			titleRequests.push(requestedModel);
			const content = 'Preserving document edits\nPreserved document edits';
			if (stream) {
				response.writeHead(200, { 'content-type': 'text/event-stream' }).end(chunk({ content }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
			} else {
				response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
					id: 'title', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
				}));
			}
			return;
		}
		firstRequest ??= JSON.stringify(messages);
		toolScopes.push(tools.flatMap(tool => tool.function?.name ?? []).sort());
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
		if (messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes('Write a background document'))) {
			backgroundRequested = true;
			await releaseBackground.promise;
			const created = toolResult('create-background');
			const revision = created && /"revision"\s*:\s*"([a-f0-9]{64})"/u.exec(created)?.[1];
			const edit = toolResult('edit-background');
			const next = !created ? {
				id: 'create-background', name: 'create_artifact', args: { kind: 'docs', title: 'Background report', content: { type: 'document', text: original } },
			} : revision && !edit ? {
				id: 'edit-background', name: 'edit_bound_document', args: { revision, edits: [{ type: 'append', text: '\n\nBackground edit' }] },
			} : undefined;
			if (!next) backgroundSaved = edit ?? 'Missing creation revision';
			delta = next ? {
				tool_calls: [{
					index: 0, id: next.id, type: 'function', function: {
						name: next.name, arguments: JSON.stringify(next.args),
					}
				}]
			} : { content: 'Background document complete.' };
			finish = next ? 'tool_calls' : 'stop';
		} else if (messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes('Check the total'))) {
			const calls = [
				{ id: 'check-doc', name: 'read_bound_artifact', args: {} },
				{
					id: 'calculate', name: 'shell-command', args: {
						program: process.execPath, working_directory: '.',
						arguments: ['-e', "require('node:fs').writeFileSync('total.txt', String(6 * 7), {flag:'wx'})"],
					}
				},
				{ id: 'inspect-total', name: 'read_file', args: { path: 'total.txt', offset: null, limit: null } },
			];
			const next = calls.find(call => toolResult(call.id) === undefined);
			sourceOutput = toolResult('inspect-total') ?? toolResult('calculate') ?? '';
			delta = next ? {
				tool_calls: [{
					index: 0, id: next.id, type: 'function', function: {
						name: next.name, arguments: JSON.stringify(next.args),
					}
				}]
			} : { content: 'Calculation complete.' };
			finish = next ? 'tool_calls' : 'stop';
		} else if (!messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes('Write a short document')) && !followUp) {
			delta = { content: 'What should the document cover?' };
			finish = 'stop';
		} else if (!followUp && !write) {
			delta = {
				tool_calls: [{
					index: 0, id: 'write-first', type: 'function', function: {
						name: 'create_artifact', arguments: JSON.stringify({ kind: 'docs', title: 'Preserving edits', content: { type: 'document', text: original } }),
					}
				}]
			};
			finish = 'tool_calls';
		} else if (!write && (!read || revision)) {
			const name = revision ? 'edit_bound_document' : 'read_bound_artifact';
			if (revision && read) observations.push(read);
			delta = {
				tool_calls: [{
					index: 0, id: `${revision ? 'write' : 'read'}-${turn}`, type: 'function', function: {
						name, arguments: JSON.stringify(revision ? { revision, edits: [{ type: 'append', text: updated.slice(edited.length) }] } : {}),
					}
				}]
			};
			finish = 'tool_calls';
		} else {
			if (followUp) await releaseFollowUp.promise;
			delta = { content: write && /"saved"\s*:\s*true/u.test(write) ? 'Updated the document.' : write ?? read };
			finish = 'stop';
		}
		response.writeHead(200, { 'content-type': 'text/event-stream' });
		response.end(chunk(delta, null) + chunk({}, finish) + 'data: [DONE]\n\n');
	});
	await new Promise<void>(resolve => modelServer.listen(0, '127.0.0.1', resolve));
	const address = modelServer.address();
	if (!address || typeof address === 'string') throw new Error('Artifact model fixture has no port');
	let connection: Awaited<ReturnType<typeof connectProfile>> | undefined;
	try {
		// Reproduce a development profile whose managed copies live inside an unrelated checkout.
		if ('windows' in application) await application.evaluate(({ app }, directory) => app.setPath('documents', directory), testWorkspace.directory);
		const profile = webAppServer?.profileDirectory ?? ('evaluate' in application && await application.evaluate(() => process.env.ASH_HOME));
		if (!profile) throw new Error('Missing isolated test profile');
		await promisify(execFile)('git', ['init', '--quiet', '--initial-branch=unrelated-host', join(profile, 'worktrees')]);
		connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page);
		await configureFixtureModel(connection.client, model, address.port);
		const setActivityTitleMode = async (mode: 'current' | 'off') => {
			const path = join(profile, 'config.toml');
			const config = await readFile(path, 'utf8');
			const section = `[agent.activity_title]\nmode = "${mode}"`;
			await writeFile(path, config.includes('[agent.activity_title]')
				? config.replace(/^\[agent\.activity_title\]\r?\nmode = .*$/m, section)
				: `${config}\n${section}\n`);
		};
		let agentsWorkbench = workbench;
		if (target.kind === 'browser') {
			const page = await workbench.page.context().newPage();
			await page.goto(workbench.page.url(), { waitUntil: 'domcontentloaded' });
			agentsWorkbench = new Workbench(page);
			await agentsWorkbench.waitForReady();
		}
		const page = await agentsWorkbench.openAgentsWindow(target.kind);
		const showArtifacts = () => page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
		await showArtifacts();
		await page.locator('.ash-new-artifact').getByRole('button', { name: 'Docs', exact: true }).press('Enter');
		const chat = () => page.locator('[data-part="sessions"] :is(.chat-composer, .native-chat-composer):visible');
		const paragraphs = page.locator('.ash-docs-workspace[data-docs-format="docx"]:visible .stanza-arkdown-prose');
		const verifyDocument = (text: string) => expect(paragraphs).toHaveText(text.replace(/\n/g, ''));
		await expect(paragraphs).toHaveCount(0);
		await new Editor(chat()).waitForEditorFocus();
		await chooseFixtureModel(page, chat(), model.model);
		const send = async (message: string) => {
			const editor = new Editor(chat());
			await editor.waitForEditorFocus();
			await editor.waitForTypeInEditor(message);
			await page.keyboard.press('Enter');
		};
		await send('Create this document');
		await expect(page.getByText('What should the document cover?', { exact: true }).first()).toBeVisible();
		expect(firstRequest).toContain('ash.artifactRequest.docs');
		expect(firstRequest).toContain('<is_git_repo>false</is_git_repo>');
		expect(firstRequest).not.toContain('unrelated-host');
		await expect(paragraphs).toHaveCount(0);
		await send('Write a short document about preserving edits.');
		await verifyDocument(original);
		expect(observations).toHaveLength(0);
		const group = page.locator('.ash-chat-tool-group').first();
		await expect(group.locator('button.ash-chat-created-artifact')).toHaveText('Preserving editsDocs');
		const activeTab = page.locator('[data-part="titlebar"]').getByRole('tab', { selected: true });
		await expect(activeTab).toHaveText('Preserving edits');
		const heading = group.locator(':scope > details > summary');
		await expect(heading).toHaveText('Created an artifact');
		await heading.click();
		await expect(group.locator('.ash-chat-tool-rows > [data-tool-call-id]')).toHaveCount(1);
		await group.locator('.ash-chat-tool-invocation > summary').click();
		await expect(group.locator('.ash-chat-tool-fields')).toContainText('Original content');
		const response = group.locator('[data-tool-section="result"]');
		await expect(response.locator('.ash-chat-tool-result')).toContainText('Preserving edits');
		await response.locator('.ash-chat-tool-raw > summary').click();
		await expect(response.locator('.ash-chat-tool-raw pre')).toContainText('revision');
		await group.locator('.ash-chat-tool-invocation > summary').click();
		await heading.click();
		await expect(group.locator('button.ash-chat-created-artifact')).toBeVisible();
		await paragraphs.last().click();
		await page.keyboard.press('End');
		await page.keyboard.press('Enter');
		await page.keyboard.press('Enter');
		await page.keyboard.insertText('User edit');
		await verifyDocument(edited);
		await showArtifacts();
		const card = page.locator('[data-artifact-id]').filter({ hasText: 'Preserving edits' });
		await expect(card).toHaveCount(1);
		const id = await card.getAttribute('data-artifact-id');
		await page.locator('.ash-new-artifact').getByRole('button', { name: 'Sheets', exact: true }).press('Enter');
		await expect(page.locator('.ash-sheets-editor:visible')).toHaveCount(0);
		await showArtifacts();
		await card.press('Enter');
		await verifyDocument(edited);
		await expect(activeTab).toHaveText('Preserving edits');
		await showArtifacts();
		await card.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Pin to sidebar', exact: true }).click();
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Preserving edits', exact: true }).click();
		await verifyDocument(edited);
		await expect(activeTab).toHaveText('Preserving edits');
		await expect(page.locator('[data-part="sessions"]').getByText('Write a short document about preserving edits.', { exact: true }).filter({ visible: true }).first()).toBeVisible();
		await new Editor(chat()).waitForEditorFocus();
		expect(titleRequests).toEqual([]);
		await setActivityTitleMode('current');
		await send('Append a follow-up and preserve my edit.');
		await verifyDocument(updated);
		const followUpHeading = page.locator('.ash-chat-tool-group').last().locator(':scope > details > summary');
		await expect(followUpHeading).toHaveText('Preserving document edits');
		await followUpHeading.click();
		releaseFollowUp.resolve();
		await expect(followUpHeading).toHaveText('Preserved document edits');
		expect(titleRequests).toEqual([model.model]);
		await expect(page.locator('.ash-chat-tool-group').last().locator('.ash-chat-tool-invocation')).toHaveCount(2);
		const sidePanel = page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Toggle Side Panel', exact: true });
		await sidePanel.click();
		await expect(paragraphs).toHaveCount(0);
		const open = group.locator('button.ash-chat-created-artifact');
		const toolbar = group.getByRole('toolbar', { name: 'Preserving edits', exact: true });
		const share = toolbar.getByRole('button', { name: 'Share', exact: true });
		await expect(toolbar).toHaveCSS('opacity', '0');
		await open.hover();
		await expect(toolbar).toHaveCSS('opacity', '1');
		await share.hover();
		await expect(page.getByRole('tooltip')).toHaveText('Share');
		await group.screenshot({ path: testInfo.outputPath('artifact-card-share.png') });
		await share.click();
		const dialog = page.getByRole('dialog', { name: 'Share', exact: true });
		await expect(dialog).toContainText('Preserving edits');
		await expect(dialog).toContainText('No public link yet');
		await expect(paragraphs).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(share).toBeFocused();
		await heading.hover();
		await open.press('Tab');
		await expect(share).toBeFocused();
		await expect(toolbar).toHaveCSS('opacity', '1');
		await page.keyboard.press('Enter');
		await expect(dialog).toContainText('Preserving edits');
		await page.keyboard.press('Escape');
		await open.click();
		await verifyDocument(updated);
		await expect(activeTab).toHaveText('Preserving edits');
		await expect(activeTab).toHaveAccessibleName('Preserving edits');
		expect(observations.at(-1)).toContain('User edit');
		expect(toolScopes.length).toBeGreaterThan(1);
		const scoped = ['edit_bound_document', 'read_bound_artifact', 'glob', 'grep', 'read_file', 'shell-command'];
		expect(toolScopes[0]).toEqual(['create_artifact', ...scoped].sort());
		expect(toolScopes.at(-1)).toEqual(scoped.sort());
		await setActivityTitleMode('off');
		await new Editor(chat()).waitForEditorFocus();
		await send('Check the total in total.txt.');
		const approve = page.getByRole('button', { name: 'Approve once', exact: true });
		const finished = page.getByText('Calculation complete.', { exact: true }).first();
		await expect(approve.or(finished).first()).toBeVisible({ timeout: 20_000 });
		if (await approve.isVisible()) await approve.click();
		await expect(finished).toBeVisible({ timeout: 20_000 });
		expect(sourceOutput).toContain('42');
		await expect(page.locator('.ash-chat-transcript-working:visible')).toHaveCount(0);
		const composer = new Editor(chat());
		const draft = 'Keep this draft while reviewing the document.';
		await composer.waitForEditorFocus();
		await composer.waitForTypeInEditor(draft);
		const bounds = await sidePanel.boundingBox();
		await sidePanel.click();
		await expect(paragraphs).toHaveCount(0);
		await expect(sidePanel).toHaveAttribute('aria-pressed', 'false');
		await expect.poll(() => sidePanel.boundingBox()).toEqual(bounds);
		await page.screenshot({ path: testInfo.outputPath('artifact-chat-collapsed.png') });
		await sidePanel.click();
		await verifyDocument(updated);
		await composer.waitForEditorContents(contents => contents.includes(draft));
		await sidePanel.click();
		await expect(paragraphs).toHaveCount(0);
		const mixed = page.locator('.ash-chat-tool-group').last();
		const summary = mixed.locator(':scope > details > summary');
		await expect(summary).toHaveText('Read an artifact, ran a command, and read a file');
		expect(titleRequests).toEqual([model.model]);
		await expect(mixed.locator(':scope > details')).not.toHaveAttribute('open', '');
		await summary.click();
		await expect(mixed.locator('.ash-chat-tool-invocation')).toHaveCount(3);
		await expect(mixed.getByRole('link', { name: 'total.txt' })).toBeVisible();
		await mixed.screenshot({ path: testInfo.outputPath('tool-summary.png') });
		await mixed.locator('.ash-chat-tool-invocation > summary').first().click();
		await expect(mixed.locator('.ash-chat-tool-fields').first()).toHaveText('Actionread');
		await expect(mixed.locator('.ash-chat-tool-result').first()).toContainText('User edit');
		const headings = mixed.locator('.ash-chat-tool-invocation').first().locator('details > summary:visible');
		await expect(headings).toContainText(['Request', 'View original', 'Response', 'View original', 'Technical details']);
		expect(await headings.evaluateAll(rows => rows.every(row => getComputedStyle(row).listStyleType === 'none'))).toBe(true);
		await showArtifacts();
		await expect(card).toHaveAttribute('data-artifact-id', id!);

		// The creating turn can finish its versioned edit without taking focus from another chat.
		await page.locator('.ash-new-artifact').getByRole('button', { name: 'Docs', exact: true }).press('Enter');
		await new Editor(chat()).waitForEditorFocus();
		await chooseFixtureModel(page, chat(), model.model);
		await send('Write a background document.');
		await expect.poll(() => backgroundRequested).toBe(true);
		await showArtifacts();
		await page.locator('.ash-new-artifact').getByRole('button', { name: 'Sheets', exact: true }).press('Enter');
		await expect(chat().locator('.ash-chat-input-artifact-pill')).toHaveAttribute('data-artifact-kind', 'sheet');
		releaseBackground.resolve();
		await expect.poll(() => backgroundSaved, { timeout: 20_000 }).toMatch(/"saved"\s*:\s*true/u);
		await expect(chat().locator('.ash-chat-input-artifact-pill')).toHaveAttribute('data-artifact-kind', 'sheet');
		await expect(paragraphs).toHaveCount(0);
		await showArtifacts();
		await page.locator('[data-artifact-id]').filter({ hasText: 'Background report' }).press('Enter');
		await verifyDocument(original + '\n\nBackground edit');
		const phase = page.locator('.ash-chat-tool-group').last();
		await expect(phase.locator(':scope > details > summary')).toHaveText('Created an artifact');
		await phase.locator(':scope > details > summary').click();
		await expect(phase.locator('.ash-chat-tool-invocation')).toHaveCount(2);
		await phase.screenshot({ path: testInfo.outputPath('execution-card.png') });
	} finally {
		releaseFollowUp.resolve();
		releaseBackground.resolve();
		try { await connection?.close(); }
		finally { await new Promise<void>(resolve => modelServer.close(() => resolve())); }
	}
});
