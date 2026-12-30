import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { ISessionWorkspace } from '../../sessions/common/session.js';

export const IWorkspaceFolderLabelService = createServiceIdentifier<IWorkspaceFolderLabelService>('sessionsWorkspaceFolderLabelService');

export interface IWorkspaceFolderLabelService {
	readonly _serviceBrand: undefined;
	getWorkspaceFolderLabel(checkout: ISessionWorkspace, source: ISessionWorkspace | null | undefined): string;
}
