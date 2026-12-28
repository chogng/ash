import type { HomeEffectBounds, HomeEffectLayer as Layer, HomeEffectPointer } from '@ash/sdk';
import { groundDelay, SnowGround } from './snowGround.js';
import { SnowPattern } from './snowPattern.js';
import { type SnowLayout, SnowSurface } from './snowSurface.js';

type Point = { x: number; y: number; };
type Velocity = { vx: number; vy: number; };
type Ball = Point & { radius: number; vy: number; base?: Ball; };
type Flake = Point & Velocity & { phase: number; depth: number; };

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));

// Heights are sampled in CSS pixels. Keep the snow on the composer when its height changes.
const spacing = 2;

class SnowDrift {
	depths = new Float32Array(0);
	private powder = new Float32Array(0);
	private bank = new Float32Array(0);
	private settled = new Float32Array(0);
	private peak = 0;
	private powderScale = 0;
	private bankScale = 0;
	balls: Ball[] = [];
	spray: (Point & Velocity & { life: number; })[] = [];
	held?: Ball;
	pointer?: Point;
	width = 0;

	constructor(private readonly pattern: SnowPattern) { }

	resize(width: number) {
		if (!width || width === this.width) return;
		const scale = this.width ? width / this.width : 1;
		this.width = width;
		const count = Math.ceil(width / spacing) + 1;
		const resize = (values: Float32Array) => Float32Array.from({ length: count }, (_, i) => values[Math.round(i / scale)] ?? 0);
		this.depths = resize(this.depths);
		this.settled = resize(this.settled);
		this.powder = new Float32Array(count);
		this.bank = new Float32Array(count);
		this.peak = 0;
		const { phase } = this.pattern;
		for (let i = 0; i < count; i++) {
			const x = Math.min(i * spacing, width);
			const edge = clamp(Math.min(x, width - x) / 24, 0, 1);
			const taper = Math.sqrt(edge * (2 - edge));
			this.powder[i] = taper * (7 + 1.45 * Math.sin(x / 32 + phase) + Math.sin(x / 12 + 2 * phase) + .22 * Math.sin(x / 5 - phase));
			this.bank[i] = taper * this.pattern.bankHeight(x / width);
			this.peak = Math.max(this.peak, this.bank[i]);
		}
		for (const ball of this.balls) ball.x *= scale;
	}

	depth(x: number) {
		return this.depths[Math.round(x / spacing)] ?? 0;
	}

	near(point: Point) {
		return this.balls.find(ball => Math.hypot(point.x - ball.x, point.y - ball.y) <= ball.radius + 4);
	}

	grab(point: Point) {
		let ball = this.near(point);
		if (!ball) {
			if (this.balls.length >= 24) return false;
			ball = { ...point, radius: 2, vy: 0 };
			this.balls.push(ball);
		}
		for (const other of this.balls) if (other.base === ball) other.base = undefined;
		ball.base = undefined;
		this.held = ball;
		this.pointer = undefined;
		this.move(point);
		return true;
	}

	drop() {
		this.held = undefined;
		this.pointer = undefined;
	}

	scatter(x: number, y: number, count: number) {
		for (let i = 0; i < count && this.spray.length < 160; i++) {
			this.spray.push({ x, y, vx: (Math.random() - .5) * 150, vy: -35 - Math.random() * 90, life: .25 + Math.random() * .25 });
		}
	}

	bump() {
		for (const x of [16, this.width - 16]) if (this.depth(x) > .5) this.scatter(x, -this.depth(x), 6);
	}

