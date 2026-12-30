import assert from 'node:assert/strict';
import { test } from 'mocha';
import { createAnimationRenderer } from '../../../worker/modAnimation/animationRenderer.js';
import { AnimationClock } from '../../../worker/modAnimation/animationClock.js';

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

test('animation follows every refresh during interaction and sleeps only after motion settles', () => {
	withClock(clock => {
		const deltas: number[] = [];
		let moving = false;
		const animation = new AnimationClock(dt => { deltas.push(dt); return moving; });
		animation.layout(true, false);
		clock.refresh(8);
		clock.refresh(8);
		assert.deepEqual(deltas, [0, .008, .008]);
		clock.refresh(5100);
		assert.ok(clock.delay! > 25 && clock.delay! < 1000 / 30);
		animation.interact();
		assert.equal(clock.delay, undefined);
		clock.refresh(8);
		moving = true;
		clock.refresh(5100);
		assert.equal(clock.delay, undefined);
		moving = false;
		clock.refresh(8);
		assert.ok(clock.delay! > 25 && clock.delay! < 1000 / 30);
		animation.dispose();
		assert.equal(clock.pending, false);
	});
});

test('animation follows display refresh throughout continuous activity, then sleeps again', () => {
	for (const hz of [60, 120, 160]) {
		withClock(clock => {
			const deltas: number[] = [];
			const animation = new AnimationClock(dt => { deltas.push(dt); return false; });
			animation.layout(true, false);
			clock.refresh(5100);
			assert.ok(clock.delay);
			for (let i = 0; i < hz * 10; i++) {
				// One coalesced editing hint every 250 ms, including during sleep.
				if (i % (hz / 4) === 0) animation.interact();
				assert.equal(clock.delay, undefined);
				clock.refresh(1000 / hz);
				assert.ok(Math.abs(deltas.at(-1)! - 1 / hz) < .0001);
			}
			assert.equal(deltas.length, 2 + hz * 10);
			clock.refresh(5100);
			assert.ok(clock.delay);
			clock.wake();
			clock.refresh(4);
			assert.ok(Math.abs(deltas.at(-1)! - 1 / 30) < .0001);
			assert.ok(clock.delay);
			animation.dispose();
			assert.equal(clock.pending, false);
		});
	}
});

test('animation batches resizes into the next display frame', () => {
	withClock(clock => {
		let draws = 0;
		const animation = new AnimationClock(() => { draws++; return false; });
		animation.layout(true, false);
		animation.interact();
		animation.layout(true, false);
		animation.layout(true, false);
		assert.equal(draws, 1);
		clock.refresh(8);
		assert.equal(draws, 2);
		animation.dispose();
	});
});

test('pointer interaction wakes a throttled frame and hidden time never advances the animation', () => {
	withClock(clock => {
		let delta = 0;
		const animation = new AnimationClock(dt => { delta = dt; return false; });
		animation.layout(true, false);
		clock.refresh(5100);
		assert.ok(clock.delay! > 25 && clock.delay! < 1000 / 30);
		animation.interact();
		assert.equal(clock.delay, undefined);
		clock.refresh(8);
		assert.equal(clock.delay, undefined);
		animation.layout(false, false);
		assert.equal(clock.pending, false);
		clock.elapse(60_000);
		animation.layout(true, false);
		assert.equal(delta, 0);
		assert.equal(clock.delay, undefined);
		animation.layout(true, true);
		animation.interact();
		assert.equal(clock.pending, false);
		animation.dispose();
	});
});

test('a managed animation wakes on edits, coalesces handles and cleans up once', () => {
	withClock(clock => {
		const layout = {
			width: 320, height: 180,
			dark: false, visible: true, pixelRatio: 3, reducedMotion: false,
		};
		const ctx = { clearRect() { }, beginPath() { }, save() { }, restore() { }, scale() { } };
		const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as OffscreenCanvas;
		let updates = 0, draws = 0, sent = 0, disposals = 0;
		const events: number[] = [];
		const renderer = createAnimationRenderer({
			canvas,
			getAlternateCanvas() { throw new Error('A 2D animation does not need a second canvas'); },
			setHandles() { sent++; },
		}, {
			update({ layout, pointers }) {
				events.push(pointers.length);
				return { state: ++updates, handles: layout.reducedMotion ? [] : [{ x: 0, y: 0, width: 5, height: 5 }] };
			},
			draw2D(_, state) { assert.equal(state, ++draws); },
			dispose() { disposals++; },
		});
		renderer.layout(layout);
		assert.deepEqual([canvas.width, canvas.height], [640, 360]);
		assert.equal(renderer.stats.frames, 1);
		assert.equal(renderer.stats.scale, 2);
		assert.equal(renderer.stats.backend, '2d');
		clock.refresh(5100);
		assert.ok(clock.delay);
		renderer.inputActivity!();
		assert.equal(clock.delay, undefined);
		clock.refresh(6);
		assert.equal(clock.delay, undefined);
		for (let x = 0; x < 80; x++) renderer.pointer({ kind: 'move', x, y: 10 });
		clock.refresh(6);
		clock.refresh(6);
		assert.deepEqual(events, [0, 0, 0, 64, 0]);
		assert.equal(sent, 1);
		renderer.layout({ ...layout, reducedMotion: true });
		assert.equal(sent, 2);
		assert.equal(clock.pending, false);
		renderer.layout({ ...layout, visible: false });
		assert.deepEqual([canvas.width, canvas.height], [1, 1]);
		const frames = renderer.stats.frames;
		renderer.inputActivity!();
		assert.equal(clock.pending, false);
		renderer.layout(layout);
		assert.deepEqual([canvas.width, canvas.height], [640, 360]);
		assert.equal(renderer.stats.frames, frames + 1);
		renderer.dispose();
		renderer.dispose();
		assert.equal(clock.pending, false);
		assert.equal(disposals, 1);
		assert.equal(updates, draws);
	});
});
