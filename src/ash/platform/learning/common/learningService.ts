import type { Event } from '../../../base/common/event.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export type LearningMode = 'chat' | 'code';
export type LearningVote = 'up' | 'down';
export type LearningStatus = 'exploring' | 'current' | 'suggested' | 'enabled' | 'archived';
export interface LearningSpace {
	readonly mode: LearningMode;
	readonly project: string | null;
}
export interface LearningPolicy {
	readonly organize: boolean;
	readonly recall: boolean;
	readonly maintainMemory: boolean;
	readonly suggestSkills: boolean;
	readonly dailyCalls: number;
	readonly idleMinutes: number;
}
export interface LearningSummary {
	readonly id: string;
	readonly title: string;
	readonly collection: string;
	readonly kind: 'page' | 'skill';
	readonly status: LearningStatus;
	readonly owner: 'user' | 'agent';
	readonly revision: number;
	readonly updatedAt: number;
	readonly pending: boolean;
}
export interface LearningCheck {
	readonly request: string;
	readonly shouldTrigger: boolean;
	readonly criterion: string;
	readonly triggered: boolean;
	readonly previousTriggered: boolean | null;
	readonly baseline: boolean;
	readonly previous: boolean | null;
	readonly candidate: boolean;
	readonly reason: string;
}
export interface LearningSource {
	readonly session: string;
	readonly thread: string;
	readonly turn: string;
	readonly item: string;
}
export interface LearningOrigin {
	readonly kind: 'asset' | 'projectText';
	readonly id: string;
	readonly title: string;
}
export interface LearningContent {
	readonly origin: LearningOrigin | null;
	readonly body: string;
	readonly reason: string;
	readonly description: string;
	readonly sources: readonly LearningSource[];
	readonly links: readonly string[];
	readonly evaluation: { readonly model: string; readonly passed: boolean; readonly checks: readonly LearningCheck[]; } | null;
}
export interface LearningPage {
	readonly impact: Readonly<Record<'exposures' | 'citations' | 'applied' | 'helpful' | 'harmful' | 'corrections', number>>;
	readonly summary: LearningSummary;
	readonly content: LearningContent;
	readonly suggestion: LearningContent | null;
	readonly history: readonly LearningSummary[];
	readonly sharedWith: readonly LearningSpace[];
	readonly vote: LearningVote | null;
}
export interface LearningActivity {
	readonly time: number;
	readonly outcome: 'completed' | 'noChanges' | 'noEvidence' | 'cancelled' | 'budgetReached' | 'retrying' | 'failed' | 'unavailable';
	readonly pages: number;
	readonly skills: number;
	readonly memories: number;
	readonly turns: number;
	readonly calls: number;
}
export interface LearningView {
	readonly memoryReady: boolean | null;
	readonly connected: readonly { readonly space: LearningSpace; readonly page: string; readonly title: string; readonly paused: boolean; }[];
	readonly projects: readonly { readonly id: string; readonly name: string; readonly mode: LearningMode; }[];
	readonly policy: LearningPolicy;
	readonly policyRevision: number;
	readonly pages: readonly LearningSummary[];
	readonly total: number;
	readonly page: LearningPage | null;
	readonly activity: readonly LearningActivity[];
	readonly metrics: Readonly<Record<'completed' | 'retrieved' | 'exposures' | 'applied' | 'citations' | 'corrections' | 'helpful' | 'harmful' | 'unknown' | 'up' | 'down', number>>;
	readonly queued: number;
	readonly running: boolean;
	readonly callsToday: number;
}

export type LearningAction =
	| { type: 'configure'; policy: LearningPolicy; }
	| { type: 'organize'; } | { type: 'cancel'; } | { type: 'clearHistory'; }
	| { type: 'save'; origin: LearningOrigin | null; id: string | null; title: string; collection: string; body: string; links: string[]; }
	| { type: 'restore'; id: string; revision: number; }
	| { type: 'accept'; id: string; pending: boolean; }
	| { type: 'dismiss' | 'archive' | 'remove'; id: string; }
	| { type: 'connect'; id: string; destination: LearningSpace; connected: boolean; }
	| { type: 'rate'; id: string; vote: LearningVote; };

export interface LearningQuery {
	readonly query?: string;
	readonly page?: string;
	readonly revision?: number;
	readonly offset?: number;
}

export interface ILearningService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	read(space: LearningSpace, query?: LearningQuery): Promise<LearningView>;
	write(space: LearningSpace, expectedRevision: number, action: LearningAction): Promise<{ page: string | null; revision: number; }>;
	feedback(target: { sessionId: string; threadId: string; turnId: string; itemId: string; }, vote: LearningVote): Promise<void>;
}
export const ILearningService = createServiceIdentifier<ILearningService>('learningService');
