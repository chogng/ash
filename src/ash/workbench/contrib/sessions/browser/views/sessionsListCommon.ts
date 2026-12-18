import type { ISession } from '../../../../services/sessions/common/session.js';

export type SessionGroupingContext = Pick<ISession, 'sessionId' | 'workspace' | 'management'> & Partial<Pick<ISession, 'providerLabel'>>;
export const attentionSection = 'attention';

export function sessionKey(id: string): string {
	return `session:${id}`;
}

export function threadKey(sessionId: string, threadId: string): string {
	return `chat:${JSON.stringify([sessionId, threadId])}`;
}

export function recentRowKey(id: string): string {
	return JSON.stringify(['recent', id]);
}

export interface SessionBucket {
	readonly id: string;
	readonly label: string;
}

export interface SessionListEntry {
	readonly id: string;
	readonly sessionId?: string;
	readonly pinned?: boolean;
	readonly disabled?: boolean;
}

export interface SessionListPlacement {
	readonly id: string;
	readonly section: string;
	readonly recentId?: string;
}

export interface ISessionProjectOrganization {
	readonly current?: string;
	readonly destinations: readonly { readonly id: string; }[];
	move(projectId: string | undefined): Promise<void>;
}

export interface ISessionListOrganization<P extends ISessionProjectOrganization = ISessionProjectOrganization> {
	readonly pinned?: boolean;
	readonly setPinned?: (pinned: boolean) => void | Promise<void>;
	readonly moveToGroup?: (id: string | null) => Promise<void>;
	readonly project?: P;
}
