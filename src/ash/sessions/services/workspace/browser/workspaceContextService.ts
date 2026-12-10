import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IWorkspace, IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { sessionWorkspaceUri, type IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';

export const ISessionsWorkspaceContextService = createServiceIdentifier<ISessionsWorkspaceContextService>('sessionsWorkspaceContextService');

/** Host workspace and publication of the Explorer's window-local workspace projection. */
export interface ISessionsWorkspaceContextService {
	getHostWorkspace(): IWorkspace;
	bindLocalWorkspaceFolder?(folder: IWorkspaceFolder): Promise<boolean>;
	updateWorkspace(workspace: IWorkspace, resolvedWorkspace?: Promise<IWorkspace>): void;
}

/** Undefined directory metadata can project an empty Explorer while the Thread is still loading. */
export function hasSessionWorkspaceProjection(workspace: IWorkspace, { session, threadId }: IActiveSessionThread): boolean {
	if (workspace.id !== session.sessionId) return false;
	const directory = session.chats.find(chat => chat.threadId === threadId)?.workspace;
	if (directory === undefined) return false;
	return directory
		? workspace.folders.length === 1 && extUriBiasedIgnorePathCase.isEqual(workspace.folders[0]!.uri, sessionWorkspaceUri(directory))
		: workspace.folders.length === 0;
}
