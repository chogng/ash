import { pathToFileURL } from 'node:url';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { Editor } from '../../../automation/editor.js';
import { ashFixtureModel, configureAshModel, createAshModelServer } from './ashModelFixture.js';
import { chooseFixtureModel } from './chatModelPicker.js';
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
		let page = await workbench.openAgentsWindow(target.kind);
		const quick = new QuickAccess(page);
		await quick.runCommand('sessions.newWorkflow');
		await page.getByPlaceholder('What should this workflow achieve?').fill('Prepare the desktop release and review its documentation.');
		await page.keyboard.press('Enter');
		await expect(page.getByText('Workflow name', { exact: true })).toBeVisible();
		await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
		await page.keyboard.insertText('Deliver this release');
		await page.keyboard.press('Enter');
		await quick.select('Release notes');
		await quick.select('Desktop release');
		await quick.input.press('Enter');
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
			const picker = new QuickAccess(page);
			await picker.runCommand('sessions.open.workflows');
			await picker.select('Deliver this release');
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
		await page.locator('.ash-projects').getByRole('button', { name: /^Workflows/ }).click();
		await quick.select('Deliver this release');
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
