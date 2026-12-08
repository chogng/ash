import { basename } from '../../../../base/common/resources.js';
import { sessionWorkspaceUri, type ISessionWorkspace } from './session.js';

/** A display label never changes the directory that the Session executes in. */
export function getSessionWorkspaceDisplayInfo(workspace: ISessionWorkspace | null | undefined): { readonly label: string; readonly workingDirectoryPath: string; } | undefined {
	if (!workspace) return undefined;
	return {
		label: basename(sessionWorkspaceUri(workspace)) || workspace.root,
		workingDirectoryPath: workspace.root,
	};
}
