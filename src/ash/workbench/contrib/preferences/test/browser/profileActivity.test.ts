import assert from 'node:assert/strict';
import { test } from 'mocha';
import type { ModelUsageSummary } from '../../../../../platform/agentHost/common/agent.js';
import { profileActivity, yearBoundaries } from '../../browser/profileActivity.js';

function usage(calls: number, input: number, output: number, complete = true): ModelUsageSummary {
	const detail = { reported: calls, complete };
	return {
		modelInvocations: calls, inputTokens: { reported: input, complete }, outputTokens: { reported: output, complete: true },
		cachedInputTokens: detail, cacheWriteInputTokens: detail, reasoningTokens: detail,
	};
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
