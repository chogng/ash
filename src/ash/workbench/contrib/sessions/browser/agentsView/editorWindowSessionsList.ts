import { SessionsWindowChats } from '../views/sessionsWindowChats.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { SessionsWindowScopeController } from '../views/sessionsWindowScopeController.js';
import { SessionsListModelService } from '../sessionsListModelService.js';

/** The editor workspace scopes both the Chat list and the history picker. */
export class EditorWindowSessionsListModelService extends SessionsListModelService {
	override readonly windowScope: SessionsWindowScopeController;
	constructor(@IStorageService storage: IStorageService, @IWorkspaceContextService workspace: IWorkspaceContextService) {
		super(storage);
		this.windowScope = new SessionsWindowScopeController(workspace, new SessionsWindowChats(storage));
	}
}
