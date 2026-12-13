import type { ModelUsageSummary, ModelUsageTotal } from '../../../../platform/agentHost/common/agent.js';

export type ActivityPeriod = 'daily' | 'weekly' | 'cumulative';

export interface ActivityPoint {
	readonly start: number;
	readonly end: number;
	readonly tokens: ModelUsageTotal;
	readonly invocations: number;
}

/** Local midnights, with one exclusive end. Adding 24 hours would shift dates across DST. */
export function yearBoundaries(year: number): number[] {
	const result: number[] = [];
	for (let day = 1; ; day++) {
		const date = new Date(year, 0, day);
		result.push(date.getTime());
		if (date.getFullYear() !== year) return result;
	}
}

function add(left: ModelUsageTotal, right: ModelUsageTotal): ModelUsageTotal {
	return { reported: left.reported + right.reported, complete: left.complete && right.complete };
}

function combine(first: ActivityPoint, next: ActivityPoint): ActivityPoint {
	return { start: first.start, end: next.end, tokens: add(first.tokens, next.tokens), invocations: first.invocations + next.invocations };
}

export function profileActivity(boundaries: readonly number[], days: readonly ModelUsageSummary[], now: number) {
	const daily: ActivityPoint[] = [];
	const weekly: ActivityPoint[] = [];
	const cumulative: ActivityPoint[] = [];
	const offset = (new Date(boundaries[0]).getDay() + 6) % 7;
	let active = 0;
	let streak = 0;
	let longest = 0;
	for (const [index, usage] of days.entries()) {
		const start = boundaries[index];
		if (start > now) break;
		const point = { start, end: start, tokens: add(usage.inputTokens, usage.outputTokens), invocations: usage.modelInvocations };
		daily.push(point);
		const week = Math.floor((offset + index) / 7);
		weekly[week] = weekly[week] ? combine(weekly[week], point) : point;
		cumulative.push(index ? combine(cumulative[index - 1], point) : point);
		if (point.invocations) {
			active++;
			longest = Math.max(longest, ++streak);
		} else {
			streak = 0;
		}
	}
	const elapsed = days.slice(0, daily.length);
	const total = (metric: Exclude<keyof ModelUsageSummary, 'modelInvocations'>): ModelUsageTotal =>
		elapsed.reduce<ModelUsageTotal>((sum, day) => add(sum, day[metric]), { reported: 0, complete: true });
	return {
		year: new Date(boundaries[0]).getFullYear(), offset, length: days.length,
		daily, weekly, cumulative, active, longest, total: cumulative[cumulative.length - 1],
		input: total('inputTokens'), output: total('outputTokens'), cached: total('cachedInputTokens'),
		cacheWrite: total('cacheWriteInputTokens'), reasoning: total('reasoningTokens'),
	};
}
