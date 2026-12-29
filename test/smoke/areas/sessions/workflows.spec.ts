import { pathToFileURL } from 'node:url';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { Editor } from '../../../automation/editor.js';
import { ashFixtureModel, configureAshModel, createAshModelServer } from './ashModelFixture.js';
import { chooseFixtureModel } from './chatModelPicker.js';
import { customizeSidebar, openRecentChat } from '../../../automation/sidebar.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { expect, test } from '../../../automation/test.js';
import { connectProfile } from './sessionProfileFixture.js';

test('Workflow keeps the main conversation and linked work across reopen', { tag: ['@electron-app-server'] }, async ({ application, target, testWorkspace, workbench }, testInfo) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const requests: string[] = [];
	let proposed = false;
	let handback: string | undefined;
	let teamHandback: string | undefined;
	await using catalog = createAshModelServer(requests, body => {
		const { messages } = JSON.parse(body) as { messages: { role: string; content: unknown; tool_call_id?: string; }[]; };
		const content = (value: unknown) => typeof value === 'string' ? value : Array.isArray(value) ? value.map(part => part?.text ?? '').join('\n') : JSON.stringify(value) ?? '';
		const current = messages.findLastIndex(message => message.role === 'user' && /Run a scoped subagent check|Review installer changes together/u.test(content(message.content)));
		if (current >= 0 && !messages.slice(current + 1).some(message => message.role === 'assistant' && content(message.content).includes('Answer from Ash'))) {
			const run = /Team task \(team_run_id: ([^)]+)\)/u.exec(content(messages[current].content))?.[1];
			const result = (name: string) => messages.slice(current + 1).find(message => message.role === 'tool' && message.tool_call_id?.startsWith('fixture-' + name + '-'));
			const spawn = result('spawn_agent');
			if (!spawn) return {
				name: 'spawn_agent', args: {
					agent: { type: 'default' }, member_id: run ? 'qa' : null, team_run_id: run ?? null, task: 'Check one packaging detail', context: null, name: 'Inspector',
				}
			};
			const delegation = /"delegation_id"\s*:\s*"([^"]+)"/u.exec(content(spawn.content))?.[1];
			const joined = result('wait_agent');
			if (delegation && !joined) return { name: 'wait_agent', args: { delegation_id: delegation, delegation_ids: null, policy: 'all', quorum: null, timeout_ms: 30000 } };
			if (run) teamHandback = content((joined ?? spawn).content);
			else handback = content((joined ?? spawn).content);
			return;
		}
		if (proposed || !body.includes('Suggest a packaging task')) return;
		proposed = true;
		return { name: 'propose_workflow_task', args: { route: 'session', objective: 'Audit installer notes' } };
	});
	const body: Buffer[] = [];
	catalog.on('request', request => {
		if (request.method === 'POST') request.on('data', chunk => body.push(Buffer.from(chunk)));
	});
	await configureAshModel(catalog, application, workbench, testWorkspace.directory);
	const connection = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const { client } = connection;
		await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: 'create-docs', projectId: 'docs', name: 'Release notes', description: '', materials: [], scope: 'chat',
		});
		await client.request(APP_SERVER_METHODS['symphony/project/create'], {
			commandId: 'create-ash', projectId: 'ash', name: 'Desktop release', sourceFolders: [pathToFileURL(testWorkspace.directory).href],
		});
		const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: 'check', title: 'Check packaging', access: 'workspace', agent: { type: 'default' }, executionTarget: { type: 'local', root: testWorkspace.directory },
		});
		const { session: chat } = await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: 'review', title: 'Review the release notes', access: 'profile', executionTarget: null, agent: { type: 'default' },
		});
		const issue = await client.request(APP_SERVER_METHODS['symphony/submit'], {
			commandId: 'export', projectId: 'ash', directory: testWorkspace.directory, title: 'Check export', prompt: 'Review the export', mode: 'backlog',
		});
		expect(issue.sessionId).toBeFalsy();
		const main = await client.request(APP_SERVER_METHODS['workflow/write'], {
			commandId: 'create-release', workflowId: 'release', expectedRevision: 0,
			definition: {
				name: 'Deliver this release', goal: 'Prepare the desktop release and review its documentation.',
				projectIds: ['docs', 'ash'], targets: [],
			},
		});
		let page = await workbench.openAgentsWindow(target.kind, 'chat');
		const quick = new QuickAccess(page);
		const dialog = await customizeSidebar(page);
		for (const mode of ['Chat', 'Code']) {
			await dialog.getByRole('button', { name: mode, exact: true }).click();
			await expect(dialog.getByRole('button', { name: mode === 'Chat' ? 'Artifacts' : 'Discussions', exact: true })).toBeVisible();
			await expect(dialog.getByRole('button', { name: /Workflows|Symphony/ })).toHaveCount(0);
		}
		await page.keyboard.press('Escape');
		await openRecentChat(page, main.sessionId);
		const overview = () => page.locator('.ash-workflow-overview');
		await expect(overview().getByRole('heading', { name: 'Deliver this release' })).toBeVisible();
		await overview().getByRole('button', { name: 'Link tasks' }).click();
		await quick.select('Review the release notes');
		await quick.select('Check packaging');
		await quick.select('Check export');
		await quick.input.press('Enter');
		await expect(overview().locator('.ash-workflow-task')).toHaveCount(3);
		const list = async () => (await client.request(APP_SERVER_METHODS['workflow/list'], {})).workflows;
		const records = await list();
		expect(records).toHaveLength(1);
		expect([...records[0].definition.projectIds].sort()).toEqual(['ash', 'docs']);
		expect(records[0].definition.targets).toContainEqual({ type: 'issue', jobId: issue.id, projectId: 'ash' });
		expect(records[0].sessionId).not.toBe(session.sessionId);
		const reopen = async () => {
			await openRecentChat(page, main.sessionId);
			await expect(overview().locator('.ash-workflow-task')).toHaveCount(3);
		};
		const widget = page.locator('.ash-native-chat-widget:visible');
		await chooseFixtureModel(page, widget, ashFixtureModel.model);
		const editor = new Editor(widget);
		await editor.input.focus();
		await editor.waitForTypeInEditor('What is waiting for review?');
		await editor.input.press('Enter');
		await expect(widget).toContainText('Answer from Ash');
		const sent = Buffer.concat(body).toString('utf8');
		for (const text of ['Prepare the desktop release', 'Review the release notes', 'Check packaging', 'Check export']) {
			expect(sent.includes(text), text).toBe(true);
		}
		expect(sent.includes('Review the export')).toBe(false);
		await editor.input.focus();
		await editor.waitForTypeInEditor('Run a scoped subagent check');
		await editor.input.press('Enter');
		await expect.poll(() => handback, { timeout: 30000 }).toContain('Answer from Ash');
		expect(await list()).toEqual(records);
		await page.screenshot({ path: testInfo.outputPath('workflow-overview.png') });
		await quick.runCommand('sessions.toggleWorkflowTasks');
		await expect(overview()).toBeHidden();
		await quick.runCommand('sessions.toggleWorkflowTasks');
		await expect(overview()).toBeVisible();
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'Release notes', exact: true }).click();
		await expect(page.locator('.ash-projects')).toHaveAccessibleName('Release notes');
		await expect(page.locator('.ash-projects').getByRole('button', { name: /^Workflows/ })).toHaveCount(0);
		await reopen();
		await expect(widget).toContainText('Answer from Ash');
		await overview().getByRole('button', { name: /^Review the release notes/ }).click();
		await expect(page.locator('.ash-native-chat-widget:visible .ash-chat')).toHaveAttribute('data-thread-id', chat.threads[0].threadId);
		await expect(overview()).toBeHidden();
		await reopen();
		await overview().getByRole('button', { name: /^Check packaging/ }).click();
		await expect(page.locator('.ash-sessions-chat-slot.active:visible .ash-chat')).toHaveAttribute('data-thread-id', session.threads[0].threadId);
		await expect(overview()).toBeHidden();
		await reopen();
		page = await workbench.reopenAgentsWindow(application, page);
		await reopen();
		await expect(page.locator('.ash-native-chat-widget:visible')).toContainText('Answer from Ash');
		expect(await list()).toEqual(records);
		await overview().getByRole('button', { name: /^Check export/ }).click();
		await expect(page.locator('.ash-symphony-details')).toContainText('Check export');
		await expect(page.locator('.ash-sessions-list[data-mode="code"]:visible')).toBeVisible();
		await expect(overview()).toBeHidden();
		await reopen();
		await overview().getByRole('button', { name: 'Unlink Check packaging' }).click();
		await expect(overview().locator('.ash-workflow-task')).toHaveCount(2);
		await overview().getByRole('button', { name: 'Unlink Review the release notes' }).click();
		await expect(overview().locator('.ash-workflow-task')).toHaveCount(1);
		expect((await list())[0].definition.targets).toEqual([{ type: 'issue', jobId: issue.id, projectId: 'ash' }]);
		const restored = page.locator('.ash-native-chat-widget:visible');
		const compose = new Editor(restored);
		await compose.input.focus();
		await compose.waitForTypeInEditor('Suggest a packaging task');
		await compose.input.press('Enter');
		await expect(overview().locator('.ash-workflow-proposal')).toContainText('Audit installer notes');
		await expect(restored).toContainText('Tasks awaiting confirmation');
		expect((await list())[0].definition.targets).toHaveLength(1);
		await overview().getByRole('button', { name: 'Review', exact: true }).click();
		const picker = new QuickAccess(page);
		await picker.select('New session');
		const objective = page.getByPlaceholder('Describe the deliverable and how to verify it');
		await expect(objective).toHaveValue('Audit installer notes');
		await objective.press('Enter');
		await picker.select('Release notes');
		await page.getByRole('dialog').getByRole('button', { name: 'Dispatch', exact: true }).click();
		await expect(overview().locator('.ash-workflow-task')).toHaveCount(2);
		await expect(overview().locator('.ash-workflow-proposal')).toHaveCount(0);
		const receipt = restored.locator('.ash-chat-workflow-notice');
		await expect(receipt).toContainText('Result received');
		await expect(receipt).toContainText('Answer from Ash');
		await page.screenshot({ path: testInfo.outputPath('workflow-dispatch.png') });
		await compose.input.focus();
		await compose.waitForTypeInEditor('Summarize the reported outcome');
		await compose.input.press('Enter');
		await expect.poll(() => Buffer.concat(body).toString('utf8').includes('taskReport')).toBe(true);
		await receipt.getByRole('button', { name: 'Open task' }).click();
		await expect(overview()).toBeHidden();
		const current = (await list())[0];
		const code = {
			workflowId: current.workflowId, commandId: 'workflow-code', expectedRevision: current.revision, objective: 'Read packaging rules',
			destination: { type: 'session', projectId: 'ash', root: testWorkspace.directory, team: null },
		} as const;
		const task = await client.request(APP_SERVER_METHODS['workflow/dispatch'], code);
		expect(await client.request(APP_SERVER_METHODS['workflow/dispatch'], code)).toEqual(task);
		if (task.type !== 'session') throw new Error('Expected a Code task');
		const bound = await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId: task.sessionId });
		expect(bound.session?.executionTarget).toEqual({ type: 'local', root: testWorkspace.directory });
		const board = {
			workflowId: current.workflowId, commandId: 'workflow-issue', expectedRevision: current.revision + 1, objective: 'Verify release build',
			destination: { type: 'issue', projectId: 'ash', directory: testWorkspace.directory, template: 'maintenance', mode: 'backlog' },
		} as const;
		const issueTask = await client.request(APP_SERVER_METHODS['workflow/dispatch'], board);
		expect(issueTask).toMatchObject({ type: 'issue', projectId: 'ash' });
		expect(await client.request(APP_SERVER_METHODS['workflow/dispatch'], board)).toEqual(issueTask);
		expect((await list())[0].definition.targets).toHaveLength(4);
		const workflowId = current.workflowId;
		const activity = () => client.request(APP_SERVER_METHODS['workflow/activity'], { workflowId });
		const original = (await activity()).reports.find(report => report.target.type === 'session' && report.target.sessionId !== task.sessionId);
		if (original?.target.type !== 'session') throw new Error('Expected the original report');
		const follow = {
			workflowId, commandId: 'workflow-append', expectedRevision: current.revision + 2, objective: 'Check the installer a second time',
			destination: { ...original.target, type: 'append' },
		} as const;
		expect(await client.request(APP_SERVER_METHODS['workflow/dispatch'], follow)).toEqual(original.target);
		expect(await client.request(APP_SERVER_METHODS['workflow/dispatch'], follow)).toEqual(original.target);
		await expect.poll(async () => (await activity()).reports.filter(report =>
			report.target.type === 'session' && report.target.sessionId === follow.destination.sessionId && report.turnId !== original.turnId)).toEqual([expect.objectContaining({ status: 'completed' })]);
		const teamId = 'release-team';
		const { team } = await client.request(APP_SERVER_METHODS['team/command'], {
			teamId, expectedRevision: 0, commandId: 'create-team', command: {
				type: 'create', name: 'Release team', description: 'Review together', coordinatorId: 'lead', members: [
					{ agentId: 'lead', name: 'Lead', responsibility: 'Coordinate', role: { type: 'default' } },
					{ agentId: 'qa', name: 'QA', responsibility: 'Test', role: { type: 'default' } },
				],
			},
		});
		const assignment = {
			workflowId, commandId: 'workflow-team', expectedRevision: current.revision + 2, objective: 'Review installer changes together',
			destination: { type: 'session', projectId: 'docs', root: null, team: { teamId, revision: team.revision } },
		} as const;
		const staffed = await client.request(APP_SERVER_METHODS['workflow/dispatch'], assignment);
		if (staffed.type !== 'session') throw new Error('Expected a team session');
		await client.request(APP_SERVER_METHODS['team/command'], {
			teamId, commandId: 'remove-qa', expectedRevision: team.revision, command: { type: 'removeMember', agentId: 'qa' },
		});
		expect(await client.request(APP_SERVER_METHODS['workflow/dispatch'], assignment)).toEqual(staffed);
		const { runs } = await client.request(APP_SERVER_METHODS['team/run/list'], { teamId });
		expect(runs).toHaveLength(1);
		expect(runs[0].members).toHaveLength(2);
		const { thread } = await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: staffed.sessionId, threadId: staffed.threadId });
		const profile = thread.turns[0].toolProfile;
		const allowed = profile?.allowedTools ?? profile?.toolNames;
		expect(allowed).toEqual(expect.arrayContaining(['spawn_agent', 'wait_agent']));
		for (const tool of ['read_file', 'shell-command', 'apply_patch', 'propose_workflow_task']) expect(allowed).not.toContain(tool);
		await expect.poll(() => teamHandback, { timeout: 30_000 }).toContain('Answer from Ash');
		await expect.poll(async () => (await activity()).reports.find(report => report.target.type === 'session'
			&& report.target.sessionId === staffed.sessionId)?.excerpt).toContain('Answer from Ash');
		expect(Buffer.concat(body).toString('utf8')).toContain('team_run_id: ' + runs[0].runId);
		expect((await list())[0].definition.targets).toHaveLength(5);
		const existing = await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId: session.sessionId });
		expect(existing.session?.threads[0].threadId).toBe(session.threads[0].threadId);
	} finally {
		await connection.close();
	}
});