	// Moving through loose snow throws a little spray. Dragging gathers the removed area into a ball.
	move(point: Point) {
		const ball = this.held;
		const last = this.pointer ?? point;
		this.pointer = point;
		const steps = clamp(Math.ceil(Math.hypot(point.x - last.x, point.y - last.y) / 4), 1, 40);
		for (let step = 1; step <= steps; step++) {
			const x = last.x + (point.x - last.x) * step / steps;
			const y = last.y + (point.y - last.y) * step / steps;
			const radius = ball ? ball.radius + 3 : 7;
			if (y > 0 || y < -radius - this.depth(x)) continue;
			let area = 0;
			for (let i = Math.max(0, Math.ceil((x - radius) / spacing)); i < this.depths.length && i * spacing < x + radius; i++) {
				const height = Math.max(0, -y - Math.sqrt(Math.max(0, radius ** 2 - (i * spacing - x) ** 2)));
				const cut = Math.max(0, this.depths[i] - height);
				this.depths[i] -= cut;
				this.settled[i] = Math.min(this.settled[i], this.depths[i]);
				area += cut * spacing;
			}
			if (ball) ball.radius = Math.min(26, Math.sqrt(ball.radius ** 2 + area / (1.6 * Math.PI)));
			if (area > 3) this.scatter(x, y, Math.ceil(area / 18));
		}
		if (ball) {
			ball.x = point.x;
			ball.y = Math.min(point.y, -ball.radius);
			ball.vy = 0;
		}
	}

	step(seconds: number, headroom: number) {
		const growth = 1 - Math.exp(-seconds / 38);
		const deep = 1 - Math.exp(-seconds / 360);
		const powderScale = Math.min(headroom / 10, 1);
		const bankScale = Math.max(0, headroom - 10) / (this.peak || 1);
		const resizePowder = this.powderScale ? powderScale / this.powderScale : 1;
		const resizeBank = this.bankScale ? bankScale / this.bankScale : 1;
		this.powderScale = powderScale;
		this.bankScale = bankScale;
		for (let i = 0; i < this.depths.length; i++) {
			// A shallow cut removes loose powder first. A deep cut refills much more slowly.
			const powder = (this.depths[i] - this.settled[i]) * resizePowder;
			const base = this.settled[i] * resizeBank;
			this.settled[i] = base + (this.bank[i] * bankScale - base) * deep;
			this.depths[i] = this.settled[i] + powder + (this.powder[i] * powderScale - powder) * growth;
		}
		for (let i = this.spray.length - 1; i >= 0; i--) {
			const grain = this.spray[i];
			grain.life -= seconds;
			grain.x += grain.vx * seconds;
			grain.vy += 430 * seconds;
			grain.y += grain.vy * seconds;
			if (grain.life <= 0) this.spray.splice(i, 1);
		}
		for (const ball of this.balls) {
			if (ball === this.held) continue;
			if (ball.x < 0 || ball.x > this.width) {
				ball.y = 1;
				continue;
			}
			ball.vy += 720 * seconds;
			const next = ball.y + ball.vy * seconds;
			// Falling onto a wider ball makes a stack. A ball can only support one head.
			if (!ball.base && ball.vy > 0) {
				ball.base = this.balls.find(base => base !== ball && base !== this.held && base.radius >= ball.radius * .85
					&& base.y > ball.y && Math.abs(ball.x - base.x) < base.radius && next >= base.y - (ball.radius + base.radius) * .88
					&& !this.balls.some(other => other.base === base));
			}
			const base = ball.base;
			if (base) ball.x = base.x;
			const floor = base ? base.y - (ball.radius + base.radius) * .88 : -this.depth(ball.x) - ball.radius * .85;
			ball.y = Math.min(next, floor);
			if (next >= floor) ball.vy = 0;
		}
		for (let i = this.balls.length - 1; i >= 0; i--) {
			const ball = this.balls[i];
			if (ball === this.held || ball.y < 0 && ball.radius > 2) continue;
			this.scatter(ball.x, ball.y, 8);
			this.balls.splice(i, 1);
			for (const other of this.balls) if (other.base === ball) other.base = undefined;
		}
	}

