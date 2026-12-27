import type { Event } from '../../../base/common/event.js';

export type WorkflowTarget =
	| { readonly type: 'session'; readonly sessionId: string; readonly threadId: string; }
	| { readonly type: 'issue'; readonly projectId: string; readonly jobId: string; };

export interface WorkflowDefinition {
	readonly name: string;
	readonly goal: string;
	readonly paused?: boolean;
	readonly projectIds: readonly string[];
	readonly targets: readonly WorkflowTarget[];
}

export interface WorkflowRecord {
	readonly workflowId: string;
	readonly revision: number;
	readonly sessionId: string;
	readonly threadId: string;
	readonly definition: WorkflowDefinition;
}

export interface IWorkflowBackend {
	readonly tasks?: IWorkflowDispatchBackend;
	readonly onDidChange: Event<void>;
	list(): Promise<readonly WorkflowRecord[]>;
	write(commandId: string, workflowId: string, expectedRevision: number, definition: WorkflowDefinition): Promise<WorkflowRecord>;
}

export type WorkflowRoute = 'session' | 'team' | 'append' | 'issue';

export type WorkflowDestination =
	| { readonly type: 'session'; readonly projectId: string | null; readonly root: string | null; readonly team: { readonly teamId: string; readonly revision: number; } | null; }
	| { readonly type: 'append'; readonly sessionId: string; readonly threadId: string; }
	| { readonly type: 'issue'; readonly projectId: string; readonly directory: string; readonly template: 'maintenance' | 'development'; readonly mode: 'queue' | 'backlog'; };

export interface WorkflowDispatch {
	readonly workflowId: string;
	readonly expectedRevision: number;
	readonly commandId: string;
	readonly objective: string;
	readonly destination: WorkflowDestination;
}

export interface WorkflowProposal {
	readonly commandId: string;
	readonly turnId: string;
	readonly route: WorkflowRoute;
	readonly objective: string;
}

export interface WorkflowReport {
	readonly target: WorkflowTarget;
	readonly turnId: string | null;
	readonly status: string;
	readonly updatedAt: number;
	readonly excerpt: string;
}

export interface WorkflowActivity {
	readonly steps?: readonly WorkflowStep[];
	readonly proposals: readonly WorkflowProposal[];
	readonly pending: readonly WorkflowDispatch[];
	readonly reports: readonly WorkflowReport[];
}

export interface IWorkflowDispatchBackend {
	readonly supportsVerification?: boolean;
	readonly supportsReviewRequests?: boolean;
	readonly supportsPrGate?: boolean;
	readonly supportsActions?: boolean;
	readonly supportsRepair?: boolean;
	step?(request: WorkflowStepRequest): Promise<void>;
	readonly onDidChangeTask: Event<string | undefined>;
	activity(workflowId: string): Promise<WorkflowActivity>;
	dispatch(request: WorkflowDispatch): Promise<WorkflowTarget>;
	dismiss(workflowId: string, commandId: string): Promise<void>;
}

export type WorkflowCheckState = 'pending' | 'passed' | 'failed' | 'unavailable' | 'invalid' | 'changed';

export interface WorkflowStepRule {
	readonly repair?: { source: WorkflowTarget; maxAttempts: number; };
	readonly actions?: { workflow: string; artifact: string; prGate?: boolean; requestReview?: boolean; push: boolean; merge: 'never' | 'confirm' | 'automatic'; };
	readonly reportCheck?: { name: string; appSlug: string; };
	readonly additionalSources?: WorkflowTarget[];
	readonly ciSources?: WorkflowTarget[];
	readonly reportFile?: { projectId: string; root: string; path: string; };
	readonly source: WorkflowTarget;
	readonly destination: WorkflowDestination;
	readonly objective: string;
	readonly automatic: boolean;
	readonly maxP95Ms: number | null;
}

export interface WorkflowStep {
	readonly stepId: string;
	readonly revision: number;
	readonly rule: WorkflowStepRule;
	readonly actions?: {
		repository: string; number: string; branch: string; base: string; baseSha: string; writable: boolean; runId: string | null; attempt: number | null; artifactId: string | null;
		pr?: {
			state: 'ready' | 'pending' | 'changesRequested' | 'conflict' | 'behind' | 'baseChanged' | 'awaitingReview' | 'reviewPending' | 'reviewThreads' | 'draft' | 'blocked' | 'baseRewritten' | 'unavailable';
			reviewIds: string[]; changesBy?: string[]; approvedBy?: string[]; requested?: string[]; threads: number; previousBase: string | null; testedMerge: string | null;
		} | null;
	} | null;
	readonly awaitingReviewers?: string[];
	readonly reviewRequestHead?: string | null;
	readonly publishedHead?: string | null;
	readonly mergedHead?: string | null;
	readonly repairAttempts?: number;
	readonly intervention?: 'attemptsExhausted' | 'repairTimeout' | 'evidenceTimeout' | 'resultChanged' | 'deliveryFailed' | 'publicationBlocked' | 'pushUnconfirmed' | 'mergeBlocked' | 'mergeUnconfirmed' | 'reviewRequired' | 'reviewUnconfirmed' | 'reviewTimeout' | 'integrationRequired' | 'prBlocked' | 'baseRewritten' | null;
	readonly status: 'waiting' | 'authorizePublication' | 'confirmMerge' | 'merging' | 'repairing' | 'retesting' | 'needsIntervention' | 'checking' | 'review' | 'needsEvidence' | 'thresholdMissed' | 'confirm' | 'ready' | 'dispatching' | 'blocked' | 'dispatched' | 'stale' | 'reopened' | 'unavailable';
	readonly resultVersion: string | null;
	readonly sourceTurns?: readonly (string | null)[];
	readonly verification?: { readonly ci: WorkflowCheckState | null; readonly heads: readonly string[]; readonly report: WorkflowCheckState | null; readonly p95Ms: number | null; } | null;
	readonly evidence: { readonly turnId: string; readonly version: string; readonly report: string | null; readonly p95Ms: number | null; } | null;
	readonly target: WorkflowTarget | null;
}

export type WorkflowStepAction =
	| { type: 'create'; rule: WorkflowStepRule; }
	| { type: 'accept'; version: string; p95Ms: number | null; report: string | null; }
	| { type: 'authorizePublication'; version: string; head: string; }
	| { type: 'confirmMerge'; version: string; head: string; }
	| { type: 'confirm'; version: string; }
	| { type: 'retry'; version: string; }
	| { type: 'check'; }
	| { type: 'cancel'; };

export interface WorkflowStepRequest {
	readonly workflowId: string;
	readonly stepId: string;
	readonly expectedRevision: number;
	readonly action: WorkflowStepAction;
}
