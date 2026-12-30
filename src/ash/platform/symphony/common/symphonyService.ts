import type { CancellationToken } from '../../../base/common/cancellation.js';
import { localize } from '../../../nls.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';
import { Event } from '../../../base/common/event.js';
import type { URI } from '../../../base/common/uri.js';

export type SymphonyGrouping = 'none' | 'status' | 'assignee' | 'creator' | 'priority' | 'project' | 'milestone' | 'label' | 'workflow';
export type SymphonyOrdering = 'priority' | 'status' | 'title' | 'assignee' | 'created' | 'updated' | 'dueDate' | 'identifier';
export type SymphonyDisplayProperty = 'id' | 'status' | 'assignee' | 'creator' | 'priority' | 'project' | 'dueDate' | 'milestone' | 'labels' | 'links' | 'timeInStatus' | 'created' | 'updated' | 'pullRequests';

export interface SymphonyDisplayOptions {
	readonly layout: 'list' | 'board';
	readonly columns: SymphonyGrouping;
	readonly rows: SymphonyGrouping;
	readonly ordering: SymphonyOrdering;
	readonly reverseColumns: boolean;
	readonly reverseOrdering: boolean;
	readonly completedByRecency: boolean;
	readonly showSubIssues: boolean;
	readonly showEmptyColumns: boolean;
	readonly properties: readonly SymphonyDisplayProperty[];
}

export interface SymphonyProjectDetails {
	readonly issueTeamId?: string;
	readonly name: string;
	readonly description: string;
	readonly repositoryUrls: readonly string[];
	readonly sourceFolders: readonly URI[];
}

export interface SymphonyProjectRecord extends SymphonyProjectDetails {
	readonly id: string;
	readonly revision: number;
	readonly createdAtMs: number;
	readonly updatedAtMs: number;
	readonly defaultTeamId?: string;
	readonly defaultDisplay?: SymphonyDisplayOptions;
	readonly archived: boolean;
}

/** Scheduling projection of shared Projects. Listing returns only the current scheduling scope. */
export interface ISymphonyProjectCatalog {
	setIncluded(project: Pick<SymphonyProjectRecord, 'id' | 'revision'>, included: boolean): Promise<void>;
	list(): Promise<readonly SymphonyProjectRecord[]>;
	read(id: string): Promise<SymphonyProjectRecord>;
	edit(project: SymphonyProjectRecord, details: SymphonyProjectDetails): Promise<SymphonyProjectRecord>;
	setDefaultDisplay(project: SymphonyProjectRecord, display: SymphonyDisplayOptions): Promise<SymphonyProjectRecord>;
	addSourceFolder(project: SymphonyProjectRecord, folder: URI): Promise<SymphonyProjectRecord>;
}

export type SymphonyStatus = 'pending' | 'starting' | 'running' | 'blocked' | 'retrying' | 'stopping' | 'paused' | 'completed';
export type SymphonyControl = 'run' | 'pause' | 'complete';
export type SymphonyBoardStage = 'todo' | 'inProgress' | 'attention' | 'inReview' | 'done';
export type SymphonySubmitMode = 'queue' | 'backlog';
export type SymphonyPullTarget =
	| { readonly workflowId: string; readonly requiredLabels?: readonly string[]; }
	| { readonly repository: string; readonly directory: string; readonly requiredLabels: readonly string[]; };
export interface SymphonyTaskTarget {
	readonly priority?: number;
	readonly labels?: string[];
	readonly directory: string;
	readonly template: 'maintenance' | 'development';
	readonly repository?: string;
	readonly commandId?: string;
}
export interface SymphonyIssueTarget {
	readonly id: string;
	readonly projectId: string;
	readonly repository: { readonly host: string; readonly owner: string; readonly name: string; };
}

export interface SymphonyIssueEditor {
	readonly revision: string;
	readonly title: string;
	readonly body: string;
	readonly state: 'open' | 'closed';
	readonly labels: readonly string[];
	readonly assignees: readonly string[];
	readonly canEdit: boolean;
	readonly canClose: boolean;
	readonly canReopen: boolean;
	readonly canLabel: boolean;
	readonly canAssign: boolean;
}

export type SymphonyIssueUpdate = Partial<Pick<SymphonyIssueEditor, 'title' | 'body' | 'state' | 'labels' | 'assignees'>>;

export interface SymphonyIssueSettings {
	readonly autoSync: boolean;
	readonly intervalMinutes: number;
	readonly autoFetchLabels: boolean;
	readonly autoDispatch: boolean;
	readonly teamId: string | null;
	readonly maxConcurrentAgents: number;
	readonly useIssueWorktrees: boolean;
	readonly independentReview: boolean;
	readonly maxReworkRounds: number;
	readonly mergeAfterTests: boolean;
	readonly confirmBeforeMerge: boolean;
}

