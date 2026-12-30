import type { IPendingSessionItem } from '../../../../../workbench/contrib/sessions/browser/views/pendingSessions.js';
import { testSessionLookup } from '../../../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { copyChat, createSession, copySession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import type { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import type { IAutomationService, AutomationCatalogueState } from '../../../../../workbench/services/automation/common/automationService.js';
import type { IAutomationDescriptor } from '../../../../../workbench/services/automation/common/automation.js';
import type { ChatListSnapshot, IChatListCatalog } from '../../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import type { IProjectsViewService, ProjectsState } from '../../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import type { IGitHubService } from '../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import type { IResolvedSessionPullRequest } from '../../../../../workbench/contrib/sessions/browser/github/pullRequestIconStatus.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { SessionsSearchModel, type SearchResult } from '../../browser/searchModel.js';

function fixture(scope: 'chat' | 'code' = 'code') {
	const session: ISession = createSession({
		sessionId: 'alpha', windowMode: 'code', title: 'Alpha review', providerLabel: 'Host A', status: 'active', nextApprovalMode: 'manual', agentTree: [],
		chats: [
			{ threadId: 'root', status: 'active', origin: { type: 'root' } },
			{ threadId: 'archived', status: 'archived', origin: { type: 'root' } },
		],
	});
	const sessions = { ...testSessionLookup, onDidChange: Event.None, sessions: [session, copySession(session, { sessionId: 'old', title: 'Old review', status: 'archived' })], untitledSessions: [], state: 'ready' } as unknown as ISessionsManagementService;
	const projectState = observableValue<ProjectsState>('projects', {
		scope,
		projects: [{ id: 'beta', revision: 1, name: 'Beta project', archived: false, createdAtMs: 1, updatedAtMs: 1, sessionCount: 0 }],
		sortOrder: 'updated', hasLoaded: true, loading: false, busy: false, selectedId: undefined, selected: undefined, message: undefined,
	});
	const projects = { state: projectState, reload: async () => { } } as unknown as IProjectsViewService;
	const automations = {
		automations: observableValue<readonly IAutomationDescriptor[]>('plans', []),
		catalogueState: observableValue<AutomationCatalogueState>('planState', 'ready'), refresh: async () => { },
	} as unknown as IAutomationService;
	const results = observableValue<readonly SearchResult[]>('contributed', []);
	const github = { onDidChange: Event.None, getSessionPullRequests: () => [], watchSessionPullRequests: () => Disposable.None } as unknown as IGitHubService;
	const snapshot = observableValue<ChatListSnapshot>('chats', { entries: [] });
	const chats: IChatListCatalog = { _serviceBrand: undefined, sources: [{ snapshot }], attach: () => Disposable.None };
	const draftService = { _serviceBrand: undefined, drafts: observableValue<readonly IPendingSessionItem[]>('drafts', []) };
	return { sessions, projects, projectState, automations, results, github, chats, snapshot, draftService };
}

