import assert from 'node:assert/strict';
import { test } from 'mocha';
import { AnimationBudgetController } from '../../../worker/modAnimation/animationBudgetController.js';

test('animation budgets ignore brief spikes, reduce pixels first and recover gradually', () => {
	const scheduler = new AnimationBudgetController();
	const normal = scheduler.budget;
	scheduler.record(.00625, 60);
	for (let n = 0; n < 60; n++) scheduler.record(.00625, .5);
	assert.equal(scheduler.budget, normal);
	for (let n = 0; n < 12; n++) scheduler.record(.00625, 7);
	assert.ok(scheduler.budget.maxPixels < normal.maxPixels);
	assert.equal(scheduler.budget.maxParticles, normal.maxParticles);
	for (let n = 0; n < 36; n++) scheduler.record(.00625, 7);
	assert.equal(scheduler.budget.maxParticles, 1024);
	for (let n = 0; n < 300; n++) scheduler.record(.01, 1);
	assert.notEqual(scheduler.budget, normal);
	for (let n = 0; n < 700; n++) scheduler.record(.01, 1);
	assert.equal(scheduler.budget, normal);
});

test('animation refresh detection ignores isolated fast frames and sleeping timers', () => {
	for (const hz of [120, 144, 160]) {
		const scheduler = new AnimationBudgetController();
		scheduler.record(1 / hz, .2);
		assert.equal(scheduler.highRefresh, false);
		for (let i = 0; i < 30; i++) scheduler.record(1 / hz, .2);
		assert.equal(scheduler.highRefresh, true);
		// Missing a refresh and then sleeping must not switch canvases at the next edit.
		scheduler.record(2 / hz, .2);
		for (let i = 0; i < 180; i++) scheduler.record(1 / 30, .2);
		assert.equal(scheduler.highRefresh, true);
		for (let i = 0; i < 30; i++) scheduler.record(1 / 60, .2);
		assert.equal(scheduler.highRefresh, false);
	}
});
