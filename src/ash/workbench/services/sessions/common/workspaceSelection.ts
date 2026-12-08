import type { URI } from '../../../../base/common/uri.js';
import type { SessionCreateParams } from '../../../../platform/agentHost/common/agent.js';
import { getProviderRemoteWorkspace, getRemoteAuthority, getRemoteWorkspacePath, isRemoteResource } from '../../../../platform/remote/common/remote.js';
import type { IWorkspace } from '../../../../platform/workspace/common/workspace.js';

export type SessionExecutionTarget = NonNullable<SessionCreateParams['executionTarget']>;

export type SessionWorkspaceSelection =
	| SessionExecutionTarget
	| { readonly type: 'current'; }
	| { readonly type: 'multiple'; readonly folders: readonly { readonly label: string; readonly target: SessionExecutionTarget; }[]; };

export function selectionFromWorkspace(workspace: IWorkspace): SessionWorkspaceSelection {
	if (workspace.folders.length === 0) return { type: 'current' };
	const folders = workspace.folders.map(folder => ({ label: folder.name, target: selectionFromResource(folder.uri) }));
	if (folders.length > 1) return { type: 'multiple', folders };
	return folders[0]!.target;
}

export function selectionFromResource(resource: URI): SessionExecutionTarget {
	if (!isRemoteResource(resource)) return { type: 'local', root: resource.fsPath };
	const runtime = getProviderRemoteWorkspace(resource);
	if (runtime) return { type: 'provider', ...runtime, root: getRemoteWorkspacePath(resource) };
	if (resource.authority.startsWith('wsl+') || resource.authority.startsWith('tunnel+')) return { type: 'remote', authority: resource.authority, root: getRemoteWorkspacePath(resource) };
	const authority = getRemoteAuthority(resource);
	if (!authority) throw new Error('Remote workspace has no SSH authority');
	return { type: 'ssh', host: authority.host, root: getRemoteWorkspacePath(resource) };
}
