import type { ModelRef } from '../../../../platform/models/common/agentModels.js';
import type { URI } from '../../../../base/common/uri.js';

/** Product schedule values are mapped to the owning provider's backend contract. */
export type IAutomationSchedule =
	| { readonly type: 'once'; readonly at: number; }
	| { readonly type: 'interval'; readonly anchor: number; readonly minutes: number; }
	| { readonly type: 'weekly'; readonly timezone: string; readonly weekdays: readonly number[]; readonly hour: number; readonly minute: number; };

export function localAutomationTimeZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export interface AutomationTarget {
	readonly model?: ModelRef;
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

export interface IAutomationRunResult {
	readonly output: string;
	readonly files: readonly { readonly path: string; readonly kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'typeChanged'; readonly additions: number; readonly deletions: number; }[] | undefined;
}
