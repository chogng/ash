import { Disposable, DisposableStore } from '../../../base/common/lifecycle.js';
import { TaskQueue } from '../../../base/common/async.js';
import { URI } from '../../../base/common/uri.js';
import { isPreferredNameContext } from '../../chat/common/chatSettings.js';
import { createSshRemoteAuthority, createSshRemoteWorkspaceUri, withRemoteWorkspacePath } from '../../remote/common/remote.js';
import type { SessionCreateParams as SessionCreateParamsDto } from '../../../../../.build/protocol/typescript/index.js';
import type { IAgentHostResourceService } from '../common/agentHostResourceService.js';
import type { QueuedMessage as QueuedMessageDto, InputItem } from '../../../../../.build/protocol/typescript/index.js';
import type { QueuedMessage, AgentInput, SessionCreateParams, ThreadGoalUpdate } from '../common/agent.js';
import { Emitter } from '../../../base/common/event.js';
import { getNLSLanguage, localize } from '../../../nls.js';
import { isMacintosh } from '../../../base/common/platform.js';
import type { VoiceStatus } from '../../../../../.build/protocol/typescript/index.js';
import type { IAgentHostInputCompletionService, IAgentVoiceService } from '../common/agentService.js';
import type { AgentVoiceSource, AgentVoiceSelection, AgentVoiceSessionState, AgentVoiceTaskRequest, AgentVoiceConnectionChoice } from '../common/agent.js';
import { APP_SERVER_METHODS } from '../../../../../.build/protocol/typescript/index.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { CancellationError, canceled } from '../../../base/common/errors.js';
import { throwIfCancelled } from '../../../base/common/cancellation.js';
import { createAppServerResourceApi, readAppServerResource } from './appServerApi.js';
import { Event } from '../../../base/common/event.js';
import type { AgentSession, AgentExecutionNode, SessionListResult, SessionResult, SessionThreadResult, SessionUsageReport } from '../common/agent.js';
import { AppServerRemoteError } from '../common/appServerError.js';
import { AgentThreadHistoryAnchorError, AgentThreadHistoryConflictError, AgentThreadNotFoundError, AgentWireLogCaptureUnavailableError, AgentQueueConflictError } from '../common/agentService.js';
import type {
	AgentResponse as AgentResponseDto,
	ContentPart as ContentPartDto,
	SessionThreadReadResult as SessionThreadReadResultDto,
	ToolResultPreview as ToolResultPreviewDto,
	Thread as ThreadDto,
	ThreadItem as ThreadItemDto,
	ThreadTranscriptEntry as ThreadTranscriptEntryDto,
	ThreadTranscriptSnapshot as ThreadTranscriptSnapshotDto,
	ThreadTranscriptUpdateEnvelope as ThreadTranscriptUpdateEnvelopeDto,
	ThreadUpdateEnvelope as ThreadUpdateEnvelopeDto
} from '../../../../../.build/protocol/typescript/index.js';
import type {
	AgentInteractionOffer,
	TurnInteraction,
	AgentResponse,
	AgentMcpAppTool,
	ChatContentPart,
	Thread,
	ThreadItem,
	ThreadRead,
	ThreadTranscriptEntry,
	ThreadTranscriptSnapshot,
	ThreadTranscriptUpdateEnvelope,
	ThreadUpdate,
	ThreadUpdateEnvelope
} from '../common/agent.js';
import type {
	SessionRequest,
	SessionRequestParams,
	SessionRequestResult,
	SessionResult as SessionResultDto,
	SessionThreadResult as SessionThreadResultDto,
	Session as SessionDto,
	AgentTreeNodeProjection as AgentNodeDto,
	TurnStartResult,
	TurnInterruptResult,
	TurnSteerResult,
	TurnInteractionResolveResult
} from '../../../../../.build/protocol/typescript/index.js';
import type { AppServerProtocolClient } from './appServerProtocolClient.js';
import { appServerRequest, voidResult } from './appServerRequest.js';
import type { UnavailableOperation } from '../../agentHost/browser/disconnectedAppServer.js';
import type { IAgentSessionService, IAgentThreadService, IAgentTurnService } from '../common/agentService.js';
import type { SessionMutationParams } from '../common/agent.js';

import type { ITurnChangesApi, TurnChangeSetSummary, TurnChangeDetails, TurnCommitPreview, TurnChangesUpdate } from '../common/agentTurnChanges.js';
import type { TurnChangeSetSummary as TurnChangeSetSummaryDto, TurnChangesReadResult, TurnChangesPrepareCommitResult } from '../../../../../.build/protocol/typescript/index.js';

export function createDisconnectedAgentSessionService(unavailable: UnavailableOperation): IAgentSessionService {
	return {
		_serviceBrand: undefined,
		onDidChangeSession: Event.None,
		onDidDeleteSession: Event.None,
		collectDebugLogs: () => unavailable('session.collectDebugLogs'),
		create: () => unavailable('session.create'),
		listAgents: () => unavailable('session.listAgents'),
		readRoleCatalog: () => unavailable('session.readRoleCatalog'),
		read: () => unavailable('session.read'),
		readCatalog: () => unavailable('session.readCatalog'),
		readDailyUsage: () => unavailable('session.readDailyUsage'),
		readUsageBySession: () => unavailable('session.readUsageBySession'),
		clearProfileUsage: () => unavailable('session.clearProfileUsage'),
		list: () => unavailable('session.list'),
		subscribeCatalog: () => unavailable('session.subscribeCatalog'),
		unsubscribeCatalog: () => unavailable('session.unsubscribeCatalog'),
		subscribe: () => unavailable('session.subscribe'),
		unsubscribe: () => unavailable('session.unsubscribe'),
		createThread: () => unavailable('session.createThread'),
		archiveThread: () => unavailable('session.archiveThread'),
		archive: () => unavailable('session.archive'),
		rename: () => unavailable('session.rename'),
		delete: () => unavailable('session.delete'),
		restore: () => unavailable('session.restore'),
		stop: () => unavailable('session.stop')
	};
}

export function createDisconnectedAgentThreadService(unavailable: UnavailableOperation): IAgentThreadService {
	return {
		_serviceBrand: undefined,
		canCreateSideChat: () => false,
		createSideChat: () => unavailable('thread.createSideChat'),
		fork: () => unavailable('thread.fork'),
		rewrite: () => unavailable('thread.rewrite'),
		rename: () => unavailable('thread.rename'),
		onDidOfferInteraction: Event.None,
		onDidChangeConnection: Event.None,
		onDidUpdateThread: Event.None,
		onDidUpdateThreadTranscript: Event.None,
		onDidUpdateGoal: Event.None,
		takeWebSearchAnswer: () => unavailable('thread.takeWebSearchAnswer'),
		readToolResultText: () => unavailable('thread.readToolResultText'),
		readAttachment: () => unavailable('thread.readAttachment'),
		readToolResource: () => unavailable('thread.readToolResource'),
		readAppResource: () => unavailable('thread.readAppResource'),
		listAppTools: () => unavailable('thread.listAppTools'),
		invokeAppTool: () => unavailable('thread.invokeAppTool'),
		readHistoryState: () => unavailable('thread.readHistoryState'),
		moveHistory: () => unavailable('thread.moveHistory'),
		readContext: () => unavailable('thread.readContext'),
		checkpoints: () => unavailable('thread.checkpoints'),
		restoreMessage: () => unavailable('thread.restoreMessage'),
		readTrace: () => unavailable('thread.readTrace'),
		readTraceDiagnostics: () => unavailable('thread.readTraceDiagnostics'),
		readTracePayload: () => unavailable('thread.readTracePayload'),
		readTraceGraph: () => unavailable('thread.readTraceGraph'),
		startWireLog: () => unavailable('thread.startWireLog'),
		stopWireLog: () => unavailable('thread.stopWireLog'),
		readWireLog: () => unavailable('thread.readWireLog'),
		read: () => unavailable('thread.read'),
		configureAdvisor: () => unavailable('thread.configureAdvisor'),
		subscribe: () => unavailable('thread.subscribe'),
		unsubscribe: () => unavailable('thread.unsubscribe')
	};
}

export function createDisconnectedAgentTurnService(unavailable: UnavailableOperation): IAgentTurnService {
	return {
		_serviceBrand: undefined,
		onDidChangeQueue: Event.None,
		enqueue: () => unavailable('queue.enqueue'),
		listQueued: () => unavailable('queue.list'),
		editQueued: () => unavailable('queue.edit'),
		cancelQueued: () => unavailable('queue.cancel'),
		start: () => unavailable('turn.start'),
		askInline: () => unavailable('turn.askInline'),
		startReview: () => unavailable('turn.startReview'),
		compact: () => unavailable('turn.compact'),
		consultAdvisor: () => unavailable('turn.consultAdvisor'),
		steer: () => unavailable('turn.steer'),
		interrupt: () => unavailable('turn.interrupt'),
		resolveInteraction: () => unavailable('turn.resolveInteraction')
	};
}