suite('Sessions search model', () => {
	test('the reviewer uses the bot icon in Chat search and the review icon in Code', () => {
		const source = fixture('chat');
		source.results.set([{
			id: 'bot:reviewer', category: 'bots', title: 'Reviewer', icon: Lxicon.codeReview,
			target: { kind: 'contributed', open: async () => { } }
		}]);
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github, source.chats, source.draftService);
		model.setQuery('Reviewer');
		assert.equal(model.state.get().results[0].icon, Lxicon.bot);
		source.projectState.set({ ...source.projectState.get(), scope: 'code' });
		assert.equal(model.state.get().results[0].icon, Lxicon.codeReview);
	});

	test('history search retains message hits outside the window and ignores a superseded query', async () => {
		const source = fixture();
		const first = new DeferredPromise<readonly ISession[]>();
		const started = new DeferredPromise<AbortSignal>();
		const old = copySession(source.sessions.sessions[0]!, { sessionId: 'unloaded' });
		source.sessions.searchSessions = async (text, signal) => {
			if (text === 'original') {
				await started.complete(signal);
				return first.p;
			}
			return [old, old];
		};
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github, source.chats, source.draftService);
		model.setQuery('original');
		const signal = await started.p;
		model.setQuery('message');
		assert.equal(signal.aborted, true);
		await expect.poll(() => model.state.get().loading).toBe(false);
		await first.complete([source.sessions.sessions[0]!]);
		assert.deepEqual(model.state.get().results.map(entry => entry.target), [{ kind: 'session', sessionId: 'unloaded', threadId: 'root' }]);
		assert.equal(source.sessions.sessions.length, 2);
		model.setCategory('projects');
		assert.deepEqual(model.state.get().results, []);
	});

	test('queries and categories belong to each search', () => {
		const source = fixture();
		using first = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github, source.chats, source.draftService);
		using second = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github, source.chats, source.draftService);
		first.setQuery('beta');
		first.setCategory('projects');
		assert.deepEqual(first.state.get().results.map(result => result.target), [{ kind: 'project', id: 'beta' }]);
		assert.equal(second.state.get().query, '');
		assert.equal(second.state.get().category, 'all');
	});

	test('filters active threads by title and host while retaining the exact navigation target', () => {
		const source = fixture();
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github, source.chats, source.draftService);
		model.setCategory('sessions');
		model.setQuery('alpha host a');
		assert.deepEqual(model.state.get().results.map(result => result.target), [{ kind: 'session', sessionId: 'alpha', threadId: 'root' }]);
	});

	test('search folds composed and decomposed accents and final sigma across title and host', () => {
		const source = fixture();
		const sessions = { ...source.sessions, sessions: [copySession(source.sessions.sessions[0], { title: 'Café κόσμος' })] };
		using model = new SessionsSearchModel(source.results, sessions, source.projects, source.automations, source.github, source.chats, source.draftService);
		model.setCategory('sessions');
		for (const query of ['HOST cafe ΚΟΣΜΟΣ', 'κοσμοσ cafe\u0301 cafe']) {
			model.setQuery(query);
			assert.deepEqual(model.state.get().results.map(result => result.target), [{ kind: 'session', sessionId: 'alpha', threadId: 'root' }]);
		}
		model.setQuery('cafe absent');
		assert.deepEqual(model.state.get().results, []);
	});

	test('matches exact linked PR numbers and follows updates for the life of the numeric query', () => {
		const source = fixture();
		const [alpha] = source.sessions.sessions;
		const sessions = {
			...source.sessions, sessions: [
				copySession(alpha, { chats: [...alpha.chats.get(), { threadId: 'fork', title: 'Follow-up', status: 'active', origin: { type: 'root' } }] }),
				...source.sessions.sessions.slice(1),
				copySession(alpha, { sessionId: 'nearby', title: 'Nearby request' }),
			]
		} satisfies ISessionsManagementService;
		const request = (repo: string, number: number, title = ''): IResolvedSessionPullRequest => ({
			uri: URI.parse(`https://github.com/team/${repo}/pull/${number}`), owner: 'team', repo, number, title,
			state: 'open', status: {}, icon: Lxicon.codeReview,
		});
		const requests = new Map<string, IResolvedSessionPullRequest[]>([
			['alpha', [request('docs', 42), request('docs', 73)]],
			['old', [request('tests', 42)]],
			['nearby', [request('build', 420, 'Related to #42')]],
			['chat-only', [request('docs', 42)]],
		]);
		using changed = new Emitter<void>();
		const watches: (readonly string[])[] = [];
		let releases = 0;
		const github = {
			...source.github, onDidChange: changed.event, getSessionPullRequests: (id: string) => requests.get(id) ?? [],
			watchSessionPullRequests: (ids: readonly string[]) => {
				watches.push(ids);
				return toDisposable(() => { releases++; });
			},
		};
		using model = new SessionsSearchModel(source.results, sessions, source.projects, source.automations, github, source.chats, source.draftService);
		assert.deepEqual(watches, []);
		const results = () => model.state.get().results;
		for (const query of ['#42', ' 42 ']) {
			model.setQuery(query);
			assert.deepEqual(results().map(result => result.target), [
				{ kind: 'session', sessionId: 'alpha', threadId: 'root' }, { kind: 'archivedSession', sessionId: 'old' },
			]);
			assert.match(results()[0].description!, /team\/docs #42/);
			assert.equal(results()[1].startsArchivedSection, true);
		}
		assert.deepEqual(watches, [['alpha', 'nearby', 'old']]);
		model.setQuery('#73');
		assert.deepEqual(results().map(result => result.title), ['Alpha review']);
		requests.delete('alpha');
		changed.fire();
		assert.deepEqual(results(), []);
		model.setQuery('420');
		assert.deepEqual(results().map(result => result.title), ['Nearby request']);
		model.setCategory('projects');
		assert.equal(releases, 1);
		model.setCategory('sessions');
		model.dispose();
		assert.equal(releases, 2);
	});

	test('groups archived Code sessions after active results and finds them by name', () => {
		const source = fixture();
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github, source.chats, source.draftService);
		model.setCategory('sessions');
		assert.deepEqual(model.state.get().results.map(result => result.target), [
			{ kind: 'session', sessionId: 'alpha', threadId: 'root' },
			{ kind: 'archivedSession', sessionId: 'old' },
		]);
		model.setQuery('old host a');
		const [archived] = model.state.get().results;
		assert.deepEqual(archived.target, { kind: 'archivedSession', sessionId: 'old' });
		assert.equal(archived.startsArchivedSection, true);
	});

	test('Chats searches provider projects and opens the matching conversation through its source', async () => {
		const source = fixture('chat');
		let opened = false;
		source.snapshot.set({
			projects: [{ id: 'website', title: 'Website project', history: { state: 'complete' } }],
			entries: [{
				id: 'plugin:one', projectId: 'website', title: 'Design review', updatedAt: 125, selected: false,
				defaultIcon: Lxicon.openai, open: async () => { opened = true; },
			}],
		});
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github, source.chats, source.draftService);
		model.setQuery('website design');
		assert.deepEqual(model.state.get().results.map(result => result.id), ['plugin:one']);
		source.projectState.set({ ...source.projectState.get(), scope: 'code' });
		assert.deepEqual(model.state.get().results, []);
		source.projectState.set({ ...source.projectState.get(), scope: 'chat' });
		model.setCategory('chats');
		const [result] = model.state.get().results;
		assert.equal(result.description, 'Website project');
		assert.equal(result.updatedAt, 125);
		assert.equal(result.target.kind, 'contributed');
		await result.target.open();
		assert.equal(opened, true);
		source.snapshot.set({ entries: [] });
		assert.deepEqual(model.state.get().results, []);
	});

	test('search only matches conversations and drafts in the current mode for identically named projects', () => {
		const source = fixture('chat');
		const project = { ...source.projectState.get().projects[0], sessionCount: 1, sessionIds: ['native'] };
		source.projectState.set({ ...source.projectState.get(), projects: [project] });
		source.snapshot.set({
			entries: [{
				id: 'ash:native', sessionId: 'native', title: 'Notes', createdAt: 10, selected: false,
				defaultIcon: Lxicon.chatSession, open: async () => { },
			}]
		});
		const draft = { projectId: project.id, title: 'Pending', model: undefined, agent: undefined, workspace: { type: 'current' as const } };
		const [alpha] = source.sessions.sessions;
		const sessions = {
			...source.sessions,
			sessions: [copySession(alpha, { chats: [copyChat(alpha.chats.get()[0]!, { createdAt: new Date(20), updatedAt: new Date(30) })] })],
			untitledSessions: [{ ...draft, mode: 'chat', untitledSessionId: 'one' }, { ...draft, untitledSessionId: 'two' }],
		} satisfies ISessionsManagementService;
		using model = new SessionsSearchModel(source.results, sessions, source.projects, source.automations, source.github, source.chats, source.draftService);
		model.setQuery('beta');
		const ids = () => model.state.get().results.map(result => result.id);
		assert.deepEqual(ids(), ['ash:native', 'project:beta']);
		source.draftService.drafts.set(sessions.untitledSessions.map(draft => ({
			pendingSession: true, kind: 'draft', draft, id: draft.untitledSessionId, title: draft.title, open: async () => { },
		})));
		assert.deepEqual(ids(), ['ash:native', 'draft:one', 'project:beta']);
		model.setCategory('chats');
		assert.deepEqual(ids(), ['ash:native', 'draft:one']);
		assert.equal(model.state.get().results[0].updatedAt, 10);
		source.projectState.set({ ...source.projectState.get(), scope: 'code', projects: [{ ...project, sessionIds: ['alpha'] }] });
		assert.deepEqual(ids(), ['draft:two', 'session:alpha:root', 'project:beta']);
		model.setCategory('sessions');
		assert.deepEqual(ids(), ['draft:two', 'session:alpha:root']);
		assert.equal(model.state.get().results[1].updatedAt, 30);
		source.projectState.set({ ...source.projectState.get(), projects: [{ ...project, name: 'New name' }] });
		assert.deepEqual(ids(), []);
	});

	test('history hits outside the loaded catalog stay in their creating mode', async () => {
		const source = fixture();
		const [alpha] = source.sessions.sessions;
		const session = copySession(alpha, { sessionId: 'unloaded', chats: [copyChat(alpha.chats.get()[0]!, { updatedAt: new Date(42) })] });
		let searches = 0;
		source.sessions.searchSessions = async () => {
			searches++;
			return [session, copySession(session, { windowMode: 'chat', sessionId: 'native' })];
		};
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github, source.chats, source.draftService);
		source.projectState.set({ ...source.projectState.get(), scope: 'chat' });
		model.setQuery('message');
		await expect.poll(() => model.state.get().loading).toBe(false);
		assert.deepEqual(model.state.get().results.map(entry => entry.target), [{ kind: 'session', sessionId: 'native', threadId: 'root', chat: true }]);
		assert.equal(model.state.get().results[0].updatedAt, 42);
		source.projectState.set({ ...source.projectState.get(), scope: 'code' });
		await expect.poll(() => model.state.get().loading).toBe(false);
		assert.deepEqual(model.state.get().results.map(entry => entry.target), [{ kind: 'session', sessionId: 'unloaded', threadId: 'root' }]);
		assert.equal(searches, 1);
	});

	test('projects source changes without copying the catalogue into search state', () => {
		const source = fixture();
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github, source.chats, source.draftService);
		model.setCategory('projects');
		assert.deepEqual(model.state.get().results.map(result => result.title), ['Beta project']);
		source.projectState.set({ ...source.projectState.get(), projects: [] });
		assert.deepEqual(model.state.get().results, []);
	});
});

