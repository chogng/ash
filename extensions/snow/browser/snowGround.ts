import type { HomeEffectLayer, HomeEffectPointer } from '@ash/sdk';
import type { SnowPattern } from './snowPattern.js';
import { snowColors, type SnowLayout } from './snowSurface.js';

export const groundDelay = 600;
const refillTime = 1080;
const unit = (value: number) => Math.max(0, Math.min(1, value));

type Scatter = (x: number, y: number, count: number) => void;

export class SnowGround {
	private port?: MessagePort;
	private texture?: GroundTexture;
	private requested = false;
	private last = groundDelay;
	private width = 0;
	private height = 0;
	private room = 0;
	private scale = 1;
	private dark = false;
	private limit = 1;
	private peak = 0;
	private full = new Float32Array(0);
	private fill = new Float32Array(0);
	private depth = new Float32Array(0);
	private cut = new Float32Array(0);
	private speed = new Float32Array(0);
	private previousX?: number;
	private falling = false;
	private fallback?: HomeEffectLayer;

	constructor(private readonly pattern: SnowPattern) { }

	connect(port: MessagePort) {
		this.port = port;
		port.onmessage = ({ data }: MessageEvent<OffscreenCanvas | null>) => {
			const ctx = data?.getContext('2d');
			if (ctx) this.texture = new GroundTexture(ctx, this.pattern);
			port.close();
			this.port = undefined;
			this.room = -1;
		};
	}

	dispose() {
		this.port?.close();
	}

	private resize(width: number, height: number) {
		// Ground growth is linear in the local fill fraction. Keep that fraction
		// across resizes, including any furrows the pointer left in the snow.
		const previous = this.fill;
		const count = Math.min(4096, Math.ceil(width)) + 1;
		const size = Math.min(width, height);
		this.width = width;
		this.height = height;
		this.full = new Float32Array(count);
		this.fill = new Float32Array(count);
		this.depth = new Float32Array(count);
		this.speed = new Float32Array(count);
		this.cut = new Float32Array(count).fill(Infinity);
		this.previousX = undefined;
		this.falling = false;
		this.peak = 0;
		for (let i = 0; i < count; i++) {
			const u = i / (count - 1);
			this.full[i] = size * this.pattern.groundHeight(u);
			this.peak = Math.max(this.peak, this.full[i]);
			if (!previous.length) continue;
			const at = u * (previous.length - 1), j = Math.floor(at);
			this.fill[i] = previous[j] + ((previous[j + 1] ?? previous[j]) - previous[j]) * (at - j);
		}
	}

	private dig(pointer: HomeEffectPointer) {
		if (pointer.kind !== 'move') {
			this.previousX = undefined;
			return;
		}
		const x = pointer.x, last = this.previousX ?? x;
		this.previousX = x;
		const z = this.height - pointer.y;
		if (z < -14 || z > this.peak * this.limit + 12) return;
		const spacing = this.width / (this.depth.length - 1);
		const left = Math.min(last, x) - 10, right = Math.max(last, x) + 10;
		const reach = 25 + this.peak * this.limit / 1.5;
		const end = Math.min(this.depth.length - 1, Math.ceil((right + reach) / spacing));
		for (let i = Math.max(0, Math.floor((left - reach) / spacing)); i <= end; i++) {
			if (this.depth[i] <= Math.max(.5, z - 12)) continue;
			const gap = Math.max(0, left - i * spacing, i * spacing - right);
			const target = Math.max(0, z - 26) + 1.5 * (Math.sqrt(gap * gap + 81) - 9);
			// Round the cut shoulders with a smooth minimum instead of repeated diffusion passes.
			const overlap = Math.max(0, 1 - Math.abs(this.depth[i] - target) / 24);
			const rounded = Math.max(0, Math.min(this.depth[i], target) - 6 * overlap * overlap);
			if (rounded >= this.depth[i]) continue;
			this.cut[i] = Math.min(this.cut[i], rounded);
			this.falling = true;
		}
	}