export function createAppServerAgentSessionService(connection: AppServerProtocolClient, remoteHost?: string | { readonly authority: string; }): IAgentSessionService {
	const catalogRequests = new TaskQueue();
	const catalogOwners = new Set<object>();
	const usageReports = new WeakMap<SessionUsageReport, number>();
	let catalogGeneration: number | undefined;
	const canObserveRuntimeEngineAvailability = () => connection.capabilities?.contracts.sessionRuntimeEngineAvailability?.version === 1;
	const listCatalog = async (subscribe: boolean, page?: Parameters<IAgentSessionService['list']>[0]): Promise<SessionListResult> => {
		const params = page && 'includedSessionIds' in page ? { includedSessionIds: [...page.includedSessionIds] } : page ? {
			page: { limit: page.limit, ...(page.after && { after: page.after }) },
			...(page.archived !== undefined && { archived: page.archived }),
			...(page.search && { search: page.search }),
		} : {};
		const result = await appServerRequest(connection, subscribe ? 'session/catalog/subscribe' : 'session/list', params);
		return {
			sessions: result.sessions.map(session => toAgentSession(session, remoteHost)),
			...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
		};
	};
	return {
		_serviceBrand: undefined,
		canObserveRuntimeEngineAvailability,
		canChangeDirectory: options => (!remoteHost || (!options?.replace && connection.capabilities?.contracts.bindPublishedSessionDirectory?.version === 1))
			&& connection.capabilities?.contracts.bindSessionDirectory?.version === 1
			&& (!(options?.replace || options?.multiple) || connection.capabilities.contracts.sessionDirectoryTransactions?.version === 1),
		canClearDirectory: () => !remoteHost && connection.capabilities?.contracts.clearSessionDirectory?.version === 1,
		async changeDirectory(params) {
			const result = sessionResult(await appServerRequest(connection, 'session/request', sessionRequest(params,
				params.root === null ? { type: 'clearDirectory' } : params.expectedRoot === undefined ? { type: 'bindDirectory', root: params.root }
					: { type: 'changeDirectory', root: params.root, expectedRoot: params.expectedRoot })));
			if (result.session.sessionId !== params.sessionId) throw new Error(localize('chat.operation.wrongIdentity', 'The server returned a different session. Refresh before trying again.'));
		},
		onDidChangeSession: Event.any((listener, thisArgs) => connection.onNotification(event => {
			if (event.method === 'session/changed') {
				listener.call(thisArgs, {
					sessionId: event.params.sessionId,
					agentTreeChanged: event.params.agentTreeChanged,
					...(event.params.resourceStops ? { resourceStops: event.params.resourceStops } : {}),
				});
			}
		})),
		onDidDeleteSession: Event.any((listener, thisArgs) => connection.onNotification(event => {
			if (event.method === 'session/deleted') {
				listener.call(thisArgs, event.params.sessionId);
			}
		})),
		async collectDebugLogs(params, signal) {
			if (signal?.aborted) throw canceled();
			const generation = connection.generation;
			const result = await appServerRequest(connection, 'session/debugLogs/collect', params);
			const resources = createAppServerResourceApi(connection);
			const pending = new Set(result.files.map(file => file.resource.resourceId));
			const files: { name: string; bytes: Uint8Array; truncated: boolean; }[] = [];
			let failed = false;
			try {
				if (result.files.reduce((bytes, file) => bytes + file.resource.size, 0) > 64 * 1024 * 1024) {
					throw new Error(localize('debugLogs.collectionByteLimit', 'Debug log resources exceed the collection byte limit.'));
				}
				for (const file of result.files) {
					// The resource reader owns release even when verification or cancellation fails.
					pending.delete(file.resource.resourceId);
					const bytes = await readAppServerResource(resources, file.resource, 16 * 1024 * 1024, signal, generation);
					files.push({ name: file.name, bytes, truncated: file.truncated });
				}
				return { files, omittedFiles: result.omittedFiles };
			} catch (error) {
				failed = true;
				throw error;
			} finally {
				if (generation === connection.generation) {
					const cleanup = await Promise.allSettled([...pending].map(resourceId => resources.release({ resourceId })));
					const rejected = cleanup.find(result => result.status === 'rejected');
					if (!failed && rejected?.status === 'rejected') throw rejected.reason;
				}
			}
		},
		async invokeRuntime(providerId, request, signal) {
			throwIfCancelled(signal);
			if ((request.operation === 'waitForAvailability' && connection.capabilities?.contracts.sessionRuntimeAvailabilityWatch?.version !== 1)
				|| ((request.operation === 'observeEngineAvailability' || request.operation === 'checkWorkspaceConfiguration') && !canObserveRuntimeEngineAvailability())) {
				return { type: 'availabilityWatchUnsupported' };
			}
			if (connection.capabilities?.contracts.sessionRuntimes?.version !== 1) {
				if (request.operation === 'probe') { return { type: 'availability', available: false }; }
				throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.runtime.unavailable' }, 'Session runtime Providers are unavailable on this connection.'));
			}
			const operationId = generateUuid();
			const generation = connection.generation;
			let retired = false;
			using state = connection.onStateChange(value => {
				if (value !== 'ready') retired = true;
			});
			const isCurrent = (): boolean => !retired && connection.state === 'ready' && connection.generation === generation;
			const assertCurrent = (): void => {
				throwIfCancelled(signal);
				if (!isCurrent()) throw canceled();
			};
			assertCurrent();
			const cancel = (): void => {
				// Runtime operations and cancellation belong to their admitting connection.
				if (isCurrent()) {
					void appServerRequest(connection, 'session/runtime/cancel', { operationId }).catch(() => { });
				}
			};
			signal.addEventListener('abort', cancel, { once: true });
			try {
				const value = await connection.request(APP_SERVER_METHODS['session/runtime/invoke'], { operationId, providerId, request }, { timeoutMs: 600_000 });
				assertCurrent();
				// Transport decoding has validated this closed result; copy only the domain fields.
				switch (value.type) {
					case 'targets': return { type: value.type, targets: value.targets.map(target => toExecutionTarget(target, remoteHost)) };
					case 'availability': return { type: value.type, available: value.available };
					case 'released': return { type: value.type };
					case 'target': return { type: value.type, target: toExecutionTarget(value.target, remoteHost) };
				}
			} catch (error) {
				assertCurrent();
				throw error;
			} finally { signal.removeEventListener('abort', cancel); }
		},
		// The SSH carrier already selected this host; the server consumes its own filesystem paths.
		create: (params) => appServerRequest(connection, 'session/create', {
			...params,
			executionTarget: toBackendExecutionTarget(params.executionTarget, remoteHost)
		}).then(result => {
			if (params.environmentVariables && result.environmentApplied !== true) {
				throw new Error(localize({ bundle: 'ash.workbench', key: 'sessions.environment.variablesRuntimeUnavailable' }, 'This execution host cannot apply environment variables to a session.'));
			}
			if (params.worktreeStart && result.worktreeStartApplied !== true) throw new Error(localize({ bundle: 'ash.workbench', key: 'sessions.worktreeStartUnavailable' }, 'This execution host cannot prepare a session from a pull request.'));
			return toSessionResult(result, remoteHost);
		}),
		async saveEnvironmentProfile(environmentId, variables) {
			await appServerRequest(connection, 'session/environmentProfile/save', { environmentId, variables });
		},
		async readEnvironmentProfile(environmentId) {
			const result = await appServerRequest(connection, 'session/environmentProfile/read', { environmentId });
			return result.variables ?? undefined;
		},
		async addWorkspaceFolder(sessionId, path, access = 'workspace') {
			const current = await appServerRequest(connection, 'session/dirs/list', { sessionId });
			if (current.dirs.some(folder => folder.path === path)) return;
			await appServerRequest(connection, 'session/dirs/add', {
				sessionId, path, permissions: access === 'files'
					? ['readFiles', 'writeFiles', 'browseFiles', 'searchFiles', 'watchFiles']
					: ['readFiles', 'writeFiles', 'executeCommands', 'browseFiles', 'searchFiles', 'inspectRepository'],
			});
		},
		async listWorkspaceFolders(sessionId) {
			const { dirs } = await appServerRequest(connection, 'session/dirs/list', { sessionId });
			return dirs.filter(({ permissions }) => permissions.includes('browseFiles') && permissions.includes('searchFiles') && permissions.includes('readFiles'))
				.map(({ path }) => path);
		},
		listAgents: () => appServerRequest(connection, 'agent/roles/list', {}),
		async createUserRole(role) { await appServerRequest(connection, 'agent/roles/createUser', role); },
		async updateUserRole(role) { await appServerRequest(connection, 'agent/roles/updateUser', role); },
		async deleteUserRole(role) { await appServerRequest(connection, 'agent/roles/deleteUser', role); },
		async readRoleCatalog() {
			const catalog = await appServerRequest(connection, 'agent/roles/catalog', {});
			return {
				agents: catalog.agents.map(({ path, ...role }) => {
					let resource: URI | undefined;
					if (path) { resource = typeof remoteHost === 'string' ? createSshRemoteWorkspaceUri(remoteHost, path) : remoteHost ? withRemoteWorkspacePath(URI.from({ scheme: 'ash-remote', authority: remoteHost.authority }), path) : URI.file(path); }
					return { ...role, resource };
				}),
				diagnostics: catalog.diagnostics,
			};
		},
		read: (params) => appServerRequest(connection, 'session/read', params).then(result => toSessionResult(result, remoteHost)),
		readCatalog: async (params) => {
			const result = await appServerRequest(connection, 'session/catalog/read', params);
			return {
				session: result.session ? toAgentSession(result.session, remoteHost) : result.session,
				...(result.resourceStops ? { resourceStops: result.resourceStops } : {}),
			};
		},
		async readUsageBySession(boundaries) {
			const generation = connection.generation;
			const report = await appServerRequest(connection, 'session/usage/bySession', { dayBoundariesUnixMs: [...boundaries] });
			if (generation !== connection.generation) throw canceled();
			if (report.canClear) usageReports.set(report, generation);
			return report;
		},
		async clearProfileUsage(report) {
			if (!usageReports.has(report) || usageReports.get(report) !== connection.generation) throw canceled();
			const result = await appServerRequest(connection, 'session/usage/clear', {});
			return result.removedCalls;
		},
		async readDailyUsage(dayBoundariesUnixMs) {
			const { days } = await appServerRequest(connection, 'session/usage', { dayBoundariesUnixMs: [...dayBoundariesUnixMs] });
			if (days.length !== dayBoundariesUnixMs.length - 1) throw new Error('Unexpected usage day count');
			return days;
		},
		list: page => listCatalog(false, page),
		subscribeCatalog: (owner, page) => catalogRequests.schedule(async () => {
			const generation = connection.generation;
			if (generation !== catalogGeneration) {
				catalogOwners.clear();
				catalogGeneration = generation;
			}
			const result = await listCatalog(catalogOwners.size === 0, page);
			if (generation !== connection.generation) throw canceled();
			catalogOwners.add(owner);
			return result;
		}),
		unsubscribeCatalog: owner => {
			const generation = connection.generation;
			return catalogRequests.schedule(async () => {
				if (generation !== connection.generation || generation !== catalogGeneration
					|| !catalogOwners.delete(owner) || catalogOwners.size) return;
				await appServerRequest(connection, 'session/catalog/unsubscribe', {});
			});
		},
		subscribe: async (params) => {
			const result = await appServerRequest(connection, 'session/subscribe', params);
			return {
				...toSessionResult(result, remoteHost),
				threadSnapshots: result.threadProjections.map((snapshot) => {
					const thread = toThread(snapshot.thread, remoteHost);
					return {
						thread,
						directory: toExecutionTarget(snapshot.directory, remoteHost),
						transcript: toThreadTranscriptSnapshot(snapshot.transcript, thread),
						updates: snapshot.updates.map(toThreadUpdate)
					};
				})
			};
		},
		unsubscribe: (params) => voidResult(appServerRequest(connection, 'session/unsubscribe', params)),
		createThread: (params) =>
			appServerRequest(
				connection,
				'session/request',
				sessionRequest(params, { type: 'createThread', title: params.title })
			)
				.then(sessionThreadResult)
				.then((result) => {
					if (result.session.sessionId !== params.sessionId) throw new Error(localize('chat.operation.wrongIdentity', 'The server returned a different session. Refresh before trying again.'));
					return { session: toAgentSession(result.session, remoteHost), threadId: result.threadId };
				}),
		archiveThread: async params => {
			const result = sessionResult(await appServerRequest(connection, 'session/request', sessionRequest(params, { type: 'archiveThread', threadId: params.threadId })));
			if (result.session.sessionId !== params.sessionId || !result.session.threads.some(thread => thread.threadId === params.threadId && thread.status === 'archived')) {
				throw new Error(localize('chat.operation.wrongIdentity', 'The server returned a different session. Refresh before trying again.'));
			}
			return toSessionResult(result, remoteHost);
		},
		allowHighMemory: async params => {
			const result = sessionResult(await appServerRequest(connection, 'session/request', sessionRequest(params, { type: 'allowHighMemory', threadId: params.threadId, stoppedAtUnixMs: params.stoppedAtUnixMs })));
			if (result.session.sessionId !== params.sessionId) throw new Error(localize('chat.operation.wrongIdentity', 'The server returned a different session. Refresh before trying again.'));
			if (!result.resourceStops?.some(stop => stop.threadId === params.threadId && stop.stoppedAtUnixMs === params.stoppedAtUnixMs && stop.lifted)) throw new Error(localize('chat.resourceProtection.unconfirmed', 'The server did not confirm the change to resource protection.'));
			return toSessionResult(result, remoteHost);
		},
		rename: async params => {
			const result = sessionResult(await appServerRequest(connection, 'session/request', sessionRequest(params, { type: 'renameSession', title: params.title })));
			if (result.session.sessionId !== params.sessionId) throw new Error(localize('chat.rename.wrongIdentity', 'The server returned a different session while renaming. Refresh and try again.'));
			return toSessionResult(result, remoteHost);
		},
		delete: async params => {
			const result = await appServerRequest(connection, 'session/request', sessionRequest(params, { type: 'delete' }));
			if (result.type !== 'deleted' || result.value !== params.sessionId) throw new Error(localize('chatSession.delete.wrongIdentity', 'The server returned a different session while deleting. Refresh before trying again.'));
		},
		archive: (params) =>
			appServerRequest(connection, 'session/request', sessionRequest(params, { type: params.reason === 'projectRemoval' ? 'archiveProjectMember' : 'archive' }))
				.then(sessionResult)
				.then(result => toSessionResult(result, remoteHost)),
		restore: (params) =>
			appServerRequest(connection, 'session/request', sessionRequest(params, { type: 'restore' }))
				.then(sessionResult)
				.then(result => toSessionResult(result, remoteHost)),
		stop: (params) =>
			appServerRequest(connection, 'session/request', sessionRequest(params, { type: 'stop' }))
				.then(sessionResult)
				.then(result => toSessionResult(result, remoteHost))
	};
}

