import { localize } from '../../../../../nls.js';
import type { Icon } from '../../../../../base/common/icon.js';
import type { ThemeIcon } from '../../../../../base/common/themables.js';
import type { ProjectSummary } from '../../../../../platform/projects/common/projectService.js';
import type { ISessionGroup } from '../sessionGroupsService.js';
import type { ISessionsListRecentItem } from '../sessionsListModelService.js';
import type { SessionListPreviewContent } from '../sessionHoverContent.js';
import type { CatalogProjectAppearance } from '../projects/projectsView.js';
import type { SessionsCatalogProject, SessionsCatalogProjectOperations, SessionsCatalogRow } from './sessionsCatalogList.js';
import type { SessionsViewSelection } from '../../../../services/sessions/browser/visibleSessions.js';
import type { ISession, SessionManagementInfo } from '../../../../services/sessions/common/session.js';

export type SessionGroupingContext = Pick<ISession, 'sessionId' | 'workspace' | 'management'> & Partial<Pick<ISession, 'providerLabel'>>;
export const attentionSection = 'attention';
export const sessionNameLabel = localize('sessions.titlebar.sessionName', 'Session name');

export function validateSessionName(title: string): string | undefined {
	return title && Array.from(title).length <= 256
		? undefined : localize('sessions.titlebar.invalidName', 'Enter a name with 1 to 256 characters.');
}

export function sessionKey(id: string): string {
	return `session:${id}`;
}

export function threadKey(sessionId: string, threadId: string): string {
	return `chat:${JSON.stringify([sessionId, threadId])}`;
}

export function recentRowKey(id: string): string {
	return JSON.stringify(['recent', id]);
}

export interface SessionBucket {
	readonly id: string;
	readonly label: string;
}

export interface SessionListEntry {
	readonly id: string;
	readonly sessionId?: string;
	readonly pinned?: boolean;
	readonly disabled?: boolean;
}

export interface SessionListPlacement {
	readonly id: string;
	readonly section: string;
	readonly recentId?: string;
}

export interface ISessionProjectOrganization {
	readonly current?: string;
	readonly destinations: readonly { readonly id: string; }[];
	move(projectId: string | undefined): Promise<void>;
}

export interface ISessionListOrganization<P extends ISessionProjectOrganization = ISessionProjectOrganization> {
	readonly pinned?: boolean;
	readonly setPinned?: (pinned: boolean) => void | Promise<void>;
	readonly moveToGroup?: (id: string | null) => Promise<void>;
	readonly project?: P;
}

export interface SessionSectionData {
	readonly open?: () => void;
	readonly select?: () => void;
	readonly group?: ISessionGroup;
	readonly project?: ProjectSummary;
	readonly projectAppearance?: CatalogProjectAppearance;
	readonly projectOperations?: SessionsCatalogProjectOperations;
	readonly catalogProjectId?: string;
	readonly startChat?: SessionsCatalogProject['startChat'];
	readonly preview?: SessionListPreviewContent;
	readonly showEmptyProject?: boolean;
	readonly status?: SessionsCatalogRow['status'];
	readonly loading?: boolean;
	readonly conversationCount?: number;
	toolbar?: boolean;
}

export interface SessionItemData {
	readonly open: () => void;
	active: boolean;
	readonly selection?: SessionsViewSelection;
	readonly target?: { readonly sessionId: string; readonly threadId: string; };
	readonly selectionThreadId?: string;
	readonly management?: SessionManagementInfo;
	readonly catalog?: SessionsCatalogRow;
	readonly standalone?: ISessionsListRecentItem;
	readonly projectName?: string;
	readonly collapsedStatus?: SessionsCatalogRow['status'];
	readonly toggleForks?: () => void;
	readonly openForkSource?: () => void;
	readonly defaultIcon?: Icon;
	readonly iconKey?: string;
	readonly preview?: SessionListPreviewContent;
	readonly pullRequest?: { readonly icon?: ThemeIcon; readonly description: string; };
}

export const sessionTemplateIds = ['section', 'subgroup', 'project', 'projectLink', 'session', 'catalog', 'catalogStatic', 'reference', 'draft', 'command', 'placeholder', 'status'] as const;
export type SessionTemplateId = typeof sessionTemplateIds[number];

/** Identifies one occurrence. A conversation may appear in a project, pinned and recent at once. */
export interface SessionListElement {
	readonly id: string;
	readonly template: SessionTemplateId;
	readonly section?: string;
	readonly projectId?: string;
	readonly sectionOrderId?: string;
	readonly rowOrderId?: string;
	readonly sessionCollapseId?: string;
	parentProject?: string;
	parentSection?: string;
	parentProjectId?: string;
	groupDropTarget?: boolean;
	threadDepth?: number;
	data: {
		readonly title: string;
		readonly item?: SessionItemData;
		readonly header?: SessionSectionData;
	};
}
