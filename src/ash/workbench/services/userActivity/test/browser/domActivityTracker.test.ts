import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { observeWindowActivity, WindowActivity } from '../../browser/domActivityTracker.js';

test('windows suspend independently, resume on input and detach their last observer', () => {
	const first = new JSDOM('', { pretendToBeVisual: true });
	const second = new JSDOM('', { pretendToBeVisual: true });
	mock.timers.enable({ apis: ['setTimeout', 'Date'] });
	try {
		const a: WindowActivity[] = [];
		const b: WindowActivity[] = [];
		using one = observeWindowActivity(first.window.document, state => a.push(state));
		using two = observeWindowActivity(second.window.document, state => b.push(state));
		mock.timers.tick(29_000);
		second.window.document.dispatchEvent(new second.window.Event('keydown'));
		mock.timers.tick(1_000);
		assert.deepEqual(a, [WindowActivity.Active, WindowActivity.Quiet]);
		assert.deepEqual(b, [WindowActivity.Active]);
		mock.timers.tick(270_000);
		mock.timers.tick(25 * 60_000);
		first.window.document.dispatchEvent(new first.window.Event('pointerdown'));
		assert.deepEqual(a, [WindowActivity.Active, WindowActivity.Quiet, WindowActivity.Idle, WindowActivity.Asleep, WindowActivity.Active]);
		two.dispose();
		const count = b.length;
		mock.timers.tick(60_000);
		assert.equal(b.length, count);
	} finally {
		mock.timers.reset();
		first.window.close();
		second.window.close();
	}
});

test('a hidden window pauses immediately and resumes once on reveal', () => {
	const dom = new JSDOM('', { pretendToBeVisual: true });
	try {
		const doc = dom.window.document;
		const states: WindowActivity[] = [];
		using observer = observeWindowActivity(doc, state => states.push(state));
		for (const value of ['hidden', 'hidden', 'visible']) {
			Object.defineProperty(doc, 'visibilityState', { configurable: true, value });
			doc.dispatchEvent(new dom.window.Event('visibilitychange'));
		}
		assert.deepEqual(states, [WindowActivity.Active, WindowActivity.Quiet, WindowActivity.Active]);
	} finally { dom.window.close(); }
});