/** Shares resource verification, cancellation and release for the two source-bound read ports. */
async function readToolResource(connection: AppServerProtocolClient, source: Parameters<IAgentThreadService['readToolResource']>[0], selection: { readonly type: 'linked'; } | { readonly type: 'app'; readonly uri: string; }, signal?: AbortSignal): ReturnType<IAgentThreadService['readToolResource']> {
	if (signal?.aborted) throw canceled();
	const generation = connection.generation;
	const operationId = generateUuid();
	const request = selection.type === 'linked'
		? appServerRequest(connection, 'tool/resource/open', { ...source, operationId })
		: appServerRequest(connection, 'tool/app/resource/open', { ...source, uri: selection.uri, operationId });
	let cancellation: Promise<unknown> | undefined;
	const cancel = (): void => {
		if (connection.generation === generation) { cancellation ??= appServerRequest(connection, 'tool/resource/cancel', { sessionId: source.sessionId, threadId: source.threadId, operationId }); void cancellation.catch(() => undefined); }
	};
	signal?.addEventListener('abort', cancel, { once: true });
	if (signal?.aborted) cancel();
	try {
		const { appCsp, encoding, resourceMetadata, ...resource } = await request;
		const bytes = await readAppServerResource(createAppServerResourceApi(connection), resource, 262_144, signal, generation);
		return { bytes, mimeType: resource.mimeType, ...(encoding ? { encoding } : {}), ...(resourceMetadata === undefined ? {} : { resourceMetadata }), ...(appCsp ? { appCsp: { connectDomains: [...appCsp.connectDomains], resourceDomains: [...appCsp.resourceDomains], frameDomains: [...appCsp.frameDomains], baseUriDomains: [...appCsp.baseUriDomains] } } : {}) };
	} finally { signal?.removeEventListener('abort', cancel); }
}

