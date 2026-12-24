import type { WorkspaceTrustGrant } from '../../../workspace/common/workspaceTrust.js';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { setup, teardown, test } from 'mocha';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { IAuxiliaryWindowsMainService } from '../../../auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { AuxiliaryWindowsMainService } from '../../../auxiliaryWindow/electron-main/auxiliaryWindowsMainService.js';
import { IWindowsMainService } from '../../../windows/electron-main/windows.js';

import { parseStoredWorkspaceFolders, toWorkspaceFolders } from '../../common/workspaces.js';
import { URI } from '../../../../base/common/uri.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import {
	isSingleFolderWorkspaceIdentifier,
	isRemoteWorkspaceIdentifier,
	isWorkspaceIdentifier,
	parseWorkspace,
	parseWorkspaceIdentifier,
	serializeWorkspace,
	serializeWorkspaceIdentifier,
	UNKNOWN_EMPTY_WINDOW_WORKSPACE,
	workbenchStateFromWorkspaceIdentifier,
	workspaceFromIdentifier,
	WorkbenchState,
} from '../../../../platform/workspace/common/workspace.js';
import { createSshRemoteWorkspaceUri } from '../../../../platform/remote/common/remote.js';


import { WorkspaceOpenTargetKind } from '../../../../platform/environment/common/argv.js';
import { WorkspaceTransitionFailureKind, WorkspaceTransitionFailureStage, WorkspaceTransitionMainService, WorkspaceTransitionPhase, WorkspaceTransitionRecovery, WorkspaceTransitionStatus } from '../../../../platform/workspaces/electron-main/workspaceTransitionMainService.js';
import { AppServerWorkspaceTransitionAdapter, type IAppServerWorkspaceTransitionHost } from '../../../../platform/workspaces/electron-main/appServerWorkspaceTransition.js';
import { AppServerRemoteError } from '../../../agentHost/common/appServerError.js';
import { WorkspaceContextMainService } from '../../../../platform/window/electron-main/window.js';
import { WindowsMainService, workspaceContextIpcRoutes } from '../../../../platform/windows/electron-main/windowsMainService.js';
import { WorkspacesManagementMainService } from '../../../../platform/workspaces/electron-main/workspacesManagementMainService.js';
import {
	getSingleFolderWorkspaceIdentifier,
	getWorkspaceIdentifier,
	type IWorkspacePathService,
	WorkspacePathKind,
} from '../../../../platform/workspaces/node/workspaces.js';
import {
	TestWorkspaceService,
} from '../../../../workbench/services/configuration/test/common/testServices.js';

let windowServices: InstantiationService;
setup(() => {
	windowServices = new InstantiationService();
	windowServices.registerSingleton(IAuxiliaryWindowsMainService, () => new AuxiliaryWindowsMainService(() => null, () => undefined));
});
teardown(() => windowServices.dispose());

function windowsForWorkspacePaths(paths: IWorkspacePathService): WindowsMainService<never> {
	const services = windowServices.createChild();
	services.registerSingleton(IWindowsMainService, () => services.createInstance(WindowsMainService<never>, async () => undefined, process.platform, paths));
	return services.get(IWindowsMainService) as WindowsMainService<never>;
}

test('empty Remote workspaces retain their authority through persisted and renderer boundaries', () => {
	const workspace = { id: 'empty-remote', remoteAuthority: 'ssh+work-server' };
	assert.deepEqual(parseWorkspaceIdentifier(serializeWorkspaceIdentifier(workspace)), workspace);
	assert.deepEqual(parseWorkspace(serializeWorkspace(workspaceFromIdentifier(workspace))), { ...workspace, folders: [] });
	assert.throws(() => parseWorkspaceIdentifier({ ...workspace, remoteAuthority: 'ssh+user@host' }), /Remote SSH host/);
});

