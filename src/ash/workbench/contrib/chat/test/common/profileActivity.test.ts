import assert from 'node:assert/strict';
import { test } from 'mocha';
import type { DailyModelUsage } from '../../../../../platform/agentHost/common/agent.js';
import { isUsageUnreported, profileActivity, referenceAmount, rollingBoundaries, yearBoundaries } from '../../common/profileActivity.js';

function usage(calls: number, input: number, output: number, complete = true, provider: string | null = null, model: string | null = null): DailyModelUsage {
	if (!calls) return [];
	const detail = { reported: calls, complete };
	return [{
		provider, model, usage: {
			modelInvocations: calls, inputTokens: { reported: input, complete }, outputTokens: { reported: output, complete: true },
			cachedInputTokens: detail, cacheWriteInputTokens: detail, reasoningTokens: detail,
		}
	}];
}

test('Profile calendar includes leap days and ends at the next local January', () => {
	const days = yearBoundaries(2024);
	assert.equal(days.length, 367);
	assert.equal(days[59], new Date(2024, 1, 29).getTime());
	assert.equal(days[366], new Date(2025, 0, 1).getTime());
	assert.equal(yearBoundaries(2025).length, 366);
	assert.ok(days.every(time => new Date(time).getHours() === 0));
});

test('Profile groups partial weeks from Monday, preserves lower bounds and counts active days without double counting token details', () => {
	// Friday, Saturday, Sunday, Monday and a future Tuesday.
	const days = yearBoundaries(2021);
	const data = profileActivity(days, [usage(1, 8, 2), usage(2, 3, 1), usage(0, 0, 0), usage(1, 0, 0, false), usage(4, 99, 8)], days[3]);
	assert.equal(data.offset, 4);
	assert.equal(data.active, 3);
	assert.equal(data.longest, 2);
	assert.equal(data.daily.length, 4);
	assert.deepEqual(data.weekly, [
		{ start: days[0], end: days[2], tokens: { reported: 14, complete: true }, invocations: 3 },
		{ start: days[3], end: days[3], tokens: { reported: 0, complete: false }, invocations: 1 },
	]);
	assert.deepEqual(data.cumulative.map(day => day.tokens.reported), [10, 14, 14, 14]);
	assert.deepEqual(data.total, { start: days[0], end: days[3], tokens: { reported: 14, complete: false }, invocations: 4 });
	assert.deepEqual(data.input, { reported: 11, complete: false });
	assert.deepEqual(data.output, { reported: 3, complete: true });
	assert.deepEqual(data.cached, { reported: 4, complete: false });
	assert.deepEqual(data.reasoning, { reported: 4, complete: false });
});

test('Profile includes both partial weeks in a leap year starting on Sunday', () => {
	const days = yearBoundaries(2012);
	const data = profileActivity(days, Array.from({ length: 366 }, () => usage(0, 0, 0)), days[366]);
	assert.equal(data.weekly.length, 54);
	assert.equal(data.weekly[53].start, days[365]);
	assert.equal(data.total.tokens.reported, 0);
	assert.equal(data.longest, 0);
});

test('Profile rolls through local dates with a fixed weekday row and no future cells', () => {
	for (const today of [new Date(2024, 1, 29), new Date(2025, 0, 1), new Date(2026, 11, 13), new Date(2026, 11, 14)]) {
		const days = rollingBoundaries(today);
		assert.equal(days.length, 366);
		assert.equal(days[364], today.getTime());
		assert.ok(days.every(time => new Date(time).getHours() === 0));
		assert.deepEqual(rollingBoundaries(new Date(days[365])).slice(0, -1), days.slice(1));
		const data = profileActivity(days, days.slice(1).map(() => usage(1, 2, 3)), today.getTime());
		assert.equal(data.daily.length, 365);
		assert.equal(data.weekly.length, 53);
		assert.equal((data.offset + 364) % 7, (today.getDay() + 6) % 7);
		assert.equal(data.weekly[52].end, today.getTime());
		assert.equal(data.longest, 365);
		assert.equal(data.total.tokens.reported, 365 * 5);
		assert.equal(data.input.reported, 365 * 2);
	}
});

