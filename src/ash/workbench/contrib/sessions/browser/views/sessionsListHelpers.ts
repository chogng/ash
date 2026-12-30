import { localize } from '../../../../../nls.js';
import type { SessionGrouping, SessionSortDirection } from '../sessionsListModelService.js';
import type { SessionBucket, SessionGroupingContext, SessionListElement, SessionListState, SessionListStatus } from './sessionsListCommon.js';
import type { IReader } from '../../../../../base/common/observable.js';
import { SessionStatus, type IChat, type ISession, type SessionManagementInfo } from '../../../../services/sessions/common/session.js';

export function getSessionListStatus(source: Pick<ISession, 'status' | 'isRead' | 'management'>,
	{ reader, management, pendingReview, mainChat }: {
		reader?: IReader;
		management?: SessionManagementInfo;
		pendingReview?: boolean;
		mainChat?: IChat;
	} = {}): SessionListStatus {
	// On a branch, session.status can fall back to all chats and session.isRead includes every child.
	const status = mainChat && !source.management.read(reader) ? mainChat.status : source.status;
	switch (status.read(reader)) {
		case SessionStatus.NeedsInput: return { state: 'needsInput', label: managementLabel('needsInput') };
		case SessionStatus.Error: return { state: 'failed', label: managementLabel('failed') };
		case SessionStatus.InProgress: return { state: 'working', label: managementLabel('working') };
	}
	const activity = management ?? source.management.read(reader);
	const label = sessionManagementLabel(activity);
	if (label && (activity?.status === 'completed' || activity?.status === 'readyForReview') && !(mainChat ?? source).isRead.read(reader)) {
		return { state: 'ready', label: localize('sessions.list.unreadStatus', '{0}, unread', label) };
	}
	return { state: pendingReview ? 'ready' : 'idle', label };
}

const statusPriority: Record<SessionListState | 'failingCI', number> = {
	needsInput: 5, failed: 4, failingCI: 3, ready: 2, working: 1, idle: 0,
};

/** Read lazily so a request for input stops subscriptions to lower-priority siblings. */
export function getSessionsAggregateStatus(statuses: Iterable<SessionListStatus | undefined>): SessionListStatus | undefined {
	let highest: SessionListStatus | undefined;
	let priority = statusPriority.idle;
	for (const status of statuses) {
		if (!status) continue;
		const rank = statusPriority[status.failingCI ? 'failingCI' : status.state];
		if (rank === statusPriority.needsInput) return status;
		if (rank > priority) {
			highest = status;
			priority = rank;
		}
	}
	return highest;
}

/** Only a visible occurrence of the active conversation can own tree selection. */
export function getActiveSessionRow<T>(visible: Iterable<T>, active: (row: T) => boolean,
	requested: T | undefined, current: T | undefined): T | undefined {
	let first: T | undefined;
	let retained: T | undefined;
	for (const row of visible) {
		if (!active(row)) continue;
		if (row === requested || (!requested && row === current)) return row;
		if (row === current) retained = row;
		first ??= row;
	}
	return retained ?? first;
}

export function sessionBucket(session: SessionGroupingContext | undefined, grouping: Exclude<SessionGrouping, 'none' | 'projects' | 'status'>,
	repository: SessionBucket | undefined): SessionBucket {
	switch (grouping) {
		case 'repository':
			return repository ?? { id: '', label: localize('sessions.list.noRepositoryGroup', 'No Repository Information') };
		case 'environment': {
			const workspace = session?.workspace.get();
			if (workspace?.runtime) {
				const runtime = workspace.runtime;
				return { id: JSON.stringify([runtime.providerId, runtime.hostAuthority, runtime.workspace]), label: runtime.workspace };
			}
			if (workspace) {
				return { id: workspace.authorityId, label: workspace.authorityId === 'local' ? localize('sessions.list.localEnvironmentGroup', 'Local') : session?.providerLabel?.get() || workspace.authorityId };
			}
			return { id: '', label: localize('sessions.list.noEnvironmentGroup', 'No Environment') };
		}
	}
}

export function sortSessions<T>(rows: readonly T[], sortKeys: ReadonlyMap<T, string | number>, direction: SessionSortDirection): readonly T[] {
	const sign = direction === 'ascending' ? 1 : -1;
	const sortable = rows.filter(row => sortKeys.has(row)).sort((left, right) => {
		const a = sortKeys.get(left)!;
		const b = sortKeys.get(right)!;
		return sign * (typeof a === 'string' ? a.localeCompare(String(b), undefined, { numeric: true }) : a - Number(b));
	});
	let index = 0;
	return rows.map(row => sortKeys.has(row) ? sortable[index++]! : row);
}

/** Project an order into movable slots while retaining fixed siblings in place. */
export function reorderChildren(children: readonly SessionListElement[], order: (ids: readonly string[]) => readonly string[], attribute: 'rowOrderId' | 'sectionOrderId'): SessionListElement[] {
	const movable = new Map<string, SessionListElement>();
	for (const child of children) {
		const id = child[attribute];
		if (id) movable.set(id, child);
	}
	if (movable.size < 2) return [...children];
	const ordered = order([...movable.keys()]).map(id => movable.get(id)!);
	let next = 0;
	return children.map(child => child[attribute] ? ordered[next++]! : child);
}

export function sessionManagementLabel(management: SessionManagementInfo | undefined): string | undefined {
	return managementLabel(management?.status);
}

function managementLabel(status: SessionManagementInfo['status'] | undefined): string | undefined {
	switch (status) {
		case 'idle': return localize('sessions.management.idle', 'Idle');
		case 'needsInput': return localize('sessions.management.needsInput', 'Needs input');
		case 'working': return localize('sessions.management.working', 'Working');
		case 'readyForReview': return localize('sessions.management.readyForReview', 'Ready for review');
		case 'completed': return localize('sessions.management.completed', 'Completed');
		case 'failed': return localize('sessions.management.failed', 'Failed');
		case 'stopped': return localize('sessions.management.stopped', 'Stopped');
		case undefined: return undefined;
	}
}
