import { svg } from '../../../../../base/browser/dom.js';
import { isPalette, isSceneCoverage, parseModArtwork, parseSceneColors, type ModArtwork, type ModSceneColors, type SceneCoverage } from '../../../../../workbench/services/extensions/common/modArtwork.js';

export type ThemeScope = 'global' | 'chat' | 'code' | 'project' | 'project-chat' | 'project-code';

export type ThemeArtwork =
	| (ModArtwork & { readonly colors?: ModSceneColors; })
	| { readonly effect: 'interface'; readonly colors: ModSceneColors; readonly palette?: never; }
	| { readonly effect: 'interface'; readonly palette: ModArtwork['palette']; readonly colors?: never; };

export type ThemeRecipe = ThemeArtwork & {
	readonly version: 1;
	readonly name: string;
	readonly scope: ThemeScope;
	readonly coverage: SceneCoverage;
};

export function validThemeName(name: string): boolean {
	return !!name.trim() && name.length <= 40 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(name);
}

export function parseThemeRecipe(text: string): ThemeRecipe | undefined {
	if (text.length > 12288) return undefined;
	let value: unknown;
	try { value = JSON.parse(text); } catch { return undefined; }
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
	const { version, name, scope, coverage, colors: rawColors, ...fields } = value as Record<string, unknown>;
	if (version !== 1 || typeof name !== 'string' || !validThemeName(name) || !isSceneCoverage(coverage)
		|| (scope !== 'global' && scope !== 'project' && scope !== 'chat' && scope !== 'code' && scope !== 'project-chat' && scope !== 'project-code')) return undefined;
	const colors = parseSceneColors(rawColors);
	if (rawColors !== undefined && !colors) return undefined;
	const identity = { version, name: name.trim(), scope, coverage } as const;
	if (fields.effect === 'interface') {
		if (colors && Object.keys(fields).length === 1) return { ...identity, effect: 'interface', colors };
		// Keep the original four-color interface recipe and its saved library ID intact.
		if (colors || Object.keys(fields).length !== 2 || !isPalette(fields.palette)) return undefined;
		return { ...identity, effect: 'interface', palette: fields.palette };
	}
	const art = parseModArtwork(fields);
	return art && { ...identity, ...art, ...(colors && { colors }) };
}

