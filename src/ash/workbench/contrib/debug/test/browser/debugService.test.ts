import { IHostService } from '../../../../services/host/browser/host.js';
import { TestHostService } from '../../../../services/host/test/browser/testHostService.js';
import { createTestPathService } from '../../../../test/common/workbenchHostTestServices.js';
import { testWorkbenchHostServices, registerTestWorkbenchHostServices } from '../../../../test/common/workbenchHostTestServices.js';
import { installTestElementHeights } from '../../../../../editor/test/browser/editorTestGlobals.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { AppServerConnectionStoppedError } from '../../../../../platform/agentHost/common/appServerError.js';
import { DebugStorage } from '../../common/debugStorage.js';
import { ILifecycleService, ShutdownVetoError } from '../../../../services/lifecycle/common/lifecycle.js';
import { AbstractLifecycleService } from '../../../../services/lifecycle/common/lifecycleService.js';
import { IDialogService, type IActionPromptOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { LabelService } from '../../../../services/label/common/labelService.js';
import { installDebugClientFixture } from '../common/debugClientFixture.js';
import { InstantiationType } from '../../../../../platform/instantiation/common/extensions.js';
import { registerTestTerminalCreationServices } from '../../../../test/browser/workbenchTestServices.js';
import { MergedEnvironmentVariableCollection } from '../../../../../platform/terminal/common/environmentVariableCollection.js';
import { IEnvironmentVariableService } from '../../../terminal/common/environmentVariable.js';
import { ITerminalContributionService, ITerminalProfileResolverService, ITerminalProfileService } from '../../../terminal/common/terminal.js';
import { TestQuickInputService } from '../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import { TerminalProfileService } from '../../../terminal/browser/terminalProfileService.js';
import { BrowserTerminalProfileResolverService } from '../../../terminal/browser/terminalProfileResolverService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { emptyEditorServiceState } from '../../../../test/common/testEditorService.js';
import { ConfigurationRegistry, ConfigurationScope, Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { TestUriIdentityServices } from '../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { DebugContentProvider } from '../../common/debugContentProvider.js';
import { getUriFromSource } from '../../common/debugSource.js';
import { MainThreadDebugService } from '../../../../api/browser/mainThreadDebugService.js';
import { IExtensionHostApi, type ExtensionHostFleetSnapshot, type JsonValue } from '../../../../../platform/extensions/common/extensionHostApi.js';
import { registerTestWorkbenchInteractionServices, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { TaskService } from '../../../tasks/browser/taskService.js';
import { TerminalService } from '../../../terminal/browser/terminalService.js';
import { IMarkerService } from '../../../../../platform/markers/common/markers.js';
import { MarkerService } from '../../../../../platform/markers/common/markerService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensionService.js';
import { normalizeExtensionCatalog } from '../../../../../platform/extensions/common/extensionApi.js';
import { ExtensionResourceLoaderService } from '../../../../../platform/extensionResourceLoader/browser/extensionResourceLoaderService.js';
import { createHash } from 'node:crypto';
import { registerTestExtensionService, TestExtensionService } from '../../../../test/common/testExtensionServices.js';
import { TestConfigurationService as WorkbenchConfigurationService } from '../../../../services/configuration/test/common/testServices.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';

import { createDisconnectedRendererApi } from '../../../../browser/rendererApi.js';
import { BrowserPathService } from '../../../../services/path/browser/pathService.js';
import { IPathService } from '../../../../../platform/path/common/pathService.js';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { DebugConfigurationProviderTriggerKind, DebugConsoleMode, IDebugService, type DebugConfiguration, type IDebugConfiguration, type IDebugSession, SELECT_AND_START_ID, IAdapterManager, createStaticDebugAdapterFactory } from '../../common/debug.js';
import '../../browser/debugCommands.js';
import '../../browser/debugEditorActions.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { createExtensionHostDebugAdapterFactory, createExtensionHostDebugAdapterTrackerFactory } from '../../../../api/browser/extensionHostWorkflowBridge.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { CommandService } from '../../../../services/commands/common/commandService.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { resetNlsResolver } from '../../../../../nls.js';
import { initializeTestLocalization } from '../../../../services/localization/test/common/localizationTestUtils.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { TestWorkspaceService } from '../../../../services/configuration/test/common/testServices.js';
import { ITerminalProcessService } from '../../../../../platform/terminal/common/terminal.js';
import { ConfigurationResolverService } from '../../../../services/configurationResolver/browser/configurationResolverService.js';
import { IConfigurationResolverService } from '../../../../services/configurationResolver/common/configurationResolver.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { type IFileChangeEvent, type IFileSystemProvider, type IFileWriteOptions, FileSystemProviderCapabilities } from '../../../../../platform/files/common/files.js';
import { createTestFileService, createTestTextFileService } from '../../../../test/common/testEditorServices.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import type { ITextFileSaveEvent } from '../../../../services/textfile/common/textFileService.js';
import { DisposableStore, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ILogService, NullLoggerService } from '../../../../../platform/log/common/log.js';
import { ITaskService } from '../../../tasks/common/taskService.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { type AppServerConnectionState } from '../../../../../platform/agentHost/common/appServerApi.js';
import { type IDebugAdapterProcessReadResult, IDebugAdapterProcessService, NullDebugAdapterProcessService } from '../../../../../platform/debug/common/debugAdapterProcessService.js';
import { FileKind, FileNotFoundError, type IFileBytes, IFileService, type IFileStat, type IFileWriteResult } from '../../../../../platform/files/common/files.js';
import { IStorageService, type IStorageValueChangeEvent, type IWillSaveStateEvent, StorageScope, StorageTarget, type StorageValue, WillSaveStateReason } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { type ITaskRun, type IWorkspaceTask, type TaskProvider, type TaskProviderRegistration, type TaskRunStatus } from '../../../tasks/common/tasks.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { AdapterManager } from '../../browser/debugAdapterManager.js';
import { DebugService } from '../../browser/debugService.js';
import { DebugSession } from '../../browser/debugSession.js';
import { JSDOM } from 'jsdom';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';

const launchJson = `{
  "version": "0.2.0",
  "configurations": [
    { "name": "One", "type": "example", "request": "launch", "debugAdapter": { "program": "adapter" }, "preLaunchTask": "build", "postDebugTask": "cleanup" },
    { "name": "Two", "type": "example", "request": "launch", "debugAdapter": { "program": "adapter" } }
  ],
  "compounds": [{ "name": "Both", "configurations": ["One", {"name":"Two", "folder":"project"}], "preLaunchTask": "prepare", "stopAll": true }]
}`;

test('a burst of workspace invalidations from a build reads the launch configuration once', async () => {
	using resources = new DisposableStore();
	using changes = new Emitter<IFileChangeEvent>();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/project');
	let reads = 0;
	const files = new class extends FakeFileService {
		override readonly onDidChangeFiles = changes.event;
		override async readFile(resource: URI): Promise<IFileBytes> {
			if (resource.path.endsWith('/.vscode/launch.json')) reads++;
			return super.readFile(resource);
		}
	}(root);
	using service = createDebugService(resources, files, workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const refreshed = new Promise<void>(resolve => {
		resources.add(service.getConfigurationManager().onDidChangeConfigurations(() => resolve()));
	});
	for (let index = 0; index < 32; index++) changes.fire({ resources: undefined });
	await refreshed;
	assert.equal(reads, 1);
	assert.equal(service.configurations.length, 2);
});

test('DebugService exposes the active session state for the pause shortcut and clears it after stopping', async () => {
	using resources = new DisposableStore();
	const root = URI.file('C:\\project');
	const contextKeys = resources.add(new ContextKeyService());
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, contextKeys);
	assert.equal(contextKeys.getContext().getValue('debugState'), 'inactive');
	await service.refresh();
	const session = await service.startDebugging(service.configurations[1]!);
	assert.equal(contextKeys.getContext().getValue('debugState'), 'running');
	const stopped = new Promise<void>(resolve => {
		const listener = resources.add(session.onDidChangeState(state => {
			if (state === 'stopped') { listener.dispose(); resolve(); }
		}));
	});
	processes.event('debug-1', 'stopped', { threadId: 1 });
	await stopped;
	assert.equal(contextKeys.getContext().getValue('debugState'), 'stopped');
	await service.stop(session);
	assert.equal(contextKeys.getContext().getValue('debugState'), 'inactive');
});

test('DebugService persists workspace breakpoints and watch expressions', async () => {
	const storage = new TestStorageService();
	const root = URI.parse('file:///C:/project');
	const resource = URI.parse('file:///C:/project/main.ts');
	const workspace = workspaceService(root);
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using first = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, storage, tasks, adapters);
	first.toggleBreakpoint(resource, 7);
	const breakpointId = first.breakpoints[0]!.id;
	first.updateBreakpoint(first.breakpoints[0]!.id, { enabled: false, condition: 'value > 0', hitCondition: '>= 3', logMessage: ' value = {value} ' });
	first.addWatchExpression('value + 1');
	await first.refresh();
	await storage.flush();

	using second = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, storage, tasks, adapters);
	await second.refresh();
	assert.deepEqual(second.breakpoints, [{ id: breakpointId, resource, lineNumber: 7, enabled: false, verified: false, condition: 'value > 0', hitCondition: '>= 3', logMessage: ' value = {value} ' }]);
	assert.deepEqual(second.watchExpressions, ['value + 1']);
	second.setBreakpointsEnabled(true);
	second.updateBreakpoint(second.breakpoints[0]!.id, { condition: '', hitCondition: '', logMessage: '' });
	assert.deepEqual(second.breakpoints.map(point => ({ enabled: point.enabled, condition: point.condition, hitCondition: point.hitCondition, logMessage: point.logMessage })), [{ enabled: true, condition: undefined, hitCondition: undefined, logMessage: undefined }]);
	assert.throws(() => second.updateBreakpoint(second.breakpoints[0]!.id, { condition: '\0' }), /no null characters/);
	second.removeAllBreakpoints();
	await second.refresh();
	await storage.flush();
	using third = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, storage, tasks, adapters);
	await third.refresh();
	assert.deepEqual(third.breakpoints, []);
});

test('DebugService atomically moves source breakpoints, keeps identities and persists their conditions', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	const resource = URI.file('/workspace/main.ts');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, storage, tasks, adapters);
	await service.refresh();
	service.toggleBreakpoint(resource, 2);
	service.toggleBreakpoint(resource, 3);
	const [first, second] = service.breakpoints;
	service.updateBreakpoint(first.id, { condition: 'value > 0', hitCondition: '3', logMessage: 'value={value}', enabled: false });
	assert.equal(Object.isFrozen(service.breakpoints[0]), true);
	await service.updateBreakpoints(resource, new Map([[first.id, { condition: '' }]]), false);
	assert.equal(service.breakpoints[0].condition, undefined);
	assert.equal(service.breakpoints[0].hitCondition, '3');
	assert.equal(service.breakpoints[0].logMessage, 'value={value}');
	service.updateBreakpoint(first.id, { condition: 'value > 0' });
	const changes: number[][] = [];
	using listener = service.onDidChangeBreakpoints(() => changes.push(service.breakpoints.map(point => point.lineNumber)));
	await service.updateBreakpoints(resource, new Map([[first.id, { lineNumber: 4 }], [second.id, { lineNumber: 5 }]]), false);
	assert.deepEqual(changes, [[4, 5]]);
	assert.equal(service.breakpoints[0].id, first.id);
	assert.equal(service.breakpoints[1].id, second.id);
	service.toggleBreakpoint(resource, 2);
	assert.equal(new Set(service.breakpoints.map(point => point.id)).size, 3);
	await service.refresh();
	const moved = service.breakpoints.find(point => point.id === first.id)!;
	assert.deepEqual({ line: moved.lineNumber, enabled: moved.enabled, condition: moved.condition, hits: moved.hitCondition, log: moved.logMessage },
		{ line: 4, enabled: false, condition: 'value > 0', hits: '3', log: 'value={value}' });
	const before = service.breakpoints;
	await assert.rejects(service.updateBreakpoints(resource, new Map([[first.id, { lineNumber: 6 }], [second.id, { lineNumber: 0 }]]), false), /positive integers/);
	assert.equal(service.breakpoints, before);
	await assert.rejects(service.updateBreakpoints(URI.file('/other.ts'), new Map([[first.id, { lineNumber: 7 }]]), false), /another source/);
	service.removeBreakpoint(first.id);
	await service.updateBreakpoints(resource, new Map([[first.id, { lineNumber: 7 }]]), false);
	assert.equal(service.breakpoints.some(point => point.id === first.id), false);
});

test('DebugService keeps adapter positions until save while sending changes for other source files', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using saved = new Emitter<ITextFileSaveEvent>();
	const root = URI.file('/workspace');
	const resource = URI.file('/workspace/main.ts');
	const files = new FakeFileService(root);
	const textFiles = resources.add(createTestTextFileService(files));
	const textFileBoundary: ITextFileService = { _serviceBrand: undefined, onDidChangeFiles: textFiles.onDidChangeFiles, onDidSave: saved.event, resolve: textFiles.resolve.bind(textFiles), save: textFiles.save.bind(textFiles) };
	using service = createDebugService(resources, files, workspaceService(root), processes, {} as ITerminalService, storage, tasks, adapters, undefined, undefined, undefined, { textFiles: textFileBoundary });
	await service.refresh();
	service.toggleBreakpoint(resource, 2);
	const id = service.breakpoints[0].id;
	const session = await service.start(service.configurations[0]) as DebugSession;
	const lines = () => processes.requests.filter(request => request.command === 'setBreakpoints')
		.map(request => request.arguments as { source: { path: string; }; breakpoints: { line: number; }[]; })
		.filter(args => args.source.path === resource.fsPath).at(-1)?.breakpoints.map(point => point.line);
	await service.updateBreakpoints(resource, new Map([[id, { lineNumber: 4 }]]), true);
	service.toggleBreakpoint(URI.file('/workspace/other.ts'), 3);
	await session.syncBreakpoints();
	assert.deepEqual(lines(), [2]);
	assert.equal(service.breakpoints.find(point => point.id === id)!.lineNumber, 4);
	service.updateBreakpoint(id, { enabled: false });
	await session.syncBreakpoints();
	assert.deepEqual(lines(), []);
	service.updateBreakpoint(id, { enabled: true });
	await service.updateBreakpoints(resource, new Map([[id, { condition: 'changed > 0' }]]), false);
	await session.syncBreakpoints();
	assert.deepEqual(lines(), [2]);
	assert.equal((processes.requests.filter(request => request.command === 'setBreakpoints').at(-1)!.arguments as { breakpoints: { condition?: string; }[]; }).breakpoints[0]?.condition, 'changed > 0');
	saved.fire({ resource, content: 'saved source', revision: '2' });
	await session.syncBreakpoints();
	assert.deepEqual(lines(), [4]);
	await service.stopAll();
});

test('DebugService reads Rust revisions and never resumes Memento writes after migration', async () => {
	using storage = new TestStorageService();
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, storage, tasks, adapters);
	await service.refresh();
	await processes.editWorkspaceState('workspace', 0, [{ kind: 'addWatch', expression: 'remote' }]);
	await service.refresh();
	assert.deepEqual(service.watchExpressions, ['remote']);
	service.addWatchExpression('local');
	await service.refresh();
	const external = JSON.stringify({ version: 1, breakpoints: [], watchExpressions: ['obsolete'], exceptionBreakpoints: {} });
	storage.storeExternal('memento/debug.workspace', external, StorageScope.WORKSPACE, StorageTarget.USER);
	await storage.flush();
	assert.deepEqual(service.watchExpressions, ['remote', 'local']);
	assert.deepEqual((await processes.readWorkspaceState('workspace')).snapshot.state.watchExpressions, ['remote', 'local']);
	assert.equal(storage.get('memento/debug.workspace', StorageScope.WORKSPACE), external);
	service.dispose();
	await processes.editWorkspaceState('workspace', 2, [{ kind: 'addWatch', expression: 'after-disposal' }]);
	assert.deepEqual(service.watchExpressions, ['remote', 'local']);
});

test('DebugService rejects persisted state with an invalid Debug schema', () => {
	using storage = new TestStorageService();
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	storage.store('memento/debug.workspace', '{"version":99}', StorageScope.WORKSPACE, StorageTarget.USER);
	assert.throws(() => createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, storage, tasks, adapters), /Debug workspace state version is unsupported/);
});

test('DebugService persists durable breakpoint families and retires session addresses', async () => {
	const root = URI.file('C:\\project');
	const storage = new TestStorageService();
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, storage, tasks, adapters);
	await service.refresh();
	service.addFunctionBreakpoint({ name: 'app::worker', condition: ' counter > 0 ', hitCondition: '>= 2' });
	const session = await service.startDebugging(service.configurations[1]!);
	const stopped = new Promise<void>(resolve => {
		const listener = resources.add(session.onDidChangeState(state => {
			if (state === 'stopped') { listener.dispose(); resolve(); }
		}));
	});
	processes.event('debug-1', 'stopped', { threadId: 1 });
	await stopped;
	const focusedFrames: unknown[] = [];
	resources.add(service.getViewModel().onDidFocusStackFrame(({ stackFrame }) => focusedFrames.push(stackFrame)));
	const focusedFrame = { id: 11, name: 'main', lineNumber: 4, columnNumber: 1, instructionPointerReference: '0x1000' };
	service.focusStackFrame(focusedFrame);
	assert.equal(service.getViewModel().focusedStackFrame, focusedFrame);
	const options = { sessionId: session.id, dataId: ' memory:counter ', description: '', accessTypes: ['read', 'write', 'readWrite'] as const, accessType: 'readWrite' as const, canPersist: true, condition: 'counter > 0' };
	service.addDataBreakpoint(options);
	service.addDataBreakpoint({ ...options, dataId: 'stack:counter', canPersist: false });
	service.addInstructionBreakpoint({ instructionReference: '0x1000', offset: -4, hitCondition: '2' });
	assert.throws(() => service.addDataBreakpoint({ ...options, sessionId: 'other' }), /paused session/);
	assert.throws(() => service.addDataBreakpoint({ ...options, accessTypes: ['write'] }), /Unsupported data/);
	assert.throws(() => service.addInstructionBreakpoint({ instructionReference: '0x1000', offset: 1.5 }), /integer/);
	assert.throws(() => service.updateBreakpoint(service.functionBreakpoints[0]!.id, { offset: 4 }), /Only instruction/);
	await (session as DebugSession).syncBreakpoints();
	const last = (command: string) => processes.requests.filter(request => request.command === command).at(-1)?.arguments;
	assert.deepEqual(last('setFunctionBreakpoints'), { breakpoints: [{ name: 'app::worker', condition: ' counter > 0 ', hitCondition: '>= 2' }] });
	assert.deepEqual(last('setDataBreakpoints'), {
		breakpoints: [
			{ dataId: ' memory:counter ', accessType: 'readWrite', condition: 'counter > 0' },
			{ dataId: 'stack:counter', accessType: 'readWrite', condition: 'counter > 0' },
		]
	});
	assert.deepEqual(last('setInstructionBreakpoints'), { breakpoints: [{ instructionReference: '0x1000', offset: -4, hitCondition: '2' }] });
	await service.stop(session);
	assert.equal(service.getViewModel().focusedStackFrame, undefined);
	assert.deepEqual(focusedFrames, [focusedFrame, undefined]);
	assert.equal(service.dataBreakpoints.length, 1);
	assert.equal(service.instructionBreakpoints.length, 0);
	await storage.flush();
	await service.refresh();
	const stored = (await processes.readWorkspaceState('workspace')).snapshot.state;
	assert.equal(storage.get('memento/debug.workspace', StorageScope.WORKSPACE), undefined);
	assert.equal(stored.dataBreakpoints.length, 1);
	assert.equal('sessionId' in stored.dataBreakpoints[0]!, false);
	assert.equal('verified' in stored.functionBreakpoints[0]!, false);
	using restored = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, storage, tasks, adapters);
	await restored.refresh();
	assert.equal(restored.functionBreakpoints[0]?.name, 'app::worker');
	assert.equal(restored.functionBreakpoints[0]?.verified, false);
	assert.equal(restored.dataBreakpoints[0]?.dataId, ' memory:counter ');
	assert.equal(restored.dataBreakpoints[0]?.sessionId, undefined);
	assert.deepEqual(restored.instructionBreakpoints, []);
	restored.setBreakpointsEnabled(false);
	assert.equal(restored.functionBreakpoints[0]?.enabled, false);
	assert.equal(restored.dataBreakpoints[0]?.enabled, false);
	restored.removeAllBreakpoints();
	assert.deepEqual(restored.functionBreakpoints, []);
	assert.deepEqual(restored.dataBreakpoints, []);
});

test('DebugService migrates source breakpoint storage without losing expressions or watches', async () => {
	const root = URI.file('C:\\project');
	const storage = new TestStorageService();
	storage.store('memento/debug.workspace', JSON.stringify({ version: 1, breakpoints: [{ resource: URI.joinPath(root, 'main.ts').toString(), lineNumber: 7, enabled: false, condition: 'x > 0' }], watchExpressions: ['x'], exceptionBreakpoints: {} }), StorageScope.WORKSPACE, StorageTarget.USER);
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, storage, tasks, adapters);
	assert.equal(service.breakpoints[0]?.condition, 'x > 0');
	assert.equal(service.breakpoints[0]?.enabled, false);
	assert.deepEqual(service.watchExpressions, ['x']);
	assert.deepEqual(service.functionBreakpoints, []);
	await storage.flush();
	await service.refresh();
	assert.equal(storage.get('memento/debug.workspace', StorageScope.WORKSPACE), undefined);
	assert.deepEqual((await processes.readWorkspaceState('workspace')).snapshot.state.watchExpressions, ['x']);
});

test('DebugService starts compounds, runs launch lifecycle tasks, and owns multiple sessions', async () => {
	const root = URI.file('C:\\project');
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	await service.refresh();
	const sessions = await service.startCompound(service.compounds[0]!);

	assert.equal(sessions.length, 2);
	assert.equal(service.sessions.length, 2);
	assert.equal(service.session, sessions[1]);
	assert.deepEqual(tasks.ran, ['prepare', 'build']);
	service.setActiveSession(sessions[0]!);
	assert.equal(service.session, sessions[0]);
	await service.stopAll();
	assert.equal(service.sessions.length, 0);
	assert.deepEqual(tasks.ran, ['prepare', 'build', 'cleanup']);
});

test('DebugService resolves adapter executables from the canonical factory source', async () => {
	const root = URI.file('C:\\project');
	const document = `{"version":"0.2.0","configurations":[{"name":"Contributed","type":"contributed","request":"launch"}]}`;
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using registration = adapters.registerFactories([createStaticDebugAdapterFactory('contributed', 'Contributed', 'extension:demo', { program: 'demo-adapter', arguments: ['--stdio'] })]);
	using service = createDebugService(resources, new FakeFileService(root, document), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);

	await service.refresh();

	assert.deepEqual(service.configurations[0]?.adapter, { program: 'demo-adapter', arguments: ['--stdio'] });
});