export function createAppServerAgentThreadService(connection: AppServerProtocolClient, remoteHost?: string | { readonly authority: string; }, snapshots?: IAgentHostResourceService): IAgentThreadService {
	return {
		_serviceBrand: undefined,
		setRecapPresence: async params => {
			await appServerRequest(connection, 'session/request', sessionRequest(params, { type: 'setRecapPresence', threadId: params.threadId, surface: params.surface, focused: params.focused }));
		},
		generateActivityTitle: async params => (await appServerRequest(connection, 'session/activityTitle', { ...params, toolItemIds: [...params.toolItemIds] })) ?? undefined,
		generateRecap: async params => {
			const result = await appServerRequest(connection, 'session/request', sessionRequest(params, { type: 'generateRecap', threadId: params.threadId }));
			if (result.type !== 'recap') throw new TypeError('Expected a conversation recap');
			return result.value;
		},
		canCreateSideChat: (_sessionId, presentation) => connection.capabilities?.contracts.sideChats?.version === 1
			&& (presentation !== 'inline' || connection.capabilities.contracts.inlineQuestions?.version === 1),
		canMoveThreadToSession: () => connection.capabilities?.contracts.moveThreadToSession?.version === 1,
		moveThreadToSession: async params => {
			const result = sessionThreadResult(await appServerRequest(connection, 'session/request', sessionRequest(params, {
				type: 'moveThreadToSession', threadId: params.threadId, destinationSessionId: params.destinationSessionId,
			})));
			if (result.session.sessionId !== params.destinationSessionId || result.threadId !== params.threadId) {
				throw new Error(localize('chat.operation.wrongIdentity', 'The server returned a different session. Refresh before trying again.'));
			}
		},
		createSideChat: async params => {
			const result = sessionThreadResult(await appServerRequest(connection, 'session/request', sessionRequest(params, {
				type: 'createSideChat', parentThreadId: params.threadId, sourceTurnId: params.sourceTurnId,
				title: params.title, ...(params.selection ? { selection: params.selection } : {}),
				...(params.presentation && { presentation: params.presentation }),
			})));
			if (result.session.sessionId !== params.sessionId) throw new Error(localize('chat.operation.wrongIdentity', 'The server returned a different session. Refresh before trying again.'));
			return { sessionId: result.session.sessionId, threadId: result.threadId };
		},
		fork: async params => {
			const result = sessionThreadResult(await appServerRequest(connection, 'session/request', sessionRequest(params, {
				...(params.target === 'projectBot'
					? { type: 'forkProjectBot' as const, projectId: params.projectId, memberId: params.memberId, sourceSequence: params.sourceSequence }
					: params.target === 'session' && params.comparison
						? {
							type: 'forkComparison' as const, comparison: {
								sourceSequence: params.comparison.sourceSequence,
								branchName: params.comparison.branchName,
								agent: { type: 'exact' as const, source: { type: 'directory' as const, id: params.comparison.agent.sourceId }, name: params.comparison.agent.name },
							}
						}
						: { type: params.target === 'session' ? 'forkSession' as const : 'forkThread' as const }),
				parentThreadId: params.threadId, title: params.title,
			})));
			if (params.target !== 'session' && result.session.sessionId !== params.sessionId) throw new Error(localize('chat.operation.wrongIdentity', 'The server returned a different session. Refresh before trying again.'));
			return { sessionId: result.session.sessionId, threadId: result.threadId };
		},
		rewrite: async (params, signal) => {
			const result = await withHostResourceInput(connection, snapshots, params.input, input => appServerRequest(connection, 'session/request', sessionRequest(params, {
				type: 'rewriteThread', parentThreadId: params.threadId, beforeTurnId: params.beforeTurnId, title: params.title,
				input, ...(params.commandInterpretation && { commandInterpretation: params.commandInterpretation }),
			})), signal);
			if (result.type !== 'rewrite' || result.value.session.sessionId !== params.sessionId) throw new Error(localize('chat.operation.wrongIdentity', 'The server returned a different session. Refresh before trying again.'));
			return { sessionId: result.value.session.sessionId, threadId: result.value.threadId };
		},
		rename: async params => {
			const result = sessionResult(await appServerRequest(connection, 'session/request', sessionRequest(params, { type: 'renameThread', threadId: params.threadId, title: params.title, source: params.source })));
			if (result.session.sessionId !== params.sessionId) throw new Error(localize('chat.rename.wrongIdentity', 'The server returned a different session while renaming. Refresh and try again.'));
		},
		onDidOfferInteraction: Event.any<AgentInteractionOffer>((listener, thisArgs) => connection.onNotification(event => {
			if (event.method === 'agent/request') listener.call(thisArgs, {
				connectionGeneration: connection.generation,
				sessionId: event.params.sessionId,
				threadId: event.params.threadId,
				turnId: event.params.turnId,
				interaction: toTurnInteraction(event.params.interaction),
			});
		})),
		onDidChangeConnection: Event.any<void>((listener, thisArgs) => connection.onStateChange(() => listener.call(thisArgs))),
		onDidUpdateThread: Event.any<ThreadUpdateEnvelope>((listener, thisArgs) => connection.onNotification(event => {
			if (event.method === 'session/thread/update') listener.call(thisArgs, toThreadUpdate(event.params));
		})),
		onDidUpdateThreadTranscript: Event.any<ThreadTranscriptUpdateEnvelope>((listener, thisArgs) => connection.onNotification(event => {
			if (event.method === 'session/thread/transcript/update') listener.call(thisArgs, toThreadTranscriptUpdate(event.params));
			else if (event.method === 'session/thread/transcript/textAppend') {
				const { sessionId, threadId, durableSequence, revision, entryId, text } = event.params;
				listener.call(thisArgs, { sessionId, threadId, durableSequence, revision, changes: [{ type: 'appendAgentText', entryId, text }] });
			}
		})),
		onDidUpdateGoal: Event.any<ThreadGoalUpdate>((listener, thisArgs) => connection.onNotification(event => {
			if (event.method === 'thread/goal/updated') listener.call(thisArgs, { threadId: event.params.threadId, goal: { ...event.params.goal } });
			else if (event.method === 'thread/goal/cleared') listener.call(thisArgs, { threadId: event.params.threadId });
		})),
		takeWebSearchAnswer: async ({ sessionId, threadId, turnId, toolCallId }, signal) => {
			if (signal?.aborted) throw canceled();
			const generation = connection.generation;
			const { answer } = await appServerRequest(connection, 'extension/webSearch/take', { sessionId, threadId, turnId, toolCallId });
			if (signal?.aborted || connection.generation !== generation) throw canceled();
			return answer ? { text: answer.text, sources: answer.sources.map(({ title, url }) => ({ title, url })), suggestionsHtml: answer.suggestionsHtml } : undefined;
		},
		readToolResultText: async ({ sessionId, threadId, turnId, itemId, itemOrdinal }, offset, signal) => {
			if (signal?.aborted) throw canceled();
			const generation = connection.generation;
			const { text, nextOffset } = await appServerRequest(connection, 'session/thread/toolResult/text/read', { sessionId, threadId, source: { turnId, itemId, itemOrdinal }, offset });
			if (signal?.aborted) throw canceled();
			if (connection.generation !== generation) throw new Error('Tool result belongs to a retired connection');
			return { text, ...(nextOffset == null ? {} : { nextOffset }) };
		},
		readAttachment: async (source, signal) => {
			if (signal?.aborted) throw canceled();
			const generation = connection.generation;
			const resource = await appServerRequest(connection, 'attachment/resource/open', { ...source });
			const bytes = await readAppServerResource(createAppServerResourceApi(connection), resource, 16 * 1024 * 1024, signal, generation);
			return { bytes, mimeType: resource.mimeType };
		},
		listAppTools: async (source, signal) => {
			if (signal?.aborted) throw canceled();
			const generation = connection.generation;
			const result = await appServerRequest(connection, 'tool/app/list', { ...source });
			if (signal?.aborted) throw canceled();
			if (connection.generation !== generation) throw new Error('App catalog belongs to a retired connection');
			// Detach arbitrary SDK schema/metadata JSON at the transport boundary.
			return result.tools.map(value => {
				if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.name !== 'string' || !value.inputSchema || typeof value.inputSchema !== 'object' || Array.isArray(value.inputSchema)) throw new TypeError('Invalid App tool contract');
				return JSON.parse(JSON.stringify(value)) as AgentMcpAppTool;
			});
		},
		invokeAppTool: async (source, name, argumentsJson, signal) => {
			if (signal?.aborted) throw canceled();
			const generation = connection.generation;
			const operationId = generateUuid();
			const request = connection.request(APP_SERVER_METHODS['tool/app/call'], { ...source, remoteName: name, argumentsJson, operationId }, { timeoutMs: 240_000 });
			let cancellation: Promise<unknown> | undefined;
			const cancel = (): void => { if (connection.generation === generation) { cancellation ??= appServerRequest(connection, 'tool/app/cancel', { sessionId: source.sessionId, threadId: source.threadId, operationId }); void cancellation.catch(() => undefined); } };
			signal?.addEventListener('abort', cancel, { once: true });
			if (signal?.aborted) cancel();
			try {
				const result = await request;
				if (signal?.aborted || connection.generation !== generation) throw canceled();
				const item = toThreadItem(result.item);
				if (item.type !== 'toolResult') throw new TypeError('App invocation did not return a Tool Result');
				return item;
			} catch (error) { cancel(); throw error; }
			finally { signal?.removeEventListener('abort', cancel); }
		},
		readToolResource: (source, signal) => readToolResource(connection, source, { type: 'linked' }, signal),
		readAppResource: (source, uri, signal) => readToolResource(connection, source, { type: 'app', uri }, signal),
		readHistoryState: async params => {
			try {
				const result = await appServerRequest(connection, 'session/thread/history', params);
				return { sequence: result.sequence, canUndo: result.canUndo, canRedo: result.canRedo };
			} catch (error) {
				if (error instanceof AppServerRemoteError && error.errorName === 'ThreadHistoryConflict') { throw new AgentThreadHistoryConflictError(); }
				throw error;
			}
		},
		moveHistory: async params => {
			try {
				sessionThreadResult(await appServerRequest(connection, 'session/request', sessionRequest({ sessionId: params.sessionId, commandId: params.commandId }, {
					type: 'moveThreadHistory', threadId: params.threadId, expectedSequence: params.expectedSequence, direction: params.direction,
				})));
			} catch (error) {
				if (error instanceof AppServerRemoteError && error.errorName === 'ThreadHistoryConflict') { throw new AgentThreadHistoryConflictError(); }
				throw error;
			}
		},
		readContext: async params => {
			const { context } = await appServerRequest(connection, 'context/read', { scope: { type: 'thread', ...params }, detail: 'usage' });
			return {
				context: {
					estimatedTokens: context.estimatedTokens,
					allocation: context.allocation ? { contextWindow: context.allocation.contextWindow, autoCompactAt: context.allocation.autoCompactAt } : context.allocation,
					model: context.model ? { ...context.model } : context.model,
					latestRequest: context.latestRequest ? { usedTokens: context.latestRequest.usedTokens } : context.latestRequest,
					categories: context.categories.map(category => ({ category: category.category, tokens: category.tokens })),
				}
			};
		},
		checkpoints: async (params) => {
			const result = await appServerRequest(connection, 'session/thread/checkpoints', params);
			return result.checkpoints.map((checkpoint) => ({
				itemId: checkpoint.itemId,
				turnId: checkpoint.turnId,
				sourceThreadId: checkpoint.sourceThreadId,
				files: checkpoint.workspace.type,
				...(checkpoint.workspace.type === 'unavailable'
					? { unavailableReason: checkpoint.workspace.reason }
					: {})
			}));
		},
		restoreMessage: async (params) => {
			const result = sessionThreadResult(
				await appServerRequest(
					connection,
					'session/request',
					sessionRequest(
						{ sessionId: params.sessionId, commandId: params.commandId },
						{
							type: 'restoreMessage',
							threadId: params.threadId,
							itemId: params.itemId,
							boundary: params.boundary,
							...(params.historyOnly && { historyOnly: true }),
							title: params.title
						}
					)
				)
			);
			return { sessionId: result.session.sessionId, threadId: result.threadId };
		},
		readTrace: (params) => appServerRequest(connection, 'session/trace/read', params),
		readTraceDiagnostics: (params) => appServerRequest(connection, 'session/trace/diagnostics/read', params),
		readTracePayload: (params) => appServerRequest(connection, 'session/trace/payload/read', params),
		readTraceGraph: (params) => appServerRequest(connection, 'session/trace/graph/read', params),
		startWireLog: async ({ captureId }) => { await appServerRequest(connection, 'diagnostics/wireLog/start', { captureId }); },
		stopWireLog: async ({ captureId }) => { await appServerRequest(connection, 'diagnostics/wireLog/stop', { captureId }); },
		readWireLog: async ({ captureId, after, limit }) => {
			try { return await appServerRequest(connection, 'diagnostics/wireLog/read', { captureId, after, limit }); }
			catch (error) {
				if (error instanceof AppServerRemoteError && error.errorName === 'ResourceNotFound') { throw new AgentWireLogCaptureUnavailableError(); }
				throw error;
			}
		},
		read: async (params) => {
			try {
				const result = await appServerRequest(connection, 'session/thread/read', params).catch(translateThreadReadError);
				return toThreadRead(result, remoteHost);
			} catch (error) {
				if (params.history?.type === 'before' && error instanceof AppServerRemoteError && error.errorName === 'InvalidParams') {
					throw new AgentThreadHistoryAnchorError(error.message, { cause: error });
				}
				throw error;
			}
		},
		configureAdvisor: async (params) => {
			const result = await appServerRequest(
				connection,
				'session/request',
				sessionRequest(params, {
					type: 'configureAdvisor',
					threadId: params.threadId,
					expectedSequence: params.expectedSequence,
					selection: params.selection
				})
			);
			if (result.type !== 'advisorConfigured')
				throw new Error(`Expected advisor configuration result, received ${result.type}.`);
			return result.value;
		},
		subscribe: async (params) => {
			const result = await appServerRequest(connection, 'session/thread/subscribe', params).catch(translateThreadReadError);
			return { ...toThreadRead(result, remoteHost), updates: result.updates.map(toThreadUpdate) };
		},
		unsubscribe: (params) => voidResult(appServerRequest(connection, 'session/thread/unsubscribe', params))
	};
}

/** Normalize the persisted queue snapshot once at the protocol boundary. */
function queuedMessage(value: QueuedMessageDto): QueuedMessage {
	const deepSearch = value.request.input.find(item => item.type === 'toolSelection' && item.deepSearch);
	return {
		...(deepSearch && { deepSearch: true }),
		...(value.request.steerTurn ? { steerTurnId: value.request.steerTurn } : {}),
		sessionId: value.request.sessionId, threadId: value.request.threadId, commandId: value.request.commandId,
		revision: value.revision, status: value.status, execution: value.request.taskCommand ?? 'agent',
		text: value.request.input.flatMap(item => item.type === 'text' ? [item.text] : []).join(''),
		contextCount: value.request.input.filter(item => item !== deepSearch && item.type !== 'text' && !(item.type === 'context' && isPreferredNameContext(item))).length,
		turnId: value.turnId ?? undefined, error: value.error ?? undefined,
	};
}

function queueFailure(error: unknown): never {
	if (error instanceof AppServerRemoteError && ['QueueNotFound', 'QueueConflict', 'QueueBusy'].includes(error.errorName)) {
		throw new AgentQueueConflictError(localize('chat.queue.conflict', 'This queued message changed or has already started. Choose it again from the queue.'));
	}
	throw error;
}