	draw(layers: Layer[], handles: HomeEffectBounds[], box: HomeEffectBounds, dark: boolean, painted: boolean) {
		const shade = dark ? '#c0c9d5' : '#d8e5f7';
		const body = dark ? '#e9e9e8' : '#ffffff';
		const dots = (color: string, points: number[]) => layers.push({ kind: 'dots', color, points });
		const x = box.x, y = box.y;
		let peak = 0;
		for (const depth of this.depths) peak = Math.max(peak, depth);
		if (peak > 1.5) {
			const height = Math.ceil(peak) + 7;
			handles.push({ x: x + 10, y: y - height, width: Math.max(0, box.width - 20), height });
			if (!painted) {
				const edge = [x, y];
				for (let i = 0; i < this.depths.length; i++) edge.push(x + i * spacing, y - round(this.depths[i]));
				edge.push(x + box.width, y);
				layers.push({ kind: 'area', color: body, points: edge });
			}
		}
		for (const ball of this.balls) {
			const cx = x + ball.x, cy = y + ball.y, r = ball.radius;
			handles.push({ x: cx - r - 4, y: cy - r - 4, width: r * 2 + 8, height: r * 2 + 8 });
			dots(shade, [cx, cy, r, 1]);
			dots(body, [cx - r * .08, cy - r * .13, r * .84, .95]);
			if (ball.base && !this.balls.some(other => other.base === ball)) {
				dots('#445673', [cx - r * .34, cy - r * .15, r * .12, 1, cx + r * .34, cy - r * .15, r * .12, 1]);
				layers.push({ kind: 'triangle', color: '#ec8942', points: [cx - 1, cy, cx + r * .68, cy + r * .16, cx - 1, cy + r * .28] });
			}
		}
		if (this.spray.length) dots(shade, this.spray.flatMap(grain => [x + round(grain.x), y + round(grain.y), 1, 1]));
	}
}

const round = (n: number) => Math.round(n * 10) / 10;

const windGain = 2;
const windRadiusSquared = 60 ** 2;
const windDecaySeconds = .25;

