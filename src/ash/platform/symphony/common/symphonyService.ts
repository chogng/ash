import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';
import type { Event } from '../../../base/common/event.js';
import type { URI } from '../../../base/common/uri.js';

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
	readonly archived: boolean;
}

/** The profile's Symphony catalog is independent of the Workbench project catalog. */
export interface ISymphonyProjectCatalog {
	list(): Promise<readonly SymphonyProjectRecord[]>;
	read(id: string): Promise<SymphonyProjectRecord>;
	create(id: string, details: SymphonyProjectDetails): Promise<SymphonyProjectRecord>;
	edit(project: SymphonyProjectRecord, details: SymphonyProjectDetails): Promise<SymphonyProjectRecord>;
	addSourceFolder(project: SymphonyProjectRecord, folder: URI): Promise<SymphonyProjectRecord>;
	archive(project: SymphonyProjectRecord): Promise<SymphonyProjectRecord>;
	restore(project: SymphonyProjectRecord): Promise<SymphonyProjectRecord>;
	ensureDefaultTeam(projectId: string, coordinatorResponsibility: string): Promise<SymphonyProjectRecord>;
	removeBot(projectId: string, memberId: string, expectedTeamRevision: number, coordinatorResponsibility: string): Promise<void>;
}

export type SymphonyStatus = 'pending' | 'starting' | 'running' | 'blocked' | 'retrying' | 'stopping' | 'paused' | 'completed';
export type SymphonyControl = 'run' | 'pause' | 'complete';
export type SymphonyBoardStage = 'todo' | 'inProgress' | 'attention' | 'inReview' | 'done';
export type SymphonySubmitMode = 'queue' | 'backlog';
export type SymphonyPullTarget = { readonly workflowId: string; } | { readonly repository: string; readonly directory: string; };
export type SymphonyTaskTarget = { readonly directory: string; readonly template: 'maintenance' | 'development'; } | { readonly workflowId: string; };
export interface SymphonyIssueSettings {
	readonly autoSync: boolean;
	readonly intervalMinutes: number;
	readonly requiredLabels: readonly string[];
	readonly autoDispatch: boolean;
	readonly teamId: string | null;
	readonly maxConcurrentAgents: number;
	readonly independentReview: boolean;
	readonly mergeAfterTests: boolean;
	readonly confirmBeforeMerge: boolean;
}

export type SymphonyIssueSettingChange = {
	[K in keyof SymphonyIssueSettings]: { readonly type: K; readonly value: SymphonyIssueSettings[K]; }
}[keyof SymphonyIssueSettings];

export interface SymphonyAutomation {
	readonly intervalMinutes?: number;
	readonly autoDispatch: boolean;
	readonly requiredLabels: readonly string[];
	readonly maxConcurrentAgents: number;
}
export interface SymphonyWorkflow {
	readonly projectId?: string;
	readonly planFirst: boolean;
	readonly automation?: SymphonyAutomation;
	readonly customAutomation: boolean;
	readonly id: string;
	readonly path: string;
	readonly directory: string;
	readonly builtin: boolean;
	readonly tracker: 'local' | 'github';
	readonly repository?: string;
	readonly enabled: boolean;
	readonly autoDispatch: boolean;
	readonly pullRequested: boolean;
	readonly error: string | undefined;
}
export interface SymphonyConversation {
	readonly pendingPlanTurnId?: string;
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
	readonly onDidChange: Event<void>;
	readonly projects?: ISymphonyProjectCatalog;
	read(): Promise<SymphonySnapshot>;
	configure(projectId: string, path: string): Promise<void>;
	submit(target: SymphonyTaskTarget, title: string, prompt: string, mode?: SymphonySubmitMode, projectId?: string): Promise<SymphonyConversation>;
	control(id: string, control: SymphonyControl, planTurnId?: string): Promise<void>;
	updateIssueSetting(change: SymphonyIssueSettingChange): Promise<void>;
	enable(workflowId: string, enabled: boolean, settings?: { projectId: string; automation?: SymphonyAutomation; }): Promise<void>;
	pull(target: SymphonyPullTarget, projectId?: string): Promise<void>;
	messages(id: string): Promise<{ readonly conversation: SymphonyConversation; readonly description: string; readonly messages: readonly SymphonyMessage[]; }>;
}

export const ISymphonyBackendService = createServiceIdentifier<ISymphonyBackend | undefined>('symphonyBackendService');
