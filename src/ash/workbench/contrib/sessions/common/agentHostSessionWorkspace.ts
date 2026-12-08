import { sessionWorkspaceUri, type ISessionWorkspace } from '../../../services/sessions/common/session.js';
import type { SessionExecutionTarget } from '../../../services/sessions/common/workspaceSelection.js';
import type { FileSearchDirectory } from '../../../../platform/search/common/fileSearch.js';
import { createProviderRemoteWorkspaceUri, createSshRemoteAuthority } from '../../../../platform/remote/common/remote.js';

/** An absent directory and a directory on another authority must never share a cache entry. */
export function agentHostSessionWorkspaceKey(workspace: ISessionWorkspace | null | undefined): string | undefined {
	return workspace ? JSON.stringify([workspace.authorityId, workspace.root]) : undefined;
}

export function buildAgentHostSessionWorkspace(target: SessionExecutionTarget | null | undefined): ISessionWorkspace | null {
	if (!target) { return null; }
	// Keep SSH aliases distinct from the local sentinel and opaque provider authorities.
	const authorityId = target.type === 'local' ? 'local' : target.type === 'ssh' ? createSshRemoteAuthority(target.host).authority
		: target.type === 'remote' ? target.authority : createProviderRemoteWorkspaceUri(target.providerId, target.workspace, target.root, target.hostAuthority).authority;
	return Object.freeze({ authorityId, root: target.root, ...(target.type === 'provider' ? { runtime: Object.freeze({ providerId: target.providerId, workspace: target.workspace, ...(target.hostAuthority ? { hostAuthority: target.hostAuthority } : {}) }) } : {}) });
}

/** Returns the resource identity for a recorded execution directory. */
export function agentHostTurnDirectory(sessionId: string, directory: SessionExecutionTarget | null | undefined): FileSearchDirectory | undefined {
	const workspace = buildAgentHostSessionWorkspace(directory);
	return workspace ? { resource: sessionWorkspaceUri(workspace), target: { type: 'session', sessionId, path: workspace.root } } : undefined;
}

/** Undefined means not hydrated; null is a hydrated Thread without filesystem access. */
export function buildAgentHostChatWorkspace(directory: SessionExecutionTarget | null | undefined): ISessionWorkspace | null | undefined {
	return directory === undefined ? undefined : buildAgentHostSessionWorkspace(directory);
}
