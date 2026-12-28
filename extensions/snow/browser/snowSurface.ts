import type { HomeEffectBounds, HomeEffectLayout } from '@ash/sdk';
import type { SnowPattern } from './snowPattern.js';

export interface SnowBounds extends HomeEffectBounds {
	readonly radius: number;
}

export interface SnowLayout extends HomeEffectLayout {
	readonly bank?: SnowBounds;
	readonly bankCanvas?: OffscreenCanvas;
	readonly groundPort?: MessagePort;
	readonly belowContent?: number;
}

const unit = (n: number) => Math.max(0, Math.min(1, n));

// The palette already includes the snow body. A redraw needs no pixel reads.
function palette(dark: boolean) {
	const body = dark ? [233, 233, 232] : [255, 255, 255];
	const ink = dark ? [139, 140, 142] : [170, 201, 240];
	const bytes = new Uint8ClampedArray(256 * 4);
	for (let i = 0; i < 256; i++) {
		const opacity = i / 255 * (dark ? .115 : .3);
		for (let c = 0; c < 3; c++) bytes[4 * i + c] = body[c] + (ink[c] - body[c]) * opacity;
		bytes[4 * i + 3] = 255;
	}
	return new Uint32Array(bytes.buffer);
}

const darkColors = palette(true), lightColors = palette(false);
export function snowColors(dark: boolean) {
	return dark ? darkColors : lightColors;
}

export class SnowSurface {
	private ctx?: OffscreenCanvasRenderingContext2D;
	private painted = new Float32Array(0);
	private top = new Float32Array(0);
	private bottom = new Float32Array(0);
	private image?: ImageData;
	private pixels = new Uint32Array(0);
	private radius = 0;
	private darkTheme = false;
	private baseline = 0;
	private scale = 0;

	constructor(private readonly pattern: SnowPattern) { }

	attach(canvas: OffscreenCanvas) {
		this.ctx = canvas.getContext('2d') ?? undefined;
	}