suite('Conversation search results', () => {
	const browser = useBrowserTests();

	test('switching modes keeps each unsent input in its own composer', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const switcher = page.locator('.ash-window-mode-control');
		const composer = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor');
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'New Chat', exact: true }).click();
		await composer.getByRole('textbox').focus();
		await page.keyboard.insertText('Chat notes');
		await expect(composer).toContainText('Chat notes');
		await switcher.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(composer).not.toContainText('Chat notes');
		await composer.getByRole('textbox').focus();
		await page.keyboard.insertText('Code notes');
		await expect(composer).toContainText('Code notes');
		await switcher.getByRole('button').first().click();
		await expect(composer).toContainText('Chat notes');
		await switcher.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(composer).toContainText('Code notes');
	});

	test('only occupied drafts appear in search and opening one restores its input', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?catalog&search');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const navigation = page.locator('.ash-sessions-activity-content');
		const search = page.locator('[data-action-id="sessions.search"] button');
		const dialog = page.locator('.ash-sessions-search-dialog:visible');
		const drafts = dialog.locator('[role="option"][data-list-id^="draft:"]');
		const list = page.locator('.ash-sessions-list:visible');
		const draftSection = list.locator('[data-section="drafts"]:visible');
		const parked = list.locator('[data-parent-section="drafts"]:visible');
		const composer = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor');
		for (const name of ['New Chat', 'New Session']) {
			if (name === 'New Session') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const create = navigation.getByRole('button', { name, exact: true });
			await create.click();
			await create.click();
			await search.click();
			await expect(dialog).toBeVisible();
			await expect(drafts).toHaveCount(0);
			await page.keyboard.press('Escape');
			await composer.getByRole('textbox').focus();
			await page.keyboard.insertText('Unsent notes');
			await expect(composer).toContainText('Unsent notes');
			await search.click();
			await expect(dialog).toBeVisible();
			await expect(drafts).toHaveCount(0);
			await page.keyboard.press('Escape');
			await create.click();
			await expect(composer).not.toContainText('Unsent notes');
			await expect(draftSection).toHaveCount(0);
			await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.drafts.enabled', true));
			await expect(draftSection).toHaveCount(1);
			await expect(parked).toHaveCount(0);
			await draftSection.locator('h3 button').first().click();
			await expect(parked).toHaveCount(1);
			await expect(parked).toContainText('Unsent notes');
			await parked.locator('.ash-sessions-list-item').click();
			await expect(composer).toContainText('Unsent notes');
			await expect(draftSection).toHaveCount(0);
			await create.click();
			await expect(parked).toHaveCount(1);
			await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.drafts.enabled', false));
			await expect(draftSection).toHaveCount(0);
			await search.click();
			await expect(drafts).toHaveCount(1);
			await drafts.click();
			await expect(composer).toContainText('Unsent notes');
			await composer.getByRole('textbox').focus();
			await page.keyboard.press('ControlOrMeta+a');
			await page.keyboard.press('Backspace');
			await expect(composer).not.toContainText('Unsent notes');
			await page.locator('[data-action-id="sessions.newSession"] button').click();
			await search.click();
			await expect(dialog).toBeVisible();
			await expect(drafts).toHaveCount(0);
			await page.keyboard.press('Escape');
		}
	});

	test('keeps project names beside titles and activity times on the right when switching tabs', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&search&sidebarGroups&sessionHover');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.search"] button').press('Enter');
		const dialog = page.locator('.ash-sessions-search-dialog:visible');
		const input = dialog.getByRole('combobox');
		await input.fill('Task from');
		await expect(dialog.getByRole('tab', { name: 'Chats', exact: true })).toHaveCount(0);
		await dialog.getByRole('tab', { name: 'Sessions', exact: true }).click();
		const options = dialog.getByRole('option');
		await expect(options).toHaveCount(2);
		await expect(options.filter({ hasText: 'Task from Host A' })).toContainText('· Search project fixture');
		await expect(options.filter({ hasText: 'Task from Host B' })).toContainText('· host-b');
		await expect(options.locator('time')).toHaveText(['1 minute ago', '1 minute ago']);
		const edges = await options.evaluateAll(rows => rows.map(row => {
			const title = row.querySelector('.ash-sessions-search-result-title')!.getBoundingClientRect();
			const project = row.querySelector('.ash-sessions-search-result-description')!.getBoundingClientRect();
			const time = row.querySelector('time')!.getBoundingClientRect();
			return { gap: project.left - title.right, remaining: time.left - project.right, right: time.right };
		}));
		assert.equal(edges[0].right, edges[1].right);
		for (const edge of edges) {
			assert.ok(edge.gap > 0 && edge.gap <= 8);
			assert.ok(edge.remaining > 0);
		}
		await input.fill('Search project fixture');
		await expect(options).toHaveCount(1);
		await expect(options).toContainText('Task from Host A');
		await input.press('Escape');
	});
});

