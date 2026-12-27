// Only sleep while idle. During typing and pointer interaction the Worker
// draws on every display refresh, with at most one frame pending.
const idleInterval = 1000 / 30;
const frameLead = 4;
const interactionWindow = 5000;

export class HomeEffectClock {
	private frame: number | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private previous: number | undefined;
	private deadline: number | undefined;
	private activeUntil = 0;
	private running = false;

	constructor(private readonly render: (delta: number) => boolean) { }

	private readonly requestFrame = () => {
		this.timer = undefined;
		this.frame = requestAnimationFrame(this.tick);
	};

	private readonly tick = (time: number) => {
		this.frame = undefined;
		const start = performance.now();
		const delta = this.previous === undefined ? 0 : Math.max(0, Math.min(.25, (time - this.previous) / 1000));
		this.previous = time;
		const moving = this.render(delta);
		if (!this.running) return;

		if (moving || start < this.activeUntil) {
			this.deadline = undefined;
			this.requestFrame();
			return;
		}

		// Carry display-refresh jitter into the next deadline, but never catch up
		// a long stall with a burst of frames.
		this.deadline = Math.max(this.deadline ?? start, start - idleInterval / 2) + idleInterval;
		this.timer = setTimeout(this.requestFrame, Math.max(0, this.deadline - performance.now() - frameLead));
	};

	layout(visible: boolean, reducedMotion: boolean): void {
		if (!visible || reducedMotion) {
			this.running = false;
			this.cancel();
			this.previous = undefined;
			if (visible) this.render(0);
			return;
		}
		if (this.running) {
			// A wrapped line can resize the composer during a keystroke. Use
			// the latest layout on the pending frame instead of restarting it.
			this.wake();
			return;
		}
		this.running = true;
		this.activeUntil = performance.now() + interactionWindow;
		this.tick(performance.now());
	}

	interact(): void {
		if (!this.running) return;
		this.activeUntil = performance.now() + interactionWindow;
		this.wake();
	}

	private wake(): void {
		if (this.timer === undefined) return;
		clearTimeout(this.timer);
		this.deadline = undefined;
		this.requestFrame();
	}

	private cancel(): void {
		if (this.frame !== undefined) cancelAnimationFrame(this.frame);
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.frame = this.timer = this.deadline = undefined;
	}

	dispose(): void {
		this.running = false;
		this.cancel();
	}
}
