import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService, type IStorageValueChangeEvent, type StorageScope, type StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ISymphonyBackendService, type ISymphonyBackend, type ISymphonyProjectCatalog, type SymphonyConversation, type SymphonyProjectRecord, type SymphonySnapshot, type SymphonyWorkflow } from '../../../../../platform/symphony/common/symphonyService.js';
import { computePullRequestIcon } from '../../../../../workbench/common/chatPullRequest.js';
import { TestNotificationService } from '../../../../../workbench/services/notification/test/common/testNotificationService.js';
import { accessibleIssues } from '../../browser/symphonyBoard.js';
import { defaultDisplay, displayPropertyLabels, readDisplay, sameDisplay } from '../../browser/symphonyDisplay.js';
import { issueActions, issueTarget, issueTextChanges, type IssueAction } from '../../browser/symphonyIssueActions.js';
import { issueBlocks, layoutIssues } from '../../browser/symphonyIssueLayout.js';
import { configurableSources, githubRepository, issueColumn, projectIssueCounts, projectIssues, pullSources, sortedProjects, SymphonyService, syncIntervals } from '../../browser/symphonyService.js';

const workflow = (id: string, directory: string): SymphonyWorkflow => ({
	id, directory, planFirst: false, tracker: 'local',
	customAutomation: false, requiredLabels: [], enabled: true, autoDispatch: false, pullRequested: false, error: undefined,
});
const conversation = (id: string, workflowId = 'workflow'): SymphonyConversation => ({
	id, workflowId, identifier: id, title: id, status: 'running', stage: 'inProgress',
	issueUrl: undefined, issueState: undefined, labels: [], priority: undefined, sessionId: id, threadId: id,
	tokens: 15, tokensComplete: true, durationMs: 1000, error: undefined,
});
const projectRecord = (id: string, name: string, ...directories: string[]): SymphonyProjectRecord => ({
	id, name, description: '', repositoryUrls: [], revision: 1, createdAtMs: 0, updatedAtMs: 0, archived: false, sourceFolders: directories.map(URI.file),
});
function backend(read: () => Promise<SymphonySnapshot>, messages: ISymphonyBackend['messages'], projects?: Partial<ISymphonyProjectCatalog>, onDidChange = Event.None): ISymphonyBackend {
	return { onDidChange, projects: projects as ISymphonyProjectCatalog | undefined, read, messages, readIssue: async () => assert.fail(), updateIssue: async () => assert.fail(), publish: async () => assert.fail(), submit: async () => conversation('new'), control: async () => { }, enable: async () => { }, updateIssueSetting: async () => { }, pull: async () => { } };
}