test('DebugService launches and restarts supplied test configurations without launch.json entries', async () => {
	const root = URI.file('C:\\project');
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using service = createDebugService(resources, new FakeFileService(root, '{"version":"0.2.0","configurations":[]}'), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	await service.refresh();
	const configuration = { id: 'test-launch', dirId: 'workspace', name: 'Debug test', type: 'lldb-dap', request: 'launch' as const, adapter: { program: 'lldb-dap', arguments: [] }, arguments: { program: 'test-binary', args: ['--exact', 'generated_case'], cwd: root.fsPath } };
	const session = await service.startDebugging(configuration);
	assert.deepEqual(service.configurations, []);
	assert.deepEqual(processes.requests.find(request => request.command === 'launch')?.arguments, { ...configuration.arguments, type: configuration.type, request: configuration.request, name: configuration.name });
	const restarted = await service.restart(session);
	assert.notEqual(restarted.id, session.id);
	assert.equal(restarted.configuration, configuration);
	assert.equal(processes.requests.filter(request => request.command === 'launch').length, 2);
	assert.deepEqual(tasks.ran, []);
	await service.stop(restarted);
	assert.equal(service.sessions.length, 0);
});

class FakeFileService implements IFileSystemProvider {
	public readonly capabilities = FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.FileFolderCopy;
	public readonly onDidChangeCapabilities = Event.None;
	public watch(): IDisposable { return Disposable.None; }

	readonly onDidChangeFiles = Event.None;
	constructor(private readonly root: URI, private readonly document = launchJson) { }
	async stat(resource: URI) { return { resource, kind: FileKind.File, sizeBytes: this.document.length, readonly: false, modifiedAtMillis: undefined }; }
	async readDirectory() { return []; }
	async readFile(resource: URI): Promise<IFileBytes> { if (!resource.path.endsWith('/.vscode/launch.json')) throw new FileNotFoundError(resource); return { resource, bytes: new TextEncoder().encode(this.document), revision: '1' }; }
	public async writeFile(resource: URI, bytes: Uint8Array, options: IFileWriteOptions): Promise<IFileWriteResult> {
		if (!options.overwrite) { throw new Error('unused'); }
		const request = { resource, content: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), ...(options.expectedRevision === undefined ? {} : { expectedRevision: options.expectedRevision }) };
		throw new Error('unused');
	}
	async createFile(): Promise<IFileStat> { throw new Error('unused'); }
	async createDirectory(): Promise<IFileStat> { throw new Error('unused'); }
	async copy(): Promise<void> { throw new Error('Copy is not used in this test'); }
	async rename() { throw new Error('unused'); }
	async delete() { throw new Error('unused'); }
}

class FakeTaskService extends Disposable implements ITaskService {
	declare readonly _serviceBrand: undefined;
	readonly runs: ITaskRun[] = [];
	start(): never { throw new Error('Agent task start is outside this fixture'); }
	async describe(): Promise<never> { throw new Error('Agent task description is outside this fixture'); }
	getRun(): undefined { return undefined; }

	async rerun(): Promise<undefined> { return undefined; }
	async runProvidedTask(): Promise<never> { throw new Error('Provided task execution is outside this fixture'); }
	constructor(readonly tasks: readonly IWorkspaceTask[] = Object.freeze([task('prepare'), task('build'), task('cleanup')])) { super(); }
	readonly activeRuns = Object.freeze([]);
	lastRun: ITaskRun | undefined;
	readonly ran: string[] = [];
	readonly onDidChangeTasks = Event.None;
	readonly onDidStartTask = Event.None;
	readonly onDidChangeTaskRun = Event.None;
	registerTaskProvider(_provider: TaskProvider) { return toDisposable(() => undefined); }
	registerTaskProviders(_providers: readonly TaskProvider[]): TaskProviderRegistration { const registration = toDisposable(() => undefined) as TaskProviderRegistration; registration.replace = () => undefined; return registration; }
	async getConfiguredTasks() { return this.tasks.filter(task => task.source === 'vscode'); }
	async getWorkspaceTasks() { return this.tasks; }
	async refresh() { return this.tasks; }
	async run(taskValue: IWorkspaceTask, _signal?: AbortSignal): Promise<ITaskRun> { this.ran.push(taskValue.label); const run = { task: taskValue, runId: 'fixture-run', readOutput: (cursor: number) => ({ text: '', cursor, nextCursor: cursor, truncated: false, hasMore: false }), terminalId: 'task-terminal', status: 'succeeded' as const, exitCode: 0, onDidChangeStatus: Event.None }; this.lastRun = run; return run; }
	async terminate(_run: ITaskRun) { }
}

class FakeDebugAdapterProcessService implements IDebugAdapterProcessService {
	readonly isAvailable = true;
	declare readonly _serviceBrand: undefined;
	declare prepareSession: IDebugAdapterProcessService['prepareSession'];
	declare reserveSession: IDebugAdapterProcessService['reserveSession'];
	declare manageSession: IDebugAdapterProcessService['manageSession'];
	declare readConsole: IDebugAdapterProcessService['readConsole'];
	declare setExceptionBreakpoints: IDebugAdapterProcessService['setExceptionBreakpoints'];
	declare readWorkspaceState: IDebugAdapterProcessService['readWorkspaceState'];
	declare editWorkspaceState: IDebugAdapterProcessService['editWorkspaceState'];
	declare setBreakpoints: IDebugAdapterProcessService['setBreakpoints'];
	declare readBreakpoints: IDebugAdapterProcessService['readBreakpoints'];
	declare startInspection: IDebugAdapterProcessService['startInspection'];
	declare readInspection: IDebugAdapterProcessService['readInspection'];
	declare initializeSession: IDebugAdapterProcessService['initializeSession'];
	declare completeConfiguration: IDebugAdapterProcessService['completeConfiguration'];
	declare startRequest: IDebugAdapterProcessService['startRequest'];
	declare readResponse: IDebugAdapterProcessService['readResponse'];
	declare acceptInput: IDebugAdapterProcessService['acceptInput'];

	constructor(managed = true) { if (managed) installDebugClientFixture(this); }

	readonly reverseResponses = new Emitter<{ readonly sessionId: string; readonly response: Record<string, unknown>; }>();
	readonly closed: string[] = [];
	private readonly connectionEmitter = new Emitter<AppServerConnectionState>();
	private readonly sessions = new Map<string, { messages: Array<{ readonly sequence: number; readonly message: unknown; }>; next: number; }>();
	private nextSession = 1;
	public earlyCustomEvent = false;
	public breakpointIds = false;
	public closeBarrier: DeferredPromise<void> | undefined;
	public closeRequested: DeferredPromise<void> | undefined;
	public customHandler: ((request: Record<string, unknown>) => { readonly body?: unknown; readonly success?: boolean; readonly message?: string; }) | undefined;
	public sourceHandler: ((request: Record<string, unknown>) => unknown | Promise<unknown>) | undefined;
	public requestHandler: ((request: Record<string, unknown>) => unknown | Promise<unknown>) | undefined;
	readonly requests: Record<string, unknown>[] = [];
	readonly requestsBySession = new Map<string, Record<string, unknown>[]>();
	readonly started: unknown[] = [];
	readonly onConnectionState = this.connectionEmitter.event;
	private connectionState: AppServerConnectionState = 'ready';
	setConnectionState(state: AppServerConnectionState): void { this.connectionState = state; this.connectionEmitter.fire(state); }
	async start(options: unknown): Promise<string> { this.started.push(options); const id = `debug-${this.nextSession++}`; this.sessions.set(id, { messages: [], next: 0 }); return id; }
	async send(sessionId: string, message: unknown): Promise<void> {
		const state = this.sessions.get(sessionId)!;
		const request = message as Record<string, unknown>;
		if (request.type === 'response') { this.reverseResponses.fire({ sessionId, response: request }); return; }
		if (request.type !== 'request') return;
		this.requests.push(request);
		const sessionRequests = this.requestsBySession.get(sessionId) ?? [];
		sessionRequests.push(request);
		this.requestsBySession.set(sessionId, sessionRequests);
		const command = String(request.command);
		if (command === 'launch' || command === 'attach') {
			if (this.earlyCustomEvent) this.enqueue(state, { seq: 0, type: 'event', event: 'builderReady', body: null });
			this.enqueue(state, { seq: 0, type: 'event', event: 'initialized' });
		}
		if (command.startsWith('custom:') && this.customHandler) {
			this.enqueue(state, { seq: 0, type: 'response', request_seq: request.seq, command, success: true, ...this.customHandler(request) });
			return;
		}
		const handler = command === 'source' ? this.sourceHandler : this.requestHandler;
		if (handler) {
			void Promise.resolve(handler(request)).then(body => {
				if (this.sessions.get(sessionId) === state) this.enqueue(state, { seq: 0, type: 'response', request_seq: request.seq, command, success: true, body });
			}, error => {
				if (this.sessions.get(sessionId) === state) this.enqueue(state, { seq: 0, type: 'response', request_seq: request.seq, command, success: false, message: String(error) });
			});
			return;
		}
		const body = command === 'initialize' ? { supportsConfigurationDoneRequest: true, supportsFunctionBreakpoints: true, supportsDataBreakpoints: true, supportsInstructionBreakpoints: true, supportsConditionalBreakpoints: true, supportsHitConditionalBreakpoints: true } : command.startsWith('set') && command.endsWith('Breakpoints') ? { breakpoints: ((request.arguments as { breakpoints?: unknown[]; })?.breakpoints ?? []).map((point, index) => ({ verified: true, ...(this.breakpointIds ? { id: index + 100, ...point as object } : {}) })) } : {};
		this.enqueue(state, { seq: 0, type: 'response', request_seq: request.seq, success: true, command, body });
	}
	async read(sessionId: string, afterSequence: number, maxMessages: number): Promise<IDebugAdapterProcessReadResult> { const state = this.sessions.get(sessionId)!; return { messages: state.messages.filter(message => message.sequence >= afterSequence).slice(0, maxMessages), nextSequence: state.next, outputGap: false, stderr: '', exited: false, exitCode: null, protocolError: null }; }
	async close(sessionId: string): Promise<void> {
		this.closed.push(sessionId);
		void this.closeRequested?.complete(undefined);
		await this.closeBarrier?.p;
		this.sessions.delete(sessionId);
	}
	event(sessionId: string, event: string, body: unknown): void { this.enqueue(this.sessions.get(sessionId)!, { seq: 0, type: 'event', event, body }); }
	reverseRequest(sessionId: string, argumentsValue: unknown): void { this.enqueue(this.sessions.get(sessionId)!, { seq: 11, type: 'request', command: 'startDebugging', arguments: argumentsValue }); }
	async getConnectionState(): Promise<AppServerConnectionState> { return this.connectionState; }
	dispose(): void { this.reverseResponses.dispose(); this.connectionEmitter.dispose(); }
	[Symbol.dispose](): void { this.dispose(); }
	private enqueue(state: { messages: Array<{ readonly sequence: number; readonly message: unknown; }>; next: number; }, message: unknown): void { state.messages.push({ sequence: state.next++, message }); }
}

class TestStorageService extends Disposable implements IStorageService {
	declare readonly _serviceBrand: undefined;
	private readonly changeEmitter = this._register(new Emitter<IStorageValueChangeEvent>());
	private readonly saveEmitter = this._register(new Emitter<IWillSaveStateEvent>());
	private readonly values = new Map<string, string>();
	readonly onDidChangeValue = this.changeEmitter.event;
	readonly onWillSaveState = this.saveEmitter.event;
	get(key: string, scope: StorageScope, fallbackValue: string): string;
	get(key: string, scope: StorageScope): string | undefined;
	get(key: string, scope: StorageScope, fallbackValue?: string): string | undefined { return this.values.get(`${scope}:${key}`) ?? fallbackValue; }
	getBoolean(key: string, scope: StorageScope, fallbackValue: boolean): boolean;
	getBoolean(key: string, scope: StorageScope): boolean | undefined;
	getBoolean(key: string, scope: StorageScope, fallbackValue?: boolean): boolean | undefined { const value = this.get(key, scope); return value === 'true' ? true : value === 'false' ? false : fallbackValue; }
	getNumber(key: string, scope: StorageScope, fallbackValue: number): number;
	getNumber(key: string, scope: StorageScope): number | undefined;
	getNumber(key: string, scope: StorageScope, fallbackValue?: number): number | undefined { const value = this.get(key, scope); return value === undefined ? fallbackValue : Number(value); }
	store(key: string, value: StorageValue, scope: StorageScope, target: StorageTarget): void { if (value === undefined || value === null) this.remove(key, scope); else this.values.set(`${scope}:${key}`, String(value)); this.changeEmitter.fire({ key, scope, target, external: false }); }
	remove(key: string, scope: StorageScope): void { this.values.delete(`${scope}:${key}`); }
	keys(scope: StorageScope): readonly string[] { return [...this.values.keys()].filter(key => key.startsWith(`${scope}:`)).map(key => key.slice(scope.length + 1)); }
	isNew(_scope: StorageScope): boolean { return false; }
	async flush(reason: WillSaveStateReason = WillSaveStateReason.PERIODIC): Promise<void> { this.saveEmitter.fire({ reason }); }
	storeExternal(key: string, value: string, scope: StorageScope, target: StorageTarget): void {
		this.values.set(`${scope}:${key}`, value);
		this.changeEmitter.fire({ key, scope, target, external: true });
	}
}

function workspaceService(root: URI): IWorkspaceContextService {
	return {
		_serviceBrand: undefined,
		onDidChangeWorkspace: Event.None,
		onDidChangeWorkspaceFolders: Event.None,
		onDidChangeWorkbenchState: Event.None,
		onDidChangeWorkspaceName: Event.None,
		getWorkspace: () => ({ id: 'workspace', folders: [{ id: 'workspace', uri: root, name: 'project', index: 0 }] }),
		getWorkbenchState: () => 2,
		getWorkspaceFolder: () => null,
	};
}
function task(label: string): IWorkspaceTask { return Object.freeze({ id: `vscode:${label}`, label, command: label, source: 'vscode', group: 'other' }); }

// Fixture paths describe the execution host, independently of the test runner's OS.
function testPathService(workspace: IWorkspaceContextService, os = OperatingSystem.Linux): BrowserPathService {
	const host = createDisconnectedRendererApi();
	return createTestPathService({ ...host, appServer: { ...host.appServer, operatingSystem: os, isAvailable: true } }, workspace);
}

function registerTerminalProfiles(services: InstantiationService): void {
	services.registerInstance(ITerminalContributionService, { _serviceBrand: undefined, terminalProfiles: [], onDidChangeTerminalProfiles: Event.None, ...Disposable.None });
	services.registerSingleton(ITerminalProfileService, () => services.createInstance(TerminalProfileService), { instantiation: InstantiationType.Delayed });
	services.registerInstance(IEnvironmentVariableService, { _serviceBrand: undefined, collections: new Map(), mergedCollection: new MergedEnvironmentVariableCollection(new Map()), onDidChangeCollections: Event.None, refreshCollections: async () => { }, set: () => { }, delete: () => { }, registerCollectionProvider: () => Disposable.None });
	services.registerSingleton(ITerminalProfileResolverService, () => services.createInstance(BrowserTerminalProfileResolverService), { instantiation: InstantiationType.Delayed });
}

async function resolveTerminalProfile(selection: import('../../../../../platform/terminal/common/terminal.js').TerminalProcessProfileSelection) {
	const profileId = selection.type === 'profile' ? selection.profileId : selection.type === 'custom' ? `custom:${selection.name}` : 'shell';
	return {
		profile: { profileId, title: selection.type === 'custom' ? selection.name : profileId, isDefault: selection.type === 'default' },
		executable: selection.type === 'custom' ? selection.path[0]! : /powershell|pwsh/.test(profileId) ? `/tools/${profileId}.exe` : `/bin/${profileId === 'shell' ? 'sh' : profileId}`,
		args: selection.type === 'custom' ? (typeof selection.args === 'string' ? selection.args : [...selection.args]) : [],
	};
}

function createDebugService(owner: DisposableStore, files: IFileSystemProvider, workspace: IWorkspaceContextService, processes: IDebugAdapterProcessService | undefined, terminals: ITerminalService, storage: IStorageService, tasks: ITaskService, adapters: AdapterManager, contextKeys = owner.add(new ContextKeyService()), quickInput?: IQuickInputService, extensions?: TestExtensionService, options?: { host?: IHostService; editor?: IEditorService; configuration?: IConfigurationService; executionOS?: OperatingSystem; textFiles?: ITextFileService; log?: ILogService; }): DebugService {
	const baseHost = createDisconnectedRendererApi();
	const host = { ...baseHost, appServer: { ...baseHost.appServer, operatingSystem: options?.executionOS ?? OperatingSystem.Linux, isAvailable: true } };
	const parentServices = workbenchInstantiationService(owner, storage);
	const services = parentServices.createChild(new ServiceCollection([IPathService, testPathService(workspace, options?.executionOS)], ...testWorkbenchHostServices(host).entries(), [IConfigurationService, options?.configuration ?? new SyncDescriptor(WorkbenchConfigurationService)],
		[IFileService, owner.add(createTestFileService(files))],
		[IUriIdentityService, new SyncDescriptor(UriIdentityService)],
		[IWorkspaceContextService, workspace], [ILabelService, new SyncDescriptor(LabelService)], [IConfigurationResolverService, new SyncDescriptor(ConfigurationResolverService)],
		[IDebugAdapterProcessService, processes ?? { ...NullDebugAdapterProcessService }],
		[ITerminalProcessService, {
			operatingSystem: options?.executionOS ?? OperatingSystem.Linux, onConnectionState: Event.None,
			getEnvironment: async () => ({ HOME: '/execution/home' }), listProfiles: async () => [{ profileId: 'shell', title: 'Shell', isDefault: true }], resolveProfile: resolveTerminalProfile,
		}], [ITerminalService, terminals],
		[IStorageService, storage],
		[ITaskService, tasks],
		[IAdapterManager, adapters],
		[ILogService, options?.log ?? new NullLoggerService()],
		[IContextKeyService, contextKeys],
	));
	services.registerSingleton(ICommandService, () => new CommandService(services));
	if (extensions) services.registerInstance(IExtensionService, extensions);
	else registerTestExtensionService(owner, services);
	if (quickInput) services.registerInstance(IQuickInputService, quickInput);
	services.registerInstance(IEditorService, options?.editor ?? { ...emptyEditorServiceState, openEditor: async () => { }, focusActiveEditor() { } });
	services.registerInstance(IEditorGroupsService, {} as IEditorGroupsService);
	services.registerInstance(ITextFileService, options?.textFiles ?? owner.add(createTestTextFileService(services.get(IFileService), services.get(IConfigurationService))));
	if (options?.host) services.registerInstance(IHostService, options.host);
	registerTerminalProfiles(services);
	const service = createDebugServiceInstance(services);
	services.registerInstance(IDebugService, service);
	owner.add(services.createInstance(DebugContentProvider));
	return service;
}

test('DebugService rejects missing process registration and reports an explicitly unavailable host before launch', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	const files = new FakeFileService(root);
	const workspace = workspaceService(root);
	using tasks = new FakeTaskService();
	using adapters = new AdapterManager();
	using missing = new InstantiationService(new ServiceCollection([IPathService, new SyncDescriptor(BrowserPathService)], ...testWorkbenchHostServices(createDisconnectedRendererApi()).entries(), [IConfigurationService, new SyncDescriptor(WorkbenchConfigurationService)], [IFileService, resources.add(createTestFileService(files))], [IWorkspaceContextService, workspace]));
	assert.throws(() => missing.createInstance(DebugService), /Unknown service: debugAdapterProcessService/);
	using service = createDebugService(resources, files, workspace, undefined, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	await assert.rejects(service.startDebugging({ id: 'unavailable', name: 'Unavailable', type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {} }), /This host does not provide the Code debug adapter capability/);
	assert.deepEqual(tasks.ran, []);
});

test('DebugService waits for editor save participants before providers, tasks and adapter creation', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const entered = new DeferredPromise<void>();
	const saved = new DeferredPromise<void>();
	const phases: string[] = [];
	const editors: IEditorService = {
		...emptyEditorServiceState, openEditor: async () => { }, focusActiveEditor() { },
		saveAll: async () => { phases.push('save'); void entered.complete(undefined); await saved.p; return { success: true, editors: [] }; },
	};
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, undefined, undefined, undefined, { editor: editors });
	resources.add(service.registerDebugConfigurationProviders([{
		id: 'save-provider', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Initial,
		resolveDebugConfiguration: async (_folder, value) => { phases.push('provider'); return value; },
	}]));
	const launch = service.startDebugging({ id: 'saved', name: 'Saved', type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {}, preLaunchTask: 'build' });
	await entered.p;
	assert.deepEqual({ phases, tasks: tasks.ran, adapters: processes.started }, { phases: ['save'], tasks: [], adapters: [] });
	void saved.complete(undefined);
	const session = await launch;
	assert.deepEqual({ phases, tasks: tasks.ran, adapters: processes.started.length }, { phases: ['save', 'provider'], tasks: ['build'], adapters: 1 });
	await service.stop(session);
});

test('DebugService prevents launch after failed, cancelled or retired editor saves', async () => {
	for (const outcome of ['cancelled', 'failed', 'workspaceChanged'] as const) {
		using resources = new DisposableStore();
		const root = URI.file('/workspace');
		using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		const editors: IEditorService = {
			...emptyEditorServiceState, openEditor: async () => { }, focusActiveEditor() { }, saveAll: async () => {
				if (outcome === 'failed') { throw new Error('Save failed'); }
				if (outcome === 'workspaceChanged') { workspace.updateWorkspace({ id: 'other', uri: URI.file('/other') }); }
				return { success: outcome !== 'cancelled', editors: [] };
			}
		};
		using service = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, undefined, undefined, undefined, { editor: editors });
		await assert.rejects(service.startDebugging({ id: outcome, name: outcome, type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {}, preLaunchTask: 'build' }), outcome === 'failed' ? /Save failed/ : isCancellationError);
		assert.deepEqual({ tasks: tasks.ran, adapters: processes.started }, { tasks: [], adapters: [] });
	}
});

