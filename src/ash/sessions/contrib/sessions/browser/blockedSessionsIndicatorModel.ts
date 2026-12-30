import { derived, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { BlockedSessionReason, BlockedSessions, type IBlockedSession, type IBlockedSessionsIndicatorService } from '../../../../workbench/contrib/sessions/browser/blockedSessions.js';

const ignoredKey = 'sessions.blockedIndicator.ignoredOccurrences';

// Keep stored reason codes compatible with existing profiles and older windows.
type StoredReason = 'input' | 'ci';

function storedReason(reason: BlockedSessionReason): StoredReason {
	return reason === BlockedSessionReason.NeedsInput ? 'input' : 'ci';
}

type IgnoredOccurrence = readonly [sessionId: string, reason: StoredReason, occurrence: string, operationId?: string];

function ignoreKey(sessionId: string, reason: StoredReason): string {
	return JSON.stringify([sessionId, reason]);
}

/** Projects one actionable destination per background Session from the owning services. */
export class BlockedSessionsIndicatorModel implements IBlockedSessionsIndicatorService {
	declare readonly _serviceBrand: undefined;
	readonly blockedSessions;

	constructor(
		@ISessionsManagementService catalog: ISessionsManagementService,
		@ISessionsService sessions: ISessionsService,
		@IGitHubService github: IGitHubService,
		@IStorageService private readonly storage: IStorageService,
	) {
		const blocked = new BlockedSessions(catalog, github);
		const ignoredChanged = observableSignalFromEvent(this, listener => storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key === ignoredKey) listener(event);
		}));
		this.blockedSessions = derived(reader => {
			ignoredChanged.read(reader);
			const ignored = this.readIgnored();
			const activeSelection = sessions.codeHost.selection.read(reader);
			const visibleSelections = sessions.codePanes.read(reader).flatMap(pane => pane.selection.read(reader) ?? []);
			const provider = activeSelection?.kind === 'session'
				? activeSelection.active.session.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID
				: undefined;
			const visible = new Set(visibleSelections.flatMap(selection => selection.kind === 'session' ? [selection.active.session.sessionId] : []));
			return blocked.blockedSessionsWithReasons.read(reader).filter(({ session, reason, occurrenceId }) =>
				!visible.has(session.sessionId)
				&& (provider === undefined || (session.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID) === provider)
				&& ignored.get(ignoreKey(session.sessionId, storedReason(reason)))?.[2] !== occurrenceId);
		});
	}

	ignore(items: readonly IBlockedSession[]): (() => void) | undefined {
		const ignored = this.readIgnored();
		const previous = new Map<string, IgnoredOccurrence | undefined>();
		const operationId = generateUuid();
		for (const item of items) {
			const { session: { sessionId }, occurrenceId } = item;
			const reason = storedReason(item.reason);
			const key = ignoreKey(sessionId, reason);
			const existing = ignored.get(key);
			if (existing?.[2] === occurrenceId || previous.has(key)) continue;
			previous.set(key, existing);
			ignored.delete(key);
			ignored.set(key, [sessionId, reason, occurrenceId, operationId]);
		}
		if (!previous.size) return undefined;
		this.writeIgnored(ignored);

		return () => {
			const current = this.readIgnored();
			let changed = false;
			for (const [key, entry] of previous) {
				// A later ignore may have replaced this reason's record in another list or window.
				if (current.get(key)?.[3] !== operationId) continue;
				if (entry) current.set(key, entry);
				else current.delete(key);
				changed = true;
			}
			if (changed) this.writeIgnored(current);
		};
	}

	private writeIgnored(ignored: ReadonlyMap<string, IgnoredOccurrence>): void {
		this.storage.store(ignoredKey, JSON.stringify([...ignored.values()].slice(-1000)), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private readIgnored(): Map<string, IgnoredOccurrence> {
		const ignored = new Map<string, IgnoredOccurrence>();
		try {
			const value: unknown = JSON.parse(this.storage.get(ignoredKey, StorageScope.PROFILE, '[]'));
			if (!Array.isArray(value)) return ignored;
			for (const entry of value) {
				if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
				const [sessionId, reason, occurrence, operationId] = entry;
				if (entry.length === 2 && typeof reason === 'string') {
					// Earlier profiles stored one occurrence per session, with the reason inside it.
					if (reason.startsWith('["input",')) ignored.set(ignoreKey(sessionId, 'input'), [sessionId, 'input', reason]);
					else if (reason.startsWith('["ci",')) ignored.set(ignoreKey(sessionId, 'ci'), [sessionId, 'ci', reason]);
				} else if ((reason === 'input' || reason === 'ci') && typeof occurrence === 'string'
					&& (operationId === undefined || typeof operationId === 'string')) {
					const record: IgnoredOccurrence = operationId === undefined
						? [sessionId, reason, occurrence]
						: [sessionId, reason, occurrence, operationId];
					ignored.set(ignoreKey(sessionId, reason), record);
				}
			}
		} catch {
			// A malformed profile entry must not suppress any alerts.
		}
		return ignored;
	}
}
