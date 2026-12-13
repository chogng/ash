import type { DailyModelUsage, ModelUsageGroup, ModelUsageTotal } from '../../../../platform/agentHost/common/agent.js';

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

// Advance by local calendar dates so a DST transition never shifts a bucket.
export function rollingBoundaries(today: Date): number[] {
	const year = today.getFullYear();
	const month = today.getMonth();
	const first = today.getDate() - 364;
	return Array.from({ length: 366 }, (_, index) => new Date(year, month, first + index).getTime());
}

function add(left: ModelUsageTotal, right: ModelUsageTotal): ModelUsageTotal {
	return { reported: left.reported + right.reported, complete: left.complete && right.complete };
}

function combine(first: ActivityPoint, next: ActivityPoint): ActivityPoint {
	return { start: first.start, end: next.end, tokens: add(first.tokens, next.tokens), invocations: first.invocations + next.invocations };
}

export function isUsageUnreported(tokens: ModelUsageTotal): boolean {
	return !tokens.complete && tokens.reported === 0;
}

const zero: ModelUsageTotal = { reported: 0, complete: true };

export function profileActivity(boundaries: readonly number[], days: readonly DailyModelUsage[], now: number) {
	const grouped = new Map<string, Pick<ModelUsageGroup, 'provider' | 'model'> & {
		input: ModelUsageTotal; output: ModelUsageTotal; invocations: number;
	}>();
	let input = zero;
	let output = zero;
	let cached = zero;
	let cacheWrite = zero;
	let reasoning = zero;
	const daily: ActivityPoint[] = [];
	const weekly: ActivityPoint[] = [];
	const cumulative: ActivityPoint[] = [];
	const months: { start: number; day: number; week: number; }[] = [];
	const offset = (new Date(boundaries[0]).getDay() + 6) % 7;
	let active = 0;
	let streak = 0;
	let longest = 0;
	for (const [index, groups] of days.entries()) {
		const start = boundaries[index];
		if (start > now) break;
		const point = { start, end: start, tokens: zero, invocations: 0 };
		for (const { provider, model, usage } of groups) {
			const key = JSON.stringify([provider, model]);
			const group = grouped.get(key) ?? { provider, model, input: zero, output: zero, invocations: 0 };
			group.input = add(group.input, usage.inputTokens);
			group.output = add(group.output, usage.outputTokens);
			group.invocations += usage.modelInvocations;
			grouped.set(key, group);
			point.tokens = add(point.tokens, add(usage.inputTokens, usage.outputTokens));
			point.invocations += usage.modelInvocations;
			input = add(input, usage.inputTokens);
			output = add(output, usage.outputTokens);
			cached = add(cached, usage.cachedInputTokens);
			cacheWrite = add(cacheWrite, usage.cacheWriteInputTokens);
			reasoning = add(reasoning, usage.reasoningTokens);
		}
		daily.push(point);
		const week = Math.floor((offset + index) / 7);
		if (index === 0 || new Date(start).getDate() === 1) months.push({ start, day: index, week });
		weekly[week] = weekly[week] ? combine(weekly[week], point) : point;
		cumulative.push(index ? combine(cumulative[index - 1], point) : point);
		if (point.invocations) {
			active++;
			longest = Math.max(longest, ++streak);
		} else {
			streak = 0;
		}
	}
	const models = Array.from(grouped.values(), group => ({ ...group, tokens: add(group.input, group.output) }));
	models.sort((a, b) => b.tokens.reported - a.tokens.reported || b.invocations - a.invocations
		|| (a.model ?? '').localeCompare(b.model ?? '') || (a.provider ?? '').localeCompare(b.provider ?? ''));
	return {
		offset, months, models,
		daily, weekly, cumulative, active, longest, total: cumulative[cumulative.length - 1],
		input, output, cached, cacheWrite, reasoning,
	};
}