test('DebugService saveBeforeStart policies select files and active untitled Save As and cancellation prevents launch', async () => {
	for (const policy of ['none', 'nonUntitledEditorsInActiveGroup', 'allEditorsInActiveGroup', 'cancelUntitled', 'missingGroup']) {
		using resources = new DisposableStore();
		const root = URI.file('/workspace');
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		const registry = new ConfigurationRegistry();
		for (const definition of Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getRegisteredConfigurations().filter(definition => definition.key.startsWith('terminal.integrated.'))) {
			registry.registerConfiguration({ key: definition.key, defaultValue: definition.defaultValue, parse: definition.parse, serialize: definition.serialize, scope: definition.scope, schema: definition.schema });
		}
		registry.registerConfiguration({ key: 'debug.saveBeforeStart', defaultValue: policy === 'cancelUntitled' || policy === 'missingGroup' ? 'allEditorsInActiveGroup' : policy, scope: ConfigurationScope.LANGUAGE_OVERRIDABLE, parse: value => String(value) });
		const configuration = resources.add(new WorkbenchConfigurationService({ registry }));
		const calls: unknown[] = [];
		const activeEditor = { resource: URI.parse('untitled:/Draft') };
		const editors: IEditorService = {
			...emptyEditorServiceState, activeEditor, activeEditorPane: policy === 'missingGroup' ? undefined : { group: { id: 1 } } as IEditorService['activeEditorPane'], openEditor: async () => { }, focusActiveEditor() { },
			saveAll: async () => { calls.push('files'); return { success: true, editors: [] }; },
			save: async editor => { calls.push(editor); return { success: policy !== 'cancelUntitled', editors: [] }; },
		};
		using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, undefined, undefined, undefined, { editor: editors, configuration });
		const launch = service.startDebugging({ id: policy, name: policy, type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {} });
		if (policy === 'cancelUntitled' || policy === 'missingGroup') { await assert.rejects(launch, isCancellationError); assert.equal(processes.started.length, 0); }
		else { await service.stop(await launch); }
		assert.deepEqual(calls, policy === 'none' ? [] : policy === 'nonUntitledEditorsInActiveGroup' || policy === 'missingGroup' ? ['files'] : ['files', { editor: activeEditor, groupId: 1 }]);
	}
});

test('DebugService suppressSaveBeforeStart bypasses saves and parent sessions do not repeat them', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	let saves = 0;
	const editors: IEditorService = { ...emptyEditorServiceState, openEditor: async () => { }, focusActiveEditor() { }, saveAll: async () => { saves++; return { success: true, editors: [] }; } };
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, undefined, undefined, undefined, { editor: editors });
	const configuration = { id: 'parent', name: 'Parent', type: 'example', request: 'launch' as const, adapter: { program: 'adapter', arguments: [] }, arguments: {} };
	const parent = await service.startDebugging(configuration);
	const child = await service.startDebugging({ ...configuration, id: 'child' }, { parentSession: parent });
	const suppressed = await service.startDebugging({ ...configuration, id: 'suppressed' }, { suppressSaveBeforeStart: true });
	assert.equal(saves, 1);
	await service.stop(suppressed);
	await service.stop(child);
	await service.stop(parent);
});

for (const { root, os, folderPath, separator } of [
	{ root: URI.from({ scheme: 'file', path: '/workspace/project' }), os: OperatingSystem.Linux, folderPath: '/workspace/project', separator: '/' },
	{ root: URI.from({ scheme: 'file', path: '/c:/work/project' }), os: OperatingSystem.Windows, folderPath: 'C:\\work\\project', separator: '\\' },
	{ root: URI.from({ scheme: 'file', authority: 'build', path: '/share/project' }), os: OperatingSystem.Windows, folderPath: '\\\\build\\share\\project', separator: '\\' },
]) {
	test(`DebugService resolves adapter and launch data while retaining the source for restart on ${root.toString()}`, async () => {
		using resources = new DisposableStore();
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, undefined, undefined, undefined, { executionOS: os });
		const configuration = { id: 'resolved', name: 'Resolved', type: 'example', request: 'launch' as const, adapter: { program: '${workspaceFolder}${pathSeparator}adapter', arguments: ['${env:HOME}'], cwd: '${workspaceFolder}${/}src', env: { MODE: '${env:HOME}', LITERAL: '$HOME', TERM_PROGRAM: null } }, arguments: { cwd: '${workspaceFolder}', args: ['${workspaceFolderBasename}', '${workspaceFolder:project}${pathSeparator}app', '${env:HOME}', '${env:MISSING}'] } };
		const session = await service.startDebugging(configuration);
		assert.deepEqual(session.configuration, { ...configuration, dirId: 'workspace', workspaceFolderName: 'project' });
		const expectedAdapter = { dirId: 'workspace', program: `${folderPath}${separator}adapter`, arguments: ['/execution/home'], cwd: `${folderPath}${separator}src`, env: { MODE: '/execution/home', LITERAL: '$HOME', TERM_PROGRAM: null } };
		const expectedLaunch = { type: 'example', request: 'launch', name: 'Resolved', cwd: folderPath, args: ['project', `${folderPath}${separator}app`, '/execution/home', ''] };
		assert.deepEqual(processes.started.at(-1), expectedAdapter);
		assert.deepEqual(processes.requests.find(request => request.command === 'launch')?.arguments, expectedLaunch);
		const restarted = await service.restart(session);
		assert.equal(restarted.configuration, session.configuration);
		assert.equal(configuration.arguments.cwd, '${workspaceFolder}');
		assert.deepEqual(processes.started, [expectedAdapter, expectedAdapter]);
		assert.deepEqual(processes.requests.filter(request => request.command === 'launch').map(request => request.arguments), [expectedLaunch, expectedLaunch]);
		await service.stop(restarted);
	});
}

test('DebugService rejects a missing folder before executing preLaunchTask or starting the adapter', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	await assert.rejects(service.startDebugging({ id: 'invalid', name: 'Invalid', type: 'example', request: 'launch', adapter: { program: '${workspaceFolder:Missing}/adapter', arguments: [] }, arguments: {}, preLaunchTask: 'build' }));
	assert.deepEqual({ tasks: tasks.ran, adapters: processes.started }, { tasks: [], adapters: [] });
});

test('DebugService revokes a late admission after its workspace has changed', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const entered = new DeferredPromise<void>();
	const finish = new DeferredPromise<void>();
	const reserve = processes.reserveSession.bind(processes);
	let admitted: string | undefined;
	processes.reserveSession = async options => {
		const relation = await reserve(options);
		admitted = relation.id;
		void entered.complete(undefined);
		await finish.p;
		return relation;
	};
	using service = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const dispatch = assert.rejects(service.startDebugging({ id: 'changed', name: 'Changed', type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {}, preLaunchTask: 'build' }), isCancellationError);
	await entered.p;
	workspace.updateWorkspace({ id: 'replacement', uri: URI.file('/replacement') });
	void finish.complete(undefined);
	await dispatch;
	assert.deepEqual({ tasks: tasks.ran, adapters: processes.started }, { tasks: [], adapters: [] });
	assert.equal((await processes.manageSession(admitted!, 'read')).ended, true);
});

test('DebugService cancels dispatch when the workspace changes during preLaunchTask', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const entered = new DeferredPromise<void>();
	const finish = new DeferredPromise<void>();
	const run = tasks.run.bind(tasks);
	tasks.run = async task => {
		void entered.complete(undefined);
		await finish.p;
		return run(task);
	};
	using service = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const dispatch = assert.rejects(service.startDebugging({ id: 'changed', name: 'Changed', type: 'example', request: 'launch', adapter: { program: '${workspaceFolder}/adapter', arguments: [] }, arguments: {}, preLaunchTask: 'build' }), isCancellationError);
	await entered.p;
	workspace.updateWorkspace({ id: 'replacement', uri: URI.file('/replacement') });
	void finish.complete(undefined);
	await dispatch;
	assert.deepEqual(processes.started, []);
});

for (const change of ['workspace', 'dispose', 'stop', 'stopAll'] as const) {
	test(`Debug task discovery cancels promptly on ${change} and cannot start from a late catalog`, async () => {
		using resources = new DisposableStore();
		const root = URI.file('/workspace');
		using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		const entered = new DeferredPromise<void>();
		const catalog = new DeferredPromise<readonly IWorkspaceTask[]>();
		tasks.refresh = () => { void entered.complete(undefined); return catalog.p; };
		using service = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
		const pending = assert.rejects(service.startDebugging({ id: 'pending', name: 'Pending', type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {}, preLaunchTask: 'build' }), isCancellationError);
		await entered.p;
		if (change === 'workspace') workspace.updateWorkspace({ id: 'replacement', uri: URI.file('/replacement') });
		else if (change === 'dispose') service.dispose();
		else await service[change]();
		await pending;
		await catalog.complete(tasks.tasks);
		await Promise.resolve();
		assert.deepEqual({ tasks: tasks.ran, adapters: processes.started }, { tasks: [], adapters: [] });
	});
}

for (const change of ['workspace', 'stop', 'stopAll'] as const) test(`Debug task cancellation terminates a late running handle after ${change}`, async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const entered = new DeferredPromise<AbortSignal>();
	const released = new DeferredPromise<ITaskRun>();
	const terminated: ITaskRun[] = [];
	tasks.run = async (_task, signal) => { void entered.complete(signal!); return released.p; };
	tasks.terminate = async run => { terminated.push(run); };
	using service = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const pending = assert.rejects(service.startDebugging({ id: 'pending', name: 'Pending', type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {}, preLaunchTask: 'build' }), isCancellationError);
	const signal = await entered.p;
	if (change === 'workspace') workspace.updateWorkspace({ id: 'replacement', uri: URI.file('/replacement') });
	else await service[change]();
	assert.equal(signal.aborted, true);
	const run = { ...await FakeTaskService.prototype.run.call(tasks, tasks.tasks[0]!), status: 'running' as const };
	await released.complete(run);
	await pending;
	assert.deepEqual(terminated, [run]);
	assert.deepEqual(processes.started, []);
});

for (const operation of ['stop', 'stopAll'] as const) test(`Debug ${operation} cancels a launch while session admission is pending`, async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const entered = new DeferredPromise<void>();
	const released = new DeferredPromise<void>();
	const reserve = processes.reserveSession.bind(processes);
	processes.reserveSession = async request => { void entered.complete(); await released.p; return reserve(request); };
	const pending = assert.rejects(service.startDebugging({ id: 'pending', name: 'Pending', type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {}, preLaunchTask: 'build' }), isCancellationError);
	await entered.p;
	await service[operation]();
	await released.complete();
	await pending;
	assert.deepEqual({ tasks: tasks.ran, adapters: processes.started }, { tasks: [], adapters: [] });
});

test('Debug task selection uses the launch folder when task labels collide', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService([
		{ ...task('build'), id: 'other:build', dirId: 'other' },
		{ ...task('build'), id: 'workspace:build', dirId: 'workspace' },
	]);
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const session = await service.startDebugging({ id: 'scoped', name: 'Scoped', type: 'example', request: 'launch', dirId: 'workspace', adapter: { program: 'adapter', arguments: [] }, arguments: {}, preLaunchTask: 'build' });
	assert.equal(tasks.lastRun?.task.id, 'workspace:build');
	await service.stop(session);
});

test('Debug background readiness admits launch without treating its running status as failure', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using ready = new Emitter<void>();
	const listening = new DeferredPromise<void>();
	const originalRun = tasks.run.bind(tasks);
	tasks.run = async task => ({
		...await originalRun(task), task: { ...task, isBackground: true }, status: 'running', hasBackgroundMatcher: true,
		onDidBecomeReady: (listener: () => void) => {
			const subscription = ready.event(listener);
			void listening.complete(undefined);
			return subscription;
		},
	});
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const pending = service.startDebugging({ id: 'background', name: 'Background', type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {}, preLaunchTask: 'build' });
	await listening.p;
	assert.deepEqual(processes.started, []);
	ready.fire();
	const session = await pending;
	assert.equal(processes.started.length, 1);
	await service.stop(session);
});

test('Debug task selection and failure report errors in the selected language', async () => {
	using localization = toDisposable(resetNlsResolver);
	initializeTestLocalization('zh-CN');
	for (const outcome of ['missing', 'ambiguous', 'failed'] as const) {
		using resources = new DisposableStore();
		const catalogs = {
			missing: [],
			ambiguous: [{ ...task('build'), id: 'first' }, { ...task('build'), id: 'second' }],
			failed: [task('build')],
		};
		using tasks = new FakeTaskService(catalogs[outcome]);
		if (outcome === 'failed') {
			const originalRun = tasks.run.bind(tasks);
			tasks.run = async task => ({ ...await originalRun(task), status: 'failed', exitCode: 1 });
		}
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		const root = URI.file('/workspace');
		using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
		const messages = {
			missing: /未找到调试任务“build”/,
			ambiguous: /调试任务“build”存在多个匹配项/,
			failed: /调试 preLaunchTask 任务“build”：失败，退出代码为 1/,
		};
		await assert.rejects(service.startDebugging({ id: 'invalid', name: 'Invalid', type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {}, preLaunchTask: 'build' }), messages[outcome]);
		assert.deepEqual({ tasks: tasks.ran, adapters: processes.started }, { tasks: outcome === 'failed' ? ['build'] : [], adapters: [] });
	}
});

test('DebugService resolves command variables in the executable and task references once per start', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	let calls = 0;
	using commands = CommandsRegistry.registerMany([
		{ id: 'debug.test.adapter', handler: (_accessor, value) => { assert.equal((value as Record<string, unknown>).type, 'example'); return `/adapter-${++calls}`; } },
		{ id: 'debug.test.before', handler: () => 'build' },
		{ id: 'debug.test.after', handler: () => 'cleanup' },
	]);
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const configuration = { id: 'command', name: 'Command', type: 'example', request: 'launch' as const, adapter: { program: '${command:debug.test.adapter}', arguments: ['${workspaceFolder}'] }, arguments: { program: '${command:debug.test.adapter}', cwd: '${workspaceFolder}' }, preLaunchTask: '${command:debug.test.before}', postDebugTask: '${command:debug.test.after}' };
	const session = await service.startDebugging(configuration);
	assert.deepEqual(session.configuration, { ...configuration, dirId: 'workspace', workspaceFolderName: 'project' });
	assert.deepEqual(processes.started.at(-1), { dirId: 'workspace', program: '/adapter-1', arguments: ['/workspace'] });
	assert.deepEqual(processes.requests.find(request => request.command === 'launch')?.arguments, { type: 'example', request: 'launch', name: 'Command', program: '/adapter-1', cwd: '/workspace' });
	const restarted = await service.restart(session);
	assert.deepEqual(processes.started.at(-1), { dirId: 'workspace', program: '/adapter-2', arguments: ['/workspace'] });
	await service.stop(restarted);
	assert.deepEqual(tasks.ran, ['build', 'cleanup', 'build', 'cleanup']);
	assert.equal(configuration.adapter.program, '${command:debug.test.adapter}');
});

test('DebugService uses the selected debugger command aliases once per start and refreshes them on restart', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	let command = 'debug.test.alias.first';
	let generation = 1;
	let present = true;
	let calls = 0;
	using extensions = new TestExtensionService({
		_serviceBrand: undefined,
		list: async () => {
			const manifestJson = JSON.stringify({ name: 'aliases', publisher: 'ash', version: '1.0.0', contributes: { debuggers: [{ type: 'mapped', variables: { PickProcess: command } }] } });
			return normalizeExtensionCatalog({ generation, extensions: present ? [{ id: 'ash.aliases', name: 'aliases', publisher: 'ash', version: '1.0.0', displayName: 'Aliases', sourceKind: 'builtIn', manifestJson, manifestSha256: `sha256:${createHash('sha256').update(manifestJson).digest('hex')}`, packageSha256: `sha256:${'b'.repeat(64)}` }] : [], diagnostics: [] });
		},
		resources: new ExtensionResourceLoaderService(async () => { throw new Error('Command mappings do not read package resources'); }),
	});
	await extensions.reload();
	using commands = CommandsRegistry.registerMany([
		{ id: 'debug.test.alias.first', handler: (_accessor, value) => { calls++; assert.deepEqual(Object.keys(value as object).sort(), ['debugAdapter', 'name', 'preLaunchTask', 'program', 'request', 'type']); return '/first'; } },
		{ id: 'debug.test.alias.second', handler: () => { calls++; return '/second'; } },
		{ id: 'debug.test.alias.cancel', handler: () => undefined },
		{ id: 'PickProcess', handler: () => '/unmapped' },
	]);
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, undefined, undefined, extensions);
	const configuration = { id: 'mapped', name: 'Mapped', type: 'mapped', request: 'launch' as const, adapter: { program: '${command:PickProcess}', arguments: [] }, arguments: { program: '${command:PickProcess}' }, preLaunchTask: 'build' };
	const session = await service.startDebugging(configuration);
	assert.deepEqual({ process: processes.started.at(-1), launch: processes.requests.find(request => request.command === 'launch')?.arguments, calls }, { process: { dirId: 'workspace', program: '/first', arguments: [] }, launch: { type: 'mapped', request: 'launch', name: 'Mapped', program: '/first' }, calls: 1 });
	command = 'debug.test.alias.second'; generation++;
	await extensions.reload();
	const restarted = await service.restart(session);
	assert.deepEqual({ process: processes.started.at(-1), calls, source: restarted.configuration }, { process: { dirId: 'workspace', program: '/second', arguments: [] }, calls: 2, source: { ...configuration, dirId: 'workspace', workspaceFolderName: 'project' } });
	await service.stop(restarted);
	command = 'debug.test.alias.cancel'; generation++;
	await extensions.reload();
	const before = { tasks: tasks.ran.length, processes: processes.started.length };
	await assert.rejects(service.startDebugging(configuration), isCancellationError);
	assert.deepEqual({ tasks: tasks.ran.length, processes: processes.started.length }, before);
	const unrelated = await service.startDebugging({ ...configuration, id: 'unrelated', type: 'unrelated' });
	assert.deepEqual(processes.started.at(-1), { dirId: 'workspace', program: '/unmapped', arguments: [] });
	await service.stop(unrelated);
	present = false; generation++;
	await extensions.reload();
	const removed = await service.startDebugging(configuration);
	assert.deepEqual(processes.started.at(-1), { dirId: 'workspace', program: '/unmapped', arguments: [] });
	await service.stop(removed);
});

test('DebugService cancels before preLaunchTask and adapter launch when command resolution is canceled', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using command = CommandsRegistry.register('debug.test.cancel', () => undefined);
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	await assert.rejects(service.startDebugging({ id: 'cancel', name: 'Cancel', type: 'example', request: 'launch', adapter: { program: '${command:debug.test.cancel}', arguments: [] }, arguments: {}, preLaunchTask: 'build' }), isCancellationError);
	assert.deepEqual({ tasks: tasks.ran, processes: processes.started, sessions: service.sessions }, { tasks: [], processes: [], sessions: [] });
});

test('DebugService cannot launch into a replacement workspace after a pending command resolves', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const entered = new DeferredPromise<void>();
	const finish = new DeferredPromise<string>();
	using command = CommandsRegistry.register('debug.test.pending', () => { void entered.complete(undefined); return finish.p; });
	using service = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const pending = assert.rejects(service.startDebugging({ id: 'pending', name: 'Pending', type: 'example', request: 'launch', adapter: { program: '${command:debug.test.pending}', arguments: [] }, arguments: {}, preLaunchTask: 'build' }), /workspace changed/);
	await entered.p;
	workspace.updateWorkspace({ id: 'replacement', uri: URI.file('/replacement') });
	void finish.complete('/adapter');
	await pending;
	assert.deepEqual({ tasks: tasks.ran, processes: processes.started, sessions: service.sessions }, { tasks: [], processes: [], sessions: [] });
});

test('DebugService rejects an invalid resolved executable before task or process side effects', async () => {
	using resources = new DisposableStore();
	using localization = toDisposable(resetNlsResolver);
	initializeTestLocalization('zh-CN');
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using command = CommandsRegistry.register('debug.test.empty', () => '');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	await assert.rejects(service.startDebugging({ id: 'invalid', name: 'Invalid', type: 'example', request: 'launch', adapter: { program: '${command:debug.test.empty}', arguments: [] }, arguments: {}, preLaunchTask: 'build' }), { message: '解析后的调试适配器可执行文件为空，或包含无效的进程参数。' });
	assert.deepEqual({ tasks: tasks.ran, processes: processes.started }, { tasks: [], processes: [] });
});

test('DebugService resolves configured command inputs in adapter and launch data on start and restart, with cancellation before preLaunchTask', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const dom = new JSDOM('<!doctype html><body></body>');
	resources.add(toDisposable(() => dom.window.close()));
	const context = resources.add(new ContextKeyService());
	const quickInput = resources.add(new TestQuickInputService({ container: dom.window.document.body, contextKeyService: context }));
	const input = {
		version: '0.2.0',
		inputs: [{ id: 'adapter', type: 'command', command: 'debug.test.input', args: { mode: 'debug' } }],
		configurations: [{ name: 'Configured', type: 'example', request: 'launch', debugAdapter: { program: '${input:adapter}' }, program: '${input:adapter}', preLaunchTask: 'build' }],
	};
	let calls = 0;
	using command = CommandsRegistry.register('debug.test.input', (_accessor, args) => {
		assert.deepEqual(args, { mode: 'debug' });
		return ++calls === 3 ? undefined : `/adapter-${calls}`;
	});
	using service = createDebugService(resources, new FakeFileService(root, JSON.stringify(input)), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, context, quickInput);
	const configuration = (await service.refresh())[0]!;
	assert.equal(calls, 0);
	const session = await service.startDebugging(configuration);
	const restarted = await service.restart(session);
	await service.stop(restarted);
	assert.deepEqual(processes.started, [{ dirId: 'workspace', program: '/adapter-1', arguments: [] }, { dirId: 'workspace', program: '/adapter-2', arguments: [] }]);
	assert.deepEqual(processes.requests.filter(request => request.command === 'launch').map(request => request.arguments), [{ type: 'example', request: 'launch', name: 'Configured', program: '/adapter-1' }, { type: 'example', request: 'launch', name: 'Configured', program: '/adapter-2' }]);
	await assert.rejects(service.startDebugging(configuration), isCancellationError);
	assert.deepEqual(tasks.ran, ['build', 'build']);
	assert.equal(processes.started.length, 2);
	assert.equal(configuration.adapter?.program, '${input:adapter}');
});


test('DebugService validates all compound references before running its pre-launch task', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	const document = JSON.stringify({ version: '0.2.0', configurations: [], compounds: [{ name: 'Missing', configurations: [{ name: 'Launch', folder: 'Missing' }], preLaunchTask: 'prepare' }] });
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using service = createDebugService(resources, new FakeFileService(root, document), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	await service.refresh();
	await assert.rejects(service.startCompound(service.compounds[0]!), /was not found/);
	assert.deepEqual({ tasks: tasks.ran, adapters: processes.started }, { tasks: [], adapters: [] });
});


