import type { ModelReasoningEffort, ModelRef } from '../../../../platform/models/common/agentModels.js';
import type { URI } from '../../../../base/common/uri.js';

import type { AutomationSchedule as IAutomationSchedule } from '../../../../platform/automations/common/automation.js';

export type { IAutomationSchedule };

export function localAutomationTimeZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export interface AutomationTarget {
	readonly model?: ModelRef;
	readonly reasoningEffort?: ModelReasoningEffort;
	readonly projectId?: string;
	readonly providerId: string;
	readonly directory: string;
	readonly session: { readonly type: 'new'; } | { readonly type: 'newChat'; } | { readonly type: 'continue'; readonly sessionId: string; readonly threadId: string; };
}

export interface IAutomationDescriptor {
	/** Dedicated workflow controls preserve its provider condition and captured target. */
	readonly kind?: 'pullRequestFollowUp';
	readonly id: string;
	readonly name: string;
	readonly prompt: string;
	readonly target: AutomationTarget;
	readonly schedule: IAutomationSchedule;
	readonly enabled: boolean;
	readonly revision: number;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly nextRunAt: number | null;
}

export interface IAutomationRun {
	readonly id: string;
	readonly automationId: string;
	readonly providerId: string;
	readonly revision: number;
	/** Immutable inputs captured by the host when this run was created. */
	readonly definition: { readonly name: string; readonly prompt: string; readonly target: AutomationTarget; readonly schedule: IAutomationSchedule; };
	readonly status: 'pending' | 'running' | 'needsInput' | 'stopping' | 'completed' | 'failed' | 'stopped' | 'skipped';
	readonly scheduledAt: number;
	readonly startedAt: number | null;
	readonly finishedAt: number | null;
	readonly sessionId: string | null;
	readonly threadId: string | null;
	readonly turnId: string | null;
	readonly sessionResource?: URI;
	readonly message: string | null;
}

export function isTerminalAutomationRun(run: Pick<IAutomationRun, 'status'>): boolean {
	return ['completed', 'failed', 'stopped', 'skipped'].includes(run.status);
}

export function getActiveAutomationRun(id: string, runs: readonly IAutomationRun[]): IAutomationRun | undefined {
	return runs.find(run => run.automationId === id && !isTerminalAutomationRun(run));
}

export interface IAutomationRunResult {
	readonly output: string;
	readonly files: readonly { readonly path: string; readonly kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'typeChanged'; readonly additions: number; readonly deletions: number; }[] | undefined;
}
