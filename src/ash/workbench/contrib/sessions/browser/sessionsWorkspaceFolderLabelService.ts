import { basename, extUri } from '../../../../base/common/resources.js';
import type { IWorkspaceFolderLabelService } from '../../../services/workspaces/common/workspaceFolderLabelService.js';
import { sessionWorkspaceUri, type ISessionWorkspace } from '../../../services/sessions/common/session.js';

function worktreeSource(checkout: ISessionWorkspace, source: ISessionWorkspace | null | undefined): ISessionWorkspace | undefined {
	// Provider runtimes may expose a different path for the same checkout.
	if (!source || checkout.runtime || source.runtime || checkout.authorityId !== source.authorityId) return undefined;
	return extUri.isEqual(sessionWorkspaceUri(checkout), sessionWorkspaceUri(source)) ? undefined : source;
}

/** Resolves names for Sessions presentations while retaining the Thread's execution directory. */
export class SessionsWorkspaceFolderLabelService implements IWorkspaceFolderLabelService {
	declare readonly _serviceBrand: undefined;
	getWorkspaceFolderLabel(checkout: ISessionWorkspace, source: ISessionWorkspace | null | undefined): string {
		return basename(sessionWorkspaceUri(worktreeSource(checkout, source) ?? checkout));
	}
}