test('DebugService resolves Host-broker adapter descriptors only at dispatch and reevaluates restart', async () => {
	const root = URI.file('/workspace');
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
	const calls: unknown[] = [];
	using registration = adapters.registerFactories([createExtensionHostDebugAdapterFactory('hosted', 'extension:hosted', async (operation, payload, signal) => {
		assert.equal(signal.aborted, false);
		assert.deepEqual(tasks.ran, Array(calls.length + 1).fill('build'));
		calls.push({ operation, payload: JSON.parse(JSON.stringify(payload)) });
		return { program: `/adapter-${calls.length}`, arguments: ['', ' literal '] };
	}, workspace)]);
	const document = JSON.stringify({ version: '0.2.0', configurations: [{ name: 'Hosted', type: 'hosted', request: 'launch', program: '${workspaceFolder}/app', preLaunchTask: 'build' }] });
	using service = createDebugService(resources, new FakeFileService(root, document), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	await service.refresh();
	assert.deepEqual(calls, []);
	const session = await service.start(service.configurations[0]!);
	const restarted = await service.restart(session);
	await service.stop(restarted);
	assert.deepEqual(calls, [session.id, restarted.id].map(id => ({ operation: 'createDebugAdapterDescriptor', payload: { configuration: { program: '/workspace/app', name: 'Hosted', type: 'hosted', request: 'launch' }, session: { id, workspaceFolder: { uri: root.toString(), name: 'workspace', index: 0 } }, dirId: 'workspace' } })));
	assert.deepEqual(processes.started, [1, 2].map(index => ({ program: `/adapter-${index}`, arguments: ['', ' literal '], dirId: 'workspace' })));
	assert.equal(service.configurations[0]?.adapter, undefined);
});

for (const result of ['succeeded', 'failed'] as const) {
	test(`DebugService waits for a ${result} pre-launch build before invoking the descriptor factory`, async () => {
		using resources = new DisposableStore();
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		using buildStatus = new Emitter<TaskRunStatus>();
		const entered = new DeferredPromise<void>();
		let buildResult: TaskRunStatus = 'running';
		tasks.run = async task => {
			tasks.ran.push(task.label);
			void entered.complete(undefined);
			return { task, runId: 'fixture-run', readOutput: (cursor: number) => ({ text: '', cursor, nextCursor: cursor, truncated: false, hasMore: false }), terminalId: 'build', get status() { return buildResult; }, get exitCode() { return buildResult === 'succeeded' ? 0 : buildResult === 'failed' ? 1 : undefined; }, onDidChangeStatus: buildStatus.event };
		};
		let descriptors = 0;
		using registration = adapters.registerFactories([{ type: 'hosted', label: 'Hosted', sourceId: 'host', createDebugAdapterDescriptor: async () => { descriptors++; assert.equal(buildResult, 'succeeded'); return { program: 'compiled-adapter', arguments: [] }; } }]);
		const root = URI.file('/workspace');
		using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
		const pending = service.startDebugging({ id: 'build', name: 'Build', type: 'hosted', request: 'launch', arguments: {}, preLaunchTask: 'build' });
		const failure = result === 'failed' ? assert.rejects(pending, /preLaunchTask 'build' failed/) : undefined;
		await entered.p;
		assert.deepEqual({ descriptors, processes: processes.started }, { descriptors: 0, processes: [] });
		buildResult = result;
		buildStatus.fire(result);
		if (failure) {
			await failure;
			assert.deepEqual({ descriptors, processes: processes.started }, { descriptors: 0, processes: [] });
		} else {
			const session = await pending;
			assert.equal(descriptors, 1);
			await service.stop(session);
		}
	});
}

for (const change of ['workspace', 'factory', 'dispose', 'stop', 'stopAll'] as const) {
	test(`DebugService cancels a pending descriptor on ${change} without starting its adapter process`, async () => {
		const root = URI.file('/workspace');
		using resources = new DisposableStore();
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		const entered = new DeferredPromise<AbortSignal>();
		const result = new DeferredPromise<{ program: string; arguments: string[]; }>();
		using registration = adapters.registerFactories([{ type: 'hosted', label: 'Hosted', sourceId: 'extension:hosted', createDebugAdapterDescriptor: async (_configuration, signal) => { void entered.complete(signal); return result.p; } }]);
		using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
		using service = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
		let preparingSession: IDebugSession | undefined;
		let published = 0;
		using preparing = service.onWillNewSession(session => { preparingSession = session; });
		using publishing = service.onDidNewSession(() => { published++; });
		const pending = assert.rejects(service.startDebugging({ id: 'pending', name: 'Pending', type: 'hosted', request: 'launch', arguments: {}, preLaunchTask: 'build' }), isCancellationError);
		const signal = await entered.p;
		assert.equal(service.session, undefined);
		if (change === 'workspace') workspace.updateWorkspace({ id: 'replacement', uri: URI.file('/replacement') });
		else if (change === 'factory') registration.dispose();
		else if (change === 'dispose') service.dispose();
		else await service[change]();
		await pending;
		assert.equal(signal.aborted, true);
		void result.complete({ program: 'late-adapter', arguments: [] });
		await Promise.resolve();
		assert.ok(preparingSession instanceof DebugSession);
		assert.equal(preparingSession.isDisposed, true);
		assert.equal(service.getSession(preparingSession.id), undefined);
		assert.deepEqual({ tasks: tasks.ran, adapters: processes.started, sessions: service.sessions, published }, { tasks: ['build'], adapters: [], sessions: [], published: 0 });
	});
}

test('Debug stop during session preparation prevents descriptor and tracker invocation', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	let descriptors = 0;
	let trackerCreations = 0;
	using factory = adapters.registerFactories([{
		type: 'hosted', label: 'Hosted', sourceId: 'host',
		createDebugAdapterDescriptor: async () => { descriptors++; return { program: 'adapter', arguments: [] }; },
	}]);
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	using trackers = service.registerDebugAdapterTrackerFactories([{
		id: 'tracker', type: '*', createDebugAdapterTracker: () => { trackerCreations++; return toDisposable(() => { }); },
	}]);
	let stopping: Promise<void> | undefined;
	using listener = service.onWillNewSession(() => { stopping = service.stop(); });
	await assert.rejects(service.startDebugging({ id: 'pending', name: 'Pending', type: 'hosted', request: 'launch', arguments: {} }), isCancellationError);
	await stopping;
	assert.deepEqual({ descriptors, trackerCreations, adapters: processes.started, sessions: service.sessions }, { descriptors: 0, trackerCreations: 0, adapters: [], sessions: [] });
});

test('Debug stop prevents publication when the final session read completes late', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const entered = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	const manage = processes.manageSession.bind(processes);
	let held = false;
	processes.manageSession = async (id, operation) => {
		const relation = await manage(id, operation);
		if (operation === 'read' && processes.started.length && !held) {
			held = true;
			void entered.complete();
			await release.p;
		}
		return relation;
	};
	let published = 0;
	using listener = service.onDidNewSession(() => { published++; });
	const pending = assert.rejects(service.startDebugging({ id: 'pending', name: 'Pending', type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {} }), isCancellationError);
	await entered.p;
	await service.stop();
	await release.complete();
	await pending;
	assert.deepEqual({ published, sessions: service.sessions, closed: processes.closed }, { published: 0, sessions: [], closed: ['debug-1'] });
});

test('unrelated provider retirement preserves a pending Debug configuration resolver', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const entered = new DeferredPromise<AbortSignal>();
	const finish = new DeferredPromise<void>();
	using provider = service.registerDebugConfigurationProviders([{ id: 'selected', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Initial, resolveDebugConfiguration: async (_folder, config, signal) => { void entered.complete(signal); await finish.p; return config; } }]);
	using unrelated = service.registerDebugConfigurationProviders([{ id: 'unrelated', type: 'other', triggerKind: DebugConfigurationProviderTriggerKind.Initial, provideDebugConfigurations: () => [] }]);
	await service.refresh();
	const pending = service.start(service.configurations[0]!);
	const signal = await entered.p;
	unrelated.dispose();
	assert.equal(signal.aborted, false);
	await finish.complete();
	const session = await pending;
	assert.equal(processes.started.length, 1);
	await service.stop(session);
});

test('unrelated provider retirement preserves pending Debug configuration discovery', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const entered = new DeferredPromise<AbortSignal>();
	const finish = new DeferredPromise<readonly DebugConfiguration[]>();
	using provider = service.registerDebugConfigurationProviders([{ id: 'selected', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Dynamic, provideDebugConfigurations: async (_folder, signal) => { void entered.complete(signal); return finish.p; } }]);
	using unrelated = service.registerDebugConfigurationProviders([{ id: 'unrelated', type: 'other', triggerKind: DebugConfigurationProviderTriggerKind.Initial, provideDebugConfigurations: () => [] }]);
	const pending = service.provideDebugConfigurations(root, undefined, DebugConfigurationProviderTriggerKind.Dynamic);
	const signal = await entered.p;
	unrelated.dispose();
	assert.equal(signal.aborted, false);
	const configurations = [{ name: 'Retained', type: 'example', request: 'launch' as const }];
	await finish.complete(configurations);
	assert.deepEqual(await pending, configurations);
});

test('unrelated factory retirement preserves a pending Debug adapter descriptor', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const entered = new DeferredPromise<AbortSignal>();
	const finish = new DeferredPromise<{ program: string; arguments: string[]; }>();
	using factory = adapters.registerFactories([{ type: 'selected', label: 'Selected', sourceId: 'selected', createDebugAdapterDescriptor: async (_config, signal) => { void entered.complete(signal); return finish.p; } }]);
	using unrelated = adapters.registerFactories([createStaticDebugAdapterFactory('other', 'Other', 'other', { program: 'other-adapter', arguments: [] })]);
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const pending = service.startDebugging({ id: 'selected', name: 'Selected', type: 'selected', request: 'launch', arguments: {} });
	const signal = await entered.p;
	unrelated.dispose();
	assert.equal(signal.aborted, false);
	await finish.complete({ program: 'selected-adapter', arguments: [] });
	const session = await pending;
	assert.equal(processes.started.length, 1);
	assert.equal((processes.started[0] as { program: string; }).program, 'selected-adapter');
	await service.stop(session);
});

test('factory retirement during Debug session preparation prevents descriptor invocation', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	let calls = 0;
	using factory = adapters.registerFactories([{ type: 'selected', label: 'Selected', sourceId: 'selected', createDebugAdapterDescriptor: async () => { calls++; return { program: 'selected-adapter', arguments: [] }; } }]);
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	using listener = service.onWillNewSession(() => factory.dispose());
	await assert.rejects(service.startDebugging({ id: 'selected', name: 'Selected', type: 'selected', request: 'launch', arguments: {} }), isCancellationError);
	assert.equal(calls, 0);
	assert.deepEqual(processes.started, []);
});

test('DebugService keeps a pending launch alive across an unchanged discovery refresh', async () => {
	const root = URI.file('/workspace');
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const entered = new DeferredPromise<AbortSignal>();
	const result = new DeferredPromise<{ program: string; arguments: string[]; }>();
	using registration = adapters.registerFactories([{ type: 'hosted', label: 'Hosted', sourceId: 'extension:hosted', createDebugAdapterDescriptor: async (_configuration, signal) => { void entered.complete(signal); return result.p; } }]);
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const pending = service.startDebugging({ id: 'pending', name: 'Pending', type: 'hosted', request: 'launch', arguments: {} });
	const signal = await entered.p;
	await service.refresh();
	assert.equal(signal.aborted, false);
	void result.complete({ program: 'adapter', arguments: [] });
	const session = await pending;
	assert.deepEqual(processes.started, [{ dirId: 'workspace', program: 'adapter', arguments: [] }]);
	await service.stop(session);
});


test('DebugService closes a late initialized adapter instead of publishing it into a replacement workspace', async () => {
	const root = URI.file('/workspace');
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
	const entered = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	const closed: string[] = [];
	const close = processes.close.bind(processes);
	processes.close = async id => { closed.push(id); await close(id); };
	const start = processes.start.bind(processes);
	processes.start = async options => { void entered.complete(undefined); await release.p; return start(options); };
	using service = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	let published = 0;
	using listener = service.onDidChangeSession(session => { if (session) published++; });
	const pending = assert.rejects(service.startDebugging({ id: 'pending', name: 'Pending', type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {} }), isCancellationError);
	await entered.p;
	workspace.updateWorkspace({ id: 'replacement', uri: URI.file('/replacement') });
	void release.complete(undefined);
	await pending;
	assert.deepEqual({ published, sessions: service.sessions, closed }, { published: 0, sessions: [], closed: ['debug-1'] });
});


suite('Debug service release', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('disposing the service releases every adapter once and clears session ownership', async () => {
		using resources = new DisposableStore();
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		using storage = new TestStorageService();
		const closed: string[] = [];
		const close = processes.close.bind(processes);
		processes.close = async id => { closed.push(id); await close(id); };
		const root = URI.file('/workspace');
		using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, storage, tasks, adapters);
		await service.refresh();
		const sessions = await service.startCompound(service.compounds[0]!);
		service.dispose();
		await Promise.resolve();
		assert.deepEqual({ closed, sessions: service.sessions, tasks: tasks.ran }, { closed: sessions.map((_session, index) => `debug-${index + 1}`), sessions: [], tasks: ['prepare', 'build'] });
	});
});


test('Debug configuration providers run around variable substitution and preserve the source for restart', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const order: string[] = [];
	using providers = service.registerDebugConfigurationProviders([
		{
			id: 'wildcard', type: '*', triggerKind: DebugConfigurationProviderTriggerKind.Initial,
			resolveDebugConfiguration: async (_folder, config) => { order.push('wildcard-before'); assert.equal(config.program, '${workspaceFolder}/provided'); return config; },
			resolveDebugConfigurationWithSubstitutedVariables: async (_folder, config) => { order.push('wildcard-after'); return config; },
		},
		{
			id: 'specific', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Dynamic,
			resolveDebugConfiguration: async (folder, config, signal) => {
				assert.equal(folder?.toString(), root.toString());
				assert.equal(signal.aborted, false);
				order.push('specific-before');
				return { ...config, program: '${workspaceFolder}/provided' };
			},
			resolveDebugConfigurationWithSubstitutedVariables: async (_folder, config) => {
				assert.equal(config.program, '/workspace/provided');
				order.push('specific-after');
				return { ...config, preLaunchTask: 'build', injected: true };
			},
		},
	]);
	await service.refresh();
	const source = service.configurations[1]!;
	const session = await service.start(source);
	const restarted = await service.restart(session);
	await service.stop(restarted);
	assert.deepEqual(order, Array(2).fill(['specific-before', 'wildcard-before', 'specific-after', 'wildcard-after']).flat());
	assert.deepEqual(tasks.ran, ['build', 'build']);
	assert.deepEqual(processes.requests.filter(request => request.command === 'launch').map(request => request.arguments), Array(2).fill({ type: 'example', request: 'launch', name: 'Two', program: '/workspace/provided', injected: true }));
	assert.equal(source.arguments.program, undefined);
	assert.equal(source.preLaunchTask, undefined);
});

test('Debug configuration templates exclude Dynamic providers and validate results before writing a document', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const template = { name: 'Generated', type: 'example', request: 'launch' as const, debugAdapter: { program: 'adapter' }, program: '${workspaceFolder}/app' };
	using providers = service.registerDebugConfigurationProviders([
		{ id: 'initial', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Initial, provideDebugConfigurations: async () => [template] },
		{ id: 'dynamic', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Dynamic, provideDebugConfigurations: async () => assert.fail('Dynamic templates require explicit discovery') },
	]);
	const generated = await service.provideDebugConfigurations(root);
	assert.deepEqual(generated, [template]);
	template.program = 'changed';
	assert.equal(generated[0]!.program, '${workspaceFolder}/app');
	providers.replace([{ id: 'invalid', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Initial, provideDebugConfigurations: async () => [{ name: 'Invalid', type: 'example', request: 'launch', debugAdapter: { program: 42 } }] }]);
	await assert.rejects(service.provideDebugConfigurations(root), /program/);
	await assert.rejects(service.provideDebugConfigurations(URI.file('/other')), isCancellationError);
	assert.deepEqual(processes.started, []);
});

for (const cancellation of ['undefined result', 'provider retirement', 'workspace replacement'] as const) {
	test(`Debug configuration resolution cancels on ${cancellation} before tasks or adapter startup`, async () => {
		using resources = new DisposableStore();
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		const root = URI.file('/workspace');
		using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
		using service = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
		const entered = new DeferredPromise<AbortSignal>();
		const finish = new DeferredPromise<null | undefined>();
		using providers = service.registerDebugConfigurationProviders([{ id: 'pending', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Initial, resolveDebugConfiguration: async (_folder, _config, signal) => { void entered.complete(signal); return finish.p; } }]);
		await service.refresh();
		const pending = assert.rejects(service.start(service.configurations[0]!), isCancellationError);
		const signal = await entered.p;
		if (cancellation === 'provider retirement') providers.dispose();
		if (cancellation === 'workspace replacement') workspace.updateWorkspace({ id: 'other', uri: URI.file('/other') });
		if (cancellation !== 'undefined result') assert.equal(signal.aborted, true);
		await finish.complete(undefined);
		await pending;
		assert.deepEqual({ tasks: tasks.ran, adapters: processes.started }, { tasks: [], adapters: [] });
	});
}


test('Debug configuration type redirection visits the new provider and bounds cycles before DAP launch', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const calls: string[] = [];
	using providers = service.registerDebugConfigurationProviders([
		{ id: 'example', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Initial, resolveDebugConfiguration: async (_folder, config) => { calls.push('example'); return { ...config, type: 'redirected' }; } },
		{ id: 'redirected', type: 'redirected', triggerKind: DebugConfigurationProviderTriggerKind.Initial, resolveDebugConfiguration: async (_folder, config) => { calls.push('redirected'); return { ...config, type: 'example', program: '${workspaceFolder}/redirected' }; } },
	]);
	await service.refresh();
	const session = await service.start(service.configurations[1]!);
	assert.deepEqual(calls, ['example', 'redirected']);
	assert.deepEqual(processes.requests.find(request => request.command === 'launch')?.arguments, { type: 'example', request: 'launch', name: 'Two', program: '/workspace/redirected' });
	await service.stop(session);
});

test('Debug configuration template cancellation never enters an already canceled callback', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	using providers = service.registerDebugConfigurationProviders([{ id: 'initial', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Initial, provideDebugConfigurations: () => assert.fail('Canceled discovery must not enter extension code') }]);
	const controller = new AbortController();
	controller.abort();
	await assert.rejects(service.provideDebugConfigurations(root, controller.signal), isCancellationError);
});


test('Debug configuration redirection selects the contributed adapter without exposing defaults to extensions', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using factories = adapters.registerFactories([
		createStaticDebugAdapterFactory('example', 'Old', 'old', { program: 'old-adapter', arguments: [] }),
		createStaticDebugAdapterFactory('redirected', 'New', 'new', { program: '${env:HOME}/adapter', arguments: ['${workspaceFolder}'] }),
	]);
	const root = URI.file('/workspace');
	const document = JSON.stringify({ version: '0.2.0', configurations: [{ name: 'Redirect', type: 'example', request: 'launch' }] });
	using service = createDebugService(resources, new FakeFileService(root, document), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	using providers = service.registerDebugConfigurationProviders([
		{ id: 'before', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Initial, resolveDebugConfiguration: async (_folder, config) => { assert.equal(config.debugAdapter, undefined); return { ...config, type: 'redirected' }; } },
		{ id: 'after', type: 'redirected', triggerKind: DebugConfigurationProviderTriggerKind.Initial, resolveDebugConfigurationWithSubstitutedVariables: async (_folder, config) => { assert.equal(config.debugAdapter, undefined); return config; } },
	]);
	await service.refresh();
	const session = await service.start(service.configurations[0]!);
	assert.deepEqual(processes.started, [{ program: '/execution/home/adapter', arguments: ['/workspace'], dirId: 'workspace' }]);
	await service.stop(session);
});

test('Debug templates can obtain their adapter from a configuration resolver at dispatch', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	const document = JSON.stringify({ version: '0.2.0', configurations: [{ name: 'Provided', type: 'provided', request: 'launch' }] });
	using service = createDebugService(resources, new FakeFileService(root, document), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	let calls = 0;
	using providers = service.registerDebugConfigurationProviders([{
		id: 'provided', type: 'provided', triggerKind: DebugConfigurationProviderTriggerKind.Initial,
		provideDebugConfigurations: async () => [{ name: 'Provided', type: 'provided', request: 'launch' }],
		resolveDebugConfiguration: async (_folder, config) => { calls++; return { ...config, debugAdapter: { program: 'provided-adapter' } }; },
	}]);
	assert.equal((await service.provideDebugConfigurations(root)).length, 1);
	await service.refresh();
	assert.equal(calls, 0, 'discovery never invokes resolution');
	const session = await service.start(service.configurations[0]!);
	assert.equal(calls, 1);
	assert.deepEqual(processes.started, [{ program: 'provided-adapter', arguments: [], dirId: 'workspace' }]);
	await service.stop(session);
});

for (const selection of ['accept', 'escape', 'workspace replacement'] as const) {
	test(`Select and Start Debugging uses Dynamic providers and handles ${selection} without saving a configuration`, async () => {
		using resources = new DisposableStore();
		using localization = toDisposable(resetNlsResolver);
		initializeTestLocalization('zh-CN');
		const root = URI.file('/workspace');
		using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		const dom = new JSDOM('<!doctype html><body></body>');
		resources.add(installTestElementHeights(dom.window.document));
		resources.add(toDisposable(() => dom.window.close()));
		const context = resources.add(new ContextKeyService());
		const quickInput = resources.add(new TestQuickInputService({ container: dom.window.document.body, contextKeyService: context }));
		const files = new FakeFileService(root);
		using service = createDebugService(resources, files, workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, context, quickInput);
		const entered = new DeferredPromise<AbortSignal>();
		const finish = new DeferredPromise<readonly { name: string; type: string; request: 'launch'; debugAdapter: { program: string; }; program: string; }[]>();
		const configuration = { name: 'Dynamic launch', type: 'example', request: 'launch' as const, debugAdapter: { program: 'dynamic-adapter' }, program: '${workspaceFolder}/app' };
		using providers = service.registerDebugConfigurationProviders([
			{ id: 'initial', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Initial, provideDebugConfigurations: () => assert.fail('Selection must not query Initial providers') },
			{ id: 'dynamic', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Dynamic, provideDebugConfigurations: (folder, signal) => { assert.equal(folder?.toString(), root.toString()); void entered.complete(signal); return finish.p; } },
		]);
		const actionServices = resources.add(new InstantiationService(new ServiceCollection([IPathService, new SyncDescriptor(BrowserPathService)], ...testWorkbenchHostServices(createDisconnectedRendererApi()).entries(), [IConfigurationService, new SyncDescriptor(WorkbenchConfigurationService)], [IDebugService, service], [IWorkspaceContextService, workspace], [IQuickInputService, quickInput])));
		const commands = new CommandService(actionServices);
		const pending = commands.executeCommand(SELECT_AND_START_ID);
		const signal = await entered.p;
		const input = dom.window.document.querySelector<HTMLInputElement>('.ash-quick-pick input')!;
		assert.ok(input);
		assert.equal(input.getAttribute('aria-label'), '选择调试配置');
		if (selection === 'accept') {
			await finish.complete([configuration]);
			await new Promise<void>(resolve => {
				const observer = new dom.window.MutationObserver(() => { if (dom.window.document.body.textContent?.includes('Dynamic launch')) { observer.disconnect(); resolve(); } });
				resources.add(toDisposable(() => observer.disconnect()));
				if (dom.window.document.body.textContent?.includes('Dynamic launch')) resolve();
				else observer.observe(dom.window.document.body, { subtree: true, childList: true });
			});
			input.value = 'Dynamic launch';
			input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
			input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		} else if (selection === 'escape') {
			input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		} else workspace.updateWorkspace({ id: 'replacement', uri: URI.file('/replacement') });
		await pending;
		assert.equal(signal.aborted, selection !== 'accept');
		assert.equal(quickInput.currentQuickInput, undefined);
		assert.deepEqual(service.configurations.map(config => config.name), selection === 'workspace replacement' ? [] : ['One', 'Two']);
		if (selection === 'accept') {
			assert.deepEqual(processes.started, [{ program: 'dynamic-adapter', arguments: [], dirId: 'workspace' }]);
			assert.deepEqual(processes.requests.find(request => request.command === 'launch')?.arguments, { type: 'example', request: 'launch', name: 'Dynamic launch', program: '/workspace/app' });
			await service.stop();
		} else {
			await finish.complete([configuration]);
			assert.deepEqual({ tasks: tasks.ran, processes: processes.started, sessions: service.sessions }, { tasks: [], processes: [], sessions: [] });
		}
	});
}

