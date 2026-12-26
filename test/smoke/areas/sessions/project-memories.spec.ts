import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { realpath } from 'node:fs/promises';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { Editor } from '../../../automation/editor.js';
import { expect, test } from '../../../automation/test.js';
import { connectProfile } from './sessionProfileFixture.js';

test.use({ gitRepository: true, electronUserSettings: { 'workbench.locale': 'zh-CN' } });

test('views and saves only the selected Ash project memory', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }, testInfo) => {
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		const add = async (name: string, title: string) => {
			const projectId = randomUUID();
			await client.request(APP_SERVER_METHODS['project/create'], {
				commandId: randomUUID(), projectId, name, description: '', materials: [], scope: 'chat',
			});
			const scope = { type: 'chatProject', projectId } as const;
			const memoryId = randomUUID();
			await client.request(APP_SERVER_METHODS['memory/add'], {
				commandId: randomUUID(), memoryId, scope, title, body: '初始内容',
			});
			return { scope, memoryId };
		};
		const first = await add('项目记忆样本', '本项目记忆');
		const other = await add('另一个项目', '其他项目记忆');
		await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId: randomUUID(), name: '代码项目样本', description: '', materials: [], scope: 'code',
		});
		await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId: randomUUID(), name: '空记忆项目', description: '', materials: [], scope: 'chat',
		});
		const page = await workbench.openAgentsWindow(target.kind);
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const projects = page.locator('.ash-projects');
		const sidebar = page.locator('.ash-projects-view');
		const projectRow = (name: string) => sidebar.locator('[data-project-id]').filter({
			has: page.getByRole('button', { name, exact: true }),
		});
		const view = projects.getByRole('button', { name: '查看记忆', exact: true });
		const dialog = page.getByRole('dialog', { name: '项目记忆', exact: true });
		const content = new Editor(dialog);
		const save = dialog.getByRole('button', { name: '保存', exact: true });
		const memories = dialog.getByRole('combobox', { name: '已保存的记忆' });
		await sidebar.getByRole('button', { name: '空记忆项目', exact: true }).click();
		await view.press('Enter');
		await expect(content.input).toBeEditable();
		await expect(save).toBeDisabled();
		await content.waitForEditorFocus();
		await page.keyboard.insertText('新建的项目记忆');
		await save.click();
		await expect(view).toBeFocused();
		await view.press('Enter');
		await content.waitForEditorContents(text => text === '新建的项目记忆');
		await page.keyboard.press('Escape');
		await expect(view).toBeFocused();
		await page.locator('.ash-sessions-titlebar-center-left').getByRole('button', { name: '项目', exact: true }).click();
		const more = projectRow('项目记忆样本').getByRole('button', { name: '更多操作', exact: true });
		await more.press('Enter');
		await page.keyboard.press('e');
		const edit = page.getByRole('dialog', { name: '编辑', exact: true });
		const memoryEntry = edit.getByRole('button', { name: '项目记忆', exact: true });
		await memoryEntry.press('Enter');
		await expect(memories).toHaveText('本项目记忆');
		await content.waitForEditorContents(text => text === '初始内容');
		await page.keyboard.press('Escape');
		await expect(memoryEntry).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(projects).toHaveAccessibleName('项目');
		await expect(more).toBeFocused();
		await sidebar.getByRole('button', { name: '项目记忆样本', exact: true }).click();
		await view.press('Enter');
		await expect(memories).toHaveText('本项目记忆');
		await expect(dialog).not.toHaveAttribute('aria-modal', 'true');
		await content.waitForEditorContents(text => text === '初始内容');
		await expect(content.input).toHaveAccessibleName('内容');
		await expect(dialog.getByText('记忆已开启', { exact: true })).toBeVisible();
		await expect(save).toBeDisabled();
		await memories.press('Enter');
		await expect(dialog.getByRole('option')).toHaveText(['本项目记忆']);
		await page.keyboard.press('Escape');
		await page.screenshot({ path: testInfo.outputPath('project-memory-dialog.png') });
		await dialog.getByRole('textbox', { name: '标题', exact: true }).press('Tab');
		await expect(content.input).toBeFocused();
		await content.input.press('ControlOrMeta+a');
		await page.keyboard.insertText('取消后丢弃的内容');
		await expect(save).toBeEnabled();
		await content.input.press('Escape');
		await page.getByRole('button', { name: '放弃更改', exact: true }).click();
		await expect(view).toBeFocused();
		await view.press('Enter');
		await content.waitForEditorContents(text => text === '初始内容');
		await content.input.press('ControlOrMeta+a');
		await page.keyboard.insertText('更新的项目记忆\n保留换行');
		await save.click();
		await expect(view).toBeFocused();
		const read = (memory: typeof first) => client.request(APP_SERVER_METHODS['memory/read'], memory);
		expect((await read(first)).body).toBe('更新的项目记忆\n保留换行');
		expect((await read(other)).body).toBe('初始内容');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.getByRole('button', { name: '代码项目样本', exact: true }).press('Shift+F10');
		await expect(page.getByRole('menuitem', { name: '置顶', exact: true })).toBeVisible();
		await expect(page.getByRole('menuitem', { name: '项目记忆', exact: true })).toHaveCount(0);
	} finally {
		await connection.close();
	}
});

