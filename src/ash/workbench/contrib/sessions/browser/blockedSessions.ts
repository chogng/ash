import { SessionStatus, getMainChat, type ISession, type ThreadId } from '../../../services/sessions/common/session.js';
import { derived, observableSignalFromEvent, type IObservable } from '../../../../base/common/observable.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IGitHubService } from './github/githubService.js';
import type { ISessionsManagementService } from '../common/sessionsManagement.js';
import type { IResolvedSessionPullRequest } from './github/pullRequestIconStatus.js';

export const enum BlockedSessionReason {
	NeedsInput = 'needsInput',
	FailingCI = 'failingCI',
}

export interface IBlockedSession {
	readonly session: ISession;
	readonly threadId: ThreadId;
	readonly reason: BlockedSessionReason;
	readonly occurrenceId: string;
	readonly checks?: readonly IResolvedSessionPullRequest[];
}

export interface IBlockedSessionsIndicatorService {
	readonly _serviceBrand: undefined;
	readonly blockedSessions: IObservable<readonly IBlockedSession[]>;
	ignore(items: readonly IBlockedSession[]): (() => void) | undefined;
}

export const IBlockedSessionsIndicatorService = createServiceIdentifier<IBlockedSessionsIndicatorService>('blockedSessionsIndicatorService');

/** Classifies the catalog independently of window selection and dismissed alerts. */
export class BlockedSessions {
	readonly blockedSessionsWithReasons: IObservable<readonly IBlockedSession[]>;

	constructor(
		catalog: Pick<ISessionsManagementService, 'sessions' | 'onDidChange'>,
		github: Pick<IGitHubService, 'getSessionPullRequests' | 'onDidChange'>,
	) {
		const catalogChanged = observableSignalFromEvent(this, catalog.onDidChange);
		const checksChanged = observableSignalFromEvent(this, github.onDidChange);
		this.blockedSessionsWithReasons = derived(reader => {
			catalogChanged.read(reader);
			checksChanged.read(reader);
			const blocked: IBlockedSession[] = [];
			for (const session of catalog.sessions) {
				if (session.isArchived.read(reader) !== false) continue;
				const chats = session.chats.read(reader).filter(chat => chat.isArchived.read(reader) === false && chat.origin.read(reader).type !== 'agentSpawn');
				const main = getMainChat(session, chats, reader) ?? chats[0];
				if (!main) continue;
				const waiting = chats.find(chat => chat.status.read(reader) === SessionStatus.NeedsInput);
				const status = session.status.read(reader);
				if (waiting || status === SessionStatus.NeedsInput) {
					const threadId = (waiting ?? main).threadId;
					const activity = waiting?.management.read(reader) ?? session.management.read(reader);
					blocked.push({
						session, threadId, reason: BlockedSessionReason.NeedsInput,
						occurrenceId: JSON.stringify(['input', threadId, activity?.statusChangedAtUnixMs]),
					});
					continue;
				}
				if (status === SessionStatus.InProgress) continue;
				const checks = github.getSessionPullRequests(session.sessionId).filter(request => request.state === 'open' && request.status.hasFailingChecks);
				if (!checks.length) continue;
				const targets = checks.map(request => JSON.stringify([request.uri.toString(), request.headCommit])).sort();
				blocked.push({
					session, threadId: main.threadId, reason: BlockedSessionReason.FailingCI, checks,
					occurrenceId: JSON.stringify(['ci', targets]),
				});
			}
			return blocked;
		});
	}
}