test('debug discovery and launch wait for the requested dormant provider before taking an execution lifetime', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using extensions = new TestExtensionService();
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, undefined, undefined, extensions);
	const events: string[] = [];
	const registered = new Set<string>();
	using activation = extensions.registerActivationHandler(async event => {
		events.push(event);
		if (registered.has(event)) return;
		registered.add(event);
		if (event === 'onDebugInitialConfigurations' || event === 'onDebugDynamicConfigurations') {
			resources.add(service.registerDebugConfigurationProviders([{
				id: event, type: 'example', triggerKind: event === 'onDebugInitialConfigurations' ? 1 : 2,
				provideDebugConfigurations: () => [{ name: event, type: 'example', request: 'launch', debugAdapter: { program: 'adapter' } }],
			}]));
		} else if (event === 'onDebugResolve:example') {
			resources.add(service.registerDebugConfigurationProviders([{
				id: event, type: 'example', triggerKind: 1,
				resolveDebugConfiguration: (_folder, configuration, signal) => {
					assert.equal(signal.aborted, false);
					return { ...configuration, activatedResolver: true };
				},
			}]));
		}
	});
	assert.equal((await service.provideDebugConfigurations(root))[0]!.name, 'onDebugInitialConfigurations');
	assert.equal((await service.provideDebugConfigurations(root, undefined, DebugConfigurationProviderTriggerKind.Dynamic))[0]!.name, 'onDebugDynamicConfigurations');
	const session = await service.startDebugging({ id: 'lazy', name: 'Lazy', type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {} });
	await service.stop(session);
	assert.deepEqual(events, ['onDebug', 'onDebugInitialConfigurations', 'onDebug', 'onDebugDynamicConfigurations', 'onDebug', 'onDebugResolve:example']);
	assert.deepEqual(processes.requests.find(request => request.command === 'launch')!.arguments, { type: 'example', request: 'launch', name: 'Lazy', activatedResolver: true });
});

test('Debug configuration redirection activates its dormant provider and retains existing owners through adapter launch', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using extensions = new TestExtensionService();
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, undefined, undefined, extensions);
	const originalFactory = createStaticDebugAdapterFactory('example', 'Original', 'original', { program: 'original-adapter', arguments: [] });
	using factories = adapters.registerFactories([originalFactory]);
	const originalProvider = {
		id: 'original', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Initial,
		resolveDebugConfiguration: (_folder: URI | undefined, configuration: DebugConfiguration) => ({ ...configuration, type: 'redirected' }),
	};
	using providers = service.registerDebugConfigurationProviders([originalProvider]);
	const events: string[] = [];
	using activation = extensions.registerActivationHandler(async event => {
		events.push(event);
		if (event !== 'onDebugResolve:redirected') return;
		factories.replace([originalFactory, createStaticDebugAdapterFactory('redirected', 'Redirected', 'redirected', { program: 'redirected-adapter', arguments: [] })]);
		providers.replace([originalProvider, {
			id: 'redirected', type: 'redirected', triggerKind: DebugConfigurationProviderTriggerKind.Initial,
			resolveDebugConfiguration: (_folder, configuration, signal) => {
				assert.equal(signal.aborted, false);
				return { ...configuration, activatedTarget: '${workspaceFolder}/target' };
			},
		}]);
	});
	const session = await service.startDebugging({ id: 'redirect', dirId: 'workspace', name: 'Redirect', type: 'example', request: 'launch', adapterExplicit: false, arguments: {} });
	assert.deepEqual(events, ['onDebug', 'onDebugResolve:example', 'onDebugResolve:redirected']);
	assert.deepEqual(processes.started, [{ program: 'redirected-adapter', arguments: [], dirId: 'workspace' }]);
	assert.deepEqual(processes.requests.find(request => request.command === 'launch')?.arguments, { type: 'redirected', request: 'launch', name: 'Redirect', activatedTarget: '/workspace/target' });
	await service.stop(session);
});

test('workspace retirement during debug extension activation prevents provider invocation and adapter spawn', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using extensions = new TestExtensionService();
	const root = URI.file('/workspace');
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
	using service = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, undefined, undefined, extensions);
	const entered = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	using activation = extensions.registerActivationHandler(async () => { void entered.complete(undefined); await release.p; });
	const launch = assert.rejects(service.startDebugging({ id: 'lazy', name: 'Lazy', type: 'example', request: 'launch', adapter: { program: 'adapter', arguments: [] }, arguments: {} }), isCancellationError);
	await entered.p;
	workspace.updateWorkspace({ id: 'next', uri: URI.file('/next') });
	void release.complete(undefined);
	await launch;
	assert.equal(processes.started.length, 0);
	assert.deepEqual(tasks.ran, []);
});


suite('Extension debug session lifecycle', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const retirement of ['deadline', 'workspace', 'factory', 'stop'] as const) {
		test(`releases late tracker creation after ${retirement} using the real Debug owner`, async () => {
			using resources = new DisposableStore();
			const services = workbenchInstantiationService(resources);
			const root = URI.file('/workspace');
			const workspace = services.get(IWorkspaceContextService) as TestWorkspaceService;
			services.registerInstance(IFileService, resources.add(createTestFileService(new FakeFileService(root))));
			services.registerInstance(IPathService, testPathService(workspace));
			services.registerInstance(ILogService, new NullLoggerService());
			services.registerInstance(IMarkerService, resources.add(new MarkerService()));
			registerTestExtensionService(resources, services);
			services.registerInstance(ITerminalProcessService, createDisconnectedRendererApi().terminal);
			registerTestWorkbenchHostServices(services, createDisconnectedRendererApi());
			services.registerSingleton(ILabelService, () => services.createInstance(LabelService));
			services.registerInstance(IConfigurationResolverService, resources.add(services.createInstance(ConfigurationResolverService)));
			registerTerminalProfiles(services);
			registerTestTerminalCreationServices(services);
			services.registerInstance(ITerminalService, resources.add(services.createInstance(TerminalService)));
			registerTestWorkbenchInteractionServices(resources, services);
			services.registerInstance(ITaskService, resources.add(services.createInstance(TaskService)));
			const processes = resources.add(new FakeDebugAdapterProcessService());
			services.registerInstance(IDebugAdapterProcessService, processes);
			services.registerInstance(IAdapterManager, resources.add(new AdapterManager()));
			if (!services.has(IEditorService)) services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { }, focusActiveEditor() { } });
			if (!services.has(IEditorGroupsService)) services.registerInstance(IEditorGroupsService, {} as IEditorGroupsService);
			const debug = resources.add(createDebugServiceInstance(services));
			await debug.refresh();
			const entered = new DeferredPromise<void>();
			const release = new DeferredPromise<void>();
			const disposed = new DeferredPromise<void>();
			let immediateDisposed = 0;
			let started = 0;
			const registration = resources.add(debug.registerDebugAdapterTrackerFactories([
				{ id: 'immediate', type: '*', createDebugAdapterTracker: () => Object.assign(toDisposable(() => immediateDisposed++), { onWillStartSession: () => { started++; } }) },
				{
					id: 'pending', type: '*', createDebugAdapterTracker: async () => {
						void entered.complete(undefined);
						await release.p;
						return toDisposable(() => { void disposed.complete(undefined); });
					}
				},
			]));
			let preparingSessionId = '';
			resources.add(debug.onWillNewSession(session => { preparingSessionId = session.id; }));
			const launch = debug.startDebugging(debug.configurations[1]!);
			await entered.p;
			if (retirement === 'workspace') {
				workspace.updateWorkspace({ id: 'retired', folders: [] });
				await assert.rejects(launch, isCancellationError);
				assert.equal(processes.started.length, 0);
			} else if (retirement === 'stop') {
				const cancelled = assert.rejects(launch, isCancellationError);
				await debug.stop(debug.getSession(preparingSessionId)!);
				await cancelled;
				assert.equal(processes.started.length, 0);
			} else if (retirement === 'factory') {
				registration.dispose();
				await release.complete(undefined);
				await disposed.p;
				const session = await launch;
				await debug.stop(session);
			} else {
				const session = await launch;
				assert.equal(processes.started.length, 1);
				assert.equal(started, 0);
				await debug.stop(session);
			}
			await release.complete(undefined);
			await disposed.p;
			assert.equal(immediateDisposed, 1);
		});
	}



	for (const launchKind of ['explicit', 'factory', 'factory default', 'server', 'pipe', 'debugServer', 'factory failure', 'factory empty'] as const) {
		for (const retireObserver of [false, true]) {
			if (['factory failure', 'factory empty', 'server', 'pipe', 'debugServer'].includes(launchKind) && retireObserver) continue;
			test(`routes ${launchKind} launches and custom DAP requests to real sessions and observes resource release with observer retirement ${retireObserver}`, async () => {
				using resources = new DisposableStore();
				using localization = toDisposable(resetNlsResolver);
				if (launchKind === 'factory empty' || launchKind === 'explicit' && !retireObserver) { initializeTestLocalization('zh-CN'); }
				const services = workbenchInstantiationService(resources);
				const root = URI.file('/workspace');
				const workspace = services.get(IWorkspaceContextService);
				services.registerInstance(IFileService, resources.add(createTestFileService(new FakeFileService(root))));
				services.registerInstance(IPathService, testPathService(workspace));
				services.registerInstance(ILogService, new NullLoggerService());
				services.registerInstance(IMarkerService, resources.add(new MarkerService()));
				registerTestExtensionService(resources, services);
				services.registerInstance(ITerminalProcessService, createDisconnectedRendererApi().terminal);
				registerTestWorkbenchHostServices(services, createDisconnectedRendererApi());
				services.registerSingleton(ILabelService, () => services.createInstance(LabelService));
				services.registerInstance(IConfigurationResolverService, resources.add(services.createInstance(ConfigurationResolverService)));
				registerTerminalProfiles(services);
				registerTestTerminalCreationServices(services);
				services.registerInstance(ITerminalService, resources.add(services.createInstance(TerminalService)));
				registerTestWorkbenchInteractionServices(resources, services);
				services.registerInstance(ITaskService, resources.add(services.createInstance(TaskService)));
				const processes = resources.add(new FakeDebugAdapterProcessService());
				processes.earlyCustomEvent = true;
				processes.customHandler = request => request.command === 'custom:fail'
					? { success: false, message: 'Adapter rejected request' }
					: request.command === 'custom:empty' ? {} : { body: request.arguments };
				services.registerInstance(IDebugAdapterProcessService, processes);
				const adapters = resources.add(new AdapterManager());
				services.registerInstance(IAdapterManager, adapters);
				if (!services.has(IEditorService)) services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { }, focusActiveEditor() { } });
				if (!services.has(IEditorGroupsService)) services.registerInstance(IEditorGroupsService, {} as IEditorGroupsService);
				const debug = resources.add(createDebugServiceInstance(services));
				services.registerInstance(IDebugService, debug);
				const consoleService = debug.replModel;
				const events: { incarnation: number; value: Record<string, JsonValue>; }[] = [];
				const trackerEvents: { trackerId: string; event: string; message?: { type: string; seq: number; command?: string; event?: string; }; code?: unknown; signal?: unknown; }[] = [];
				let trackerCreations = 0;
				let trackerSessionId = '';
				const reentrantResponse = new DeferredPromise<void>();
				const ended = new DeferredPromise<void>();
				const breakpointsRemoved = new DeferredPromise<void>();
				let descriptorSession: { id: string; workspaceFolder: { uri: string; name: string; index: number; }; } | undefined;
				services.registerInstance(IExtensionHostApi, {
					...createDisconnectedRendererApi().extensionHost,
					invoke: async (invocation): Promise<JsonValue> => {
						if (invocation.operation === 'createDebugAdapterTracker') {
							const snapshot = (invocation.payload as { session: { id: string; type: string; name: string; configuration: { program: string; request: string; }; }; }).session;
							trackerSessionId = snapshot.id;
							assert.equal(debug.getSession(snapshot.id)?.name, snapshot.name);
							assert.equal(snapshot.configuration.program, `${root.fsPath}/app`);
							assert.equal(snapshot.configuration.request, launchKind === 'explicit' ? 'launch' : 'attach');
							assert.equal(processes.started.length, 0);
							return { trackerId: `tracker-${++trackerCreations}`, operations: ['onWillStartSession', 'onWillReceiveMessage', 'onDidSendMessage', 'onWillStopSession', 'onError', 'onExit'] };
						}
						if (invocation.operation === 'debugAdapterTrackerEvent') {
							const value = invocation.payload as typeof trackerEvents[number];
							trackerEvents.push(value);
							if (value.event === 'onWillStartSession') {
								assert.equal(processes.started.length, 0);
								if (launchKind === 'explicit' && !retireObserver && value.trackerId === 'tracker-2') { throw new Error('Tracker callback marker'); }
							}
							if (value.event === 'onWillReceiveMessage' && value.message?.type === 'request') {
								assert.equal(processes.requests.some(request => request.seq === value.message!.seq), false);
							}
							if (value.event === 'onDidSendMessage' && value.message?.event === 'initialized' && value.trackerId === 'tracker-1') {
								const id = trackerSessionId;
								assert.deepEqual(JSON.parse(JSON.stringify(await bridge.handle({ operation: 'debugCustomRequest', sessionId: id, command: 'custom:tracker', arguments: { reentrant: true }, hasArguments: true }, signal))), { result: 'debugResponse', value: { reentrant: true }, hasBody: true });
								void reentrantResponse.complete(undefined);
							}
							return null;
						}
						if (invocation.operation === 'createDebugAdapterDescriptor') {
							const executable = (invocation.payload as { executable?: JsonValue; }).executable;
							assert.deepEqual(executable === undefined ? undefined : JSON.parse(JSON.stringify(executable)), ['factory default', 'factory empty'].includes(launchKind) ? { program: `${root.fsPath}/default-adapter`, arguments: ['$HOME', ''], env: { REMOVED: null } } : undefined);
							descriptorSession = (invocation.payload as unknown as { session: NonNullable<typeof descriptorSession>; }).session;
							assert.deepEqual(JSON.parse(JSON.stringify(descriptorSession.workspaceFolder)), { uri: root.toString(), name: 'workspace', index: 0 });
							await bridge.handle({ operation: 'setDebugSessionName', sessionId: descriptorSession.id, name: 'Prepared factory session' }, signal);
							if (launchKind === 'factory failure') throw new Error('Descriptor failed before spawning');
							if (launchKind === 'factory empty') return null;
							return launchKind === 'server' ? { connection: { type: 'server', port: 4711, host: '::1' } } : launchKind === 'pipe' ? { connection: { type: 'namedPipe', path: '/tmp/adapter.sock' } } : { program: 'adapter', arguments: [] };
						}
						assert.equal(invocation.operation, 'debugEvent');
						const value = invocation.payload as Record<string, JsonValue>;
						events.push({ incarnation: invocation.incarnation, value });
						if (value.type === 'end') void ended.complete(undefined);
						if (value.type === 'breakpoints' && (value.removed as JsonValue[]).length === 2) void breakpointsRemoved.complete(undefined);
						return null;
					},
				});
				const trackerInvoker = (operation: string, payload: JsonValue, signal: AbortSignal) => services.get(IExtensionHostApi).invoke({
					extensionId: 'extension', activationGeneration: 1, incarnation: 1, registrationId: 'tracker', operation, payload, deadlineUnixMillis: Date.now() + 5000,
				}, signal);
				const trackerRegistration = resources.add(debug.registerDebugAdapterTrackerFactories([
					createExtensionHostDebugAdapterTrackerFactory('*', 'wildcard-tracker', trackerInvoker, workspace),
					createExtensionHostDebugAdapterTrackerFactory('example', 'type-tracker', trackerInvoker, workspace),
					{ id: 'unmatched-tracker', type: 'different', createDebugAdapterTracker: () => assert.fail('An unrelated tracker type must not run') },
				]));
				assert.throws(() => trackerRegistration.replace([{ id: 'invalid', type: '', createDebugAdapterTracker: () => undefined }]), /Invalid Debug Adapter tracker/);
				if (['factory default', 'factory empty'].includes(launchKind)) {
					resources.add(adapters.registerFactories([createStaticDebugAdapterFactory('example', 'Example', 'declarative:example', { program: '${workspaceFolder}/default-adapter', arguments: ['$HOME', ''], env: { REMOVED: null } })]));
				}
				if (launchKind !== 'explicit') {
					resources.add(debug.registerDebugConfigurationProviders([{ id: 'factory-resolver', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Initial, resolveDebugConfiguration: (_folder, configuration) => ({ ...configuration, name: 'Resolved factory launch', request: 'attach' }) }]));
					const api = services.get(IExtensionHostApi);
					resources.add(adapters.registerFactories([createExtensionHostDebugAdapterFactory('example', 'owned-adapter', (operation, payload, signal) => api.invoke({
						extensionId: 'extension', activationGeneration: 1, incarnation: 1, registrationId: 'adapter',
						operation, payload, deadlineUnixMillis: Date.now() + 5000,
					}, signal), workspace)]));
				}
				const errors: unknown[] = [];
				const bridge = resources.add(services.createInstance(MainThreadDebugService, 5000, (error: unknown) => errors.push(error)));
				const snapshot = (incarnation: number): ExtensionHostFleetSnapshot => ({
					generation: incarnation, extensions: [{
						id: 'extension', version: '1', packageDigest: 'digest', runtimeApiVersion: 1,
						activationGeneration: 1, incarnation, lifecycle: 'ready', failure: undefined,
						stderr: '', outputEvents: [], registrations: [{ registrationId: 'vscode.debug.events', kind: 'debugEvents' }],
					}],
				});
				bridge.update(snapshot(1));
				const signal = new AbortController().signal;
				assert.deepEqual(await bridge.handle({ operation: 'listDebugSessions' }, signal), {
					result: 'debugSessions', sequence: 0, sessions: [], activeSession: null, breakpoints: [],
				});
				if (['factory failure', 'factory empty'].includes(launchKind)) {
					await assert.rejects(bridge.handle({
						operation: 'startDebugging', folder: root.toString(),
						configuration: { name: 'Rejected', type: 'example', request: 'launch' },
					}, signal), launchKind === 'factory empty' ? /调试适配器工厂未提供适配器。/ : /Descriptor failed before spawning/);
					await ended.p;
					assert.deepEqual({ sessions: debug.sessions, spawned: processes.started, events: events.map(entry => entry.value.type), errors }, {
						sessions: [], spawned: [], events: ['snapshot', 'name', 'end'], errors: [],
					});
					assert.equal((events.at(-1)!.value.session as { id: string; }).id, descriptorSession!.id);
					assert.equal(trackerCreations, 0);
					return;
				}
				const checkBreakpoints = launchKind === 'explicit' && !retireObserver;
				const sourcePoint = { kind: 'source', id: 'extension-source', uri: root.with({ path: '/workspace/app.ts' }).toString(), line: 6, column: 3, enabled: true, condition: 'value > 0', hitCondition: '2' } as const;
				if (checkBreakpoints) {
					processes.breakpointIds = true;
					await assert.rejects(bridge.handle({ operation: 'addDebugBreakpoints', breakpoints: [sourcePoint, { ...sourcePoint, id: 'invalid', line: -1 }] }, signal), /Invalid source breakpoint position/);
					assert.equal(debug.breakpoints.length, 0);
					await bridge.handle({ operation: 'addDebugBreakpoints', breakpoints: [sourcePoint, { kind: 'function', id: 'extension-function', name: 'main', enabled: true, logMessage: 'function hit' }] }, signal);
					const point = debug.breakpoints[0]!;
					assert.deepEqual({ id: point.id, resource: point.resource.toString(), line: point.lineNumber, column: point.columnNumber }, { id: sourcePoint.id, resource: sourcePoint.uri, line: 7, column: 4 });
					await debug.refresh();
					await services.get(IStorageService).flush();
					if (!services.has(IEditorService)) services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { }, focusActiveEditor() { } });
					if (!services.has(IEditorGroupsService)) services.registerInstance(IEditorGroupsService, {} as IEditorGroupsService);
					using restored = createDebugServiceInstance(services);
					await restored.refresh();
					assert.deepEqual(restored.breakpoints, debug.breakpoints);
					assert.equal(restored.functionBreakpoints[0]!.logMessage, 'function hit');
				}
				assert.deepEqual(await bridge.handle({
					operation: 'startDebugging', folder: root.toString(), configuration: {
						name: 'Extension launch', type: 'example', request: 'launch',
						...(launchKind === 'explicit' ? { debugAdapter: { program: 'adapter' } } : launchKind === 'debugServer' ? { debugServer: 4711 } : {}), program: '${workspaceFolder}/app',
					},
				}, signal), { result: 'debugStarted', started: true });
				const session = debug.session!;
				let reentrantTimeout: ReturnType<typeof setTimeout> | undefined;
				try {
					await Promise.race([reentrantResponse.p, new Promise<never>((_resolve, reject) => { reentrantTimeout = setTimeout(() => reject(new Error(`Tracker callback failed: ${session.output}`)), 5000); })]);
				} finally { clearTimeout(reentrantTimeout); }
				if (launchKind === 'server' || launchKind === 'pipe' || launchKind === 'debugServer') {
					assert.deepEqual((processes.started[0] as { connection?: unknown; }).connection, launchKind === 'pipe' ? { type: 'namedPipe', path: '/tmp/adapter.sock' } : { type: 'server', port: 4711, ...(launchKind === 'server' ? { host: '::1' } : {}) });
					assert.equal((processes.started[0] as { program?: unknown; }).program, undefined);
				}
				assert.equal(trackerCreations, 2);
				assert.equal(trackerEvents.filter(value => value.event === 'onWillStartSession').length, 2);
				assert.equal(trackerEvents.some(value => value.event === 'onError'), false);
				if (launchKind === 'explicit' && !retireObserver) { assert.match(session.output, /调试适配器跟踪器失败：Tracker callback marker/); }
				// Retiring factories must preserve hooks already owned by a session.
				trackerRegistration.dispose();
				if (launchKind === 'factory') assert.equal(descriptorSession!.id, session.id);
				if (launchKind === 'factory') {
					assert.equal(session.name, 'Prepared factory session');
					assert.equal(session.configuration.request, 'launch');
					assert.equal(session.resolvedConfiguration?.name, 'Resolved factory launch');
					assert.equal(processes.requests.some(value => value.command === 'attach'), true);
					assert.equal(processes.requests.some(value => value.command === 'launch'), false);
					assert.equal(consoleService.activeSession?.label, session.name);
				}
				const current = await bridge.handle({ operation: 'listDebugSessions' }, signal);
				assert.equal(current.result, 'debugSessions');
				if (current.result !== 'debugSessions') throw new Error('Expected debug session list');
				assert.equal(current.activeSession, session.id);
				assert.equal((current.sessions[0] as { configuration: { program: string; }; }).configuration.program, `${root.fsPath}/app`);
				if (checkBreakpoints) {
					assert.deepEqual(JSON.parse(JSON.stringify(await bridge.handle({ operation: 'getDebugProtocolBreakpoint', sessionId: session.id, breakpointId: sourcePoint.id }, signal))), { result: 'debugResponse', value: { verified: true, id: 100, line: 7, column: 4, condition: 'value > 0', hitCondition: '2' }, hasBody: true });
					assert.equal((await bridge.handle({ operation: 'getDebugProtocolBreakpoint', sessionId: session.id, breakpointId: 'extension-function' }, signal) as { hasBody: boolean; }).hasBody, true);
					await bridge.handle({ operation: 'setDebugSessionName', sessionId: session.id, name: 'Extension renamed session' }, signal);
					assert.equal(session.name, 'Extension renamed session');
					assert.equal(consoleService.activeSession?.label, session.name);
					assert.equal(session.configuration.name, 'Extension launch');
					assert.equal(events.filter(entry => entry.value.type === 'breakpoints').length, 1);
					const verified = new DeferredPromise<void>();
					using verification = debug.onDidChangeBreakpoints(points => {
						if (points.find(point => point.id === sourcePoint.id)?.message === 'relocated') void verified.complete(undefined);
					});
					processes.event('debug-1', 'breakpoint', { reason: 'changed', breakpoint: { id: 100, verified: true, line: 8, column: 2, message: 'relocated' } });
					await verified.p;
					assert.deepEqual(session.getDebugProtocolBreakpoint(sourcePoint.id), { id: 100, verified: true, line: 8, column: 2, message: 'relocated' });
					assert.equal(events.filter(entry => entry.value.type === 'breakpoints').length, 1);
					debug.updateBreakpoint(sourcePoint.id, { condition: 'value > 1' });
					assert.equal(session.getDebugProtocolBreakpoint(sourcePoint.id), undefined);
					debug.updateBreakpoint(sourcePoint.id, { enabled: false });
					assert.equal(session.getDebugProtocolBreakpoint(sourcePoint.id), undefined);
					await bridge.handle({ operation: 'removeDebugBreakpoints', breakpointIds: [sourcePoint.id, 'extension-function'] }, signal);
					assert.equal(session.getDebugProtocolBreakpoint('extension-function'), undefined);
					assert.deepEqual([...debug.breakpoints], []);
					await breakpointsRemoved.p;
					const removed = events.filter(entry => entry.value.type === 'breakpoints').at(-1)!;
					assert.deepEqual((removed.value.removed as { id: string; }[]).map(value => value.id), [sourcePoint.id, 'extension-function']);
					await (session as DebugSession).syncBreakpoints();
					const sent = processes.requests.filter(value => value.command === 'setBreakpoints').length;
					const addedPoint = new DeferredPromise<string>();
					using additions = debug.onDidChangeBreakpoints(points => {
						const point = points.find(value => 'resource' in value && value.resource.scheme === 'debug');
						if (point && point.verified) {
							assert.equal((session.getDebugProtocolBreakpoint(point.id) as { id: number; }).id, 777, 'binding exists when the catalog change is published');
							void addedPoint.complete(point.id);
						}
					});
					processes.event('debug-1', 'breakpoint', { reason: 'new', breakpoint: { id: 777, source: { name: 'generated.ts', sourceReference: 17 }, line: 6, column: 3, verified: true } });
					const addedId = await addedPoint.p;
					assert.deepEqual(debug.breakpoints.map(point => ({ id: point.id, resource: point.resource.toString(), line: point.lineNumber, column: point.columnNumber, verified: point.verified })), [{ id: addedId, resource: `debug:/generated.ts?session=${session.id}&ref=17`, line: 6, column: 3, verified: true }]);
					const adapterRemoval = new DeferredPromise<void>();
					using removals = debug.onDidChangeBreakpoints(points => { if (!points.some(point => point.id === addedId)) void adapterRemoval.complete(); });
					processes.event('debug-1', 'breakpoint', { reason: 'removed', breakpoint: { id: 777, verified: false } });
					await adapterRemoval.p;
					assert.deepEqual([...debug.breakpoints], []);
					assert.equal(session.getDebugProtocolBreakpoint(addedId), undefined);
					await session.customRequest('custom:echo', { barrier: true });
					assert.equal(processes.requests.filter(value => value.command === 'setBreakpoints').length, sent, 'adapter-originated catalog changes do not echo back to the adapter');
					additions.dispose();
					removals.dispose();
					const unidentifiedPoint = new DeferredPromise<string>();
					using unidentified = debug.onDidChangeBreakpoints(points => {
						const point = points.find(point => 'resource' in point && point.resource.query.endsWith('&ref=18'));
						if (point) void unidentifiedPoint.complete(point.id);
					});
					processes.event('debug-1', 'breakpoint', { reason: 'new', breakpoint: { source: { sourceReference: 18 }, line: 7, verified: true } });
					const unidentifiedId = await unidentifiedPoint.p;
					assert.deepEqual(session.getDebugProtocolBreakpoint(unidentifiedId), { source: { sourceReference: 18 }, line: 7, verified: true });
					await bridge.handle({ operation: 'removeDebugBreakpoints', breakpointIds: [unidentifiedId] }, signal);
					await (session as DebugSession).syncBreakpoints();
					assert.deepEqual(processes.requests.filter(value => value.command === 'setBreakpoints').slice(sent).map(value => value.arguments), [{ source: { sourceReference: 18 }, breakpoints: [] }]);
				}
				const request = (command: string, args: JsonValue, hasArguments = true) => bridge.handle({
					operation: 'debugCustomRequest', sessionId: session.id, command, arguments: args, hasArguments,
				}, signal);
				assert.deepEqual(JSON.parse(JSON.stringify(await request('custom:echo', { value: [0, false, null, ''] }))), {
					result: 'debugResponse', value: { value: [0, false, null, ''] }, hasBody: true,
				});
				assert.deepEqual(await request('custom:echo', null), { result: 'debugResponse', value: null, hasBody: true });
				assert.deepEqual(await request('custom:empty', null, false), { result: 'debugResponse', value: null, hasBody: false });
				await assert.rejects(request('custom:fail', null), /Adapter rejected request/);
				await assert.rejects(request('', null), /Invalid Debug Adapter command/);
				assert.equal(processes.requests.some(value => value.command === ''), false);
				const custom = events.find(entry => entry.value.type === 'custom')!.value;
				assert.equal(custom.event, 'builderReady');
				assert.equal(custom.hasBody, true);
				assert.equal(custom.body, null);
				assert.deepEqual(events.filter(entry => !['breakpoints', 'name'].includes(String(entry.value.type))).map(entry => entry.value.type), ['snapshot', 'custom', 'start', 'active']);
				assert.ok(events.every(entry => ['snapshot', 'breakpoints'].includes(String(entry.value.type)) || (entry.value.session as { id: string; }).id === session.id));
				processes.closeRequested = new DeferredPromise<void>();
				processes.closeBarrier = new DeferredPromise<void>();
				const stop = bridge.handle({ operation: 'stopDebugging', sessionId: session.id }, signal);
				try {
					await processes.closeRequested.p;
					assert.equal(events.some(entry => entry.value.type === 'end'), false);
					assert.equal(trackerEvents.filter(value => value.event === 'onWillStopSession').length, 2);
					assert.equal(trackerEvents.some(value => value.event === 'onExit'), false);
					await assert.rejects(request('custom:after-stop', null), isCancellationError);
					assert.equal(processes.requests.some(value => value.command === 'custom:after-stop'), false);
					if (retireObserver) bridge.update(snapshot(2));
				} finally { await processes.closeBarrier.complete(undefined); }
				await stop;
				await ended.p;
				assert.deepEqual(trackerEvents.filter(value => value.event === 'onExit').map(value => [value.code, value.signal]), [[null, null], [null, null]]);
				assert.equal(trackerEvents.filter(value => value.event === 'dispose').length, 2);
				await assert.rejects(request('custom:echo', null), /Debug session has ended/);
				assert.deepEqual(debug.sessions, []);
				assert.deepEqual(events.filter(entry => entry.value.type === 'end').map(entry => entry.incarnation), [retireObserver ? 2 : 1]);
				assert.deepEqual(errors, []);
			});
		}
	}
});

