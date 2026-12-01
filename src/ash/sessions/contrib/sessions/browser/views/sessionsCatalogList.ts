import type { IAction } from '../../../../../base/common/actions.js';
import type { CancellationToken } from '../../../../../base/common/cancellation.js';
import type { Icon } from '../../../../../base/common/icon.js';
import type { URI } from '../../../../../base/common/uri.js';
import type { IObservable } from '../../../../../base/common/observable.js';
import type { AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import type { ProjectSummary } from '../../../../../platform/projects/common/projectService.js';
import type { ISessionStatusIcon } from '../../../../browser/sessionStatusIcon.js';
import type { ISessionsSidebarFile, ISessionsSidebarFileOpenOptions } from '../../../../services/layout/common/sessionsEntryService.js';
import type { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import type { CatalogProjectAppearance } from '../../../projects/browser/projectsService.js';
import type { SessionListOrganization } from './sessionsListActions.js';

export type SessionGroupingContext = Pick<ISession, 'sessionId' | 'workspace' | 'management'> & Partial<Pick<ISession, 'providerLabel'>>;

export interface SessionsCatalogAccessibility {
	readonly focusContext: string;
	readonly verbositySetting: AccessibilityVerbositySettingId;
	hint(): string;
}

export interface SessionsCatalogOpenOptions {
	readonly sidebarContainerId: string;
	readonly signal: AbortSignal;
}

export interface SessionsCatalogRow {
	readonly id: string;
	/** Canonical Session identity for rows backed by the Sessions catalog. */
	readonly sessionId?: string;
	readonly title: string;
	readonly groupingContext?: SessionGroupingContext;
	readonly createdAt?: number;
	readonly updatedAt?: number;
	readonly timestampSource?: { readonly key: string; load(token: CancellationToken): Promise<void>; };
	readonly selected: boolean;
	readonly status?: ISessionStatusIcon;
	readonly disabled?: boolean;
	readonly actionsDisabled?: boolean;
	readonly defaultIcon: Icon;
	readonly forkSource?: { readonly id: string; readonly title: string; readonly open?: (options?: SessionsCatalogOpenOptions) => void | Promise<void>; };
	readonly iconId?: string;
	readonly setIcon?: (icon: Icon | undefined) => void;
	readonly pinned?: boolean;
	readonly setPinned?: (pinned: boolean) => void | Promise<void>;
	readonly rename?: (title: string) => Promise<void>;
	readonly validateRename?: (title: string) => string | undefined;
	organization(): SessionListOrganization | undefined;
	open(threadId?: string, options?: SessionsCatalogOpenOptions): void | Promise<void>;
	getActions(signal: AbortSignal, sidebarContainerId?: string): readonly IAction[] | Promise<readonly IAction[]>;
}

export interface SessionsCatalogProject {
	readonly key: string;
	readonly title: string;
	readonly rows: readonly SessionsCatalogRow[];
	readonly loading: boolean;
	readonly preview?: {
		readonly description?: string;
		readonly descriptionSource?: { readonly key: string; load(token: CancellationToken): Promise<string | undefined>; };
		readonly conversationCount: number;
		readonly updatedAt?: number;
		readonly createdAt?: number;
	};
	readonly localProject?: ProjectSummary;
	readonly appearance?: CatalogProjectAppearance;
	readonly operations?: SessionsCatalogProjectOperations;
	readonly history?: { readonly label: string; readonly action: () => void; };
	readonly onExpand?: () => void;
	readonly loadMore?: () => void;
	readonly files?: {
		/** Changes when the file source or the saved local project revision changes. */
		readonly key: string;
		readonly rows: readonly SessionsCatalogProjectFile[] | undefined;
		readonly load?: (signal: AbortSignal) => Promise<void>;
	};
}

export interface SessionsCatalogProjectFile {
	readonly id: string;
	readonly name: string;
	open(options: ISessionsSidebarFileOpenOptions): Promise<void>;
	/** Resolves the available operations when a cached row is first used. */
	readonly resolveActions?: (signal: AbortSignal) => Promise<SessionsCatalogProjectFile | undefined>;
	readonly rename?: (name: string) => Promise<void>;
	readonly remove?: () => Promise<void>;
	readonly reveal?: () => Promise<URI>;
	readonly destinations?: readonly { readonly id: string; readonly title: string; move(): Promise<void>; }[];
}

export type CatalogProjectMemoryMode = 'default' | 'projectOnly';

export interface ConversationProjectEditor {
	readonly details: { readonly name: string; readonly description: string; readonly memoryMode?: CatalogProjectMemoryMode; };
	save(details: ConversationProjectEditor['details']): Promise<void>;
}

export interface CatalogProjectCreator {
	readonly label: string;
	readonly description: string;
	readonly supportsMemoryMode?: boolean;
	create(details: ConversationProjectEditor['details']): Promise<{ readonly id: string; readonly preferenceKey?: string; readonly warning?: string; }>;
}

export interface SessionsCatalogProjectOperations {
	readonly editDetails?: (signal: AbortSignal) => Promise<ConversationProjectEditor>;
	readonly archive?: () => Promise<boolean>;
	readonly remove?: { readonly removesContents: boolean; run(): Promise<boolean | void>; };
}

interface SessionsCatalogSection {
	readonly key: string;
	readonly rows: readonly SessionsCatalogRow[];
	readonly projects: readonly SessionsCatalogProject[];
}

export interface SessionsCatalogSnapshot {
	readonly sections: readonly SessionsCatalogSection[];
	readonly forkEntries?: readonly SessionsCatalogRow[];
	readonly loading: boolean;
}

export interface SessionsCatalogListInput {
	readonly snapshot: IObservable<SessionsCatalogSnapshot>;
	readonly activeFile?: IObservable<ISessionsSidebarFile | undefined>;
	loadMore?(): void;
}
