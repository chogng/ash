import { copyChat, copySession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import '../../../../../workbench/contrib/sessions/browser/sessionsActions.contribution.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IWorkingCopyService } from '../../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IProjectService } from '../../../../../platform/projects/common/projectService.js';
import type { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { observableFromEvent } from '../../../../../base/common/observable.js';
import { SessionArtifactType } from '../../../../../platform/agentHost/common/sessionArtifacts.js';
import type { ArtifactResource } from '../../../../../platform/artifactCatalog/common/artifactCatalog.js';
import type { AgentTreeNodeProjection, ModelUsageSummary, ServerNotification, Session as BackendSession } from '../../../../../../../.build/protocol/typescript/index.js';
import { IAppServerApi, type AppServerConnectionState } from '../../../../../platform/agentHost/common/appServerApi.js';
import { createAppServerAgentSessionService } from '../../../../../platform/agentHost/browser/appServerAgentService.js';
import type { AppServerProtocolClient } from '../../../../../platform/agentHost/browser/appServerProtocolClient.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentSessionService, IAgentTurnService } from '../../../../../platform/agentHost/common/agentService.js';
import { type AgentRoleDefinition, type ThreadSubscription } from '../../../../../platform/agentHost/common/agent.js';
import { IAgentModelsService } from '../../../../../platform/models/common/agentModels.js';
import { createDisconnectedRendererApi } from '../../../../../workbench/browser/rendererApi.js';
import { isUntitledSession } from '../../../../../workbench/services/sessions/browser/sessionGridState.js';
import { TestSessionsManagementService as SessionsManagementService } from './testSessionsManagementService.js';
import { AppServerSessionsProvider } from '../../../../../workbench/contrib/sessions/providers/agentHost/browser/appServerSessionsProvider.js';
import { chatExecutionWorkspace, getSessionWindowMode, type ISessionComposerState, type ModelRef } from '../../../../../workbench/services/sessions/common/session.js';
import type { SessionExecutionTarget, SessionWorkspaceSelection } from '../../../../../workbench/services/sessions/common/workspaceSelection.js';
import { IDevContainerAgentHostService } from '../../../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { DevContainerAgentHostService } from '../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/devContainerAgentHostService.js';
import { createSshRemoteWorkspaceUri } from '../../../../../platform/remote/common/remote.js';
import { IArtifactCatalogService } from '../../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { createTestArtifactCatalogService, createTestDocsService } from '../../../../test/common/testArtifactCatalogService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { BotAgentRole } from '../../../../../workbench/contrib/sessions/common/agentBot.js';
import type { Project } from '../../../../../platform/projects/common/projectService.js';

type SessionDto = Omit<BackendSession, 'executionTarget'> & Pick<import('../../../../../platform/agentHost/common/agent.js').AgentSession, 'executionTarget'>;

ensureNoDisposablesAreLeakedInTestSuite();

for (const kind of ['chat', 'code'] as const) {
	test(`${kind} uses its own folder, switches projects, and restores the original directory after a storage change`, async () => {
		const fake = sessionHost([]);
		const stored = new Map<string, string>();
		const storage = { get: (key: string) => stored.get(key), store: (key: string, value: string) => stored.set(key, value) } as unknown as IStorageService;
		const memberships = new Set<string>();
		let fail = false;
		const projects = {
			...createDisconnectedRendererApi().projects,
			read: async (id: string, scope?: string): Promise<Project> => {
				assert.equal(scope, kind);
				return {
					id, name: id, revision: 1, archived: false, description: '', materials: [], primaryFolder: URI.file('/' + id),
					sessionIds: memberships.has(id) ? ['root'] : [], sessionCount: Number(memberships.has(id)),
				};
			},
			addSession: async (project: Project) => { memberships.add(project.id); return project; },
			moveSession: async (id: string, from: string | undefined, to: string | undefined) => {
				assert.equal(id, 'root');
				if (fail) throw new Error('link failed');
				if (from) memberships.delete(from);
				if (to) memberships.add(to);
			},
		};
		fake.host.session.create = async ({ access, executionTarget }) => {
			assert.equal(access, 'profile');
			const created = { ...session('root', 'root'), access, executionTarget };
			fake.sessions.push(created);
			return { session: created, agentTree: { roots: [] } };
		};
		fake.host.session.canChangeDirectory = () => true;
		fake.host.session.changeDirectory = async ({ root }) => {
			fake.sessions[0] = { ...fake.sessions[0]!, executionTarget: root ? { type: 'local', root } : null };
		};
		using management = new SessionsManagementService(createProvider(fake), projects, storage);
		await management.initialize();
		using services = new InstantiationService();
		using context = new ContextKeyService();
		AgentWindowModeContext.bindTo(context).set(kind);
		services.registerInstance(IContextKeyService, context);
		services.registerInstance(ISessionsManagementService, management);
		services.registerInstance(IProjectService, projects);
		services.registerInstance(IWorkingCopyService, { dirtyWorkingCopies: [] } as unknown as IWorkingCopyService);
		services.registerInstance(IDialogService, { confirm: assert.fail } as unknown as IDialogService);
		const move = (from: string | undefined, to: string | undefined) => services.invokeFunction(CommandsRegistry.getCommand('agentSession.changeProject')!, 'root', from, to) as Promise<void>;
		management.ensureSessionFolder = async (id, title) => {
			assert.equal(title, 'Test');
			return '/original/' + id;
		};
		const draft = management.createNewSession('Test', { type: 'current' }, undefined, true, undefined, { mode: kind }).composer!;
		const created = await management.ensureActiveThread();
		assert.equal(created.session.windowMode, kind);
		await management.refresh();
		assert.equal(management.getSession('root')?.windowMode, kind);
		const folder = '/original/' + draft.untitledSessionId;
		assert.equal(created.session.workspace.get(), null);
		assert.equal(created.session.privateWorkspace.get()?.root, folder);
		assert.equal(chatExecutionWorkspace(created.session, undefined)?.root, folder);
		assert.equal(chatExecutionWorkspace(created.session, copyChat(created.session.chats.get()[0]!, { workspace: null })), null);
		management.ensureSessionFolder = async id => '/changed/' + id;
		const root = () => management.sessions.find(item => item.sessionId === 'root')?.workspace.get()?.root;
		await move(undefined, 'one');
		assert.equal(root(), URI.file('/one').fsPath);
		fail = true;
		await assert.rejects(move('one', 'two'), /link failed/);
		assert.equal(root(), URI.file('/one').fsPath);
		fail = false;
		await move('one', 'two');
		assert.equal(root(), URI.file('/two').fsPath);
		await move('two', undefined);
		assert.equal(root(), undefined);
		assert.equal(management.sessions.find(item => item.sessionId === 'root')?.privateWorkspace.get()?.root, folder);
		assert.equal(memberships.size, 0);
		const chosen = URI.file('/2026-12-23/创建示例-csv-文件').fsPath;
		await management.changeDirectory('root', chosen);
		assert.equal(root(), chosen);
		assert.equal(management.sessions.find(item => item.sessionId === 'root')?.privateWorkspace.get(), undefined);
	});
}

test('legacy profile sessions follow their original project mode even after membership changes and a restart', async () => {
	const stored = new Map<string, string>();
	const storage = { get: (key: string) => stored.get(key), store: (key: string, value: string) => stored.set(key, value) } as unknown as IStorageService;
	const sessions = ['chat', 'code', 'unassigned'].map(id => ({ ...session(id, id), access: 'profile' as const }));
	let linked = true;
	const projects: IProjectService = {
		...createDisconnectedRendererApi().projects,
		list: async mode => linked ? [{ id: mode, name: 'Same title', revision: 1, archived: false, sessionCount: 1, sessionIds: [mode] }] : [],
	};
	for (const initial of [true, false]) {
		linked = initial;
		using management = new SessionsManagementService(createProvider(sessionHost(sessions)), projects, storage);
		management.ensureSessionFolder = async () => assert.fail('Reading history must not allocate a directory');
		await management.initialize();
		assert.equal(getSessionWindowMode(management.getSession('chat')!), 'chat');
		assert.equal(getSessionWindowMode(management.getSession('code')!), 'code');
		assert.equal(getSessionWindowMode(management.getSession('unassigned')!), 'chat');
	}
});

test('Chat and Code sessions reuse the saved project directory across renames and storage changes', async () => {
	const folder = URI.file('/Documents/Ash/New project');
	let project: Project = {
		id: 'project', name: 'New project', revision: 1, archived: false, description: '', sessionIds: [], sessionCount: 0,
		materials: [{ kind: 'folder', name: 'New project', resource: folder }], primaryFolder: folder,
	};
	const fake = sessionHost([]);
	fake.host.session.create = async ({ access, executionTarget }) => {
		const id = 'session-' + fake.sessions.length;
		const created = { ...session(id, id), access, executionTarget };
		fake.sessions.push(created);
		return { session: created, agentTree: { roots: [] } };
	};
	using management = new SessionsManagementService(createProvider(fake), {
		...createDisconnectedRendererApi().projects,
		read: async () => project,
		list: async () => [project],
		addSession: async (_project, id) => project = { ...project, sessionIds: [...project.sessionIds, id] },
	});
	await management.initialize();
	management.ensureSessionFolder = async () => assert.fail('A project session must not allocate a private folder');
	for (const mode of ['chat', 'code'] as const) {
		const draft = management.createNewSession(mode, { type: 'current' }, undefined, true, undefined, { projectId: project.id, mode }).composer!;
		const created = await management.materializeUntitledSession(draft.untitledSessionId);
		assert.equal(created.session.workspace.get()?.root, folder.fsPath);
		project = { ...project, name: 'Renamed project', revision: project.revision + 1 };
	}
	assert.deepEqual(project.sessionIds, ['session-0', 'session-1']);
});

test('a new Code Project session uses its saved primary folder and attaches the others for file access', async () => {
	const source = URI.file('/project/source');
	const docs = URI.file('/project/docs');
	const existing = { ...session('old', 'old-root'), executionTarget: { type: 'local' as const, root: source.fsPath } };
	const fake = sessionHost([existing]);
	let project: Project = {
		id: 'code-project', revision: 1, name: 'Code project', description: '', archived: false,
		primaryFolder: source, sessionIds: ['old'], sessionCount: 1,
		materials: [source, docs].map(resource => ({ kind: 'folder', resource, name: resource.fsPath })),
	};
	const folders: [string, string, string | undefined][] = [];
	fake.host.session.addWorkspaceFolder = async (sessionId, path, access) => { folders.push([sessionId, path, access]); };
	fake.host.session.listWorkspaceFolders = async sessionId => folders.filter(([id]) => id === sessionId).map(([, path]) => path);
	fake.host.session.create = async ({ executionTarget }) => {
		const created = { ...session('new', 'new-root'), executionTarget };
		fake.sessions.push(created);
		return { session: created, agentTree: { roots: [] } };
	};
	using management = new SessionsManagementService(createProvider(fake), {
		...createDisconnectedRendererApi().projects,
		list: async () => [project],
		read: async () => project,
		addSession: async (_project, id) => project = { ...project, sessionIds: [...project.sessionIds, id] },
	});
	await management.initialize();
	project = { ...project, primaryFolder: docs, revision: 2 };
	const target = await management.resolveNewSessionTarget();
	assert.deepEqual(target.workspace, { type: 'local', root: docs.fsPath });
	const draft = management.createNewSession('New', target.workspace, target.providerId, true, undefined, { projectId: target.projectId }).composer!;
	const next = await management.materializeUntitledSession(draft.untitledSessionId);
	assert.equal(next.session.workspace.get()?.root, docs.fsPath);
	assert.deepEqual(next.session.fileFolders.get(), [{ authorityId: 'local', root: source.fsPath }]);
	assert.equal(management.sessions.find(item => item.sessionId === 'old')?.workspace.get()?.root, source.fsPath);
	assert.deepEqual(folders, [['new', source.fsPath, 'files']]);
});

test('deletion retires late pages without reloading the full catalog or replacing the active thread', async () => {
	const current = session('now', 'new-root');
	const old: SessionDto = { ...session('past', 'past-root'), status: 'archived' };
	const fake = sessionHost([current, old]);
	fake.host.session.subscribeCatalog = async () => ({ sessions: [current] });
	const lagging = new DeferredPromise<{ sessions: SessionDto[]; }>();
	let reads = 0;
	fake.host.session.list = () => { reads++; return lagging.p; };
	using service = createManagement(fake);
	await service.initialize();
	await service.resolveSessions(['past']);
	const page = service.loadMoreSessions(true);
	await service.deleteSession('past');
	await lagging.complete({ sessions: [old] });
	await page;
	assert.equal(reads, 1);
	assert.equal(service.getSession('past'), undefined);
	assert.equal(service.active?.threadId, 'new-root');
});

test('archive, exact restore and history search do not advance the active page', async () => {
	const current = session('now', 'new-root');
	const old = session('old', 'old-root');
	const archived: SessionDto = { ...session('past', 'past-root'), status: 'archived' };
	const fake = sessionHost([current, old, archived]);
	const nextCursor = { statusChangedAtUnixMs: 14, sessionId: current.sessionId };
	fake.host.session.subscribeCatalog = async () => ({ sessions: [current], nextCursor });
	const queries: unknown[] = [];
	fake.host.session.list = async page => {
		queries.push(page);
		return { sessions: page && 'search' in page ? [old] : [archived] };
	};
	using service = createManagement(fake);
	await service.initialize();
	assert.deepEqual(queries, []);
	const result = await service.searchSessions(' words ', new AbortController().signal);
	assert.equal(result[0]?.sessionId, 'old');
	assert.equal(service.getSession('old'), undefined);
	await service.resolveSessions(['old', 'old']);
	assert.equal(fake.readCatalogCount, 1);
	assert.equal(service.getSession('old')?.title.get(), old.title);
	await service.loadMoreSessions(true);
	assert.equal(service.getSession('past')?.isArchived.get(), true);
	assert.deepEqual(queries, [{ limit: 50, search: 'words' }, { limit: 50, archived: true }]);
	assert.equal(service.hasMoreSessions(false), true);
	assert.equal(service.hasMoreSessions(true), false);
});

test('a burst of background changes updates stable models once and preserves the foreground selection', async () => {
	const fake = sessionHost([session('a', 'first'), session('b', 'second'), session('c', 'third')]);
	using service = createManagement(fake);
	await service.initialize();
	await waitFor(() => service.active?.session.agentTree.get() !== undefined);
	const before = service.sessions;
	let changes = 0;
	using listener = service.onDidChange(() => { changes++; });
	for (const index of [1, 2]) {
		const current = fake.sessions[index]!;
		fake.sessions[index] = { ...current, title: 'Updated' };
		fake.emit({ method: 'session/changed', params: { sessionId: current.sessionId, agentTreeChanged: false } });
	}
	await waitFor(() => changes > 0);
	assert.equal(changes, 1);
	assert.equal(service.sessions[0], before[0]);
	assert.equal(service.sessions[1], before[1]);
	assert.equal(before[1]?.title.get(), 'Updated');
	assert.equal(service.getSession('c')?.title.get(), 'Updated');
	service.selectThread('b', 'second');
	assert.equal(changes, 2);
	assert.equal(service.active?.threadId, 'second');
});

test('lists only addressable roles from the current host with their exact sources', async () => {
	const workspace = { type: 'local', root: '/project' } as const;
	const fake = sessionHost([{ ...session('source', 'root'), executionTarget: workspace }]);
	const definitions = [
		{ name: 'lint', source: { type: 'user' }, launch: 'any' },
		{ name: 'lint', source: { type: 'directory', id: 'project-roles' }, launch: 'any' },
		{ name: BotAgentRole.Reviewer.name, source: BotAgentRole.Reviewer.source, launch: 'any' },
		{ name: 'delegate-only', source: { type: 'builtIn' }, launch: 'delegation' },
	] as const;
	fake.host.session.readRoleCatalog = async () => ({
		diagnostics: [], agents: definitions.map((definition): AgentRoleDefinition => ({
			...definition, description: definition.name, contentDigest: 'fixture', callers: [], delegates: null,
			model: null, tools: null, disallowedTools: [], requiredTools: [], delegationTools: null,
			disallowedDelegationTools: [], requiredDelegationTools: [], skills: null, requiredSkills: [], instructions: [], prompt: '',
		})),
	});
	using management = createManagement(fake);
	await management.initialize();
	const roles = (await management.listAgentBots({ sessionId: 'source' })).filter(bot => bot.kind === 'role');
	assert.deepEqual(roles.map(bot => bot.role), definitions.slice(0, 3).map(({ name, source }) => ({ type: 'exact', name, source })));
});

test('only the missing prepared thread is retired and retry retains the original composer', async () => {
	const fake = sessionHost([]);
	const commands: string[] = [];
	fake.host.session.create = async request => {
		commands.push(request.commandId);
		return { session: { ...session(request.commandId, request.commandId) }, agentTree: { roots: [] } };
	};
	using management = createManagement(fake);
	await management.initialize();
	const draft = management.createNewSession('', { type: 'current' }, LOCAL_AGENT_HOST_PROVIDER_ID, false, undefined, { mode: 'chat' }).composer!;
	const id = draft.untitledSessionId;
	const prepare = () => management.materializeUntitledSession(id, undefined, { deferCatalog: true });
	const first = await prepare();
	assert.equal(await prepare(), first);
	management.invalidatePreparedThread(id, first);
	const second = await prepare();
	assert.notEqual(second.threadId, first.threadId);
	management.invalidatePreparedThread(id, first);
	assert.equal(await prepare(), second);
	assert.equal(commands.length, 2);
	assert.equal(management.untitledSessions[0].untitledSessionId, id);
});

test('native Chat retries a saved draft through the shared catalog without changing Code selection', async () => {
	const chat = { ...session('saved-chat', 'saved-root') } as const;
	const fake = sessionHost([session('code', 'code-root'), chat]);
	const requests: Parameters<IAgentSessionService['create']>[0][] = [];
	const released: string[] = [];
	fake.host.session.create = async request => {
		requests.push(request);
		if (requests.length === 1) throw new Error('Lost creation response');
		return { session: chat, agentTree: { roots: [] } };
	};
	fake.host.session.unsubscribe = async ({ sessionId }) => { released.push(sessionId); };
	using management = createManagement(fake);
	await management.initialize();
	const revision = management.navigationRevision;
	assert.equal(management.active?.session.sessionId, 'code');
	management.restoreUntitledSession({
		untitledSessionId: 'saved-draft', title: '', mode: 'chat', workspace: { type: 'current' },
		providerId: LOCAL_AGENT_HOST_PROVIDER_ID, model: undefined, agent: undefined,
	});
	await assert.rejects(management.materializeUntitledSession('saved-draft'), /Lost creation response/);
	const result = await management.materializeUntitledSession('saved-draft');
	assert.equal(result.session.sessionId, 'saved-chat');
	assert.equal(result.threadId, 'saved-root');
	assert.equal(result.session.agentTree.get(), undefined);
	management.promoteUntitledSession('saved-draft', result);
	assert.deepEqual(requests.map(({ commandId, title, access, executionTarget, agent }) => ({ commandId, title, access, executionTarget, agent })),
		Array.from({ length: 2 }, () => ({ commandId: 'desktop-session-saved-draft', title: '', access: 'workspace', executionTarget: null, agent: { type: 'default' } })));
	assert.equal(management.active?.session.sessionId, 'code');
	assert.equal(management.active?.threadId, 'code-root');
	assert.equal(management.navigationRevision, revision);
	assert.deepEqual(released, ['saved-chat']);
	assert.equal(management.sessions.filter(entry => entry.sessionId === 'saved-chat').length, 1);
	assert.equal((await management.readCatalog('saved-chat'))?.sessionId, 'saved-chat');
	assert.equal((await management.readCatalog('code'))?.sessionId, 'code');
});

test('refresh reloads the catalog while retaining the selected unsent draft', async () => {
	const fake = sessionHost([session('first', 'first-root')]);
	using service = createManagement(fake);
	await service.initialize();
	const draft = service.createNewSession('Keep this draft').composer!;
	const revision = service.navigationRevision;
	fake.sessions.push(session('second', 'second-root'));
	await service.refresh();
	assert.deepEqual(service.sessions.map(item => item.sessionId).sort(), ['first', 'second']);
	assert.equal(service.activeUntitledSession, draft);
	assert.equal(service.navigationRevision, revision);
	assert.deepEqual(service.untitledSessions, [draft]);
});

test('Code New inherits the current Session directory without copying its model', async () => {
	const workspace = { type: 'ssh', host: 'build-host', root: '/project' } as const;
	const fallback = { ...workspace, root: '/default' };
	const fake = sessionHost([{ ...session('existing', 'root'), executionTarget: workspace, model: { provider: 'test', model: 'old' } }], undefined, () => fallback);
	using management = createManagement(fake);
	await management.initialize();
	assert.equal(management.active?.session.sessionId, 'existing');

	const target = await management.resolveNewSessionTarget();
	const draft = management.createNewSession(undefined, target.workspace, target.providerId).composer!;
	assert.deepEqual(draft.workspace, workspace);
	assert.equal(draft.model, undefined);
	assert.equal(draft.agent, undefined);
	assert.deepEqual((await management.resolveNewSessionTarget()).workspace, workspace);
	fake.setConnectionState('crashed');
	assert.deepEqual((await management.resolveNewSessionTarget()).workspace, { type: 'current' });
});

test('Code New falls back to the host default without an inheritable workspace', async () => {
	const fallback = { type: 'local', root: '/default' } as const;
	const fake = sessionHost([{ ...session('existing', 'root'), executionTarget: null }], undefined, () => fallback);
	using management = createManagement(fake);
	await management.initialize();
	assert.equal(management.active?.session.sessionId, 'existing');
	assert.deepEqual((await management.resolveNewSessionTarget()).workspace, fallback);
});

test('Code New skips an inaccessible Session directory and checks the host fallback without requesting a grant', async () => {
	const missing = { type: 'local', root: '/missing' } as const;
	const fallback = { type: 'local', root: '/default' } as const;
	const fake = sessionHost([{ ...session('existing', 'root'), executionTarget: missing }], undefined, () => fallback);
	const checked: string[] = [];
	using management = new SessionsManagementService(createProvider(fake, undefined, undefined, async target => {
		const root = target.root.replaceAll('\\', '/');
		checked.push(root);
		if (root === missing.root) throw new Error('Directory unavailable');
		return true;
	}));
	await management.initialize();
	assert.deepEqual((await management.resolveNewSessionTarget()).workspace, fallback);
	assert.deepEqual(checked, [missing.root, fallback.root]);
});

test('Code New recovers a remote Dev Container source and defers preparation until first send', async () => {
	const workspace = { type: 'ssh', host: 'build-host', root: '/source' } as const;
	const executionTarget = { type: 'provider', providerId: 'ash.dev-containers', workspace: '/source', root: '/workspace', hostAuthority: 'ssh+build-host' } as const;
	const fake = sessionHost([{ ...session('existing', 'root'), executionTarget }], undefined, () => workspace);
	const operations: unknown[] = [];
	let available = true;
	fake.host.session.invokeRuntime = async (_provider, request) => {
		operations.push(request);
		return { type: 'availability', available };
	};
	using scope = new InstantiationService();
	scope.registerInstance(IAgentSessionService, fake.host.session);
	using containers = scope.createInstance(DevContainerAgentHostService);
	using management = createManagement(fake, containers);
	await management.initialize();
	const target = await management.resolveNewSessionTarget();
	assert.deepEqual(target.workspace, workspace);
	assert.equal(target.devContainer, true);
	const draft = management.createNewSession(undefined, target.workspace, target.providerId, true, undefined, target).composer!;
	assert.equal(draft.devContainer, true);
	assert.deepEqual(operations, [{ operation: 'probe', workspace: '/source' }]);
	management.selectThread('existing', 'root');
	available = false;
	assert.equal((await management.resolveNewSessionTarget()).devContainer, undefined);
});

test('only published roots start a session, including background sends and explicit worktree creation', async () => {
	const fake = sessionHost([session('restored', 'existing')]);
	fake.host.session.create = async () => {
		const created = session('session-' + fake.sessions.length, 'root-' + fake.sessions.length);
		fake.sessions.push(created);
		return { session: created, agentTree: { roots: [] } };
	};
	using management = createManagement(fake);
	const starts: string[] = [];
	using listener = management.onDidStartSession(owner => {
		assert.equal(owner, management.getSession(owner.sessionId));
		assert.equal(owner.isWorktree, true);
		starts.push(owner.sessionId);
	});
	await management.initialize();
	const workspace = { type: 'local', root: '/source' } as const;
	for (const background of [false, true]) {
		const draft = management.createNewSession('New', workspace).composer!;
		management.setUntitledSessionWorkspace(draft.untitledSessionId, workspace, { branchName: 'topic' });
		const active = await management.materializeUntitledSession(draft.untitledSessionId, undefined, { deferCatalog: true });
		assert.equal(starts.includes(active.session.sessionId), false);
		if (background) management.completeBackgroundSend(draft.untitledSessionId, active);
		else management.promoteUntitledSession(draft.untitledSessionId, active);
	}
	await management.startNewSession('Direct', {
		workspace, providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
		creation: { token: CancellationToken.None, branchName: 'direct' },
	});
	assert.deepEqual(starts, ['session-1', 'session-2', 'session-3']);
});

test('independent conversation drafts create their own root worktree only on materialization', async () => {
	const fake = sessionHost([]);
	const requests: import('../../../../../platform/agentHost/common/agent.js').SessionCreateParams[] = [];
	fake.host.session.create = async params => {
		requests.push(params);
		const created = session(`session-${requests.length}`, `root-${requests.length}`);
		fake.sessions.push(created);
		return { session: created, agentTree: { roots: [] } };
	};
	fake.host.session.createThread = async () => { throw new Error('Independent conversations never create a peer chat'); };
	using management = createManagement(fake);
	await management.initialize();
	const first = management.createNewSession('First', { type: 'local', root: '/project' }).composer!;
	const second = management.createNewSession('Second', { type: 'local', root: '/other' }).composer!;
	management.setUntitledSessionWorkspace(first.untitledSessionId, first.workspace, { branchName: 'review/topic' });
	assert.equal(requests.length, 0);
	const [created, shared] = await Promise.all([
		management.materializeUntitledSession(first.untitledSessionId),
		management.materializeUntitledSession(first.untitledSessionId),
	]);
	assert.equal(created, shared);
	assert.equal(created.session.isWorktree, true);
	assert.equal(requests.length, 1);
	assert.equal(requests[0]?.branchName, 'review/topic');
	assert.deepEqual(requests[0]?.executionTarget, first.workspace);
	assert.equal(management.untitledSessions.find(draft => draft.untitledSessionId === second.untitledSessionId)?.branchName, undefined);
	await management.materializeUntitledSession(second.untitledSessionId);
	assert.equal(requests.length, 2);
	assert.equal(requests[1]?.branchName, undefined);
	assert.deepEqual(requests[1]?.executionTarget, second.workspace);
});

test('an environment selects the primary folder and grants the additional folders on first send', async () => {
	const fake = sessionHost([]);
	const primary = { type: 'local', root: '/project' } as const;
	const additional = { type: 'local', root: '/shared' } as const;
	const grants: [string, string][] = [];
	fake.host.session.create = async params => {
		assert.deepEqual(params.executionTarget, primary);
		const created = session('environment-session', 'environment-thread');
		fake.sessions.push(created);
		return { session: created, agentTree: { roots: [] } };
	};
	fake.host.session.addWorkspaceFolder = async (sessionId, path) => { grants.push([sessionId, path]); };
	using management = createManagement(fake);
	await management.initialize();
	const draft = management.createNewSession('Draft').composer!;
	const environment = { id: 'environment', name: 'Development', folders: [primary, additional], hasVariables: false };
	management.setUntitledSessionWorkspace(draft.untitledSessionId, primary, { environment });
	assert.equal(management.activeUntitledSession?.environment, environment);
	assert.deepEqual(grants, []);
	await management.materializeUntitledSession(draft.untitledSessionId);
	assert.deepEqual(grants, [['environment-session', '/shared']]);
});

test('Ash Chat project selection preserves draft execution settings and locks during first send', async () => {
	const workspace = { type: 'local', root: '/current-workspace' } as const;
	const fake = sessionHost([]);
	let project: Project = {
		id: 'chat-project', revision: 1, name: 'Chat project', description: '', archived: false,
		materials: [], sessionIds: [], sessionCount: 0,
	};
	fake.host.session.create = async ({ executionTarget, branchName }) => {
		assert.deepEqual(executionTarget, workspace);
		assert.equal(branchName, 'review/topic');
		const created = { ...session('new-chat', 'new-chat-root'), executionTarget };
		fake.sessions.push(created);
		return { session: created, agentTree: { roots: [] } };
	};
	using management = new SessionsManagementService(createProvider(fake), {
		...createDisconnectedRendererApi().projects,
		read: async id => {
			assert.equal(id, project.id);
			return project;
		},
		addSession: async (_project, id) => project = { ...project, sessionIds: [id] },
	});
	const code = management.createNewSession('Code').composer!;
	const draft = management.createNewSession('Chat', workspace, undefined, true, undefined, { mode: 'chat', projectId: 'old-project' }).composer!;
	const id = draft.untitledSessionId;
	management.setUntitledSessionWorkspace(id, workspace, { branchName: 'review/topic' });
	assert.equal(management.setUntitledSessionCreationKind(id, 'design'), true);
	assert.equal(management.setUntitledSessionProject(code.untitledSessionId, project.id), true);
	assert.equal(management.setUntitledSessionProject(id, undefined), true);
	assert.equal(management.activeUntitledSession?.projectId, undefined);
	assert.equal(management.activeUntitledSession?.creationKind, 'design');
	assert.equal(management.activeUntitledSession?.workspace, workspace);
	assert.equal(management.setUntitledSessionProject(id, project.id), true);
	assert.equal(management.setUntitledSessionCreationKind(id, 'slides'), true);
	assert.equal(management.activeUntitledSession?.projectId, project.id);
	const creation = management.materializeUntitledSession(id);
	assert.equal(management.setUntitledSessionProject(id, undefined), false);
	assert.equal(management.canEditUntitledSessionContext(id, 'creationKind'), false);
	assert.equal(management.setUntitledSessionCreationKind(id, 'docs'), false);
	const active = await creation;
	assert.deepEqual(project.sessionIds, [active.session.sessionId]);
	assert.equal(management.canEditUntitledSessionContext(id, 'projectId'), false);
	assert.equal(management.canEditUntitledSessionContext(id, 'creationKind'), true);
	assert.equal(management.setUntitledSessionCreationKind(id, 'docs'), true);
});

test('a Motion draft keeps its own local document across restore and releases it on a type change', () => {
	using management = createManagement(sessionHost([]));
	const first = management.createNewSession('First', undefined, undefined, true, undefined, { mode: 'chat' }).composer!.untitledSessionId;
	const second = management.createNewSession('Second', undefined, undefined, true, undefined, { mode: 'chat' }).composer!.untitledSessionId;
	const documentId = '79130868-0c5b-4932-bb56-08c70ed99437';
	for (const id of [first, second]) assert.equal(management.setUntitledSessionCreationKind(id, 'motion'), true);
	assert.equal(management.setUntitledSessionCreationDocument(first, 'motion', documentId), true);
	assert.equal(management.setUntitledSessionCreationDocument(first, 'motion', '../another'), false);
	assert.equal(management.setUntitledSessionCreationDocument(second, 'slides', documentId), false);
	assert.equal(management.setUntitledSessionProject(first, 'team'), true);
	const saved = JSON.parse(JSON.stringify(management.untitledSessions.find(draft => draft.untitledSessionId === first)));
	assert.equal(isUntitledSession(saved), true);
	assert.equal(saved.creationDocumentId, documentId);
	assert.equal(isUntitledSession({ ...saved, creationDocumentId: '../another' }), false);
	assert.equal(isUntitledSession({ ...saved, creationKind: undefined }), false);
	assert.equal(management.untitledSessions.find(draft => draft.untitledSessionId === second)?.creationDocumentId, undefined);
	management.setUntitledSessionCreationKind(first, 'slides');
	management.setUntitledSessionCreationKind(first, 'motion');
	assert.equal(management.untitledSessions.find(draft => draft.untitledSessionId === first)?.creationDocumentId, undefined);
});

test('an environment requiring variables cannot send when its saved secret is missing', async () => {
	using management = createManagement(sessionHost([]));
	await management.initialize();
	const folder = { type: 'local', root: '/project' } as const;
	const draft = management.createNewSession('Draft', folder).composer!;
	management.setUntitledSessionWorkspace(draft.untitledSessionId, folder, {
		environment: { id: 'environment', name: 'Development', folders: [folder], hasVariables: true },
	});
	await assert.rejects(management.materializeUntitledSession(draft.untitledSessionId), /saved environment variables are unavailable/);
	assert.equal(management.activeUntitledSession?.untitledSessionId, draft.untitledSessionId);
});

test('changing a conversation folder clears its pending worktree branch and invalid stored choices are rejected', async () => {
	using management = createManagement(sessionHost([]));
	const draft = management.createNewSession('First', { type: 'local', root: '/project' }).composer!;
	management.setUntitledSessionWorkspace(draft.untitledSessionId, draft.workspace, { branchName: 'review/topic' });
	const saved = JSON.parse(JSON.stringify(management.untitledSessions[0]));
	assert.equal(isUntitledSession(saved), true);
	assert.equal(isUntitledSession({ ...saved, branchName: 42 }), false);
	assert.equal(isUntitledSession({ ...saved, branchName: '' }), false);
	management.setUntitledSessionWorkspace(draft.untitledSessionId, { type: 'local', root: '/another' });
	assert.equal(management.untitledSessions[0]?.branchName, undefined);
});

test('provider worktree choices stay on the conversation host and exclude other project sources', async () => {
	const source = { type: 'ssh' as const, host: 'build', root: '/project' };
	const fake = sessionHost([], undefined, () => source);
	Object.assign(fake.host, {
		localGit: {
			listWorktrees: async () => [
				{ label: 'review', path: '/checkouts/review', sourcePath: '/project' },
				{ label: 'foreign', path: '/checkouts/foreign', sourcePath: '/other-project' },
			]
		}
	});
	using provider = createProvider(fake);
	await provider.list();
	assert.deepEqual(await provider.getWorktrees(source, CancellationToken.None), [
		{ label: 'review', target: { type: 'ssh', host: 'build', root: '/checkouts/review' } },
	]);
	const catalog = await provider.getWorktrees(source, CancellationToken.None, { includeOtherRepositories: true });
	assert.deepEqual(catalog.map(checkout => checkout.repository), [
		{ type: 'ssh', host: 'build', root: '/project' },
		{ type: 'ssh', host: 'build', root: '/other-project' },
	]);
	assert.deepEqual(await provider.getWorktrees({ type: 'local', root: '/project' }, CancellationToken.None), []);
});

test('local worktree choices read the selected source before falling back to window repositories', async () => {
	const source = { type: 'local' as const, root: '/project' };
	const current = { label: 'main', path: source.root, sourcePath: source.root };
	const foreign = { label: 'foreign', path: '/other-project', sourcePath: '/other-project' };
	const reads: (string | undefined)[] = [];
	let hasSourceGrant = true;
	const fake = sessionHost([]);
	Object.assign(fake.host, {
		localGit: {
			async listWorktrees(_token: CancellationToken, sourcePath?: string) {
				reads.push(sourcePath);
				return sourcePath ? (hasSourceGrant ? [current] : []) : [current, foreign];
			},
		},
	});
	using provider = createProvider(fake);
	await provider.list();
	const choices = [{ label: 'main', target: source }];
	assert.deepEqual(await provider.getWorktrees(source, CancellationToken.None), choices);
	assert.deepEqual(reads, [source.root]);

	reads.length = 0;
	hasSourceGrant = false;
	assert.deepEqual(await provider.getWorktrees(source, CancellationToken.None), choices);
	assert.deepEqual(reads, [source.root, undefined]);
});

test('a selected local checkout is available before the window worktree catalog', async () => {
	const source = { type: 'local' as const, root: '/project' };
	const other = { type: 'local' as const, root: '/other-project' };
	const catalog = new DeferredPromise<void>();
	const selected = new DeferredPromise<readonly string[]>();
	const reads: (string | undefined)[] = [];
	const fake = sessionHost([]);
	Object.assign(fake.host, {
		localGit: {
			async listWorktrees(_token: CancellationToken, sourcePath?: string) {
				reads.push(sourcePath);
				if (sourcePath === source.root) return [{ label: 'main', path: source.root, sourcePath }];
				await catalog.p;
				return [{ label: 'review', path: other.root, sourcePath: other.root }];
			},
		},
	});
	using provider = createProvider(fake);
	await provider.list();
	const result = provider.getWorktrees(source, CancellationToken.None, {
		includeOtherRepositories: true,
		onSourceWorktrees: worktrees => { void selected.complete(worktrees.map(worktree => worktree.label)); },
	});
	try {
		assert.deepEqual(await selected.p, ['main']);
		assert.deepEqual(reads, [source.root, undefined]);
	} finally {
		await catalog.complete();
	}
	assert.deepEqual(await result, [
		{ label: 'review', target: other, repository: other },
		{ label: 'main', target: source, repository: source },
	]);
	assert.deepEqual(reads, [source.root, undefined]);
});

test('container selection does not interpret a remote source URI as a local host directory', async () => {
	const fake = sessionHost([]);
	let probes = 0;
	fake.host.session.invokeRuntime = async () => { probes++; return { type: 'availability', available: true }; };
	using scope = new InstantiationService();
	scope.registerInstance(IAgentSessionService, fake.host.session);
	using containers = scope.createInstance(DevContainerAgentHostService);
	using provider = createProvider(fake, undefined, containers);
	assert.equal(await provider.isDevContainerWorkspaceAvailable(createSshRemoteWorkspaceUri('build-host', '/source')), false);
	assert.equal(probes, 0);
});

for (const source of [{ type: 'ssh' as const, host: 'build-host', root: '/source' }, { type: 'remote' as const, authority: 'wsl+5562756e7475', root: '/source' }]) {
	test(`container preparation borrows only its source host for ${source.type}`, async () => {
		const fake = sessionHost([], undefined, () => source);
		const operations: unknown[] = [];
		const authority = source.type === 'ssh' ? 'ssh+build-host' : source.authority;
		const target = { type: 'provider' as const, providerId: 'ash.dev-containers', workspace: '/source', root: '/workspace', hostAuthority: authority };
		fake.host.session.invokeRuntime = async (_provider, request) => { operations.push(request); return request.operation === 'probe' ? { type: 'availability', available: true } : { type: 'target', target }; };
		fake.host.session.create = async params => {
			operations.push(params.executionTarget);
			const created = { ...session('remote-container', 'root'), executionTarget: target };
			fake.sessions.push(created);
			return { session: created, agentTree: { roots: [] } };
		};
		using scope = new InstantiationService();
		scope.registerInstance(IAgentSessionService, fake.host.session);
		using containers = scope.createInstance(DevContainerAgentHostService);
		using provider = createProvider(fake, undefined, containers);
		assert.equal(await provider.isDevContainerWorkspaceAvailable(URI.from({ scheme: 'ash-remote', authority, path: '/source' })), true);
		assert.equal(await provider.isDevContainerWorkspaceAvailable(URI.file('/source')), false);
		const options = { devContainer: true, token: CancellationToken.None };
		await assert.rejects(provider.create('Foreign', { type: 'local', root: '/source' }, undefined, 'foreign', options), /on this host/);
		await provider.create('Owned', source, undefined, 'owned', options);
		assert.deepEqual(operations, [{ operation: 'probe', workspace: '/source' }, { operation: 'prepare', workspace: '/source' }, target]);
	});
}

test('a container draft prepares only on materialization and creates on the returned runtime target', async () => {
	const fake = sessionHost([]);
	const target = { type: 'provider' as const, providerId: 'ash.dev-containers', workspace: '/source', root: '/workspace' };
	const operations: unknown[] = [];
	fake.host.session.invokeRuntime = async (providerId, request) => {
		operations.push({ providerId, request });
		return { type: 'target', target };
	};
	fake.host.session.create = async params => {
		operations.push(params.executionTarget);
		const created = session('container-session', 'container-root');
		fake.sessions.push(created);
		return { session: created, agentTree: { roots: [] } };
	};
	using scope = new InstantiationService();
	scope.registerInstance(IAgentSessionService, fake.host.session);
	using containers = scope.createInstance(DevContainerAgentHostService);
	using management = createManagement(fake, containers);
	const draft = management.createNewSession('Container draft', { type: 'local', root: '/source' }).composer!;
	management.setUntitledSessionWorkspace(draft.untitledSessionId, draft.workspace, { devContainer: true });
	assert.deepEqual(operations, []);
	const [first, shared] = await Promise.all([
		management.materializeUntitledSession(draft.untitledSessionId),
		management.materializeUntitledSession(draft.untitledSessionId),
	]);
	assert.equal(first.session.sessionId, 'container-session');
	assert.equal(first, shared);
	assert.deepEqual(operations, [
		{ providerId: 'ash.dev-containers', request: { operation: 'prepare', workspace: '/source' } }, target,
	]);
	assert.equal(management.untitledSessions[0]?.devContainer, true);
});

test('cancelling container materialization preserves its draft and never creates on the source host', async () => {
	const fake = sessionHost([]);
	const entered = new DeferredPromise<void>();
	const reply = new DeferredPromise<import('../../../../../platform/agentHost/common/agent.js').SessionRuntimeResult>();
	let signal: AbortSignal | undefined;
	let creates = 0;
	fake.host.session.invokeRuntime = (_provider, _request, cancellation) => {
		signal = cancellation; void entered.complete(); return reply.p;
	};
	fake.host.session.create = async () => { creates++; throw new Error('Creation must not run after cancellation'); };
	using scope = new InstantiationService();
	scope.registerInstance(IAgentSessionService, fake.host.session);
	using containers = scope.createInstance(DevContainerAgentHostService);
	using management = createManagement(fake, containers);
	const draft = management.createNewSession('Keep me', { type: 'local', root: '/source' }).composer!;
	management.setUntitledSessionWorkspace(draft.untitledSessionId, draft.workspace, { devContainer: true });
	management.discardUntitledSession(draft.untitledSessionId, { onlyIfParked: true });
	assert.equal(management.activeUntitledSession?.untitledSessionId, draft.untitledSessionId);
	const cancellation = new AbortController();
	const pending = management.materializeUntitledSession(draft.untitledSessionId, cancellation.signal);
	const rejected = assert.rejects(pending, isCancellationError);
	await entered.p;
	const next = management.createNewSession('Other draft').composer!;
	management.discardUntitledSession(draft.untitledSessionId, { onlyIfParked: true });
	assert.equal(management.activeUntitledSession?.untitledSessionId, next.untitledSessionId);
	assert.ok(management.untitledSessions.some(session => session.untitledSessionId === draft.untitledSessionId));
	cancellation.abort();
	await rejected;
	await waitFor(() => signal?.aborted === true);
	await reply.complete({ type: 'target', target: { type: 'provider', providerId: 'ash.dev-containers', workspace: '/source', root: '/workspace' } });
	assert.equal(creates, 0);
	assert.equal(management.untitledSessions.find(session => session.untitledSessionId === draft.untitledSessionId)?.devContainer, true);
	assert.equal(management.getSessionReplacement(draft.untitledSessionId), undefined);
});

test('failed container preparation can retry with the same draft without a host fallback', async () => {
	const fake = sessionHost([]);
	let attempts = 0;
	let creates = 0;
	fake.host.session.invokeRuntime = async () => {
		attempts++;
		throw new Error('Container build failed');
	};
	fake.host.session.create = async () => { creates++; throw new Error('Unexpected source-host creation'); };
	using scope = new InstantiationService();
	scope.registerInstance(IAgentSessionService, fake.host.session);
	using containers = scope.createInstance(DevContainerAgentHostService);
	using management = createManagement(fake, containers);
	const draft = management.createNewSession('Retry me', { type: 'local', root: '/source' }).composer!;
	management.setUntitledSessionWorkspace(draft.untitledSessionId, draft.workspace, { devContainer: true });
	for (let attempt = 0; attempt < 2; attempt++) {
		await assert.rejects(management.materializeUntitledSession(draft.untitledSessionId), /Container build failed/);
	}
	assert.deepEqual({ attempts, creates, drafts: management.untitledSessions.length }, { attempts: 2, creates: 0, drafts: 1 });
});

test('the App Server provider requires the window connection service when created', () => {
	const fake = sessionHost([]);
	using services = new InstantiationService();
	assert.throws(() => services.createInstance(AppServerSessionsProvider, fake.host), /AppServerApi/);
});

test('the local provider projects live published artifacts without importing another account, provider or session', async () => {
	const fake = sessionHost([session('first', 'root'), session('second', 'root')]);
	using changes = new Emitter<void>();
	const file: ArtifactResource = {
		id: 'catalog-identity', title: 'Published document', contentType: 'text/markdown', createdAt: 123,
		resource: URI.file('/documents/plan.md'),
		source: { providerId: LOCAL_AGENT_HOST_PROVIDER_ID, accountId: null, sessionId: 'first', threadId: 'root', itemId: 'reply', partId: 'markdown' },
	};
	let files: readonly ArtifactResource[] = [];
	let listeners = 0;
	const documents: IArtifactCatalogService = {
		...createTestArtifactCatalogService(),
		get files() { return files; },
		observeSessionFiles: source => observableFromEvent('fixture session files', listener => {
			listeners++;
			const subscription = changes.event(listener);
			return toDisposable(() => { listeners--; subscription.dispose(); });
		}, () => files.filter(file => file.source.providerId === source.providerId && file.source.accountId === source.accountId && file.source.sessionId === source.sessionId)),
	};
	using provider = createProvider(fake, undefined, undefined, undefined, { files: documents });
	const [first, second] = await provider.list();
	assert.deepEqual(first.artifacts?.get(), []);
	assert.deepEqual(second.artifacts?.get(), []);
	const notifications: unknown[] = [];
	const observer = first.artifacts!.onDidChange(value => notifications.push(value));
	try {
		files = [file,
			{ ...file, source: { ...file.source, providerId: 'another-provider' } },
			{ ...file, source: { ...file.source, accountId: 'another-account' } },
			{ ...file, source: { ...file.source, sessionId: 'another-session' } },
			{ ...file, id: 'build', title: 'Build', resource: URI.file('/workspace/build.js'), contentType: 'text/javascript', source: { ...file.source, partId: 'build' } },
		];
		changes.fire();
		const expected = [{
			id: file.id, chat: 'root', itemId: 'reply', type: SessionArtifactType.File,
			label: file.title, isArtifact: true, uri: file.resource.toString()
		}, {
			id: 'build', chat: 'root', itemId: 'reply', type: SessionArtifactType.File,
			label: 'Build', isArtifact: true, uri: URI.file('/workspace/build.js').toString()
		}];
		assert.deepEqual(first.artifacts!.get(), expected);
		assert.deepEqual(notifications, [expected]);
		assert.deepEqual(second.artifacts?.get(), []);
		const hydrated = await provider.subscribe(first);
		assert.equal(hydrated.artifacts, first.artifacts, 'Hydration retains the provider projection');
		assert.deepEqual((await provider.readCatalog('first'))?.artifacts?.get(), expected);
		assert.deepEqual((await provider.renameSession(hydrated, 'Renamed')).artifacts?.get(), expected);
		using remote = createProvider(fake, undefined, undefined, undefined, { files: documents, providerId: 'remote' });
		assert.equal((await remote.list())[0].artifacts, undefined, 'A matching remote ID cannot inherit local documents');
		files = [];
		changes.fire();
		assert.deepEqual(first.artifacts!.get(), []);
	} finally {
		observer.dispose();
	}
	assert.equal(listeners, 0, 'Releasing the consumer releases the publisher subscription');
});

for (const dependency of [IAppServerApi, IAgentSessionService, IAgentModelsService, IAgentTurnService, IAgentConnection, IDevContainerAgentHostService, IArtifactCatalogService]) {
	test(`the Session provider rejects missing ${dependency.description} at creation`, () => {
		assert.throws(() => createProvider(sessionHost([]), dependency), { message: `Unknown service: ${dependency.description}` });
	});
}

test('Session invalidations stay on their provider and release every notification listener on disposal', () => {
	const first = sessionHost([]);
	const second = sessionHost([]);
	using provider = createProvider(first);
	using otherProvider = createProvider(second);
	const changes: { sessionId: string; detailChanged: boolean; }[] = [];
	const otherChanges: { sessionId: string; detailChanged: boolean; }[] = [];
	using changed = provider.onDidChangeSession(event => changes.push(event));
	const deletions: string[] = [];
	using deleted = provider.onDidDeleteSession(id => deletions.push(id));
	using otherChanged = otherProvider.onDidChangeSession(event => otherChanges.push(event));
	assert.equal(first.notificationListenerCount, 2);
	first.emit({ method: 'session/changed', params: { sessionId: 'same', agentTreeChanged: true } });
	first.emit({ method: 'session/deleted', params: { sessionId: 'same' } });
	assert.deepEqual(changes, [{ sessionId: 'same', detailChanged: true }]);
	assert.deepEqual(deletions, ['same']);
	assert.deepEqual(otherChanges, []);
	provider.dispose();
	assert.equal(first.notificationListenerCount, 0);
	assert.equal(first.connectionListeners.size, 0);
	first.emit({ method: 'session/changed', params: { sessionId: 'same', agentTreeChanged: false } });
	assert.equal(changes.length, 1);
	otherProvider.dispose();
	assert.equal(second.notificationListenerCount, 0);
});

for (const reconnect of [false, true]) {
	test(`disposing during catalog subscription only releases its own connection (reconnect: ${reconnect})`, async () => {
		const fake = sessionHost([]);
		let resolveCatalog!: (value: { sessions: SessionDto[]; }) => void;
		fake.host.session.subscribeCatalog = () => new Promise(resolve => { resolveCatalog = resolve; });
		let released = 0;
		fake.host.session.unsubscribeCatalog = async () => { released++; };
		const provider = createProvider(fake);
		const loading = provider.list();
		const rejected = assert.rejects(loading, isCancellationError);
		provider.dispose();
		if (reconnect) fake.setConnectionState('ready');
		resolveCatalog({ sessions: [] });
		await rejected;
		assert.equal(released, reconnect ? 0 : 1);
	});

	test(`disposing during Session subscription only releases its own connection (reconnect: ${reconnect})`, async () => {
		const fake = sessionHost([session('session-1', 'thread-1')]);
		let resolveSession!: (value: Awaited<ReturnType<IAgentSessionService['subscribe']>>) => void;
		const snapshot = await fake.host.session.subscribe({ sessionId: 'session-1' });
		fake.host.session.subscribe = () => new Promise(resolve => { resolveSession = resolve; });
		const released: string[] = [];
		fake.host.session.unsubscribe = async ({ sessionId }) => { released.push(sessionId); };
		const provider = createProvider(fake);
		const loading = provider.subscribe((await provider.list())[0]!);
		const rejected = assert.rejects(loading, isCancellationError);
		provider.dispose();
		if (reconnect) fake.setConnectionState('ready');
		resolveSession(snapshot);
		await rejected;
		assert.deepEqual(released, reconnect ? [] : ['session-1']);
	});
}

for (const terminal of ['stopped', 'replaced', 'ready', 'unknown'] as const) {
	test(`provider teardown reports release failures only on its live connection (${terminal})`, async () => {
		const fake = sessionHost([session('session-1', 'thread-1')]);
		const rejectReleases: ((error: Error) => void)[] = [];
		fake.host.session.unsubscribeCatalog = () => new Promise<void>((_, reject) => { rejectReleases.push(reject); });
		fake.host.session.unsubscribe = () => new Promise<void>((_, reject) => { rejectReleases.push(reject); });
		const provider = createProvider(fake);
		await provider.subscribe((await provider.list())[0]!);
		const reports: unknown[][] = [];
		const original = console.error;
		console.error = (...args: unknown[]) => { reports.push(args); };
		try {
			provider.dispose();
			assert.equal(fake.connectionListeners.size, 0);
			assert.equal(rejectReleases.length, 2);
			// The provider has removed its state listener before its parent closes/replaces the client.
			if (terminal === 'stopped' || terminal === 'replaced') fake.setConnectionState(terminal === 'replaced' ? 'ready' : 'stopped');
			if (terminal === 'unknown') fake.appServer.getConnectionState = async () => { throw new Error('State lookup failed'); };
			const failure = new Error('App Server client disposed');
			for (const reject of rejectReleases) reject(failure);
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.deepEqual(reports, terminal === 'ready' || terminal === 'unknown' ? [
				['Failed to unsubscribe Session catalog', failure],
				["Failed to unsubscribe Session 'session-1'", failure],
			] : []);
		} finally {
			console.error = original;
			provider.dispose();
		}
	});
}

test('catalog discovery does not depend on reading the global default model', async () => {
	const fake = sessionHost([]);
	let modelReads = 0;
	fake.host.model.readModel = async () => { modelReads++; throw new Error('Model unavailable'); };
	let released = 0;
	fake.host.session.unsubscribeCatalog = async () => { released++; };
	const provider = createProvider(fake);
	try { assert.deepEqual(await provider.list(), []); }
	finally { provider.dispose(); }
	assert.deepEqual({ modelReads, released }, { modelReads: 0, released: 1 });
});

test('initial selection follows the recorded root even when a default-named peer is listed first', async () => {
	const value = session('session-1', 'opaque-primary');
	value.threads.unshift({ ...value.threads[0]!, threadId: 'default', parentThreadId: 'opaque-primary' });
	const fake = sessionHost([value]);
	using management = createManagement(fake);
	await management.initialize();
	assert.deepEqual({ selected: management.active?.threadId, roles: management.sessions[0]?.chats.get().map(chat => [chat.threadId, chat.origin.get().type]) }, {
		selected: 'opaque-primary', roles: [['default', 'fork'], ['opaque-primary', 'root']],
	});
});

test('list and subscription retain each root model independently of child and global models', async () => {
	const rootModel = { provider: 'provider', model: 'root-a' };
	const childModel = { provider: 'provider', model: 'child-b' };
	const defaultModel = { provider: 'provider', model: 'default-c' };
	const otherModel = { provider: 'other-provider', model: 'other-root' };
	const root = session('session-1', 'thread-1');
	const fake = sessionHost([
		{ ...root, model: rootModel, threads: [...root.threads, { ...root.threads[0]!, threadId: 'child', parentThreadId: 'thread-1' }] },
		{ ...session('session-2', 'thread-2'), model: otherModel },
	]);
	let modelReads = 0;
	fake.host.model.readModel = async () => { modelReads++; return defaultModel; };
	const subscribe = fake.host.session.subscribe;
	fake.host.session.subscribe = async params => {
		const result = await subscribe(params);
		return {
			...result,
			threadSnapshots: result.threadSnapshots.map(detail => ({
				...detail,
				thread: {
					...detail.thread,
					turns: [{
						turnId: 'turn', status: 'completed', execution: 'agent', kind: 'coding', toolMode: 'direct', approvalMode: 'manual',
						usage: emptyUsage(), items: [], model: detail.thread.threadId === 'child' ? childModel : rootModel,
					}],
				},
			})),
		};
	};
	using provider = createProvider(fake);
	const listed = await provider.list();
	const opened = await provider.subscribe(listed[0]!);
	assert.deepEqual({ listed: listed.map(value => value.model.get()), opened: opened.model.get(), modelReads }, { listed: [rootModel, otherModel], opened: rootModel, modelReads: 0 });
});

for (const absent of [undefined, null]) {
	test(`catalog model absence (${absent}) clears the previous model without applying a default`, async () => {
		const fake = sessionHost([{ ...session('session-1', 'thread-1'), model: { provider: 'provider', model: 'old' } }]);
		fake.host.model.readModel = async () => ({ provider: 'provider', model: 'default' });
		using provider = createProvider(fake);
		const previous = (await provider.list())[0]!;
		fake.sessions[0] = { ...fake.sessions[0]!, model: absent };
		const catalog = await provider.readCatalog('session-1', previous);
		const opened = await provider.subscribe(previous);
		const listed = await provider.list();
		assert.deepEqual([catalog?.model.get(), opened.model.get(), listed[0]?.model.get()], [absent, absent, absent]);
	});
}

test('creation uses the atomic root Thread and never invents a catalog model from profile defaults', async () => {
	const fake = sessionHost([]);
	let modelReads = 0;
	let extraThreads = 0;
	fake.host.model.readModel = async () => { modelReads++; throw new Error('Defaults unavailable'); };
	fake.host.session.create = async () => {
		const value = session('created', 'created-root');
		fake.sessions.push(value);
		return { session: value, agentTree: { roots: [] } };
	};
	fake.host.session.createThread = async () => { extraThreads++; throw new Error('Unexpected peer Thread'); };
	using provider = createProvider(fake);
	const active = await provider.create('New', { type: 'current' });
	const persisted = await provider.readCatalog('created', active.session);
	assert.deepEqual({ thread: active.threadId, created: active.session.model.get(), persisted: persisted?.model.get(), modelReads, extraThreads }, { thread: 'created-root', created: undefined, persisted: undefined, modelReads: 0, extraThreads: 0 });
});

test('catalog timing preserves each chat timestamp and omits unknown activity', async () => {
	const original = session('timed-session', 'timed-thread');
	const fake = sessionHost([{
		...original,
		manager: { status: 'idle', statusChangedAtUnixMs: 9000 },
		threads: [
			{ ...original.threads[0]!, createdAtUnixMs: 100, lastActivityAtUnixMs: 300 },
			{ ...original.threads[0]!, threadId: 'older-thread', createdAtUnixMs: 50, lastActivityAtUnixMs: 200 },
			{ ...original.threads[0]!, threadId: 'unknown-thread', createdAtUnixMs: 25 },
		],
	}]);
	using service = createManagement(fake);
	await service.initialize();
	assert.deepEqual(service.sessions[0]?.chats.get().map(chat => ({ createdAt: chat.createdAt?.getTime(), updatedAt: chat.updatedAt.get()?.getTime() })), [
		{ createdAt: 100, updatedAt: 300 },
		{ createdAt: 50, updatedAt: 200 },
		{ createdAt: 25, updatedAt: undefined },
	]);
	const current = fake.sessions[0]!;
	fake.sessions[0] = { ...current, threads: [{ ...current.threads[0]!, lastActivityAtUnixMs: 400 }, ...current.threads.slice(1)] };
	fake.emit({ method: 'session/changed', params: { sessionId: current.sessionId, agentTreeChanged: false } });
	await waitFor(() => service.sessions[0]?.chats.get()[0]?.updatedAt.get()?.getTime() === 400);
});

for (const selected of [true, false]) {
	test(`model-only catalog changes update the Session without reloading details (selected: ${selected})`, async () => {
		const initialModel = { provider: 'provider', model: 'old' };
		const nextModel = { provider: 'provider', model: 'new' };
		const fake = sessionHost([session('session-1', 'thread-1'), { ...session('session-2', 'thread-2'), model: initialModel }]);
		using service = createManagement(fake);
		await service.initialize();
		if (selected) service.selectThread('session-2', 'thread-2');
		await waitFor(() => service.active?.session.agentTree.get() !== undefined);
		const subscriptions = fake.subscribeCount;
		let changes = 0;
		using listener = service.onDidChange(() => { changes++; });
		fake.sessions[1] = { ...fake.sessions[1]!, model: nextModel };
		fake.emit({ method: 'session/changed', params: { sessionId: 'session-2', agentTreeChanged: false } });
		await waitFor(() => fake.readCatalogCount === 1);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.deepEqual({ model: service.sessions[1]?.model.get(), active: service.active?.threadId, subscriptions: fake.subscribeCount, changes }, { model: nextModel, active: selected ? 'thread-2' : 'thread-1', subscriptions, changes: 1 });
	});
}

for (const selected of [true, false]) {
	test(`management-only catalog changes propagate without loading details (selected: ${selected})`, async () => {
		const fake = sessionHost([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
		using service = createManagement(fake);
		await service.initialize();
		if (selected) service.selectThread('session-2', 'thread-2');
		await waitFor(() => service.active?.session.agentTree.get() !== undefined);
		const subscriptions = fake.subscribeCount;
		let changes = 0;
		using listener = service.onDidChange(() => { changes++; });
		const manager = { status: 'working' as const, statusChangedAtUnixMs: 12, activity: { type: 'operation' as const, text: 'Running a tool' }, summary: 'Background work' };
		fake.sessions[1] = { ...fake.sessions[1]!, manager, threads: fake.sessions[1]!.threads.map(thread => ({ ...thread, manager })) };
		fake.emit({ method: 'session/changed', params: { sessionId: 'session-2', agentTreeChanged: false } });
		await waitFor(() => fake.readCatalogCount === 1);
		await new Promise<void>(resolve => setImmediate(resolve));

		const updated = service.sessions[1]!;
		assert.deepEqual(updated.management.get(), manager);
		assert.ok(updated.chats.get().every(chat => chat.management.get()?.status === manager.status));
		assert.deepEqual({ subscriptions: fake.subscribeCount, changes, active: service.active?.threadId, execution: updated.chats.get()[0]?.executionStatus.get() }, { subscriptions, changes: 1, active: selected ? 'thread-2' : 'thread-1', execution: 'idle' });

		// Only this Thread's result changed. The Session and working timestamp are identical.
		const readyResult = { turnId: 'turn-1', summary: 'Report ready.' };
		fake.sessions[1] = { ...fake.sessions[1]!, threads: fake.sessions[1]!.threads.map(thread => ({ ...thread, manager: { ...manager, readyResult } })) };
		fake.emit({ method: 'session/changed', params: { sessionId: 'session-2', agentTreeChanged: false } });
		await waitFor(() => changes === 2);
		assert.deepEqual(service.sessions[1]?.chats.get()[0]?.management.get()?.readyResult, readyResult);
		assert.equal(fake.subscribeCount, subscriptions);
	});
}

for (const target of [{ type: 'local' as const, root: '/new' }, { type: 'ssh' as const, host: 'new-host', root: '/old' }, null]) {
	test(`workspace-only catalog changes update the selected Session (${target?.type ?? 'none'})`, async () => {
		const fake = sessionHost([{ ...session('session-1', 'thread-1'), executionTarget: { type: 'local', root: '/old' } }]);
		using service = createManagement(fake);
		await service.initialize();
		await waitFor(() => service.active?.session.agentTree.get() !== undefined);
		const subscriptions = fake.subscribeCount;
		fake.sessions[0] = { ...fake.sessions[0]!, executionTarget: target };
		fake.emit({ method: 'session/changed', params: { sessionId: 'session-1', agentTreeChanged: false } });
		await waitFor(() => fake.readCatalogCount === 1);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.deepEqual({ workspace: service.active?.session.workspace.get(), subscriptions: fake.subscribeCount }, { workspace: target ? { authorityId: target.type === 'ssh' ? 'ssh+new-host' : 'local', root: target.root } : null, subscriptions });
	});
}

test('a default model write preserves durable catalog models and the active facade', async () => {
	const first = { provider: 'provider', model: 'first' };
	const second = { provider: 'provider', model: 'second' };
	const fake = sessionHost([{ ...session('session-1', 'thread-1'), model: first }, { ...session('session-2', 'thread-2'), model: second }]);
	const written: ModelRef[] = [];
	fake.host.model.setModel = async ({ model }) => { written.push(model); };
	using service = createManagement(fake);
	await service.initialize();
	await waitFor(() => service.active?.session.agentTree.get() !== undefined);
	const active = service.active;
	const selected = { provider: 'provider', model: 'default' };
	await service.setModel(selected);
	assert.deepEqual({ models: service.sessions.map(value => value.model.get()), written }, { models: [first, second], written: [selected] });
	assert.equal(service.active, active);
});

test('matching durable Session models do not suppress a default model write', async () => {
	const model = { provider: 'provider', model: 'same' };
	const fake = sessionHost([{ ...session('session-1', 'thread-1'), model }]);
	fake.host.model.readModel = async () => model;
	const written: ModelRef[] = [];
	fake.host.model.setModel = async request => { written.push(request.model); };
	using service = createManagement(fake);
	await service.setModel(model);
	assert.deepEqual(written, [model]);
});

test('navigation selects the Chat before starting its sidebar detail read', async () => {
	const fake = sessionHost([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using service = createManagement(fake);
	await service.initialize();
	await waitFor(() => service.active?.session.agentTree.get() !== undefined);
	const subscriptions = fake.subscribeCount;

	service.selectThread('session-2', 'thread-2');
	await Promise.resolve();
	assert.equal(service.active?.threadId, 'thread-2');
	assert.equal(fake.subscribeCount, subscriptions);

	await waitFor(() => service.active?.session.agentTree.get() !== undefined);
	assert.equal(fake.subscribeCount, subscriptions + 1);
});

test('reconnection restores background details as well as the selected Session', async () => {
	const fake = sessionHost([session('session-1', 'thread-1'), session('session-2', 'thread-2'), session('session-3', 'thread-3')]);
	using service = createManagement(fake);
	await service.initialize();
	await waitFor(() => service.sessions[0]?.agentTree.get() !== undefined);
	service.selectThread('session-2', 'thread-2');
	await waitFor(() => service.sessions[1]?.agentTree.get() !== undefined);
	fake.setConnectionState('crashed');
	fake.setConnectionState('ready');
	await waitFor(() => fake.subscribeCount === 4 && service.sessions[0]?.agentTree.get() !== undefined && service.sessions[1]?.agentTree.get() !== undefined);
	assert.deepEqual({ active: service.active?.threadId, unopened: service.sessions[2]?.agentTree.get(), catalogSubscriptions: fake.catalogSubscriptionCount }, { active: 'thread-2', unopened: undefined, catalogSubscriptions: 2 });
});

test('a refresh from an old connection cannot revert a newer catalog or suppress later changes', async () => {
	const oldModel = { provider: 'provider', model: 'old' };
	const restoredModel = { provider: 'provider', model: 'restored' };
	const oldManagement = { status: 'working' as const, statusChangedAtUnixMs: 10 };
	const restoredManagement = { status: 'stopped' as const, statusChangedAtUnixMs: 20 };
	const originalSession = session('session-1', 'thread-1');
	const fake = sessionHost([{ ...originalSession, model: oldModel, manager: oldManagement, threads: originalSession.threads.map(thread => ({ ...thread, manager: oldManagement })) }]);
	fake.host.model.readModel = async () => ({ provider: 'provider', model: 'default' });
	using service = createManagement(fake);
	await service.initialize();
	await waitFor(() => service.active?.session.agentTree.get() !== undefined);
	let release!: (result: { session: SessionDto; }) => void;
	const original = fake.host.session.readCatalog;
	fake.host.session.readCatalog = () => new Promise(resolve => { release = resolve; });
	fake.emit({ method: 'session/changed', params: { sessionId: 'session-1', agentTreeChanged: false } });
	await waitFor(() => release !== undefined);
	fake.setConnectionState('crashed');
	fake.sessions[0] = { ...fake.sessions[0]!, title: 'Restored', model: restoredModel, manager: restoredManagement, threads: fake.sessions[0]!.threads.map(thread => ({ ...thread, manager: restoredManagement })) };
	fake.setConnectionState('ready');
	await waitFor(() => service.active?.session.title.get() === 'Restored' && service.active.session.agentTree.get() !== undefined);
	release({ session: { ...fake.sessions[0]!, title: 'Stale', model: oldModel, manager: oldManagement, threads: fake.sessions[0]!.threads.map(thread => ({ ...thread, manager: oldManagement })) } });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual({ title: service.active?.session.title.get(), model: service.active?.session.model.get(), management: service.active?.session.management.get(), branch: service.active?.session.chats.get()[0]?.management.get() }, { title: 'Restored', model: restoredModel, management: restoredManagement, branch: restoredManagement });
	fake.host.session.readCatalog = original;
	fake.sessions[0] = { ...fake.sessions[0]!, title: 'Changed again', model: undefined };
	fake.emit({ method: 'session/changed', params: { sessionId: 'session-1', agentTreeChanged: false } });
	await waitFor(() => service.active?.session.title.get() === 'Changed again');
	assert.deepEqual({ title: service.active?.session.title.get(), model: service.active?.session.model.get() }, { title: 'Changed again', model: undefined });
	assert.equal(service.state, 'ready');
});

test('reconnection restores catalog and loaded details while retaining selection and drafts', async () => {
	const fake = sessionHost([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using service = createManagement(fake);
	await service.initialize();
	service.selectThread('session-2', 'thread-2');
	await waitFor(() => fake.subscribeCount === 2 && service.active?.session.agentTree.get() !== undefined);
	const draft = service.createNewSession('Keep this draft').composer!;
	service.setUntitledSessionModel(draft.untitledSessionId, { provider: 'provider', model: 'chosen' });
	service.selectThread('session-2', 'thread-2');
	const savedDraft = service.untitledSessions[0];

	fake.setConnectionState('crashed');
	fake.sessions.splice(0, 1, session('session-3', 'thread-3'));
	fake.sessions[1] = { ...fake.sessions[1]!, title: 'Renamed while disconnected' };
	fake.setConnectionState('starting');
	fake.setConnectionState('initializing');
	assert.equal(fake.catalogSubscriptionCount, 1);
	fake.setConnectionState('ready');
	await waitFor(() => service.state === 'ready' && service.active?.session.agentTree.get() !== undefined && fake.catalogSubscriptionCount === 2);

	assert.deepEqual({
		sessions: service.sessions.map(({ sessionId, title }) => ({ sessionId, title: title.get() })),
		active: service.active?.threadId,
		draft: service.untitledSessions[0],
		catalogSubscribed: fake.catalogSubscribed,
		subscriptions: fake.subscribeCount,
	}, {
		sessions: [{ sessionId: 'session-3', title: 'Session session-3' }, { sessionId: 'session-2', title: 'Renamed while disconnected' }],
		active: 'thread-2', draft: savedDraft, catalogSubscribed: true, subscriptions: 3,
	});
	fake.sessions.push(session('session-4', 'thread-4'));
	fake.emit({ method: 'session/changed', params: { sessionId: 'session-4', agentTreeChanged: false } });
	await waitFor(() => service.sessions.length === 3);
	assert.equal(service.active?.threadId, 'thread-2');
	service.dispose();
	assert.equal(fake.connectionListeners.size, 0);
});

test('reconnection preserves the active untitled Session and its manually selected model', async () => {
	const fake = sessionHost([session('session-1', 'thread-1')]);
	using service = createManagement(fake);
	await service.initialize();
	const draft = service.createNewSession('Unsent').composer!;
	service.setUntitledSessionModel(draft.untitledSessionId, { provider: 'provider', model: 'chosen' });
	const selected = service.activeUntitledSession;
	fake.setConnectionState('crashed');
	fake.sessions.unshift(session('session-2', 'thread-2'));
	fake.setConnectionState('ready');
	await waitFor(() => service.state === 'ready' && service.sessions.length === 2);
	assert.equal(service.activeUntitledSession, selected);
});

test('a catalog result from an old connection cannot replace the restored catalog', async () => {
	const fake = sessionHost([]);
	let release!: (result: { sessions: SessionDto[]; }) => void;
	const original = fake.host.session.subscribeCatalog;
	let first = true;
	fake.host.session.subscribeCatalog = owner => {
		if (!first) return original(owner);
		first = false;
		return new Promise(resolve => { release = resolve; });
	};
	using service = createManagement(fake);
	const initial = service.initialize();
	fake.setConnectionState('crashed');
	const restoredModel = { provider: 'provider', model: 'restored' };
	fake.sessions.push({ ...session('fresh', 'fresh-thread'), model: restoredModel });
	fake.setConnectionState('ready');
	await waitFor(() => service.active?.threadId === 'fresh-thread' && service.active.session.agentTree.get() !== undefined);
	release({ sessions: [{ ...session('stale', 'stale-thread'), model: { provider: 'provider', model: 'stale' } }] });
	await initial;
	assert.deepEqual({ ids: service.sessions.map(session => session.sessionId), model: service.active?.session.model.get(), state: service.state, error: service.error }, { ids: ['fresh'], model: restoredModel, state: 'ready', error: undefined });
});

for (const outcome of ['success', 'failure']) {
	test(`late detail loading cannot overwrite or release a newer connection subscription (${outcome})`, async () => {
		const fake = sessionHost([session('session-1', 'thread-1')]);
		const original = fake.host.session.subscribe;
		let release!: () => void;
		let fail!: (error: Error) => void;
		let started!: () => void;
		const held = new Promise<void>((resolve, reject) => { release = resolve; fail = reject; });
		const requested = new Promise<void>(resolve => { started = resolve; });
		let first = true;
		fake.host.session.subscribe = async params => {
			const result = await original(params);
			if (first) {
				first = false;
				started();
				await held;
			}
			return result;
		};
		using service = createManagement(fake);
		await service.initialize();
		await requested;
		fake.setConnectionState('crashed');
		fake.sessions[0] = { ...fake.sessions[0]!, title: 'Fresh detail' };
		fake.setConnectionState('ready');
		await waitFor(() => service.active?.session.title.get() === 'Fresh detail' && service.active.session.agentTree.get() !== undefined);
		const current = service.sessions[0];
		if (outcome === 'failure') fail(new Error('Old connection failed after recovery'));
		else release();
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(service.sessions[0], current);
		assert.equal(fake.subscribeCount, 2);
		assert.equal(service.error, undefined);
	});
}

test('a failed catalog restoration retries on the next ready connection', async () => {
	const fake = sessionHost([session('session-1', 'thread-1')]);
	using service = createManagement(fake);
	await service.initialize();
	const original = fake.host.session.subscribeCatalog;
	fake.host.session.subscribeCatalog = async () => { throw new Error('Catalog unavailable'); };
	fake.setConnectionState('crashed');
	fake.setConnectionState('ready');
	await waitFor(() => service.state === 'error');
	assert.equal(service.error, 'Catalog unavailable');
	fake.host.session.subscribeCatalog = original;
	fake.setConnectionState('crashed');
	fake.setConnectionState('ready');
	await waitFor(() => service.state === 'ready' && service.active?.session.agentTree.get() !== undefined);
	assert.equal(fake.catalogSubscriptionCount, 2);
	assert.equal(service.error, undefined);
});

function createProvider(fake: ReturnType<typeof sessionHost>, omitted?: unknown, containers?: IDevContainerAgentHostService, isWorkspaceTrusted?: (target: SessionExecutionTarget) => Promise<boolean>, documents?: { readonly files: IArtifactCatalogService; readonly providerId?: string; }): AppServerSessionsProvider {
	using services = new InstantiationService();
	if (omitted !== IArtifactCatalogService) { services.registerInstance(IArtifactCatalogService, documents?.files ?? createTestArtifactCatalogService()); }
	if (omitted !== IAgentConnection) { services.registerInstance(IAgentConnection, fake.host as unknown as IAgentConnection); }
	if (omitted !== IAppServerApi) { services.registerInstance(IAppServerApi, fake.appServer); }
	if (omitted !== IAgentSessionService) { services.registerInstance(IAgentSessionService, fake.host.session); }
	if (omitted !== IAgentModelsService) { services.registerInstance(IAgentModelsService, fake.host.model); }
	if (omitted !== IAgentTurnService) { services.registerInstance(IAgentTurnService, fake.host.turn); }
	if (omitted !== IDevContainerAgentHostService) {
		services.registerInstance(IDevContainerAgentHostService, containers ?? {
			_serviceBrand: undefined,
			isAvailable: async () => false,
			waitForAvailability: async () => undefined,
			observeEngineAvailability: () => undefined,
			checkWorkspaceConfiguration: async () => undefined,
			connect: async () => { throw new Error('Unexpected container preparation'); },
			getTargets: async () => [], stopContainer: async () => { }, removeContainer: async () => { },
		} as IDevContainerAgentHostService);
	}
	return services.createInstance(AppServerSessionsProvider, { id: documents?.providerId, workspace: fake.host.workspace, selectWorkspace: fake.host.selectWorkspace, isWorkspaceTrusted });
}

function createManagement(fake: ReturnType<typeof sessionHost>, containers?: IDevContainerAgentHostService): SessionsManagementService {
	return new SessionsManagementService(createProvider(fake, undefined, containers));
}

test('background Quick Chat drafts preserve foreground navigation through materialization', async () => {
	const fake = sessionHost([session('existing', 'root')]);
	fake.host.session.create = async () => {
		const created = session('quick', 'quick-root');
		fake.sessions.push(created);
		return { session: created, agentTree: { roots: [] } };
	};
	using management = createManagement(fake);
	await management.initialize();
	const active = management.active;
	const revision = management.navigationRevision;
	const quick = management.createNewSession('Quick Chat', undefined, undefined, false).composer!;
	assert.equal(management.active, active);
	assert.equal(management.activeUntitledSession, undefined);
	assert.equal(management.navigationRevision, revision);
	const materialized = await management.materializeUntitledSession(quick.untitledSessionId);
	assert.equal(management.active?.session.sessionId, active?.session.sessionId);
	assert.equal(management.navigationRevision, revision);
	assert.notEqual(materialized.session.sessionId, active?.session.sessionId);
});

test('connection transitions keep the catalog unavailable until provider reload completes', async () => {
	const fake = sessionHost([session('one', 'thread')]);
	using service = createManagement(fake);
	await service.initialize();
	assert.equal(service.state, 'ready');
	fake.setConnectionState('stopped');
	assert.equal(service.state, 'error');
	assert.match(service.error ?? '', /disconnected/);
	fake.setConnectionState('starting');
	assert.equal(service.state, 'loading');
	fake.setConnectionState('ready');
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(service.state, 'ready');
	assert.equal(service.sessions.length, 1);
});

test('container drafts preserve their Provider target through first send', async () => {
	const fake = sessionHost([]);
	fake.host.session.create = async params => {
		const created = { ...session('container', 'container-thread'), executionTarget: params.executionTarget };
		fake.sessions.push(created);
		return { session: created, agentTree: { roots: [] } };
	};
	using service = createManagement(fake);
	await service.initialize();
	const target = { type: 'provider' as const, providerId: 'ash.dev-containers', workspace: 'C:\\work', root: '/workspace' };
	const draft = service.createNewSession('Container', target).composer!;
	const active = await service.materializeUntitledSession(draft.untitledSessionId);
	assert.deepEqual(active.session.workspace.get()?.runtime, { providerId: target.providerId, workspace: target.workspace });
	assert.equal(active.session.workspace.get()?.root, target.root);
});

test('management initializes the catalog from provider-owned Session mapping', async () => {
	const fake = sessionHost([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using service = createManagement(fake);

	await service.initialize();

	assert.equal(service.sessions.length, 2);
	assert.equal(service.active?.session.sessionId, 'session-1');
	assert.equal(service.active?.threadId, 'thread-1');
	assert.equal(service.sessions[0]?.chats.get()[0]?.origin.get().type, 'root');
	assert.equal(fake.subscribeCount, 1);
	assert.equal(fake.catalogSubscriptionCount, 1);
	assert.equal(service.sessions[1]?.agentTree.get(), undefined);
});

test('the local catalog defers the next page until requested and shares concurrent reads', async () => {
	const newer = session('session-2', 'thread-2');
	const older = session('session-1', 'thread-1');
	const fake = sessionHost([older, newer]);
	const nextCursor = { statusChangedAtUnixMs: 25, sessionId: newer.sessionId };
	fake.host.session.subscribeCatalog = async (_owner, page) => {
		assert.deepEqual(page, { limit: 50, archived: false });
		return { sessions: [newer], nextCursor };
	};
	const nextPageRequested = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	fake.host.session.list = async page => {
		assert.deepEqual(page, { limit: 50, archived: false, after: nextCursor });
		await nextPageRequested.complete();
		await release.p;
		return { sessions: [older] };
	};
	using service = createManagement(fake);
	await service.initialize();
	assert.equal(nextPageRequested.isSettled, false);
	assert.equal(service.primaryCatalogReady, true);
	assert.equal(service.hasMoreSessions(false), true);
	assert.deepEqual(service.sessions.map(entry => entry.sessionId), [newer.sessionId]);
	const loading = service.loadMoreSessions(false);
	assert.equal(service.loadMoreSessions(false), loading);
	await nextPageRequested.p;
	await release.complete();
	await loading;
	assert.deepEqual(service.sessions.map(entry => entry.sessionId), [newer.sessionId, older.sessionId]);
	assert.equal(service.hasMoreSessions(false), false);
});

test('a complete local catalog on the first page retains session ID order', async () => {
	const older = session('session-1', 'thread-1');
	const newer = session('session-2', 'thread-2');
	using service = createManagement(sessionHost([newer, older]));
	await service.initialize();
	assert.deepEqual(service.sessions.map(entry => entry.sessionId), [older.sessionId, newer.sessionId]);
});

test('an untitled Session keeps its selected directory when the Agents window changes workspace', async () => {
	let selected = { type: 'local' as const, root: '/work/first' };
	const fake = sessionHost([], undefined, () => selected);
	const created: unknown[] = [];
	fake.host.session.create = async params => {
		created.push(params.executionTarget);
		const value = session(`session-${created.length}`, `thread-${created.length}`);
		fake.sessions.push(value);
		return { session: value, agentTree: { roots: [] } };
	};
	fake.host.session.createThread = async params => ({ session: fake.sessions.find(candidate => candidate.sessionId === params.sessionId)!, threadId: `thread-${created.length}` });
	using service = createManagement(fake);
	const first = service.createNewSession().composer!;
	selected = { type: 'local', root: '/work/second' };
	const second = service.createNewSession().composer!;
	await service.materializeUntitledSession(first.untitledSessionId);
	await service.materializeUntitledSession(second.untitledSessionId);
	assert.deepEqual(created, [
		{ type: 'local', root: '/work/first' },
		{ type: 'local', root: '/work/second' },
	]);
});

test('restoring an untitled identity keeps its workspace, model and Agent without creating a backend Session', () => {
	const fake = sessionHost([]);
	using service = createManagement(fake);
	const draft: ISessionComposerState = {
		untitledSessionId: 'saved-draft', title: 'Saved task', model: { provider: 'provider', model: 'model' }, modelSelectionKind: 'manual',
		agent: { name: 'worker', description: 'Implementation', sourceId: 'workspace-agent' }, workspace: { type: 'ssh', host: 'build', root: '/work/project' },
	};
	service.restoreUntitledSession(draft);
	service.selectUntitledSession(draft.untitledSessionId);
	assert.deepEqual({ active: service.activeUntitledSession, sessions: service.sessions, backend: fake.sessions }, { active: draft, sessions: [], backend: [] });
});

test('a multi-root Workspace sends the selected folder as the execution target', async () => {
	const folders = [
		{ label: 'first', target: { type: 'local' as const, root: '/work/first' } },
		{ label: 'second', target: { type: 'ssh' as const, host: 'build', root: '/work/second' } },
	];
	const fake = sessionHost([], undefined, () => ({ type: 'multiple', folders }));
	let receivedFolders: unknown;
	fake.host.selectWorkspace = async choices => { receivedFolders = choices; return choices[1]!.target; };
	let executionTarget: unknown;
	fake.host.session.create = async params => {
		executionTarget = params.executionTarget;
		const value = { ...session('created', 'thread'), executionTarget: params.executionTarget };
		fake.sessions.push(value);
		return { session: value, agentTree: { roots: [] } };
	};
	fake.host.session.createThread = async () => ({ session: fake.sessions[0]!, threadId: 'thread' });
	using service = createManagement(fake);
	const draft = service.createNewSession().composer!;
	const active = await service.materializeUntitledSession(draft.untitledSessionId);
	assert.deepEqual(receivedFolders, folders);
	assert.deepEqual(executionTarget, folders[1]!.target);
	assert.deepEqual(active.session.workspace.get(), { authorityId: 'ssh+build', root: '/work/second' });
});

test('closing the multi-root folder picker leaves the draft ready', async () => {
	const fake = sessionHost([], undefined, () => ({ type: 'multiple', folders: [{ label: 'first', target: { type: 'local', root: '/work/first' } }] }));
	let created = false;
	fake.host.session.create = async () => { created = true; throw new Error('unexpected'); };
	using service = createManagement(fake);
	const draft = service.createNewSession().composer!;
	await assert.rejects(service.materializeUntitledSession(draft.untitledSessionId), isCancellationError);
	assert.equal(created, false);
	assert.equal(service.state, 'ready');
});

test('Session list becomes ready while the opened conversation is still loading', async () => {
	const fake = sessionHost([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	let release!: () => void;
	const held = new Promise<void>(resolve => { release = resolve; });
	const subscribe = fake.host.session.subscribe.bind(fake.host.session);
	fake.host.session.subscribe = async params => {
		await held;
		return subscribe(params);
	};
	using service = createManagement(fake);

	await service.initialize();
	assert.equal(service.state, 'ready');
	assert.equal(service.sessions.length, 2);
	assert.equal(fake.subscribeCount, 0);

	release();
	await waitFor(() => service.active?.session.agentTree.get() !== undefined);
});

test('opening a background-created conversation reads and subscribes it without reloading the window', async () => {
	const fake = sessionHost([]);
	using service = createManagement(fake);
	await service.initialize();
	fake.sessions.push(session('automation-session', 'automation-thread'));

	await service.openThread('automation-session', 'automation-thread');

	assert.equal(service.active?.threadId, 'automation-thread');
	assert.equal(service.sessions.length, 1);
	assert.equal(fake.subscribeCount, 1);
	assert.equal(fake.listCount, 0);
	assert.equal(fake.readCatalogCount, 1);
});

test('session/changed adds a conversation created by another client without changing selection', async () => {
	const fake = sessionHost([session('session-1', 'thread-1')]);
	using service = createManagement(fake);
	await service.initialize();
	fake.sessions.push(session('automation-session', 'automation-thread'));
	fake.emit({ method: 'session/changed', params: { sessionId: 'automation-session', agentTreeChanged: false } });
	await waitFor(() => service.sessions.length === 2);

	assert.equal(service.sessions[0]?.sessionId, 'automation-session');
	assert.equal(service.active?.threadId, 'thread-1');
	assert.equal(fake.subscribeCount, 1);
});

test('selecting a catalog-only Session loads its details on demand', async () => {
	const fake = sessionHost([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using service = createManagement(fake);
	await service.initialize();

	service.selectThread('session-2', 'thread-2');
	await waitFor(() => fake.subscribeCount === 2 && service.sessions[1]?.agentTree.get() !== undefined);

	assert.equal(service.active?.threadId, 'thread-2');
});

test('catalog invalidation during detail loading keeps the selected Session hydrated', async () => {
	const fake = sessionHost([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using service = createManagement(fake);
	await service.initialize();

	service.selectThread('session-2', 'thread-2');
	fake.sessions[1] = { ...fake.sessions[1]!, title: 'Updated while opening' };
	fake.emit({ method: 'session/changed', params: { sessionId: 'session-2', agentTreeChanged: false } });
	await waitFor(() => service.sessions[1]?.title.get() === 'Updated while opening' && service.sessions[1]?.agentTree.get() !== undefined);

	assert.equal(service.active?.threadId, 'thread-2');
});

test('catalog invalidation refreshes a background Session without loading its conversation', async () => {
	const fake = sessionHost([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using service = createManagement(fake);
	await service.initialize();
	fake.sessions[1] = { ...fake.sessions[1]!, title: 'Renamed in background', threads: [{ ...fake.sessions[1]!.threads[0]!, title: 'Renamed Thread' }] };

	fake.emit({ method: 'session/changed', params: { sessionId: 'session-2', agentTreeChanged: false } });
	await waitFor(() => service.sessions[1]?.title.get() === 'Renamed in background');

	assert.equal(fake.subscribeCount, 1);
	assert.equal(service.sessions[1]?.chats.get()[0]?.title.get(), 'Renamed Thread');
});

test('session deletion protects unsaved editors in the session while allowing unrelated edits', async () => {
	const fake = sessionHost([{ ...session('first', 'one'), executionTarget: { type: 'local', root: '/checkout' } }]);
	using services = new InstantiationService();
	const dirtyWorkingCopies = [{ resource: URI.file('/checkout/note') }, { resource: URI.file('/checkout-other/draft') }];
	services.registerInstance(IWorkingCopyService, { dirtyWorkingCopies } as unknown as IWorkingCopyService);
	using service = new SessionsManagementService(createProvider(fake), undefined, undefined, services);
	await service.initialize();
	await assert.rejects(service.deleteSession('first'), /unsaved changes/);
	assert.equal(fake.sessions.length, 1);
	dirtyWorkingCopies.shift();
	await service.deleteSession('first');
	assert.equal(fake.sessions.length, 0);
});

test('the delete response and provider broadcast retire an identity once, even if already unlisted', async () => {
	const fake = sessionHost([session('first', 'one'), session('second', 'two')]);
	using service = createManagement(fake);
	await service.initialize();
	const deleted: string[] = [];
	const actions: string[] = [];
	using action = service.onDidRunSessionAction(e => actions.push(e.action + '/' + e.session.sessionId));
	using listener = service.onDidDeleteSession(id => deleted.push(id));
	fake.host.session.delete = async ({ sessionId }) => {
		fake.emit({ method: 'session/deleted', params: { sessionId } });
	};
	await service.deleteSession('second');
	fake.emit({ method: 'session/deleted', params: { sessionId: 'second' } });
	assert.deepEqual(deleted, ['second']);
	assert.equal(service.active?.threadId, 'one');
	assert.equal(service.getSession('second'), undefined);
	fake.sessions.length = 0;
	fake.emit({ method: 'session/changed', params: { sessionId: 'first', agentTreeChanged: false } });
	await waitFor(() => service.getSession('first') === undefined);
	assert.deepEqual(deleted, ['second']);
	fake.emit({ method: 'session/deleted', params: { sessionId: 'first' } });
	assert.deepEqual(deleted, ['second', 'first']);
	assert.deepEqual(actions, ['deleted/second']);
});

test('session/deleted removes an unselected Session from the catalog', async () => {
	const fake = sessionHost([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using service = createManagement(fake);
	await service.initialize();
	fake.sessions.splice(1, 1);

	fake.emit({ method: 'session/deleted', params: { sessionId: 'session-2' } });
	await waitFor(() => service.sessions.length === 1);

	assert.equal(service.sessions[0]?.sessionId, 'session-1');
});

test('deleting the selected Session opens the next catalog Session', async () => {
	const fake = sessionHost([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using service = createManagement(fake);
	await service.initialize();
	fake.sessions.splice(0, 1);

	fake.emit({ method: 'session/deleted', params: { sessionId: 'session-1' } });
	await waitFor(() => service.active?.threadId === 'thread-2' && service.active.session.agentTree.get() !== undefined);

	assert.equal(fake.subscribeCount, 2);
});

test('session/changed invalidates the frontend Session without inventing a Session sequence', async () => {
	const fake = sessionHost([session('session-1', 'thread-1')]);
	using service = createManagement(fake);
	await service.initialize();
	const subscriptions = fake.subscribeCount;

	fake.sessions[0] = { ...fake.sessions[0]!, title: 'Renamed' };
	fake.emit({ method: 'session/changed', params: { sessionId: 'session-1', agentTreeChanged: false } });
	await waitFor(() => service.sessions[0]?.title.get() === 'Renamed');

	assert.equal(fake.subscribeCount, subscriptions);
	assert.equal(fake.readCatalogCount, 1);
	assert.equal(service.sessions[0]?.title.get(), 'Renamed');
});

test('ordinary Thread events leave the opened conversation and rendered list intact', async () => {
	const fake = sessionHost([session('session-1', 'thread-1')]);
	using service = createManagement(fake);
	await service.initialize();
	await waitFor(() => service.active?.session.agentTree.get() !== undefined);
	const original = service.sessions[0];
	const subscriptions = fake.subscribeCount;
	let renders = 0;
	using listener = service.onDidChange(() => { renders += 1; });

	fake.emit({ method: 'session/changed', params: { sessionId: 'session-1', agentTreeChanged: false } });
	await waitFor(() => fake.readCatalogCount === 1);
	await Promise.resolve();

	assert.equal(fake.listCount, 0);
	assert.equal(fake.subscribeCount, subscriptions);
	assert.equal(service.sessions[0], original);
	assert.equal(renders, 0);
});

test('a new Thread in the opened Session refreshes its subscription', async () => {
	const fake = sessionHost([session('session-1', 'thread-1')]);
	using service = createManagement(fake);
	await service.initialize();
	await waitFor(() => service.active?.session.agentTree.get() !== undefined);
	const subscriptions = fake.subscribeCount;
	const current = fake.sessions[0]!;
	fake.sessions[0] = { ...current, threads: [...current.threads, { ...current.threads[0]!, threadId: 'thread-2' }] };

	fake.emit({ method: 'session/changed', params: { sessionId: 'session-1', agentTreeChanged: false } });
	await waitFor(() => fake.subscribeCount === subscriptions + 1 && service.sessions[0]?.chats.get().length === 2);

	assert.equal(fake.listCount, 0);
});

test('the backend marks Agent tree changes for the opened Session', async () => {
	const fake = sessionHost([session('session-1', 'thread-1')]);
	using service = createManagement(fake);
	await service.initialize();
	const subscriptions = fake.subscribeCount;

	fake.emit({ method: 'session/changed', params: { sessionId: 'session-1', agentTreeChanged: true } });
	await waitFor(() => fake.subscribeCount === subscriptions + 1);

	assert.equal(service.sessions[0]?.sessionId, 'session-1');
	assert.equal(service.sessions[0]?.chats.get()[0]?.threadId, 'thread-1');
});

test('a catalog-only archive refreshes membership without dropping the other agent', async () => {
	const main = session('session-1', 'thread-1');
	const tree = { ...agentNode(), children: [{ ...agentNode(), threadId: 'thread-2' }] };
	const fake = sessionHost([{ ...main, threads: [...main.threads, ...session('session-1', 'thread-2').threads] }], tree);
	using service = createManagement(fake);
	await service.initialize();
	const owner = service.getSession('session-1')!;
	await waitFor(() => owner.agentTree.get()?.[0]?.children[0]?.membershipStatus === 'active');
	const current = fake.sessions[0]!;
	fake.sessions[0] = { ...current, threads: current.threads.map(thread => thread.threadId === 'thread-2' ? { ...thread, status: 'archived' } : thread) };
	fake.emit({ method: 'session/changed', params: { sessionId: 'session-1', agentTreeChanged: false } });
	await waitFor(() => owner.agentTree.get()?.[0]?.children[0]?.membershipStatus === 'archived');
	assert.equal(owner.getChat('thread-2')?.isArchived.get(), true);
	assert.equal(owner.agentTree.get()?.[0]?.membershipStatus, 'active');
	assert.equal(service.active?.threadId, 'thread-1');
});

test('archiveChat distinguishes the native main chat from a secondary root and rejects stale identities', async () => {
	const root = session('first', 'first');
	const tree = { ...agentNode(), threadId: 'first', children: [{ ...agentNode(), threadId: 'parallel' }] };
	const fake = sessionHost([{ ...root, threads: [...session('first', 'parallel').threads, ...root.threads] }, session('other', 'sibling')], tree);
	using service = createManagement(fake);
	await service.initialize();
	await assert.rejects(service.archiveChat('first', 'sibling'));
	await service.archiveChat('first', 'parallel');
	assert.equal(fake.archiveRequests.length, 0);
	assert.equal(fake.archiveThreadRequests.length, 1);
	assert.equal(fake.archiveThreadRequests[0]?.threadId, 'parallel');
	const owner = service.getSession('first')!;
	assert.equal(owner.getChat('parallel')?.isArchived.get(), true);
	assert.equal(owner.getChat('first')?.isArchived.get(), false);
	assert.equal(owner.isArchived.get(), false);
	assert.equal(owner.agentTree.get()?.[0]?.membershipStatus, 'active');
	assert.equal(owner.agentTree.get()?.[0]?.children[0]?.membershipStatus, 'archived');
	await assert.rejects(service.interruptThread('first', 'parallel'), /not available/);
	assert.deepEqual(fake.interruptRequests, []);
	await assert.rejects(service.archiveChat('first', 'parallel'));
	await service.archiveChat('first', 'first');
	assert.equal(fake.archiveRequests[0]?.sessionId, 'first');
	assert.equal(owner.isArchived.get(), true);
	assert.equal(service.getSession('other')?.isArchived.get(), false);
});

test('archive sends only the Session grouping identity', async () => {
	const fake = sessionHost([session('session-1', 'thread-1'), session('session-2', 'thread-2')]);
	using service = createManagement(fake);
	await service.initialize();

	await service.archiveSession('session-1');

	assert.deepEqual(fake.archiveRequests, [{ commandId: fake.archiveRequests[0]?.commandId, sessionId: 'session-1' }]);
	assert.equal(service.sessions.find(candidate => candidate.sessionId === 'session-1')?.isArchived.get(), true);
	assert.equal(service.active?.session.sessionId, 'session-2');
});

test('a pending archive can hide a row and rolls back without changing durable status', async () => {
	const fake = sessionHost([session('first', 'first-root'), session('second', 'second-root')]);
	using service = createManagement(fake);
	await service.initialize();
	const originalArchive = fake.host.session.archive;
	const response = new DeferredPromise<Awaited<ReturnType<typeof originalArchive>>>();
	fake.host.session.archive = () => response.p;

	const archiving = service.archiveSession('first');
	assert.equal(archiving, service.archiveSession('first'));
	assert.deepEqual([...service.pendingArchives.get()], ['first']);
	assert.equal(service.active?.session.sessionId, 'first');
	assert.equal(service.sessions.find(item => item.sessionId === 'first')?.isArchived.get(), false);
	const failed = assert.rejects(archiving, /Archive rejected/u);
	await response.error(new Error('Archive rejected'));
	await failed;
	assert.equal(service.pendingArchives.get().size, 0);
	assert.equal(service.sessions.find(item => item.sessionId === 'first')?.isArchived.get(), false);

	fake.host.session.archive = originalArchive;
	await service.archiveSession('first');
	assert.equal(service.pendingArchives.get().size, 0);
	assert.equal(service.sessions.find(item => item.sessionId === 'first')?.isArchived.get(), true);
});

test('restoring a Session preserves the foreground draft and only restores the canonical root', async () => {
	const first = session('first', 'root');
	const fake = sessionHost([{ ...first, threads: [...first.threads, { ...first.threads[0]!, threadId: 'child', parentThreadId: 'root' }] }, session('second', 'second-root')]);
	using service = createManagement(fake);
	await service.initialize();
	await service.archiveSession('first');
	const draft = service.createNewSession('Keep this draft').composer!;
	service.selectUntitledSession(draft.untitledSessionId);
	const active = service.active;
	await service.unarchiveSession('first');
	assert.deepEqual(fake.restoreRequests, [{ commandId: fake.restoreRequests[0]!.commandId, sessionId: 'first' }]);
	const restored = service.sessions.find(session => session.sessionId === 'first')!;
	assert.deepEqual({ status: (restored.isArchived.get() ? 'archived' : 'active'), threads: restored.chats.get().map(chat => [chat.threadId, (chat.isArchived.get() ? 'archived' : 'active')]), active: service.active, draft: service.activeUntitledSession }, { status: 'active', threads: [['root', 'active'], ['child', 'archived']], active, draft });
});

test('a failed Session restore retains its archived catalog entry and can retry', async () => {
	const fake = sessionHost([session('first', 'root')]);
	using service = createManagement(fake);
	await service.initialize();
	await service.archiveSession('first');
	const restore = fake.host.session.restore;
	fake.host.session.restore = async () => { throw new Error('Synthetic restore failure'); };
	await assert.rejects(service.unarchiveSession('first'), /Synthetic restore failure/u);
	assert.equal(service.sessions[0]?.isArchived.get(), true);
	fake.host.session.restore = restore;
	await service.unarchiveSession('first');
	assert.equal(service.sessions[0]?.isArchived.get(), false);
});

test('a delayed archive read cannot replace a restored Session', async () => {
	const fake = sessionHost([session('current', 'current'), session('archived', 'archived')]);
	using service = createManagement(fake);
	await service.initialize();
	await service.archiveSession('archived');
	const read = fake.host.session.readCatalog;
	const reading = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	fake.host.session.readCatalog = async params => {
		const result = await read(params);
		if (!reading.isSettled) {
			await reading.complete();
			await release.p;
		}
		return result;
	};
	fake.emit({ method: 'session/changed', params: { sessionId: 'archived', agentTreeChanged: false } });
	await reading.p;
	await service.unarchiveSession('archived');
	const observed: string[] = [];
	using listener = service.onDidChange(() => {
		const updated = service.sessions.find(session => session.sessionId === 'archived');
		if (updated) observed.push((updated.isArchived.get() ? 'archived' : 'active'));
	});
	fake.sessions[1] = { ...fake.sessions[1]!, title: 'Newer restored title' };
	await release.complete();
	await waitFor(() => service.sessions.some(session => session.title.get() === 'Newer restored title'));
	assert.deepEqual(observed, ['active']);
});

for (const disposed of [false, true]) {
	test(`a late Session restore cannot publish after ${disposed ? 'disposal' : 'connection loss'}`, async () => {
		const initial = { ...session('first', 'root'), status: 'archived' as const };
		const fake = sessionHost([initial]);
		using provider = createProvider(fake);
		const listed = (await provider.list())[0]!;
		const pending = new DeferredPromise<Awaited<ReturnType<IAgentSessionService['restore']>>>();
		fake.host.session.restore = () => pending.p;
		const restoring = provider.unarchiveSession(listed);
		const rejected = assert.rejects(restoring, isCancellationError);
		if (disposed) provider.dispose(); else fake.setConnectionState('crashed');
		await pending.complete({ session: { ...initial, status: 'active' }, agentTree: { roots: [] } });
		await rejected;
	});
}

test('interrupt reads the current Thread sequence before sending the command', async () => {
	const tree = agentNode();
	const fake = sessionHost([session('session-1', 'thread-1')], tree);
	using service = createManagement(fake);
	await service.initialize();

	await service.interruptThread('session-1', 'thread-1');

	assert.deepEqual(fake.interruptRequests.map(({ sessionId, threadId, turnId, expectedSequence }) => ({ sessionId, threadId, turnId, expectedSequence })), [{
		sessionId: 'session-1',
		threadId: 'thread-1',
		turnId: 'turn-1',
		expectedSequence: 7,
	}]);
});

function session(sessionId: string, threadId: string): SessionDto {
	return {
		sessionId, access: 'workspace',
		title: `Session ${sessionId}`,
		status: 'active',
		manager: { status: 'idle', statusChangedAtUnixMs: 0 },
		threads: [{
			threadId,
			title: `Thread ${threadId}`,
			createdAtUnixMs: 0,
			completedTurnDurationMs: 0,
			usage: emptyUsage(),
			status: 'active',
		}],
	};
}

function emptyUsage(): ModelUsageSummary {
	const total = { reported: 0, complete: true };
	return {
		modelInvocations: 0,
		inputTokens: total,
		outputTokens: total,
		cachedInputTokens: total,
		cacheWriteInputTokens: total,
		reasoningTokens: total
	};
}

function agentNode(): AgentTreeNodeProjection {
	const total = { reported: 0, complete: true };
	return {
		threadId: 'thread-1',
		threadSequence: 7,
		title: 'Main',
		executionStatus: 'running',
		currentTurnId: 'turn-1',
		usage: {
			modelInvocations: 0,
			inputTokens: total,
			outputTokens: total,
			cachedInputTokens: total,
			cacheWriteInputTokens: total,
			reasoningTokens: total,
		},
		children: [],
	};
}

function sessionHost(initial: SessionDto[], tree?: AgentTreeNodeProjection, workspace: () => SessionWorkspaceSelection = () => ({ type: 'current' })) {
	const connectionListeners = new Set<(state: AppServerConnectionState) => void>();
	let connectionState: AppServerConnectionState = 'ready';
	let connectionGeneration = 1;
	let catalogSubscribed = false;
	const appServer: IAppServerApi = {
		_serviceBrand: undefined,
		isAvailable: true,
		get connectionGeneration() { return connectionGeneration; },
		getConnectionState: async () => connectionState,
		getSlashCommands: async () => [],
		onConnectionState: listener => { connectionListeners.add(listener); return { dispose: () => { connectionListeners.delete(listener); } }; },
	};
	const listeners = new Set<(event: ServerNotification) => void>();
	const sessionEvents = createAppServerAgentSessionService({
		onNotification(listener: (event: ServerNotification) => void) {
			listeners.add(listener);
			return toDisposable(() => { listeners.delete(listener); });
		},
	} as AppServerProtocolClient);
	const sessions = [...initial];
	const agentTree = { roots: tree ? [tree] : [] };
	const archiveRequests: Parameters<IAgentSessionService['archive']>[0][] = [];
	const archiveThreadRequests: Parameters<IAgentSessionService['archiveThread']>[0][] = [];
	const restoreRequests: Parameters<IAgentSessionService['restore']>[0][] = [];
	const interruptRequests: Parameters<IAgentTurnService['interrupt']>[0][] = [];
	let subscribeCount = 0;
	let catalogSubscriptionCount = 0;
	let listCount = 0;
	let readCatalogCount = 0;
	const api: IAgentSessionService = {
		_serviceBrand: undefined,
		onDidChangeSession: sessionEvents.onDidChangeSession,
		onDidDeleteSession: sessionEvents.onDidDeleteSession,
		async collectDebugLogs() { throw new Error('Session management does not collect debug logs'); },
		async rename({ sessionId, title }) { const index = sessions.findIndex(candidate => candidate.sessionId === sessionId); sessions[index] = { ...sessions[index]!, title }; return { session: sessions[index]!, agentTree }; },
		async delete({ sessionId }) { const index = sessions.findIndex(candidate => candidate.sessionId === sessionId); if (index >= 0) sessions.splice(index, 1); },
		async create() { throw new Error('Not used'); },
		async listAgents() { return { agents: [] }; },
		async readUsageBySession() { throw new Error('Session management does not read usage labels'); },
		async clearProfileUsage() { throw new Error('Session management does not clear usage'); },
		async readDailyUsage() { throw new Error('Session management does not read usage'); },
		async readRoleCatalog() { throw new Error('Session management does not inspect Agent definitions'); },
		async read({ sessionId }) { return { session: sessions.find(candidate => candidate.sessionId === sessionId)!, agentTree }; },
		async readCatalog({ sessionId }) { readCatalogCount += 1; return { session: sessions.find(candidate => candidate.sessionId === sessionId) ?? null }; },
		async list() { listCount += 1; return { sessions }; },
		async subscribeCatalog() { catalogSubscriptionCount += 1; catalogSubscribed = true; return { sessions }; },
		async unsubscribeCatalog() { catalogSubscribed = false; },
		async subscribe({ sessionId }) {
			subscribeCount += 1;
			const value = sessions.find(candidate => candidate.sessionId === sessionId)!;
			return {
				session: value,
				threadSnapshots: value.threads.map(thread => threadProjection(sessionId, thread.threadId)),
				agentTree,
			};
		},
		async unsubscribe() { },
		async createThread() { throw new Error('Not used'); },
		async archiveThread(params) {
			archiveThreadRequests.push(params);
			const index = sessions.findIndex(candidate => candidate.sessionId === params.sessionId);
			const current = sessions[index]!;
			sessions[index] = { ...current, threads: current.threads.map(thread => thread.threadId === params.threadId ? { ...thread, status: 'archived' } : thread) };
			return { session: sessions[index]!, agentTree };
		},
		async archive(params) {
			archiveRequests.push(params);
			const index = sessions.findIndex(candidate => candidate.sessionId === params.sessionId);
			sessions[index] = { ...sessions[index]!, status: 'archived', threads: sessions[index]!.threads.map(thread => ({ ...thread, status: 'archived' })) };
			return { session: sessions[index]!, agentTree };
		},
		async stop() { throw new Error('Not used'); },
		async restore(params) {
			restoreRequests.push(params);
			const index = sessions.findIndex(candidate => candidate.sessionId === params.sessionId);
			const previous = sessions[index]!;
			sessions[index] = { ...previous, status: 'active', threads: previous.threads.map((thread, i) => ({ ...thread, status: i === 0 ? 'active' : 'archived' })) };
			return { session: sessions[index]!, agentTree };
		},
	};
	const turn: IAgentTurnService = {
		_serviceBrand: undefined,
		onDidChangeQueue: Event.None,
		enqueue: async () => { throw new Error('Queue is unavailable in this fixture'); },
		listQueued: async () => ({ messages: [] }),
		editQueued: async () => { throw new Error('Not used'); },
		cancelQueued: async () => { throw new Error('Not used'); },
		async consultAdvisor() { throw new Error('Not used'); },
		async start() { throw new Error('Not used'); },
		askInline: async () => { throw new Error('Unexpected inline question in this fixture'); },
		async startReview() { throw new Error('Not used'); },
		async compact() { throw new Error('Not used'); },
		async steer() { throw new Error('Not used'); },
		async interrupt(params) {
			interruptRequests.push(params);
			return { threadId: params.threadId, sequence: params.expectedSequence + 1, turnId: params.turnId };
		},
		async resolveInteraction() { throw new Error('Not used'); },
	};
	return {
		appServer,
		connectionListeners,
		get catalogSubscribed() { return catalogSubscribed; },
		get notificationListenerCount() { return listeners.size; },
		setConnectionState(state: AppServerConnectionState): void {
			connectionState = state;
			if (state === 'ready') { connectionGeneration++; }
			if (state !== 'ready') catalogSubscribed = false;
			for (const listener of connectionListeners) listener(state);
		},
		host: { session: api, model: { ...createDisconnectedRendererApi().model, readModel: async (): Promise<ModelRef | null> => null }, turn, workspace, selectWorkspace: async (_folders: readonly { readonly label: string; readonly target: SessionExecutionTarget; }[]): Promise<SessionExecutionTarget | undefined> => undefined },
		sessions,
		archiveRequests,
		archiveThreadRequests,
		restoreRequests,
		interruptRequests,
		get subscribeCount() { return subscribeCount; },
		get catalogSubscriptionCount() { return catalogSubscriptionCount; },
		get listCount() { return listCount; },
		get readCatalogCount() { return readCatalogCount; },
		emit(event: ServerNotification) { for (const listener of listeners) listener(event); },
	};
}

function threadProjection(sessionId: string, threadId: string): ThreadSubscription {
	return {
		thread: {
			advisor: { type: 'default' },
			agentId: 'agent-1',
			origin: { type: 'root' },
			sessionId,
			threadId,
			title: `Thread ${threadId}`,
			status: 'active',
			sequence: 1,
			usage: {
				modelInvocations: 0,
				inputTokens: { reported: 0, complete: true },
				outputTokens: { reported: 0, complete: true },
				cachedInputTokens: { reported: 0, complete: true },
				cacheWriteInputTokens: { reported: 0, complete: true },
				reasoningTokens: { reported: 0, complete: true },
			},
			turns: [],
		},
		transcript: { sessionId, threadId, durableSequence: 1, revision: 0, entries: [] },
		updates: [],
	};
}

async function waitFor(predicate: () => boolean): Promise<void> {
	for (let index = 0; index < 50; index += 1) {
		if (predicate()) return;
		await new Promise(resolve => setTimeout(resolve, 0));
	}
	throw new Error('Condition was not met');
}

test('concurrent catalog discovery acquires a single connection subscription', async () => {
	const fake = sessionHost([]);
	let release!: (value: { sessions: SessionDto[]; }) => void;
	let acquisitions = 0;
	fake.host.session.subscribeCatalog = () => { acquisitions++; return new Promise(resolve => { release = resolve; }); };
	using provider = createProvider(fake);
	const first = provider.list();
	const second = provider.list();
	assert.equal(first, second);
	release({ sessions: [] });
	assert.deepEqual(await first, []);
	await second;
	assert.equal(acquisitions, 1);
});

test('pending detail acquisition is cancelled and released before its replacement starts', async () => {
	const fake = sessionHost([session('first', 'root')]);
	const snapshot = await fake.host.session.subscribe({ sessionId: 'first' });
	let release!: (value: typeof snapshot) => void;
	const operations: string[] = [];
	let acquisitions = 0;
	fake.host.session.subscribe = async () => {
		operations.push(`subscribe-${++acquisitions}`);
		return acquisitions === 1 ? new Promise(resolve => { release = resolve; }) : snapshot;
	};
	fake.host.session.unsubscribe = async () => { operations.push('unsubscribe'); };
	using provider = createProvider(fake);
	const listed = (await provider.list())[0]!;
	const old = provider.subscribe(listed);
	assert.equal(provider.subscribe(listed), old);
	const rejected = assert.rejects(old, isCancellationError);
	const releasing = provider.unsubscribe('first');
	const replacement = provider.subscribe(listed);
	assert.deepEqual(operations, ['subscribe-1']);
	release(snapshot);
	await rejected;
	await releasing;
	await replacement;
	assert.deepEqual(operations, ['subscribe-1', 'unsubscribe', 'subscribe-2']);
	await provider.unsubscribe('first');
	assert.deepEqual(operations, ['subscribe-1', 'unsubscribe', 'subscribe-2', 'unsubscribe']);
});

test('a repeated release cancels its queued replacement and leaves no detail lease', async () => {
	const fake = sessionHost([session('first', 'root')]);
	const snapshot = await fake.host.session.subscribe({ sessionId: 'first' });
	let completeFirst!: (value: typeof snapshot) => void;
	let acquisitions = 0;
	let lease = false;
	const operations: string[] = [];
	fake.host.session.subscribe = async () => {
		operations.push(`subscribe-${++acquisitions}`);
		lease = true;
		return acquisitions === 1 ? new Promise(resolve => { completeFirst = resolve; }) : snapshot;
	};
	fake.host.session.unsubscribe = async () => { operations.push('unsubscribe'); lease = false; };
	using provider = createProvider(fake);
	const listed = (await provider.list())[0]!;
	const outcome = (pending: Promise<unknown>): Promise<string> => pending.then(() => 'fulfilled', error => {
		assert.ok(isCancellationError(error));
		return 'cancelled';
	});
	const first = outcome(provider.subscribe(listed));
	const releasing = provider.unsubscribe('first');
	const replacement = outcome(provider.subscribe(listed));
	const releasingAgain = provider.unsubscribe('first');
	assert.equal(releasingAgain, releasing);

	completeFirst(snapshot);
	await Promise.all([releasing, releasingAgain]);
	assert.deepEqual({ first: await first, replacement: await replacement, operations: [...operations], lease }, {
		first: 'cancelled', replacement: 'cancelled', operations: ['subscribe-1', 'unsubscribe'], lease: false,
	});
	await provider.unsubscribe('first');
	assert.deepEqual(operations, ['subscribe-1', 'unsubscribe']);

	// A later deliberate open still acquires its own lease after both cancellations settle.
	await provider.subscribe(listed);
	assert.equal(lease, true);
	await provider.unsubscribe('first');
	assert.deepEqual({ operations, lease }, { operations: ['subscribe-1', 'unsubscribe', 'subscribe-2', 'unsubscribe'], lease: false });
});

test('a failed post-create subscription retries the same command and uses its existing root', async () => {
	const fake = sessionHost([]);
	const commands: string[] = [];
	fake.host.session.create = async params => {
		commands.push(params.commandId);
		const created = fake.sessions[0] ?? session('durable', 'atomic-root');
		if (fake.sessions.length === 0) fake.sessions.push(created);
		return { session: created, agentTree: { roots: [] } };
	};
	const subscribe = fake.host.session.subscribe;
	let first = true;
	fake.host.session.subscribe = async params => {
		if (first) { first = false; throw new Error('Detail unavailable'); }
		return subscribe(params);
	};
	using management = createManagement(fake);
	const draft = management.createNewSession('Retry detail').composer!;
	await assert.rejects(management.materializeUntitledSession(draft.untitledSessionId), /Detail unavailable/);
	const active = await management.materializeUntitledSession(draft.untitledSessionId);
	assert.deepEqual({ commands, count: fake.sessions.length, thread: active.threadId, state: management.state }, {
		commands: [`desktop-session-${draft.untitledSessionId}`, `desktop-session-${draft.untitledSessionId}`], count: 1, thread: 'atomic-root', state: 'ready',
	});
});

for (const rootState of ['missing', 'archived'] as const) {
	test(`post-create ${rootState} root releases its detail lease before retrying the same creation`, async () => {
		const fake = sessionHost([]);
		const commands: string[] = [];
		fake.host.session.create = async params => {
			commands.push(params.commandId);
			const created = fake.sessions[0] ?? session('durable', 'atomic-root');
			if (fake.sessions.length === 0) fake.sessions.push(created);
			return { session: created, agentTree: { roots: [] } };
		};
		const subscribe = fake.host.session.subscribe;
		let first = true;
		fake.host.session.subscribe = async params => {
			const result = await subscribe(params);
			if (!first) return result;
			first = false;
			return {
				...result,
				session: { ...result.session, threads: rootState === 'missing' ? [] : result.session.threads.map(thread => ({ ...thread, status: 'archived' as const })) },
			};
		};
		const released: string[] = [];
		fake.host.session.unsubscribe = async params => { released.push(params.sessionId); };
		using provider = createProvider(fake);
		await assert.rejects(provider.create('New', { type: 'current' }, undefined, 'creation'), /missing|new session has no active chat/i);
		assert.deepEqual(released, ['durable']);
		await provider.unsubscribe('durable');
		assert.deepEqual(released, ['durable'], 'the failed creation must relinquish its lease');
		const retried = await provider.create('New', { type: 'current' }, undefined, 'creation');
		assert.deepEqual({ commands, sessions: fake.sessions.length, thread: retried.threadId }, {
			commands: ['desktop-session-creation', 'desktop-session-creation'], sessions: 1, thread: 'atomic-root',
		});
		await provider.unsubscribe('durable');
		assert.deepEqual(released, ['durable', 'durable']);
	});
}

test('a Session creation response from a replaced connection cannot acquire details on the new connection', async () => {
	const fake = sessionHost([]);
	let release!: (value: Awaited<ReturnType<IAgentSessionService['create']>>) => void;
	fake.host.session.create = () => new Promise(resolve => { release = resolve; });
	using provider = createProvider(fake);
	await provider.list();
	const creating = provider.create('Closing connection', { type: 'current' });
	const rejected = assert.rejects(creating, isCancellationError);
	fake.setConnectionState('crashed');
	fake.setConnectionState('ready');
	release({ session: session('late', 'late-root'), agentTree: { roots: [] } });
	await rejected;
	assert.equal(fake.subscribeCount, 0);
});

test('a reconnect while reading an interrupt target prevents sending its old sequence', async () => {
	const fake = sessionHost([session('session-1', 'thread-1')], agentNode());
	let release!: (value: Awaited<ReturnType<IAgentSessionService['read']>>) => void;
	fake.host.session.read = () => new Promise(resolve => { release = resolve; });
	using provider = createProvider(fake);
	const listed = (await provider.list())[0]!;
	const interrupting = provider.interrupt(listed, 'thread-1');
	const rejected = assert.rejects(interrupting, isCancellationError);
	fake.setConnectionState('crashed');
	fake.setConnectionState('ready');
	release({ session: fake.sessions[0]!, agentTree: { roots: [agentNode()] } });
	await rejected;
	assert.deepEqual(fake.interruptRequests, []);
});

test('disposing during atomic Session creation releases its implicit subscription on the same connection', async () => {
	const fake = sessionHost([]);
	let release!: (value: Awaited<ReturnType<IAgentSessionService['create']>>) => void;
	fake.host.session.create = () => new Promise(resolve => { release = resolve; });
	const releases: string[] = [];
	fake.host.session.unsubscribe = async params => { releases.push(params.sessionId); };
	const provider = createProvider(fake);
	await provider.list();
	const creating = provider.create('Closing', { type: 'current' });
	const rejected = assert.rejects(creating, isCancellationError);
	provider.dispose();
	release({ session: session('created', 'root'), agentTree: { roots: [] } });
	await rejected;
	assert.deepEqual({ releases, details: fake.subscribeCount }, { releases: ['created'], details: 0 });
});


test('a catalog response resolved before disconnect cannot publish after disconnect without a new generation', async () => {
	const fake = sessionHost([session('first', 'root')]);
	using provider = createProvider(fake);
	await provider.list();
	const generation = fake.appServer.connectionGeneration;
	let release!: (value: { sessions: SessionDto[]; }) => void;
	fake.host.session.list = () => new Promise(resolve => { release = resolve; });
	const loading = provider.list();
	const rejected = assert.rejects(loading, isCancellationError);
	release({ sessions: [session('late', 'late-root')] });
	fake.setConnectionState('crashed');
	await rejected;
	assert.equal(fake.appServer.connectionGeneration, generation);
});

test('a resolved interrupt target is discarded when close precedes the consumer continuation', async () => {
	const fake = sessionHost([session('session-1', 'thread-1')], agentNode());
	using provider = createProvider(fake);
	const listed = (await provider.list())[0]!;
	let release!: (value: Awaited<ReturnType<IAgentSessionService['read']>>) => void;
	fake.host.session.read = () => new Promise(resolve => { release = resolve; });
	const interrupting = provider.interrupt(listed, 'thread-1');
	const rejected = assert.rejects(interrupting, isCancellationError);
	release({ session: fake.sessions[0]!, agentTree: { roots: [agentNode()] } });
	fake.setConnectionState('crashed');
	await rejected;
	assert.deepEqual(fake.interruptRequests, []);
});


test('closing while an archive releases its lease prevents publishing the old connection snapshot', async () => {
	const fake = sessionHost([session('first', 'root')]);
	using provider = createProvider(fake);
	const listed = (await provider.list())[0]!;
	const detailed = await provider.subscribe(listed);
	let release!: () => void;
	fake.host.session.unsubscribe = () => new Promise(resolve => { release = resolve; });
	const archiving = provider.archiveSession(detailed);
	const rejected = assert.rejects(archiving, isCancellationError);
	await waitFor(() => release !== undefined);
	fake.setConnectionState('crashed');
	release();
	await rejected;
});


test('closing while an archived subscription releases its lease prevents publishing its snapshot', async () => {
	const fake = sessionHost([session('first', 'root')]);
	using provider = createProvider(fake);
	const listed = (await provider.list())[0]!;
	fake.sessions[0] = { ...fake.sessions[0]!, status: 'archived' };
	let release!: () => void;
	fake.host.session.unsubscribe = () => new Promise(resolve => { release = resolve; });
	const opening = provider.subscribe(listed);
	const rejected = assert.rejects(opening, isCancellationError);
	await waitFor(() => release !== undefined);
	const generation = fake.appServer.connectionGeneration;
	fake.setConnectionState('crashed');
	release();
	await rejected;
	assert.equal(fake.appServer.connectionGeneration, generation);
});

test('creation failure uses the real Chinese catalog and releases its implicit subscription', async () => {
	const { productLanguagePackCatalogs } = await import('../../../../../workbench/services/localization/common/localizationCatalogs.js');
	const { formatNlsMessage, setNlsResolver, resetNlsResolver } = await import('../../../../../nls.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	assert.equal(chinese.bundles.ash['sessions.create.noActiveChat'], '新会话中没有活动聊天。');
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		const fake = sessionHost([]);
		fake.host.session.create = async () => ({ session: { ...session('broken', 'unused'), threads: [] }, agentTree: { roots: [] } });
		const released: string[] = [];
		fake.host.session.unsubscribe = async params => { released.push(params.sessionId); };
		using provider = createProvider(fake);
		await provider.list();
		await assert.rejects(provider.create('Missing root', { type: 'current' }), { message: '新会话中没有活动聊天。' });
		assert.deepEqual(released, ['broken']);
	} finally { resetNlsResolver(); }
});


test('directory readiness waits for authoritative snapshots without navigating and can be cancelled', async () => {
	const fake = sessionHost([session('first', 'first-thread')]);
	const snapshot = await fake.host.session.subscribe({ sessionId: 'first' });
	let complete!: (value: typeof snapshot) => void;
	fake.host.session.subscribe = () => new Promise(resolve => { complete = resolve; });
	using provider = createProvider(fake);
	using management = new SessionsManagementService(provider);
	await management.initialize();
	const before = management.active?.threadId;
	const controller = new AbortController();
	const waiting = management.whenDirectoriesReady(controller.signal);
	controller.abort();
	await assert.rejects(waiting, isCancellationError);
	complete(snapshot);
	await management.whenDirectoriesReady();
	assert.equal(management.active?.threadId, before);
	assert.notEqual(management.sessions[0]!.chats.get()[0]!.workspace.get(), undefined);
});

test('directory readiness subscribes only to requested sessions when scoped', async () => {
	const fake = sessionHost([session('first', 'first-thread'), session('second', 'second-thread'), session('third', 'third-thread')]);
	using provider = createProvider(fake);
	using management = new SessionsManagementService(provider);
	await management.initialize();
	await management.whenDirectoriesReady(undefined, ['second']);
	assert.equal(management.active?.threadId, 'first-thread');
	assert.equal(fake.subscribeCount, 2);
	assert.notEqual(management.sessions[1]!.chats.get()[0]!.workspace.get(), undefined);
	assert.equal(management.sessions[2]!.agentTree.get(), undefined);
});

test('directory readiness fails on subscription errors and rejects after disposal', async () => {
	const fake = sessionHost([session('first', 'first-thread')]);
	fake.host.session.subscribe = async () => { throw new Error('directory detail unavailable'); };
	using provider = createProvider(fake);
	const management = new SessionsManagementService(provider);
	await management.initialize();
	await assert.rejects(management.whenDirectoriesReady(), /directory detail unavailable/);
	management.dispose();
	await assert.rejects(management.whenDirectoriesReady(), isCancellationError);
});

test('new chat uses session/createThread and preserves the existing root', async () => {
	const fake = sessionHost([session('parent', 'root')]);
	fake.host.session.createThread = async params => {
		assert.equal(params.sessionId, 'parent');
		const peer = session('parent', 'peer').threads[0]!;
		const updated = { ...fake.sessions[0]!, threads: [...fake.sessions[0]!.threads, peer] };
		fake.sessions[0] = updated;
		return { session: updated, threadId: peer.threadId };
	};
	using management = createManagement(fake);
	await management.initialize();
	const owner = management.getSession('parent')!;
	const root = owner.mainChat.get();
	const peer = await management.createNewChatInSession(owner, 'Independent');
	assert.equal(owner.mainChat.get(), root);
	assert.equal(peer.threadId, 'peer');
	assert.equal(management.getSessionForChatResource(peer.resource)?.session, owner);
	assert.equal(management.sessions.length, 1);
});