export function createAppServerAgentTurnService(connection: AppServerProtocolClient, snapshots?: IAgentHostResourceService): IAgentTurnService {
	return {
		_serviceBrand: undefined,
		onDidChangeQueue: Event.any<{ readonly sessionId: string; readonly threadId?: string; } | void>((listener, thisArgs) => connection.onNotification(event => {
			if (event.method === 'queue/changed') listener.call(thisArgs, event.params.target);
		})),
		enqueue: (params, signal) =>
			withHostResourceInput(connection, snapshots, params.input, input => appServerRequest(connection, 'queue/enqueue', { ...params, input }), signal).then(queuedMessage),
		listQueued: (params) =>
			appServerRequest(connection, 'queue/list', params).then((result) => ({
				messages: result.messages.map(queuedMessage)
			})),
		editQueued: (params, action, commandInterpretation) => appServerRequest(connection, 'queue/edit', { ...params, ...(commandInterpretation && { commandInterpretation }), action: action.type === 'send' ? { type: 'send', turnId: action.turnId ?? null } : action }).then(queuedMessage).catch(queueFailure),
		cancelQueued: params => appServerRequest(connection, 'queue/cancel', params).then(queuedMessage).catch(queueFailure),
		start: (params, signal) =>
			withHostResourceInput(connection, snapshots, params.input, input => appServerRequest(
				connection,
				'session/request',
				sessionRequest(params, {
					type: 'startTurn',
					commandInterpretation: params.commandInterpretation,
					threadId: params.threadId,
					expectedSequence: params.expectedSequence,
					approvalMode: params.approvalMode,
					model: params.model,
					modelRouting: params.modelRouting,
					reasoningEffort: params.reasoningEffort,
					toolMode: params.toolMode,
					input
				})
			), signal).then(turnStartResult),
		askInline: (params, signal) =>
			withHostResourceInput(connection, snapshots, params.input, async input => {
				const result = sessionThreadResult(await appServerRequest(connection, 'session/request', sessionRequest(params, {
					type: 'askInline', parentThreadId: params.threadId, sourceTurnId: params.sourceTurnId, followUpThreadId: params.followUpThreadId,
					selection: params.selection, approvalMode: params.approvalMode ?? undefined, model: params.model ?? undefined,
					modelRouting: params.modelRouting, reasoningEffort: params.reasoningEffort ?? undefined, input,
				})));
				if (result.session.sessionId !== params.sessionId) throw new Error(localize('chat.operation.wrongIdentity', 'The server returned a different session. Refresh before trying again.'));
				return { sessionId: result.session.sessionId, threadId: result.threadId };
			}, signal),
		startReview: (params) => {
			// The protocol's custom target supports an index-only review without
			// misrepresenting it as a review of the entire working tree.
			const target = params.target.type === 'stagedChanges'
				? { type: 'custom' as const, instructions: localize('scm.review.stagedInstructions', 'Review only staged changes in the Git index (git diff --cached). Read the staged file contents from the index when needed. Exclude unstaged and untracked changes, including unstaged edits to partially staged files. Do not modify files or the index.') }
				: params.target;
			return appServerRequest(connection, 'session/request', sessionRequest(params, {
				type: 'startReview', threadId: params.threadId,
				expectedSequence: params.expectedSequence, target,
			})).then(turnStartResult);
		},
		consultAdvisor: (params) =>
			appServerRequest(
				connection,
				'session/request',
				sessionRequest(params, {
					type: 'consultAdvisor',
					threadId: params.threadId,
					expectedSequence: params.expectedSequence,
					question: params.question
				})
			).then(turnStartResult),
		compact: (params) =>
			appServerRequest(
				connection,
				'session/request',
				sessionRequest(params, {
					type: 'compactContext',
					threadId: params.threadId,
					expectedSequence: params.expectedSequence,
					retentionPrompt: params.retentionPrompt
				})
			).then(turnStartResult),
		steer: (params, signal) =>
			withHostResourceInput(connection, snapshots, params.input, input => appServerRequest(
				connection,
				'session/request',
				sessionRequest(params, {
					type: 'steerTurn',
					threadId: params.threadId,
					expectedSequence: params.expectedSequence,
					turnId: params.turnId,
					input
				})
			), signal).then(turnSteerResult),
		interrupt: (params) =>
			appServerRequest(
				connection,
				'session/request',
				sessionRequest(params, {
					type: 'interruptTurn',
					threadId: params.threadId,
					expectedSequence: params.expectedSequence,
					turnId: params.turnId
				})
			).then(turnInterruptResult),
		resolveInteraction: (params) =>
			appServerRequest(
				connection,
				'session/request',
				sessionRequest(params, params.response.type === 'cancelUserInput' ? {
					type: 'cancelUserInput',
					threadId: params.threadId,
					turnId: params.turnId,
					requestId: params.requestId
				} : {
					type: 'resolveInteraction',
					threadId: params.threadId,
					expectedSequence: params.expectedSequence,
					turnId: params.turnId,
					requestId: params.requestId,
					response: toAgentResponse(params.response)
				})
			).then(turnInteractionResolveResult)
	};
}

function sessionRequest(params: SessionMutationParams, request: SessionRequest): SessionRequestParams {
	return { sessionId: params.sessionId, commandId: params.commandId, request };
}

function sessionResult(result: SessionRequestResult): SessionResultDto {
	if (result.type !== 'session') throw new Error(`Expected Session result, received ${result.type}.`);
	return result.value;
}

function sessionThreadResult(result: SessionRequestResult): SessionThreadResultDto {
	if (result.type !== 'thread') throw new Error(`Expected Thread result, received ${result.type}.`);
	return result.value;
}

function turnStartResult(result: SessionRequestResult): TurnStartResult {
	if (result.type !== 'turn') throw new Error(`Expected Turn result, received ${result.type}.`);
	return result.value;
}

function turnInterruptResult(result: SessionRequestResult): TurnInterruptResult {
	if (result.type !== 'turnInterrupt') throw new Error(`Expected Turn interrupt result, received ${result.type}.`);
	return result.value;
}

function turnSteerResult(result: SessionRequestResult): TurnSteerResult {
	if (result.type !== 'turnSteer') throw new Error(`Expected Turn steer result, received ${result.type}.`);
	return result.value;
}

function turnInteractionResolveResult(result: SessionRequestResult): TurnInteractionResolveResult {
	if (result.type !== 'interaction') throw new Error(`Expected interaction result, received ${result.type}.`);
	return result.value;
}

function toThread(thread: ThreadDto, remoteHost?: string | { readonly authority: string; }): Thread {
	return {
		agentId: thread.agentId,
		origin:
			thread.origin.type === 'message'
				? {
					type: 'message',
					parentThreadId: thread.origin.parentThreadId,
					parentSequence: thread.origin.parentSequence,
					itemId: thread.origin.itemId,
					boundary: thread.origin.boundary
				}
				: { ...thread.origin },
		sessionId: thread.sessionId,
		threadId: thread.threadId,
		title: thread.title,
		status: thread.status,
		sequence: thread.sequence,
		goal: thread.goal ? { ...thread.goal } : thread.goal,
		advisor: thread.advisor,
		usage: {
			modelInvocations: thread.usage.modelInvocations,
			inputTokens: { ...thread.usage.inputTokens },
			outputTokens: { ...thread.usage.outputTokens },
			cachedInputTokens: { ...thread.usage.cachedInputTokens },
			cacheWriteInputTokens: { ...thread.usage.cacheWriteInputTokens },
			reasoningTokens: { ...thread.usage.reasoningTokens }
		},
		turns: thread.turns.map((turn) => ({
			turnId: turn.turnId,
			directory: toExecutionTarget(turn.directory, remoteHost),
			kind: turn.kind,
			status: turn.status,
			execution: turn.instructions?.taskCommand ?? 'agent',
			...(turn.instructions?.shared?.some(note => note.owner === 'core' && note.id === 'managed-restart') ? { resumedAfterRestart: true } : {}),
			...(turn.toolProfile?.requested?.deepSearch && { deepSearch: true }),
			approvalMode: turn.approvalMode,
			startedToolCallIds: turn.startedToolCallIds ? [...turn.startedToolCallIds] : turn.startedToolCallIds,
			pendingInteraction: turn.pendingInteraction ? {
				requestId: turn.pendingInteraction.requestId,
				itemId: turn.pendingInteraction.itemId,
				kind: turn.pendingInteraction.kind,
				deadline: turn.pendingInteraction.deadline ? { ...turn.pendingInteraction.deadline } : turn.pendingInteraction.deadline,
			} : turn.pendingInteraction,
			model: turn.model ? { ...turn.model } : turn.model,
			modelRouting: turn.modelRouting,
			reasoningEffort: turn.reasoningEffort,
			plan: turn.plan
				? {
					explanation: turn.plan.explanation,
					steps: turn.plan.steps.map((step) => ({ ...step }))
				}
				: turn.plan,
			usage: {
				modelInvocations: turn.usage.modelInvocations,
				inputTokens: { ...turn.usage.inputTokens },
				outputTokens: { ...turn.usage.outputTokens },
				cachedInputTokens: { ...turn.usage.cachedInputTokens },
				cacheWriteInputTokens: { ...turn.usage.cacheWriteInputTokens },
				reasoningTokens: { ...turn.usage.reasoningTokens }
			},
			items: turn.items.map(toThreadItem),
			error: turn.error ? { ...turn.error } : turn.error
		}))
	};
}

/** Strip transport-only approval fields and detach nested request payloads from the wire frame. */
function toTurnInteraction(interaction: import('../../../../../.build/protocol/typescript/index.js').TurnInteraction): TurnInteraction {
	const request = interaction.request;
	return {
		requestId: interaction.requestId,
		itemId: interaction.itemId,
		deadline: interaction.deadline ? { ...interaction.deadline } : interaction.deadline,
		request: request.type === 'toolResultReview'
			? { type: 'toolResultReview', request: { toolCallId: request.request.toolCallId, toolName: request.request.toolName, review: { ...request.request.review, content: request.request.review.content.map(toChatContentPart) } } }
			: request.type === 'approval'
				? {
					type: 'approval', request: {
						reason: request.request.reason,
						allowedDecisions: request.request.allowedDecisions ? [...request.request.allowedDecisions] : undefined,
						command: request.request.command ? { ...request.request.command, arguments: [...request.request.command.arguments] } : request.request.command,
						sessionCommandPrefix: request.request.sessionCommandPrefix ? { ...request.request.sessionCommandPrefix, arguments: [...request.request.sessionCommandPrefix.arguments] } : request.request.sessionCommandPrefix,
						sandboxDenial: request.request.sandboxDenial ? structuredClone(request.request.sandboxDenial) : request.request.sandboxDenial,
						riskAssessment: request.request.riskAssessment ? { riskLevel: request.request.riskAssessment.riskLevel, reason: request.request.riskAssessment.reason } : request.request.riskAssessment,
						capabilities: request.request.capabilities.map(capability => ({ ...capability })),
					}
				}
				: request.type === 'permissions'
					? { type: 'permissions', request: structuredClone(request.request) }
					: request.type === 'userInput'
						? {
							type: 'userInput', request: {
								...request.request, questions: request.request.questions.map(question => ({
									...question,
									...(question.id === 'ash.computerUse.window' && !question.allowFreeForm ? {
										header: localize('chat.computerUse.windowHeader', 'Computer Use'),
										question: localize('chat.computerUse.windowQuestion', 'Select a window for this turn. Depending on the window access setting, the agent can view or control it.'),
									} : undefined),
									required: question.required ?? true,
									options: question.options?.map(option => ({ ...option })),
								}))
							}
						}
						: { type: 'dynamicTool', call: { ...request.call, arguments: structuredClone(request.call.arguments) } },
	};
}

function toThreadUpdate(update: ThreadUpdateEnvelopeDto): ThreadUpdateEnvelope {
	return {
		sessionId: update.sessionId,
		threadId: update.threadId,
		durableSequence: update.durableSequence,
		streamCursor: update.streamCursor ? { ...update.streamCursor } : update.streamCursor,
		update: toThreadUpdateValue(update.update)
	};
}

function toThreadUpdateValue(update: ThreadUpdateEnvelopeDto['update']): ThreadUpdate {
	switch (update.type) {
		case 'committed': {
			const event = update.event;
			if (event.type === 'toolExecutionStarted')
				return { type: 'committed', event: { type: event.type, turnId: event.turnId, toolCallId: event.toolCallId } };
			if (event.type === 'interactionRequested')
				return { type: 'committed', event: { type: event.type, interaction: toTurnInteraction(event.interaction) } };
			if (event.type === 'interactionResolved' || event.type === 'interactionCancelled')
				return { type: 'committed', event: { type: event.type, turnId: event.turnId, requestId: event.requestId } };
			if (event.type === 'turnCompleted' || event.type === 'turnFailed' || event.type === 'turnInterrupted')
				return { type: 'committed', event: { type: event.type, turnId: event.turnId } };
			return { type: 'committed', event: { type: event.type } };
		}
		case 'itemStarted':
			return { type: 'itemStarted', item: toThreadItem(update.item) };
		case 'itemDelta':
			return { type: 'itemDelta', itemId: update.itemId, delta: { ...update.delta } };
		case 'toolOutputDelta':
			return {
				type: 'toolOutputDelta',
				turnId: update.turnId,
				toolCallId: update.toolCallId,
				stream: update.stream,
				text: update.text
			};
	}
}

