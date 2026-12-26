type DecisionValue = string | number | boolean | null | DecisionValue[] | DecisionObject;
interface DecisionObject {
	readonly [key: string]: DecisionValue;
}

export type IAgentDecisionContext =
	| { readonly kind: 'json'; readonly value: DecisionObject | DecisionObject[]; }
	| { readonly kind: 'text'; readonly text: string; };

interface Question {
	readonly name: string;
	readonly instructions: string;
}

export type IAgentDecisionQuestion = Question & (
	| { readonly kind: 'boolean'; readonly whenTrue?: string; readonly whenFalse?: string; }
	| { readonly kind: 'choice'; readonly options: { readonly value: string; readonly description: string; }[]; }
	| { readonly kind: 'score'; readonly levels: { readonly label: string; readonly description: string; }[]; }
);

export interface IAgentDecisionsRequest {
	readonly context: IAgentDecisionContext;
	readonly questions: IAgentDecisionQuestion[];
	readonly model?: string;
	readonly purpose?: string;
	readonly timeoutMs?: number;
}

export type IAgentDecisionAnswer = { readonly name: string; } & (
	| { readonly kind: 'refused'; }
	| { readonly kind: 'boolean'; readonly probability: number; }
	| { readonly kind: 'score'; readonly score: number; readonly level: string; readonly confidence: number; }
	| {
		readonly kind: 'choice';
		readonly value: string;
		readonly confidence: number;
		readonly tied: boolean;
		readonly probabilities: readonly { readonly value: string; readonly probability: number; }[];
	}
);

export interface IAgentDecisionsResult {
	readonly model: string;
	readonly answers: readonly IAgentDecisionAnswer[];
}

const errorKinds = ['notEnabled', 'noModel', 'unauthenticated', 'invalidRequest', 'tooLarge',
	'upstreamProtocol', 'rateLimited', 'timeout', 'unavailable', 'overloaded'] as const;
export type AgentDecisionErrorKind = typeof errorKinds[number];

export interface IAgentDecisionErrorData {
	readonly kind: AgentDecisionErrorKind;
	readonly retryAfterMs?: number;
}

export function agentDecisionErrorData(error: unknown): IAgentDecisionErrorData | undefined {
	const data = (error as { data?: Partial<IAgentDecisionErrorData>; } | null)?.data;
	if (!data?.kind || !errorKinds.includes(data.kind)) return undefined;
	const delay = data.retryAfterMs;
	return typeof delay === 'number' && Number.isFinite(delay) && delay >= 0 ? { kind: data.kind, retryAfterMs: delay } : { kind: data.kind };
}
