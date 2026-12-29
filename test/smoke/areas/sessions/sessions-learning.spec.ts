import { randomUUID } from 'node:crypto';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import type { ElectronApplication, Page } from '@playwright/test';
import { Editor } from '../../../automation/editor.js';
import { Workbench } from '../../../automation/workbench.js';
import { expect, test } from '../../../automation/test.js';
import { ashFixtureModel, configureAshModel, createAshModelServer } from './ashModelFixture.js';
import { connectProfile } from './sessionProfileFixture.js';
import { chooseFixtureModel } from './chatModelPicker.js';

async function openKnowledge(page: Page) {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	const home = page.locator('.ash-library-home');
	await home.getByRole('tab', { name: 'Knowledge', exact: true }).click();
	return home;
}

function requestContent(body: string) {
	const message = JSON.parse(body) as { messages: { content: string | { text: string; }[]; }[]; tools?: unknown[]; };
	const content = message.messages.at(-1)!.content;
	return { input: typeof content === 'string' ? content : content[0]!.text, tools: message.tools };
}

async function sendChat(page: Page, message: string) {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'New Chat', exact: true }).click();
	const widget = page.locator('.ash-native-chat-widget:visible');
	await chooseFixtureModel(page, widget, ashFixtureModel.model);
	const editor = new Editor(widget);
	await editor.input.focus();
	await editor.waitForTypeInEditor(message);
	await editor.input.press('Enter');
	await expect(widget).toContainText('Answer from Ash');
}

async function rateHelpful(application: ElectronApplication, page: Page, answer: string) {
	const reply = page.locator('.ash-native-chat-widget:visible .ash-chat-item-agentMessage').filter({ hasText: answer });
	const toolbar = reply.getByRole('toolbar', { name: 'Response actions', exact: true });
	await new Workbench(page).menus.select(application, async () => {
		await reply.hover();
		await toolbar.getByRole('button', { name: 'More Actions', exact: true }).click();
	}, ['Good response']);
}