function translateThreadReadError(error: unknown): never {
	if (error instanceof AppServerRemoteError && error.errorName === 'ThreadNotFound') {
		throw new AgentThreadNotFoundError(error.message, { cause: error });
	}
	throw error;
}

function toThreadRead(result: SessionThreadReadResultDto, remoteHost?: string | { readonly authority: string; }): ThreadRead {
	const thread = toThread(result.thread, remoteHost);
	const boundary = result.history;
	return {
		thread,
		directory: toExecutionTarget(result.directory, remoteHost),
		transcript: toThreadTranscriptSnapshot(result.transcript, thread, boundary?.toolResultPreviews),
		...(boundary ? {
			history: {
				hasOlderTurns: boundary.hasOlderTurns,
				...(boundary.oldestTurnId === undefined ? {} : { oldestTurnId: boundary.oldestTurnId }),
			},
		} : {}),
	};
}

function toThreadTranscriptSnapshot(
	snapshot: ThreadTranscriptSnapshotDto,
	thread: Thread,
	previews?: readonly ToolResultPreviewDto[],
): ThreadTranscriptSnapshot {
	// The index lives only for this conversion and contains domain items from the same
	// durable snapshot. Share immutable text, never mutable Item shells or transport
	// objects. A later streaming revision still owns its independently converted text.
	const turns = snapshot.sessionId === thread.sessionId && snapshot.threadId === thread.threadId && snapshot.durableSequence === thread.sequence
		? new Map(thread.turns.map(turn => [turn.turnId, new Map(turn.items.map(item => [item.itemId, item]))]))
		: undefined;
	const resultPreviews = previews?.length ? new Map(previews.map(preview => [JSON.stringify([preview.turnId, preview.itemId]), preview.itemOrdinal])) : undefined;
	return {
		sessionId: snapshot.sessionId,
		threadId: snapshot.threadId,
		durableSequence: snapshot.durableSequence,
		revision: snapshot.revision,
		entries: snapshot.entries.map(entry => {
			const converted = toThreadTranscriptEntry(entry);
			if (converted.type !== 'item' || converted.transient) return converted;
			const canonical = turns?.get(converted.turnId)?.get(converted.item.itemId);
			if (canonical?.type !== converted.item.type || canonical.turnId !== converted.turnId || converted.item.turnId !== converted.turnId) return converted;
			if (canonical.type === 'toolResult' && converted.item.type === 'toolResult') {
				const itemOrdinal = resultPreviews?.get(JSON.stringify([converted.turnId, converted.item.itemId]));
				if (itemOrdinal !== undefined) {
					return { ...converted, item: { ...converted.item, text: canonical.text, outputPreview: { itemOrdinal } } };
				}
			}
			if ('text' in canonical && 'text' in converted.item && canonical.text === converted.item.text) {
				return { ...converted, item: { ...converted.item, text: canonical.text } };
			}
			return converted;
		})
	};
}

function toThreadTranscriptUpdate(update: ThreadTranscriptUpdateEnvelopeDto): ThreadTranscriptUpdateEnvelope {
	return {
		sessionId: update.sessionId,
		threadId: update.threadId,
		durableSequence: update.durableSequence,
		revision: update.revision,
		changes: update.changes.map((change) => {
			switch (change.type) {
				case 'upsert':
					return { type: 'upsert', entry: toThreadTranscriptEntry(change.entry) };
				case 'remove':
					return { type: 'remove', entryIds: [...change.entryIds] };
				case 'clearTransient':
					return { type: 'clearTransient' };
			}
		})
	};
}

function toThreadTranscriptEntry(entry: ThreadTranscriptEntryDto): ThreadTranscriptEntry {
	switch (entry.type) {
		case 'voiceTranscript': return { type: 'voiceTranscript', entryId: entry.entryId, transcript: { itemId: entry.transcript.itemId, voiceSessionId: entry.transcript.voiceSessionId, mediaEpoch: entry.transcript.mediaEpoch, speaker: entry.transcript.speaker, text: entry.transcript.text, startMs: entry.transcript.startMs, endMs: entry.transcript.endMs, afterItemId: entry.transcript.afterItemId } };
		case 'skillLoad':
			return {
				type: 'skillLoad', entryId: entry.entryId, turnId: entry.turnId,
				skill: { name: entry.skill.id.name, source: entry.skill.id.source, reason: entry.skill.reason },
			};
		case 'hookRun':
			return {
				type: 'hookRun',
				entryId: entry.entryId,
				turnId: entry.turnId,
				run: { ...entry.run, status: { ...entry.run.status } }
			};
		case 'item':
			return {
				type: 'item',
				entryId: entry.entryId,
				turnId: entry.turnId,
				item: toThreadItem(entry.item),
				transient: entry.transient,
				...(entry.timestamp != null && Number.isFinite(new Date(entry.timestamp).getTime()) ? { timestamp: entry.timestamp } : {}),
			};
		case 'turnPlan':
			return {
				type: 'turnPlan',
				entryId: entry.entryId,
				turnId: entry.turnId,
				plan: { explanation: entry.plan.explanation, steps: entry.plan.steps.map((step) => ({ ...step })) }
			};
		case 'turnError':
			return { type: 'turnError', entryId: entry.entryId, turnId: entry.turnId, error: { ...entry.error } };
		case 'toolOutput':
			return {
				type: 'toolOutput',
				entryId: entry.entryId,
				turnId: entry.turnId,
				toolCallId: entry.toolCallId,
				stream: entry.stream,
				text: entry.text
			};
	}
}

function toThreadItem(item: ThreadItemDto): ThreadItem {
	// Detach tool provenance and result content from transport values before Chat retains them.
	// Reads and notifications share this conversion.
	switch (item.type) {
		case 'agentMessage': return {
			...item,
			...(item.citations ? { citations: item.citations.map(citation => ({ ...citation })) } : {}),
		};
		case 'toolCall': {
			const binding = item.binding;
			return {
				...item,
				binding: binding ? {
					...binding,
					sourceChain: binding.sourceChain.map(source => ({ ...source })),
					caller: { ...binding.caller },
					activity: binding.activity?.type === 'command' ? { ...binding.activity, arguments: [...binding.activity.arguments] }
						: binding.activity ? { ...binding.activity } : binding.activity,
				} : binding,
			};
		}
		case 'toolResult': return {
			...item,
			content: item.content == null ? item.content : item.content.map(toChatContentPart),
		};
		default: return { ...item };
	}
}

function toChatContentPart(part: ContentPartDto): ChatContentPart {
	switch (part.type) {
		case 'artifact': {
			const artifact = part.artifact;
			const data = artifact.data;
			return {
				type: 'artifact', artifact: {
					...(artifact.presentation == null ? {} : { presentation: { ...artifact.presentation } }),
					mimeType: artifact.mimeType, contentDigest: artifact.contentDigest, truncated: artifact.truncated,
					...(artifact.resourceMetadata === undefined ? {} : { resourceMetadata: artifact.resourceMetadata }), source: { ...artifact.source },
					data: data.type === 'binary' ? { type: 'bytes', bytes: Uint8Array.from(data.bytes) }
						: data.type === 'json' ? { type: 'json', json: normalizeArtifactJson(data.json) } : { ...data },
				},
			};
		}
		case 'imageAttachment': return { ...part, attachment: { ...part.attachment } };
		case 'audioAttachment': return { ...part, attachment: { ...part.attachment } };
		default: return { ...part };
	}
}

function toAgentResponse(response: AgentResponse): AgentResponseDto {
	switch (response.type) {
		case 'toolResultReview':
			return { type: 'toolResultReview', response: { ...response.response } };
		case 'approval':
			return { type: 'approval', response: { ...response.response } };
		case 'permissions':
			return {
				type: 'permissions', response: {
					duration: response.response.duration,
					directories: response.response.directories.map(entry => ({ path: entry.path, permissions: [...entry.permissions] })),
					networkHosts: [...response.response.networkHosts],
				}
			};
		case 'userInput':
			return { type: 'userInput', response: { answers: { ...response.response.answers } } };
		case 'dynamicTool':
			return {
				type: 'dynamicTool',
				response: { ...response.response, content: response.response.content.map((output) => ({ ...output })) }
			};
	}
}

/** Backend-local paths belong to this connection's selected host in the Desktop domain. */
function toExecutionTarget(target: NonNullable<AgentSession['executionTarget']>, remoteHost?: string | { readonly authority: string; }): NonNullable<AgentSession['executionTarget']>;
function toExecutionTarget(target: AgentSession['executionTarget'], remoteHost?: string | { readonly authority: string; }): AgentSession['executionTarget'];
function toExecutionTarget(target: AgentSession['executionTarget'], remoteHost?: string | { readonly authority: string; }): AgentSession['executionTarget'] {
	if (remoteHost && target?.type === 'local') return typeof remoteHost === 'string' ? { type: 'ssh', host: remoteHost, root: target.root } : { type: 'remote', authority: remoteHost.authority, root: target.root };
	if (remoteHost && target?.type === 'provider') return { ...target, hostAuthority: (typeof remoteHost === 'string' ? createSshRemoteAuthority(remoteHost).authority : remoteHost.authority) };
	return target ? { ...target } : target;
}

function toBackendExecutionTarget(target: SessionCreateParams['executionTarget'], remoteHost?: string | { readonly authority: string; }): SessionCreateParamsDto['executionTarget'] {
	if (target?.type === 'provider') {
		if (target.hostAuthority !== (remoteHost && (typeof remoteHost === 'string' ? createSshRemoteAuthority(remoteHost).authority : remoteHost.authority))) throw new Error(localize('agentHost.foreignRuntime', 'Session runtime belongs to another host.'));
		return { type: 'provider', providerId: target.providerId, workspace: target.workspace, root: target.root };
	}
	if (target?.type === 'remote') {
		if (!remoteHost || typeof remoteHost === 'string' || target.authority !== remoteHost.authority) throw new Error(localize('agentHost.foreignWorkspace', 'Workspace belongs to another host.'));
		return { type: 'local', root: target.root };
	}
	return remoteHost && target?.type === 'ssh' && target.host === remoteHost ? { type: 'local', root: target.root } : target;
}

function toSessionResult(result: SessionResultDto, remoteHost?: string | { readonly authority: string; }): SessionResult {
	return {
		...(result.resourceStops ? { resourceStops: result.resourceStops } : {}),
		session: toAgentSession(result.session, remoteHost),
		agentTree: { roots: result.agentTree.roots.map(toAgentExecutionNode) }
	};
}

