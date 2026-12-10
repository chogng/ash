import type { Event } from '../../../../base/common/event.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { DirectoryChatAgent, StartTurnOptions } from '../../../services/chat/common/chatService.js';

export const OPEN_SESSION_COMPARISON_COMMAND_ID = 'sessions.openComparison';
export const COMPARE_AGENTS_TOOLS_ENABLED_SETTING = 'sessions.chat.compareAgents.tools.enabled';

export interface ComparisonThread {
	readonly sessionId: string;
	readonly threadId: string;
	readonly afterTurn?: string;
}

export type ComparisonParticipantSettings = Pick<StartTurnOptions, 'model' | 'reasoningEffort' | 'approvalMode'>;

interface ISessionComparisonAttemptConfiguration {
	readonly number: number;
	readonly agent: string;
	readonly settings?: ComparisonParticipantSettings;
}

export interface ComparisonAttempt extends ComparisonThread, ISessionComparisonAttemptConfiguration { }

interface ComparisonDecision {
	readonly topic: string;
	readonly recommended: number;
	readonly options: readonly { readonly attempt: number; readonly assessment: string; }[];
}

export interface ISessionComparisonVerdict {
	readonly winner: number;
	readonly comparison: string;
	readonly validation: string;
	readonly quality: string;
	readonly solution: string;
	readonly decisions?: readonly ComparisonDecision[];
}

export interface ISessionComparison {
	readonly id: string;
	readonly providerId: string;
	readonly source: ComparisonThread;
	readonly sourceSequence: number;
	readonly task: string;
	readonly isolated: boolean;
	readonly folderless?: boolean;
	readonly workspace?: string;
	readonly attempts: readonly ComparisonAttempt[];
	readonly failedAttempts?: readonly ISessionComparisonAttemptConfiguration[];
	readonly judgeAgent?: DirectoryChatAgent;
	readonly judgeSettings?: ComparisonParticipantSettings;
	readonly synthesisAgent?: DirectoryChatAgent;
	readonly synthesisSettings?: ComparisonParticipantSettings;
	readonly judgeFailed?: boolean;
	readonly judge?: ComparisonThread;
	readonly synthesis?: ComparisonThread;
	readonly verdict?: ISessionComparisonVerdict;
}

export interface ISessionComparisonSynthesisDraft {
	readonly choices: readonly (number | null)[];
	readonly instructions: string;
}

export interface ISessionComparisonService {
	readonly onDidChange: Event<void>;
	getComparison(id: string): ISessionComparison | undefined;
	list(): readonly ISessionComparison[];
	save(comparison: ISessionComparison): Promise<void>;
	readSynthesisDraft(id: string): ISessionComparisonSynthesisDraft;
	saveSynthesisDraft(id: string, draft: ISessionComparisonSynthesisDraft): void;
	runExclusive(id: string, run: (comparison: ISessionComparison) => Promise<void>): Promise<void>;
}

export const ISessionComparisonService = createServiceIdentifier<ISessionComparisonService>('sessionComparisonService');