test('windows service resolves SSH folders without reading the local filesystem', async () => {
	let localReads = 0;
	const workspace = await windowsForWorkspacePaths({
		async resolvePath() {
			localReads += 1;
			throw new Error('Remote path must not be read locally');
		},
	}).resolveWorkspaceOpenTarget({ kind: WorkspaceOpenTargetKind.RemoteFolder, path: '/home/ash/project', sshHost: 'work-server' }, resolve('launch-root'));

	assert.equal(localReads, 0);
	assert.ok(isRemoteWorkspaceIdentifier(workspace));
	assert.equal(workspace.uri.toString(), 'ash-remote://ssh+work-server/home/ash/project');
	assert.equal(workspace.id.length, 64);
	assert.equal(new TestWorkspaceService(workspace).getWorkspace().folders[0]?.name, 'project');
});

test('windows service resolves a canonical single-folder identity', async () => {
	const cwd = resolve('launch-root');
	const canonicalPath = resolve('canonical', 'project');
	let requestedPath: string | undefined;
	const pathService: IWorkspacePathService = {
		async resolvePath(path) {
			requestedPath = path;
			return {
				kind: WorkspacePathKind.Directory,
				path: canonicalPath,
			};
		},
	};

	const workspace = await windowsForWorkspacePaths(pathService)
		.resolveWorkspaceOpenTarget({ kind: WorkspaceOpenTargetKind.Automatic, path: 'project' }, cwd);

	assert.equal(requestedPath, resolve(cwd, 'project'));
	assert.ok(isSingleFolderWorkspaceIdentifier(workspace));
	assert.equal(workspace.id.length, 64);
	assert.equal(workspace.uri.toString(), URI.file(canonicalPath).toString());
	assert.equal(
		workbenchStateFromWorkspaceIdentifier(workspace),
		WorkbenchState.FOLDER,
	);

	const context = new TestWorkspaceService(workspace);
	assert.equal(context.getWorkbenchState(), WorkbenchState.FOLDER);
	assert.equal(context.getWorkspace().folders[0]?.name, 'project');
});

test('windows service recognizes explicit workspace files', async () => {
	const canonicalPath = resolve('canonical', 'team.ash-workspace');
	const pathService: IWorkspacePathService = {
		async resolvePath() {
			return {
				kind: WorkspacePathKind.File,
				path: canonicalPath,
			};
		},
	};

	const workspace = await windowsForWorkspacePaths(pathService)
		.resolveWorkspaceOpenTarget({ kind: WorkspaceOpenTargetKind.Workspace, path: 'team.ash-workspace' }, resolve('launch-root'));

	assert.ok(isWorkspaceIdentifier(workspace));
	assert.deepEqual(
		await windowsForWorkspacePaths(pathService).resolveWorkspaceOpenTarget(
			{ kind: WorkspaceOpenTargetKind.Automatic, path: 'team.ash-workspace' },
			resolve('launch-root'),
		),
		workspace,
	);
	assert.equal(
		workspace.configPath.toString(),
		URI.file(canonicalPath).toString(),
	);
	const context = new TestWorkspaceService(workspace);
	assert.equal(context.getWorkbenchState(), WorkbenchState.WORKSPACE);
	assert.equal(context.getWorkspace().name, 'team');
});