// Rasterize a few bounded layers once. Only their transforms and opacity change over time.
export function paintTheme(parent: HTMLElement, recipe: ModArtwork, animations: Animation[], thumbnail: boolean): void {
	const { palette, effect, particles, speed, motif } = recipe;
	const period = speed === 'slow' ? 36000 : speed === 'gentle' ? 23000 : 13500;
	const layer = (width: number, height: number, className: string) => {
		const canvas = parent.ownerDocument.createElement('canvas');
		canvas.className = className;
		const scale = thumbnail ? 0.25 : 1;
		canvas.width = width * scale;
		canvas.height = height * scale;
		const context = canvas.getContext('2d')!;
		context.scale(scale, scale);
		parent.append(canvas);
		return context;
	};
	const sky = layer(1200, 720, 'ash-theme-sky');
	const gradient = sky.createLinearGradient(180, 0, 720, 740);
	gradient.addColorStop(0, palette[0]);
	gradient.addColorStop(0.72, palette[1]);
	gradient.addColorStop(1, palette[2]);
	sky.fillStyle = gradient;
	sky.fillRect(0, 0, 1200, 720);

	let seed = 920;
	const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
	const glow = (x: number, y: number, radius: number, color: string) => {
		const light = sky.createRadialGradient(x, y, 0, x, y, radius);
		light.addColorStop(0, color);
		light.addColorStop(1, color + '00');
		sky.fillStyle = light;
		sky.fillRect(x - radius, y - radius, radius * 2, radius * 2);
	};
	if (effect === 'dusk') {
		glow(960, 320, 345, palette[2]);
		sky.fillStyle = palette[3];
		sky.beginPath();
		sky.arc(960, 320, 68, 0, Math.PI * 2);
		sky.fill();
		for (let i = 0; i < 4; i++) {
			sky.fillStyle = palette[0] + '65';
			sky.beginPath();
			sky.moveTo(0, 720);
			for (let x = 0; x <= 1200; x += 4) sky.lineTo(x, 410 + 72 * i + Math.sin(x / 100 + 3 * i) * 54 + Math.cos(x / 28 + i) * 10);
			sky.lineTo(1200, 720);
			sky.fill();
		}
	} else if (effect === 'aurora') {
		for (let i = 0; i < 3; i++) {
			for (let x = 0; x < 1200; x += 2) {
				const edge = 215 + i * 119 + Math.sin(x / 168 + i) * 95 + Math.sin(x / 75 + i) * 35;
				const ribbon = sky.createLinearGradient(x, edge - 310, x, edge + 52);
				const color = palette[2 + i % 2];
				ribbon.addColorStop(0, color + '00');
				ribbon.addColorStop(0.85, color + 'aa');
				ribbon.addColorStop(1, color + '00');
				sky.globalAlpha = 0.56 + random() * 0.42;
				sky.fillStyle = ribbon;
				sky.fillRect(x, edge - 310, 2, 362);
			}
		}
	} else if (effect === 'ocean') {
		glow(644, 110, 590, palette[2]);
		sky.fillStyle = palette[3];
		for (let i = 0; i < 500; i++) {
			const y = random() * 720;
			sky.globalAlpha = 0.1 + random() * 0.38;
			sky.fillRect(random() * 1200, y, random() * (10 + y / 18), 1 + random() * 2);
		}
	} else if (effect === 'mist') {
		for (let i = 0; i < 13; i++) {
			sky.globalAlpha = 0.5;
			glow(random() * 1200, random() * 720, random() * 240 + 120, palette[1 + i % 3]);
		}
	}
	const alternate = { duration: period, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' } as const;
	animations.push(sky.canvas.animate([{ transform: 'translate(0, 0)' }, { transform: 'translate(-11%, -6%)' }], alternate));
	if (recipe.layers?.length) {
		const drawing = svg(parent.ownerDocument, 'svg', { className: 'ash-theme-drawing', attributes: { viewBox: '0 0 1200 720', preserveAspectRatio: 'none' } });
		parent.append(drawing);
		for (const { path, fill, opacity, motion } of recipe.layers) {
			const shape = svg(parent.ownerDocument, 'path', { attributes: { d: path, fill, opacity: String(opacity ?? 1) } });
			drawing.append(shape);
			if (motion) {
				animations.push(shape.animate([{ transform: 'none' }, { transform: 'translate(' + motion.x + '%, ' + motion.y + '%)' }], { ...alternate, duration: motion.periodMs }));
			}
		}
	}
	if (particles !== 'none') {
		const dust = layer(960, 640, 'ash-theme-dust');
		const rain = particles === 'rain';
		const floating = particles === 'fireflies' || particles === 'stars';
		dust.fillStyle = palette[3];
		dust.shadowColor = palette[3];
		dust.shadowBlur = particles === 'fireflies' ? 9 : 0;
		for (let i = 0; i < (particles === 'petals' ? 66 : 172); i++) {
			const x = random() * 960;
			const y = random() * 640;
			const size = random() * 2.3 + 0.7;
			dust.globalAlpha = 0.28 + random() * 0.7;
			dust.beginPath();
			if (particles === 'petals') dust.ellipse(x, y, size * 3, size * 1.4, random() * Math.PI, 0, Math.PI * 2);
			else if (rain) dust.ellipse(x, y, 0.7, size * 8, 0.23, 0, Math.PI * 2);
			else if (particles === 'stars') {
				dust.rect(x - size, y, size * 2, 1);
				dust.rect(x, y - size, 1, size * 2);
			} else dust.arc(x, y, size, 0, Math.PI * 2);
			dust.fill();
		}
		if (floating) {
			animations.push(dust.canvas.animate([{ opacity: 0.5 }, { opacity: 1, transform: 'translate(3%, -5%)' }], { ...alternate, duration: period / 3 }));
		} else {
			const duration = rain ? period / 6 : period;
			for (const offset of [0, -duration / 2]) {
				const canvas = offset === 0 ? dust.canvas : layer(960, 640, 'ash-theme-dust').canvas;
				if (offset) canvas.getContext('2d')!.drawImage(dust.canvas, 0, 0, 960, 640);
				animations.push(canvas.animate([{ transform: 'translate(0, -100%)' }, { transform: 'translate(-8%, 100%)' }], { duration, delay: offset, iterations: Infinity }));
			}
		}
	}
	if (motif) {
		for (const side of ['left', 'right'] as const) {
			const glyph = layer(120, 120, 'ash-theme-motif');
			glyph.canvas.style[side] = '4%';
			glyph.canvas.style.top = side === 'left' ? '32%' : '61%';
			const unit = 120 / Math.max(motif[0].length, motif.length);
			motif.forEach((row, y) => [...row].forEach((pixel, x) => {
				if (pixel === '.') return;
				glyph.fillStyle = palette[Number(pixel)];
				glyph.fillRect(x * unit, y * unit, unit, unit);
			}));
			animations.push(glyph.canvas.animate([{ transform: 'rotate(-8deg)' }, { transform: 'translate(10%, -110%) rotate(9deg)' }], { ...alternate, duration: period / 2 }));
		}
	}
}