suite('Sessions archive search', () => {
	const browser = useBrowserTests();

	test('restores the archived root by keyboard and keeps the query after a failed attempt in Chinese', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&search&searchArchived&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('[data-action-id="sessions.search"] button').press('Enter');
		const dialog = page.locator('.ash-sessions-search-dialog:visible');
		const input = dialog.getByRole('combobox');
		await input.fill('Task from Host B');
		const archived = dialog.getByRole('option', { name: /Task from Host B.*已归档/ });
		await expect(archived.locator('.ash-sessions-search-heading')).toHaveText('已归档');
		await expect(input).toHaveAttribute('aria-activedescendant', (await archived.getAttribute('id'))!);
		await input.press('Enter');
		await expect(dialog.getByRole('status')).toHaveText('无法恢复会话。');
		await expect(input).toHaveValue('Task from Host B');
		await expect(input).toBeFocused();
		await input.press('Enter');
		await expect(dialog).toHaveCount(0);
		await expect(page.locator('.ash-sessions-list:visible .ash-sessions-list-item[aria-current="page"]').filter({ hasText: 'Task from Host B' })).toBeVisible();
		const calls = await page.evaluate(() => window.ashSessionsIntegration.multiHost?.calls.filter(({ method }) => method === 'restore'));
		assert.deepEqual(calls, [
			{ method: 'restore', host: 'Host B', sessionId: 'same', threadId: 'same' },
			{ method: 'restore', host: 'Host B', sessionId: 'same', threadId: 'same' },
		]);
	});
});