test('workspaces service resolves ordered folders from VS Code workspace files', async () => {
	const configPath = resolve('canonical', 'team.code-workspace');
	const pathService: IWorkspacePathService = {
		async resolvePath(path) {
			return {
				kind: path === configPath ? WorkspacePathKind.File : WorkspacePathKind.Directory,
				path,
			};
		},
		async readFile(path) {
			assert.equal(path, URI.file(configPath).fsPath);
			return `{
				// VS Code-compatible JSONC workspace folders.
				"folders": [
					{ "path": "apps/web", "name": "Web Client" },
					{ "path": "../api" },
				],
			}`;
		},
	};
	const service = new WorkspacesManagementMainService(pathService);
	const identity = await windowsForWorkspacePaths(pathService).resolveWorkspaceOpenTarget({ kind: WorkspaceOpenTargetKind.Workspace, path: configPath }, resolve('launch-root'));
	assert.ok(isWorkspaceIdentifier(identity));

	const workspace = await service.resolveWorkspace(identity);
	assert.equal(workspace.name, 'team');
	assert.equal(workspace.configuration?.fsPath, URI.file(configPath).fsPath);
	assert.deepEqual(workspace.folders.map(folder => ({ name: folder.name, index: folder.index, path: folder.uri.fsPath })), [
		{ name: 'Web Client', index: 0, path: URI.file(resolve('canonical', 'apps', 'web')).fsPath },
		{ name: 'api', index: 1, path: URI.file(resolve('api')).fsPath },
	]);
	assert.notEqual(workspace.folders[0]?.id, workspace.folders[1]?.id);
	assert.equal(new TestWorkspaceService(workspace).getWorkbenchState(), WorkbenchState.WORKSPACE);
});

test('non-empty workspace identifiers are stable for canonical URIs', () => {
	const folderUri = URI.file(resolve('canonical', 'project'));
	const configPath = URI.file(resolve('canonical', 'team.ash-workspace'));

	assert.equal(
		getSingleFolderWorkspaceIdentifier(folderUri).id,
		getSingleFolderWorkspaceIdentifier(folderUri).id,
	);
	assert.equal(
		getWorkspaceIdentifier(configPath).id,
		getWorkspaceIdentifier(configPath).id,
	);
});

test('loose files and launches without a target remain empty', async () => {
	const filePath = resolve('canonical', 'notes.txt');
	const pathService: IWorkspacePathService = {
		async resolvePath() {
			return {
				kind: WorkspacePathKind.File,
				path: filePath,
			};
		},
	};
	const service = windowsForWorkspacePaths(pathService);

	const firstEmptyWorkspace = await service.resolveWorkspaceOpenTarget(undefined, resolve('launch-root'));
	const secondEmptyWorkspace = await service.resolveWorkspaceOpenTarget(undefined, resolve('launch-root'));
	assert.match(firstEmptyWorkspace.id, /^empty-window-[0-9a-f-]{36}$/u);
	assert.notEqual(firstEmptyWorkspace.id, secondEmptyWorkspace.id);
	assert.notEqual(firstEmptyWorkspace.id, UNKNOWN_EMPTY_WINDOW_WORKSPACE.id);
	const looseFileWorkspace = await service.resolveWorkspaceOpenTarget({ kind: WorkspaceOpenTargetKind.Automatic, path: 'notes.txt' }, resolve('launch-root'));
	assert.match(looseFileWorkspace.id, /^empty-window-[0-9a-f-]{36}$/u);
	assert.notEqual(looseFileWorkspace.id, firstEmptyWorkspace.id);
	assert.equal(
		workbenchStateFromWorkspaceIdentifier(looseFileWorkspace),
		WorkbenchState.EMPTY,
	);
	assert.equal(
		new TestWorkspaceService(looseFileWorkspace).getWorkbenchState(),
		WorkbenchState.EMPTY,
	);
	await assert.rejects(
		service.resolveWorkspaceOpenTarget({ kind: WorkspaceOpenTargetKind.Folder, path: 'notes.txt' }, resolve('launch-root')),
		/not a directory/,
	);
});