test('Code and Chat recall separate memories from the same project', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }) => {
	test.setTimeout(120_000);
	const note = '演示统一使用紫色样本。';
	const prompt = `长期约定：${note} 请简短确认。`;
	const chatNote = '聊天项目只使用金色样本。';
	const followUp = '按之前说的处理。';
	const provider = 'custom-memory-fixture';
	const model = { provider, model: 'memory-fixture' };
	let projectId: string;
	const server = createServer(async (request, response) => {
		if (request.method === 'GET') {
			response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: model.model }] }));
			return;
		}
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		const input = Buffer.concat(chunks).toString('utf8');
		const hasCode = input.includes(note);
		const hasChat = input.includes(chatNote);
		const reference = input.match(/memory:[A-Za-z0-9_-]+/u)?.[0];
		const content = hasCode && hasChat ? '记忆范围混合。' : reference && (hasCode || hasChat)
			? `${hasCode ? '会使用紫色样本。' : '会使用金色样本。'} ${reference}` : '已收到。';
		const chunk = (delta: object, finish_reason: 'stop' | 'tool_calls' | null) => `data: ${JSON.stringify({ id: 'memory-fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
		response.writeHead(200, { 'content-type': 'text/event-stream' });
		const requestBody = JSON.parse(input) as {
			messages: { role: string; content?: unknown; tool_call_id?: string; }[];
			tools?: { function?: { name?: string; }; }[];
		};
		if (requestBody.messages.some(message => message.role === 'user' && JSON.stringify(message.content)?.includes(prompt))) {
			const toolNames = requestBody.tools?.map(tool => tool.function?.name);
			const callTool = (id: string, name: string, args: object) => {
				response.end(chunk({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, null)
					+ chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
			};
			if (toolNames?.includes('memories-scopes') && !requestBody.messages.some(message => message.tool_call_id === 'fixture-scopes')) {
				callTool('fixture-scopes', 'memories-scopes', {});
				return;
			}
			if (toolNames?.includes('memories-save') && !requestBody.messages.some(message => message.tool_call_id === 'fixture-save')) {
				callTool('fixture-save', 'memories-save', { scope: `project:${projectId}`, title: '演示样本', body: note, expected_revision: 0 });
				return;
			}
		}
		response.end(chunk({ content }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	let connection: Awaited<ReturnType<typeof connectProfile>> | undefined;
	try {
		const directory = await realpath(testWorkspace.directory);
		connection = await connectProfile(application, undefined, directory, workbench.page);
		const { client } = connection;
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Missing fixture port');
		const initialConfig = await client.request(APP_SERVER_METHODS['config/read'], {});
		await client.request(APP_SERVER_METHODS['provider/configure'], {
			commandId: randomUUID(), expectedRevision: initialConfig.revision,
			config: {
				connection: provider, provider, baseUrl: `http://127.0.0.1:${address.port}/v1`,
				custom: { name: 'Project memory fixture', protocol: 'chatCompletions', order: 0, contextWindow: 272_000 },
				modelContext: { [model.model]: { contextWindow: 272_000 } },
			},
		});
		await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: provider, apiKey: 'synthetic-fixture-key' });
		const config = await client.request(APP_SERVER_METHODS['config/read'], {});
		await client.request(APP_SERVER_METHODS['config/update'], { commandId: randomUUID(), expectedRevision: config.revision, model, features: { memories: true, chatMemories: true } });
		const createProject = async (name: string) => {
			const projectId = randomUUID();
			await client.request(APP_SERVER_METHODS['project/create'], {
				commandId: randomUUID(), projectId, name, description: '', scope: 'code', materials: [],
			});
			return projectId;
		};
		projectId = await createProject('Memory fixture');
		const scope = { type: 'project', projectId } as const;
		await client.request(APP_SERVER_METHODS['memory/policy/update'], {
			commandId: randomUUID(), scope, expectedRevision: 0, automaticRead: 'firstInvocation', modelWrite: 'enabled',
		});
		const create = async (title: string, branchName: string, project = projectId) => {
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: randomUUID(), access: 'workspace', title, agent: { type: 'default' },
				executionTarget: { type: 'local', root: directory }, branchName,
			});
			const threadId = session.threads[0]?.threadId;
			if (!threadId) throw new Error('Missing root thread');
			const { project: current } = await client.request(APP_SERVER_METHODS['project/read'], { projectId: project });
			await client.request(APP_SERVER_METHODS['project/session/link'], {
				commandId: randomUUID(), projectId: project, expectedRevision: current.revision, sessionId: session.sessionId,
			});
			return { sessionId: session.sessionId, threadId };
		};
		const first = await create('First worktree', 'ash/memory-first');
		const second = await create('Second worktree', 'ash/memory-second');
		const read = (identity: typeof first) => client.request(APP_SERVER_METHODS['session/thread/read'], identity);
		const turn = async (identity: typeof first, text: string) => {
			const { thread } = await read(identity);
			await client.request(APP_SERVER_METHODS['session/request'], {
				commandId: randomUUID(), sessionId: identity.sessionId,
				request: { type: 'startTurn', threadId: identity.threadId, expectedSequence: thread.sequence, input: [{ type: 'text', text }], toolMode: 'direct' },
			});
			await expect.poll(async () => (await read(identity)).thread.turns.at(-1)?.status).toBe('completed');
		};
		await turn(first, prompt);
		const saved = (await client.request(APP_SERVER_METHODS['memory/list'], { scope })).memories[0]!;
		expect(saved.title).toBe('演示样本');
		const record = await client.request(APP_SERVER_METHODS['memory/read'], { scope, memoryId: saved.memoryId });
		expect(record.source).toMatchObject({ model: { threadId: first.threadId } });
		expect(record.body).toBe(note);

		const page = await workbench.openAgentsWindow(target.kind, 'code');
		const select = (identity: typeof first) => page.locator(`[data-item="session:${identity.sessionId}"] .ash-sessions-list-item`).click();
		const active = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat:visible');
		await select(first);
		const row = active.locator('.ash-chat-user-message').filter({ hasText: prompt });
		await expect(row).toBeVisible();
		const more = row.locator('[data-action-id="ash.toolbar.moreActions"] button');
		if (await more.count()) {
			await more.press('Enter');
			await expect(page.getByRole('menuitem', { name: '保存为项目记忆', exact: true })).toHaveCount(0);
			await page.keyboard.press('Escape');
		}
		const memories = page.locator('.ash-memories:visible');

		const firstDirectory = (await read(first)).directory;
		const secondDirectory = (await read(second)).directory;
		expect(firstDirectory?.type).toBe('local');
		expect(secondDirectory?.type).toBe('local');
		expect(secondDirectory).not.toEqual(firstDirectory);
		await select(second);
		await turn(second, followUp);
		await active.getByRole('button', { name: '打开记忆引用 1', exact: true }).press('Enter');
		await expect(memories.getByRole('textbox', { name: '记忆内容', exact: true })).toHaveValue(note);
		await memories.getByRole('button', { name: '打开来源聊天', exact: true }).press('Enter');
		await expect(active).toHaveAttribute('data-thread-id', first.threadId);

		const expectNoRecall = async (identity: typeof first) => {
			await turn(identity, followUp);
			const items = (await read(identity)).thread.turns.at(-1)?.items ?? [];
			expect(items.filter(item => item.type === 'agentMessage').map(item => item.text).join('')).toBe('已收到。');
		};
		const outside = await create('Outside project', 'ash/memory-outside', await createProject('Other project'));
		await expectNoRecall(outside);

		const createChat = async (title: string) => {
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: randomUUID(), access: 'profile', title, agent: { type: 'default' }, executionTarget: null,
			});
			const threadId = session.threads[0]?.threadId;
			if (!threadId) throw new Error('Missing Chat thread');
			const { project } = await client.request(APP_SERVER_METHODS['project/read'], { projectId });
			await client.request(APP_SERVER_METHODS['project/session/link'], {
				commandId: randomUUID(), projectId, expectedRevision: project.revision, sessionId: session.sessionId,
			});
			return { sessionId: session.sessionId, threadId };
		};
		const chat = await createChat('Chat Memory fixture');
		await expectNoRecall(chat);
		const chatScope = { type: 'chatProject', projectId } as const;
		const chatScopes = await client.request(APP_SERVER_METHODS['memory/scopes'], { threadId: chat.threadId });
		expect(chatScopes.scopes.map(entry => entry.policy.scope)).toEqual([chatScope]);

		const chatMemoryId = randomUUID();
		await client.request(APP_SERVER_METHODS['memory/add'], {
			commandId: chatMemoryId, memoryId: chatMemoryId, scope: chatScope, title: '聊天项目样本', body: chatNote,
		});
		await client.request(APP_SERVER_METHODS['memory/policy/update'], {
			commandId: randomUUID(), scope: chatScope, expectedRevision: 0, automaticRead: 'firstInvocation', modelWrite: 'disabled',
		});
		const nextChat = await createChat('Another Chat in the project');
		await turn(nextChat, followUp);
		const items = (await read(nextChat)).thread.turns.at(-1)?.items ?? [];
		expect(items.filter(item => item.type === 'agentMessage').map(item => item.text).join('')).toMatch(/^会使用金色样本。 memory:/u);

		await client.request(APP_SERVER_METHODS['memory/delete'], {
			commandId: randomUUID(), scope, memoryId: saved.memoryId, expectedRevision: saved.revision,
		});
		await expectNoRecall(await create('After deletion', 'ash/memory-deleted'));
		const chatMemories = await client.request(APP_SERVER_METHODS['memory/list'], { scope: chatScope });
		expect(chatMemories.memories.map(memory => memory.title)).toEqual(['聊天项目样本']);
		const ide = await connectProfile(application, undefined, directory, workbench.page, { directoryGrantsHost: true });
		try {
			await expect(ide.client.request(APP_SERVER_METHODS['memory/list'], { scope: chatScope })).rejects.toMatchObject({ code: -32073 });
		} finally {
			await ide.close();
		}

	} finally {
		try { await connection?.close(); }
		finally {
			server.closeAllConnections();
			await new Promise<void>(resolve => server.close(() => resolve()));
		}
	}
});