suite('Built-in Symphony presentation', () => {
	test('sync choices omit the old five-minute interval and preserve supported overrides', () => {
		assert.deepEqual(syncIntervals(5), [10, 15, 30, 60]);
		assert.deepEqual(syncIntervals(30), [10, 15, 30, 60]);
		assert.deepEqual(syncIntervals(20), [10, 15, 20, 30, 60]);
	});

	test('GitHub actions follow each viewer permission and keep the selected issue state distinct from task controls', async () => {
		const editor = {
			revision: 'v1', title: 'Fix', body: 'first\r\nsecond', state: 'open', labels: [], assignees: [],
			canEdit: false, canClose: false, canReopen: false, canLabel: false, canAssign: false,
		} as const;
		const invoked: IssueAction[] = [];
		const run = async (action: IssueAction) => { invoked.push(action); };
		assert.deepEqual(issueActions(editor, run).map(item => item.label), ['Open on GitHub']);
		const triage = { ...editor, canClose: true, canReopen: true, canAssign: true, canLabel: true };
		for (const action of issueActions(triage, run)) await action.run();
		assert.deepEqual(invoked, ['open', 'close', 'labels', 'assignees']);
		invoked.length = 0;
		for (const action of issueActions({ ...editor, state: 'closed', canEdit: true, canReopen: true }, run)) await action.run();
		assert.deepEqual(invoked, ['open', 'reopen', 'edit']);
		assert.deepEqual(issueTextChanges(editor, 'Fixed', 'first\nsecond'), { title: 'Fixed' });
		assert.deepEqual(issueTextChanges(editor, ' Fix ', ''), { body: '' });
	});

	test('only offers editing for tracked issues owned by this project and a still-linked repository', () => {
		const projectRecordWithRepo = { ...projectRecord('p', 'Project'), repositoryUrls: ['git@github.com:Team/Repo.git'] };
		const project = {
			id: 'project:p', projectRecord: projectRecordWithRepo, workflows: [
				{ ...workflow('tracker', '/one'), tracker: 'github' as const, repository: 'team/repo' },
			]
		};
		const item = { ...conversation('card', 'tracker'), projectId: 'p', issueState: 'open' };
		assert.deepEqual(issueTarget(project, item), { id: 'card', projectId: 'p', repository: { host: 'github.com', owner: 'team', name: 'repo' } });
		assert.equal(issueTarget(project, { ...item, projectId: 'other' }), undefined);
		assert.equal(issueTarget(project, { ...item, projectId: undefined }), undefined);
		assert.equal(issueTarget(project, { ...item, issueState: undefined }), undefined);
		assert.equal(issueTarget({ ...project, projectRecord: projectRecord('p', 'Project') }, item), undefined);
	});

	test('distinguishes local backlog and acceptance from queued, interrupted and tracked work', () => {
		const local = conversation('local');
		assert.equal(issueColumn({ ...local, stage: 'todo', status: 'paused' }), 'backlog');
		assert.equal(issueColumn({ ...local, stage: 'todo', status: 'pending' }), 'todo');
		assert.equal(issueColumn({ ...local, stage: 'todo', status: 'paused', issueState: 'Open' }), 'todo');
		assert.equal(issueColumn({ ...local, stage: 'todo', status: 'paused', issueState: 'Open', backlog: true }), 'backlog');
		assert.equal(issueColumn({ ...local, stage: 'attention', status: 'paused' }), 'attention');
		assert.equal(issueColumn({ ...local, stage: 'attention', status: 'retrying' }), 'attention');
		const finished = { ...local, stage: 'inReview', status: 'completed' } as const;
		assert.equal(issueColumn(finished), 'humanReview');
		assert.equal(issueColumn({ ...finished, issueState: 'Human Review' }), 'humanReview');
		assert.equal(issueColumn({ ...finished, issueState: 'In Review' }), 'inReview');
		assert.equal(issueColumn({ ...finished, issueState: 'Custom review' }), 'inReview');
		assert.equal(issueColumn({ ...finished, stage: 'done' }), 'done');
	});

	test('creates a Symphony project before the first issue and follows its name and folders across reloads', async () => {
		const stored = new Map<string, string>();
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: (key: string) => stored.get(key), store: (key: string, value: string) => stored.set(key, value) } as unknown as IStorageService;
		using changed = new Emitter<void>();
		let catalog: SymphonyProjectRecord[] = [];
		let reads = 0;
		const projects = {
			list: async () => {
				reads++;
				return catalog;
			},
			create: async (id, details) => {
				const project = { ...projectRecord(id, details.name), ...details };
				catalog = [project];
				return project;
			},
		} satisfies Partial<ISymphonyProjectCatalog>;
		let snapshot: SymphonySnapshot = { workflows: [workflow('standalone', '/standalone')], conversations: [conversation('unassigned', 'standalone')] };
		const api = backend(async () => snapshot, async id => ({ conversation: conversation(id), description: '', messages: [] }), projects, changed.event);
		using services = new InstantiationService();
		services.registerInstance(ISymphonyBackendService, api);
		using notifications = new TestNotificationService();
		services.registerInstance(INotificationService, notifications);
		services.registerInstance(IStorageService, storage);
		using service = services.createInstance(SymphonyService);
		await service.refresh();
		assert.deepEqual(service.state.get().projects, []);
		assert.equal(service.state.get().canCreateProject, true);
		assert.equal(service.state.get().selected, undefined);
		await service.createProject('delivery', { name: 'Delivery', description: '', repositoryUrls: [], sourceFolders: [] });
		assert.equal(service.state.get().project?.projectRecord?.name, 'Delivery');
		assert.deepEqual(service.state.get().project?.workflows, []);
		await service.refresh();
		assert.equal(reads, 2, 'polling reuses the project catalog');
		catalog = [
			{ ...catalog[0], name: 'Release', sourceFolders: [URI.file('/one'), URI.file('/two')] },
		];
		snapshot = { workflows: [workflow('one', '/one'), workflow('two', '/two'), workflow('other', '/other')], conversations: [] };
		using watching = service.watch();
		await service.refresh();
		changed.fire();
		await service.refresh();
		assert.deepEqual(service.state.get().projects.map(project => project.projectRecord.name), ['Release']);
		assert.deepEqual(service.state.get().project?.workflows.map(item => item.id), ['one', 'two']);
		assert.equal(service.state.get().project?.directory, URI.file('/one').fsPath);
		using reopened = services.createInstance(SymphonyService);
		await reopened.refresh();
		assert.equal(reopened.state.get().project?.projectRecord?.id, 'delivery');
		reopened.selectProject(undefined);
		await reopened.refresh();
		assert.equal(reopened.state.get().project, undefined);
		using onList = services.createInstance(SymphonyService);
		await onList.refresh();
		assert.equal(onList.state.get().project, undefined);
		assert.deepEqual(onList.state.get().projects.map(project => project.id), ['project:delivery']);
	});

	test('does not select an issue without project access and rechecks access on reconnect', async () => {
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: () => undefined, store: () => { } } as unknown as IStorageService;
		using changed = new Emitter<void>();
		let available = false;
		let reads = 0;
		const host = backend(async () => ({ workflows: [workflow('standalone', '/standalone')], conversations: [conversation('unassigned', 'standalone')] }), async () => assert.fail(), {
			list: async () => { reads++; return []; },
		}, changed.event);
		const api: ISymphonyBackend = {
			...host,
			get projects() { return available ? host.projects : undefined; },
		};
		using notifications = new TestNotificationService();
		using service = new SymphonyService(api, storage, notifications);
		using watching = service.watch();
		await service.refresh();
		await service.refresh();
		assert.equal(reads, 0);
		assert.equal(service.state.get().loaded, true);
		assert.equal(service.state.get().canCreateProject, false);
		assert.equal(service.state.get().project, undefined);
		assert.equal(service.state.get().selected, undefined);
		assert.equal(service.state.get().error, undefined);
		available = true;
		changed.fire();
		await service.refresh();
		assert.equal(service.state.get().canCreateProject, true);
		assert.equal(service.state.get().error, undefined);
		assert.equal(reads, 1);
	});

	test('publishes selected project issues once and retries only the failed local issue', async () => {
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: () => undefined, store: () => { } } as unknown as IStorageService;
		const project = { ...projectRecord('delivery', 'Delivery', '/work'), repositoryUrls: ['git@github.com:Team/Repo.git'] };
		const issues: SymphonyConversation[] = [
			...['first', 'second', 'third'].map(id => ({ ...conversation(id), projectId: project.id })),
			{ ...conversation('foreign'), projectId: 'other' }, conversation('unowned'),
			{ ...conversation('remote'), projectId: project.id, issueState: 'open' },
		];
		const api = backend(async () => ({ workflows: [workflow('workflow', '/work')], conversations: [...issues] }),
			async id => ({ conversation: issues.find(item => item.id === id)!, description: '', messages: [] }),
			{ list: async () => [project] });
		const requests: string[] = [];
		api.publish = async (owner, id, repo) => {
			assert.equal(owner, project.id);
			assert.equal(repo, 'team/repo');
			requests.push(id);
			if (id === 'second' && requests.length === 2) throw new Error('Denied');
			const index = issues.findIndex(item => item.id === id);
			return issues[index] = { ...issues[index], identifier: repo + '#' + requests.length, issueState: 'open' };
		};
		using notifications = new TestNotificationService();
		using service = new SymphonyService(api, storage, notifications);
		await service.refresh();
		service.selectProject('project:delivery');
		const results: unknown[] = [];
		const record = (result: unknown) => results.push(result);
		assert.equal(await service.publish(project.id, 'team/other', ['first'], result => assert.ok('error' in result)), false);
		assert.equal(await service.publish(project.id, 'team/repo', ['first', 'second', 'first', 'third'], record), false);
		assert.deepEqual(requests, ['first', 'second', 'third']);
		assert.deepEqual(results, [{ id: 'first', identifier: 'team/repo#1' }, { id: 'second', error: 'Denied' }, { id: 'third', identifier: 'team/repo#3' }]);
		assert.equal(service.state.get().selected, 'first');
		assert.equal(service.state.get().conversations[1].issueState, undefined);
		assert.equal(await service.publish(project.id, 'team/repo', ['first', 'foreign', 'unowned', 'remote'], record), false);
		assert.equal(await service.publish(project.id, 'team/repo', ['second'], record), true);
		assert.deepEqual(requests, ['first', 'second', 'third', 'second']);
		assert.equal(service.state.get().conversations[1].identifier, 'team/repo#4');
	});

	test('keeps the accepted issue and reports a folder update failure without submitting twice', async () => {
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: () => undefined, store: () => { } } as unknown as IStorageService;
		const project = projectRecord('delivery', 'Delivery');
		const projects = {
			list: async () => [project], read: async () => project,
			addSourceFolder: async () => { throw new Error('Folder update failed'); },
		} satisfies Partial<ISymphonyProjectCatalog>;
		let submissions = 0;
		const issue = conversation('first');
		const api = backend(async () => submissions
			? { workflows: [workflow('workflow', '/canonical')], conversations: [issue] }
			: { workflows: [], conversations: [] }, async () => ({ conversation: issue, description: '', messages: [] }), projects);
		api.submit = async (_directory, _title, _prompt, _mode, owner) => { assert.equal(owner, project.id); submissions++; return issue; };
		using notifications = new TestNotificationService();
		using service = new SymphonyService(api, storage, notifications);
		await service.refresh();
		service.selectProject('project:delivery');
		assert.equal(await service.submit({ directory: '/source', template: 'maintenance' }, 'First', '', 'backlog', project.id), true);
		await service.refresh();
		assert.equal(submissions, 1);
		assert.equal(service.state.get().selected, undefined);
		assert.equal(service.state.get().project?.projectRecord.id, project.id);
		assert.deepEqual(service.state.get().conversations, [issue]);
		assert.match(service.state.get().error!, /Folder update failed/u);
	});

	test('only links validated pull sources and reuses the project directory', async () => {
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: () => undefined, store: () => { } } as unknown as IStorageService;
		let project = projectRecord('one', 'One');
		const api = backend(async () => ({ workflows: [], conversations: [] }), async () => assert.fail(), {
			list: async () => [project],
			edit: async (record, details) => project = { ...record, ...details, revision: record.revision + 1 },
		});
		using notifications = new TestNotificationService();
		using service = new SymphonyService(api, storage, notifications);
		await service.refresh();
		const target = { repository: 'ash/repo', directory: '/project', requiredLabels: ['documentation'] };
		api.pull = async () => { throw new Error('Invalid folder'); };
		assert.equal(await service.pull(project, target), false);
		assert.deepEqual(notifications.model.getNotifications().map(item => item.message), ['Invalid folder']);
		assert.equal(service.state.get().error, undefined);
		assert.deepEqual(project.sourceFolders, []);
		assert.deepEqual(project.repositoryUrls, []);
		api.pull = async (request, owner) => { assert.deepEqual(request, target); assert.equal(owner, project.id); };
		assert.equal(await service.pull(project, target), true);
		assert.deepEqual(project.sourceFolders, [URI.file('/project')]);
		assert.deepEqual(project.repositoryUrls, ['https://github.com/ash/repo']);
		assert.equal(await service.pull(project, target), true);
		assert.equal(project.revision, 2);
	});

	test('only the requesting window notifies once per failed pull, including fast failures and retries', async () => {
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: () => undefined, store: () => { } } as unknown as IStorageService;
		const repository = 'ash/repo';
		const project = { ...projectRecord('one', 'One', '/project'), repositoryUrls: ['https://github.com/' + repository] };
		const source: SymphonyWorkflow = { ...workflow('github', '/project'), tracker: 'github', repository, projectId: project.id };
		let current: SymphonyWorkflow = { ...source, pullError: 'Earlier failure' };
		const api = backend(async () => ({ workflows: [current], conversations: [] }), async () => assert.fail(), { list: async () => [project] });
		using notifications = new TestNotificationService();
		const errors: string[] = [];
		notifications.error = message => errors.push(String(message));
		using service = new SymphonyService(api, storage, notifications);
		using other = new SymphonyService(api, storage, notifications);
		await service.refresh();
		service.selectProject('project:one');
		api.pull = async () => { current = { ...source, pullRequested: true }; };
		assert.equal(await service.pull(project, { repository, directory: '/project', requiredLabels: [] }), true);
		service.selectProject(undefined);
		assert.deepEqual(errors, []);
		current = { ...source, pullError: 'Rate limited' };
		await other.refresh();
		assert.deepEqual(errors, []);
		await service.refresh();
		await service.refresh();
		assert.deepEqual(errors, ['ash/repo: Rate limited']);
		assert.equal(service.state.get().workflows[0].error, undefined);
		api.pull = async () => { current = { ...source, pullError: 'Timed out' }; };
		assert.equal(await service.pull(project, { workflowId: source.id }), true);
		assert.deepEqual(errors, ['ash/repo: Rate limited', 'ash/repo: Timed out']);
		api.pull = async () => { current = { ...source }; };
		assert.equal(await service.pull(project, { workflowId: source.id }), true);
		current = { ...source, error: 'Scheduled sync failed' };
		await service.refresh();
		assert.equal(service.state.get().workflows[0].error, 'Scheduled sync failed');
		assert.equal(errors.length, 2);
	});

	test('recognizes GitHub remotes, de-duplicates imported sources and isolates projects sharing a folder', async () => {
		assert.equal(githubRepository('git@github.com:Ash/Repo.git'), 'ash/repo');
		assert.equal(githubRepository('ssh://git@github.com/ash/repo/'), 'ash/repo');
		for (const url of ['https://github.com.example.org/ash/repo', 'https://gitlab.com/ash/repo', 'https://github.com/ash/repo/issues', 'https://github.com/../repo']) {
			assert.equal(githubRepository(url), undefined);
		}
		const source = { ...workflow('git', '/shared'), tracker: 'github' as const, repository: 'ash/repo' };
		const one = { ...projectRecord('one', 'One', '/shared'), repositoryUrls: ['https://github.com/Ash/Repo', 'git@github.com:ASH/repo.git', 'https://github.com/ash/second'] };
		const two = projectRecord('two', 'Two', '/shared');
		const api = backend(async () => ({ workflows: [source], conversations: [] }), async () => assert.fail(), { list: async () => [one, two] });
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: () => undefined, store: () => { } } as unknown as IStorageService;
		using notifications = new TestNotificationService();
		using service = new SymphonyService(api, storage, notifications);
		await service.refresh();
		const projects = service.state.get().projects;
		assert.deepEqual(pullSources(projects[0]).map(item => item.label), ['ash/repo', 'ash/second']);
		assert.deepEqual(projects[1].workflows, []);
		const jobs = [one, two].map(project => ({ ...conversation(project.id), projectId: project.id, workflowId: source.id }));
		const legacy = { ...conversation('legacy'), workflowId: source.id };
		assert.deepEqual(projectIssues([...jobs, legacy], projects[0]), [jobs[0], legacy]);
		assert.deepEqual(projectIssues([...jobs, legacy], projects[1]), [jobs[1]]);
		const counts = projectIssueCounts(projects, [
			...jobs, legacy,
			{ ...jobs[0], stage: 'todo', status: 'paused' },
			{ ...jobs[0], stage: 'todo', status: 'pending' },
			{ ...jobs[0], stage: 'attention' },
			{ ...jobs[0], stage: 'done' },
			{ ...jobs[1], stage: 'inReview' },
			{ ...jobs[1], stage: 'inReview', issueState: 'In Review' },
			{ ...jobs[1], pendingPlanTurnId: 'plan' },
		]);
		assert.deepEqual(counts.get(one.id), { pending: 3, running: 2, review: 0 });
		assert.deepEqual(counts.get(two.id), { pending: 0, running: 1, review: 2 });
	});

	test('only offers connected project repositories for sync settings', () => {
		const record = { ...projectRecord('one', 'One', '/project'), repositoryUrls: ['https://github.com/ash/other'] };
		const source = {
			...workflow('repo', '/project'), projectId: record.id, tracker: 'github' as const, repository: 'ash/repo',
			automation: { autoDispatch: true, maxConcurrentAgents: 3 },
		};
		const project = { id: 'project:one', projectRecord: record, directory: '/project', workflows: [workflow('local', '/project'), source] };
		assert.deepEqual(configurableSources(project), [source]);
		assert.deepEqual(pullSources(project), [{ label: 'ash/repo', workflow: source }, { label: 'ash/other', workflow: undefined }]);
	});

	test('submits built-in development to its project and approves the pending plan', async () => {
		const first = projectRecord('one', 'One', '/project');
		const second = projectRecord('two', 'Two', '/project');
		const source = { ...workflow('development', '/project'), projectId: first.id, planFirst: true };
		const issue = {
			...conversation('new', source.id), projectId: first.id, stage: 'inReview' as const, status: 'paused' as const,
			issueState: 'open', pendingPlanTurnId: 'plan-1'
		};
		const api = backend(async () => ({ workflows: [source], conversations: [issue] }), async () => ({ conversation: issue, description: '', messages: [] }), {
			list: async () => [first, second],
			read: async () => first,
		});
		const commands: unknown[] = [];
		api.submit = async (...args) => { commands.push(args); return issue; };
		api.control = async (...args) => { commands.push(args); };
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: () => undefined, store: () => { } } as unknown as IStorageService;
		using notifications = new TestNotificationService();
		using service = new SymphonyService(api, storage, notifications);
		await service.refresh();
		assert.deepEqual(service.state.get().projects.map(p => p.workflows), [[source], []]);
		assert.equal(issueColumn(issue), 'humanReview');
		const target = { directory: source.directory, template: 'development' } as const;
		await service.submit(target, 'Export', '', 'queue', first.id);
		await service.control(issue.id, 'run', issue.pendingPlanTurnId);
		assert.deepEqual(commands, [[target, 'Export', '', 'queue', first.id], [issue.id, 'run', 'plan-1']]);
	});

	test('groups workflows under saved projects and ignores legacy directory and workflow preferences', async () => {
		const stored = new Map<string, string>([
			['sessions.symphony.workflowId', 'first'],
			['sessions.symphony.projectDirectory', '/one/project'],
			['sessions.symphony.pinned./one/project', 'true'],
		]);
		const storage = {
			keys: () => [...stored.keys()], onDidChangeValue: Event.None, get: (key: string) => stored.get(key),
			store: (key: string, value: string | undefined) => value === undefined ? stored.delete(key) : stored.set(key, value),
			remove: (key: string) => stored.delete(key),
		} as unknown as IStorageService;
		const first = workflow('first', '/one/project');
		const builtin = workflow('builtin', '/one/project');
		const second = workflow('second', '/two/project');
		const github = { ...workflow('github', '/one/project'), projectId: 'one', repository: 'ash/repo', tracker: 'github' as const };
		let snapshot: SymphonySnapshot = {
			workflows: [first, builtin, second],
			conversations: [conversation('one', first.id), { ...conversation('local', builtin.id), projectId: 'one' }, conversation('two', second.id)],
		};
		const one = projectRecord('one', 'one', first.directory);
		const two = projectRecord('two', 'two', second.directory);
		let catalog = [one, two];
		const updateArchive = async (project: SymphonyProjectRecord, archived: boolean) => {
			const updated = { ...project, archived, revision: project.revision + 1 };
			catalog = catalog.map(item => item.id === project.id ? updated : item);
			return updated;
		};
		const api = backend(async () => snapshot, async id => ({ conversation: snapshot.conversations.find(item => item.id === id)!, description: id, messages: [] }), {
			list: async () => catalog,
			read: async () => one,
			archive: project => updateArchive(project, true),
			restore: project => updateArchive(project, false),
			delete: async project => {
				if (!catalog.some(item => item.id === project.id && item.revision === project.revision)) throw new Error('stale revision');
				catalog = catalog.filter(item => item.id !== project.id);
				snapshot = {
					workflows: snapshot.workflows.filter(item => item.projectId !== project.id),
					conversations: snapshot.conversations.filter(item => item.projectId !== project.id),
				};
			},
		});
		api.pull = async () => { snapshot = { ...snapshot, workflows: [...snapshot.workflows, github] }; };
		using notifications = new TestNotificationService();
		using service = new SymphonyService(api, storage, notifications);
		const currentIssues = () => {
			const state = service.state.get();
			return projectIssues(state.conversations, state.project).map(item => item.id);
		};
		await service.refresh();
		assert.equal(service.state.get().projects.length, 2);
		assert.deepEqual(service.sidebarPreferences.get().pinned, []);
		assert.equal(service.state.get().project, undefined);
		assert.deepEqual(currentIssues(), []);
		service.selectProject('project:one');
		assert.equal(service.state.get().project?.directory, URI.file(first.directory).fsPath);
		assert.deepEqual(currentIssues(), ['one', 'local']);

		service.selectProject('project:two');
		assert.equal(service.state.get().selected, 'two');
		assert.equal(service.state.get().description, '');
		await service.refresh();
		assert.deepEqual(currentIssues(), ['two']);
		service.selectProject('project:one');
		assert.equal(await service.pull(one, { workflowId: github.id }), true);
		assert.deepEqual(service.state.get().project?.workflows.map(workflow => workflow.id), ['github', 'first', 'builtin']);

		using reopened = new SymphonyService(api, storage, notifications);
		await reopened.refresh();
		assert.equal(reopened.state.get().project?.directory, URI.file(first.directory).fsPath);
		assert.equal(await reopened.archiveProject(one), true);
		assert.equal(reopened.state.get().project, undefined);
		assert.equal(reopened.state.get().selected, undefined);
		assert.equal(await reopened.archiveProject(two), true);
		assert.equal(reopened.state.get().project, undefined);
		assert.equal(reopened.state.get().canCreateProject, true);
		assert.deepEqual(projectIssues(reopened.state.get().conversations, reopened.state.get().project), []);
		assert.deepEqual(reopened.state.get().conversations.map(item => item.id), ['one', 'local', 'two']);
		assert.deepEqual(reopened.state.get().archivedProjects.map(project => project.id), ['one', 'two']);
		assert.equal(await reopened.restoreProject(reopened.state.get().archivedProjects[0]), true);
		assert.equal(reopened.state.get().project, undefined);
		reopened.selectProject('project:one');
		assert.equal(reopened.state.get().selected, 'one');
		assert.deepEqual(reopened.state.get().archivedProjects.map(project => project.id), ['two']);
		reopened.setProjectPinned('project:one', true);
		assert.equal(await reopened.deleteProject(one), false, 'stale deletion leaves the project and its pin intact');
		assert.equal(reopened.state.get().project?.id, 'project:one');
		assert.ok(stored.has('sessions.symphony.projectPin.project:one'));
		assert.equal(await reopened.deleteProject(reopened.state.get().project!.projectRecord), true);
		assert.equal(stored.has('sessions.symphony.projectPin.project:one'), false);
		assert.equal(reopened.state.get().project, undefined);
		assert.equal(reopened.state.get().selected, undefined);
		assert.deepEqual(reopened.state.get().projects, []);
		assert.deepEqual(reopened.state.get().archivedProjects.map(project => project.id), ['two']);
		assert.deepEqual(reopened.state.get().conversations.map(item => item.id), ['one', 'two'], 'only owned issues are removed');
	});

	test('project cards and sidebar keep pinned projects first for each sort order', () => {
		const projects = ['Bravo', 'Alpha', 'Charlie'].map((name, index) => ({
			id: 'project:' + name, workflows: [],
			projectRecord: { ...projectRecord(name, name), createdAtMs: 3 - index, updatedAtMs: index },
		}));
		const names = (sortOrder: 'created' | 'updated' | 'name', query = '') => sortedProjects(projects, {
			pinned: ['project:Charlie'], sortOrder,
		}, query).map(project => project.projectRecord.name);
		assert.deepEqual(names('name', 'al'), ['Alpha']);
		assert.deepEqual(names('name', 'missing'), []);
		assert.deepEqual(names('name'), ['Charlie', 'Alpha', 'Bravo']);
		assert.deepEqual(names('updated'), ['Charlie', 'Alpha', 'Bravo']);
		assert.deepEqual(names('created'), ['Charlie', 'Bravo', 'Alpha']);
		assert.deepEqual(projects.map(project => project.projectRecord.name), ['Bravo', 'Alpha', 'Charlie']);
	});

	test('returning to Projects ignores pending messages and only reopens the issue on selection', async () => {
		const stored = new Map<string, string>();
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: (key: string) => stored.get(key), store: (key: string, value: string) => stored.set(key, value) } as unknown as IStorageService;
		const first = { ...conversation('first'), projectId: 'delivery' };
		const second = { ...conversation('second'), projectId: 'delivery' };
		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<void>();
		let reads = 0;
		const api = backend(async () => ({ workflows: [], conversations: [first, second] }), async () => {
			reads++;
			await started.complete();
			await pending.p;
			return { conversation: second, description: 'Details', messages: [] };
		}, { list: async () => [projectRecord('delivery', 'Delivery')] });
		using notifications = new TestNotificationService();
		using service = new SymphonyService(api, storage, notifications);
		await service.refresh();
		assert.equal(reads, 0);
		service.selectProject('project:delivery');
		service.select('second');
		await started.p;
		service.selectProject(undefined);
		await pending.complete();
		await service.refresh();
		assert.equal(service.state.get().description, '');
		assert.equal(service.state.get().selected, undefined);
		await service.refresh();
		assert.equal(reads, 1);
		service.selectProject('project:delivery');
		assert.equal(service.state.get().selected, 'second');
		await service.refresh();
		assert.equal(service.state.get().description, 'Details');
	});

	test('a late message read cannot cross project selection', async () => {
		const stored = new Map<string, string>();
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: (key: string) => stored.get(key), store: (key: string, value: string) => stored.set(key, value) } as unknown as IStorageService;
		const readingPrevious = new DeferredPromise<void>();
		const previous = new DeferredPromise<Awaited<ReturnType<ISymphonyBackend['messages']>>>();
		const second = new DeferredPromise<void>();
		const first = workflow('first', '/one');
		const next = workflow('next', '/two');
		const api = backend(async () => ({ workflows: [first, next], conversations: [conversation('one', first.id), conversation('two', next.id)] }), async id => {
			if (id === 'one') {
				void readingPrevious.complete();
				return previous.p;
			}
			await second.complete(); return { conversation: conversation(id, next.id), description: 'Second task', messages: [{ id: 'two-message', role: 'assistant', text: 'Second' }] };
		}, { list: async () => [projectRecord('one', 'one', first.directory), projectRecord('two', 'two', next.directory)] });
		using notifications = new TestNotificationService();
		using service = new SymphonyService(api, storage, notifications);
		stored.set('sessions.symphony.projectId', 'one');
		const refresh = service.refresh();
		await readingPrevious.p;
		service.selectProject('project:two');
		await previous.complete({ conversation: conversation('one', first.id), description: 'First task', messages: [] });
		await refresh;
		await second.p;
		await service.refresh();
		assert.equal(service.state.get().selected, 'two');
		assert.equal(service.state.get().description, 'Second task');
		assert.equal(service.state.get().messages[0].text, 'Second');
	});

	test('unavailable hosts show a useful state without starting another transport', async () => {
		const stored = new Map<string, string>();
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: (key: string) => stored.get(key), store: (key: string, value: string) => stored.set(key, value) } as unknown as IStorageService;
		using notifications = new TestNotificationService();
		using service = new SymphonyService(undefined, storage, notifications);
		await service.refresh();
		assert.equal(service.available, false);
		assert.match(service.state.get().error!, /App Server/u);
	});

	test('a failed command remains visible and does not erase existing totals', async () => {
		const stored = new Map<string, string>();
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: (key: string) => stored.get(key), store: (key: string, value: string) => stored.set(key, value) } as unknown as IStorageService;
		const api = backend(async () => ({ workflows: [], conversations: [conversation('one')] }), async () => ({ conversation: conversation('one'), description: '', messages: [] }));
		api.control = async () => { throw new Error('Could not stop'); };
		using notifications = new TestNotificationService();
		using service = new SymphonyService(api, storage, notifications);
		await service.refresh();
		await service.control('one', 'pause');
		await service.refresh();
		assert.match(service.state.get().error!, /Could not stop/u);
		assert.equal(service.state.get().conversations[0].tokens, 15);
		assert.equal(service.state.get().loading, false);
	});
});