suite('Sessions pull request search', () => {
	const browser = useBrowserTests();

	test('opens the linked Code session by PR number from the title bar with the sidebar closed', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&search&linkedPullRequest&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const titleBar = page.locator('.ash-sessions-titlebar');
		const toggle = titleBar.locator('[data-action-id="ash.sessions.toggleSidebar"] button');
		await toggle.click();
		const sidebar = page.locator('[data-part="sidebar"]');
		await expect(sidebar).toBeHidden();
		await titleBar.getByRole('button', { name: '全局搜索', exact: true }).press('Enter');
		const dialog = page.locator('.ash-sessions-search-dialog:visible');
		const input = dialog.getByRole('combobox');
		await input.fill('#7');
		await expect(dialog.getByRole('option', { name: /Task from Host B.*team\/repo #7/ })).toBeVisible();
		await input.press('Enter');
		await expect(dialog).toHaveCount(0);
		await toggle.click();
		const current = sidebar.locator('.ash-sessions-list-item[aria-current="page"]').filter({ hasText: 'Task from Host B' });
		await expect(current).toBeVisible();
		await current.press('ControlOrMeta+f');
		await expect(sidebar.getByRole('searchbox')).toHaveCount(0);
		await expect(dialog).toHaveCount(0);
		await current.press(process.platform === 'darwin' ? 'Control+Meta+k' : 'Control+Alt+k');
		await expect(input).toBeFocused();
		await input.press('Escape');
		await expect(current).toBeFocused();
	});
});
