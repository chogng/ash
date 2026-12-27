import assert from 'node:assert/strict';
import { test } from 'mocha';
import { SnowAnimation } from '../browser/animation.js';

/** Drive the same timer and frame callbacks as the Worker, without sleeping. */
function withClock(run: (clock: ReturnType<typeof makeClock>) => void): void {
	const clock = makeClock();
	const originals = new Map<string, PropertyDescriptor | undefined>();
	try {
		for (const [key, value] of Object.entries(clock.api)) {
			originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
			Object.defineProperty(globalThis, key, { value, configurable: true });
		}
		run(clock);
	} finally {
		for (const [key, descriptor] of originals) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

function makeClock() {
	let now = 0;
	let frame: FrameRequestCallback | undefined;
	let timer: { callback(): void; delay: number; } | undefined;
	return {
		api: {
			performance: { now: () => now },
			requestAnimationFrame(callback: FrameRequestCallback) { assert.ok(!frame && !timer); frame = callback; return 1; },
			cancelAnimationFrame() { frame = undefined; },
			setTimeout(callback: () => void, delay: number) { assert.ok(!timer && !frame); timer = { callback, delay }; return 2; },
			clearTimeout() { timer = undefined; },
		},
		get delay() { return timer?.delay; },
		get pending() { return !!frame || !!timer; },
		elapse(ms: number) { now += ms; },
		refresh(ms: number) {
			now += ms;
			const cb = frame;
			frame = undefined;
			assert.ok(cb);
			cb(now);
		},
		wake() {
			const task = timer;
			timer = undefined;
			assert.ok(task);
			now += task.delay;
			task.callback();
		},
	};
}

test('snow follows every refresh during interaction and sleeps only after motion settles', () => {
	withClock(clock => {
		const deltas: number[] = [];
		let moving = false;
		const animation = new SnowAnimation(dt => { deltas.push(dt); return moving; });
		animation.layout(true, false);
		clock.refresh(8);
		clock.refresh(8);
		assert.deepEqual(deltas, [0, .008, .008]);
		clock.refresh(5100);
		assert.equal(clock.delay, 26);
		animation.interact();
		assert.equal(clock.delay, undefined);
		clock.refresh(8);
		moving = true;
		clock.refresh(5100);
		assert.equal(clock.delay, undefined);
		moving = false;
		clock.refresh(8);
		assert.equal(clock.delay, 26);
		animation.dispose();
		assert.equal(clock.pending, false);
	});
});

test('snow yields to editing under sustained load and resumes without catching up hidden time', () => {
	withClock(clock => {
		let cost = 1;
		let delta = 0;
		const animation = new SnowAnimation(dt => { delta = dt; clock.elapse(cost); return true; });
		animation.layout(true, false);
		animation.inputActivity();
		cost = 8;
		clock.refresh(8);
		assert.equal(clock.delay, undefined);
		for (let i = 0; i < 4; i++) clock.refresh(8);
		assert.equal(clock.delay, 48);
		animation.interact();
		assert.equal(clock.delay, 48);
		clock.wake();
		clock.refresh(610);
		assert.equal(clock.delay, undefined);
		animation.layout(false, false);
		assert.equal(clock.pending, false);
		clock.elapse(60_000);
		animation.layout(true, false);
		assert.equal(delta, 0);
		animation.layout(true, true);
		animation.interact();
		assert.equal(clock.pending, false);
		animation.dispose();
	});
});