test('installed inline descriptors use the real DAP session and await implementation release without spawning a process', async () => {
	using resources = new DisposableStore();
	const services = workbenchInstantiationService(resources);
	const root = URI.file('/workspace');
	const workspace = services.get(IWorkspaceContextService);
	services.registerInstance(IFileService, resources.add(createTestFileService(new FakeFileService(root))));
	services.registerInstance(IPathService, testPathService(workspace));
	services.registerInstance(ILogService, new NullLoggerService());
	services.registerInstance(IMarkerService, resources.add(new MarkerService()));
	registerTestExtensionService(resources, services);
	services.registerInstance(ITerminalProcessService, createDisconnectedRendererApi().terminal);
	registerTestWorkbenchHostServices(services, createDisconnectedRendererApi());
	services.registerSingleton(ILabelService, () => services.createInstance(LabelService));
	services.registerInstance(IConfigurationResolverService, resources.add(services.createInstance(ConfigurationResolverService)));
	registerTerminalProfiles(services);
	registerTestTerminalCreationServices(services);
	services.registerInstance(ITerminalService, resources.add(services.createInstance(TerminalService)));
	registerTestWorkbenchInteractionServices(resources, services);
	services.registerInstance(ITaskService, resources.add(services.createInstance(TaskService)));
	const processes = resources.add(new FakeDebugAdapterProcessService());
	services.registerInstance(IDebugAdapterProcessService, processes);
	// This peer supplies only DAP IO; the actual service/session own all debug state.
	const peer = resources.add(new FakeDebugAdapterProcessService(false));
	peer.customHandler = request => ({ body: request.arguments });
	const io = await peer.start({});
	peer.closeBarrier = new DeferredPromise<void>();
	peer.closeRequested = new DeferredPromise<void>();
	const factories = resources.add(new AdapterManager());
	services.registerInstance(IAdapterManager, factories);
	let closed = 0;
	resources.add(factories.registerFactories([createExtensionHostDebugAdapterFactory('inline', 'inline-owner', async (operation, payload) => {
		const value = payload as { message?: unknown; afterSequence: number; maxMessages: number; };
		if (operation === 'createDebugAdapterDescriptor') { return { inlineAdapterId: 'inline.1' }; }
		if (operation === 'sendInlineDebugAdapter') { await peer.send(io, value.message); return null; }
		if (operation === 'readInlineDebugAdapter') {
			const { messages, nextSequence, exited, protocolError } = await peer.read(io, value.afterSequence, value.maxMessages);
			return JSON.parse(JSON.stringify({ messages, nextSequence, exited, protocolError }));
		}
		assert.equal(operation, 'closeInlineDebugAdapter');
		await peer.close(io); closed++; return null;
	}, workspace)]));
	if (!services.has(IEditorService)) services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { }, focusActiveEditor() { } });
	if (!services.has(IEditorGroupsService)) services.registerInstance(IEditorGroupsService, {} as IEditorGroupsService);
	const debug = resources.add(createDebugServiceInstance(services));
	services.registerInstance(IDebugService, debug);
	const identity = resources.add(new TestUriIdentityServices());
	const uriIdentity = identity.get(IUriIdentityService);
	resources.add(services.createInstance(DebugContentProvider));
	const stackEvents: JsonValue[] = [];
	const stackCleared = new DeferredPromise<void>();
	services.registerInstance(IExtensionHostApi, { ...createDisconnectedRendererApi().extensionHost, invoke: async invocation => { stackEvents.push(invocation.payload); if ((invocation.payload as { type: string; item?: unknown; }).type === 'stackItem' && (invocation.payload as { item: unknown; }).item === null) void stackCleared.complete(undefined); return null; } });
	const bridge = resources.add(services.createInstance(MainThreadDebugService, 5000, (error: unknown) => { throw error; }));
	bridge.update({ generation: 1, extensions: [{ id: 'observer', version: '1', packageDigest: 'digest', runtimeApiVersion: 1, activationGeneration: 1, incarnation: 1, lifecycle: 'ready', failure: undefined, stderr: '', outputEvents: [], registrations: [{ registrationId: 'events', kind: 'debugEvents' }] }] });
	const session = await debug.startDebugging({ id: 'inline', name: 'Inline', type: 'inline', request: 'launch', arguments: {} });
	assert.deepEqual(processes.started, [{ arguments: [], connection: { type: 'client' }, dirId: 'test' }]);
	assert.equal(debug.session, session);
	peer.requestHandler = request => request.command === 'threads' ? { threads: [{ id: 0, name: 'main' }, { id: -1, name: 'worker' }] }
		: request.command === 'stackTrace' ? { stackFrames: [{ id: 0, name: 'main', line: 1, column: 1 }] } : {};
	const stopped = new DeferredPromise<void>();
	resources.add(session.onDidChangeState(state => { if (state === 'stopped') void stopped.complete(undefined); }));
	peer.event(io, 'stopped', { threadId: 0 });
	await stopped.p;
	const frame = (await session.stackTrace(0))[0]!;
	assert.equal(frame.threadId, 0);
	debug.focusStackFrame(frame);
	session.selectThread(-1);
	assert.equal(debug.getViewModel().focusedStackFrame, undefined);
	const nextFrame = (await session.stackTrace(-1))[0]!;
	debug.focusStackFrame(nextFrame);
	peer.event(io, 'continued', { threadId: -1 });
	await stackCleared.p;
	assert.equal(session.state, 'running');
	assert.deepEqual(stackEvents.filter(event => (event as { type: string; }).type === 'stackItem').map(event => {
		const item = (event as { item: { kind: string; threadId: number; frameId?: number; } | null; }).item;
		return item === null ? null : [item.kind, item.threadId, item.frameId ?? null];
	}), [['thread', 0, null], ['frame', 0, 0], ['thread', -1, null], ['frame', -1, 0], null]);
	const sourceReply = new DeferredPromise<unknown>();
	peer.sourceHandler = request => {
		assert.equal((request.arguments as { sourceReference: number; }).sourceReference, 33);
		return sourceReply.p;
	};
	const resource = getUriFromSource({ name: 'generated?#.ts', path: '/adapter-only/generated?#.ts', sourceReference: 33 }, '/adapter-only/generated?#.ts', session.id, uriIdentity, services.get(ILogService));
	assert.equal(resource.scheme, 'debug');
	for (const [path, address] of [
		['C:\\project\\main.ts', 'file:///C:/project/main.ts'],
		['C:/project/main.ts', 'file:///C:/project/main.ts'],
		['\\\\build\\share\\main.ts', 'file://build/share/main.ts'],
		['//build/share/main.ts', 'file://build/share/main.ts'],
		['/project/main\\part.ts', 'file:///project/main%5Cpart.ts'],
		['/project/main\\part?#.ts', 'file:///project/main%5Cpart%3F%23.ts'],
	]) {
		assert.equal(getUriFromSource({ path }, path, session.id, uriIdentity, services.get(ILogService)).toString(), address);
	}
	const textModels = services.get(ITextModelService);
	const first = textModels.createModelReference(resource);
	const second = textModels.createModelReference(URI.parse(resource.toString()));
	await sourceReply.complete({ content: 'const generated = true;', mimeType: 'text/typescript' });
	const references = await Promise.all([first, second]);
	assert.equal(peer.requests.filter(request => request.command === 'source').length, 1);
	assert.equal(references[0]!.object.textEditorModel, references[1]!.object.textEditorModel);
	assert.equal(references[0]!.object.textEditorModel.getValue(), 'const generated = true;');
	references[0]!.dispose();
	assert.equal(services.get(IModelService).getModel(resource), references[1]!.object.textEditorModel);
	references[1]!.dispose();
	assert.equal(services.get(IModelService).getModel(resource), null);
	const lateSource = new DeferredPromise<unknown>();
	const requested = new DeferredPromise<void>();
	peer.sourceHandler = () => { void requested.complete(undefined); return lateSource.p; };
	const lateResource = resource.with({ path: '/late-source.ts' });
	const late = assert.rejects(textModels.createModelReference(lateResource));
	await requested.p;
	assert.deepEqual(await session.customRequest('custom:echo', { literal: '$HOME' }), { literal: '$HOME' });
	let ended = false;
	resources.add(debug.onDidEndSession(() => { ended = true; }));
	const diagnostics: string[] = [];
	const readConsole = processes.readConsole.bind(processes);
	processes.readConsole = (id, options) => {
		if (options?.diagnostic) diagnostics.push(options.diagnostic);
		return readConsole(id, options);
	};
	const stopping = debug.stop(session);
	await peer.closeRequested.p;
	assert.equal(ended, false);
	assert.equal(closed, 0);
	await peer.closeBarrier.complete(undefined);
	await stopping;
	assert.equal(diagnostics.some(value => value.includes('Debug disconnect failed')), false);
	assert.equal(ended, true);
	await lateSource.complete({ content: 'obsolete' });
	await late;
	assert.equal(services.get(IModelService).getModel(lateResource), null);
	initializeTestLocalization('zh-CN');
	try { await assert.rejects(textModels.createModelReference(resource), { message: '调试会话已结束，无法加载此源文件。' }); }
	finally { resetNlsResolver(); }
	assert.equal(closed, 1);
	assert.deepEqual(processes.started, [{ arguments: [], connection: { type: 'client' }, dirId: 'test' }]);
	assert.deepEqual(peer.requests.slice(0, 2).map(message => message.command), ['initialize', 'launch']);
});


test('extension debug session options retain parent identity, inherit noDebug, merge consoles, and route managed lifecycle', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: root });
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	processes.requestHandler = request => request.command === 'initialize'
		? { supportsConfigurationDoneRequest: true, supportsRestartRequest: true, supportsFunctionBreakpoints: true }
		: request.command === 'evaluate' ? { result: 'child answer', variablesReference: 0 } : {};
	using adapters = new AdapterManager();
	const descriptorParents: Array<string | undefined> = [];
	const trackerParents: Array<string | undefined> = [];
	resources.add(adapters.registerFactories([createExtensionHostDebugAdapterFactory('example', 'host', async (_operation, payload) => {
		descriptorParents.push((payload as { session: { parentSessionId?: string; }; }).session.parentSessionId);
		return { program: '/adapter', arguments: [] };
	}, workspace)]));
	using debug = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	resources.add(debug.registerDebugAdapterTrackerFactories([createExtensionHostDebugAdapterTrackerFactory('example', 'tracker', async (_operation, payload) => {
		trackerParents.push((payload as { session: { parentSessionId?: string; }; }).session.parentSessionId);
		return null;
	}, workspace)]));
	const consoleService = debug.replModel;
	const disposedPublications: string[] = [];
	resources.add(debug.onDidChangeSession(selected => {
		for (const published of new Set([...debug.sessions, ...(selected ? [selected] : [])])) {
			if ((published as DebugSession).isDisposed) disposedPublications.push(published.name);
		}
	}));
	using services = new InstantiationService(new ServiceCollection([IDebugService, debug], [IWorkspaceContextService, workspace], [IExtensionHostApi, createDisconnectedRendererApi().extensionHost]));
	using bridge = services.createInstance(MainThreadDebugService, 5000, (error: unknown) => { throw error; });
	debug.toggleBreakpoint(URI.file('/workspace/main.ts'), 3);
	debug.addFunctionBreakpoint({ name: 'main' });
	const launch = async (name: string, options?: { parentSessionId?: string; noDebug?: boolean; consoleMode?: number; lifecycleManagedByParent?: boolean; }) => {
		await bridge.handle({ operation: 'startDebugging', folder: root.toString(), configuration: { name, type: 'example', request: 'launch' }, options }, new AbortController().signal);
		return debug.session!;
	};
	const parent = await launch('Parent', { noDebug: true });
	const child = await launch('Child', { parentSessionId: parent.id, consoleMode: DebugConsoleMode.MergeWithParent, lifecycleManagedByParent: true });
	assert.equal(child.parentSession, parent);
	assert.equal(child.resolvedConfiguration?.arguments.noDebug, true);
	const childRequests = processes.requestsBySession.get('debug-2')!;
	assert.equal((childRequests.find(request => request.command === 'launch')!.arguments as { noDebug: boolean; }).noDebug, true);
	assert.equal(childRequests.some(request => request.command === 'setBreakpoints' || request.command === 'setFunctionBreakpoints'), false);
	assert.deepEqual(childRequests.find(request => request.command === 'setExceptionBreakpoints')!.arguments, { filters: [] });
	const listed = await bridge.handle({ operation: 'listDebugSessions' }, new AbortController().signal);
	assert.equal(listed.result, 'debugSessions');
	if (listed.result === 'debugSessions') assert.equal((listed.sessions[1] as { parentSessionId: string; }).parentSessionId, parent.id);
	assert.deepEqual(consoleService.sessions.map(console => console.id), [parent.id]);
	const receivedOutput = new DeferredPromise<void>();
	const receivedParent = new DeferredPromise<void>();
	resources.add(consoleService.onDidChange(() => {
		if (consoleService.activeSession?.output.includes('parent output\n')) void receivedParent.complete(undefined);
		if (consoleService.activeSession?.output.includes('parent output\nchild output\n')) void receivedOutput.complete(undefined);
	}));
	processes.event('debug-1', 'output', { output: 'parent output\n' });
	await receivedParent.p;
	processes.event('debug-2', 'output', { output: 'child output\n' });
	await receivedOutput.p;
	const childStopped = new Promise<void>(resolve => {
		const listener = resources.add(child.onDidChangeState(state => {
			if (state === 'stopped') { listener.dispose(); resolve(); }
		}));
	});
	processes.event('debug-2', 'stopped', { threadId: 1 });
	await childStopped;
	debug.focusStackFrame({ id: 0, name: 'child caller', lineNumber: 1, columnNumber: 1 });
	await consoleService.evaluate('answer');
	assert.match(consoleService.activeSession!.output, /child answer/);
	assert.equal(childRequests.filter(request => request.command === 'evaluate').length, 1);
	assert.deepEqual(childRequests.find(request => request.command === 'evaluate')!.arguments, { expression: 'answer', frameId: 0, context: 'repl' });
	assert.equal(processes.requestsBySession.get('debug-1')!.filter(request => request.command === 'evaluate').length, 0);
	assert.equal(await debug.restart(child), parent);
	assert.equal(processes.requestsBySession.get('debug-1')!.filter(request => request.command === 'restart').length, 1);
	assert.equal(childRequests.filter(request => request.command === 'restart').length, 0);
	const separate = await launch('Separate', { parentSessionId: parent.id, noDebug: false, consoleMode: DebugConsoleMode.Separate });
	assert.equal(separate.resolvedConfiguration?.arguments.noDebug, false);
	assert.equal(processes.requestsBySession.get('debug-3')!.some(request => request.command === 'setBreakpoints'), true);
	assert.deepEqual(consoleService.sessions.map(console => console.id), [parent.id, separate.id]);
	await debug.stop(separate);
	assert.deepEqual(debug.sessions.map(session => session.id), [parent.id, child.id]);
	consoleService.selectSession(parent.id);
	await bridge.handle({ operation: 'stopDebugging', sessionId: child.id }, new AbortController().signal);
	assert.deepEqual(debug.sessions, []);
	assert.deepEqual(disposedPublications, []);
	assert.equal(consoleService.sessions.find(console => console.id === parent.id)!.canEvaluate, false);
	assert.match(consoleService.sessions.find(console => console.id === parent.id)!.output, /parent output\nchild output/);
	using localization = toDisposable(resetNlsResolver);
	initializeTestLocalization('zh-CN');
	await assert.rejects(debug.startDebugging({ id: 'late', name: 'Late', type: 'example', request: 'launch', adapter: { program: '/adapter', arguments: [] }, arguments: {} }, { parentSession: parent }), { message: '父调试会话已结束。' });
	assert.equal(processes.started.length, 3);
	assert.deepEqual(descriptorParents, [undefined, parent.id, parent.id]);
	assert.deepEqual(trackerParents, [undefined, parent.id, parent.id]);
});

