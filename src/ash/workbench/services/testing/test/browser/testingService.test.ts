import { TestUriIdentityServices } from '../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { URI } from '../../../../../base/common/uri.js';
import { TestExecutionService, TestDebugService } from '../common/testExecutionService.js';
import { Event } from '../../../../../base/common/event.js';
import { TestWorkspaceService } from '../../../configuration/test/common/testServices.js';
import { BrowserWorkingCopyService } from '../../../../services/workingCopy/browser/browserWorkingCopyService.js';
import { NullLoggerService } from '../../../../../platform/log/common/log.js';
import { type ITestExecutionService } from '../../../../../platform/testing/common/testExecutionService.js';
import assert from 'node:assert/strict';
import { test, suiteTeardown } from 'mocha';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { type ITaskService } from '../../../../contrib/tasks/common/taskService.js';
import { type ITaskRun, type IWorkspaceTask, type TaskProvider, type TaskProviderRegistration, type TaskRunStatus } from '../../../../contrib/tasks/common/tasks.js';
import type { ITerminalInstance } from '../../../../contrib/terminal/browser/terminal.js';
import { TestingService } from '../../browser/testingService.js';

const uriIdentityServices = new TestUriIdentityServices();
suiteTeardown(() => uriIdentityServices.dispose());

test('TestingService exposes only test tasks and projects passed and failed runs', async () => {
	using tasks = new FakeTaskService([
		task('build', 'Build', 'build'),
		task('unit', 'Unit', 'test'),
		task('integration', 'Integration', 'test'),
	]);
	using workspace = new TestWorkspaceService({ id: 'empty', folders: [] });
	using copies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using debug = new TestDebugService();
	using service = new TestingService(tasks, noExecution, workspace, copies, new NullLoggerService(), debug.service);
	assert.deepEqual(service.profiles.map(profile => profile.label), ['Unit', 'Integration']);

	const run = await service.run(service.profiles[0]!);
	assert.equal(tasks.runs.length, 1);
	assert.equal(run.status, 'running');
	tasks.runs[0]!.finish('succeeded');
	assert.equal(run.status, 'passed');

	const rerun = await service.rerun(run);
	tasks.runs[1]!.finish('failed');
	assert.equal(rerun.status, 'failed');
	assert.equal(service.runs.length, 2);

	const all = await service.runAllScripts();
	assert.equal(all.length, 2);
});

test('TestingService owns dynamic Test Profile providers and maps profiles to test tasks', async () => {
	using tasks = new FakeTaskService([task('unit', 'Unit', 'test'), task('build', 'Build', 'build')]);
	using workspace = new TestWorkspaceService({ id: 'empty', folders: [] });
	using copies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using debug = new TestDebugService();
	using service = new TestingService(tasks, noExecution, workspace, copies, new NullLoggerService(), debug.service);
	const registration = service.registerTestProfileProviders([{ id: 'demo.tests', provideTestProfiles: () => [{ id: 'focused', label: 'Focused', taskId: 'unit', detail: 'Extension profile' }] }]);

	await service.refresh();
	const profile = service.profiles.find(candidate => candidate.id === 'extension-profile:demo.tests:focused')!;
	assert.deepEqual(profile, { id: 'extension-profile:demo.tests:focused', label: 'Focused', source: 'demo.tests', taskId: 'unit', detail: 'Extension profile' });
	const run = await service.run(profile);
	assert.equal(run.taskRun.task.id, 'unit');

	assert.throws(() => service.registerTestProfileProvider({ id: 'demo.tests', provideTestProfiles: () => [] }), /already registered/);
	registration.dispose();
	assert.deepEqual(service.profiles.map(candidate => candidate.id), ['unit']);
	await assert.rejects(service.run(profile), /no longer present/);
	await service.refresh();
	assert.deepEqual(service.profiles.map(candidate => candidate.id), ['unit']);
});