test('Library saves knowledge and keeps recall scoped across Agent Window restarts', { tag: ['@electron-app-server'] }, async ({ application, target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const home = await openKnowledge(page);
	await expect(home.getByText('Automatic learning is off')).toBeVisible();
	await home.getByRole('button', { name: 'New page', exact: true }).click();
	await home.getByRole('textbox', { name: 'Title', exact: true }).fill('Publication checklist');
	await home.getByRole('textbox', { name: 'Page content' }).fill('Check all examples before publishing.');
	await home.getByRole('button', { name: 'Save page' }).click();
	await expect(home.getByText('Check all examples before publishing.')).toBeVisible();
	await home.getByRole('button', { name: 'All knowledge' }).click();
	await home.getByRole('button', { name: 'Learning settings' }).click();
	const recall = home.getByRole('switch', { name: 'Use knowledge in conversations' });
	await expect(recall).not.toBeChecked();
	await recall.press('Space');
	await expect(recall).toBeChecked();
	await home.getByRole('button', { name: 'All knowledge' }).click();
	await expect(home.getByText('Publication checklist', { exact: true })).toBeVisible();

	const reopened = await workbench.reopenAgentsWindow(application, page);
	const restored = await openKnowledge(reopened);
	await expect(restored.getByText('Publication checklist', { exact: true })).toBeVisible();
	await restored.getByRole('button', { name: 'Learning settings' }).click();
	await expect(restored.getByRole('switch', { name: 'Use knowledge in conversations' })).toBeChecked();
	await expect(restored.getByRole('switch', { name: 'Organize knowledge' })).not.toBeChecked();
	await restored.getByRole('button', { name: 'All knowledge' }).click();
	await restored.getByRole('combobox', { name: /Mode/ }).click();
	await reopened.getByRole('option', { name: 'Code' }).click();
	await expect(restored.getByRole('combobox', { name: /Mode/ })).toContainText('Code');
	await expect(restored.getByText('Publication checklist', { exact: true })).toHaveCount(0);
	await restored.getByRole('button', { name: 'Learning settings' }).click();
	await expect(restored.getByRole('switch', { name: 'Use knowledge in conversations' })).not.toBeChecked();
});

test('A completed chat produces a page, a new chat cites it and a vote informs the next review', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	await application.evaluate(({ app }, directory) => app.setPath('documents', directory), testWorkspace.directory);
	const reviews: { input: string; tools?: unknown[]; }[] = [];
	const title = 'Lighthouse publishing';
	const reference = 'Print the sea chart on recycled paper.';
	const prompt = 'Lighthouse publishing uses recycled paper for sea charts. Draft the brief.';
	const next = 'Summarize Lighthouse publishing guidelines for our next print run.';
	const secondChat: string[] = [];
	await using provider = createAshModelServer([], body => {
		if (body.includes('Review this bounded set of completed tasks')) {
			const review = requestContent(body);
			reviews.push(review);
			const { input } = review;
			const { tasks } = JSON.parse(input) as { tasks: { id: number; fresh: boolean; references: { source: string; index: number; }[]; }[]; };
			const task = tasks.find(task => task.fresh);
			if (!task) return '{}';
			const source = task.references.find(ref => ref.source === 'knowledge');
			if (source) {
				return JSON.stringify({ assessments: [{ task: task.id, index: source.index, applied: true, verdict: 'helpful', quote: '' }] });
			}
			return JSON.stringify({ pages: [{ title, collection: 'Production', body: reference, reason: 'A reusable printing constraint.', tasks: [task.id], confirmed: false }] });
		}
		if (body.includes(next)) {
			secondChat.push(body);
			return 'Answer from Ash. ' + reference + ' ' + body.match(/knowledge:[a-f0-9-]{36}/)?.[0];
		}
		return undefined;
	});
	await configureAshModel(provider, application, workbench, testWorkspace.directory);
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const library = await openKnowledge(page);
	await library.getByRole('button', { name: 'Learning settings' }).click();
	for (const name of ['Organize knowledge', 'Use knowledge in conversations']) {
		const toggle = library.getByRole('switch', { name });
		await toggle.press('Space');
		await expect(toggle).toBeChecked();
	}
	await library.getByRole('button', { name: 'All knowledge' }).click();
	await sendChat(page, prompt);
	await openKnowledge(page);
	await expect(library.getByText('1 task queued')).toBeVisible();
	await library.getByRole('button', { name: 'Organize now' }).click();
	await expect.poll(() => reviews.length).toBe(1);
	expect(reviews[0]!.input).toContain(prompt);
	expect(reviews[0]!.input).toContain('Answer from Ash');
	expect(reviews[0]!.tools ?? []).toEqual([]);
	await library.getByText(title, { exact: true }).click();
	await expect(library.getByText(reference, { exact: true })).toBeVisible();
	await expect(library.getByText('Sources and related pages')).toBeVisible();
	await library.getByRole('button', { name: 'Approve page' }).click();
	await expect(library.getByRole('button', { name: 'Archive', exact: true })).toBeVisible();
	await sendChat(page, next);
	expect(secondChat.some(body => body.includes(reference))).toBe(true);
	await rateHelpful(application, page, reference);
	await openKnowledge(page);
	await expect(library.getByText('1 loaded · 1 cited', { exact: false })).toBeVisible();
	await library.getByRole('button', { name: 'All knowledge' }).click();
	await library.getByRole('button', { name: 'Organize now' }).click();
	await expect.poll(() => reviews.length).toBe(2);
	expect(JSON.parse(reviews[1]!.input).tasks).toContainEqual(expect.objectContaining({
		user: next, vote: 1, references: expect.arrayContaining([expect.objectContaining({ source: 'knowledge', loaded: true, cited: true })]),
	}));
	await library.getByText(title, { exact: true }).click();
	await expect(library.getByText('1 loaded · 1 cited · 1 applied')).toBeVisible();
	await expect(library.getByText('Helpful 1 · Harmful 0 · Corrections 0 · Unknown 0')).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('knowledge-feedback.png') });
});