test('a parent ending during child descriptor preparation cancels the child and releases a late inline resource', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using debug = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const parent = await debug.startDebugging({ id: 'parent', name: 'Parent', type: 'example', request: 'launch', adapter: { program: '/adapter', arguments: [] }, arguments: {} });
	const entered = new DeferredPromise<AbortSignal>();
	const descriptor = new DeferredPromise<NonNullable<IDebugConfiguration['adapter']>>();
	const released = new DeferredPromise<void>();
	let releases = 0;
	resources.add(adapters.registerFactories([{ type: 'pending-child', label: 'Pending child', sourceId: 'host', createDebugAdapterDescriptor: (_configuration, signal) => { void entered.complete(signal); return descriptor.p; } }]));
	const ended: string[] = [];
	resources.add(debug.onDidEndSession(session => ended.push(session.name)));
	const starting = assert.rejects(debug.startDebugging({ id: 'child', name: 'Child', type: 'pending-child', request: 'launch', arguments: {} }, { parentSession: parent, lifecycleManagedByParent: true }), error => isCancellationError(error));
	const signal = await entered.p;
	await debug.stop(parent);
	await starting;
	assert.equal(signal.aborted, true);
	await descriptor.complete({
		arguments: [], inline: {
			async send() { throw new Error('A retired child cannot send DAP messages'); },
			async read() { throw new Error('A retired child cannot read DAP messages'); },
			async close() { releases++; void released.complete(undefined); },
		}
	});
	await released.p;
	assert.deepEqual({ sessions: debug.sessions, spawned: processes.started.length, ended: ended.sort(), releases }, { sessions: [], spawned: 1, ended: ['Child', 'Parent'], releases: 1 });
});

for (const hasOpenFolder of [true, false]) {
	test(`extension folderless launches retain no workspace binding with an open folder ${hasOpenFolder}`, async () => {
		using resources = new DisposableStore();
		const root = URI.file('/workspace');
		using workspace = new TestWorkspaceService(hasOpenFolder ? { id: 'workspace', uri: root } : { id: 'empty' });
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		processes.requestHandler = request => request.command === 'initialize' ? { supportsConfigurationDoneRequest: true }
			: request.command === 'stackTrace' ? { stackFrames: [{ id: 0, name: 'main', line: 1, column: 1, source: { path: 'C:\\outside\\app.ts' } }] } : {};
		using adapters = new AdapterManager();
		const factoryFolders: unknown[] = [];
		resources.add(adapters.registerFactories([createExtensionHostDebugAdapterFactory('example', 'host', async (_operation, payload) => {
			const value = payload as { configuration: { program: string; }; session: { workspaceFolder: unknown; }; };
			factoryFolders.push(value.session.workspaceFolder);
			assert.equal(value.configuration.program, '/execution/home/app');
			return { program: '/execution/home/adapter', arguments: [] };
		}, workspace)]));
		using debug = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
		const providerFolders: unknown[] = [];
		resources.add(debug.registerDebugConfigurationProviders([{
			id: 'provider', type: 'example', triggerKind: DebugConfigurationProviderTriggerKind.Initial,
			resolveDebugConfiguration: (folder, configuration) => { providerFolders.push(folder); return configuration; },
			resolveDebugConfigurationWithSubstitutedVariables: (folder, configuration) => { providerFolders.push(folder); return configuration; },
		}]));
		using services = new InstantiationService(new ServiceCollection([IDebugService, debug], [IWorkspaceContextService, workspace], [IExtensionHostApi, createDisconnectedRendererApi().extensionHost]));
		using bridge = services.createInstance(MainThreadDebugService, 5000, (error: unknown) => { throw error; });
		const signal = new AbortController().signal;
		await bridge.handle({ operation: 'startDebugging', folder: null, configuration: { name: 'Folderless', type: 'example', request: 'launch', program: '${env:HOME}/app' } }, signal);
		const session = debug.session!;
		assert.equal(session.configuration.dirId, null);
		assert.deepEqual(processes.started, [{ program: '/execution/home/adapter', arguments: [] }]);
		assert.deepEqual(providerFolders, [undefined, undefined]);
		assert.deepEqual(factoryFolders, [null]);
		const listed = await bridge.handle({ operation: 'listDebugSessions' }, signal);
		if (listed.result !== 'debugSessions') throw new Error('Session snapshot is unavailable');
		assert.equal((listed.sessions[0] as { workspaceFolder: unknown; }).workspaceFolder, null);
		assert.equal((await session.stackTrace(1))[0].source?.resource?.toString(), 'file:///C:/outside/app.ts');
		const restarted = await debug.restart(session);
		assert.equal(restarted.configuration.dirId, null);
		assert.deepEqual(factoryFolders, [null, null]);
		await debug.stop(restarted);
		using localization = toDisposable(resetNlsResolver);
		initializeTestLocalization('zh-CN');
		await assert.rejects(bridge.handle({ operation: 'startDebugging', folder: null, configuration: { name: 'Needs folder', type: 'example', request: 'launch', program: '${workspaceFolder}/app' } }, signal), { message: '无法解析“workspaceFolder”：请打开或选择所引用的工作区文件夹。' });
		assert.equal(processes.started.length, 2);
		assert.deepEqual(debug.sessions, []);
	});
}

suite('DAP reverse startDebugging through the real session owner', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const scenario of ['child starts', 'child fails', 'parent fails'] as const) {
		test(`${scenario} while the parent launch awaits the reverse response`, async () => {
			using resources = new DisposableStore();
			using localization = toDisposable(resetNlsResolver);
			initializeTestLocalization('zh-CN');
			const services = workbenchInstantiationService(resources);
			const root = URI.file('/workspace');
			const workspace = services.get(IWorkspaceContextService);
			services.registerInstance(IFileService, resources.add(createTestFileService(new FakeFileService(root))));
			services.registerInstance(IPathService, testPathService(workspace));
			services.registerInstance(ILogService, new NullLoggerService());
			services.registerInstance(IMarkerService, resources.add(new MarkerService()));
			registerTestExtensionService(resources, services);
			registerTestWorkbenchInteractionServices(resources, services);
			services.registerInstance(ITerminalProcessService, createDisconnectedRendererApi().terminal);
			registerTestWorkbenchHostServices(services, createDisconnectedRendererApi());
			services.registerSingleton(ILabelService, () => services.createInstance(LabelService));
			services.registerInstance(IConfigurationResolverService, resources.add(services.createInstance(ConfigurationResolverService)));
			registerTerminalProfiles(services);
			registerTestTerminalCreationServices(services);
			services.registerInstance(ITerminalService, resources.add(services.createInstance(TerminalService)));
			services.registerInstance(ITaskService, resources.add(services.createInstance(TaskService)));
			const peer = resources.add(new FakeDebugAdapterProcessService());
			services.registerInstance(IDebugAdapterProcessService, peer);
			services.registerInstance(IAdapterManager, resources.add(new AdapterManager()));
			if (!services.has(IEditorService)) services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { }, focusActiveEditor() { } });
			if (!services.has(IEditorGroupsService)) services.registerInstance(IEditorGroupsService, {} as IEditorGroupsService);
			const debug = resources.add(createDebugServiceInstance(services));
			const ended: string[] = [];
			resources.add(debug.onDidEndSession(session => ended.push(session.name)));
			const reply = new DeferredPromise<Record<string, unknown>>();
			resources.add(peer.reverseResponses.event(({ sessionId, response }) => {
				assert.equal(sessionId, 'debug-1');
				if (!reply.isSettled) void reply.complete(response);
			}));
			peer.requestHandler = async request => {
				if (request.command === 'initialize') return { supportsConfigurationDoneRequest: true };
				const args = request.arguments as Record<string, unknown> | undefined;
				if (request.command === 'launch' && args?.marker === 'parent') {
					peer.reverseRequest('debug-1', { request: 'attach', configuration: { type: 'wrong', name: 'Child', marker: 'child', literal: '$HOME' } });
					await reply.p;
					if (scenario === 'parent fails') throw new Error('parent launch failed');
				}
				if (request.command === 'attach' && scenario === 'child fails') throw new Error('child attach failed');
				return {};
			};
			const starting = debug.startDynamicDebugging(root, { name: 'Parent', type: 'example', request: 'launch', debugAdapter: { program: 'adapter' }, marker: 'parent' }, { noDebug: true });
			if (scenario === 'parent fails') {
				await assert.rejects(starting, /parent launch failed/);
				assert.deepEqual({ sessions: debug.sessions, processes: peer.started.length - peer.closed.length, ended }, { sessions: [], processes: 0, ended: ['Child', 'Parent'] });
			} else {
				const parent = await starting;
				const child = debug.sessions.find(session => session !== parent);
				assert.equal(Boolean(child), scenario === 'child starts');
				if (child) {
					assert.equal(child.parentSession, parent);
					assert.deepEqual(child.sessionOptions, { parentSession: parent, lifecycleManagedByParent: true });
					assert.equal(child.configuration.dirId, null);
					assert.equal(child.resolvedConfiguration?.type, 'example');
					assert.deepEqual(peer.requestsBySession.get('debug-2')!.find(request => request.command === 'attach')!.arguments, { type: 'example', request: 'attach', name: 'Child', marker: 'child', literal: '$HOME', noDebug: true });
				}
				const invalid = new DeferredPromise<Record<string, unknown>>();
				resources.add(peer.reverseResponses.event(({ response }) => { if (!invalid.isSettled) void invalid.complete(response); }));
				peer.reverseRequest('debug-1', { request: 'invalid', configuration: {} });
				const invalidResponse = await invalid.p;
				assert.deepEqual({ success: invalidResponse.success, message: invalidResponse.message }, { success: false, message: 'startDebugging 请求必须指定 launch 或 attach。' });
				assert.equal(peer.started.length, 2);
				await debug.stop(child ?? parent);
				assert.deepEqual(debug.sessions, [], 'DAP-created targets route lifecycle control to their adapter parent');
				assert.equal(peer.started.length - peer.closed.length, 0);
				assert.deepEqual([...peer.closed].sort(), ['debug-1', 'debug-2']);
			}
			const response = await reply.p;
			assert.deepEqual({ command: response.command, sequence: response.request_seq, success: response.success, body: response.body }, { command: 'startDebugging', sequence: 11, success: scenario !== 'child fails', body: undefined });
			assert.equal(peer.requestsBySession.get('debug-1')!.find(request => request.command === 'initialize')!.arguments && (peer.requestsBySession.get('debug-1')!.find(request => request.command === 'initialize')!.arguments as Record<string, unknown>).supportsStartDebuggingRequest, true);
		});
	}
});

test('Debug workspace edits made before the first Rust snapshot preserve existing definitions', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	await processes.editWorkspaceState('workspace', 0, [{ kind: 'addWatch', expression: 'already saved' }]);
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, storage, tasks, adapters);
	service.addWatchExpression('early edit');
	service.toggleBreakpoint(URI.joinPath(root, 'main.ts'), 3);
	await service.refresh();
	assert.deepEqual(service.watchExpressions, ['already saved', 'early edit']);
	const snapshot = (await processes.readWorkspaceState('workspace')).snapshot;
	assert.deepEqual(snapshot.state.watchExpressions, service.watchExpressions);
	assert.equal(snapshot.state.breakpoints[0]?.lineNumber, 3);
	assert.equal(storage.get('memento/debug.workspace', StorageScope.WORKSPACE), undefined);
});

test('Debug workspace revision conflicts retain local drafts and preserve the other window save', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	using first = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	using second = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	await Promise.all([first.refresh(), second.refresh()]);
	first.addWatchExpression('saved by first');
	await first.refresh();
	second.addWatchExpression('draft in second');
	await assert.rejects(second.refresh(), /changed in another window/);
	assert.deepEqual(second.watchExpressions, ['draft in second']);
	assert.deepEqual((await processes.readWorkspaceState('workspace')).snapshot.state.watchExpressions, ['saved by first']);
});

test('Debug workspace migration preserves conflicting legacy data and reports the conflict in Chinese', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using localization = toDisposable(resetNlsResolver);
	initializeTestLocalization('zh-CN');
	const root = URI.file('/workspace');
	const legacy = JSON.stringify({ version: 1, breakpoints: [], watchExpressions: ['legacy'], exceptionBreakpoints: {} });
	storage.store('memento/debug.workspace', legacy, StorageScope.WORKSPACE, StorageTarget.USER);
	await processes.editWorkspaceState('workspace', 0, [{ kind: 'addWatch', expression: 'saved' }]);
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, storage, tasks, adapters);
	await assert.rejects(service.refresh(), { message: '已有调试工作区定义与旧数据冲突。两份数据均已保留。' });
	assert.equal(storage.get('memento/debug.workspace', StorageScope.WORKSPACE), legacy);
	assert.deepEqual((await processes.readWorkspaceState('workspace')).snapshot.state.watchExpressions, ['saved']);
});

class DebugTestLifecycle extends AbstractLifecycleService { }
function createDebugServiceInstance(services: InstantiationService): DebugService {
	if (!services.has(IHostService)) services.registerInstance(IHostService, new TestHostService());
	if (!services.has(ILifecycleService)) services.registerSingleton(ILifecycleService, () => services.createInstance(DebugTestLifecycle, undefined));
	if (!services.has(ITextFileService)) services.registerSingleton(ITextFileService, () => createTestTextFileService(services.get(IFileService), services.get(IConfigurationService)));
	return services.createInstance(DebugService);
}

function debugStorageFixture(owner: DisposableStore, backend: IDebugAdapterProcessService | undefined, storage: IStorageService, workspace: IWorkspaceContextService, log: ILogService = new NullLoggerService(), dialogs: Pick<IDialogService, 'prompt'> = { prompt: async () => assert.fail('Unexpected shutdown prompt') }) {
	const services = owner.add(new InstantiationService(new ServiceCollection([IDebugAdapterProcessService, backend ?? { ...NullDebugAdapterProcessService }], [IStorageService, storage], [IWorkspaceContextService, workspace], [ILogService, log])));
	services.registerSingleton(ILifecycleService, () => services.createInstance(DebugTestLifecycle, undefined));
	services.registerInstance(IDialogService, dialogs as IDialogService);
	return { client: owner.add(services.createInstance(DebugStorage)), lifecycle: services.get(ILifecycleService) };
}

test('Debug storage pauses reads until reconnection and resumes from the saved snapshot', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using processes = new FakeDebugAdapterProcessService();
	const { client } = debugStorageFixture(resources, processes, storage, workspaceService(URI.file('/workspace')));
	await client.whenReady();
	const read = processes.readWorkspaceState.bind(processes);
	let reads = 0;
	processes.readWorkspaceState = async (...args) => { reads++; return read(...args); };
	for (const state of ['stopped', 'starting', 'initializing', 'stopping', 'crashed', 'restarting'] as const) {
		processes.setConnectionState(state);
		await client.reload();
	}
	assert.equal(reads, 0);
	await processes.editWorkspaceState('workspace', 0, [{ kind: 'addWatch', expression: 'saved in another window' }]);
	const restored = new DeferredPromise<void>();
	resources.add(Event.once(client.onDidChangeState)(() => { void restored.complete(undefined); }));
	processes.setConnectionState('ready');
	await restored.p;
	assert.equal(reads, 1);
	assert.deepEqual(client.state.watchExpressions, ['saved in another window']);

	const failure = new Error('Backend read failed while ready');
	processes.readWorkspaceState = async () => { throw failure; };
	await assert.rejects(client.reload(), error => error === failure);
});

test('Debug storage retires a restart-drained read before its state notification arrives', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using processes = new FakeDebugAdapterProcessService();
	const { client } = debugStorageFixture(resources, processes, storage, workspaceService(URI.file('/workspace')));
	await client.whenReady();
	const read = processes.readWorkspaceState.bind(processes);
	processes.readWorkspaceState = async () => { throw new AppServerConnectionStoppedError('App Server connection replaced'); };
	await client.reload();
	assert.deepEqual(client.state.watchExpressions, []);

	await processes.editWorkspaceState('workspace', 0, [{ kind: 'addWatch', expression: 'new backend snapshot' }]);
	processes.readWorkspaceState = read;
	const restored = new DeferredPromise<void>();
	resources.add(Event.once(client.onDidChangeState)(() => { void restored.complete(undefined); }));
	processes.setConnectionState('ready');
	await restored.p;
	assert.deepEqual(client.state.watchExpressions, ['new backend snapshot']);
});

for (const outcome of ['failure', 'snapshot'] as const) {
	test(`Debug storage retires an in-flight ${outcome} when its connection closes`, async () => {
		using resources = new DisposableStore();
		using storage = new TestStorageService();
		using processes = new FakeDebugAdapterProcessService();
		const { client } = debugStorageFixture(resources, processes, storage, workspaceService(URI.file('/workspace')));
		await client.whenReady();
		const read = processes.readWorkspaceState.bind(processes);
		const started = new DeferredPromise<void>();
		const reply = new DeferredPromise<Awaited<ReturnType<typeof read>>>();
		processes.readWorkspaceState = () => { void started.complete(undefined); return reply.p; };
		const polling = client.reload();
		await started.p;
		processes.setConnectionState('stopped');
		await processes.editWorkspaceState('workspace', 0, [{ kind: 'addWatch', expression: 'current connection' }]);
		processes.readWorkspaceState = read;
		const restored = new DeferredPromise<void>();
		resources.add(Event.once(client.onDidChangeState)(() => { void restored.complete(undefined); }));
		processes.setConnectionState('ready');
		await restored.p;
		if (outcome === 'failure') { void reply.error(new Error('App Server connection stopped')); }
		else { void reply.complete({ status: 'current', snapshot: { revision: 100, state: { breakpoints: [], functionBreakpoints: [], dataBreakpoints: [], watchExpressions: ['retired connection'], exceptionBreakpoints: {} } } }); }
		await polling;
		assert.deepEqual(client.state.watchExpressions, ['current connection']);
	});
}

test('DebugService background configuration refresh ignores cancellation and reports real failures', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	const files = new FakeFileService(root);
	const errors: unknown[][] = [];
	const log = new NullLoggerService();
	log.error = (...args: unknown[]) => errors.push(args);
	using service = createDebugService(resources, files, workspaceService(root), processes, {} as ITerminalService, storage, tasks, adapters, undefined, undefined, undefined, { log });
	await service.refresh();
	const registration = resources.add(adapters.registerFactories([]));
	for (const failure of [new CancellationError(), new Error('Launch configuration read failed')]) {
		files.readFile = async () => { throw failure; };
		registration.replace([createStaticDebugAdapterFactory('example', 'Example', 'extension:demo', { program: 'adapter', arguments: [] })]);
		// Drain the triggered refresh and its error handler before inspecting logs.
		await new Promise<void>(resolve => setImmediate(resolve));
	}
	assert.equal(errors.length, 1);
	assert.equal((errors[0]?.[2] as Error).message, 'Launch configuration read failed');
});

test('Debug storage leaves an unavailable host idle and preserves legacy data without logging an error', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	const legacy = JSON.stringify({ version: 1, breakpoints: [], watchExpressions: ['saved'], exceptionBreakpoints: {} });
	storage.store('memento/debug.workspace', legacy, StorageScope.WORKSPACE, StorageTarget.USER);
	const errors: unknown[][] = [];
	const log = new NullLoggerService();
	log.error = (...args: unknown[]) => errors.push(args);
	const { client, lifecycle } = debugStorageFixture(resources, undefined, storage, workspaceService(URI.file('/workspace')), log);
	await client.whenReady();
	await client.reload();
	assert.deepEqual(client.state.watchExpressions, ['saved']);
	assert.throws(() => client.storeState({ ...client.state, watchExpressions: ['unsaved'] }), /Debug workspace storage is unavailable/);
	assert.deepEqual(client.state.watchExpressions, ['saved']);
	assert.equal(storage.get('memento/debug.workspace', StorageScope.WORKSPACE), legacy);
	await lifecycle.shutdown('quit');
	assert.deepEqual(errors, []);
});

test('Debug storage still reports a real backend read failure and retains legacy data', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using processes = new FakeDebugAdapterProcessService();
	const legacy = JSON.stringify({ version: 1, breakpoints: [], watchExpressions: ['saved'], exceptionBreakpoints: {} });
	storage.store('memento/debug.workspace', legacy, StorageScope.WORKSPACE, StorageTarget.USER);
	const failure = new Error('Backend read failed');
	processes.readWorkspaceState = async () => { throw failure; };
	const errors: unknown[][] = [];
	const log = new NullLoggerService();
	log.error = (...args: unknown[]) => errors.push(args);
	const { client } = debugStorageFixture(resources, processes, storage, workspaceService(URI.file('/workspace')), log);
	await assert.rejects(client.whenReady(), error => error === failure);
	assert.equal(errors.length, 1);
	assert.equal(errors[0]![2], failure);
	assert.equal(storage.get('memento/debug.workspace', StorageScope.WORKSPACE), legacy);
});

test('Debug workspace shutdown waits for the Rust acknowledgement of pending edits', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using processes = new FakeDebugAdapterProcessService();
	const { client, lifecycle } = debugStorageFixture(resources, processes, storage, workspaceService(URI.file('/workspace')));
	await client.whenReady();
	const entered = new DeferredPromise<void>();
	const released = new DeferredPromise<void>();
	const write = processes.editWorkspaceState.bind(processes);
	processes.editWorkspaceState = async (...args) => { void entered.complete(undefined); await released.p; return write(...args); };
	client.storeState({ ...client.state, watchExpressions: ['last edit'] });
	await entered.p;
	let closed = false;
	const shutdown = lifecycle.shutdown('quit').then(() => { closed = true; });
	try {
		await Promise.resolve();
		assert.equal(closed, false);
	} finally { await released.complete(undefined); }
	await shutdown;
	assert.deepEqual((await processes.readWorkspaceState('workspace')).snapshot.state.watchExpressions, ['last edit']);
});

