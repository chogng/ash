import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { SessionStatus, sessionFileWorkspaces, sessionWorkspaceUri, type ISession } from '../../../services/sessions/common/session.js';
import { StringSHA1 } from '../../../../base/common/hash.js';
import { isAgentHostProviderId, LOCAL_AGENT_HOST_PROVIDER_ID } from './agentHostSessionsProvider.js';
import { TelemetryLevel, type ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';

export type SessionsInteractionButton = 'openInVSCode';
export type SessionsInteractionSource = 'menu';

type Interaction = { button: SessionsInteractionButton; source?: SessionsInteractionSource; };
type Classification = {
	owner: 'ash'; comment: 'Interactions with Sessions controls; contains no user content or resource identity.';
	button: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Control identifier.'; };
	source?: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Control surface.'; };
};

/** Use the host's existing telemetry policy; this hook does not enable collection. */
export function logSessionsInteraction(telemetry: ITelemetryService, button: SessionsInteractionButton, source?: SessionsInteractionSource): void {
	if (telemetry.telemetryLevel !== TelemetryLevel.USAGE) { return; }
	telemetry.publicLog2<Interaction, Classification>('ashSessions.interaction', source === undefined ? { button } : { button, source });
}

export type SessionsTelemetryProviderId = 'local-agent-host' | 'remote-agent-host' | 'other';

/** Remote provider IDs include the host and sometimes a workspace path. */
export function getSessionsTelemetryProviderId(id: string): SessionsTelemetryProviderId {
	if (id === LOCAL_AGENT_HOST_PROVIDER_ID) return id;
	return isAgentHostProviderId(id) ? 'remote-agent-host' : 'other';
}

export function hashSessionIdForTelemetry(value: string): string {
	const hash = new StringSHA1();
	hash.update(value);
	return hash.digest();
}

/** Application IDs from other hosts are not a bounded set. */
export function getSessionProviderType(id: unknown) {
	switch (id) {
		case 'ash': case 'codex': case 'claude': case 'vscode': return id;
		default: return 'other' as const;
	}
}

export function getSessionIsolationKind(session: ISession): 'worktree' | 'folder' {
	return session.isWorktree || session.mainChat.get()?.gitBranch.get()?.value.get()?.kind === 'target' ? 'worktree' : 'folder';
}

/** Keep a stable workspace identity when the main chat works in a separate checkout. */
export function getSessionWorkspaceHash(session: ISession): string {
	const folder = session.workspace.get();
	return folder ? hashSessionIdForTelemetry(sessionWorkspaceUri(folder).toString()) : '';
}

export function classifySessionWorkspaceTopology(folderCount: number, gitFolderCount: number) {
	return {
		folderCount, gitFolderCount, nonGitFolderCount: folderCount - gitFolderCount, isMultiRoot: folderCount > 1,
		workspaceKind: folderCount > 1 ? 'folders' as const : folderCount ? 'folder' as const : 'none' as const,
	};
}

export function getSessionWorkspaceTelemetry(session: ISession, isGitFolder?: (folder: URI) => boolean) {
	const workspace = session.workspace.get();
	const folders = sessionFileWorkspaces(session, workspace);
	const isolationKind = getSessionIsolationKind(session);
	const hasBranch = !!session.mainChat.get()?.gitBranch.get()?.value.get();
	const gitFolderCount = folders.filter((folder, i) =>
		(i === 0 && (isolationKind === 'worktree' || hasBranch)) || isGitFolder?.(sessionWorkspaceUri(folder))).length;
	return {
		...classifySessionWorkspaceTopology(folders.length, gitFolderCount), isolationKind,
		workspaceHash: getSessionWorkspaceHash(session), isVirtualWorkspace: !!workspace && workspace.authorityId !== 'local',
		hasGitRepository: gitFolderCount > 0,
	};
}

export function getNonArchivedSessionListCount(sessions: readonly ISession[]): number {
	return sessions.filter(session => !session.isArchived.get() && session.source !== 'automation' && !session.composer).length;
}

/** Compare identities, not model instances. The sender can still be a prepared chat. */
export function getOtherSessionCounts(anchor: ISession, sessions: readonly ISession[]) {
	const root = anchor.workspace.get();
	const uri = root && sessionWorkspaceUri(root);
	const bucket = () => ({ inProgress: 0, unread: 0, waitingForInput: 0, notDone: 0 });
	const all = bucket(), current = bucket(), folder = bucket();
	const add = (counts: typeof all, status: SessionStatus, unread: boolean) => {
		counts.notDone++;
		if (unread) counts.unread++;
		if (status === SessionStatus.InProgress) counts.inProgress++;
		if (status === SessionStatus.NeedsInput) counts.waitingForInput++;
	};
	for (const session of sessions) {
		if (session.sessionId === anchor.sessionId || session.isArchived.get() || session.composer) continue;
		const status = session.status.get();
		const unread = !session.isRead.get();
		add(all, status, unread);
		const other = session.workspace.get();
		if (!uri || !other || !extUriBiasedIgnorePathCase.isEqual(uri, sessionWorkspaceUri(other))) continue;
		add(current, status, unread);
		if (getSessionIsolationKind(session) === 'folder') add(folder, status, unread);
	}
	return {
		currentWorkspaceFolderInProgress: folder.inProgress, currentWorkspaceFolderUnread: folder.unread,
		currentWorkspaceFolderWaitingForInput: folder.waitingForInput, currentWorkspaceFolderNotDone: folder.notDone,
		currentWorkspaceInProgress: current.inProgress, currentWorkspaceUnread: current.unread,
		currentWorkspaceWaitingForInput: current.waitingForInput, currentWorkspaceNotDone: current.notDone,
		allWorkspacesInProgress: all.inProgress, allWorkspacesUnread: all.unread,
		allWorkspacesWaitingForInput: all.waitingForInput, allWorkspacesNotDone: all.notDone,
	};
}