export function createSnow(pattern = new SnowPattern()) {
	const drift = new SnowDrift(pattern);
	const cover = new SnowSurface(pattern);
	const ground = new SnowGround(pattern);
	const flakes: Flake[] = [];
	let points = new Float32Array(0);
	let wind: (Point & Velocity & { energy: number; })[] = [];
	let age = 0, idle = 0, lastHeight = Infinity;
	let lastPointer: (Point & { time: number; }) | undefined;
	const step = (layout: SnowLayout, delta: number, pointers: readonly HomeEffectPointer[], maxParticles = 1800, scale = layout.pixelRatio) => {
		const { width, height, composer, bank, dark, reducedMotion } = layout;
		const layers: Layer[] = [], handles: HomeEffectBounds[] = [];
		const dt = reducedMotion ? 0 : delta;
		age += dt;
		idle += dt;
		drift.resize(composer.width);
		if (composer.height > lastHeight + 4) drift.bump();
		lastHeight = composer.height;
		for (const point of pointers) {
			idle = 0;
			const relative = { x: point.x - composer.x, y: point.y - composer.y };
			if (point.kind === 'down') drift.grab(relative);
			if (point.kind === 'up' || point.kind === 'leave') drift.drop();
			if (point.kind === 'move') {
				drift.move(relative);
				if (lastPointer && age - lastPointer.time < .25) {
					const dx = point.x - lastPointer.x, dy = point.y - lastPointer.y;
					const speed = Math.hypot(dx, dy);
					if (speed > 2) {
						const scale = Math.min(windGain, 280 / speed);
						wind.push({ x: point.x, y: point.y, vx: dx * scale, vy: dy * scale, energy: 1 });
					}
				}
			}
			lastPointer = point.kind === 'leave' ? undefined : { ...point, time: age };
		}
		if (wind.length) {
			const decay = Math.exp(-dt / windDecaySeconds);
			wind = wind.filter(gust => (gust.energy *= decay) > .05).slice(-18);
		}
		const storm = clamp((idle - 300) / 3300, 0, 1);
		const count = Math.min(1800, maxParticles, Math.round(width * height / (dark ? 11000 : 5000) * (1 + storm * 6)));
		while (flakes.length < count) {
			flakes.push({
				x: Math.random() * width, y: Math.random() * height, vx: 0, vy: 0,
				phase: Math.random() * 7, depth: Math.random() ** 1.6,
			});
		}
		flakes.length = count;
		// Two packed dots per visible flake. Ash consumes this view before the next step.
		if (points.length < count * 8) points = new Float32Array(Math.ceil(count / 64) * 64 * 8);
		let offset = 0;
		for (const flake of flakes) {
			const { phase, depth } = flake;
			let vx = storm ** 2 * (62 + 24 * Math.sin(age / 2.3));
			let vy = 30 * storm;
			for (const gust of wind) {
				const dx = flake.x - gust.x, dy = flake.y - gust.y;
				const d = (dx * dx + dy * dy) / windRadiusSquared;
				if (d > 9) continue;
				const influence = gust.energy * Math.exp(-d * .5);
				const curl = (gust.vx * dy - gust.vy * dx) / windRadiusSquared;
				vx += influence * (gust.vx - curl * dy);
				vy += influence * (gust.vy + curl * dx);
			}
			const drag = 1 - Math.exp(-dt * (3.5 + depth * 2.5));
			flake.vx += (clamp(vx, -150, 150) - flake.vx) * drag;
			flake.vy += (clamp(vy, -125, 125) - flake.vy) * drag;
			flake.x = (flake.x + flake.vx * dt + width) % width;
			const x = flake.x + Math.sin(age * (.3 + phase * .04) + phase) * (7 + depth * 12);
			const before = flake.y;
			flake.y += ((15 + depth * 20) * (dark ? 1 : 1.66) + flake.vy) * dt;
			const y = flake.y;
			const above = x > composer.x && x < composer.x + composer.width;
			if (y > height || y < -24 || above && before <= composer.y && y > composer.y) {
				flake.x = Math.random() * width;
				flake.y = -4;
				continue;
			}
			if (above && y > composer.y && y < composer.y + composer.height + 34) continue;
			const opacity = clamp(Math.min((y - 36) / 60, (height - y) / (height * .4) + clamp((age - groundDelay) / 5, 0, 1)), 0, 1);
			if (opacity > 0) {
				const radius = (.92 + depth * .63) * (dark ? 1 : 1.26);
				const alpha = opacity * (dark ? .4 + .27 * depth : 1);
				points[offset++] = round(x);
				points[offset++] = round(y);
				points[offset++] = round(radius);
				points[offset++] = round(alpha);
				// A smaller offset lobe breaks up the circular silhouette as the flake tumbles.
				const angle = phase + age * (phase - 3.5) * .2;
				points[offset++] = round(x + Math.cos(angle) * radius * .8);
				points[offset++] = round(y + Math.sin(angle) * radius * .8);
				points[offset++] = round(radius * .61);
				points[offset++] = round(alpha * .6);
			}
		}
		layers.push({ kind: 'dots', color: dark ? '#ffffff' : '#aac5e6', points: points.subarray(0, offset) });
		let collapsing = false;
		if (!reducedMotion) {
			const ceiling = bank ? bank.y + 1 : 22;
			drift.step(dt, clamp(composer.y - ceiling, 0, 64));
			const painted = !!bank && cover.draw(drift.depths, spacing, layout, bank, scale);
			drift.draw(layers, handles, composer, dark, painted);
			if (age > groundDelay) {
				collapsing = ground.step(layout, age, dt, pointers, scale, layers, (x, y, count) => drift.scatter(x - composer.x, y - composer.y, count));
			}
		}
		const moving = collapsing || wind.length > 0 || drift.spray.length > 0 || !!drift.held || drift.balls.some(ball => ball.vy !== 0);
		return { layers, handles, particleCount: count, moving };
	};
	return { step, cover, ground };
}
