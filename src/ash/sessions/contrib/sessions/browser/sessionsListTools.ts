import type { ISessionsListTools } from '../../../services/appTools/browser/appTools.js';
import { ISessionGroupsService, type ISessionGroup } from '../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ISessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';

/** App tools operate on the same section model as the Sessions sidebar. */
export class SessionsListTools implements ISessionsListTools {
	constructor(
		@ISessionGroupsService private readonly groups: ISessionGroupsService,
		@ISessionsListModelService private readonly list: ISessionsListModelService,
		@IContextKeyService private readonly contexts: IContextKeyService,
	) { }

	readTree(): ReturnType<ISessionsListTools['readTree']> {
		const mode = this.contexts.getValue(AgentWindowModeContext.key) === 'code' ? 'code' : 'chat';
		const sections = this.list.readTree(mode);
		if (sections) return { mode, sort: this.list.getSort(mode).field, automationSessions: this.list.automationSessionsMode, sections };
		return undefined;
	}

	listSections(): readonly ISessionGroup[] {
		return this.groups.getGroups();
	}

	createSection(name: string, signal: AbortSignal): Promise<ISessionGroup> {
		return this.groups.createGroup(name, signal);
	}

	renameSection(sectionId: string, name: string, signal: AbortSignal): Promise<void> {
		return this.groups.renameGroup(sectionId, name, signal);
	}

	async deleteSection(sectionId: string, signal: AbortSignal): Promise<void> {
		await this.groups.deleteGroup(sectionId, signal);
	}

	moveSession(sessionId: string, sectionId: string | null, signal: AbortSignal): Promise<void> {
		return this.groups.move(sessionId, sectionId, signal);
	}

	reorderSection(sectionId: string, sessionIds: readonly string[], signal: AbortSignal): Promise<void> {
		return this.groups.reorder(sectionId, sessionIds, signal);
	}
}
