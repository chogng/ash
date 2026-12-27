import { localize } from '../../../../../nls.js';
import type { SessionGrouping, SessionSortDirection } from '../sessionsListModelService.js';
import type { SessionBucket, SessionGroupingContext, SessionListElement } from './sessionsListCommon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import type { SessionManagementInfo } from '../../../../services/sessions/common/session.js';
import type { ISessionStatusIcon } from '../sessionStatusIcon.js';

export interface SessionListStatus {
	readonly status?: ISessionStatusIcon;
	/** A status can still be announced when there is no visual indicator. */
	readonly statusLabel?: string;
}

export function getSessionListStatus(management: SessionManagementInfo | undefined, mode: 'chat' | 'code'): SessionListStatus {
	const label = sessionManagementLabel(management);
	if (!label) return {};
	switch (management?.status) {
		case 'needsInput': return { status: { label, kind: 'static', icon: Lxicon.question, priority: 4 } };
		case 'failed': return { status: { label, kind: 'static', icon: Lxicon.error, priority: 3 } };
		// Ordinary Chat replies also become ready for review when they finish.
		case 'readyForReview': return mode === 'chat' ? { statusLabel: label } : { status: { label, kind: 'static', icon: Lxicon.codeReview, priority: 2 } };
		case 'working': return { status: { label, kind: 'inProgress', icon: Lxicon.sync, priority: 1 } };
		case 'completed': return { status: { label, kind: 'static', icon: Lxicon.check, priority: 0 } };
		default: return mode === 'code' ? { statusLabel: label } : {};
	}
}

export function getSessionsAggregateStatus(statuses: Iterable<ISessionStatusIcon | undefined>): ISessionStatusIcon | undefined {
	let highest: ISessionStatusIcon | undefined;
	for (const status of statuses) {
		// A completed conversation doesn't mean its project or parent is complete.
		if (status?.priority === 0) continue;
		if (status && (!highest || (status.priority ?? 0) > (highest.priority ?? 0))) highest = status;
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

export function sessionBucket(session: SessionGroupingContext | undefined, grouping: Exclude<SessionGrouping, 'none' | 'projects'>,
	repository: SessionBucket | undefined, statusLabel: string | undefined): SessionBucket {
	switch (grouping) {
		case 'repository':
			return repository ?? { id: '', label: localize('sessions.list.noRepositoryGroup', 'No Repository Information') };
		case 'status':
			return { id: session?.management.get()?.status ?? '', label: statusLabel ?? localize('sessions.list.unknownStatusGroup', 'Unknown Status') };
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
	switch (management?.status) {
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