	draw(depths: Float32Array, spacing: number, { composer, dark }: HomeEffectLayout, edge: SnowBounds, scale: number) {
		const ctx = this.ctx;
		if (!ctx) return false;
		const width = Math.max(1, Math.round(edge.width * scale));
		const height = Math.max(1, Math.round(edge.height * scale));
		const baseline = composer.y - edge.y;
		const inset = composer.x - edge.x;
		const last = depths.length - 1;
		let left = 0, right = width;
		if (!this.image || width !== this.image.width || height !== this.image.height) {
			ctx.canvas.width = width;
			ctx.canvas.height = height;
			this.image = ctx.createImageData(width, height);
			this.pixels = new Uint32Array(this.image.data.buffer);
		} else if (this.radius === edge.radius && this.darkTheme === dark && this.baseline === baseline
			&& scale === this.scale && depths.length === this.painted.length) {
			let from = 0, to = last;
			while (from <= last && Math.abs(depths[from] - this.painted[from]) <= .15) from++;
			if (from > last) return true;
			// Batch gradual growth across the whole strip. Only cuts need fast,
			// local repaints, including nearby slopes and rolled corners.
			if (depths[from] < this.painted[from]) {
				while (to > from && Math.abs(depths[to] - this.painted[to]) <= .15) to--;
				const margin = Math.max(10 * spacing, edge.radius * 1.5 + 12);
				left = Math.max(0, Math.floor((inset + from * spacing - margin) * scale));
				right = Math.min(width, Math.ceil((inset + to * spacing + margin) * scale));
			}
		}
		this.scale = scale;
		this.darkTheme = dark;
		this.radius = edge.radius;
		this.baseline = baseline;
		if (this.painted.length !== depths.length) {
			this.painted = new Float32Array(depths.length);
			this.top = new Float32Array(depths.length);
			this.bottom = new Float32Array(depths.length);
		}
		const lip = edge.height - baseline;
		const radius = Math.max(1, Math.min(composer.width / 2, edge.radius + 6));
		const end = Math.min(Math.ceil(radius / spacing), Math.floor(last / 2));
		let peak = 0;
		for (let i = 0; i <= last; i++) {
			peak = Math.max(peak, depths[i]);
			const x = Math.min(composer.width, i * spacing);
			if ((x + inset) * scale >= left && (x + inset) * scale < right) this.painted[i] = depths[i];
			const distance = Math.min(x, composer.width - x);
			const t = unit(1 - distance / (radius * 1.5));
			const corner = t * t * (3 - 2 * t);
			const shoulder = depths[i < last / 2 ? end : last - end];
			const fullness = unit((depths[i] + corner * shoulder) / 20);
			const sag = .61 + .19 * Math.sin(x / 21 + 1.2 * Math.sin(x / 64 + this.pattern.phase)) + .12 * Math.cos(x / 47 - this.pattern.phase);
			this.bottom[i] = lip * fullness * (sag + corner * (.94 - sag));
			// Roll the sides around the radius and just beyond the border.
			this.top[i] = depths[i] - corner ** 3 * this.bottom[i] * .38;
		}
		if (peak < .15) {
			ctx.clearRect(0, 0, width, height);
			return true;
		}
		// The silhouette mask also clears any old snow above the new crest.
		const row = Math.max(0, Math.floor((baseline - peak) * scale) - 1);
		this.shade(width, height, spacing, inset, left, right, row);
		ctx.putImageData(this.image, 0, 0, left, row, right - left, height - row);
		ctx.save();
		ctx.beginPath();
		ctx.rect(left, 0, right - left, height);
		ctx.clip();
		ctx.setTransform(scale, 0, 0, scale, inset * scale, baseline * scale);
		ctx.globalCompositeOperation = 'destination-in';
		ctx.beginPath();
		const xAt = (i: number) => {
			const x = Math.min(i * spacing, composer.width);
			const side = unit(1 - Math.min(x, composer.width - x) / radius);
			return x + (i < last / 2 ? -1 : 1) * 3 * side ** 2 * unit(this.bottom[i] / 6);
		};
		let x = xAt(0), y = -this.top[0];
		ctx.moveTo(x, y);
		for (let i = 1; i <= last; i++) {
			const next = xAt(i);
			ctx.quadraticCurveTo(x, y, (x + next) / 2, (y - this.top[i]) / 2);
			x = next;
			y = -this.top[i];
		}
		for (let i = last; i >= 0; i--) {
			const next = xAt(i);
			ctx.quadraticCurveTo(x, y, (x + next) / 2, (y + this.bottom[i]) / 2);
			x = next;
			y = this.bottom[i];
		}
		ctx.quadraticCurveTo(x, y, x, -this.top[0]);
		ctx.fill();
		ctx.restore();
		return true;
	}

	private shade(width: number, height: number, spacing: number, inset: number, left: number, right: number, row: number) {
		const { painted, pixels, darkTheme, baseline, scale } = this;
		const { grain, phase } = this.pattern;
		const colors = snowColors(darkTheme);
		const last = painted.length - 1;
		// Estimate the slope over a wider footprint than the ridges themselves.
		// Only the density of the stipple changes from one face to another.
		const slope = (j: number) => painted[Math.max(0, j - 8)] - painted[Math.min(last, j + 8)];
		for (let x = left; x < right; x++) {
			const at = (x / scale - inset) / spacing;
			const i = Math.max(0, Math.min(last, Math.floor(at)));
			const fall = slope(i) + (slope(Math.min(last, i + 1)) - slope(i)) * unit(at - i);
			const depth = Math.max(1, painted[i]);
			const light = .43 + .25 * Math.tanh(fall / 3) + .09 * Math.sin(at / 17 + phase);
			const contrast = unit(depth / 14);
			for (let y = row; y < height; y++) {
				const z = baseline - y / scale;
				const fraction = unit(1 - z / depth);
				const tone = contrast * (light + .21 * fraction - .12 * unit(z / 5));
				const threshold = grain[((y & 255) << 8) | (x & 255)];
				const stipple = unit((tone * 255 - threshold) / 38 + .5);
				pixels[y * width + x] = colors[Math.round(255 * (darkTheme ? stipple : .55 * stipple + .45 * tone))];
			}
		}
	}
}
