import type { HomeEffectBudget } from '@ash/sdk';

// Only the selected effect owns a window's drawing buffers. Lower fill cost
// before cutting simulation detail. Editing never changes the frame clock.
const levels: readonly HomeEffectBudget[] = [
	{ maxPixels: 8_000_000, maxScale: 2, maxParticles: 4096 },
	{ maxPixels: 4_000_000, maxScale: 1.5, maxParticles: 4096 },
	{ maxPixels: 2_000_000, maxScale: 1, maxParticles: 2048 },
	{ maxPixels: 1_000_000, maxScale: 1, maxParticles: 1024 },
].map(value => Object.freeze(value));

export class HomeEffectScheduler {
	private level = 0;
	private pressure = 0;
	private spare = 0;
	private interval = 1000 / 60;
	private fast = false;

	get budget(): HomeEffectBudget { return levels[this.level]; }
	get highRefresh(): boolean { return this.fast; }

	record(delta: number, drawMs: number): void {
		// Exclude first frames after resume, idle timers and long scheduling gaps
		// from the refresh estimate. A single shader compilation must not downshift.
		if (!delta) return;
		const ms = delta * 1000;
		if (ms >= 3 && ms <= 20) {
			this.interval += (ms - this.interval) * .1;
			// Leave headroom for jitter. A dropped frame or the 30 Hz idle
			// timer must not tear down the accelerated path on each edit.
			this.fast = this.fast ? this.interval < 12.5 : this.interval < 10;
		}
		if (drawMs > this.interval * .6) {
			this.spare = 0;
			if (++this.pressure >= 12) {
				this.pressure = 0;
				this.level = Math.min(this.level + 1, levels.length - 1);
			}
		} else {
			this.pressure = Math.max(0, this.pressure - 1);
			if (drawMs < this.interval * .3 && this.level > 0) {
				// Reclaim one step at a time after three seconds of spare capacity.
				this.spare += Math.min(delta, .05);
				if (this.spare >= 3) {
					this.spare = 0;
					this.level--;
				}
			} else this.spare = 0;
		}
	}
}
