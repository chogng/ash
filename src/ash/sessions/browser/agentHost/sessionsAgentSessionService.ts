import type { IAgentSessionService } from '../../../platform/agentHost/common/agentService.js';
import type { AgentSessionChange, SessionOperationInput, SessionResult, SessionUsageReport } from '../../../platform/agentHost/common/agent.js';
import { localize } from '../../../nls.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../base/common/lifecycle.js';
import { ISessionProviderScopeService, type ISessionProviderScope } from '../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { mapAgentSession, mapAgentExecutionNode, mapAgentThreadRead } from '../../../workbench/contrib/sessions/common/sessionIdentity.js';

/** Shared Session commands and notifications use each provider's backend scope. */
export class SessionsAgentSessionService extends Disposable implements IAgentSessionService {
	declare readonly _serviceBrand: undefined;
	private readonly usageScopes = new WeakMap<SessionUsageReport, ISessionProviderScope>();
	private readonly listeners = this._register(new DisposableStore());
	private readonly changed = this._register(new Emitter<AgentSessionChange>());
	public readonly onDidChangeSession = this.changed.event;
	private readonly deleted = this._register(new Emitter<string>());
	public readonly onDidDeleteSession = this.deleted.event;

	constructor(@ISessionProviderScopeService private readonly scopes: ISessionProviderScopeService) {
		super();
		this._register(scopes.onDidChangeScopes(() => this.bind()));
		this.bind();
	}

	private bind(): void {
		this.listeners.clear();
		for (const scope of this.scopes.getScopes()) {
			const sessions = scope.services.host.session;
			this.listeners.add(sessions.onDidChangeSession(event => {
				this.changed.fire({ ...event, ...projectStops(event, scope), sessionId: scope.identity(event.sessionId) });
			}));
			this.listeners.add(sessions.onDidDeleteSession(sessionId => this.deleted.fire(scope.identity(sessionId))));
		}
	}

