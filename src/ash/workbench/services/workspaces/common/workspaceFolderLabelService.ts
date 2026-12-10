import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IActiveSessionThread, ISessionWorkspace } from '../../sessions/common/session.js';

export const IWorkspaceFolderLabelService = createServiceIdentifier<IWorkspaceFolderLabelService>('sessionsWorkspaceFolderLabelService');

export interface IWorkspaceFolderLabelService {
	getWorkspaceFolderLabel(checkout: ISessionWorkspace, source: ISessionWorkspace | null | undefined): string;
	readWorktreeLabel(active: IActiveSessionThread, token: CancellationToken): Promise<string | undefined>;
}
