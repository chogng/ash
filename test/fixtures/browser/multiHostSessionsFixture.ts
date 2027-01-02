import { copyChat, createSession, copySession } from '../../../src/ash/workbench/contrib/sessions/common/sessionModel.js';
import { SessionsProvider } from '../../../src/ash/workbench/contrib/sessions/common/providerSessionCatalog.js';
import { ICommandService } from '../../../src/ash/platform/commands/common/commands.js';
import { IFileService } from '../../../src/ash/platform/files/common/files.js';
import { TextModel } from '../../../src/ash/editor/common/model/textModel.js';
import { ITextModelService } from '../../../src/ash/editor/common/services/resolverService.js';
import { IEditorPart } from '../../../src/ash/workbench/browser/parts/editor/editorPart.js';
import type { AgentInteractionOffer, AgentSessionChange } from '../../../src/ash/platform/agentHost/common/agent.js';
import { IAgentConnection } from '../../../src/ash/platform/agentHost/common/agentService.js';
import { Emitter, Event } from '../../../src/ash/base/common/event.js';
import { DeferredPromise } from '../../../src/ash/base/common/async.js';
import { DisposableStore, toDisposable } from '../../../src/ash/base/common/lifecycle.js';
import { URI } from '../../../src/ash/base/common/uri.js';
import { type BrandedService, createServiceIdentifier } from '../../../src/ash/platform/instantiation/common/instantiation.js';
import { IAgentExecutionSettingsService } from '../../../src/ash/platform/agentHost/common/agentExecutionSettingsService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../src/ash/platform/storage/common/storage.js';
import { registerWorkbenchServiceContribution } from '../../../src/ash/workbench/test/browser/workbenchServiceContributions.js';
import { observableValue } from '../../../src/ash/base/common/observable.js';
import { AgentHostAutomationStore } from '../../../src/ash/workbench/contrib/sessions/providers/agentHost/browser/agentHostAutomationStore.js';
import { createDisconnectedRendererApi } from '../../../src/ash/workbench/browser/rendererApi.js';
import { IChatService, type IChatRequestSubmittedEvent, type ChatAgent, type ThreadRead, type Thread, type StartTurnOptions, type ModelCatalogEntry } from '../../../src/ash/workbench/services/chat/common/chatService.js';
import { ILanguageModelsService } from '../../../src/ash/workbench/contrib/chat/common/languageModels.js';
import { IPromptsService, type IAgentSkill } from '../../../src/ash/workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { ISessionGroupsService } from '../../../src/ash/workbench/contrib/sessions/browser/sessionGroupsService.js';
import { ISessionsListModelService } from '../../../src/ash/workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionComparisonService } from '../../../src/ash/workbench/contrib/sessions/common/sessionComparison.js';
import { ISessionsProvidersService } from '../../../src/ash/workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsManagementService } from '../../../src/ash/workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../src/ash/workbench/contrib/sessions/browser/sessionsService.js';
import { IUserDataProfileService } from '../../../src/ash/workbench/services/userDataProfile/common/userDataProfile.js';
import type { ISessionsProvider } from '../../../src/ash/workbench/contrib/sessions/common/sessionsProvider.js';
import { sessionIdentity, threadIdentity, type AgentTreeNode, type ISession, type ISessionGitBranch, type SessionGitBranch } from '../../../src/ash/workbench/services/sessions/common/session.js';
import type { SessionWorkspaceSelection } from '../../../src/ash/workbench/services/sessions/common/workspaceSelection.js';
import { saveSessionGridState } from '../../../src/ash/workbench/services/sessions/browser/sessionGridState.js';
import { referenceForSelection } from '../../../src/ash/workbench/services/sessions/browser/visibleSessions.js';
import { IOpenerService } from '../../../src/ash/platform/opener/common/opener.js';
import { buildOpenSessionLinkUri } from '../../../src/ash/platform/agentHost/common/openSessionLink.js';
import { sessionProviderAuthority } from '../../../src/ash/workbench/contrib/sessions/common/sessionIdentity.js';
import type { InstantiationService } from '../../../src/ash/platform/instantiation/common/instantiationService.js';

const builtInBotRoles = ['code-review', 'advisor', 'issue'].map(name => ({
	name, description: name, source: { type: 'builtIn' as const }, launch: 'any' as const,
	callers: [], delegates: null, contentDigest: name, model: null,
	tools: null, disallowedTools: [], requiredTools: [],
	delegationTools: null, disallowedDelegationTools: [], requiredDelegationTools: [],
	skills: null, requiredSkills: [], instructions: [], prompt: '',
}));
const replacementAgent = { name: 'Agent B', sourceId: 'fixture', description: 'An alternative Agent' };
type Submission = { host: string; } & Pick<StartTurnOptions, 'text' | 'model' | 'skills' | 'contexts'>;