function toAgentSession(session: SessionDto, remoteHost?: string | { readonly authority: string; }): AgentSession {
	return {
		sessionId: session.sessionId,
		access: session.access,
		...(session.source ? { source: session.source } : {}),
		title: session.title,
		status: session.status,
		executionTarget: toExecutionTarget(session.executionTarget, remoteHost),
		model: session.model ? { ...session.model } : session.model,
		manager: { ...session.manager },
		threads: session.threads.map((thread) => ({
			threadId: thread.threadId,
			title: thread.title,
			createdAtUnixMs: thread.createdAtUnixMs,
			lastActivityAtUnixMs: thread.lastActivityAtUnixMs ?? undefined,
			...(thread.recap != null ? { recap: thread.recap } : {}),
			...(thread.origin?.type === 'sideChat' || thread.origin?.type === 'rewind' ? { origin: { ...thread.origin } } : {}),
			status: thread.status,
			parentThreadId: thread.parentThreadId,
			forkedFromId: thread.forkedFromId,
			manager: thread.manager ? { ...thread.manager } : thread.manager
		}))
	};
}

function toAgentExecutionNode(node: AgentNodeDto): AgentExecutionNode {
	return {
		threadId: node.threadId,
		threadSequence: node.threadSequence,
		title: node.title,
		origin: node.origin ? { ...node.origin } : undefined,
		parentThreadId: node.parentThreadId,
		forkedFromId: node.forkedFromId,
		executionStatus: node.executionStatus,
		currentTurnId: node.currentTurnId,
		waitingReason: node.waitingReason,
		usage: {
			modelInvocations: node.usage.modelInvocations,
			inputTokens: { ...node.usage.inputTokens },
			outputTokens: { ...node.usage.outputTokens },
			cachedInputTokens: { ...node.usage.cachedInputTokens },
			cacheWriteInputTokens: { ...node.usage.cacheWriteInputTokens },
			reasoningTokens: { ...node.usage.reasoningTokens }
		},
		goal: node.goal ? { ...node.goal } : node.goal,
		role: node.role ? { name: node.role.name, selectionReason: node.role.selectionReason } : node.role,
		result: node.result ? { status: node.result.status, summary: node.result.summary } : node.result,
		joins: node.joins?.map((join) => ({ status: join.status })),
		children: node.children?.map(toAgentExecutionNode)
	};
}


function normalizeArtifactJson(json: string): string {
	JSON.parse(json);
	return json;
}

/** Media resources remain attached to their original connection and are never restarted implicitly. */
export class AppServerAgentVoiceService extends Disposable implements IAgentVoiceService {
	declare readonly _serviceBrand: undefined;
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private readonly tasks = this._register(new Emitter<AgentVoiceTaskRequest>());
	public readonly onDidRequestTask = this.tasks.event;
	private readonly device = generateUuid();
	private resource: string | undefined;
	private source: AgentVoiceSource | undefined;
	private current: AgentVoiceSessionState | undefined;
	private starting: { readonly operationId: string; readonly generation: number; readonly promise: Promise<VoiceStatus>; readonly cancel: () => Promise<void>; } | undefined;
	public get state(): AgentVoiceSessionState | undefined { return this.current; }
	private inputQueue: Promise<void> = Promise.resolve();
	private inputCounter = 0;
	private hold: { readonly id: string; readonly resourceId: string; readonly epoch: number; renew?: ReturnType<typeof setInterval>; } | undefined;
	public static isSupported(client: AppServerProtocolClient): boolean { return client.capabilities?.contracts.voiceConversation?.version === 2; }
	public get isAvailable(): boolean { return !this.isDisposed && this.client.state === 'ready' && AppServerAgentVoiceService.isSupported(this.client); }

	constructor(private readonly client: AppServerProtocolClient, private readonly requestHostMicrophoneAccess?: () => Promise<boolean>) {
		super();
		this._register(client.onNotification(notification => {
			if (notification.method === 'voice/changed') this.accept(notification.params);
			else if (notification.method === 'voice/delegation') {
				const request = notification.params;
				if (request.resourceId === this.resource && request.sessionId === this.source?.sessionId && request.threadId === this.source.threadId && request.mediaEpoch === this.current?.mediaEpoch && this.current.state === 'connected') this.tasks.fire({ resourceId: request.resourceId, sessionId: request.sessionId, threadId: request.threadId, mediaEpoch: request.mediaEpoch, delegationId: request.delegationId, commandId: request.commandId, transcript: request.transcript });
			}
		}));
		this._register(client.onStateChange(state => {
			if (state !== 'ready') { this.clearHold(); this.resource = undefined; this.source = undefined; this.current = undefined; }
			this.changed.fire();
		}));
	}

	public async requestMicrophoneAccess(): Promise<void> {
		if (this.requestHostMicrophoneAccess && !await this.requestHostMicrophoneAccess()) {
			throw new Error(isMacintosh
				? localize('chat.voice.microphoneDeniedMac', 'Microphone access was denied. In System Settings, open Privacy & Security, select Microphone, and enable access for Ash. Then try again.')
				: localize('chat.voice.microphoneDenied', 'Microphone access was denied. Allow Ash to use the microphone in your system settings, then try again.'));
		}
	}

	public async getOptions(): Promise<readonly AgentVoiceConnectionChoice[]> {
		this.assertAvailable();
		const generation = this.client.generation;
		const result = await this.client.request(APP_SERVER_METHODS['voice/options'], {});
		if (this.isDisposed || generation !== this.client.generation) throw canceled();
		return result.connections.map(connection => ({ connectionId: connection.connectionId, name: connection.name, defaultModel: connection.defaultModel, models: connection.models.map(model => ({ modelId: model.modelId, defaultVoice: model.defaultVoice, voices: [...model.voices] })) }));
	}

	public async start(source: AgentVoiceSource, selection: AgentVoiceSelection, signal?: AbortSignal): Promise<AgentVoiceSessionState> {
		this.assertAvailable();
		if (signal?.aborted) throw canceled();
		if (this.starting || this.current && !['ended', 'failed'].includes(this.current.state)) throw new Error(localize('chat.voice.alreadyActive', 'Stop the current voice chat first.'));
		const generation = this.client.generation;
		const resourceId = generateUuid(); const operationId = generateUuid();
		this.resource = resourceId; this.source = { ...source }; this.current = undefined;
		let cancellation: Promise<void> | undefined;
		const cancel = (): Promise<void> => {
			if (this.client.generation !== generation) return Promise.resolve();
			return cancellation ??= this.client.request(APP_SERVER_METHODS['voice/start/cancel'], { operationId }).then(() => undefined, () => undefined);
		};
		const onAbort = () => { void cancel(); };
		signal?.addEventListener('abort', onAbort, { once: true });
		const promise = this.client.request(APP_SERVER_METHODS['voice/start'], {
			resourceId, operationId, deviceId: this.device, sessionId: source.sessionId, threadId: source.threadId, connectionId: selection.connectionId, modelId: selection.modelId ?? null, voice: selection.voice ?? null, locale: getNLSLanguage() || 'en', inputMode: 'openMic', muted: false,
			taskLabels: {
				queued: localize('chat.voice.task.queued', 'Your voice request is queued in Chat.'),
				running: localize('chat.voice.task.running', 'I am working on your request in Chat.'),
				waiting: localize('chat.voice.task.waiting', 'Your request is waiting for your response in Chat.'),
				completed: localize('chat.voice.task.completed', 'Your request in Chat has completed.'),
				failed: localize('chat.voice.task.failed', 'Your request in Chat could not complete.'),
				stopped: localize('chat.voice.task.stopped', 'Your request in Chat has stopped.'),
				rejected: localize('chat.voice.task.rejected', 'The host could not accept this voice request.'),
			}
		});
		const pending = { operationId, generation, promise, cancel }; this.starting = pending;
		if (signal?.aborted) cancel();
		try {
			const status = await promise;
			if (this.isDisposed || generation !== this.client.generation || this.resource !== resourceId) throw canceled();
			this.accept(status);
			if (signal?.aborted) { await this.stop(); throw canceled(); }
			const current = this.state;
			if (current?.state !== 'connected') throw new Error(localize('chat.voice.startFailed', 'Could not start the voice chat: {0}', current?.error ?? current?.state ?? status.state));
			return current;
		} catch (error) {
			if (signal?.aborted || this.isDisposed || generation !== this.client.generation) throw canceled();
			throw error;
		} finally { signal?.removeEventListener('abort', onAbort); if (this.starting === pending) this.starting = undefined; }
	}

	public async stop(): Promise<void> {
		this.clearHold();
		const generation = this.client.generation;
		const starting = this.starting;
		if (starting && starting.generation === generation) {
			await starting.cancel();
			try { this.accept(await starting.promise); } catch { return; }
		}
		const current = this.current;
		if (!current || current.state === 'ended' || current.state === 'failed' || this.client.state !== 'ready') return;
		const status = await this.client.request(APP_SERVER_METHODS['voice/stop'], { resourceId: current.resourceId, mediaEpoch: current.mediaEpoch, operationId: generateUuid() });
		if (generation === this.client.generation) this.accept(status);
	}

	public async interrupt(): Promise<void> {
		this.clearHold();
		const current = this.current;
		if (!current || current.state !== 'connected') return;
		const generation = this.client.generation;
		const status = await this.client.request(APP_SERVER_METHODS['voice/interrupt'], { resourceId: current.resourceId, mediaEpoch: current.mediaEpoch, operationId: generateUuid() });
		if (generation === this.client.generation) this.accept(status);
	}

	public async rejectTask(request: AgentVoiceTaskRequest): Promise<void> {
		if (this.current?.resourceId !== request.resourceId || this.current.mediaEpoch !== request.mediaEpoch || this.current.state !== 'connected') return;
		await this.client.request(APP_SERVER_METHODS['voice/delegation/reject'], { resourceId: request.resourceId, mediaEpoch: request.mediaEpoch, delegationId: request.delegationId });
	}

	public setMuted(muted: boolean): Promise<void> { this.clearHold(); return this.input({ type: 'mute', muted }); }
	public setInputMode(mode: AgentVoiceSessionState['inputMode']): Promise<void> { this.clearHold(); return this.input({ type: 'mode', mode }); }
	public async pttDown(id: string): Promise<void> {
		const state = this.current;
		if (!state || state.state !== 'connected' || state.muted || state.inputMode !== 'pushToTalk') return;
		if (this.hold?.id === id) return;
		this.clearHold();
		const hold = { id, resourceId: state.resourceId, epoch: state.mediaEpoch, renew: undefined as ReturnType<typeof setInterval> | undefined };
		this.hold = hold;
		try {
			await this.input({ type: 'hold', id });
			if (this.hold !== hold) return;
			let renewing = false;
			hold.renew = setInterval(() => {
				if (this.hold !== hold || renewing) return;
				renewing = true;
				void this.input({ type: 'renew', id }).then(() => {
					if (this.hold === hold && !this.current?.listening) this.clearHold();
				}, () => { if (this.hold === hold) { this.clearHold(); void this.input({ type: 'release', id }).catch(() => undefined); } }).finally(() => { renewing = false; });
			}, 500);
		} catch (error) { if (this.hold === hold) this.clearHold(); throw error; }
	}
	public pttUp(id: string): Promise<void> {
		if (this.hold?.id === id) this.clearHold();
		return this.input({ type: 'release', id });
	}
	private clearHold(): void { if (this.hold?.renew !== undefined) clearInterval(this.hold.renew); this.hold = undefined; }
	private input(control: { readonly type: 'mute'; readonly muted: boolean; } | { readonly type: 'mode'; readonly mode: AgentVoiceSessionState['inputMode']; } | { readonly type: 'hold' | 'release' | 'renew'; readonly id: string; }): Promise<void> {
		const source = this.current;
		const generation = this.client.generation;
		if (!source || source.state !== 'connected') return Promise.resolve();
		const operation = this.inputQueue.catch(() => undefined).then(async () => {
			const current = this.current;
			if (this.isDisposed || this.client.generation !== generation || current?.resourceId !== source.resourceId || current.mediaEpoch !== source.mediaEpoch || current.state !== 'connected') throw canceled();
			const inputSequence = this.inputCounter = Math.max(this.inputCounter, current.inputSequence) + 1;
			const status = await this.client.request(APP_SERVER_METHODS['voice/input'], { resourceId: source.resourceId, mediaEpoch: source.mediaEpoch, inputSequence, control });
			if (generation === this.client.generation) this.accept(status);
		});
		this.inputQueue = operation;
		return operation;
	}