test('Two successful tasks lead to a tested skill that new chats can read only while enabled', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }, testInfo) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	await application.evaluate(({ app }, directory) => app.setPath('documents', directory), testWorkspace.directory);
	const name = 'release-proofreading';
	const method = 'Verify publication dates and missing changes. Flag any uncertainty.';
	const cases = [
		{ request: 'Check the launch notes', should_trigger: true, criterion: 'Checks the release date' },
		{ request: 'Draft a welcome email', should_trigger: false, criterion: 'Skips the review' },
		{ request: 'Review a version announcement', should_trigger: true, criterion: 'Identifies omissions' },
	];
	const trials: ReturnType<typeof requestContent>[] = [];
	const grades: ReturnType<typeof requestContent>[] = [];
	const checks: string[] = [];
	let read = false;
	await using provider = createAshModelServer([], body => {
		if (body.includes('Review this bounded set of completed tasks')) {
			const { tasks } = JSON.parse(requestContent(body).input) as { tasks: { id: number; }[]; };
			return JSON.stringify({
				skills: [{
					title: name, body: method, description: 'Check release notes for omissions before publication.',
					reason: 'Two helpful reviews used the same checks.', tasks: tasks.map(t => t.id), cases,
				}]
			});
		}
		if (body.includes('Run a text-only comparison')) {
			const trial = requestContent(body);
			trials.push(trial);
			const present = !!JSON.parse(trial.input).method;
			return JSON.stringify(cases.map(c => ({
				trigger: present && c.should_trigger,
				answer: !c.should_trigger ? 'Welcome!' : present ? 'Date and omissions checked' : 'No issues',
			})));
		}
		if (body.includes('Independently grade every answer')) {
			const grading = requestContent(body);
			grades.push(grading);
			const questions = JSON.parse(grading.input) as { answers: string[]; }[];
			return JSON.stringify(questions.map(q => ({ passed: q.answers.map(a => a !== 'No issues'), reason: 'Specific checks were required for release notes.' })));
		}
		if (body.includes('Proofread release notes for build')) {
			checks.push(body);
			const source = body.match(/learning:skill-source:[a-f0-9-]{36}/)?.[0];
			if (source && !read) {
				read = true;
				return { name: 'skills-read', args: { name, source, target: { type: 'instructions' } } };
			}
		}
		return 'Answer from Ash. Verify publication dates and missing changes.';
	});
	await configureAshModel(provider, application, workbench, testWorkspace.directory);
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const library = await openKnowledge(page);
	await library.getByRole('button', { name: 'Learning settings' }).click();
	const suggest = library.getByRole('switch', { name: 'Suggest and improve skills' });
	await suggest.press('Space');
	await expect(suggest).toBeChecked();
	await library.getByRole('button', { name: 'All knowledge' }).click();
	for (const request of ['Review the September release notes', 'Check the next release announcement']) {
		await sendChat(page, request);
		await rateHelpful(application, page, 'Answer from Ash');
	}
	await openKnowledge(page);
	await expect(library.getByText('2 tasks queued')).toBeVisible();
	await library.getByRole('button', { name: 'Organize now' }).click();
	await library.getByText(name, { exact: true }).click();
	await expect(library.getByText('Evaluation passed', { exact: true })).toBeVisible();
	expect(trials).toHaveLength(2);
	for (const { input, tools } of trials) {
		expect(tools ?? []).toEqual([]);
		expect(input).not.toMatch(/September|criterion|should_trigger/);
	}
	expect(grades).toHaveLength(1);
	expect(grades[0]!.tools ?? []).toEqual([]);
	expect(grades[0]!.input).not.toContain(method);
	await page.screenshot({ path: testInfo.outputPath('skill-approval.png') });
	await sendChat(page, 'Proofread release notes for build A');
	expect(checks.some(body => body.includes(name))).toBe(false);
	await openKnowledge(page);
	await library.getByRole('button', { name: 'Approve and enable' }).click();
	await expect(library.getByRole('button', { name: 'Disable and archive' })).toBeVisible();
	await sendChat(page, 'Proofread release notes for build B');
	expect(read).toBe(true);
	expect(checks.some(body => body.includes(method))).toBe(true);
	await openKnowledge(page);
	await expect(library.getByText(/1 loaded/)).toBeVisible();
	await library.getByRole('button', { name: 'Disable and archive' }).click();
	await expect(library.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
	await sendChat(page, 'Proofread release notes for build C');
	expect(checks.at(-1)).toContain('Proofread release notes for build C');
	expect(checks.at(-1)).not.toContain(name);
});

