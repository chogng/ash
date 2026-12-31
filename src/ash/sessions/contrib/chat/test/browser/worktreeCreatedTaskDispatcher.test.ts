import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLoggerService } from '../../../../../platform/log/common/log.js';
import { sessionWorkspaceFolderId } from '../../../../../platform/workspace/common/workspace.js';
import { copyChat, copySession, SessionModel } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import type { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISessionChangeEvent } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import '../../../../../workbench/contrib/tasks/browser/runAutomaticTasks.js';
import { parseWorkspaceTasks } from '../../../../../workbench/contrib/tasks/common/taskConfiguration.js';
import type { ITaskService } from '../../../../../workbench/contrib/tasks/common/taskService.js';
import { ALLOW_AUTOMATIC_TASKS_SETTING, type ITaskRun, type IWorkspaceTask } from '../../../../../workbench/contrib/tasks/common/tasks.js';
import type { IChatService } from '../../../../../workbench/services/chat/common/chatService.js';
import { TestWorkspaceService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { SessionsConfiguration } from '../../../../../workbench/services/sessions/common/configuration.js';
import type { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { TestWorkspaceTrustManagementService } from '../../../../../workbench/test/common/workbenchTestServices.js';
import { WorktreeCreatedTaskDispatcher } from '../../browser/worktreeCreatedTaskDispatcher.js';

ensureNoDisposablesAreLeakedInTestSuite();

const checkout = { authorityId: 'local', root: '/checkout' };
const dirId = sessionWorkspaceFolderId('one', checkout.root);
function session(providerId = 'local-agent-host') {
	return new SessionModel({
		sessionId: 'one', providerId, title: 'New', status: 'active', nextApprovalMode: 'manual',
		isWorktree: true, workspace: { authorityId: 'local', root: '/source' },
		chats: [{ threadId: 'root', status: 'active', origin: { type: 'root' }, workspace: checkout }],
	});
}

function task(label: string, runOn = 'worktreeCreated', inAgents = true): IWorkspaceTask {
	const [entry] = parseWorkspaceTasks(JSON.stringify({
		version: '2.0.0', tasks: [{ label, inAgents, command: 'setup', runOptions: { runOn } }],
	}));
	return { ...entry!, dirId };
}

class Fixture extends Disposable {
	readonly workspace = this._register(new TestWorkspaceService({ id: 'empty', folders: [] }));
	readonly trust = this._register(new TestWorkspaceTrustManagementService());
	readonly started = this._register(new Emitter<ISession>());
	readonly changed = this._register(new Emitter<ISessionChangeEvent>());
	readonly runs: string[] = [];
	readonly stopped: string[] = [];
	readonly warnings: string[] = [];
	reads = 0;
	worktreePath: string | undefined = checkout.root;
	readonly checked: string[][] = [];
	read = async (): Promise<readonly IWorkspaceTask[]> => [task('setup')];
	launch = async (_task: IWorkspaceTask, _signal: AbortSignal): Promise<void> => { };
	readonly tasks = {
		getWorkspaceTasks: () => { this.reads++; return this.read(); },
		run: async (entry: IWorkspaceTask, signal: AbortSignal) => {
			this.runs.push(entry.label);
			await this.launch(entry, signal);
			return { task: entry, status: 'running' };
		},
		terminate: async (run: ITaskRun) => { this.stopped.push(run.task.label); },
	} as unknown as ITaskService;
	readonly background = this._register(new TestWorkspaceService({ id: 'one', folders: [{ id: dirId, uri: URI.file(checkout.root), name: 'checkout', index: 0 }] }));
	readonly dispatcher = this._register(new WorktreeCreatedTaskDispatcher({
		onDidStartSession: this.started.event, onDidChangeSessions: this.changed.event,
	} as ISessionsManagementService, {
		_serviceBrand: undefined, onDidRunBackgroundTask: Event.None,
		createTaskContext: () => ({
			tasks: this.tasks, trust: this.trust, background: false,
			workspace: this.workspace.getWorkspace().folders[0]?.id === dirId ? this.workspace : this.background,
		}),
	}, {
		readThreadChanges: async (sessionId: string, threadId: string) => {
			this.checked.push([sessionId, threadId]);
			return { worktreePath: this.worktreePath };
		},
	} as unknown as IChatService, this.workspace,
		Object.assign(new NullLoggerService(), { warn: (message: string) => this.warnings.push(message) })));

	project(id = 'one', root = checkout.root) {
		this.workspace.updateWorkspace({ id, folders: [{ id: sessionWorkspaceFolderId(id, root), name: 'folder', uri: URI.file(root), index: 0 }] });
	}

	async enable() {
		await this.workspace.updateValue(ALLOW_AUTOMATIC_TASKS_SETTING, 'on');
		this.project();
	}
}

test('a background worktree dispatches workspace and profile setup once without projecting its folder', async () => {
	using fixture = new Fixture();
	await fixture.enable();
	const owner = session();
	fixture.project('other');
	fixture.read = async () => [
		task('one'), task('folder', 'folderOpen'), task('manual', 'default'), task('hidden', 'worktreeCreated', false),
		{ ...task('additional'), dirId: 'other' }, { ...task('provider'), source: 'extension' }, { ...task('two'), source: 'user' },
	];
	fixture.changed.fire({ added: [owner], changed: [], removed: [] });
	await setImmediate();
	assert.equal(fixture.reads, 0);
	fixture.started.fire(owner);
	fixture.started.fire(owner);
	await setImmediate();
	assert.equal(fixture.workspace.getWorkspace().id, 'other');
	assert.equal(fixture.reads, 1);
	assert.deepEqual(fixture.runs, ['one', 'two']);
	fixture.project();
	await setImmediate();
	fixture.project('another');
	fixture.project();
	fixture.started.fire(owner);
	await setImmediate();
	assert.equal(fixture.reads, 1);
	assert.deepEqual(fixture.runs, ['one', 'two']);
	owner.update(copySession(owner, { status: 'archived' }));
	assert.deepEqual(fixture.stopped.sort(), ['one', 'two']);
	owner.update(copySession(owner, { status: 'active' }));
	await setImmediate();
	assert.equal(fixture.reads, 1);
});

test('waits for a hydrated root instead of using its inherited source directory', async () => {
	using fixture = new Fixture();
	await fixture.enable();
	const owner = session();
	const initial = copySession(owner, {});
	owner.update(copySession(owner, { untitled: true, chats: [copyChat(owner.mainChat.get()!, { workspace: undefined })] }));
	fixture.project('one', '/source');
	fixture.started.fire(owner);
	owner.update(copySession(owner, { untitled: false }));
	await setImmediate();
	assert.equal(fixture.reads, 0);
	owner.update(initial);
	fixture.project();
	await setImmediate();
	assert.deepEqual(fixture.runs, ['setup']);
});

test('the host can confirm an unnamed worktree and must authorize the actual projected directory', async () => {
	for (const worktreePath of [undefined, '/other', checkout.root]) {
		using fixture = new Fixture();
		await fixture.enable();
		fixture.worktreePath = worktreePath;
		fixture.started.fire(copySession(session(), { isWorktree: undefined }));
		await setImmediate();
		assert.deepEqual(fixture.checked, [['one', 'root']]);
		assert.deepEqual(fixture.runs, worktreePath === checkout.root ? ['setup'] : []);
	}
});

test('automatic tasks require trust, a new worktree and client ownership', async () => {
	using fixture = new Fixture();
	fixture.project();
	assert.equal(fixture.workspace.getValue(SessionsConfiguration.runWorktreeCreatedTasks), true);
	assert.equal(fixture.workspace.getValue(ALLOW_AUTOMATIC_TASKS_SETTING), 'off');
	fixture.started.fire(session());
	await fixture.enable();
	const owner = session();
	fixture.started.fire(copySession(owner, { isWorktree: false }));
	fixture.started.fire(copySession(owner, { capabilities: { ...owner.capabilities.get(), runsWorktreeCreatedTasks: true } }));
	await fixture.trust.setWorkspaceTrust(false);
	fixture.started.fire(owner);
	await setImmediate();
	assert.equal(fixture.reads, 0);
	assert.deepEqual(fixture.checked, []);
	assert.deepEqual(fixture.runs, []);
});

test('the agent host setting covers local and remote hosts and leaves other runtimes independent', async () => {
	using fixture = new Fixture();
	await fixture.enable();
	await fixture.workspace.updateValue(SessionsConfiguration.runWorktreeCreatedTasks, false);
	for (const id of ['local-agent-host', 'ssh-agent-host:example', 'tunnel-agent-host:host']) fixture.started.fire(session(id));
	await setImmediate();
	assert.equal(fixture.reads, 0);
	fixture.started.fire(session('another-provider'));
	await setImmediate();
	assert.deepEqual(fixture.checked, []);
	assert.deepEqual(fixture.runs, ['setup']);
});

for (const change of ['archive', 'remove', 'workspace', 'policy', 'trust', 'dispose']) {
	test('ignores late discovery after ' + change, async () => {
		using fixture = new Fixture();
		await fixture.enable();
		const deferred = new DeferredPromise<readonly IWorkspaceTask[]>();
		fixture.read = () => deferred.p;
		const owner = session();
		fixture.started.fire(owner);
		await setImmediate();
		assert.equal(fixture.reads, 1);
		switch (change) {
			case 'archive': owner.update(copySession(owner, { status: 'archived' })); break;
			case 'remove': fixture.changed.fire({ removed: [owner], added: [], changed: [] }); break;
			case 'workspace': fixture.project('other'); fixture.project(); break;
			case 'policy': await fixture.workspace.updateValue(ALLOW_AUTOMATIC_TASKS_SETTING, 'off'); break;
			case 'trust': await fixture.trust.setWorkspaceTrust(false); break;
			case 'dispose': fixture.dispatcher.dispose(); break;
		}
		await deferred.complete([task('late')]);
		await setImmediate();
		assert.deepEqual(fixture.runs, []);
	});
}

test('a failed launch does not prevent the next task and policy revocation skips later entries', async () => {
	using fixture = new Fixture();
	await fixture.enable();
	fixture.read = async () => [task('broken'), task('started'), task('skip')];
	fixture.launch = async entry => {
		if (entry.label === 'broken') throw new Error('failed');
		await fixture.workspace.updateValue(ALLOW_AUTOMATIC_TASKS_SETTING, 'off');
	};
	fixture.started.fire(session());
	await setImmediate();
	assert.deepEqual(fixture.runs, ['broken', 'started']);
	assert.equal(fixture.warnings.length, 1);
});

test('removal stops owned runs and cancels a pending launch even if it returns late', async () => {
	using fixture = new Fixture();
	await fixture.enable();
	const owner = session();
	const pending = new DeferredPromise<void>();
	let signal: AbortSignal | undefined;
	fixture.read = async () => [task('running'), task('pending'), task('never')];
	fixture.launch = async (entry, value) => {
		if (entry.label === 'pending') { signal = value; await pending.p; }
	};
	fixture.started.fire(owner);
	await setImmediate();
	fixture.changed.fire({ removed: [owner], added: [], changed: [] });
	assert.equal(signal?.aborted, true);
	assert.deepEqual(fixture.stopped, ['running']);
	await pending.complete();
	await setImmediate();
	assert.deepEqual(fixture.stopped, ['running', 'pending']);
	assert.deepEqual(fixture.runs, ['running', 'pending']);
});
