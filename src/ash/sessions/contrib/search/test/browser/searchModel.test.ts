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
import type { IProjectsViewService, ProjectsState } from '../../../projects/browser/projectsViewService.js';
import type { IGitHubService } from '../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import type { IResolvedSessionPullRequest } from '../../../../../workbench/contrib/sessions/browser/github/pullRequestIconStatus.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { SessionsSearchModel, type SearchResult } from '../../browser/searchModel.js';

function fixture() {
	const session: ISession = {
		sessionId: 'alpha', kind: 'code' as const, title: 'Alpha review', providerLabel: 'Host A', status: 'active', nextApprovalMode: 'manual', agentTree: [],
		chats: [
			{ threadId: 'root', status: 'active', origin: { type: 'root' } },
			{ threadId: 'archived', status: 'archived', origin: { type: 'root' } },
		],
	};
	const sessions = { onDidChange: Event.None, sessions: [session, { ...session, sessionId: 'old', title: 'Old review', status: 'archived' }, { ...session, sessionId: 'chat-only', kind: 'chat', status: 'archived' }], untitledSessions: [], state: 'ready' } as unknown as ISessionsManagementService;
	const projectState = observableValue<ProjectsState>('projects', {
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
	return { sessions, projects, projectState, automations, results, github };
}

suite('Sessions search model', () => {
	test('history search retains message hits outside the window and ignores a superseded query', async () => {
		const source = fixture();
		const first = new DeferredPromise<readonly ISession[]>();
		const started = new DeferredPromise<AbortSignal>();
		const old = { ...source.sessions.sessions[0]!, sessionId: 'unloaded' };
		source.sessions.searchSessions = async (text, signal) => {
			if (text === 'original') {
				await started.complete(signal);
				return first.p;
			}
			return [old, old];
		};
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github);
		model.setQuery('original');
		const signal = await started.p;
		model.setQuery('message');
		assert.equal(signal.aborted, true);
		await expect.poll(() => model.state.get().loading).toBe(false);
		await first.complete([source.sessions.sessions[0]!]);
		assert.deepEqual(model.state.get().results.map(entry => entry.target), [{ kind: 'session', sessionId: 'unloaded', threadId: 'root' }]);
		assert.equal(source.sessions.sessions.length, 3);
		model.setCategory('projects');
		assert.deepEqual(model.state.get().results, []);
	});

	test('queries and categories belong to each search', () => {
		const source = fixture();
		using first = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github);
		using second = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github);
		first.setQuery('beta');
		first.setCategory('projects');
		assert.deepEqual(first.state.get().results.map(result => result.target), [{ kind: 'project', id: 'beta' }]);
		assert.equal(second.state.get().query, '');
		assert.equal(second.state.get().category, 'all');
	});

	test('filters active threads by title and host while retaining the exact navigation target', () => {
		const source = fixture();
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github);
		model.setCategory('sessions');
		model.setQuery('alpha host a');
		assert.deepEqual(model.state.get().results.map(result => result.target), [{ kind: 'session', sessionId: 'alpha', threadId: 'root' }]);
	});

	test('matches exact linked PR numbers and follows updates for the life of the numeric query', () => {
		const source = fixture();
		const [alpha] = source.sessions.sessions;
		const sessions = {
			...source.sessions, sessions: [
				{ ...alpha, chats: [...alpha.chats, { threadId: 'fork', title: 'Follow-up', status: 'active', origin: { type: 'root' } }] },
				...source.sessions.sessions.slice(1),
				{ ...alpha, sessionId: 'nearby', title: 'Nearby request' },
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
		using model = new SessionsSearchModel(source.results, sessions, source.projects, source.automations, github);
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
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github);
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

	test('contributed conversations match their project in All and Sessions and follow their source', async () => {
		const source = fixture();
		let opened = false;
		const result: SearchResult = {
			id: 'plugin:one', category: 'sessions', title: 'Design review', description: 'Extension · Website project',
			icon: Lxicon.openai, target: { kind: 'contributed', open: async () => { opened = true; } },
		};
		source.results.set([result]);
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github);
		model.setQuery('website design');
		assert.deepEqual(model.state.get().results, [result]);
		model.setCategory('sessions');
		assert.deepEqual(model.state.get().results, [result]);
		model.setCategory('projects');
		assert.deepEqual(model.state.get().results, []);
		model.setCategory('sessions');
		const target = model.state.get().results[0]!.target;
		assert.equal(target.kind, 'contributed');
		if (target.kind === 'contributed') { await target.open(); }
		assert.equal(opened, true);
		source.results.set([]);
		assert.deepEqual(model.state.get().results, []);
	});

	test('projects source changes without copying the catalogue into search state', () => {
		const source = fixture();
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations, source.github);
		model.setCategory('projects');
		assert.deepEqual(model.state.get().results.map(result => result.title), ['Beta project']);
		source.projectState.set({ ...source.projectState.get(), projects: [] });
		assert.deepEqual(model.state.get().results, []);
	});
});

suite('Sessions archive search', () => {
	const browser = useBrowserTests();

	test('restores the archived root by keyboard and keeps the query after a failed attempt in Chinese', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&search&searchArchived&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: '代码', exact: true }).click();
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
		await page.goto('/sessions.html?multiHost&search&inboxMergeReady&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: '代码', exact: true }).click();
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
		await expect(input).toBeFocused();
		await input.press('Escape');
		await expect(current).toBeFocused();
	});
});