/** Exercises the complete browser Workbench bootstrap with domain-owned fake hosts. */
export function installMultiHostSessionsFixture(): {
	open(host: string, sideBySide?: boolean): Promise<void>;
	openLink(host: string, sideBySide?: boolean, threadId?: string): Promise<boolean>;
	disconnect(host: string): void;
	activeProvider(): string | undefined;
	showComparisonGroup(): Promise<void>;
	newChatInSession(): Promise<void>;
	openSideChat(): Promise<void>;
	saveLegacyNestedDraft(): Promise<void>;
	showAttentionDraft(): void;
	sortChats(direction: 'ascending' | 'descending'): void;
	pauseNextRename(): void;
	rejectPausedRename(): void;
	pauseNextArchive(): { resume(): void; };
	pauseNextUserSettingsRead(): { readonly paused: boolean; resume(): void; };
	pauseHistory(): void;
	resumeHistory(): void;
	readonly reviewReads: string[];
	pauseReview(): void;
	resumeReview(): void;
	changeRevision(): void;
	openSlowEditor(): { resume(): Promise<void>; };
	stopForMemory(host: string): void;
	calls: { host: string; method: string; sessionId: string; threadId: string; }[];
	submissions: Submission[];
} {
	const reviewReads: string[] = [];
	let reviewGate: DeferredPromise<void> | undefined;
	let historyGate: DeferredPromise<void> | undefined;
	let revision = 1;
	const calls: { host: string; method: string; sessionId: string; threadId: string; }[] = [];
	const submissions: Submission[] = [];
	let pausedRename: DeferredPromise<void> | undefined;
	let pausedArchive: DeferredPromise<void> | undefined;
	const memoryEvents = new Map<string, () => void>();
	let services: InstantiationService;
	const registrations = new Map<string, { dispose(): void; }>();
	const params = new URL(location.href).searchParams;
	const sideThreads = params.has('sideThreads');
	const nestedDraft = params.has('nestedDraft');
	const projectPicker = params.has('projectPicker');
	const sideChatHostSwitch = params.has('sideChatHostSwitch');
	const background = params.has('backgroundActivities');
	const comparisonPreview = params.has('comparisonPreview');
	const sessionHover = params.has('sessionHover');
	const botSessions = params.has('botSessions');
	const themeReply = params.get('themeReply');
	const discussions = params.has('discussions');
	const addressableAgents = params.has('addressableAgents');
	registerWorkbenchServiceContribution({
		service: createServiceIdentifier<BrandedService>('test.multiHostSessionsFixture'),
		dependencies: [ISessionsProvidersService, ISessionsManagementService, ISessionsService],
		install: context => {
			services = context.container;
			const registry = services.get(ISessionsProvidersService);
			for (const name of comparisonPreview ? ['Host A', 'Host B', 'Judge'] : ['Host A', 'Host B']) {
				const lifetime = context.register(new DisposableStore());
				const child = lifetime.add(services.createChild());
				const host = createDisconnectedRendererApi();
				const model: ModelCatalogEntry = { model: { provider: 'fixture', model: name }, displayName: `${name} model`, longContext: null };
				const models: readonly ModelCatalogEntry[] = sideChatHostSwitch && name === 'Host B'
					? [model, { model: { provider: 'fixture', model: 'Host B alternative' }, displayName: 'Host B alternative', longContext: null }]
					: [model];
				const skillName = name === 'Host A' ? 'host-a-skill' : 'host-b-skill';
				const skills: readonly IAgentSkill[] = sideChatHostSwitch ? [{
					id: { source: name, name: skillName }, name: skillName, description: `Skill on ${name}`,
					contentDigest: skillName, sourceKind: 'user', enabled: true, compatible: true,
					uri: URI.from({ scheme: 'internal', authority: 'skill', path: `/${skillName}/SKILL.md` }),
				}] : [];
				const usage: Thread['usage'] = { modelInvocations: 0, inputTokens: { reported: 0, complete: true }, outputTokens: { reported: 0, complete: true }, cachedInputTokens: { reported: 0, complete: true }, cacheWriteInputTokens: { reported: 0, complete: true }, reasoningTokens: { reported: 0, complete: true } };
				let createdChat: ISession | undefined;
				let addressedReply = false;
				const discussionReplies = new Map<string, Thread['turns']>();
				const discussionSessions = new Map<string, ISession>();
				let approval: AgentInteractionOffer | undefined = params.has('inlineApproval') && name === 'Host B' ? {
					sessionId: 'same', threadId: 'same', connectionGeneration: 1, turnId: 'approval-turn',
					interaction: { requestId: 'approve-b', request: { type: 'approval', request: {
						reason: 'Read the release notes', command: { program: 'cat', arguments: ['release notes.md'] },
						capabilities: [{ kind: 'fileRead', scope: 'release notes.md' }],
						allowedDecisions: ['approveOnce', 'decline', 'approveForSession'],
					} } },
				} : undefined;
				const read = (sessionId: string, threadId: string): ThreadRead => ({
					thread: { advisor: { type: 'default' }, agentId: 'agent', origin: { type: 'root' }, sessionId, threadId, title: name, status: 'active', sequence: 1, usage, turns: approval ? [{
						kind: 'coding', execution: 'agent', approvalMode: 'manual', usage, items: [], turnId: approval.turnId, status: 'waitingForApproval', pendingInteraction: { requestId: approval.interaction.requestId, kind: 'approval' },
					}] : params.has('reviewTurn') ? [{
						kind: 'coding', execution: 'agent', approvalMode: 'manual', usage, items: [], turnId: 'review-turn', status: 'completed',
					}] : discussionReplies.get(sessionId) ?? [] },
					transcript: {
						sessionId, threadId, durableSequence: 1, revision: 1,
						entries: sessionId === createdChat?.sessionId && addressedReply ? [{
							type: 'item', entryId: 'addressed-reply', turnId: 'agent-turn', transient: false,
							item: { type: 'agentMessage', itemId: 'addressed-reply', turnId: 'agent-turn', text: `${replacementAgent.name} received the message on ${name}.` },
						}] : (botSessions || themeReply) && name === 'Host A' && sessionId === 'same' ? [{
							type: 'item', entryId: 'review-reply', turnId: 'review-turn', transient: false,
							item: { type: 'agentMessage', itemId: 'reply', turnId: 'review-turn', text: themeReply ?? 'I reviewed the change.' },
						}] : [],
					},
				});
				const record = (method: string, sessionId: string, threadId: string): void => {
					const created = discussionSessions.get(sessionId)?.chats.get()[0]?.threadId === threadId || (sessionId === createdChat?.sessionId && threadId === createdChat.chats.get()[0]?.threadId);
					const original = sessionId === 'same' && (threadId === 'same' || (sideThreads || nestedDraft) && threadId === 'side');
					const historical = history.some(item => item.sessionId === sessionId && item.getChat(threadId));
					if (!created && !original && !historical) throw new Error('A qualified identity reached a host');
					calls.push({ host: name, method, sessionId, threadId });
				};
				const changedPaths = params.get('changesMenu') === 'long' ? Array.from({ length: 32 }, (_, index) => `src/file${index}.ts`)
					: params.has('changesMenu') ? ['src/main.ts', 'test/app.test.ts', 'build/task.ts', 'dist/app.js'] : [];
				const capture = {
					sessionId: 'same', threadId: 'same', repositoryId: 'repo', turnId: params.has('reviewTurn') ? 'review-turn' : 'turn', changeSetId: 'capture',
					revision: 1, captureState: 'sealed', messageState: 'unconfigured', commitState: 'idle', committedPaths: [],
					statistics: { files: changedPaths.length, additions: changedPaths.length, deletions: changedPaths.length },
					dependencies: [], externalDependencyPaths: [], conflictPaths: [], warnings: [],
				};
				const submitted = lifetime.add(new Emitter<IChatRequestSubmittedEvent>());
				const chat = {
					onDidSubmitRequest: submitted.event, onDidRunThreadAction: Event.None, onDidChangeSession: Event.None, onDidUpdateThread: Event.None, onDidUpdateThreadTranscript: Event.None, onDidUpdateGoal: Event.None, onDidBecomeReady: Event.None, onDidUpdateTurnChanges: Event.None, onDidChangeQueue: Event.None, onDidChangeInteractionOffer: Event.None,
					getInteractionOffer: () => approval,
					resolveInteraction: async (options: Parameters<IChatService['resolveInteraction']>[0]) => {
						if (!approval || options.turnId !== approval.turnId || options.requestId !== approval.interaction.requestId || options.expectedSequence !== 1 || options.response.type !== 'approval') throw new Error('Invalid approval target');
						record(options.response.response.decision, options.sessionId, options.threadId);
						approval = undefined;
					},
					listSlashCommands: async () => [], readAdvisorDefault: async () => null,
					readThread: async (sessionId: string, threadId: string) => { record('read', sessionId, threadId); return read(sessionId, threadId); },
					subscribeThread: async (sessionId: string, threadId: string) => {
						record('subscribe', sessionId, threadId);
						if (historyGate) await historyGate.p;
						return { ...read(sessionId, threadId), updates: [] };
					},
					unsubscribeThread: async (sessionId: string, threadId: string) => { record('unsubscribe', sessionId, threadId); },
					readContextUsage: async () => ({ estimatedTokens: 0, categories: [] }), readQueue: async () => [],
					listTurnChanges: async () => params.has('changesActions') ? [capture] : [],
					readTurnChange: async () => ({
						summary: { ...capture, revision }, files: changedPaths.map(path => ({ path, kind: 'modified', binary: false, additions: 1, deletions: 1 })),
					}),
					readThreadChanges: async () => ({
						sequence: 1, revision: String(revision), warnings: [],
						statistics: { files: changedPaths.length, additions: changedPaths.length, deletions: changedPaths.length },
						repositories: changedPaths.length ? [{ repositoryId: 'repo', files: changedPaths.map(path => ({ path, kind: 'modified', binary: false, additions: 1, deletions: 1 })) }] : [],
					}),
					readThreadChangeFile: async (session: string, thread: string, version: string, _repo: string, path: string) => {
						reviewReads.push([name, session, thread, version, path].join('/'));
						await reviewGate?.p;
						if (path === params.get('missingChange')) throw new Error('Missing snapshot for ' + path);
						const lines = (value: string) => params.has('tallChange') && path === changedPaths[0] ? Array(500).fill(value).join('\n') : value;
						return {
							path, binary: false, truncated: false,
							before: lines('old value ' + path),
							after: lines('new value ' + path + ' content'.repeat(32)),
						};
					},
					readTurnChangeFile: async (session: string, thread: string, id: string, path: string) => {
						reviewReads.push([name, session, thread, id, path].join('/'));
						await reviewGate?.p;
						return { path, binary: false, truncated: false, before: 'before capture ' + path, after: 'captured value ' + path };
					},
					readHistoryState: async () => ({ sequence: 1, canUndo: false, canRedo: false }), readCheckpoints: async () => [],
					startTurn: async (options: StartTurnOptions) => {
						record('send', options.sessionId, options.threadId);
						const { text, model, skills, contexts } = options;
						submissions.push({ host: name, text, model, skills, contexts });
						if (discussionSessions.has(options.sessionId)) {
							const task = text === '记录滚动性能';
							if (task ? options.toolScope || contexts?.length : options.toolScope?.allowed?.length !== 0 || contexts?.some(c => c.content.includes('I reviewed the change.'))) {
								throw new Error('Unexpected discussion context or tool policy');
							}
							const reply = task ? '滚动性能已记录。' : params.get('locale') !== 'zh-CN' ? 'The change is ready for review.'
								: options.sessionId.startsWith('discussion-code-review-') ? '先检查滚动事件里有没有重复读取元素尺寸，再对比修改前后的耗时。'
									: text.includes('先从哪里开始') ? '用一个大文件反复滚动，记录优化前的基准数据。' : '建议先记录滚动时每帧的耗时，看看时间花在布局还是绘制上。';
							discussionReplies.set(options.sessionId, [{ kind: 'coding', execution: 'agent', approvalMode: 'manual', status: 'completed', turnId: 'reply', usage,
								items: [{ type: 'agentMessage', itemId: 'reply', turnId: 'reply', text: reply }] }]);
						}
						submitted.fire({ sessionId: options.sessionId, threadId: options.threadId, isNewSession: options.isNewSession === true, isNewChat: !!(options.isNewSession || options.isNewChat), requestSequence: options.expectedSequence });
						if (addressableAgents && options.sessionId === createdChat?.sessionId) addressedReply = true;
					},
					queueTurn: async (options: StartTurnOptions) => { record('queue', options.sessionId, options.threadId); },
				} as unknown as IChatService;
				child.registerInstance(IChatService, chat);
				child.registerInstance(ILanguageModelsService, {
					onDidChangeModels: Event.None, listModels: async () => models, listModelCatalog: async () => models, listAdvisorModels: async () => [model],
					readModelDefaults: async () => ({ revision: 1, model: model.model, reasoningEffort: null }), getDefaultNewChatModel: () => model.model,
					rememberSelectedModel: async () => { }, saveReasoningEffort: async () => { }, isModelVisible: () => true,
					listModelProviders: async () => [], readApprovalReviewModel: async () => ({ type: 'automatic' }),
				} as unknown as ILanguageModelsService);
				child.registerInstance(IPromptsService, { onDidChangeSkills: Event.None, onDidChangeHooks: Event.None, findAgentSkills: async () => skills, getHooks: async () => [], dispose() { }, [Symbol.dispose]() { } } as unknown as IPromptsService);
				child.registerInstance(IAgentExecutionSettingsService, { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } });
				const automation = name === 'Host A' && (new URL(location.href).searchParams.has('search') || new URL(location.href).searchParams.has('automations')) ? globalThis.ashWebWorkbenchHost?.api.automation : undefined;
				const pullRequestNumbers = name === 'Host B' && params.has('linkedPullRequest') ? [7] : [];
				const repository = { host: 'github.com', owner: 'team', name: 'repo' };
				let resourceStops: AgentSessionChange['resourceStops'];
				const changes = lifetime.add(new Emitter<AgentSessionChange>());
				memoryEvents.set(name, () => {
					resourceStops = [{ threadId: 'same', stoppedAtUnixMs: Date.now(), usedGb: 33, installedGb: 16, lifted: false }];
					changes.fire({ sessionId: 'same', agentTreeChanged: false, resourceStops });
				});
				const protectionResult = (sessionId: string) => ({
					resourceStops, agentTree: { roots: [] },
					session: { sessionId, access: 'workspace' as const, title: session.title.get(), status: session.isArchived.get() ? 'archived' as const : 'active' as const, manager: { status: 'idle' as const, statusChangedAtUnixMs: 0 }, threads: [] },
				});
				child.registerInstance(IAgentConnection, {
					...host,
					session: params.has('resourceProtection') ? {
						...host.session,
						onDidChangeSession: changes.event,
						readCatalog: async ({ sessionId }) => protectionResult(sessionId),
						allowHighMemory: async ({ sessionId, threadId, stoppedAtUnixMs }) => {
							if (sessionId !== 'same' || !resourceStops?.some(stop => stop.threadId === threadId && stop.stoppedAtUnixMs === stoppedAtUnixMs)) throw new Error('Unknown stop');
							resourceStops = resourceStops.map(stop => ({ ...stop, lifted: true }));
							changes.fire({ sessionId, agentTreeChanged: false, resourceStops });
							return protectionResult(sessionId);
						},
					} : host.session,
					appServer: { ...host.appServer, getConnectionState: async () => 'ready' },
					localGit: { ...host.localGit, readRepositoryContexts: async () => params.has('changesPR') ? [{
						id: 'repo', label: 'repo', path: session.workspace.get()!.root, rootPath: session.workspace.get()!.root,
						head: { type: 'branch', name: 'feature', objectId: 'a'.repeat(40) },
						remotes: [{ name: 'origin', identity: { provider: 'github', host: repository.host, owner: repository.owner, repository: repository.name } }],
					}] : [] },
					completions: sideChatHostSwitch ? {
						_serviceBrand: undefined,
						onDidChangeConnection: Event.None,
						getTriggerCharacters: () => ['$'],
						complete: async ({ text, offset }) => {
							const start = text.lastIndexOf('$', offset - 1);
							const skill = skills[0]!;
							if (start < 0 || !skill.name.startsWith(text.slice(start + 1, offset))) return [];
							return [{
								label: `$${skill.name}`, insertText: `$${skill.name} `, start, end: offset, preselect: true,
								value: { kind: 'skill', skill: { id: skill.id, version: { type: 'pinnedDigest', digest: skill.contentDigest } } },
							}];
						},
					} : host.completions,
					automation,
					agentCapabilities: {
						_serviceBrand: undefined,
						isAvailable: true,
						onDidChange: Event.None,
						read: async () => ({
							localProcessSandboxConfigured: true, sandboxBackends: [], sandboxDiagnostics: [], directoryGrantsReadable: false,
							sandboxPolicy: { profile: ':readOnly', fileSystem: 'readOnly', network: 'denied', hostRead: 'grantedRoots', managedConstraints: true, pathRuleCount: 0 },
						}),
					},
					github: {
						...host.github,
						...(params.has('changesPR') ? {
							_serviceBrand: undefined,
							readRepository: async () => ({ defaultBranch: 'main', fullName: 'team/repo', allowAutoMerge: true, allowSquashMerge: true, allowRebaseMerge: false, allowMergeCommit: false }),
							listPullRequests: async () => ({ items: [], nextPage: null }),
						} : { _serviceBrand: undefined }),
						listAccounts: async () => pullRequestNumbers.length || params.has('changesPR') ? [{ id: 'github', host: repository.host, login: 'owner', status: 'ready', credentialRevision: 1n }] : [],
						listSessionPullRequests: async () => pullRequestNumbers.map(number => ({ repository, number, isArtifact: true })),
						listSessionIssues: async () => [],
						...(pullRequestNumbers.length ? {
							_serviceBrand: undefined,
							readPullRequest: async (_repository, number) => ({
								number, title: 'Fixture PR', body: '', url: `https://github.com/team/repo/pull/${number}`,
								state: 'open', draft: false,
								mergedAt: null, mergeable: true, headCommit: 'a'.repeat(40),
								headBranch: 'feature', headRepository: 'team/repo', baseBranch: 'main', autoMerge: false,
							}),
							onDidChangeSessionPullRequests: Event.None,
							readPullRequestChecks: async () => ({ status: 'pending' }),
							listReviewThreads: async () => ({ threads: [], nextCursor: null }),
						} : { _serviceBrand: undefined }),
					},
				});
				const automations = automation ? lifetime.add(child.createInstance(AgentHostAutomationStore, name, observableValue<'connected'>('searchFixtureConnection', 'connected'))) : undefined;
				const title = comparisonPreview && name !== 'Judge' ? `Attempt ${name === 'Host A' ? 1 : 2} · ${name}` : `Task from ${name}`;
				let failArchiveRestore = params.has('searchArchived') && name === 'Host B';
				const windowMode = params.get('sessionMode') === 'chat' ? 'chat' : 'code';
				let session: ISession = createSession({ sessionId: 'same', windowMode, title, model: model.model, status: 'active', nextApprovalMode: 'manual', chats: [{ threadId: 'same', status: 'active', origin: { type: 'root' } }, ...(sideThreads ? [{ threadId: 'side', title: 'Follow-up chat', status: 'active' as const, origin: { type: 'fork' as const, parentThreadId: 'same', parentSequence: 1 } }] : [])], agentTree: [] });
				const backgroundAgent: AgentTreeNode = {
					threadId: 'side', threadSequence: 1, title: 'Research worker',
					origin: { type: 'agentSpawn', parentThreadId: 'same', parentSequence: 1, delegationId: 'delegate' },
					membershipStatus: 'active', executionStatus: 'running', usage: { inputTokens: 0, outputTokens: 0 }, joins: [], children: [{
						threadId: 'nested', threadSequence: 1, title: 'Nested worker',
						origin: { type: 'agentSpawn', parentThreadId: 'side', parentSequence: 1, delegationId: 'nested' },
						membershipStatus: 'active', executionStatus: 'queued', usage: { inputTokens: 0, outputTokens: 0 }, joins: [], children: [],
					}],
				};
				if (failArchiveRestore) {
					session = copySession(session, { status: 'archived', chats: session.chats.get().map(thread => copyChat(thread, { status: 'archived' })) });
				}
				const sourceAgent: AgentTreeNode = {
					threadId: 'same', threadSequence: 1, title: session.title.get(), origin: { type: 'root' },
					role: { name: 'Agent A', selectionReason: 'explicit' }, membershipStatus: 'active', executionStatus: 'idle',
					usage: { inputTokens: 0, outputTokens: 0 }, joins: [], children: [],
				};
				if (nestedDraft || background) session = copySession(session, { agentTree: [{ ...sourceAgent, children: background ? [backgroundAgent] : [] }] });
				if (!params.has('directorylessSession') || name === 'Host A') {
					session = copySession(session, { workspace: { authorityId: 'local', root: name === 'Host A' ? '/workspace/host-a' : '/workspace/host-b' } });
				}
				if (sessionHover) {
					const value = observableValue<SessionGitBranch | undefined>('sessionGitBranch', undefined);
					const gitBranch: ISessionGitBranch = { value, resolve: () => {
						if (value.get()) return;
						record('gitBranch', 'same', 'same');
						value.set(name === 'Host A' ? { kind: 'target', name: 'main' } : { kind: 'current', name: 'feature/topic' });
					} };
					session = copySession(session, { chats: session.chats.get().map(chat => copyChat(chat, { updatedAt: new Date(Date.now() - 60_000), gitBranch })) });
				}
				if (params.has('inheritWorkspace') && name === 'Host A') {
					session = copySession(session, { workspace: { authorityId: 'local', root: '/workspace/inherited-project' } });
				}
				if (params.has('threadWorkspace')) {
					session = copySession(session, { chats: session.chats.get().map(chat => copyChat(chat, { workspace: session.workspace.get() ?? null })) });
				}
				const catalogSession = () => nestedDraft ? copySession(session, { agentTree: undefined }) : session;
				if (((params.has('blockedTitlebar') || params.has('sessionStates')) && name === 'Host B') || (params.has('projectNeedsInput') && name === 'Host A')) {
					session = copySession(session, { management: { status: 'needsInput', statusChangedAtUnixMs: 1 } });
				}
				if (botSessions && name === 'Host A' && !params.has('emptyBotHistory')) {
					const sessionId = sessionIdentity(name, session.sessionId, 'local-agent-host');
					const repliedAt = Date.now() - 1000;
					services.get(IStorageService).store(
						'sessions.bots.conversation.' + JSON.stringify([name, { type: 'local', root: URI.file('/workspace/host-a').fsPath }, false, 'reviewer']),
						sessionId, StorageScope.PROFILE, StorageTarget.MACHINE,
					);
					session = copySession(session, {
						chats: session.chats.get().map(thread => copyChat(thread, {
							management: { status: 'completed', statusChangedAtUnixMs: repliedAt },
						})),
					});
					services.get(IStorageService).store('sessions.codeReview.' + JSON.stringify([sessionId, sessionId]), JSON.stringify({
						batches: [{
							id: 'ash-code-review-session', threadId: threadIdentity(name, 'side', 'local-agent-host'), createdAt: repliedAt - 1000,
							files: [{ key: 'file', path: 'file.ts', before: 'old', after: 'new' }],
							comments: [{ id: 'comment', file: 'file', side: 'modified', line: 1, text: 'Please check this change' }],
						}],
					}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
				} else if (params.has('sessionActivity')) {
					const status = name === 'Host A' ? 'completed' : 'needsInput';
					const management = { status, statusChangedAtUnixMs: Date.now() - 1000 } as const;
					session = botSessions
						? copySession(session, { chats: session.chats.get().map(thread => thread.threadId === 'same' ? copyChat(thread, { management }) : thread) })
						: copySession(session, { management });
				}
				const history = params.has('longSessionList') && name === 'Host A' ? Array.from({ length: 80 }, (_, index) =>
					copySession(session, { sessionId: 'history-' + index, title: 'Thread ' + String(index).padStart(2, '0') })) : [];
				if (params.has('sessionStates') && name === 'Host A') {
					for (const status of ['working', 'failed', 'completed', 'idle'] as const) {
						history.push(copySession(session, {
							sessionId: status, title: 'Session ' + status, management: { status, statusChangedAtUnixMs: Date.now() - 2000 },
							chats: [{ threadId: status, status: 'active', origin: { type: 'root' } }],
						}));
					}
				}
				const provider = Object.assign(lifetime.add(new class extends SessionsProvider { readonly id = name; }()), {
					automations,
					label: name, order: 1, instantiationService: child, onDidChangeCatalog: Event.None, onDidChangeSession: Event.None,
					list: async () => [catalogSession(), ...history, ...discussionSessions.values(), ...(createdChat ? [createdChat] : [])],
					...(botSessions ? { readRoleCatalog: async () => ({ agents: params.has('customBotRows') ? [
						...builtInBotRoles,
						{ ...builtInBotRoles[0], name: 'project-helper', source: { type: 'directory', id: 'workspace' } },
						{ ...builtInBotRoles[0], name: 'personal-helper', source: { type: 'user' } },
					] : builtInBotRoles, diagnostics: [] }) } : {}),
					listAgents: async () => nestedDraft || addressableAgents ? [replacementAgent] : [],
					currentWorkspace: (): SessionWorkspaceSelection => sideChatHostSwitch || projectPicker
						? { type: 'local', root: name === 'Host A' ? '/workspace/host-a' : '/workspace/host-b' }
						: { type: 'current' },
					readCatalog: async (id: string) => discussionSessions.get(id) ?? history.find(item => item.sessionId === id) ?? (id === createdChat?.sessionId ? createdChat : catalogSession()),
					subscribe: async (value: ISession) => discussionSessions.get(value.sessionId) ?? history.find(item => item.sessionId === value.sessionId) ?? (value.sessionId === createdChat?.sessionId ? createdChat : session), unsubscribe: async () => { },
					archiveSession: async (target: ISession) => {
						record('archive', target.sessionId, 'same');
						if (pausedArchive) {
							const pending = pausedArchive;
							pausedArchive = undefined;
							await pending.p;
						}
						session = copySession(session, { status: 'archived', chats: session.chats.get().map(thread => copyChat(thread, { status: 'archived' })) });
						return session;
					},
					unarchiveSession: async (target: ISession) => {
						record('restore', target.sessionId, 'same');
						if (failArchiveRestore) {
							failArchiveRestore = false;
							throw new Error('Synthetic archive restore failure');
						}
						session = copySession(session, { status: 'active', chats: session.chats.get().map(thread => copyChat(thread, { status: 'active' })) });
						return session;
					},
					renameSession: async (target: ISession, title: string) => {
						record('rename', target.sessionId, 'same');
						await pausedRename?.p;
						session = copySession(session, { title });
						return session;
					},
					create: async (title: string, workspace: SessionWorkspaceSelection, agent?: ChatAgent) => {
						if (discussions) {
							const threadId = 'discussion-' + agent?.name + '-' + discussionSessions.size;
							const created: ISession = copySession(session, { sessionId: threadId, title, chats: [{ threadId, status: 'active', origin: { type: 'root' } }] });
							discussionSessions.set(threadId, created);
							return { session: created, threadId };
						}
						if (projectPicker) {
							const threadId = 'project-chat';
							createdChat = copySession(session, { sessionId: threadId, title, chats: [{ threadId, status: 'active', origin: { type: 'root' } }] });
							return { session: createdChat, threadId };
						}
						if (!addressableAgents) return { session, threadId: 'same' };
						if (agent?.name !== replacementAgent.name || agent.sourceId !== replacementAgent.sourceId
							|| workspace.type !== 'local' || workspace.root !== session.workspace.get()?.root) throw new Error('The addressed Agent or workspace was lost');
						const threadId = 'addressed-thread';
						createdChat = copySession(session, { sessionId: 'addressed', title, chats: [{ threadId, status: 'active', origin: { type: 'root' } }] });
						return { session: createdChat, threadId };
					}, setModel: async () => { },
					forkChat: nestedDraft ? async (sessionId: string, source: string, title: string) => {
						record('fork', sessionId, source);
						const origin = { type: 'fork' as const, parentThreadId: source, parentSequence: 1 };
						const fork: AgentTreeNode = { ...sourceAgent, threadId: 'side', title, origin };
						session = copySession(session, {
							chats: [...session.chats.get(), { threadId: 'side', title, status: 'active', origin }],
							agentTree: [{ ...sourceAgent, children: [fork] }],
						});
						return { session, threadId: 'side' };
					} : undefined,
				}) as unknown as ISessionsProvider;
				const registration = lifetime.add(registry.registerProvider(provider));
				registrations.set(name, registration);
				lifetime.add(toDisposable(() => registrations.delete(name)));
			}
			context.blockRestorationUntil(services.get(ISessionsManagementService).initialize());
			return { _serviceBrand: undefined };
		},
	});
	return {
		calls,
		pauseHistory: () => { historyGate = new DeferredPromise<void>(); },
		resumeHistory: () => { void historyGate?.complete(); historyGate = undefined; },
		reviewReads,
		pauseReview: () => { reviewGate = new DeferredPromise<void>(); },
		resumeReview: () => { void reviewGate?.complete(); reviewGate = undefined; },
		changeRevision: () => { revision++; },
		submissions,
		sortChats(direction) {
			const model = services.get(ISessionsListModelService);
			model.setGrouping('chat', 'none');
			model.setSortMode('chat', 'name');
			model.setSortDirection('chat', direction);
		},
		stopForMemory(host) {
			memoryEvents.get(host)?.();
		},
		openSlowEditor() {
			const gate = new DeferredPromise<void>();
			const resource = URI.parse('fixture-preview:/Overview.txt');
			const provider = services.get(ITextModelService).registerTextModelContentProvider(resource.scheme, {
				async provideTextContent() {
					await gate.p;
					return new TextModel('Overview');
				},
			});
			const opening = services.get(IEditorPart).activeGroup.openEditor({ resource }, { pinned: true, ignoreError: true });
			return {
				async resume() {
					try { await gate.complete(); await opening; }
					finally { provider.dispose(); }
				},
			};
		},
		pauseNextUserSettingsRead() {
			const files = services.get(IFileService);
			const settings = services.get(IUserDataProfileService).currentProfile.settingsResource;
			const read = files.readFile;
			const gate = new DeferredPromise<void>();
			let paused = false;
			files.readFile = async (...args) => {
				if (!paused && args[0].toString() === settings.toString()) {
					paused = true;
					await gate.p;
				}
				return read.call(files, ...args);
			};
			return {
				get paused() { return paused; },
				resume() { files.readFile = read; void gate.complete(); },
			};
		},
		pauseNextRename() {
			pausedRename = new DeferredPromise<void>();
		},
		pauseNextArchive() {
			const gate = new DeferredPromise<void>();
			pausedArchive = gate;
			return { resume() { void gate.complete(); } };
		},
		rejectPausedRename() {
			const pending = pausedRename;
			if (!pending) throw new Error('No rename is paused');
			pausedRename = undefined;
			void pending.error(new Error('Synthetic rename failure'));
		},
		showAttentionDraft() {
			const view = services.get(ISessionsService);
			view.openNewSession();
			for (const selection of view.codePanes.get().flatMap(pane => pane.selection.get() ?? [])) {
				if (selection.kind === 'session') view.closeVisibleSelection(selection);
			}
		},
		newChatInSession: () => services.get(ICommandService).executeCommand<void>('sessions.chat.newInSession'),
		openSideChat: () => services.get(ICommandService).executeCommand<void>('ash.sessions.openSideChat'),
		async saveLegacyNestedDraft() {
			const selection = services.get(ISessionsService).codeHost.selection.get();
			if (selection?.kind !== 'untitled' || !selection.session.forkSource) throw new Error('Expected a nested draft');
			const storage = services.get(IStorageService);
			saveSessionGridState(storage, { references: [referenceForSelection(selection)], active: 0 }, [
				{ ...selection.session, agent: replacementAgent },
			]);
			await storage.flush();
		},
		async showComparisonGroup() {
			const groups = services.get(ISessionGroupsService);
			const group = await groups.createGroup('Compare · Refactor the cache', undefined, 'comparison');
			const [first, second, judge] = ['Host A', 'Host B', 'Judge'].map(name => {
				const id = sessionIdentity(name, 'same', 'local-agent-host');
				return { sessionId: id, threadId: id };
			});
			for (const participant of [first, second, judge]) await groups.move(participant.sessionId, group.sectionId);
			await services.get(ISessionComparisonService).save({
				id: group.sectionId, providerId: 'Host A', source: first, sourceSequence: 1,
				task: 'Refactor the cache', isolated: true, judge, judgeFailed: true,
				attempts: [{ ...first, agent: 'Host A', number: 1 }, { ...second, agent: 'Host B', number: 2 }],
			});
		},
		activeProvider: () => services.get(ISessionsManagementService).activeUntitledSession?.providerId,
		open: async (name, sideBySide = false) => {
			const view = services.get(ISessionsService);
			if (sideBySide) {
				view.openNewSession(`${name} draft`, { sideBySide: true, providerId: name });
				return;
			}
			await view.openThread(sessionIdentity(name, 'same', 'local-agent-host'), sessionIdentity(name, 'same', 'local-agent-host'));
		},
		openLink: (name, sideBySide, threadId = 'same') => services.get(IOpenerService).open(
			buildOpenSessionLinkUri('same', threadId, sessionProviderAuthority(name, 'local-agent-host')), { openToSide: sideBySide }),
		disconnect: name => registrations.get(name)?.dispose(),
	};
}