test('workspace identifier IPC validation revives URIs', () => {
	const serializedFolder = {
		id: 'folder-id',
		uri: URI.file(resolve('project')).toString(),
	};
	const folder = parseWorkspaceIdentifier(serializedFolder);
	assert.ok(isSingleFolderWorkspaceIdentifier(folder));
	assert.equal(folder.uri.toString(), serializedFolder.uri);
	assert.deepEqual(
		serializeWorkspaceIdentifier(folder),
		serializedFolder,
	);

	assert.throws(
		() => parseWorkspaceIdentifier({ ...serializedFolder, unexpected: true }),
		/exactly/,
	);
	assert.throws(
		() =>
			parseWorkspaceIdentifier({
				id: 'folder-id',
				uri: 'https://example.com/project',
			}),
		/file or ash-remote scheme/,
	);
	assert.throws(
		() =>
			parseWorkspaceIdentifier({
				id: 'folder-id',
				uri: `${serializedFolder.uri}?revision=1`,
			}),
		/query or fragment/,
	);
	assert.throws(
		() => parseWorkspaceIdentifier({ id: '' }),
		/non-empty/,
	);

	const remoteFolder = { id: 'remote-folder-id', uri: createSshRemoteWorkspaceUri('work-server', '/home/ash/project').toString() };
	const parsedRemoteFolder = parseWorkspaceIdentifier(remoteFolder);
	assert.ok(isRemoteWorkspaceIdentifier(parsedRemoteFolder));
	assert.deepEqual(serializeWorkspaceIdentifier(parsedRemoteFolder), remoteFolder);
	assert.throws(() => parseWorkspaceIdentifier({ id: 'remote-folder-id', uri: 'ash-remote://ssh+bad%3Bhost/home/ash/project' }), /Remote|SSH|authority|Invalid/);
	assert.throws(() => parseWorkspaceIdentifier({ id: 'remote-folder-id', uri: 'ash-remote://ssh+work-server/home/ash%2Fproject' }), /canonical resource identity/);
	assert.throws(() => parseWorkspaceIdentifier({ id: 'remote-folder-id', uri: 'ash-remote://ssh+work-server/home//ash/project' }), /canonical/);
	assert.throws(() => parseWorkspaceIdentifier({ id: 'remote-folder-id', uri: 'ash-remote://ssh+work-server/home/ash/project/' }), /canonical/);
});

test('resolved workspace IPC preserves ordered folder identities', () => {
	const serialized = {
		id: 'workspace-id',
		folders: [
			{ id: 'web-id', uri: URI.file(resolve('web')).toString(), name: 'Web', index: 0 },
			{ id: 'api-id', uri: URI.file(resolve('api')).toString(), name: 'API', index: 1 },
		],
		configuration: URI.file(resolve('team.code-workspace')).toString(),
		name: 'team',
	};
	const workspace = parseWorkspace(serialized);
	assert.deepEqual(serializeWorkspace(workspace), serialized);
	assert.equal(workspace.folders[1]?.id, 'api-id');
	assert.throws(() => parseWorkspace({ ...serialized, folders: [serialized.folders[1], serialized.folders[0]] }), /indices/);
});

test('window workspace context exposes its identity through IPC', async () => {
	const workspace = UNKNOWN_EMPTY_WINDOW_WORKSPACE;
	const context = new WorkspaceContextMainService(workspace);
	const [route] = workspaceContextIpcRoutes(context);
	const changes: string[] = [];
	const changeSubscription = context.onDidChangeWorkspace(({ workspace: nextWorkspace }) => {
		changes.push(nextWorkspace.id);
	});

	assert.equal(route.channel, 'ash:workspace:context:read');
	assert.equal(route.validate(undefined), undefined);
	assert.throws(() => route.validate({}), /does not accept parameters/);
	assert.deepEqual(
		await route.invoke(undefined),
		serializeWorkspace(workspaceFromIdentifier(UNKNOWN_EMPTY_WINDOW_WORKSPACE)),
	);

	const folder = await new WorkspacesManagementMainService({
		async resolvePath(path) {
			return { kind: WorkspacePathKind.Directory, path };
		},
	}).resolveFolder(resolve('project'));
	context.updateWorkspace(folder);
	context.updateWorkspace(folder);
	assert.deepEqual(
		await route.invoke(undefined),
		serializeWorkspace(workspaceFromIdentifier(folder)),
	);
	assert.deepEqual(changes, [folder.id]);
	changeSubscription.dispose();
	context.dispose();
});