test('Debug workspace close waits for a conflict, preserves the draft on cancel and closes after discard', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using processes = new FakeDebugAdapterProcessService();
	using localization = toDisposable(resetNlsResolver);
	initializeTestLocalization('zh-CN');
	let prompts = 0;
	const dialogs = {
		async prompt<T>(options: IActionPromptOptions<T>) {
			assert.ok(options.buttons);
			assert.deepEqual(options.buttons.map(button => button.label), ['重试保存', '放弃调试修改']);
			assert.equal(options.cancelButton, '保持窗口打开');
			return ++prompts === 1 ? {} : { result: await options.buttons[1]!.run({}) };
		},
	};
	const { client, lifecycle } = debugStorageFixture(resources, processes, storage, workspaceService(URI.file('/workspace')), undefined, dialogs);
	await client.whenReady();
	await processes.editWorkspaceState('workspace', 0, [{ kind: 'addWatch', expression: 'saved in another window' }]);
	const entered = new DeferredPromise<void>();
	const released = new DeferredPromise<void>();
	const write = processes.editWorkspaceState.bind(processes);
	let attempts = 0;
	processes.editWorkspaceState = async (...args) => {
		attempts++;
		void entered.complete();
		await released.p;
		return write(...args);
	};
	client.storeState({ ...client.state, watchExpressions: ['local draft'] });
	await entered.p;
	const closed = assert.rejects(lifecycle.shutdown('windowClose'), ShutdownVetoError);
	try {
		await Promise.resolve();
		assert.equal(prompts, 0);
	} finally { await released.complete(); }
	await closed;
	assert.equal(prompts, 1);
	assert.deepEqual(client.state.watchExpressions, ['local draft']);
	await lifecycle.shutdown('windowClose');
	assert.equal(prompts, 2);
	assert.equal(attempts, 1);
	assert.deepEqual(client.state.watchExpressions, ['saved in another window']);
	assert.deepEqual((await processes.readWorkspaceState('workspace')).snapshot.state.watchExpressions, ['saved in another window']);
});

test('Debug workspace quit retries every draft edit on the latest nonoverlapping revision', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using processes = new FakeDebugAdapterProcessService();
	let prompts = 0;
	const dialogs = {
		async prompt<T>(options: IActionPromptOptions<T>) {
			assert.ok(options.buttons);
			assert.equal(++prompts, 1);
			return { result: await options.buttons[0]!.run({}) };
		},
	};
	const { client, lifecycle } = debugStorageFixture(resources, processes, storage, workspaceService(URI.file('/workspace')), undefined, dialogs);
	await client.whenReady();
	await processes.editWorkspaceState('workspace', 0, [{ kind: 'addWatch', expression: 'saved in another window' }]);
	client.storeState({ ...client.state, watchExpressions: ['before conflict'] });
	await assert.rejects(client.whenReady(), /changed in another window/);
	client.storeState({ ...client.state, watchExpressions: ['before conflict', 'after conflict'] });
	await lifecycle.shutdown('quit');
	await client.whenReady();
	const expected = ['saved in another window', 'before conflict', 'after conflict'];
	assert.deepEqual(client.state.watchExpressions, expected);
	assert.deepEqual((await processes.readWorkspaceState('workspace')).snapshot.state.watchExpressions, expected);
});

test('Debug workspace quit keeps a draft when retry would remove another window’s breakpoint', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using processes = new FakeDebugAdapterProcessService();
	let prompts = 0;
	const dialogs = {
		async prompt<T>(options: IActionPromptOptions<T>) {
			assert.ok(options.buttons);
			prompts++;
			if (prompts === 1) return { result: await options.buttons[0]!.run({}) };
			assert.match(options.detail ?? '', /overlap with changes from another window/);
			return prompts === 2 ? {} : { result: await options.buttons[1]!.run({}) };
		},
	};
	const { client, lifecycle } = debugStorageFixture(resources, processes, storage, workspaceService(URI.file('/workspace')), undefined, dialogs);
	await client.whenReady();
	const point = { id: 'first', resource: 'file:///workspace/main.ts', lineNumber: 4, enabled: true };
	await processes.editWorkspaceState('workspace', 0, [{ kind: 'source', point }]);
	client.storeState(client.state, [{ kind: 'clearBreakpoints' }]);
	await assert.rejects(client.whenReady(), /changed in another window/);
	await assert.rejects(lifecycle.shutdown('quit'), ShutdownVetoError);
	assert.equal(prompts, 2);
	assert.deepEqual(client.state.breakpoints, []);
	await lifecycle.shutdown('quit');
	assert.equal(prompts, 3);
	assert.deepEqual((await processes.readWorkspaceState('workspace')).snapshot.state.breakpoints, [point]);
});

test('Debug workspace switching fences migration cleanup and queued writes to their captured workspace', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using processes = new FakeDebugAdapterProcessService();
	using workspace = new TestWorkspaceService({ id: 'first', uri: URI.file('/first') });
	const first = new DeferredPromise<void>();
	const second = new DeferredPromise<void>();
	const enteredFirst = new DeferredPromise<void>();
	const enteredSecond = new DeferredPromise<void>();
	const read = processes.readWorkspaceState.bind(processes);
	processes.readWorkspaceState = async (id, legacy) => {
		if (legacy) {
			void (id === 'first' ? enteredFirst : enteredSecond).complete(undefined);
			await (id === 'first' ? first : second).p;
		}
		return read(id, legacy);
	};
	const legacy = (value: string) => JSON.stringify({ version: 1, breakpoints: [], watchExpressions: [value], exceptionBreakpoints: {} });
	storage.store('memento/debug.workspace', legacy('first'), StorageScope.WORKSPACE, StorageTarget.USER);
	const { client } = debugStorageFixture(resources, processes, storage, workspace);
	client.storeState({ ...client.state, watchExpressions: ['first', 'early edit'] });
	const firstReady = client.whenReady();
	await enteredFirst.p;
	// The host switches the Storage scope before publishing the new Workspace.
	storage.store('memento/debug.workspace', legacy('second'), StorageScope.WORKSPACE, StorageTarget.USER);
	workspace.updateWorkspace({ id: 'second', uri: URI.file('/second') });
	await enteredSecond.p;
	await first.complete(undefined);
	await firstReady;
	assert.equal(storage.get('memento/debug.workspace', StorageScope.WORKSPACE), legacy('second'));
	assert.deepEqual((await read('first')).snapshot.state.watchExpressions, ['first', 'early edit']);
	await second.complete(undefined);
	await client.whenReady();
	assert.equal(storage.get('memento/debug.workspace', StorageScope.WORKSPACE), undefined);
	assert.deepEqual(client.state.watchExpressions, ['second']);
	assert.deepEqual((await read('second')).snapshot.state.watchExpressions, ['second']);
});

for (const action of ['disable', 'clear', 'remove'] as const) {
	test(`Debug workspace ${action} applies in Rust before the first snapshot is displayed`, async () => {
		using resources = new DisposableStore();
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		const root = URI.file('/workspace');
		await processes.editWorkspaceState('workspace', 0, [{ kind: 'source', point: { id: 'saved', resource: URI.joinPath(root, 'main.ts').toString(), lineNumber: 2, enabled: true } }]);
		using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
		if (action === 'disable') service.setBreakpointsEnabled(false);
		else if (action === 'clear') service.removeAllBreakpoints();
		else service.removeBreakpoints(['saved']);
		await service.refresh();
		assert.deepEqual(service.breakpoints.map(point => ({ id: point.id, enabled: point.enabled })), action === 'disable' ? [{ id: 'saved', enabled: false }] : []);
	});
}

test('Debug Memento migration keeps legacy relative URI parsing semantics', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using processes = new FakeDebugAdapterProcessService();
	storage.store('memento/debug.workspace', JSON.stringify({ version: 1, breakpoints: [{ resource: 'main.ts', lineNumber: 2, enabled: false }], watchExpressions: [], exceptionBreakpoints: {} }), StorageScope.WORKSPACE, StorageTarget.USER);
	const { client } = debugStorageFixture(resources, processes, storage, workspaceService(URI.file('/workspace')));
	await client.whenReady();
	const source = URI.parse('main.ts').toString();
	assert.deepEqual((await processes.readWorkspaceState('workspace')).snapshot.state.breakpoints, [{ id: `${source}:2`, resource: source, lineNumber: 2, enabled: false }]);
	assert.equal(storage.get('memento/debug.workspace', StorageScope.WORKSPACE), undefined);
});

test('Debug workspace snapshots never configure an adapter still disconnecting from the previous workspace', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/first');
	using workspace = new TestWorkspaceService({ id: 'first', uri: root });
	using service = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, storage, tasks, adapters);
	service.toggleBreakpoint(URI.joinPath(root, 'main.ts'), 2);
	await service.refresh();
	await service.startDebugging(service.configurations[1]!);
	await processes.editWorkspaceState('second', 0, [{ kind: 'source', point: { id: 'second', enabled: true, resource: 'file:///second/main.ts', lineNumber: 9 } }]);
	const entered = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	processes.requestHandler = request => {
		if (request.command === 'disconnect') { void entered.complete(undefined); return release.p.then(() => ({})); }
		return {};
	};
	const replacements = () => processes.requests.filter(request => request.command === 'setBreakpoints').length;
	const before = replacements();
	workspace.updateWorkspace({ id: 'second', uri: URI.file('/second') });
	try {
		await entered.p;
		await service.refresh();
		assert.equal(service.breakpoints[0]?.id, 'second');
		assert.equal(replacements(), before);
	} finally { await release.complete(undefined); await service.stopAll(); }
});

test('Rust parent revocation cancels a child configuration provider before descriptor preparation or Tasks', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using debug = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	const parent = await debug.startDebugging({ id: 'parent', name: 'Parent', type: 'example', request: 'launch', adapter: { program: '/adapter', arguments: [] }, arguments: {} });
	const entered = new DeferredPromise<AbortSignal>();
	const pending = new DeferredPromise<DebugConfiguration>();
	resources.add(debug.registerDebugConfigurationProviders([{
		id: 'pending-child', type: 'child', triggerKind: DebugConfigurationProviderTriggerKind.Initial,
		resolveDebugConfiguration: (_folder, _configuration, signal) => { void entered.complete(signal); return pending.p; },
	}]));
	const starting = assert.rejects(debug.startDebugging({ id: 'child', name: 'Child', type: 'child', request: 'launch', adapter: { program: '/adapter', arguments: [] }, preLaunchTask: 'build', arguments: {} }, { parentSession: parent }), isCancellationError);
	const signal = await entered.p;
	await debug.stop(parent);
	await starting;
	assert.equal(signal.aborted, true);
	await pending.complete({ name: 'Late', type: 'child', request: 'launch', preLaunchTask: 'build' });
	assert.deepEqual(tasks.ran, []);
	assert.equal(processes.started.length, 1);
	assert.deepEqual(debug.sessions, []);
});

test('a child started by a parent descriptor inherits the resolved Rust noDebug fact before runtime binding', async () => {
	using resources = new DisposableStore();
	const root = URI.file('/workspace');
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	using debug = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	resources.add(debug.registerDebugConfigurationProviders([{
		id: 'parent', type: 'parent', triggerKind: DebugConfigurationProviderTriggerKind.Initial,
		resolveDebugConfiguration: (_folder, configuration) => ({ ...configuration, noDebug: true }),
	}]));
	resources.add(adapters.registerFactories([{
		type: 'parent', label: 'Parent', sourceId: 'host',
		createDebugAdapterDescriptor: async (_configuration, _signal, parent) => {
			const child = await debug.startDebugging({ id: 'child', name: 'Child', type: 'example', request: 'launch', adapter: { program: '/adapter', arguments: [] }, arguments: {} }, { parentSession: parent });
			assert.equal(child.resolvedConfiguration?.arguments.noDebug, true);
			return { program: '/adapter', arguments: [] };
		},
	}]));
	const parent = await debug.startDebugging({ id: 'parent', name: 'Parent', type: 'parent', request: 'launch', arguments: {} });
	assert.equal(parent.resolvedConfiguration?.arguments.noDebug, true);
	await debug.stop(parent);
	assert.deepEqual(debug.sessions, []);
});


test('Debug ViewModel publishes coherent session, thread and frame selections when identifiers are reused', async () => {
	const { ViewModel } = await import('../../common/debugViewModel.js');
	using model = new ViewModel();
	const sessionA = { id: 'a' } as IDebugSession;
	const sessionB = { id: 'b' } as IDebugSession;
	const threadA = { id: 0, name: 'a-main' };
	const threadB = { id: 0, name: 'b-main' };
	const frame = { id: 0, name: 'main', lineNumber: 1, columnNumber: 1 };
	const observed: unknown[] = [];
	using listener = model.onDidFocusStackFrame(event => {
		assert.equal(model.focusedStackFrame, event.stackFrame);
		assert.equal(model.focusedSession, event.session);
		observed.push([event.session?.id, model.focusedThread?.name, event.stackFrame?.id, event.explicit]);
	});
	model.setFocus(frame, threadA, sessionA, true);
	model.setFocus(frame, threadA, sessionA, true);
	model.setFocus(frame, threadB, sessionB, false);
	model.setFocus(undefined, undefined, undefined, false);
	assert.deepEqual(observed, [['a', 'a-main', 0, true], ['b', 'b-main', 0, false], [undefined, undefined, undefined, false]]);
});

test('a paused target gains focus and running worker discovery preserves its frame', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	await service.refresh();
	const parent = await service.startDebugging(service.configurations[1]!);
	const child = await service.startDebugging(service.configurations[1]!, { parentSession: parent });
	processes.requestHandler = request => request.command === 'threads' ? { threads: [{ id: 0, name: 'main' }] }
		: request.command === 'stackTrace' ? { stackFrames: [{ id: 0, name: 'entry', line: 1, column: 1 }] } : {};
	const focused = new DeferredPromise<void>();
	resources.add(service.getViewModel().onDidFocusStackFrame(({ stackFrame, session }) => {
		if (stackFrame && session === parent) void focused.complete();
	}));
	processes.event('debug-1', 'stopped', { threadId: 0 });
	await focused.p;
	assert.equal(service.session, parent);
	await service.startDebugging(service.configurations[1]!, { parentSession: parent, lifecycleManagedByParent: true });
	assert.equal(service.session, parent);
	assert.equal(service.getViewModel().focusedStackFrame?.id, 0);
	const selected = new DeferredPromise<void>();
	resources.add(service.onDidChangeSession(session => { if (session === child && session.state === 'stopped') void selected.complete(); }));
	processes.event('debug-2', 'stopped', { threadId: 0 });
	await selected.p;
	assert.equal(service.session, child);
});

test('DebugService selects a paused frame without any view and retires automatic focus after resume', async () => {
	using resources = new DisposableStore();
	using tasks = new FakeTaskService();
	using processes = new FakeDebugAdapterProcessService();
	using adapters = new AdapterManager();
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters);
	await service.refresh();
	const session = await service.startDebugging(service.configurations[1]!);
	processes.requestHandler = request => request.command === 'threads' ? { threads: [{ id: 0, name: 'main' }] }
		: request.command === 'stackTrace' ? { stackFrames: [{ id: 0, name: 'entry', line: 1, column: 1 }] } : {};
	const focused = new DeferredPromise<void>();
	resources.add(service.getViewModel().onDidFocusStackFrame(({ stackFrame }) => {
		if (stackFrame) void focused.complete();
	}));
	processes.event('debug-1', 'stopped', { threadId: 0 });
	await focused.p;
	assert.deepEqual([service.getViewModel().focusedThread?.id, service.getViewModel().focusedStackFrame?.id], [0, 0]);

	const requested = new DeferredPromise<void>();
	const delayed = new DeferredPromise<unknown>();
	processes.requestHandler = request => {
		if (request.command === 'threads') return { threads: [{ id: 0, name: 'main' }] };
		if (request.command === 'stackTrace') { void requested.complete(); return delayed.p; }
		return {};
	};
	processes.event('debug-1', 'stopped', { threadId: 0 });
	await requested.p;
	const resumed = new DeferredPromise<void>();
	resources.add(session.onDidChangeState(state => { if (state === 'running') void resumed.complete(); }));
	processes.event('debug-1', 'continued', { threadId: 0 });
	await resumed.p;
	await delayed.complete({ stackFrames: [{ id: 999, name: 'obsolete', line: 2, column: 1 }] });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(service.getViewModel().focusedStackFrame, undefined);
	assert.equal(service.getViewModel().focusedThread, undefined);
});

for (const kind of ['local', 'Remote', 'virtual']) {
	test(`DebugService opens the default source without Call Stack (${kind})`, async () => {
		using resources = new DisposableStore();
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		const root = kind === 'Remote' ? URI.parse('ash-remote://ssh+source-owner/workspace') : URI.file('/workspace');
		const opened = new DeferredPromise<{ input: IResourceEditorInput; options: import('../../../../services/editor/common/editorService.js').EditorOpenOptions | undefined; }>();
		const editor: IEditorService = { ...emptyEditorServiceState, openEditor: async (input, options) => { await opened.complete({ input, options }); }, focusActiveEditor() { } };
		using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, undefined, undefined, undefined, { editor });
		await service.refresh();
		await service.startDebugging(service.configurations[1]!);
		processes.requestHandler = request => request.command === 'threads' ? { threads: [{ id: 0, name: 'main' }] }
			: request.command === 'stackTrace' ? { stackFrames: [{ id: 0, name: 'entry', line: 7, column: 3, source: kind === 'virtual' ? { name: 'generated.ts', sourceReference: 33 } : { name: 'main.ts', path: '/workspace/main.ts' } }] } : {};
		processes.sourceHandler = () => ({ content: 'const virtual = true;', mimeType: 'text/typescript' });
		processes.event('debug-1', 'stopped', { threadId: 0 });
		const result = await opened.p;
		if (kind === 'virtual') {
			assert.equal(result.input.resource.scheme, 'debug');
			assert.equal(result.input.readOnly, true);
			assert.match(result.input.resource.query, /ref=33/);
		} else assert.equal(result.input.resource.toString(), URI.joinPath(root, 'main.ts').toString());
		assert.equal(result.options?.selection?.startLineNumber, 7);
		assert.equal(result.options?.selection?.startColumn, 3);
		assert.equal(service.getViewModel().focusedStackFrame?.id, 0);
	});
}

for (const change of ['continued', 'explicit selection', 'session switch', 'workspace switch', 'dispose'] as const) {
	test(`DebugService retires a held virtual-source navigation after ${change}`, async () => {
		using resources = new DisposableStore();
		using tasks = new FakeTaskService();
		using processes = new FakeDebugAdapterProcessService();
		using adapters = new AdapterManager();
		const root = URI.file('/workspace');
		const workspace = resources.add(new TestWorkspaceService({ id: 'workspace', uri: root }));
		const opened: IResourceEditorInput[] = [];
		const editor: IEditorService = { ...emptyEditorServiceState, openEditor: async input => { opened.push(input); }, focusActiveEditor() { } };
		using service = createDebugService(resources, new FakeFileService(root), workspace, processes, {} as ITerminalService, new TestStorageService(), tasks, adapters, undefined, undefined, undefined, { editor });
		await service.refresh();
		const session = await service.startDebugging(service.configurations[1]!);
		processes.requestHandler = request => request.command === 'threads' ? { threads: [{ id: 0, name: 'main' }] }
			: request.command === 'stackTrace' ? { stackFrames: [{ id: 0, name: 'entry', line: 1, column: 1 }] } : {};
		const focused = new DeferredPromise<void>();
		resources.add(service.getViewModel().onDidFocusStackFrame(({ stackFrame }) => {
			if (stackFrame) void focused.complete();
		}));
		processes.event('debug-1', 'stopped', { threadId: 0 });
		await focused.p;
		const sourceRequested = new DeferredPromise<void>();
		const sourceReply = new DeferredPromise<unknown>();
		processes.sourceHandler = () => { void sourceRequested.complete(); return sourceReply.p; };
		const navigation = service.focusStackFrame({ id: 0, name: 'virtual', lineNumber: 1, columnNumber: 1, source: { name: 'virtual.ts', sourceReference: 33 } });
		const settled = navigation.catch(error => { if (!isCancellationError(error)) throw error; });
		await sourceRequested.p;
		if (change === 'continued') {
			const resumed = new DeferredPromise<void>();
			resources.add(session.onDidChangeState(state => { if (state === 'running') void resumed.complete(); }));
			processes.event('debug-1', 'continued', { threadId: 0 });
			await resumed.p;
		} else if (change === 'explicit selection') {
			await service.focusStackFrame({ id: 1, name: 'new frame', lineNumber: 8, columnNumber: 2, source: { name: 'current.ts', resource: URI.joinPath(root, 'current.ts') } });
		} else if (change === 'session switch') await service.startDebugging(service.configurations[1]!);
		else if (change === 'workspace switch') workspace.updateWorkspace({ id: 'other', uri: URI.file('/other') });
		else service.dispose();
		await sourceReply.complete({ content: 'obsolete virtual source', mimeType: 'text/typescript' });
		await settled;
		assert.deepEqual(opened.map(input => input.resource.toString()), change === 'explicit selection' ? [URI.joinPath(root, 'current.ts').toString()] : []);
	});
}


test('Debug workspace polling stops in background and catches up on focus', async () => {
	using resources = new DisposableStore();
	using storage = new TestStorageService();
	using processes = new FakeDebugAdapterProcessService();
	using tasks = new FakeTaskService();
	using adapters = new AdapterManager();
	const focus = resources.add(new Emitter<boolean>());
	let focused = true;
	const host: IHostService = Object.assign(new TestHostService(), {
		onDidChangeFocus: focus.event,
	});
	Object.defineProperty(host, 'hasFocus', { get: () => focused });
	let reads = 0;
	const read = processes.readWorkspaceState.bind(processes);
	processes.readWorkspaceState = async (...args) => { reads++; return read(...args); };
	const root = URI.file('/workspace');
	using service = createDebugService(resources, new FakeFileService(root), workspaceService(root), processes, {} as ITerminalService, storage, tasks, adapters, undefined, undefined, undefined, { host });
	await service.refresh();
	focused = false;
	focus.fire(false);
	const baseline = reads;
	await new Promise(resolve => setTimeout(resolve, 1200));
	assert.equal(reads, baseline, 'No snapshot polling while the window is inactive');
	await processes.editWorkspaceState('workspace', 0, [{ kind: 'addWatch', expression: 'other window' }]);
	focused = true;
	focus.fire(true);
	const deadline = Date.now() + 2000;
	while (service.watchExpressions.length === 0 && Date.now() < deadline) {
		await new Promise(resolve => setTimeout(resolve, 10));
	}
	assert.deepEqual(service.watchExpressions, ['other window']);
});