	private async run<T>(sessionId: string | undefined, operation: (scope: ISessionProviderScope) => Promise<T>): Promise<T> {
		const scope = this.scopes.getScope(sessionId); scope.assertCurrent();
		const result = await operation(scope); scope.assertCurrent(); return result;
	}
	get invokeRuntime(): IAgentSessionService['invokeRuntime'] {
		const scope = this.scopes.getScope();
		const invoke = scope.services.host.session.invokeRuntime;
		return invoke && (async (...args) => { scope.assertCurrent(); const result = await invoke(...args); scope.assertCurrent(); return result; });
	}
	collectDebugLogs(...args: Parameters<IAgentSessionService['collectDebugLogs']>): ReturnType<IAgentSessionService['collectDebugLogs']> {
		return this.run(args[0].sessionId, async scope => {
			const [params, ...rest] = args;
			const result = await scope.services.host.session.collectDebugLogs({ ...params, sessionId: scope.backendIdentity(params.sessionId) }, ...rest);
			return result;
		});
	}
	read(...args: Parameters<IAgentSessionService['read']>): ReturnType<IAgentSessionService['read']> {
		return this.run(args[0].sessionId, async scope => {
			const [params, ...rest] = args;
			const result = await scope.services.host.session.read({ ...params, sessionId: scope.backendIdentity(params.sessionId) }, ...rest);
			return projectResult(result, scope);
		});
	}
	readCatalog(...args: Parameters<IAgentSessionService['readCatalog']>): ReturnType<IAgentSessionService['readCatalog']> {
		return this.run(args[0].sessionId, async scope => {
			const [params, ...rest] = args;
			const result = await scope.services.host.session.readCatalog({ ...params, sessionId: scope.backendIdentity(params.sessionId) }, ...rest);
			return { ...result, ...projectStops(result, scope), session: result.session && mapAgentSession(result.session, scope.identity) };
		});
	}
	subscribe(...args: Parameters<IAgentSessionService['subscribe']>): ReturnType<IAgentSessionService['subscribe']> {
		return this.run(args[0].sessionId, async scope => {
			const [params, ...rest] = args;
			const result = await scope.services.host.session.subscribe({ ...params, sessionId: scope.backendIdentity(params.sessionId) }, ...rest);
			return { ...projectResult(result, scope), threadSnapshots: result.threadSnapshots.map(snapshot => ({ ...mapAgentThreadRead(snapshot, scope.identity), updates: snapshot.updates.map(update => ({ ...update, sessionId: scope.identity(update.sessionId), threadId: scope.identity(update.threadId) })) })) };
		});
	}
	unsubscribe(...args: Parameters<IAgentSessionService['unsubscribe']>): ReturnType<IAgentSessionService['unsubscribe']> {
		return this.run(args[0].sessionId, async scope => {
			const [params, ...rest] = args;
			const result = await scope.services.host.session.unsubscribe({ ...params, sessionId: scope.backendIdentity(params.sessionId) }, ...rest);
			return result;
		});
	}
	createThread(...args: Parameters<IAgentSessionService['createThread']>): ReturnType<IAgentSessionService['createThread']> {
		return this.run(args[0].sessionId, async scope => {
			const [params, ...rest] = args;
			const result = await scope.services.host.session.createThread({ ...params, sessionId: scope.backendIdentity(params.sessionId) }, ...rest);
			return { ...result, session: mapAgentSession(result.session, scope.identity), threadId: scope.identity(result.threadId) };
		});
	}
	archive(...args: Parameters<IAgentSessionService['archive']>): ReturnType<IAgentSessionService['archive']> {
		return this.run(args[0].sessionId, async scope => {
			const [params, ...rest] = args;
			const result = await scope.services.host.session.archive({ ...params, sessionId: scope.backendIdentity(params.sessionId) }, ...rest);
			return projectResult(result, scope);
		});
	}
	archiveThread(params: SessionOperationInput<'archiveThread'>): Promise<SessionResult> {
		return this.run(params.sessionId, async scope => {
			const result = await scope.services.host.session.archiveThread({
				...params, sessionId: scope.backendIdentity(params.sessionId), threadId: scope.backendIdentity(params.threadId),
			});
			return projectResult(result, scope);
		});
	}
	allowHighMemory(params: SessionOperationInput<'allowHighMemory'>): Promise<SessionResult> {
		return this.run(params.sessionId, async scope => {
			const sessions = scope.services.host.session;
			if (!sessions.allowHighMemory) throw new Error(localize('sessions.resourceProtection.unavailable', 'Resource protection is unavailable for this session.'));
			const result = await sessions.allowHighMemory({ ...params, threadId: scope.backendIdentity(params.threadId), sessionId: scope.backendIdentity(params.sessionId) });
			return projectResult(result, scope);
		});
	}
	rename(...args: Parameters<IAgentSessionService['rename']>): ReturnType<IAgentSessionService['rename']> {
		return this.run(args[0].sessionId, async scope => {
			const [params, ...rest] = args;
			const result = await scope.services.host.session.rename({ ...params, sessionId: scope.backendIdentity(params.sessionId) }, ...rest);
			return projectResult(result, scope);
		});
	}
	delete(...args: Parameters<IAgentSessionService['delete']>): ReturnType<IAgentSessionService['delete']> {
		return this.run(args[0].sessionId, async scope => {
			const [params, ...rest] = args;
			const result = await scope.services.host.session.delete({ ...params, sessionId: scope.backendIdentity(params.sessionId) }, ...rest);
			return result;
		});
	}
	restore(...args: Parameters<IAgentSessionService['restore']>): ReturnType<IAgentSessionService['restore']> {
		return this.run(args[0].sessionId, async scope => {
			const [params, ...rest] = args;
			const result = await scope.services.host.session.restore({ ...params, sessionId: scope.backendIdentity(params.sessionId) }, ...rest);
			return projectResult(result, scope);
		});
	}
	stop(...args: Parameters<IAgentSessionService['stop']>): ReturnType<IAgentSessionService['stop']> {
		return this.run(args[0].sessionId, async scope => {
			const [params, ...rest] = args;
			const result = await scope.services.host.session.stop({ ...params, sessionId: scope.backendIdentity(params.sessionId) }, ...rest);
			return projectResult(result, scope);
		});
	}
	create(...args: Parameters<IAgentSessionService['create']>): ReturnType<IAgentSessionService['create']> {
		return this.run(undefined, async scope => {
			const result = await scope.services.host.session.create(...args);
			return projectResult(result, scope);
		});
	}
	readUsageBySession(boundaries: readonly number[]): ReturnType<IAgentSessionService['readUsageBySession']> {
		return this.run(undefined, async scope => {
			const report = await scope.services.host.session.readUsageBySession(boundaries);
			this.usageScopes.set(report, scope);
			return report;
		});
	}
	clearProfileUsage(report: SessionUsageReport): Promise<number> {
		return this.run(undefined, scope => {
			// The active provider can change while the confirmation dialog is open.
			if (scope !== this.usageScopes.get(report)) throw new CancellationError();
			return scope.services.host.session.clearProfileUsage(report);
		});
	}
	readDailyUsage(dayBoundariesUnixMs: readonly number[]): ReturnType<IAgentSessionService['readDailyUsage']> {
		return this.run(undefined, scope => scope.services.host.session.readDailyUsage(dayBoundariesUnixMs));
	}
	list(...args: Parameters<IAgentSessionService['list']>): ReturnType<IAgentSessionService['list']> {
		return this.run(undefined, async scope => {
			const result = await scope.services.host.session.list(...args);
			return { ...result, sessions: result.sessions.map(session => mapAgentSession(session, scope.identity)) };
		});
	}
	subscribeCatalog(...args: Parameters<IAgentSessionService['subscribeCatalog']>): ReturnType<IAgentSessionService['subscribeCatalog']> {
		return this.run(undefined, async scope => {
			const result = await scope.services.host.session.subscribeCatalog(...args);
			return { ...result, sessions: result.sessions.map(session => mapAgentSession(session, scope.identity)) };
		});
	}
	unsubscribeCatalog(...args: Parameters<IAgentSessionService['unsubscribeCatalog']>): ReturnType<IAgentSessionService['unsubscribeCatalog']> {
		return this.run(undefined, async scope => {
			const result = await scope.services.host.session.unsubscribeCatalog(...args);
			return result;
		});
	}
	listAgents(...args: Parameters<IAgentSessionService['listAgents']>): ReturnType<IAgentSessionService['listAgents']> {
		return this.run(undefined, async scope => {
			const result = await scope.services.host.session.listAgents(...args);
			return result;
		});
	}
	readRoleCatalog(): ReturnType<IAgentSessionService['readRoleCatalog']> {
		return this.run(undefined, async scope => ({ ...await scope.services.host.session.readRoleCatalog(), providerId: scope.providerId }));
	}
}
function projectStops({ resourceStops }: Pick<SessionResult, 'resourceStops'>, scope: ISessionProviderScope) {
	return resourceStops ? { resourceStops: resourceStops.map(stop => ({ ...stop, threadId: scope.identity(stop.threadId) })) } : {};
}

function projectResult<T extends SessionResult>(value: T, scope: ISessionProviderScope): T {
	return { ...value, ...projectStops(value, scope), session: mapAgentSession(value.session, scope.identity), agentTree: { ...value.agentTree, roots: value.agentTree.roots.map(node => mapAgentExecutionNode(node, scope.identity)) } };
}