for (const scenario of ['chat', 'project chat', 'code'] as const) {
	const mode = scenario === 'code' ? 'code' : 'chat';
	test(`Ordinary requests in ${scenario} delegate only when needed and return results in the same conversation`, { tag: '@electron-app-server' }, async ({ application, target, testWorkspace, workbench }) => {
		if (!('windows' in application)) throw new Error('Expected Electron');
		const objective = 'Compare the installer logs and verify the regression';
		let dispatched = false;
		let second = false;
		let receipt = '';
		let offered: string[] = [];
		let worker: string[] | undefined;
		let followUp = false;
		await using model = createAshModelServer([], body => {
			const { messages, tools } = JSON.parse(body) as {
				messages: { role: string; content: unknown; tool_call_id?: string; }[];
				tools?: { function?: { name: string; }; }[];
			};
			const userMessages = JSON.stringify(messages.filter(message => message.role === 'user').map(message => message.content));
			const names = tools?.flatMap(tool => tool.function?.name ?? []) ?? [];
			if (userMessages.includes(objective) && !userMessages.includes('Investigate the packaging regression')) worker = names;
			if (userMessages.includes('What did the comparison show')) followUp = body.includes('taskReport');
			const result = messages.find(message => message.tool_call_id?.startsWith('fixture-start_background_task-'));
			if (result) receipt = String(result.content);
			if (!second && userMessages.includes('Separately verify the upgrade guide')) {
				second = true;
				return { name: 'start_background_task', args: { objective: 'Check the instructions for updating from version 1' } };
			}
			if (!dispatched && userMessages.includes('Investigate the packaging regression')) {
				dispatched = true;
				offered = names;
				return { name: 'start_background_task', args: { objective } };
			}
		});
		await configureAshModel(model, application, workbench, testWorkspace.directory);
		const { client, close } = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
		try {
			if (scenario === 'chat') {
				await application.evaluate(({ app }, root) => app.setPath('documents', root), testWorkspace.directory);
			}
			const session = scenario === 'chat' ? undefined : (await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'parent', title: 'Release planning', agent: { type: 'default' },
				access: mode === 'chat' ? 'profile' : 'workspace',
				executionTarget: mode === 'chat' ? null : { type: 'local', root: testWorkspace.directory },
			})).session;
			const page = await workbench.openAgentsWindow(target.kind, mode);
			if (session && mode === 'code') {
				await page.locator(`[data-item="session:${session.sessionId}"] .ash-sessions-list-item`).click();
			} else if (session) {
				await openRecentChat(page, session.sessionId);
				const { project } = await client.request(APP_SERVER_METHODS['project/create'], {
					commandId: 'create', projectId: 'release', name: 'Release', description: '', materials: [], scope: 'chat',
				});
				await client.request(APP_SERVER_METHODS['project/session/link'], {
					commandId: 'link', projectId: project.projectId, sessionId: session.sessionId, expectedRevision: project.revision,
				});
			}
			const list = async () => (await client.request(APP_SERVER_METHODS['workflow/list'], {})).workflows;
			const widget = page.locator(mode === 'chat' ? '.ash-native-chat-widget:visible' : '.ash-sessions-chat-slot.active:visible .ash-chat');
			await chooseFixtureModel(page, widget, ashFixtureModel.model);
			const editor = new Editor(widget);
			const send = async (text: string) => {
				await editor.input.focus();
				await editor.waitForTypeInEditor(text);
				await editor.input.press('Enter');
			};
			if (session) {
				await send('What is a regression?');
				await expect(widget).toContainText('Answer from Ash');
			}
			expect(await list()).toEqual([]);
			await send('Investigate the packaging regression and report verified findings.');
			await expect.poll(() => receipt).toMatch(/"status"\s*:\s*"started"/);
			expect(offered).toContain('start_background_task');
			expect(offered).not.toContain('propose_workflow_task');
			await expect(widget.locator('.ash-chat-workflow-notice')).toContainText('Answer from Ash');
			expect(worker).toBeDefined();
			expect(worker).not.toContain('start_background_task');
			await expect(page.locator('.ash-workflow-overview')).toBeHidden();
			await expect(widget).not.toContainText('Tasks awaiting confirmation');
			const [main] = await list();
			if (session) {
				expect(main.sessionId).toBe(session.sessionId);
				expect(main.threadId).toBe(session.threads[0].threadId);
			} else {
				await expect(widget.locator('.ash-chat')).toHaveAttribute('data-thread-id', main.threadId);
			}
			if (mode === 'chat') expect(main.definition.projectIds).toEqual(scenario === 'project chat' ? ['release'] : []);
			expect(main.definition.targets).toHaveLength(1);
			const child = main.definition.targets[0];
			if (child.type !== 'session') throw new Error('Expected a session');
			const { thread } = await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: child.sessionId, threadId: child.threadId });
			expect(thread.turns).toHaveLength(1);
			expect(thread.turns[0].status).toBe('completed');
			const parent = await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId: main.sessionId, threadId: main.threadId });
			const targetSession = await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId: child.sessionId });
			const owner = session ?? (await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId: main.sessionId })).session;
			expect(targetSession.session?.executionTarget ?? null).toEqual(owner?.executionTarget ?? null);
			await expect(page.locator(`[data-item="${mode === 'chat' ? 'ash' : 'session'}:${child.sessionId}"]`)).toBeHidden();
			expect(thread.turns[0].approvalMode).toEqual(parent.thread.turns.at(-1)!.approvalMode);
			const allowed = parent.thread.turns.at(-1)!.toolProfile?.allowedTools ?? [];
			for (const tool of thread.turns[0].toolProfile?.allowedTools ?? []) expect(allowed).toContain(tool);
			for (const projectId of main.definition.projectIds) {
				expect((await client.request(APP_SERVER_METHODS['project/read'], { projectId })).project.sessionIds).toContain(child.sessionId);
			}
			await send('What did the comparison show?');
			await expect.poll(() => followUp).toBe(true);
			expect(await list()).toEqual([main]);
			if (!session) {
				await send('Separately verify the upgrade guide and report the results.');
				await expect(widget.locator('.ash-chat-workflow-notice')).toHaveCount(2);
				const records = await list();
				expect(records).toHaveLength(1);
				expect(records[0].workflowId).toBe(main.workflowId);
				expect(records[0].definition.targets).toHaveLength(2);
			}
		} finally {
			await close();
		}
	});
}
