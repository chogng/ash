import type { IReader } from '../../../../../base/common/observable.js';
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

export type SessionGroupingContext = Pick<ISession, 'sessionId' | 'workspace' | 'management' | 'providerLabel' | 'status' | 'isRead'>;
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
	readonly group?: ISessionGroup;
	readonly expandedDescription?: string;
	readonly project?: ProjectSummary;
	readonly projectAppearance?: CatalogProjectAppearance;
	readonly projectOperations?: SessionsCatalogProjectOperations;
	readonly catalogProjectId?: string;
	readonly startChat?: SessionsCatalogProject['startChat'];
	readonly preview?: SessionListPreviewContent;
	readonly readCollapsedStatus?: SessionStatusReader;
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
	/** Stable inputs captured by the live readers, excluding data read through observables. */
	readonly statusInputs?: readonly unknown[];
	readonly readManagement?: (reader: IReader | undefined) => SessionManagementInfo | undefined;
	readonly readStatus?: SessionStatusReader;
	readonly catalog?: SessionsCatalogRow;
	readonly standalone?: ISessionsListRecentItem;
	readonly projectName?: string;
	readonly readCollapsedStatus?: SessionStatusReader;
	readonly forkSource?: { readonly title: string; readonly open?: () => void; };
	readonly defaultIcon?: Icon;
	readonly preview?: SessionListPreviewContent;
	readonly pullRequest?: { readonly icon?: ThemeIcon; readonly description: string; };
}

export type SessionStatusGroup = 'needsInput' | 'working' | 'ready' | 'idle';
export type SessionListState = SessionStatusGroup | 'failed';
export type SessionStatusReader = (reader: IReader | undefined) => SessionListStatus | undefined;
export interface SessionListStatus {
	readonly state: SessionListState;
	/** Failed checks share the failure dot but rank below an execution failure. */
	readonly failingCI?: boolean;
	readonly label?: string;
}

export type SessionItemKind = 'session' | 'thread' | 'catalog' | 'reference' | 'draft' | 'showMore';
export type SessionListElementKind = SessionItemKind | 'section' | 'group' | 'project' | 'status';

/** Identifies one tree row, including a nested thread or fork reference. */
export interface SessionListElement {
	readonly id: string;
	readonly kind: SessionListElementKind;
	readonly section?: string;
	readonly projectId?: string;
	readonly sectionOrderId?: string;
	readonly rowOrderId?: string;
	readonly sessionCollapseId?: string;
	parentProject?: string;
	parentSection?: string;
	parentProjectId?: string;
	groupDropTarget?: boolean;
	groupDepth?: number;
	threadDepth?: number;
	data: {
		readonly title: string;
		readonly item?: SessionItemData;
		readonly header?: SessionSectionData;
	};
}