test('workspace transition commits only after the runtime accepts the folder', async () => {
	const workspaces = new WorkspacesManagementMainService({
		async resolvePath(path) {
			return { kind: WorkspacePathKind.Directory, path };
		},
	});
	const context = new WorkspaceContextMainService(
		UNKNOWN_EMPTY_WINDOW_WORKSPACE,
	);
	const runtimeSwitches: string[] = [];
	const grants: WorkspaceTrustGrant[] = [];
	const transitions = new WorkspaceTransitionMainService({
		workspaces,
		context,
		runtime: {
			async switchWorkspace({ workspace, grant }) {
				runtimeSwitches.push(workspace.uri.fsPath);
				grants.push(grant);
				if (workspace.uri.fsPath.endsWith('rejected')) {
					throw new Error('runtime rejected workspace');
				}
			},
		},
		classifyRuntimeError: () => WorkspaceTransitionFailureKind.RuntimeRejected,
	});
	const acceptedPath = resolve('project');
	const acceptedGrant: WorkspaceTrustGrant = { type: 'host', permissions: ['readFiles'] };
	const accepted = await transitions.transitionToFolder(acceptedPath, acceptedGrant);

	assert.equal(accepted.status, WorkspaceTransitionStatus.Applied);
	assert.ok(accepted.workspace);
	assert.equal(context.getWorkspace().id, accepted.workspace.id);
	assert.deepEqual(runtimeSwitches, [URI.file(acceptedPath).fsPath]);
	assert.deepEqual(grants, [acceptedGrant]);

	const unchanged = await transitions.transitionToFolder(acceptedPath);
	assert.equal(unchanged.status, WorkspaceTransitionStatus.Unchanged);
	assert.deepEqual(runtimeSwitches, [URI.file(acceptedPath).fsPath]);

	const rejected = await transitions.transitionToFolder(resolve('rejected'));
	assert.equal(rejected.status, WorkspaceTransitionStatus.Failed);
	assert.equal(rejected.failure?.kind, WorkspaceTransitionFailureKind.RuntimeRejected);
	assert.equal(context.getWorkspace().id, accepted.workspace.id);
});

test('workspace transition accepts a validated Remote identity without reading it as a local path', async () => {
	const workspaces = new WorkspacesManagementMainService();
	const original = getSingleFolderWorkspaceIdentifier(createSshRemoteWorkspaceUri('build-host', '/srv/one'));
	const target = getSingleFolderWorkspaceIdentifier(createSshRemoteWorkspaceUri('build-host', '/srv/two'));
	const context = new WorkspaceContextMainService(original);
	const switchedRoots: string[] = [];
	const transitions = new WorkspaceTransitionMainService({
		workspaces,
		context,
		runtime: {
			async switchWorkspace({ root }) {
				switchedRoots.push(root);
			},
		},
		classifyRuntimeError: () => WorkspaceTransitionFailureKind.RuntimeRejected,
	});

	const result = await transitions.transitionToWorkspace({ workspace: target, root: '/srv/two' });

	assert.equal(result.status, WorkspaceTransitionStatus.Applied);
	assert.deepEqual(switchedRoots, ['/srv/two']);
	assert.equal(context.getWorkspace().id, target.id);
});

test('workspace transition serializes concurrent folder requests', async () => {
	const workspaces = new WorkspacesManagementMainService({
		async resolvePath(path) {
			return { kind: WorkspacePathKind.Directory, path };
		},
	});
	const context = new WorkspaceContextMainService(
		UNKNOWN_EMPTY_WINDOW_WORKSPACE,
	);
	let releaseFirstSwitch!: () => void;
	const firstSwitchGate = new Promise<void>((resolve) => {
		releaseFirstSwitch = resolve;
	});
	const switchedPaths: string[] = [];
	const transitions = new WorkspaceTransitionMainService({
		workspaces,
		context,
		runtime: {
			async switchWorkspace({ workspace }) {
				switchedPaths.push(workspace.uri.fsPath);
				if (switchedPaths.length === 1) await firstSwitchGate;
			},
		},
		classifyRuntimeError: () => WorkspaceTransitionFailureKind.RuntimeRejected,
	});
	const firstPath = resolve('first');
	const secondPath = resolve('second');
	const first = transitions.transitionToFolder(firstPath);
	const second = transitions.transitionToFolder(secondPath);
	await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));

	assert.deepEqual(switchedPaths, [URI.file(firstPath).fsPath]);
	assert.deepEqual(context.getWorkspace(), UNKNOWN_EMPTY_WINDOW_WORKSPACE);
	releaseFirstSwitch();
	await Promise.all([first, second]);

	assert.deepEqual(switchedPaths, [URI.file(firstPath).fsPath, URI.file(secondPath).fsPath]);
	const current = context.getWorkspace();
	assert.ok(isSingleFolderWorkspaceIdentifier(current));
	assert.equal(current.uri.fsPath, URI.file(secondPath).fsPath);
});

