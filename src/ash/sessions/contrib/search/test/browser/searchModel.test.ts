import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { Event } from '../../../../../base/common/event.js';
import { observableValue } from '../../../../../base/common/observable.js';
import type { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import type { IAutomationService, AutomationCatalogueState } from '../../../../../workbench/services/automation/common/automationService.js';
import type { IAutomationDescriptor } from '../../../../../workbench/services/automation/common/automation.js';
import type { IProjectsViewService, ProjectsState } from '../../../projects/browser/projectsViewService.js';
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
		query: 'Unrelated page filter', sortOrder: 'updated', loading: false, busy: false, selectedId: undefined, selected: undefined, message: undefined,
	});
	const projects = { state: projectState, reload: async () => { } } as unknown as IProjectsViewService;
	const automations = {
		automations: observableValue<readonly IAutomationDescriptor[]>('plans', []),
		catalogueState: observableValue<AutomationCatalogueState>('planState', 'ready'), refresh: async () => { },
	} as unknown as IAutomationService;
	const results = observableValue<readonly SearchResult[]>('contributed', []);
	return { sessions, projects, projectState, automations, results };
}

suite('Sessions search model', () => {
	test('queries and categories belong to each search, independently of the source page filter', () => {
		const source = fixture();
		using first = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations);
		using second = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations);
		first.setQuery('beta');
		first.setCategory('projects');
		assert.deepEqual(first.state.get().results.map(result => result.target), [{ kind: 'project', id: 'beta' }]);
		assert.equal(second.state.get().query, '');
		assert.equal(second.state.get().category, 'all');
		assert.equal(source.projectState.get().query, 'Unrelated page filter');
	});

	test('filters active threads by title and host while retaining the exact navigation target', () => {
		const source = fixture();
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations);
		model.setCategory('sessions');
		model.setQuery('alpha host a');
		assert.deepEqual(model.state.get().results.map(result => result.target), [{ kind: 'session', sessionId: 'alpha', threadId: 'root' }]);
	});

	test('groups archived Code sessions after active results and finds them by name', () => {
		const source = fixture();
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations);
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
			id: 'chatgpt:one', category: 'sessions', title: 'Design review', description: 'ChatGPT · Website project',
			icon: Lxicon.openai, target: { kind: 'contributed', open: async () => { opened = true; } },
		};
		source.results.set([result]);
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations);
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
		using model = new SessionsSearchModel(source.results, source.sessions, source.projects, source.automations);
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