test('Profile distinguishes missing usage from zero and partial totals', () => {
	const days = yearBoundaries(2026);
	const data = profileActivity(days, [usage(0, 0, 0), usage(1, 0, 0, false), usage(1, 0, 12, false)], days[3]);
	assert.deepEqual(data.daily.map(day => isUsageUnreported(day.tokens)), [false, true, false]);
	assert.deepEqual(data.total.tokens, { reported: 12, complete: false });
	assert.equal(data.active, 2);
});

test('Profile anchors months to visible days and calendar weeks across the year boundary', () => {
	const days = rollingBoundaries(new Date(2026, 11, 13));
	const data = profileActivity(days, days.slice(1).map(() => usage(0, 0, 0)), days[364]);
	assert.equal(data.months.length, 13);
	assert.deepEqual(data.months[0], { start: days[0], day: 0, week: 0 });
	assert.deepEqual(data.months[1], { start: new Date(2026, 0, 1).getTime(), day: 18, week: 3 });
});

test('Profile groups model usage across days by provider without counting subsets twice', () => {
	const days = yearBoundaries(2026);
	const data = profileActivity(days, [
		[...usage(1, 6, 2, true, 'b', 'same'), ...usage(2, 3, 2, true, 'a', 'same')],
		[...usage(1, 0, 4, false, 'a', 'same'), ...usage(1, 0, 0, false)],
		usage(1, 90, 30, true, 'ignored', 'future'),
	], days[1]);
	assert.deepEqual(data.models.map(row => [row.provider, row.model, row.invocations, row.tokens]), [
		['a', 'same', 3, { reported: 9, complete: false }],
		['b', 'same', 1, { reported: 8, complete: true }],
		[null, null, 1, { reported: 0, complete: false }],
	]);
	assert.equal(data.total.invocations, 5);
	assert.equal(data.active, 2);
	assert.equal(data.total.tokens.reported, 17);
	assert.equal(data.input.reported, 9);
	assert.equal(data.output.reported, 8);
	assert.equal(data.models[0].output.complete, true);
});

test('Profile groups calls by purpose independently of model, without double counting tokens or calls', () => {
	const days = yearBoundaries(2026);
	const group = (tokens: number) => usage(1, tokens - 1, 1, true, 'a', 'shared')[0];
	const data = profileActivity(days, [
		[group(70), { ...group(5), purpose: 'activityTitle' }, { ...group(10), purpose: 'threadRecap' }],
		[{ ...group(5), purpose: 'threadTitle' }, { ...group(10), purpose: 'activityTitle' }],
		[{ ...group(150), purpose: 'activityTitle' }],
	], days[1]);
	assert.deepEqual(data.purposes.map(row => [row.purpose, row.invocations, row.tokens.reported, row.share]), [
		['conversation', 1, 70, 0.7], ['activityTitle', 2, 15, 0.15],
		['threadTitle', 1, 5, 0.05], ['threadRecap', 1, 10, 0.1],
	]);
	assert.equal(data.models.length, 1);
	assert.equal(data.models[0].invocations, 5);
	assert.deepEqual(data.models[0].tokens, { reported: 100, complete: true });
	assert.deepEqual(data.total.tokens, data.models[0].tokens);
	assert.deepEqual(data.daily.map(day => day.tokens.reported), [85, 15]);
	assert.equal(data.weekly[0].tokens.reported, 100);
});

test('Profile shares use only reported tokens and avoid percentages for missing or zero totals', () => {
	const days = yearBoundaries(2026);
	const missing = { ...usage(1, 0, 0, false)[0], purpose: 'threadTitle' as const };
	const data = profileActivity(days, [[missing, ...usage(2, 5, 3), { ...usage(1, 0, 2, false)[0], purpose: 'threadRecap' }]], days[0]);
	assert.deepEqual(data.total.tokens, { reported: 10, complete: false });
	assert.deepEqual(data.purposes.map(row => row.share), [0.8, undefined, 0.2]);
	assert.equal(profileActivity(days, [usage(1, 0, 0)], days[0]).purposes[0].share, undefined);
	assert.deepEqual(profileActivity(days, [[]], days[0]).purposes, []);
});

test('Historical reference costs keep sub-cent precision and large integer amounts', () => {
	assert.equal(referenceAmount('USD', '1'), 'USD 0.000000000001');
	assert.equal(referenceAmount('CNY', '123456789012345678901234'), 'CNY 123456789012.345678901234');
	assert.equal(referenceAmount('USD', '0'), 'USD 0.00');
});