	protected override disposeCore(): void { void this.stop().catch(() => undefined); super.disposeCore(); }
	private assertAvailable(): void { if (!this.isAvailable) throw new Error(localize('chat.voice.unavailable', 'Voice chat is unavailable in this host.')); }
	private accept(status: VoiceStatus): void {
		if (this.isDisposed || status.resourceId !== this.resource || status.sessionId !== this.source?.sessionId || status.threadId !== this.source.threadId) return;
		if (this.current && (status.mediaEpoch < this.current.mediaEpoch || status.mediaEpoch === this.current.mediaEpoch && status.sequence <= this.current.sequence)) return;
		if (this.hold && (status.mediaEpoch !== this.hold.epoch || status.state !== 'connected' || status.muted || status.inputMode !== 'pushToTalk')) this.clearHold();
		this.current = { resourceId: status.resourceId, sessionId: status.sessionId, threadId: status.threadId, mediaEpoch: status.mediaEpoch, sequence: status.sequence, state: status.state, inputMode: status.inputMode, muted: status.muted, listening: status.listening, inputSequence: status.inputSequence, usageMilliseconds: status.usageMilliseconds, ...(status.error ? { error: status.error } : {}) };
		this.changed.fire();
	}
}


async function withHostResourceInput<T>(connection: AppServerProtocolClient, snapshots: IAgentHostResourceService | undefined, input: readonly AgentInput[], operation: (input: InputItem[]) => Promise<T>, signal?: AbortSignal): Promise<T> {
	if (signal) { throwIfCancelled(signal); }
	const converted: InputItem[] = input.map(item => item.type === 'toolSelection'
		? { type: item.type, disabled: item.disabled, ...(item.deepSearch && { deepSearch: true }), ...(item.artifact && { artifact: item.artifact }), ...(item.allowed && { scope: { tools: item.allowed, sets: [], categories: [] } }) }
		: { ...item });
	if (!snapshots || connection.capabilities?.contracts.hostResources?.version !== 1) { return operation(converted); }
	const generation = connection.generation;
	using leases = new DisposableStore();
	for (const [index, item] of input.entries()) {
		if (item.type !== 'context' || item.sourceUrl) { continue; }
		if (signal) { throwIfCancelled(signal); }
		const lease = await snapshots.createSnapshot(item.content);
		if (lease) {
			leases.add(lease);
			converted[index] = { type: 'hostResource', name: item.name, resource: lease.object };
		}
		// Own a late lease before observing cancellation, so teardown always releases it.
		if (signal) { throwIfCancelled(signal); }
		if (connection.state !== 'ready' || connection.generation !== generation) { throw canceled(); }
	}
	if (signal) { throwIfCancelled(signal); }
	return await operation(converted);
}

export function createDisconnectedAgentHostInputCompletionService(): IAgentHostInputCompletionService {
	return { _serviceBrand: undefined, onDidChangeConnection: Event.None, getTriggerCharacters: () => [], complete: async () => [] };
}

export function createAppServerAgentHostInputCompletionService(connection: AppServerProtocolClient): IAgentHostInputCompletionService {
	return {
		_serviceBrand: undefined,
		onDidChangeConnection: Event.any<void>((listener, thisArgs) => connection.onStateChange(() => listener.call(thisArgs))),
		getTriggerCharacters: () => connection.capabilities?.inputCompletions?.version === 1 ? connection.capabilities.inputCompletions.triggerCharacters : [],
		complete: async (request, signal) => {
			if (signal.aborted || connection.state !== 'ready') throw new CancellationError();
			if (connection.capabilities?.inputCompletions?.version !== 1) return [];
			const generation = connection.generation;
			let retired = false;
			using state = connection.onStateChange(value => { if (value !== 'ready') retired = true; });
			const current = () => !retired && connection.state === 'ready' && connection.generation === generation;
			const operationId = generateUuid();
			const result = appServerRequest(connection, 'chat/input/completions', {
				operationId, text: request.text, offset: request.offset, directories: request.directories.map(directory => directory.target),
				...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
				...(request.threadId === undefined ? {} : { threadId: request.threadId }),
			});
			let cancellation: Promise<unknown> | undefined;
			const cancel = () => {
				// Keep the original request until terminal acknowledgement. Never cancel on a replacement connection.
				if (current()) cancellation ??= appServerRequest(connection, 'chat/input/completions/cancel', { operationId });
				void cancellation?.catch(() => undefined);
			};
			signal.addEventListener('abort', cancel, { once: true });
			if (signal.aborted) cancel();
			try {
				const response = await result;
				if (signal.aborted || !current()) throw new CancellationError();
				return response.items.map(item => {
					if (!Number.isSafeInteger(item.start) || !Number.isSafeInteger(item.end) || item.start < 0 || item.start > item.end || item.end > request.text.length) throw new TypeError('Invalid input completion range');
					const value = item.value;
					if (value.kind === 'skill') {
						if (value.skill.version.type !== 'pinnedDigest') throw new TypeError('Input completion must pin its skill version');
						return { ...item, detail: item.detail ?? undefined, value: { kind: 'skill' as const, skill: { ...value.skill, version: value.skill.version } } };
					}
					if (value.kind === 'command') return { ...item, detail: item.detail ?? undefined, value };
					const directory = request.directories[value.directory];
					if (!directory || !value.path || value.path.startsWith('/') || value.path.includes('\\') || value.path.split('/').some(part => part === '..' || part === '.')) throw new TypeError('Invalid input completion resource');
					return { ...item, detail: item.detail ?? undefined, value: { kind: 'resource' as const, resource: URI.joinPath(directory.resource, value.path), isDirectory: value.isDirectory } };
				});
			} catch (error) {
				if (signal.aborted || !current() || error instanceof AppServerRemoteError && error.errorName === 'RequestCancelled') throw new CancellationError();
				throw error;
			} finally {
				signal.removeEventListener('abort', cancel);
				await cancellation?.catch(() => undefined);
			}
		},
	};
}

export function createDisconnectedTurnChangesApi(unavailable: UnavailableOperation): ITurnChangesApi {
	return {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		list: () => unavailable('turnChanges.list'),
		summary: () => unavailable('turnChanges.summary'),
		summaryFile: () => unavailable('turnChanges.summaryFile'),
		read: () => unavailable('turnChanges.read'),
		readFile: () => unavailable('turnChanges.readFile'),
		generateMessage: () => unavailable('turnChanges.generateMessage'),
		updateDraft: () => unavailable('turnChanges.updateDraft'),
		prepareCommit: () => unavailable('turnChanges.prepareCommit'),
		readCommit: () => unavailable('turnChanges.readCommit'),
		readCommitFile: () => unavailable('turnChanges.readCommitFile'),
		commit: () => unavailable('turnChanges.commit'),
		discardThread: () => unavailable('turnChanges.discardThread'),
	};
}

export function createAppServerTurnChangesApi(connection: AppServerProtocolClient): ITurnChangesApi {
	const changes = (result: { readonly changeSets: readonly TurnChangeSetSummaryDto[]; }) => ({ changeSets: result.changeSets.map(toSummary) });
	return {
		_serviceBrand: undefined,
		onDidChange: Event.any<TurnChangesUpdate>((listener, thisArgs) => connection.onNotification(event => {
			if (event.method === 'turnChanges/changed') listener.call(thisArgs, { sessionId: event.params.sessionId, threadId: event.params.threadId, ...changes(event.params) });
		})),
		list: params => appServerRequest(connection, 'turnChanges/list', params).then(changes),
		summary: async params => {
			const result = await appServerRequest(connection, 'turnChanges/summary', params);
			return {
				...result, statistics: { ...result.statistics }, warnings: [...result.warnings],
				repositories: result.repositories.map(repository => ({ repositoryId: repository.repositoryId, files: repository.files.map(file => ({ ...file })) })),
			};
		},
		summaryFile: async params => ({ ...await appServerRequest(connection, 'turnChanges/summaryFile', params) }),
		read: params => appServerRequest(connection, 'turnChanges/read', params).then(toDetails),
		readFile: async params => ({ ...await appServerRequest(connection, 'turnChanges/readFile', params) }),
		generateMessage: params => appServerRequest(connection, 'turnChanges/generateMessage', params).then(changes),
		updateDraft: params => appServerRequest(connection, 'turnChanges/updateDraft', params).then(changes),
		prepareCommit: params => appServerRequest(connection, 'turnChanges/prepareCommit', { ...params, selections: params.selections.map(selection => ({ ...selection, paths: [...selection.paths] })) }).then(toCommitPreview),
		readCommit: params => appServerRequest(connection, 'turnChanges/readCommit', params).then(toCommitPreview),
		readCommitFile: async params => ({ ...await appServerRequest(connection, 'turnChanges/readCommitFile', params) }),
		commit: params => appServerRequest(connection, 'turnChanges/commit', params).then(changes),
		discardThread: params => appServerRequest(connection, 'turnChanges/discardThread', params).then(changes),
	};
}

function toSummary(summary: TurnChangeSetSummaryDto): TurnChangeSetSummary {
	return {
		...summary, statistics: { ...summary.statistics },
		dependencies: [...summary.dependencies], externalDependencyPaths: [...summary.externalDependencyPaths],
		warnings: [...summary.warnings], conflictPaths: [...summary.conflictPaths], committedPaths: [...summary.committedPaths],
	};
}

function toDetails(details: TurnChangesReadResult): TurnChangeDetails {
	return { ...details, summary: toSummary(details.summary), files: details.files.map(file => ({ ...file })) };
}

function toCommitPreview(preview: TurnChangesPrepareCommitResult): TurnCommitPreview {
	return { ...preview, files: preview.files.map(file => ({ ...file })), warnings: [...preview.warnings] };
}
