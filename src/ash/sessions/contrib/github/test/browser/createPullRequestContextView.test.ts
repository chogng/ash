import type { IGitHubService as ISessionsGitHubService } from '../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { testSessionPanes } from '../../../../test/browser/testSessionPanes.js';
import { createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import type { AutomationDefinition } from '../../../../../platform/automations/common/automation.js';
import type { GitHubPullRequestReference } from '../../../../../platform/github/common/githubService.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import type { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { createDisconnectedRendererApi } from '../../../../../workbench/browser/rendererApi.js';
import type { ISessionProviderScope, ISessionProviderScopeService, ISessionProviderServices } from '../../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import type { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { CreatePullRequestContextView } from '../../browser/createPullRequestContextView.js';
import type { ICreatePullRequestWidgetOptions } from '../../browser/createPullRequestWidget.js';

function fixture() {
	const calls: string[] = [];
	const plans: AutomationDefinition[] = [];
	let recorded: GitHubPullRequestReference | undefined;
	let retired = false;
	let options: ICreatePullRequestWidgetOptions | undefined;
	const base = createDisconnectedRendererApi();
	const host = {
		...base,
		automation: { supportsAgentMerge: true, save: async (_id: string, _revision: number, definition: AutomationDefinition) => { plans.push(definition); } },
		localGit: {
			...base.localGit, readRepositoryContexts: async (directory: { sessionId: string; path: string; }) => {
				calls.push(`repos:${directory.sessionId}:${directory.path}`);
				return [{ id: 'same-repo', label: 'Repo', path: '', rootPath: '/historical', head: { type: 'branch', name: 'feature', objectId: 'a'.repeat(40) }, remotes: [{ name: 'origin', identity: { provider: 'github', host: 'github.com', owner: 'team', repository: 'repo' } }] }];
			}
		},
		github: {
			...base.github,
			listPullRequests: async () => ({ items: [], nextPage: null }),
			listSessionPullRequests: async () => recorded ? [{ ...recorded, artifactId: 'a'.repeat(32) }] : [],
			listAccounts: async () => [{ id: 'account', host: 'github.com', login: 'user', status: 'ready' as const, credentialRevision: 1n }],
			readRepository: async () => ({ defaultBranch: 'main', fullName: 'team/repo', allowMergeCommit: true, allowSquashMerge: true, allowRebaseMerge: false, allowAutoMerge: false }),
			createPullRequest: async () => { calls.push('create'); return { number: 7, url: 'https://github.com/team/repo/pull/7', headCommit: 'a'.repeat(40) } as never; },
			attachSessionPullRequest: async (sessionId: string, reference: GitHubPullRequestReference) => {
				calls.push(`attach:${sessionId}`);
				recorded = reference;
			},
		},
	};
	const session: ISession = createSession({
		sessionId: 'qualified-session', title: 'Remote', status: 'active', nextApprovalMode: 'manual',
		workspace: { authorityId: 'ssh+builder', root: '/source' },
		chats: [
			{ threadId: 'root', status: 'active', origin: { type: 'root' }, workspace: { authorityId: 'ssh+builder', root: '/root-worktree' } },
			{ threadId: 'qualified-thread', status: 'active', origin: { type: 'fork', parentThreadId: 'root', parentSequence: 1 }, workspace: { authorityId: 'ssh+builder', root: '/historical' } },
		],
	});
	const scope: ISessionProviderScope = {
		providerId: 'remote', services: { host } as unknown as ISessionProviderServices, thread: base.thread,
		identity: value => `qualified-${value}`, backendIdentity: value => { if (value === 'qualified-thread') return 'same-thread'; assert.equal(value, session.sessionId); return 'same-session'; },
		assertCurrent: () => { if (retired) throw new CancellationError(); },
	};
	const instantiation = {
		createInstance: (_constructor: unknown, value: ICreatePullRequestWidgetOptions) => {
			options = value;
			return { domNode: document.createElement('form'), focus: () => { }, ready: Promise.resolve(), ...toDisposable(() => { }) };
		}
	} as unknown as IInstantiationService;
	const created: [string, boolean][] = [];
	const view = new CreatePullRequestContextView(instantiation,
		{ _serviceBrand: undefined, container: document.body, show: () => true, hide: () => { }, layout: () => { } } as IContextViewService,
		{ ...testSessionPanes({ code: () => ({ kind: 'session', active: { session, threadId: 'qualified-thread' } }) }), onDidChange: Event.None } as unknown as ISessionsService,
		{} as IQuickInputService,
		{ getScope: () => scope, onDidChangeScopes: Event.None } as unknown as ISessionProviderScopeService,
		{ info: () => { }, error: () => { } } as unknown as INotificationService,
		{ notifyCreatePullRequestInvoked: (id: string, draft: boolean) => created.push([id, draft]) } as unknown as ISessionsGitHubService);
	return { [Symbol.dispose]: () => view.dispose(), view, calls, plans, created, get recorded() { return recorded; }, retire: () => { retired = true; }, get creation() { assert.ok(options); return options.creation; } };
}

test('PR creation captures the selected remote Thread checkout and attaches the result through its raw backend identity', async () => {
	using context = fixture();
	await context.view.show(document.body);
	const details = await context.creation.prepare(CancellationToken.None);
	await context.creation.create({ title: 'Remote change', description: '', draft: false, expectedContext: details.context });
	assert.deepEqual(context.calls, ['repos:same-session:/historical', 'repos:same-session:/historical', 'create', 'attach:same-session']);
	assert.deepEqual(context.created, [['qualified-session', false]]);
	assert.deepEqual(context.recorded, { repository: { host: 'github.com', owner: 'team', name: 'repo' }, number: 7, isArtifact: true });
});

test('PR creation never falls back to another checkout when the selected repository disappears', async () => {
	using context = fixture();
	await assert.rejects(context.view.show(document.body, 'removed-repository'), /No Git repository/);
	assert.deepEqual(context.calls, ['repos:same-session:/historical']);
});

test('a retired PR scope cannot dispatch a write through a replacement host', async () => {
	using context = fixture();
	await context.view.show(document.body);
	const details = await context.creation.prepare(CancellationToken.None);
	context.retire();
	await assert.rejects(context.creation.create({ title: 'Old change', description: '', draft: false, expectedContext: details.context }), { name: 'CancellationError' });
	assert.deepEqual(context.calls, ['repos:same-session:/historical']);
});

test('Agent Merge from the PR form scopes both submission paths to the selected Thread and the actual artifact', async () => {
	using context = fixture();
	await context.view.show(document.body);
	const details = await context.creation.prepare(CancellationToken.None);
	assert.equal(details.autoMergeAllowed, false);
	assert.equal(details.supportsAgentMerge, true);
	const options = { draft: false, title: 'Review', description: '', agentMerge: 'never' as const, expectedContext: details.context };
	await context.creation.prepareChatRequest!('Create from the agent', options, 'form-command');
	await context.creation.create(options);
	const binding = {
		host: 'github.com', owner: 'team', repository: 'repo', accountId: 'account', credentialRevision: '1',
		agentMerge: { headRepository: 'team/repo', headBranch: 'feature', baseBranch: 'main', approvedHead: 'a'.repeat(40), mergePullRequest: 'never' }
	};
	assert.deepEqual(context.plans.map(plan => plan.condition), [
		{ type: 'gitHubPullRequestCreation', ...binding, commandId: 'form-command' },
		{ type: 'gitHubChecks', ...binding, number: 7, artifactId: 'a'.repeat(32) },
	]);
	for (const plan of context.plans) {
		assert.equal(plan.directory, '/historical');
		assert.deepEqual(plan.session, { type: 'continue', sessionId: 'same-session', threadId: 'same-thread' });
	}
});
