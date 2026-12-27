import { constObservable } from '../../../../../base/common/observable.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import type { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { sessionExecutionWorkspace, type ISession, type ISessionWorkspace, sessionWorkspaceUri } from '../../../../services/sessions/common/session.js';
import { type CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { raceCancellationError } from '../../../../../base/common/async.js';
import { extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import type { ISessionProviderScope, ISessionProviderScopeService } from '../sessionProviderScope.js';
import { type SessionGroupingContext, type SessionBucket } from './sessionsListCommon.js';

/** Match the closest enclosing repository on the session's host, excluding nested repositories. */
export async function readSessionRepository(scope: ISessionProviderScope, sessionId: string, workspace: ISessionWorkspace, token?: CancellationToken) {
	const root = sessionWorkspaceUri(workspace);
	const repositories = await scope.services.host.localGit.readRepositoryContexts({
		sessionId: scope.backendIdentity(sessionId), path: workspace.root,
	}, token);
	scope.assertCurrent();
	return repositories
		.filter(repo => extUriBiasedIgnorePathCase.isEqualOrParent(root, sessionWorkspaceUri({ ...workspace, root: repo.rootPath })))
		.sort((left, right) => right.rootPath.length - left.rootPath.length)[0];
}

/** A list-scoped lookup. Cached misses and pending reads expire with the host or grouping. */
export class SessionRepositoryGroups extends Disposable {
	private readonly groups = new Map<string, SessionBucket | undefined>();
	private readonly lookup = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;

	constructor(
		private readonly sessionService: ISessionsManagementService,
		private readonly providerScopes: ISessionProviderScopeService | undefined,
	) {
		super();
		if (providerScopes) this._register(providerScopes.onDidChangeScopes(() => {
			this.reset();
			this.changed.fire();
		}));
	}

	override dispose(): void {
		this.reset();
		super.dispose();
	}

	prepare(sessions: readonly SessionGroupingContext[]) {
		const catalog = new Map(this.sessionService.sessions.map(session => [session.sessionId, session]));
		void this.load(sessions, catalog);
		return (session: SessionGroupingContext) => {
			const context = this.repositoryGroupingContext(session, catalog);
			return { context, repository: this.groups.get(this.repositoryKey(context)) };
		};
	}

	reset(): void {
		this.lookup.value?.cancel();
		this.lookup.clear();
		this.groups.clear();
	}

	private repositoryKey(session: SessionGroupingContext): string {
		const workspace = session.workspace.get();
		return JSON.stringify([session.sessionId, workspace?.authorityId, workspace?.root]);
	}

	private repositoryGroupingContext(session: SessionGroupingContext, catalog: ReadonlyMap<string, ISession>): SessionGroupingContext {
		const owner = catalog.get(session.sessionId);
		return owner && !owner.privateWorkspace.get() ? { sessionId: session.sessionId, providerLabel: session.providerLabel, management: session.management, workspace: constObservable(sessionExecutionWorkspace(owner)) } : session;
	}

	private async load(sessions: readonly SessionGroupingContext[], catalog: ReadonlyMap<string, ISession>): Promise<void> {
		const scopes = this.providerScopes;
		if (!scopes || this.lookup.value) {
			return;
		}
		const needsDirectory = (session: SessionGroupingContext): boolean => {
			const entry = catalog.get(session.sessionId);
			const main = entry && entry.mainChat.get();
			return main?.isArchived.get() === false && main.ownWorkspace.get() === undefined;
		};
		const missing = sessions.filter(session => {
			const context = this.repositoryGroupingContext(session, catalog);
			return (context.workspace.get() || needsDirectory(session)) && !this.groups.has(this.repositoryKey(context));
		});
		if (!missing.length) {
			return;
		}
		const lookup = this.lookup.value = new CancellationTokenSource();
		const token = lookup.token;
		await Promise.resolve();
		const missingDirectories = missing.filter(needsDirectory).map(session => session.sessionId);
		if (missingDirectories.length) {
			// Catalog rows can arrive before their Thread directories. Use the hydrated
			// checkout when it is available, even for rows supplied by a separate sidebar.
			await raceCancellationError(this.sessionService.whenDirectoriesReady(undefined, missingDirectories), token).catch(() => undefined);
			catalog = new Map(this.sessionService.sessions.map(session => [session.sessionId, session]));
		}
		for (const session of missing) {
			if (token.isCancellationRequested || this.isDisposed) {
				return;
			}
			const context = this.repositoryGroupingContext(session, catalog);
			const workspace = context.workspace.get();
			const key = this.repositoryKey(context);
			if (this.groups.has(key)) continue;
			if (!workspace) {
				this.groups.set(key, undefined);
				continue;
			}
			let bucket: SessionBucket | undefined;
			try {
				const scope = scopes.getScope(session.sessionId);
				const repository = await readSessionRepository(scope, session.sessionId, workspace, token);
				if (repository) {
					const remote = repository.remotes.find(remote => remote.name === 'origin' && remote.identity)?.identity
						?? repository.remotes.find(remote => remote.identity)?.identity;
					bucket = remote
						? { id: JSON.stringify([remote.host, remote.owner, remote.repository]), label: `${remote.owner}/${remote.repository}` }
						: { id: JSON.stringify([workspace.authorityId, repository.rootPath]), label: repository.label };
				}
			} catch {
				// Some hosts cannot inspect Git metadata for a session's directory.
			}
			if (token.isCancellationRequested || this.isDisposed) {
				return;
			}
			this.groups.set(key, bucket);
		}
		this.lookup.clear();
		this.changed.fire();
	}
}