test('TestingService rejects profiles that do not reference a current test task', async () => {
	using tasks = new FakeTaskService([task('unit', 'Unit', 'test')]);
	using workspace = new TestWorkspaceService({ id: 'empty', folders: [] });
	using copies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using debug = new TestDebugService();
	using service = new TestingService(tasks, noExecution, workspace, copies, new NullLoggerService(), debug.service);
	using registration = service.registerTestProfileProvider({ id: 'invalid', provideTestProfiles: () => [{ id: 'missing', label: 'Missing', taskId: 'missing' }] });

	await assert.rejects(service.refresh(), /unavailable test task/);

	assert.deepEqual(service.profiles.map(candidate => candidate.id), ['unit']);
});

test('TestingService capability follows test tasks and provider lifetimes before discovery', () => {
	using tasks = new FakeTaskService([task('build', 'Build', 'build')]);
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/workspace') });
	using copies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using debug = new TestDebugService();
	using service = new TestingService(tasks, noExecution, workspace, copies, new NullLoggerService(), debug.service);
	const capabilities: boolean[] = [];
	using listener = service.onDidChangeTestCapability(() => capabilities.push(service.hasTestCapability));
	assert.equal(service.hasTestCapability, false);

	tasks.setTasks([task('unit', 'Unit', 'test')]);
	assert.equal(service.hasTestCapability, true);
	assert.deepEqual(service.tests, []);
	tasks.setTasks([]);
	assert.equal(service.hasTestCapability, false);

	using registration = service.registerTestProfileProviders([{ id: 'empty.tests', provideTestProfiles: () => [] }]);
	assert.equal(service.hasTestCapability, true);
	assert.deepEqual(service.profiles, []);
	registration.replace([{ id: 'replacement.tests', provideTestProfiles: () => [] }]);
	assert.equal(service.hasTestCapability, true);
	registration.replace([]);
	assert.equal(service.hasTestCapability, false);
	registration.replace([{ id: 'empty.tests', provideTestProfiles: () => [] }]);
	registration.dispose();
	assert.equal(service.hasTestCapability, false);
	assert.deepEqual(capabilities, [true, false, true, true, false, true, false]);
	assert.deepEqual(tasks.runs, []);
});

function task(id: string, label: string, group: IWorkspaceTask['group']): IWorkspaceTask {
	return Object.freeze({ id, label, group, command: `run ${id}`, source: 'vscode' });
}

class FakeTaskService extends Disposable implements ITaskService {
	declare readonly _serviceBrand: undefined;
	start(): never { throw new Error('Agent task start is outside this fixture'); }
	async describe(): Promise<never> { throw new Error('Agent task description is outside this fixture'); }
	getRun(): undefined { return undefined; }

	async rerun(): Promise<undefined> { return undefined; }
	async runProvidedTask(): Promise<never> { throw new Error('Provided task execution is outside this fixture'); }
	private readonly tasksEmitter = this._register(new Emitter<readonly IWorkspaceTask[]>());
	readonly startEmitter = this._register(new Emitter<ITaskRun>());
	readonly runEmitter = this._register(new Emitter<ITaskRun>());
	readonly onDidChangeTasks = this.tasksEmitter.event;
	readonly onDidStartTask = this.startEmitter.event;
	readonly onDidChangeTaskRun = this.runEmitter.event;
	readonly runs: FakeTaskRun[] = [];
	lastRun: ITaskRun | undefined;
	constructor(public tasks: readonly IWorkspaceTask[]) { super(); }
	setTasks(tasks: readonly IWorkspaceTask[]): void { this.tasks = tasks; this.tasksEmitter.fire(tasks); }
	get activeRuns(): readonly ITaskRun[] { return this.runs.filter(run => run.status === 'running'); }
	registerTaskProvider(_provider: TaskProvider) { return toDisposable(() => undefined); }
	registerTaskProviders(_providers: readonly TaskProvider[]): TaskProviderRegistration { const registration = toDisposable(() => undefined) as TaskProviderRegistration; registration.replace = () => undefined; return registration; }
	async getConfiguredTasks() { return this.tasks.filter(task => task.source === 'vscode'); }
	async getWorkspaceTasks() { return this.tasks; }
	async refresh() { return this.tasks; }
	async run(task: IWorkspaceTask): Promise<ITaskRun> { const run = this._register(new FakeTaskRun(task)); this.runs.push(run); this.lastRun = run; this.startEmitter.fire(run); return run; }
	async terminate(run: ITaskRun) { (run as FakeTaskRun).finish('canceled'); }
}

