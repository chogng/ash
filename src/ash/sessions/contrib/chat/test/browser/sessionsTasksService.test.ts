import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event, Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IMarkerService } from '../../../../../platform/markers/common/markers.js';
import { MarkerService } from '../../../../../platform/markers/common/markerService.js';
import { createSshRemoteAuthority } from '../../../../../platform/remote/common/remote.js';
import { RemoteAuthorityResolverService } from '../../../../../platform/remote/browser/remoteAuthorityResolverService.js';
import { IRemoteAuthorityResolverService } from '../../../../../platform/remote/common/remoteAuthorityResolver.js';
import type { ITerminalProcessCreateOptions, ITerminalProcessReadResult, ITerminalProcessService } from '../../../../../platform/terminal/common/terminal.js';
import { IWorkspaceContextService, sessionWorkspaceFolderId } from '../../../../../platform/workspace/common/workspace.js';
import { DEVELOPMENT_DIR_PERMISSIONS } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { createDisconnectedRendererApi } from '../../../../../workbench/browser/rendererApi.js';
import { ISessionProviderScopeService } from '../../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { copySession, SessionModel } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import type { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISessionChangeEvent } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import '../../../../../workbench/contrib/tasks/browser/runAutomaticTasks.js';
import { ITaskService } from '../../../../../workbench/contrib/tasks/common/taskService.js';
import { ALLOW_AUTOMATIC_TASKS_SETTING } from '../../../../../workbench/contrib/tasks/common/tasks.js';
import '../../../../../workbench/contrib/terminal/browser/terminal.web.contribution.js';
import { ITerminalService } from '../../../../../workbench/contrib/terminal/browser/terminal.js';
import { IEnvironmentVariableService } from '../../../../../workbench/contrib/terminal/common/environmentVariable.js';
import { EnvironmentVariableService } from '../../../../../workbench/contrib/terminal/common/environmentVariableService.js';
import { ITerminalContributionService } from '../../../../../workbench/contrib/terminal/common/terminal.js';
import type { IChatService } from '../../../../../workbench/services/chat/common/chatService.js';
import { TestWorkspaceService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import '../../../../../workbench/services/sessions/common/configuration.js';
import { sessionIdentity, sessionWorkspaceUri, type ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { UserDataProfileService } from '../../../../../workbench/services/userDataProfile/browser/userDataProfileService.js';
import { IUserDataProfileService } from '../../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { registerTestTerminalCreationServices, registerTestWorkbenchInteractionServices, workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { createTestFileService } from '../../../../../workbench/test/common/testEditorServices.js';
import { registerTestWorkbenchHostServices } from '../../../../../workbench/test/common/workbenchHostTestServices.js';
import { NullLoggerService } from '../../../../../platform/log/common/log.js';
import { SessionsTasksService } from '../../browser/sessionsTasksService.js';
import { WorktreeCreatedTaskDispatcher } from '../../browser/worktreeCreatedTaskDispatcher.js';

ensureNoDisposablesAreLeakedInTestSuite();

for (const [trusted, remote] of [[true, true], [true, false], [false, false]] as const) {
	test(`background setup uses the owning connection and directory grant (trusted=${trusted}, remote=${remote})`, async () => {
		using store = new DisposableStore();
		const parent = workbenchInstantiationService(store);
		registerTestWorkbenchInteractionServices(store, parent);
		const services = parent.createChild(undefined, store);
		const visible = store.add(new TestWorkspaceService({ id: 'visible', uri: URI.file('/visible') }));
		services.registerInstance(IWorkspaceContextService, visible);
		registerTestWorkbenchHostServices(services, createDisconnectedRendererApi());
		registerTestTerminalCreationServices(services);
		services.registerInstance(IRemoteAuthorityResolverService, store.add(new RemoteAuthorityResolverService()));
		services.registerInstance(IMarkerService, store.add(new MarkerService()));
		services.registerInstance(ITerminalService, { createTerminal: () => assert.fail('Window terminal used') } as unknown as ITerminalService);
		services.registerInstance(ITerminalContributionService, { _serviceBrand: undefined, terminalProfiles: [], onDidChangeTerminalProfiles: Event.None, ...Disposable.None });
		services.registerSingleton(IEnvironmentVariableService, () => services.createInstance(EnvironmentVariableService));
		services.registerInstance(ITaskService, { getWorkspaceTasks: () => assert.fail('Window catalog used') } as unknown as ITaskService);
		const profile = new UserDataProfileService();
		services.registerInstance(IUserDataProfileService, profile);
		const files = store.add(createTestFileService(store.add(new InMemoryFileSystemProvider())));
		parent.registerInstance(IFileService, files);
		const checkout = { root: '/worktrees/new', authorityId: remote ? createSshRemoteAuthority('build').authority : 'local' };
		const providerId = remote ? 'ssh-agent-host:build' : 'local-agent-host';
		const sessionId = sessionIdentity(providerId, 'backend', 'local-agent-host');
		const session = new SessionModel({
			sessionId, providerId, backendSessionId: 'backend', status: 'active', title: 'New', nextApprovalMode: 'manual', isWorktree: true,
			workspace: { ...checkout, root: '/source' },
			chats: [{ threadId: 'root', status: 'active', origin: { type: 'root' }, workspace: checkout }],
		});
		const dirId = sessionWorkspaceFolderId('backend', checkout.root);
		const task = { label: 'setup', command: 'build', inAgents: true, runOptions: { runOn: 'worktreeCreated' } };
		const config = URI.joinPath(sessionWorkspaceUri(checkout), '.vscode');
		await files.createDirectory(config);
		await files.createDirectory(profile.currentProfile.location);
		await files.writeFile({
			resource: URI.joinPath(config, 'tasks.json'), content: JSON.stringify({
				version: '2.0.0', tasks: [
					{ ...task, label: 'Nested command', args: ['${env:WINDOW}'] },
					{ ...task, label: 'Editor', args: ['${selectedText}'] },
					{ ...task, label: 'Input', args: ['${input:value}'] },
					task,
				]
			})
		}, { create: true, overwrite: false });
		await files.writeFile({
			resource: profile.currentProfile.tasksResource, content: JSON.stringify({
				version: '2.0.0', tasks: [
					{ ...task, command: 'node', type: 'process', args: ['${workspaceFolder}', '${env:NAME}'] },
				]
			})
		}, { create: true, overwrite: false });
		let commandCalls = 0;
		store.add(CommandsRegistry.register('tasks.test.window', () => { commandCalls++; return 'window'; }));
		const checked: string[] = [];
		const created: ITerminalProcessCreateOptions[] = [];
		const closed: string[] = [];
		const reads = new DeferredPromise<Omit<ITerminalProcessReadResult, 'terminalId'>>();
		const terminal: ITerminalProcessService = {
			_serviceBrand: undefined, operatingSystem: OperatingSystem.Linux,
			onConnectionState: Event.None, getConnectionState: async () => 'ready',
			getEnvironment: async (_, id) => { assert.equal(id, dirId); return { NAME: 'checkout', WINDOW: '${command:tasks.test.window}' }; },
			listProfiles: async id => { assert.equal(id, dirId); return []; },
			resolveProfile: async (_, id) => {
				assert.equal(id, dirId);
				return { profile: { profileId: 'bash', title: 'bash', isDefault: true }, executable: '/bin/bash', args: [] };
			},
			create: async options => {
				created.push(options);
				return {
					terminalId: 'terminal-' + created.length, ready: { pid: created.length, cwd: checkout.root },
					profile: { profileId: 'bash', title: 'bash', isDefault: true }, connectionPersistence: 'connectionOwned'
				};
			},
			read: async ({ terminalId }) => ({ ...await reads.p, terminalId }),
			getProcessInfo: async () => ({ ready: { pid: 1, cwd: checkout.root }, cwd: checkout.root, rows: 24, cols: 80 }),
			close: async target => { closed.push(target.terminalId); },
			resize: async () => { }, write: async () => assert.fail(), setAutoReplies: async () => { }, sendSignal: async () => { },
		};
		const disconnected = createDisconnectedRendererApi();
		const host = {
			appServer: { ...disconnected.appServer, operatingSystem: OperatingSystem.Linux, isAvailable: true, getConnectionState: async () => 'ready', onConnectionState: () => Disposable.None },
			workspaceTrust: {
				onDidChangeTrust: Event.None, readWorkspaceDirectory: async (id: string) => {
					checked.push(id);
					return trusted ? DEVELOPMENT_DIR_PERMISSIONS : [];
				}
			},
			terminal,
		};
		const scopeChanges = store.add(new Emitter<void>());
		services.registerInstance(ISessionProviderScopeService, {
			getScope: (id: string) => {
				assert.equal(id, sessionId);
				return { services: { host }, providerId, assertCurrent() { }, backendIdentity: () => 'backend' };
			},
			onDidChangeScopes: scopeChanges.event,
		} as unknown as ISessionProviderScopeService);
		const sessionsTasks = store.add(services.createInstance(SessionsTasksService));
		const runs: string[] = [];
		store.add(sessionsTasks.onDidRunBackgroundTask(owner => runs.push(owner.sessionId)));
		const configuration = services.get(IConfigurationService);
		await configuration.updateValue(ALLOW_AUTOMATIC_TASKS_SETTING, 'on');
		const started = store.add(new Emitter<ISession>());
		const changed = store.add(new Emitter<ISessionChangeEvent>());
		const errors: unknown[] = [];
		store.add(new WorktreeCreatedTaskDispatcher({ onDidStartSession: started.event, onDidChangeSessions: changed.event } as ISessionsManagementService,
			sessionsTasks, { readThreadChanges: async () => ({ worktreePath: checkout.root }) } as unknown as IChatService, configuration,
			Object.assign(new NullLoggerService(), { warn: (_message: string, error: unknown) => errors.push(error) })));
		started.fire(session);
		visible.updateWorkspace({ id: 'another', folders: [] });
		await setImmediate();
		if (errors.length) throw errors[0];
		assert.ok(checked.length && checked.every(id => id === dirId));
		assert.equal(visible.getWorkspace().id, 'another');
		assert.equal(commandCalls, 0);
		assert.equal(scopeChanges.hasListeners(), trusted);
		assert.deepEqual(runs, trusted ? [sessionId, sessionId] : []);
		assert.deepEqual(created.map(params => params.dirId), trusted ? [dirId, dirId] : []);
		if (trusted) assert.deepEqual(created.map(params => params.execution), [
			{ type: 'process', program: '/bin/bash', args: ['-c', 'build'] }, { type: 'process', program: 'node', args: [checkout.root, 'checkout'] },
		]);
		assert.deepEqual(closed, []);
		if (trusted && !remote) {
			await reads.complete({ chunks: [], nextSequence: 0, outputGap: false, commandEvents: [], nextCommandSequence: 0, commandEventGap: false, exited: true, exitCode: 0 });
			await setImmediate();
			assert.deepEqual(closed.sort(), ['terminal-1', 'terminal-2']);
			assert.equal(scopeChanges.hasListeners(), false);
		}
		session.update(copySession(session, { status: 'archived' }));
		await setImmediate();
		assert.equal(scopeChanges.hasListeners(), false);
		assert.deepEqual(closed.sort(), trusted ? ['terminal-1', 'terminal-2'] : []);
	});
}