export type SymphonyIssueSettingChange = {
	[K in keyof SymphonyIssueSettings]: { readonly type: K; readonly value: SymphonyIssueSettings[K]; }
}[keyof SymphonyIssueSettings];

export interface SymphonyAutomation {
	readonly intervalMinutes?: number;
	readonly autoDispatch: boolean;
	readonly maxConcurrentAgents: number;
}
export interface SymphonyWorkflow {
	readonly projectId?: string;
	readonly planFirst: boolean;
	readonly automation?: SymphonyAutomation;
	readonly customAutomation: boolean;
	readonly requiredLabels: readonly string[];
	readonly id: string;
	readonly directory: string;
	readonly tracker: 'local' | 'github';
	readonly repository?: string;
	readonly enabled: boolean;
	readonly autoDispatch: boolean;
	readonly pullRequested: boolean;
	readonly pullError?: string;
	readonly error: string | undefined;
}
export interface SymphonyConversation {
	readonly backlog?: boolean;
	readonly planFirst?: boolean;
	readonly pendingPlanTurnId?: string;
	readonly reviewTurnId?: string;
	readonly projectId?: string;
	readonly id: string;
	readonly workflowId: string;
	readonly identifier: string;
	readonly title: string;
	readonly status: SymphonyStatus;
	readonly stage: SymphonyBoardStage;
	readonly issueUrl: URI | undefined;
	readonly issueState: string | undefined;
	readonly labels: readonly string[];
	readonly assignees?: readonly string[];
	readonly creator?: string;
	readonly parentIssueId?: string;
	readonly milestone?: string;
	readonly dueAtMs?: number;
	readonly createdAtMs?: number;
	readonly updatedAtMs?: number;
	readonly statusChangedAtMs?: number;
	readonly completedAtMs?: number;
	readonly priority: number | undefined;
	readonly sessionId: string | undefined;
	readonly threadId: string | undefined;
	readonly tokens: number;
	readonly tokensComplete: boolean;
	readonly durationMs: number;
	readonly error: string | undefined;
}
export interface SymphonyMessage { readonly id: string; readonly role: 'user' | 'assistant'; readonly text: string; }
export interface SymphonySnapshot { readonly issueSettings?: SymphonyIssueSettings; readonly workflows: readonly SymphonyWorkflow[]; readonly conversations: readonly SymphonyConversation[]; }

/** Profile-owned scheduling exposed through the window's existing App Server connection. */
export interface ISymphonyBackend {
	readonly _serviceBrand: undefined;
	/** Whether this host supports the service, independent of the current connection state. */
	readonly isAvailable: boolean;
	readonly onDidChange: Event<void>;
	readonly projects?: ISymphonyProjectCatalog;
	read(): Promise<SymphonySnapshot>;
	readIssue(target: SymphonyIssueTarget, token: CancellationToken): Promise<SymphonyIssueEditor>;
	updateIssue(target: SymphonyIssueTarget, expectedRevision: string, change: SymphonyIssueUpdate): Promise<void>;
	publish(projectId: string, id: string, repository: string): Promise<SymphonyConversation>;
	submit(target: SymphonyTaskTarget, title: string, prompt: string, mode?: SymphonySubmitMode, projectId?: string): Promise<SymphonyConversation>;
	control(id: string, control: SymphonyControl, planTurnId?: string, resultTurnId?: string): Promise<void>;
	updateIssueSetting(change: SymphonyIssueSettingChange): Promise<void>;
	enable(workflowId: string, enabled: boolean, settings: { projectId: string; automation?: SymphonyAutomation; }): Promise<void>;
	pull(target: SymphonyPullTarget, projectId?: string): Promise<void>;
	messages(id: string): Promise<{ readonly conversation: SymphonyConversation; readonly description: string; readonly messages: readonly SymphonyMessage[]; }>;
}

export const ISymphonyBackendService = createServiceIdentifier<ISymphonyBackend>('symphonyBackendService');

async function unavailable(): Promise<never> {
	throw new Error(localize('symphony.backendUnavailable', 'This host does not support the built-in Symphony scheduler.'));
}

export const NullSymphonyBackendService: ISymphonyBackend = {
	_serviceBrand: undefined,
	isAvailable: false,
	onDidChange: Event.None,
	async read() {
		throw new Error(localize('symphony.unavailable', 'Connect Ash to an App Server with Symphony support to schedule tasks.'));
	},
	readIssue: unavailable,
	updateIssue: unavailable,
	publish: unavailable,
	submit: unavailable,
	control: unavailable,
	updateIssueSetting: async () => { },
	enable: unavailable,
	pull: unavailable,
	messages: unavailable,
};