class FakeTaskRun extends Disposable implements ITaskRun {
	readonly runId = 'fixture-run';
	readOutput(cursor: number) { return { text: '', cursor, nextCursor: cursor, truncated: false, hasMore: false }; }

	private readonly emitter = this._register(new Emitter<TaskRunStatus>());
	readonly onDidChangeStatus = this.emitter.event;
	readonly terminalId = 'task-terminal';
	get terminal(): ITerminalInstance { throw new Error('TestingService must observe task status without accessing its terminal'); }
	status: TaskRunStatus = 'running';
	exitCode: number | undefined;
	constructor(readonly task: IWorkspaceTask) { super(); }
	finish(status: TaskRunStatus): void { this.status = status; this.exitCode = status === 'failed' ? 1 : status === 'succeeded' ? 0 : undefined; this.emitter.fire(status); }
}

const noExecution: ITestExecutionService = {
	_serviceBrand: undefined,
	onDidUpdate: Event.None, onDidDisconnect: Event.None,
	discover: async () => { throw new Error('Unexpected test discovery'); },
	run: async () => { throw new Error('Unexpected test execution'); },
	prepareDebug: async () => { throw new Error('Unexpected test debug preparation'); },
	read: async () => { throw new Error('Unexpected test read'); },
	cancel: async () => { throw new Error('Unexpected test cancellation'); },
	release: async () => { throw new Error('Unexpected test release'); },
};

test('TestingService consumes completion before start responses and releases exact runs once', async () => {
	using tasks = new FakeTaskService([]);
	using backend = new TestExecutionService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/workspace') });
	using copies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using debug = new TestDebugService();
	using service = new TestingService(tasks, backend, workspace, copies, new NullLoggerService(), debug.service);
	await service.refreshTests();
	const passes = service.tests.find(test => test.name.endsWith('passes'))!;
	await service.runTests([passes.key]);
	assert.deepEqual(backend.runs[0]!.tests, [passes.id]);
	assert.deepEqual(service.testResults.map(result => result.state), ['passed']);
	assert.equal(backend.released.filter(id => id === backend.runs[0]!.id).length, 1);
	assert.equal(service.isRunningTests, false);
});

test('TestingService coalesces a thousand results while publishing completion immediately', async () => {
	using tasks = new FakeTaskService([]);
	using backend = new TestExecutionService();
	backend.items = Array.from({ length: 1_000 }, (_, index) => ({ ...backend.items[0]!, id: `test-${index}`, name: `test-${index}` }));
	backend.holdRuns = true;
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/workspace') });
	using copies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using debug = new TestDebugService();
	using service = new TestingService(tasks, backend, workspace, copies, new NullLoggerService(), debug.service);
	await service.refreshTests();
	let notifications = 0;
	let passed = 0;
	using listener = service.onDidChangeTests(() => {
		notifications++;
		passed = service.testResults.filter(result => result.state === 'passed').length;
	});
	const run = service.runTests(service.tests.map(test => test.key));
	await waitFor(() => backend.runs.length === 1);
	assert.equal(service.testResults.length, 1_000);
	await waitFor(() => notifications >= 2);
	backend.finish(backend.runs[0]!.id);
	assert.equal(passed, 1_000);
	await run;
	assert.ok(notifications < 10, `Expected a bounded number of refreshes, received ${notifications}`);
});

