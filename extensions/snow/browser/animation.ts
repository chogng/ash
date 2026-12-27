// Wait between idle frames instead of waking on every refresh and discarding callbacks.
const idleInterval = 26;
const interactionWindow = 5000;
const inputWindow = 600;
const inputBackoff = 6;

export class SnowAnimation {
	private frame: number | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private previous: number | undefined;
	private activeUntil = 0;
	private typingUntil = 0;
	private readonly costs = [0];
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

		// A single slow frame (e.g. shader compilation) shouldn't throttle later interaction.
		const cost = performance.now() - start;
		this.costs.push(cost);
		if (this.costs.length > 5) this.costs.shift();
		const fastest = Math.min(...this.costs);
		const yieldToInput = this.shouldYield(start);
		if (!yieldToInput && (moving || start < this.activeUntil)) {
			this.requestFrame();
			return;
		}
		const delay = Math.min(200, Math.max(idleInterval - cost, fastest * (yieldToInput ? inputBackoff : 2)));
		this.timer = setTimeout(this.requestFrame, delay);
	};

	private shouldYield(now: number): boolean {
		return now < this.typingUntil && Math.min(...this.costs) * inputBackoff > idleInterval;
	}

	layout(visible: boolean, reducedMotion: boolean): void {
		const resume = !this.running;
		this.cancel();
		this.running = visible && !reducedMotion;
		if (!this.running) {
			this.previous = undefined;
			this.costs.length = 1;
			this.costs[0] = 0;
			this.typingUntil = 0;
			if (visible) this.render(0);
			return;
		}
		if (resume) this.activeUntil = performance.now() + interactionWindow;
		this.tick(performance.now());
	}

	interact(): void {
		if (!this.running) return;
		const now = performance.now();
		this.activeUntil = now + interactionWindow;
		if (this.timer !== undefined && !this.shouldYield(now)) {
			clearTimeout(this.timer);
			this.requestFrame();
		}
	}

	inputActivity(): void {
		if (this.running) this.typingUntil = performance.now() + inputWindow;
	}

	private cancel(): void {
		if (this.frame !== undefined) cancelAnimationFrame(this.frame);
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.frame = this.timer = undefined;
	}

	dispose(): void {
		this.running = false;
		this.cancel();
	}
}