suite('Symphony issue display', () => {
	const project = { id: 'project:delivery', projectRecord: projectRecord('delivery', 'Delivery'), workflows: [workflow('workflow', '/one')] };
	const review = { ...conversation('ASH-12'), title: 'Review', priority: 1, labels: ['fix', 'review'], assignees: ['Lee', 'Sam'], milestone: 'Beta', stage: 'inReview' } as const;
	const urgent = { ...conversation('ASH-3'), title: 'Urgent', priority: 0, labels: ['fix'], creator: 'Dee', assignees: ['Sam'], parentIssueId: review.id };
	const issues = [review, urgent, conversation('ASH-4')];

	const hideEmpty = { ...defaultDisplay, showEmptyColumns: false };

	test('empty projects show the same status columns before and after the first issue', () => {
		const empty = layoutIssues(project, [], defaultDisplay, '');
		assert.equal(empty.visible, true);
		assert.deepEqual(empty.columns.map(column => column.id), ['backlog', 'todo', 'inProgress', 'attention', 'humanReview', 'inReview', 'done']);
		assert.ok(empty.columns.every(column => column.count === 0));
		assert.equal(issueBlocks(empty, defaultDisplay).filter(block => block.type === 'cell').length, empty.columns.length);
		assert.deepEqual(layoutIssues(project, [urgent], defaultDisplay, '').columns.map(column => column.id), empty.columns.map(column => column.id));
		assert.equal(layoutIssues(undefined, [], defaultDisplay, '').visible, false);
	});

	test('groups development and maintenance issues from one repository by their selected workflow', () => {
		const source = { ...project.workflows[0], tracker: 'github' as const, repository: 'owner/repo' };
		const board = { ...project, workflows: [source] };
		const development = { ...conversation('owner/repo#1'), issueState: 'open', planFirst: true };
		const imported = { ...conversation('owner/repo#2'), issueState: 'open' };
		const display = { ...defaultDisplay, columns: 'workflow' as const };
		const grid = layoutIssues(board, [development, imported], display, '');
		assert.deepEqual(grid.columns.map(column => column.label).sort(), ['Feature development', 'Project maintenance']);
		assert.deepEqual(layoutIssues(board, [development, imported], display, 'feature development').items, [development]);
	});

	test('the accessible view follows all fourteen card properties and skips hidden pull requests', () => {
		const issue = {
			...review, creator: 'Dee', issueState: 'Open', issueUrl: URI.parse('https://github.com/ash-fixture/delivery/issues/12'),
			createdAtMs: Date.UTC(2024, 1), updatedAtMs: Date.UTC(2025, 1), dueAtMs: Date.UTC(2026, 1), statusChangedAtMs: Date.now(),
		};
		const display = { ...hideEmpty, properties: Object.keys(displayPropertyLabels) as (keyof typeof displayPropertyLabels)[] };
		const grid = layoutIssues(project, [issue], display, '');
		const text = accessibleIssues(grid, display, 'Delivery', () => [{
			uri: URI.parse('https://github.com/ash-fixture/delivery/pull/7'), owner: 'ash-fixture', repo: 'delivery', number: 7,
			title: 'Prepare release', state: 'open', status: {}, icon: computePullRequestIcon('open'),
		}]).join('\n');
		for (const value of [
			'ID: ASH-12', 'Status: Open', 'Assignee: Lee, Sam', 'Creator: Dee', 'Priority: P1', 'Project: Delivery',
			'Milestone: Beta', 'Labels: fix, review', 'Links: https://github.com/ash-fixture/delivery/issues/12',
			'Time in status: Less than a minute', 'Pull requests: ash-fixture/delivery #7',
		]) assert.ok(text.includes(value), value);
		assert.match(text, /Created: [^·]*2024/);
		assert.match(text, /Updated: [^·]*2025/);
		assert.match(text, /Due date: [^·]*2026/);
		const hidden = accessibleIssues(grid, { ...display, properties: [] }, 'Delivery', () => assert.fail());
		assert.deepEqual(hidden, ['In review\nReview', 'Hidden columns', 'Show Backlog (0)', 'Show To do (0)',
			'Show In progress (0)', 'Show Needs attention (0)', 'Show Human review (0)', 'Show Done (0)']);
	});

	test('scopes use the board stage and stay independent of grouping and text filters', () => {
		const backlog = { ...conversation('Draft'), stage: 'todo', status: 'paused' } as const;
		const done = { ...conversation('Done'), stage: 'done' } as const;
		const items = [backlog, review, urgent, done];
		const active = { scope: 'active', visibility: new Map<string, boolean>() } as const;
		assert.deepEqual(layoutIssues(project, items, defaultDisplay, '', active).items, [urgent, review]);
		assert.deepEqual(layoutIssues(project, items, { ...defaultDisplay, layout: 'list', columns: 'assignee' }, 'lee', active).items, [review]);
		const drafts = layoutIssues(project, items, defaultDisplay, '', { ...active, scope: 'backlog' });
		assert.deepEqual(drafts.items, [backlog]);
		assert.deepEqual(drafts.hiddenColumns, []);
	});

	test('restored empty columns survive an empty scope when empty columns are disabled', () => {
		const backlog = { ...conversation('Draft'), stage: 'todo', status: 'paused' } as const;
		const active = { scope: 'active', visibility: new Map([['inProgress', true]]) } as const;
		const restored = layoutIssues(project, [backlog], hideEmpty, '', active);
		assert.equal(restored.matched, 0);
		assert.equal(restored.visible, true);
		assert.deepEqual(restored.columns.map(column => column.id), ['inProgress']);
		assert.equal(layoutIssues(project, [], hideEmpty, '', active).visible, true);
		assert.equal(layoutIssues(project, [backlog], hideEmpty, '', { ...active, visibility: new Map() }).visible, false);
	});

	test('hidden statuses keep counts and omit their cards and empty secondary rows', () => {
		const visibility = new Map([['humanReview', false], ['done', true]]);
		const display = { ...hideEmpty, rows: 'assignee' } as const;
		const layout = layoutIssues(project, issues, display, '', { scope: 'all', visibility });
		assert.deepEqual(layout.columns.map(c => c.id), ['inProgress', 'done']);
		assert.equal(layout.hiddenColumns.find(c => c.id === 'humanReview')?.count, 1);
		assert.equal(layout.matched, 3);
		assert.equal(layout.items.length, 2);
		assert.ok(!layout.rows.some(row => row.label === 'Lee'));
		assert.ok(!issueBlocks(layout, display).some(block => block.type === 'cell' && block.items.includes(review)));
		assert.deepEqual(layoutIssues(project, issues, { ...display, layout: 'list' }, 'lee', { scope: 'all', visibility }).items, [review]);
	});

	test('the grid groups multi-valued fields without counting an issue twice in a header', () => {
		const display = { ...defaultDisplay, columns: 'label', rows: 'assignee' } as const;
		const grid = layoutIssues(project, issues, display, '');
		assert.deepEqual(grid.columns.map(c => [c.label, c.count]), [['fix', 2], ['review', 1], ['No label', 1]]);
		assert.deepEqual(grid.rows.map(r => [r.label, r.count]), [['Lee', 1], ['Sam', 2], ['No assignee', 1]]);
		assert.deepEqual(grid.columns[0].cells.get('Sam'), [urgent, review]);
		assert.deepEqual(issueBlocks(grid, display).flatMap(block => block.type === 'cell' ? [block.label] : []),
			['Lee · fix', 'Lee · review', 'Sam · fix', 'Sam · review', 'No assignee · No label']);
		const list = { ...display, layout: 'list', reverseColumns: true } as const;
		const grouped = layoutIssues(project, issues, list, '');
		assert.deepEqual(issueBlocks(grouped, list).map(block => block.type === 'cell' ? block.items.length : block.group.label),
			['No label', 'No assignee', 1, 'review', 'Lee', 1, 'Sam', 1, 'fix', 'Lee', 1, 'Sam', 2]);
	});

	test('filters children, matches tracker fields and enumerates empty workflow stages only on request', () => {
		assert.deepEqual(layoutIssues(project, issues, defaultDisplay, 'dee').items, [urgent]);
		assert.deepEqual(layoutIssues(project, issues, { ...defaultDisplay, showSubIssues: false }, 'sam').items, [review]);
		assert.deepEqual(layoutIssues(project, issues, hideEmpty, 'beta').columns.map(group => group.id), ['humanReview']);
		assert.deepEqual(layoutIssues(project, issues, hideEmpty, 'missing').columns, []);
		assert.deepEqual(layoutIssues(project, issues, defaultDisplay, 'missing').columns.map(group => group.id),
			['backlog', 'todo', 'inProgress', 'attention', 'humanReview', 'inReview', 'done']);
	});

	test('orders by priority, numeric ID and dates, keeping unknowns last and active positions stable', () => {
		assert.deepEqual(layoutIssues(project, issues, defaultDisplay, '').items, [urgent, review, issues[2]]);
		assert.deepEqual(layoutIssues(project, issues, { ...defaultDisplay, reverseOrdering: true }, '').items, issues);
		assert.deepEqual(layoutIssues(project, issues, { ...defaultDisplay, ordering: 'identifier' }, '').items, [urgent, issues[2], review]);
		const first = { ...conversation('1'), stage: 'done', priority: 1, completedAtMs: 3, createdAtMs: 1, dueAtMs: 4 } as const;
		const next = { ...first, id: '2', priority: 3, completedAtMs: 4, createdAtMs: 2, dueAtMs: 3 };
		const active = { ...conversation('3'), priority: 2 };
		for (const ordering of ['created', 'dueDate'] as const) {
			assert.deepEqual(layoutIssues(project, [first, active, next], { ...defaultDisplay, ordering }, '').items, [next, first, active]);
		}
		assert.deepEqual(layoutIssues(project, [first, active, next], { ...defaultDisplay, completedByRecency: true }, '').items, [next, active, first]);
	});

	test('rejects malformed overrides and compares property selections independently of toggle order', () => {
		for (const invalid of [{ layout: 'table' }, { rows: 'status' }, { columns: 'toString' }, { ordering: 'none' }, { showSubIssues: 1 }, { properties: ['id', 'id'] }, { properties: ['foo'] }]) {
			assert.equal(readDisplay(JSON.stringify({ ...defaultDisplay, ...invalid })), undefined);
		}
		assert.equal(readDisplay('{'), undefined);
		assert.ok(sameDisplay(defaultDisplay, { ...defaultDisplay, properties: [...defaultDisplay.properties].reverse() }));
	});

	test('personal overrides persist per project and an in-flight default save preserves newer edits', async () => {
		using changes = new Emitter<IStorageValueChangeEvent>();
		const values = new Map<string, string>();
		const storage = {
			keys: () => [...values.keys()], onDidChangeValue: changes.event, get: (key: string) => values.get(key),
			store(key: string, value: string, scope: StorageScope, target: StorageTarget) {
				values.set(key, value);
				changes.fire({ scope, key, target, external: false });
			},
			remove(key: string, scope: StorageScope) {
				values.delete(key);
				changes.fire({ scope, key, target: undefined, external: false });
			},
		} as unknown as IStorageService;
		const save = new DeferredPromise<void>();
		let first = project.projectRecord;
		const second = projectRecord('two', 'Two');
		const api = backend(async () => ({ workflows: [], conversations: [] }), async () => assert.fail(), {
			list: async () => [first, second],
			setDefaultDisplay: async (record, display) => {
				assert.equal(record, first);
				await save.p;
				return first = { ...first, revision: 2, defaultDisplay: display };
			},
		});
		using notifications = new TestNotificationService();
		using service = new SymphonyService(api, storage, notifications);
		await service.refresh();
		service.selectProject(project.id);
		const list = { ...defaultDisplay, layout: 'list' } as const;
		service.setDisplay(list);
		using opened = new SymphonyService(api, storage, notifications);
		await opened.refresh();
		assert.deepEqual(opened.display.get(), list);
		const saving = service.setDefaultDisplay();
		opened.setDisplay({ ...list, ordering: 'title' });
		service.selectProject('project:two');
		await save.complete();
		await saving;
		assert.deepEqual(service.display.get(), defaultDisplay);
		service.selectProject(project.id);
		assert.deepEqual(service.display.get(), { ...list, ordering: 'title' });
		service.setDisplay(undefined);
		assert.deepEqual(service.display.get(), list);
	});
});