test('A Chat project can save a preference to Memory without creating a knowledge page and revoking permission stops updates', { tag: ['@electron-app-server'] }, async ({ application, target, workbench, testWorkspace }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const quote = 'Always use numbered lists for release reviews';
	const title = 'Release review format';
	const memory = 'Use numbered lists for release reviews.';
	const calls: string[] = [];
	await using provider = createAshModelServer([], body => {
		if (body.includes('Review this bounded set of completed tasks')) {
			const { input } = requestContent(body);
			calls.push(input);
			return JSON.stringify({ memories: [{ task: JSON.parse(input).tasks[0].id, quote, title, body: memory }] });
		}
		return undefined;
	});
	await configureAshModel(provider, application, workbench, testWorkspace.directory);
	const { client, close } = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
	try {
		const config = await client.request(APP_SERVER_METHODS['config/read'], {});
		await client.request(APP_SERVER_METHODS['config/update'], {
			commandId: randomUUID(), expectedRevision: config.revision, model: ashFixtureModel, features: { chatMemories: true },
		});
		const projectId = randomUUID();
		await client.request(APP_SERVER_METHODS['project/create'], {
			commandId: randomUUID(), projectId, name: 'Newsroom', description: '', scope: 'chat', materials: [],
		});
		const scope = { type: 'chatProject', projectId } as const;
		const policy = (expectedRevision: number, modelWrite: 'enabled' | 'disabled') => client.request(APP_SERVER_METHODS['memory/policy/update'], {
			commandId: randomUUID(), scope, expectedRevision, automaticRead: 'firstInvocation', modelWrite,
		});
		const page = await workbench.openAgentsWindow(target.kind, 'chat');
		const library = await openKnowledge(page);
		await library.getByRole('combobox', { name: /Project/ }).click();
		await page.getByRole('option', { name: 'Newsroom' }).click();
		await library.getByRole('button', { name: 'Learning settings' }).click();
		const maintain = library.getByRole('switch', { name: 'Update memories' });
		await expect(maintain).toBeDisabled();
		const access = await policy(0, 'enabled');
		await expect(maintain).toBeEnabled();
		await maintain.press('Space');
		await expect(maintain).toBeChecked();
		await library.getByRole('button', { name: 'All knowledge' }).click();

		const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
			commandId: randomUUID(), access: 'profile', title: 'Newsroom style', agent: { type: 'default' }, executionTarget: null,
		});
		const sessionId = session.sessionId;
		const threadId = session.threads[0]!.threadId;
		const { project } = await client.request(APP_SERVER_METHODS['project/read'], { projectId });
		await client.request(APP_SERVER_METHODS['project/session/link'], { commandId: randomUUID(), projectId, expectedRevision: project.revision, sessionId });
		const turn = async (text: string) => {
			const read = () => client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId });
			const { thread } = await read();
			await client.request(APP_SERVER_METHODS['session/request'], {
				commandId: randomUUID(), sessionId,
				request: { type: 'startTurn', threadId, expectedSequence: thread.sequence, input: [{ type: 'text', text }], toolMode: 'direct' },
			});
			await expect.poll(async () => {
				const result = (await read()).thread.turns;
				return result.length > thread.turns.length && result.at(-1)?.status;
			}).toBe('completed');
		};
		await turn(quote + '. Check the changelog.');
		await expect(library.getByText('1 task queued')).toBeVisible();
		await library.getByRole('button', { name: 'Organize now' }).click();
		const list = async () => (await client.request(APP_SERVER_METHODS['memory/list'], { scope })).memories;
		await expect.poll(async () => (await list()).map(m => m.title)).toEqual([title]);
		const { memoryId } = (await list())[0]!;
		const record = await client.request(APP_SERVER_METHODS['memory/read'], { scope, memoryId });
		expect(record).toMatchObject({ body: memory, source: { model: { threadId } } });
		expect(JSON.parse(calls[0]!).enabled).toEqual({ memories: true, pages: false, skills: false });
		await expect(library.getByText('Keep what matters across conversations')).toBeVisible();
		await policy(access.policy.revision, 'disabled');
		await expect(library.getByText('Learning paused until memory access is enabled')).toBeVisible();
		await turn('Always use a table for release reviews instead.');
		const space = { mode: 'chat', project: projectId } as const;
		const view = await client.request(APP_SERVER_METHODS['learning/read'], { space, query: '', offset: 0, page: null, revision: null });
		expect(view).toMatchObject({ memoryReady: false, queued: 0, pages: [] });
		expect(calls).toHaveLength(1);
	} finally {
		await close();
	}
});