test('workspace transition exposes phases and safely retries recovered runtime loss', async () => {
	const workspaces = new WorkspacesManagementMainService({
		async resolvePath(path) {
			return { kind: WorkspacePathKind.Directory, path };
		},
	});
	const context = new WorkspaceContextMainService(UNKNOWN_EMPTY_WINDOW_WORKSPACE);
	const phases: WorkspaceTransitionPhase[] = [];
	let runtimeAttempts = 0;
	const transitions = new WorkspaceTransitionMainService({
		workspaces,
		context,
		runtime: {
			async switchWorkspace() {
				runtimeAttempts += 1;
				if (runtimeAttempts === 1) throw new Error('connection closed');
			},
		},
		classifyRuntimeError: () => WorkspaceTransitionFailureKind.RuntimeUnavailable,
		recovery: {
			async recover(failure) {
				assert.equal(failure.kind, WorkspaceTransitionFailureKind.RuntimeUnavailable);
				return WorkspaceTransitionRecovery.Retry;
			},
		},
	});
	transitions.onDidChangeState((state) => phases.push(state.phase));

	const result = await transitions.transitionToFolder(resolve('recovered'));

	assert.equal(result.status, WorkspaceTransitionStatus.Recovered);
	assert.equal(runtimeAttempts, 2);
	assert.deepEqual(phases, [
		WorkspaceTransitionPhase.Resolving,
		WorkspaceTransitionPhase.SwitchingRuntime,
		WorkspaceTransitionPhase.Recovering,
		WorkspaceTransitionPhase.SwitchingRuntime,
		WorkspaceTransitionPhase.Committing,
		WorkspaceTransitionPhase.Idle,
	]);
});

test('workspace transition routes Busy without committing and accepts a later backend transition', async () => {
	const workspaces = new WorkspacesManagementMainService({
		async resolvePath(path) {
			return { kind: WorkspacePathKind.Directory, path };
		},
	});
	const original = UNKNOWN_EMPTY_WINDOW_WORKSPACE;
	const context = new WorkspaceContextMainService(original);
	let runtimeBusy = true;
	const transitions = new WorkspaceTransitionMainService({
		workspaces,
		context,
		runtime: {
			async switchWorkspace() {
				if (runtimeBusy) throw new Error('busy');
			},
		},
		classifyRuntimeError: () => WorkspaceTransitionFailureKind.RuntimeBusy,
	});

	const blocked = await transitions.transitionToFolder(resolve('blocked'));
	assert.equal(blocked.status, WorkspaceTransitionStatus.Blocked);
	assert.equal(context.getWorkspace(), original);
	assert.equal(transitions.state.phase, WorkspaceTransitionPhase.Idle);

	runtimeBusy = false;
	const applied = await transitions.transitionToFolder(resolve('accepted'));
	assert.equal(applied.status, WorkspaceTransitionStatus.Applied);
	assert.equal(context.getWorkspace().id, applied.workspace?.id);
	assert.deepEqual(transitions.state, { phase: WorkspaceTransitionPhase.Idle });
});