test('TestingService ignores old sequences, cancels a run, and keeps scripts independent', async () => {
	using tasks = new FakeTaskService([task('script', 'Script', 'test')]);
	using backend = new TestExecutionService();
	backend.holdRuns = true;
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/workspace') });
	using copies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using debug = new TestDebugService();
	using service = new TestingService(tasks, backend, workspace, copies, new NullLoggerService(), debug.service);
	await service.refreshTests();
	const run = service.runTests(service.tests.map(test => test.key));
	await waitFor(() => backend.runs.length === 1);
	const id = backend.runs[0]!.id;
	backend.updates.fire({ operationId: id, sequence: 1, status: 'completed', tests: null, result: null, error: null, launch: null });
	assert.equal(service.isRunningTests, true);
	await service.cancelTests();
	await run;
	assert.deepEqual(service.testResults.map(result => result.state), ['cancelled', 'cancelled']);
	assert.equal(tasks.runs.length, 0);
});

test('TestingService releases an accepted discovery after workspace replacement and ignores late data', async () => {
	using tasks = new FakeTaskService([]);
	using backend = new TestExecutionService();
	let finish!: () => void;
	backend.pendingDiscovery = new Promise<void>(resolve => { finish = resolve; });
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/workspace') });
	using copies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using debug = new TestDebugService();
	using service = new TestingService(tasks, backend, workspace, copies, new NullLoggerService(), debug.service);
	const discovery = service.refreshTests();
	const rejected = assert.rejects(discovery, /cancelled/);
	await waitFor(() => backend.snapshots.size === 1);
	workspace.updateWorkspace({ id: 'empty', folders: [] });
	finish();
	await rejected;
	assert.deepEqual(service.tests, []);
	assert.equal(backend.snapshots.size, 0);
	assert.equal(backend.released.length, 1);
});

async function waitFor(predicate: () => boolean): Promise<void> {
	for (let i = 0; i < 100; i++) {
		if (predicate()) { return; }
		await new Promise(resolve => setTimeout(resolve, 0));
	}
	assert.fail('Test operation did not reach the boundary');
}

test('TestingService runs scripts independently of backend test discovery', async () => {
	using tasks = new FakeTaskService([task('script', 'Script', 'test')]);
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/workspace') });
	using copies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using debug = new TestDebugService();
	using service = new TestingService(tasks, noExecution, workspace, copies, new NullLoggerService(), debug.service);
	const runs = await service.runAllScripts();
	assert.deepEqual(runs.map(run => run.profile.id), ['script']);
	assert.deepEqual(service.tests, []);
});

test('TestingService starts the prepared exact test with the DAP owner and cancels the session', async () => {
	using tasks = new FakeTaskService([]);
	using backend = new TestExecutionService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/workspace') });
	using copies = uriIdentityServices.createInstance(BrowserWorkingCopyService);
	using debug = new TestDebugService();
	using service = new TestingService(tasks, backend, workspace, copies, new NullLoggerService(), debug.service);
	await service.refreshTests();
	const selected = service.tests[0]!;
	await service.debugTest(selected.key);
	assert.deepEqual(debug.launches[0]!.arguments, { program: '/workspace/target/test', args: ['--exact', selected.name], cwd: '/workspace', stopOnEntry: false, sourceLanguages: ['rust'], terminal: 'console' });
	assert.equal(debug.launches[0]!.type, 'lldb');
	assert.equal(debug.launches[0]!.adapter, undefined, 'The Debug provider must select the adapter, including configured runtime settings');
	assert.equal(debug.launches[0]!.dirId, 'workspace');
	assert.equal(service.isDebuggingTest, true);
	assert.equal(backend.runs.length, 0);
	assert.equal(tasks.runs.length, 0);
	assert.equal([...backend.snapshots.values()].filter(snapshot => snapshot.kind === 'debug').length, 0);
	await service.cancelTests();
	assert.equal(service.isRunningTests, false);
});