	private settle(seconds: number, scatter: Scatter) {
		const dt = Math.min(seconds, 1 / 30);
		const spacing = this.width / (this.depth.length - 1);
		let area = 0;
		this.falling = false;
		for (let i = 0; i < this.cut.length; i++) {
			if (!Number.isFinite(this.cut[i])) continue;
			const before = this.depth[i];
			this.speed[i] += 4200 * dt;
			const after = Math.min(before, Math.max(this.cut[i], before - (170 + this.speed[i]) * dt));
			area += (before - after) * spacing;
			if (area >= 36) {
				scatter(i * spacing, this.height - before, 1);
				area -= 36;
			}
			this.depth[i] = after;
			this.fill[i] = after / (this.full[i] * this.limit || 1);
			if (after > this.cut[i]) this.falling = true;
			else {
				this.cut[i] = Infinity;
				this.speed[i] = 0;
			}
		}
	}

	step(layout: SnowLayout, age: number, delta: number, pointers: readonly HomeEffectPointer[], scale: number, layers: HomeEffectLayer[], scatter: Scatter) {
		const { width, height, dark, composer } = layout;
		const room = layout.belowContent ?? height - composer.y - composer.height;
		const resized = width !== this.width || height !== this.height;
		// Ordinary growth moves well under a pixel per second. Skip even the
		// column scan between samples, while keeping cuts at the display rate.
		const elapsed = age - this.last;
		if (resized || room !== this.room || scale !== this.scale || dark !== this.dark
			|| elapsed >= .5 || pointers.length || this.falling) {
			if (resized) this.resize(width, height);
			this.last = age;
			this.room = room;
			this.dark = dark;
			this.scale = scale;
			const limit = room < 24 ? 0 : unit((room - 12) / this.peak);
			this.limit = limit <= this.limit ? limit : limit - (limit - this.limit) * Math.exp(-elapsed / 20);
			const growth = -Math.expm1(-elapsed / refillTime);
			for (let i = 0; i < this.depth.length; i++) {
				this.fill[i] += (1 - this.fill[i]) * growth;
				this.depth[i] = this.full[i] * this.limit * this.fill[i];
			}
			for (const event of pointers) this.dig(event);
			if (this.falling) this.settle(delta, scatter);
			if (!this.requested && this.port && this.limit > 0) {
				this.port.postMessage(null);
				this.requested = true;
			}
			this.fallback = undefined;
			if (this.texture) this.texture.draw(this.depth, layout, scale);
			else if (!this.port && this.limit > 0) {
				const points = [0, height];
				for (let i = 0; i < this.depth.length; i++) points.push(i * width / (this.depth.length - 1), height - this.depth[i]);
				points.push(width, height);
				this.fallback = { kind: 'area', color: dark ? '#e9e9e8' : '#ddeaf9', points };
			}
		}
		if (this.fallback) layers.push(this.fallback);
		return this.falling;
	}
}

// The canvas is the cache. Its bottom edge and the grain coordinates stay
// fixed when the backing store grows by another 30 CSS pixels.
class GroundTexture {
	private image?: ImageData;
	private pixels = new Uint32Array(0);
	private painted = new Float32Array(0);
	private crest = new Float32Array(0);
	private shadow = new Float32Array(0);
	private ink?: Uint32Array;
	private readonly ridgeHeights: Float32Array;
	private dark = false;
	private pageSize = 0;

	constructor(private readonly ctx: OffscreenCanvasRenderingContext2D, private readonly pattern: SnowPattern) {
		this.ridgeHeights = new Float32Array(pattern.ridges.length);
	}

