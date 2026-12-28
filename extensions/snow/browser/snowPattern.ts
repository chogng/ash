// Separate streams keep the terrain independent of when a renderer needs grain.
function random(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) >>> 0;
		let n = Math.imul(seed ^ (seed >>> 15), seed | 1);
		n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
		return ((n ^ (n >>> 14)) >>> 0) / 0x100000000;
	};
}

function grainTile(seed: number) {
	const next = random(seed);
	const mix = .22 + next() * .52;
	const side = next() < .5 ? 1 : -1;
	// Keep contrast similar as the mix shifts from fine powder to clusters.
	const gain = 172 / (255 * Math.hypot(1 - mix, mix));
	// Fill four samples per xorshift32 step. The scratch buffer dies with this call.
	const words = new Uint32Array(256 * 256 / 4);
	let word = (next() * 0x100000000) >>> 0 || 1;
	for (let i = 0; i < words.length; i++) {
		word ^= word << 13;
		word ^= word >>> 17;
		word ^= word << 5;
		words[i] = word;
	}
	const noise = new Uint8Array(words.buffer);
	const tile = new Uint8ClampedArray(noise.length);
	for (let i = 0; i < tile.length; i++) {
		const row = i & 0xff00;
		const left = row | ((i - side) & 255), right = row | ((i + side) & 255);
		const nearby = noise[(i + 256) & 65535] + noise[left] + noise[right] + noise[(right - 256) & 65535];
		tile[i] = 128 + gain * ((noise[i] - 127.5) * (1 - mix) + (nearby - 510) * mix / 2);
	}
	return tile;
}

/** One pattern per mount. All distances along the profile are fractions of its width. */
export class SnowPattern {
	readonly ridges;
	readonly phase: number;
	private readonly mounds;
	private tile?: Uint8ClampedArray;

	constructor(terrainSeed = Math.random() * 0x100000000, private readonly grainSeed = Math.random() * 0x100000000) {
		const next = random(terrainSeed ^ 0x3e1a);
		const count = 4 + Math.floor(next() * 3);
		const wind = next() - .5;
		// Keep each crest in its own band and inside the shadow sampler's [0, 1] range.
		this.ridges = Array.from({ length: count }, (_, i) => {
			const center = .045 + .91 * i / (count - 1) + (next() - .5) * .08;
			const height = .056 + .117 * next() + (i === 0 || i === count - 1 ? .018 : 0);
			const width = (.54 + next() * .37) / count;
			return {
				center, height, left: width * (1 + .42 * wind), right: width * (1 - .42 * wind),
				tilt: wind + .7 * next() - .35, shadow: .1 + next() * .15,
			};
		});
		this.phase = next() * 2 * Math.PI;
		this.mounds = Array.from({ length: 4 }, (_, i) => ({
			center: (i + .25 + next() * .44) / 4, width: .15 + .15 * next(), height: .35 + .65 * next(),
		}));
	}

	get grain() {
		return this.tile ??= grainTile(this.grainSeed ^ 0x759c);
	}

	bankHeight(u: number) {
		let depth = 0;
		for (const mound of this.mounds) {
			const distance = (u - mound.center) / mound.width;
			depth += mound.height * Math.exp(-distance * distance);
		}
		return depth;
	}

	groundHeight(u: number) {
		let weight = 0;
		for (const ridge of this.ridges) {
			const distance = (u - ridge.center) / (u < ridge.center ? ridge.left : ridge.right);
			weight += Math.exp(.85 * ridge.height * Math.exp(-distance * distance) / .011);
		}
		const ripple = .055 * Math.sin(16 * u + this.phase) + .024 * Math.sin(39 * u + 2 * this.phase);
		return 1.39 * (.032 + .011 * Math.log(weight)) * (1 + ripple);
	}
}