test('App Server workspace adapter routes only connection recovery into a retry', async () => {
	let state: ReturnType<IAppServerWorkspaceTransitionHost['getState']> = 'ready';
	const listeners = new Set<Parameters<IAppServerWorkspaceTransitionHost['onStateChange']>[0]>();
	const switched: { root: string; workspaceId: string; previousWorkspaceId: string; }[] = [];
	const host: IAppServerWorkspaceTransitionHost = {
		getState: () => state,
		async switchWorkspace(root, _grant, workspaceId, previousWorkspaceId) {
			switched.push({ root, workspaceId, previousWorkspaceId });
		},
		onStateChange(listener) {
			listeners.add(listener);
			return toDisposable(() => listeners.delete(listener));
		},
	};
	const adapter = new AppServerWorkspaceTransitionAdapter(host);

	assert.equal(
		adapter.classifyRuntimeError(new AppServerRemoteError(-32071, 'Workspace switch is busy', { kind: 'EnvironmentBusy' })),
		WorkspaceTransitionFailureKind.RuntimeBusy,
	);
	assert.equal(
		adapter.classifyRuntimeError(new AppServerRemoteError(-32070, 'Workspace switch is unavailable', { kind: 'EnvironmentUnavailable' })),
		WorkspaceTransitionFailureKind.RuntimeUnsupported,
	);
	state = 'restarting';
	assert.equal(
		adapter.classifyRuntimeError(new Error('connection closed')),
		WorkspaceTransitionFailureKind.RuntimeUnavailable,
	);

	const workspace = await new WorkspacesManagementMainService({
		async resolvePath(path) {
			return { kind: WorkspacePathKind.Directory, path };
		},
	}).resolveFolder(resolve('recovered-by-supervisor'));
	const recovery = adapter.recover({
		transitionId: 1,
		stage: WorkspaceTransitionFailureStage.Runtime,
		kind: WorkspaceTransitionFailureKind.RuntimeUnavailable,
		requestedPath: workspace.uri.fsPath,
		previous: UNKNOWN_EMPTY_WINDOW_WORKSPACE,
		workspace,
		error: new Error('connection closed'),
	});
	await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
	state = 'ready';
	for (const listener of listeners) listener(state);

	assert.equal(await recovery, WorkspaceTransitionRecovery.Retry);
	await adapter.switchWorkspace({
		transitionId: 1,
		previous: UNKNOWN_EMPTY_WINDOW_WORKSPACE,
		workspace,
		root: workspace.uri.fsPath,
		grant: { type: 'config' },
	});
	assert.deepEqual(switched, [{
		root: workspace.uri.fsPath,
		workspaceId: workspace.id,
		previousWorkspaceId: UNKNOWN_EMPTY_WINDOW_WORKSPACE.id,
	}]);
});

test('Browser temporary workspace identifiers round-trip through URI boundaries without local filesystem paths', () => {
	const identifier = { id: 'temporary', configPath: URI.parse('ash-userdata:/workspaces/temporary/workspace.ash-workspace') };
	const restored = parseWorkspaceIdentifier(serializeWorkspaceIdentifier(identifier));
	assert.equal(workspaceFromIdentifier(restored).configuration?.toString(), identifier.configPath.toString());
	for (const configPath of ['ash-userdata:/user/settings.json', 'ash-userdata:/workspaces/temporary/settings.json', 'ash-userdata:/workspaces/../user/workspace.ash-workspace']) {
		assert.throws(() => parseWorkspaceIdentifier({ id: 'invalid', configPath }));
	}
});

test('stored folder URIs normalize before duplicate detection and reject credentials', () => {
	const parse = (...values: string[]) => parseStoredWorkspaceFolders({ folders: values.map(uri => ({ uri })) }, 'workspace');
	const entries = parse('file:///parent/tmp/../repo', 'file:///parent/repo');
	assert.deepEqual(toWorkspaceFolders(entries, URI.file('/team.ash-workspace')).map(folder => folder.uri.path), ['/parent/repo']);
	assert.throws(() => parse('file://user@host/share'), /credentials/);
});