	draw(depth: Float32Array, layout: SnowLayout, scale: number) {
		const { ctx } = this;
		const { ridges, phase } = this.pattern;
		const last = depth.length - 1;
		const size = Math.min(layout.width, layout.height);
		// Cap the strip independently of the display's full-screen render target.
		const width = Math.max(1, Math.round(layout.width * Math.min(scale, 2, 3072 / layout.width)));
		const ratio = width / layout.width;
		let peak = 0, from = last, to = 0, growing = false;
		for (let i = 0; i <= last; i++) {
			peak = Math.max(peak, depth[i]);
			const change = depth[i] - this.painted[i];
			if (change > .75) growing = true;
			if (change < -.75) {
				from = Math.min(from, i);
				to = i;
			}
		}
		if (peak < .15) {
			if (this.image) {
				ctx.canvas.height = 1;
				this.image = undefined;
				this.pixels = new Uint32Array(0);
			}
			return;
		}
		const height = Math.ceil(Math.ceil((peak + 3) / 30) * 30 * ratio);
		if (!this.image || width !== this.image.width || height !== this.image.height) {
			ctx.canvas.width = width;
			ctx.canvas.height = height;
			this.image = ctx.createImageData(width, height);
			this.pixels = new Uint32Array(this.image.data.buffer);
			this.crest = new Float32Array(width);
			this.shadow = new Float32Array(width);
			this.painted = new Float32Array(0);
		}
		// Batch slow growth across the whole profile. Pointer cuts only invalidate
		// their own section unless a resize or a palette change needs a new sheet.
		if (growing || depth.length !== this.painted.length || size !== this.pageSize || layout.dark !== this.dark) {
			if (layout.dark !== this.dark) this.ink = undefined;
			this.pageSize = size;
			this.dark = layout.dark;
			if (depth.length !== this.painted.length) this.painted = new Float32Array(depth.length);
			from = 0;
			to = last;
		}
		if (from > to) return;
		// A local edit must not move a long shadow outside the dirty rectangle.
		if (from === 0 && to === last) {
			for (let i = 0; i < ridges.length; i++) this.ridgeHeights[i] = depth[Math.round(ridges[i].center * last)];
		}
		const left = Math.max(0, Math.floor((from - 12) * width / last));
		const right = Math.min(width, Math.ceil((to + 12) * width / last));
		this.painted.set(depth.subarray(from, to + 1), from);
		const { crest, pixels, shadow } = this;
		const grain = this.pattern.grain;
		const colors = snowColors(layout.dark);
		// Resolve the blend of stipple and continuous shading once per theme.
		if (!this.ink) {
			this.ink = new Uint32Array(128 * 128);
			for (let i = 0; i < this.ink.length; i++) {
				const tone = (i >> 7) / 127;
				const stipple = unit((tone - (i & 127) / 127) * 5 + .2);
				this.ink[i] = colors[Math.round(255 * (layout.dark ? stipple : .55 * stipple + .45 * tone))];
			}
		}
		const ink = this.ink;
		for (let x = left; x < right; x++) {
			const u = x * last / width, i = Math.floor(u);
			const h = depth[i] + (depth[i + 1] - depth[i]) * (u - i);
			const p = x / ratio;
			const ripple = Math.sin(p / 19 + 1.4 * Math.sin(p / 53 + phase)) * (2 - 1.5 * unit((h - 40) / 30));
			crest[x] = (h + unit((h - 2) / 22) * (ripple + .25 * Math.sin(p / 7 + phase))) * ratio;
		}
		for (let y = 0; y < height; y++) {
			const z = y / ratio;
			const row = (height - y - 1) * width;
			shadow.fill(0, left, right);
			for (let i = 0; i < ridges.length; i++) {
				const { center, tilt, shadow: span } = ridges[i];
				const distance = Math.max(0, this.ridgeHeights[i] - z) / size;
				const start = (center - distance * tilt + .02 * Math.sin(distance * 37)) * width;
				const end = Math.min(right, Math.ceil(start + width * span));
				const strength = 1 / (1 + (distance / span) ** 3);
				const softness = 1 / (width * .006 * (1 + 9 * distance));
				for (let x = Math.max(left, Math.ceil(start)); x < end; x++) {
					const t = 1 - (x - start) / (width * span);
					shadow[x] += strength * t * (.6 + .4 * t) * Math.min(1, (x - start) * softness);
				}
			}
			for (let x = left; x < right; x++) {
				const coverage = crest[x] - y;
				if (coverage <= 0) {
					pixels[row + x] = 0;
					continue;
				}
				const h = crest[x] / ratio;
				const foot = unit(1 - z / (h * .8 + 4));
				const tone = Math.min(127, 4 + unit((h - 3) / 23) * (165 * shadow[x] + 50 * foot));
				const noise = grain[((y & 255) << 8) | (x & 255)];
				const color = !this.dark && coverage < ratio ? colors[46] : ink[(tone << 7) | (noise >> 1)];
				pixels[row + x] = coverage >= 1 ? color : (color & 0xffffff) | (Math.round(coverage * 255) << 24);
			}
		}
		ctx.putImageData(this.image, 0, 0, left, 0, right - left, height);
	}
}
