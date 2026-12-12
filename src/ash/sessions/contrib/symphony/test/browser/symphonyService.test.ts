import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ISymphonyBackendService, type ISymphonyBackend, type ISymphonyProjectCatalog, type SymphonyConversation, type SymphonyProjectRecord, type SymphonySnapshot, type SymphonyWorkflow } from '../../../../../platform/symphony/common/symphonyService.js';
import { githubRepository, issueColumn, projectIssues, pullSources, SymphonyService } from '../../browser/symphonyService.js';

const workflow = (id: string, directory: string, builtin = false): SymphonyWorkflow => ({
	id, directory, planFirst: false, path: builtin ? directory : `${directory}/${id}.md`, builtin, tracker: 'local',
	customAutomation: false, enabled: true, autoDispatch: false, pullRequested: false, error: undefined,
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
	return { onDidChange, projects: projects as ISymphonyProjectCatalog | undefined, read, messages, configure: async () => { }, submit: async () => conversation('new'), control: async () => { }, enable: async () => { }, updateIssueSetting: async () => { }, pull: async () => { } };
}

suite('Built-in Symphony presentation', () => {
	test('distinguishes local backlog and acceptance from queued, interrupted and tracked work', () => {
		const local = conversation('local');
		assert.equal(issueColumn({ ...local, stage: 'todo', status: 'paused' }), 'backlog');
		assert.equal(issueColumn({ ...local, stage: 'todo', status: 'pending' }), 'todo');
		assert.equal(issueColumn({ ...local, stage: 'todo', status: 'paused', issueState: 'Open' }), 'todo');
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
		services.registerInstance(IStorageService, storage);
		using service = services.createInstance(SymphonyService);
		await service.refresh();
		assert.deepEqual(service.state.get().projects, []);
		assert.equal(service.state.get().showWelcome, true);
		assert.equal(service.state.get().selected, undefined);
		await service.createProject('delivery', { name: 'Delivery', description: '', repositoryUrls: [], sourceFolders: [] });
		assert.equal(service.state.get().showWelcome, false);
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
		using service = new SymphonyService(api, storage);
		using watching = service.watch();
		await service.refresh();
		await service.refresh();
		assert.equal(reads, 0);
		assert.equal(service.state.get().loaded, true);
		assert.equal(service.state.get().showWelcome, false);
		assert.equal(service.state.get().project, undefined);
		assert.equal(service.state.get().selected, undefined);
		assert.equal(service.state.get().error, undefined);
		available = true;
		changed.fire();
		await service.refresh();
		assert.equal(service.state.get().showWelcome, true);
		assert.equal(service.state.get().error, undefined);
		assert.equal(reads, 1);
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
			? { workflows: [workflow('workflow', '/canonical', true)], conversations: [issue] }
			: { workflows: [], conversations: [] }, async () => ({ conversation: issue, description: '', messages: [] }), projects);
		api.submit = async (_directory, _title, _prompt, _mode, owner) => { assert.equal(owner, project.id); submissions++; return issue; };
		using service = new SymphonyService(api, storage);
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
		using service = new SymphonyService(api, storage);
		await service.refresh();
		const target = { repository: 'ash/repo', directory: '/project' };
		api.pull = async () => { throw new Error('Invalid folder'); };
		assert.equal(await service.pull(project, target), false);
		assert.deepEqual(project.sourceFolders, []);
		assert.deepEqual(project.repositoryUrls, []);
		api.pull = async (_target, owner) => { assert.equal(owner, project.id); };
		assert.equal(await service.pull(project, target), true);
		assert.deepEqual(project.sourceFolders, [URI.file('/project')]);
		assert.deepEqual(project.repositoryUrls, ['https://github.com/ash/repo']);
		assert.equal(await service.pull(project, target), true);
		assert.equal(project.revision, 2);
	});

	test('recognizes GitHub remotes, de-duplicates imported sources and isolates projects sharing a folder', async () => {
		assert.equal(githubRepository('git@github.com:Ash/Repo.git'), 'ash/repo');
		assert.equal(githubRepository('ssh://git@github.com/ash/repo/'), 'ash/repo');
		for (const url of ['https://github.com.example.org/ash/repo', 'https://gitlab.com/ash/repo', 'https://github.com/ash/repo/issues', 'https://github.com/../repo']) {
			assert.equal(githubRepository(url), undefined);
		}
		const source = { ...workflow('git', '/shared', true), tracker: 'github' as const, repository: 'ash/repo' };
		const one = { ...projectRecord('one', 'One', '/shared'), repositoryUrls: ['https://github.com/Ash/Repo', 'git@github.com:ASH/repo.git', 'https://github.com/ash/second'] };
		const two = projectRecord('two', 'Two', '/shared');
		const api = backend(async () => ({ workflows: [source], conversations: [] }), async () => assert.fail(), { list: async () => [one, two] });
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: () => undefined, store: () => { } } as unknown as IStorageService;
		using service = new SymphonyService(api, storage);
		await service.refresh();
		const projects = service.state.get().projects;
		assert.deepEqual(pullSources(projects[0]).map(item => item.label), ['ash/repo', 'ash/second']);
		assert.deepEqual(projects[1].workflows, []);
		const jobs = [one, two].map(project => ({ ...conversation(project.id), projectId: project.id, workflowId: source.id }));
		const legacy = { ...conversation('legacy'), workflowId: source.id };
		assert.deepEqual(projectIssues([...jobs, legacy], projects[0]), [jobs[0], legacy]);
		assert.deepEqual(projectIssues([...jobs, legacy], projects[1]), [jobs[1]]);
	});

	test('routes explicit workflow files to their owner and submits the selected workflow without attaching its directory', async () => {
		const first = projectRecord('one', 'One');
		const second = projectRecord('two', 'Two', '/templates');
		const source = { ...workflow('development', '/templates'), projectId: first.id, planFirst: true };
		const issue = {
			...conversation('new', source.id), projectId: first.id, stage: 'inReview' as const, status: 'paused' as const,
			issueState: 'open', pendingPlanTurnId: 'plan-1'
		};
		const api = backend(async () => ({ workflows: [source], conversations: [issue] }), async () => ({ conversation: issue, description: '', messages: [] }), {
			list: async () => [first, second],
			addSourceFolder: async () => assert.fail('a workflow file owns its working directory'),
		});
		const commands: unknown[] = [];
		api.submit = async (...args) => { commands.push(args); return issue; };
		api.control = async (...args) => { commands.push(args); };
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: () => undefined, store: () => { } } as unknown as IStorageService;
		using service = new SymphonyService(api, storage);
		await service.refresh();
		assert.deepEqual(service.state.get().projects.map(p => p.workflows), [[source], []]);
		assert.equal(issueColumn(issue), 'humanReview');
		await service.submit({ workflowId: source.id }, 'Export', '', 'queue', first.id);
		await service.control(issue.id, 'run', issue.pendingPlanTurnId);
		assert.deepEqual(commands, [[{ workflowId: source.id }, 'Export', '', 'queue', first.id], [issue.id, 'run', 'plan-1']]);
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
		const builtin = workflow('builtin', '/one/project', true);
		const second = workflow('second', '/two/project');
		const github = { ...workflow('github', '/one/project'), tracker: 'github' as const };
		let snapshot: SymphonySnapshot = {
			workflows: [first, builtin, second],
			conversations: [conversation('one', first.id), conversation('local', builtin.id), conversation('two', second.id)],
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
		});
		api.pull = async () => { snapshot = { ...snapshot, workflows: [...snapshot.workflows, github] }; };
		using service = new SymphonyService(api, storage);
		const currentIssues = () => {
			const state = service.state.get();
			return projectIssues(state.conversations, state.project).map(item => item.id);
		};
		await service.refresh();
		assert.equal(service.state.get().projects.length, 2);
		assert.deepEqual(service.sidebarPreferences.get().pinned, []);
		assert.equal(service.state.get().project?.directory, URI.file(first.directory).fsPath);
		assert.deepEqual(currentIssues(), ['one', 'local']);

		service.selectProject('project:two');
		assert.equal(service.state.get().selected, 'two');
		assert.equal(service.state.get().description, '');
		await service.refresh();
		assert.deepEqual(currentIssues(), ['two']);
		service.selectProject('project:one');
		assert.equal(await service.pull(one, { workflowId: github.id }), true);
		assert.deepEqual(service.state.get().project?.workflows.map(workflow => workflow.id), ['first', 'builtin', 'github']);

		using reopened = new SymphonyService(api, storage);
		await reopened.refresh();
		assert.equal(reopened.state.get().project?.directory, URI.file(first.directory).fsPath);
		assert.equal(await reopened.archiveProject(one), true);
		assert.equal(reopened.state.get().project?.projectRecord.id, two.id);
		assert.equal(reopened.state.get().selected, 'two');
		assert.equal(await reopened.archiveProject(two), true);
		assert.equal(reopened.state.get().project, undefined);
		assert.equal(reopened.state.get().showWelcome, true);
		assert.deepEqual(projectIssues(reopened.state.get().conversations, reopened.state.get().project), []);
		assert.deepEqual(reopened.state.get().conversations.map(item => item.id), ['one', 'local', 'two']);
		assert.deepEqual(reopened.state.get().archivedProjects.map(project => project.id), ['one', 'two']);
		assert.equal(await reopened.restoreProject(reopened.state.get().archivedProjects[0]), true);
		assert.equal(reopened.state.get().project?.projectRecord.id, one.id);
		assert.equal(reopened.state.get().selected, 'one');
		assert.deepEqual(reopened.state.get().archivedProjects.map(project => project.id), ['two']);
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
		using service = new SymphonyService(api, storage);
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
		using service = new SymphonyService(undefined, storage);
		await service.refresh();
		assert.equal(service.available, false);
		assert.match(service.state.get().error!, /App Server/u);
	});

	test('a failed command remains visible and does not erase existing totals', async () => {
		const stored = new Map<string, string>();
		const storage = { keys: () => [], onDidChangeValue: Event.None, get: (key: string) => stored.get(key), store: (key: string, value: string) => stored.set(key, value) } as unknown as IStorageService;
		const api = backend(async () => ({ workflows: [], conversations: [conversation('one')] }), async () => ({ conversation: conversation('one'), description: '', messages: [] }));
		api.control = async () => { throw new Error('Could not stop'); };
		using service = new SymphonyService(api, storage);
		await service.refresh();
		await service.control('one', 'pause');
		await service.refresh();
		assert.match(service.state.get().error!, /Could not stop/u);
		assert.equal(service.state.get().conversations[0].tokens, 15);
		assert.equal(service.state.get().loading, false);
	});
});
