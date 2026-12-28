import { expectIconFontLoaded } from '../../automation/iconFonts.js';
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('the nine brand font layers preserve the complete glyph and staggered reduced-motion-aware animation', async ({ page }) => {
	await page.goto('/themes.html');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	const button = page.getByRole('button', { name: 'Brand mark', exact: true });
	const icon = button.locator('.ash-icon');
	await expectIconFontLoaded(icon);
	await expect(icon.locator('.ash-icon-font-layer')).toHaveCount(9);
	await expect(icon.locator('svg')).toHaveCount(0);
	const errors = await icon.evaluate(async (element, source) => {
		const characters = [...element.querySelectorAll<HTMLElement>('.ash-icon-font-layer')].map(layer => layer.dataset.ashIconCharacter!);
		const font = `400 512px ${getComputedStyle(element).fontFamily}`;
		await document.fonts.load(font, characters.join(''));
		const canvas = document.createElement('canvas'); canvas.width = canvas.height = 512;
		const context = canvas.getContext('2d')!; context.font = font;
		context.fillText(element.getAttribute('data-ash-icon-character')!, 0, 512);
		const expected = context.getImageData(0, 0, 512, 512).data;
		context.clearRect(0, 0, 512, 512);
		for (const character of characters) context.fillText(character, 0, 512);
		const actual = context.getImageData(0, 0, 512, 512).data;
		let difference = 0;
		for (let index = 3; index < actual.length; index += 4) difference += Math.abs(actual[index]! - expected[index]!);
		const original = new Image(); original.src = 'data:image/svg+xml,' + encodeURIComponent(source); await original.decode();
		context.clearRect(0, 0, 512, 512); context.drawImage(original, 0, 0, 512, 512);
		const reference = context.getImageData(0, 0, 512, 512).data;
		let sourceDifference = 0;
		for (let index = 3; index < actual.length; index += 4) sourceDifference += Math.abs(actual[index]! - reference[index]!);
		return { layers: difference / (512 * 512 * 255), source: sourceDifference / (512 * 512 * 255) };
	}, readFileSync(new URL('../../../resources/icons/ide/ash-mark.svg', import.meta.url), 'utf8'));
	expect(errors.layers).toBeLessThan(0.005);
	expect(errors.source).toBeLessThan(0.01);
	await button.hover();
	const north = icon.locator('[data-ash-icon-layer="petal-north"]');
	await expect(north).toHaveCSS('animation-name', 'ash-titlebar-mark-bloom');
	await expect(north).toHaveCSS('animation-delay', '0.32s');
	await expect(icon.locator('[data-ash-icon-layer="petal-center"]')).toHaveCSS('animation-delay', '0.17s');
	await expect(icon.locator('[data-ash-icon-layer="petal-west"]')).toHaveCSS('animation-delay', '0.56s');
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await expect(north).toHaveCSS('animation-name', 'none');
});

test('built-in WOFF2 glyphs preserve the IDE weight, icon cell and theme color', async ({ page }) => {
	const fonts: string[] = [];
	page.on('request', request => { if (/\/lxicon[^/]*\.woff2(?:\?|$)/.test(request.url())) fonts.push(request.url()); });
	await page.goto('/themes.html');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	const icon = page.locator('#product-icon span.ash-icon');
	const glyph = icon;
	const mounted = await icon.elementHandle();
	await expectIconFontLoaded(icon);
	await expect(glyph).toHaveAttribute('data-ash-icon-character', '\ue001');
	await expect(icon).toHaveAttribute('aria-hidden', 'true');
	await expect(icon).not.toHaveAttribute('tabindex');
	expect(await glyph.evaluate(async () => {
		await document.fonts.ready;
		return document.fonts.check('400 16px "Ash UI Icons"', '\ue001');
	})).toBe(true);
	for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
		await page.evaluate(id => window.selectColorTheme(id), theme);
		await expect(glyph).toHaveCSS('font-family', '"Ash UI Icons"');
		await expect(glyph).toHaveCSS('font-weight', '400');
		await expect(glyph).toHaveCSS('font-synthesis', 'none');
		await expect(icon).toHaveCSS('width', '16px');
		await expect(icon.locator('svg')).toHaveCount(0);
		expect(await glyph.evaluate(element => getComputedStyle(element, '::before').visibility)).toBe('visible');
		expect(await glyph.evaluate(element => getComputedStyle(element, '::before').color === getComputedStyle(element.parentElement!).color)).toBe(true);
	}
	expect(await mounted!.evaluate(element => element === document.querySelector('#product-icon .ash-icon'))).toBe(true);
	expect(fonts.some(url => url.includes('lxicon-variable'))).toBe(false);
	for (const size of [12, 16, 24]) {
		await icon.evaluate((element, value) => { element.style.fontSize = `${value}px`; }, size);
		await expect(icon).toHaveCSS('width', `${size}px`);
		await expect(icon).toHaveCSS('height', `${size}px`);
		expect(await icon.evaluate(element => element.childElementCount)).toBe(0);
	}
	await icon.evaluate(element => { element.style.visibility = 'hidden'; });
	expect(await icon.evaluate(element => getComputedStyle(element, '::before').visibility)).toBe('hidden');
	await icon.evaluate(element => { element.style.removeProperty('visibility'); });
	expect(await icon.evaluate(element => getComputedStyle(element, '::before').visibility)).toBe('visible');
});

test('16px IDE toolbar strokes occupy single pixels at native resolution', async ({ page }) => {
	// Sample perpendicular to straight strokes, away from caps, arrowheads and corners.
	const samples: [string, 'row' | 'column', number, number[]][] = [
		['arrow-left', 'column', 9, [7]],
		['arrow-right', 'column', 6, [7]],
		['arrow-up', 'row', 9, [7]],
		['arrow-down', 'row', 6, [7]],
		['menu', 'column', 8, [3, 7, 11]],
		['align-left', 'column', 7, [3, 7, 11]],
		['align-center', 'column', 8, [3, 7, 11]],
		['align-right', 'column', 9, [3, 7, 11]],
		['list-unordered', 'column', 8, [3, 7, 11]],
		['pause', 'row', 8, [4, 11]],
		['split-horizontal', 'row', 8, [1, 7, 13]],
		['split-vertical', 'column', 8, [1, 7, 13]],
		['terminal-cmd', 'column', 10, [1, 11, 14]],
	];
	const { codepoints } = JSON.parse(readFileSync(new URL('../../../resources/icons/font/manifest.json', import.meta.url), 'utf8'));
	await page.goto('/themes.html');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	await expectIconFontLoaded(page.locator('#product-icon .ash-icon'));
	const profiles = await page.evaluate(samples => {
		const ctx = new OffscreenCanvas(16, 16).getContext('2d', { willReadFrequently: true })!;
		ctx.font = '400 16px "Ash UI Icons"';
		return samples.map(({ character, axis, offset }) => {
			ctx.clearRect(0, 0, 16, 16);
			ctx.fillText(character, 0, 16);
			const { data } = axis === 'row' ? ctx.getImageData(0, offset, 16, 1) : ctx.getImageData(offset, 0, 1, 16);
			return Array.from({ length: 16 }, (_, i) => data[4 * i + 3]);
		});
	}, samples.map(([id, axis, offset]) => ({ character: String.fromCodePoint(parseInt(codepoints[id], 16)), axis, offset })));
	for (const [index, [id, , , strokes]] of samples.entries()) {
		expect(profiles[index], id).toEqual(Array.from({ length: 16 }, (_, i) => strokes.includes(i) ? 255 : 0));
	}
});

test.describe('IDE icons on fractional displays', () => {
	test.use({ deviceScaleFactor: 1.25 });

	test('the plus has a solid core and neutral edges on an opaque toolbar', async ({ page }) => {
		await page.goto('/themes.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const icon = page.locator('#product-icon .ash-icon');
		await expectIconFontLoaded(icon);
		await icon.evaluate(element => {
			Object.assign(element.style, { position: 'fixed', top: '16px', left: '16px', color: '#1c1c1c', background: '#f8f8f8' });
		});
		const pixels = await icon.screenshot();
		const result = await page.evaluate(async bytes => {
			const image = await createImageBitmap(new Blob([Uint8Array.from(bytes)]));
			const { width, height } = image;
			const ctx = new OffscreenCanvas(width, height).getContext('2d')!;
			ctx.drawImage(image, 0, 0);
			image.close();
			const { data } = ctx.getImageData(0, 0, width, height);
			let fringe = 0;
			for (let i = 0; i < data.length; i += 4) {
				const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
				fringe = Math.max(fringe, Math.max(r, g, b) - Math.min(r, g, b));
			}
			// Sample each arm away from the round caps and the intersection.
			const row = Array.from({ length: width }, (_, x) => data[4 * (5 * width + x)]!);
			const column = Array.from({ length: height }, (_, y) => data[4 * (y * width + 5)]!);
			return { width, height, fringe, row, column };
		}, [...pixels]);
		expect([result.width, result.height]).toEqual([20, 20]);
		expect(result.fringe).toBeLessThanOrEqual(1);
		for (const stroke of [result.row, result.column]) {
			expect(Math.min(...stroke)).toBeLessThanOrEqual(30);
			expect(stroke.filter(value => value < 245)).toHaveLength(2);
		}
	});
});

test('a failed built-in font load keeps the native glyph node without an SVG fallback', async ({ page }) => {
	await page.route(/\/lxicon(?:-[\w-]+)?\.woff2(?:\?.*)?$/, route => route.request().resourceType() === 'font' ? route.abort() : route.continue());
	await page.goto('/themes.html');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	const icon = page.locator('#product-icon span.ash-icon');
	await expect(icon).toHaveClass(/ash-icon-font/);
	await expect(icon).toHaveAttribute('data-ash-icon-character', '\ue001');
	expect(await icon.evaluate(element => ({ children: element.childElementCount, text: element.textContent }))).toEqual({ children: 0, text: '' });
	expect(await icon.evaluate(async () => {
		await document.fonts.ready;
		return document.fonts.check('400 16px "Ash UI Icons"', '\ue001');
	})).toBe(false);
});

test('WOFF2 glyphs preserve source shapes, paints and theme foreground without SVG DOM', async ({ page }, testInfo) => {
	await page.goto('/themes.html');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	const references = page.locator('#color-glyphs .ash-icon');
	await expect(references).toHaveCount(16);
	for (const profile of ['IDE', 'Sessions'] as const) {
		const icons = profile === 'Sessions' ? page.locator('#color-glyphs .ash-icon[data-comparison-profiles="both"]') : references;
		await icons.evaluateAll((elements, profile) => {
			for (const element of elements) {
				(element as HTMLElement).style.setProperty('--ash-icon-font-family', profile === 'Sessions' ? '"Ash UI Variable"' : '"Ash UI Icons"');
			}
		}, profile);
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
			await page.evaluate(id => window.selectColorTheme(id), theme);
			for (const icon of await icons.all()) {
				await expectIconFontLoaded(icon);
				const comparison = await icon.evaluate(async (element, profile) => {
					const style = getComputedStyle(element);
					// Supersample the 16px drawing. A larger font size would select
					// a different optical outline before the SVG comparison.
					const size = 256;
					const canvas = document.createElement('canvas');
					canvas.width = canvas.height = size;
					const context = canvas.getContext('2d')!;
					context.scale(size / 16, size / 16);
					context.font = `${style.fontStyle} ${style.fontWeight} 16px ${style.fontFamily}`;
					context.fillStyle = style.color;
					const layers = Array.from(element.querySelectorAll(':scope > .ash-icon-font-layer'));
					for (const glyph of layers.length ? layers : [element]) {
						context.fillText(glyph.getAttribute('data-ash-icon-character')!, 0, 16);
					}
					context.resetTransform();
					const actual = context.getImageData(0, 0, size, size).data;
					let source = element.getAttribute(profile === 'Sessions' ? 'data-sessions-svg-reference' : 'data-svg-reference')!.replace(/(fill|stroke)="(?:#000(?:000)?|black|currentColor)"/giu, `$1="${style.color}"`);
					if (profile === 'Sessions') {
						const document = new DOMParser().parseFromString(source, 'image/svg+xml');
						const stroke = 1.25 * document.querySelector('svg')!.viewBox.baseVal.width / 16;
						for (const shape of document.querySelectorAll('[stroke]')) {
							shape.setAttribute('stroke-width', String(shape.hasAttribute('mask') ? 2 * stroke : stroke));
						}
						source = new XMLSerializer().serializeToString(document);
					}
					const image = new Image();
					image.src = 'data:image/svg+xml,' + encodeURIComponent(source);
					await image.decode();
					context.clearRect(0, 0, size, size);
					context.drawImage(image, 0, 0, size, size);
					const expected = context.getImageData(0, 0, size, size).data;
					let difference = 0;
					for (let pixel = 0; pixel < actual.length; pixel += 4) {
						for (let channel = 0; channel < 3; channel++) {
							difference += Math.abs(actual[pixel + channel]! * actual[pixel + 3]! / 255 - expected[pixel + channel]! * expected[pixel + 3]! / 255);
						}
						difference += Math.abs(actual[pixel + 3]! - expected[pixel + 3]!);
					}
					const error = difference / (size * size * 4 * 255);
					let expectedImage: string | undefined;
					let actualImage: string | undefined;
					if (error >= 0.015) {
						expectedImage = canvas.toDataURL();
						context.putImageData(new ImageData(actual, size, size), 0, 0);
						actualImage = canvas.toDataURL();
					}
					return { id: element.getAttribute('data-ash-icon-id'), difference: error, children: element.childElementCount - layers.length, expectedImage, actualImage };
				}, profile);
				for (const [kind, data] of [['source', comparison.expectedImage], ['font', comparison.actualImage]] as const) {
					if (data) await testInfo.attach(`${comparison.id}-${profile}-${theme}-${kind}.png`, { body: Buffer.from(data.split(',')[1]!, 'base64'), contentType: 'image/png' });
				}
				expect(comparison.children).toBe(0);
				// TrueType's integer outlines and quadratic curves may shift edge coverage.
				expect(comparison.difference, `${comparison.id} in ${profile} ${theme}`).toBeLessThan(0.015);
			}
		}
	}
	await expect(page.locator('#color-glyphs svg')).toHaveCount(0);
	await expect(page.locator('#color-glyphs .ash-icon[aria-hidden="true"]')).toHaveCount(16);
});

test('Agent Window weights vary every interface icon and keep the original brand artwork', async ({ page }) => {
	const catalog = JSON.parse(readFileSync(new URL('../../../resources/icons/font/manifest.json', import.meta.url), 'utf8'));
	const brands: string[] = JSON.parse(readFileSync(new URL('../../../resources/icons/font/sessions.json', import.meta.url), 'utf8')).fixedBrands;
	const icons = Object.keys(catalog.sources['agent-window']).map(id => ({
		id,
		character: String.fromCodePoint(parseInt(catalog.codepoints[id], 16)),
		brand: brands.includes(id) ? readFileSync(new URL(`../../../resources/icons/agent-window/${id}.svg`, import.meta.url), 'utf8') : undefined,
	}));
	await page.goto('/sessions.html?automations');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	const failures = await page.evaluate(async icons => {
		const canvas = document.createElement('canvas');
		const size = canvas.width = canvas.height = 160;
		const context = canvas.getContext('2d', { willReadFrequently: true })!;
		context.scale(size / 20, size / 20);
		const weights = [400, 500, 600, 700];
		const fonts = weights.map(weight => `${weight} 20px "Ash UI Variable"`);
		await Promise.all(fonts.map(font => document.fonts.load(font, icons.map(icon => icon.character).join(''))));
		const failures: string[] = [];
		for (const { id, character, brand } of icons) {
			let previous = 0;
			let regular: Uint8ClampedArray | undefined;
			for (const font of fonts) {
				context.clearRect(0, 0, 20, 20);
				context.font = font;
				context.fillText(character, 0, 20);
				const pixels = context.getImageData(0, 0, size, size).data;
				if (brand) {
					regular ??= pixels;
					if (pixels.some((value, i) => value !== regular![i])) failures.push(`${id} changed at ${font}`);
				} else {
					let ink = 0;
					for (let i = 3; i < pixels.length; i += 4) ink += pixels[i]!;
					if (ink <= previous) failures.push(`${id} did not gain weight at ${font}`);
					previous = ink;
				}
			}
			if (brand && regular) {
				const image = new Image();
				image.src = 'data:image/svg+xml,' + encodeURIComponent(brand);
				await image.decode();
				context.clearRect(0, 0, 20, 20);
				context.drawImage(image, 0, 0, 20, 20);
				const source = context.getImageData(0, 0, size, size).data;
				let difference = 0;
				for (let i = 3; i < source.length; i += 4) difference += Math.abs(source[i]! - regular[i]!);
				if (difference / (size * size * 255) > 0.015) failures.push(`${id} lost its brand silhouette`);
			}
		}
		return failures;
	}, icons);
	expect(failures).toEqual([]);
});

test('Sessions loads its full WOFF2 profile without changing the IDE window', async ({ page, context }) => {
	await page.goto('/themes.html');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	const ide = page.locator('#product-icon span.ash-icon');
	await expectIconFontLoaded(ide);
	const agents = await context.newPage();
	const fonts: string[] = [];
	agents.on('request', request => { if (/\/lxicon[^/]*\.woff2(?:\?|$)/.test(request.url())) fonts.push(request.url()); });
	try {
		await agents.goto('/sessions.html?automations');
		await expect(agents.locator('body')).toHaveAttribute('data-ready', 'true');
		const navigation = agents.locator('.ash-sessions-activity-content');
		const icon = navigation.getByRole('button', { name: /^New (Chat|Session)$/u }).locator('span.ash-icon');
		await expectIconFontLoaded(icon);
		const glyph = icon;
		await expect(glyph).toHaveCSS('font-family', '"Ash UI Variable"');
		await expect(glyph).toHaveCSS('font-weight', '400');
		expect(await glyph.evaluate(async () => (await document.fonts.load('400 16px "Ash UI Variable"', '\ue001')).length)).toBe(1);
		await expect(ide).toHaveCSS('font-family', '"Ash UI Icons"');
		await expect(ide).toHaveCSS('font-weight', '400');
		expect(fonts.some(url => url.includes('lxicon-variable'))).toBe(true);
		// Verify the 20px navigation drawing, then compare the native 16px drawings in both fonts.
		const { codepoints } = JSON.parse(readFileSync(new URL('../../../resources/icons/font/manifest.json', import.meta.url), 'utf8'));
		const search = agents.locator('span[data-ash-icon-id="search-large"]').first();
		await expect(search).toBeVisible();
		await expect(search).toHaveAttribute('data-ash-icon-character', String.fromCodePoint(parseInt(codepoints['search-large'], 16)));
		const ratio = await agents.evaluate(async character => {
			await document.fonts.load('400 16px "Ash UI Variable"', character);
			await document.fonts.load('400 16px "Ash UI Icons"', character);
			const canvas = document.createElement('canvas');
			// Supersample both faces at their 16px optical size to reduce raster rounding.
			const scale = 32;
			canvas.width = canvas.height = 16 * scale;
			const context = canvas.getContext('2d')!;
			context.scale(scale, scale);
			const ink = (font: string): number => {
				context.clearRect(0, 0, 16, 16);
				context.font = font;
				context.fillText(character, 0, 16);
				const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
				let alpha = 0;
				for (let index = 3; index < pixels.length; index += 4) alpha += pixels[index]!;
				return alpha;
			};
			return ink('400 16px "Ash UI Variable"') / ink('400 16px "Ash UI Icons"');
		}, String.fromCodePoint(parseInt(codepoints.search, 16)));
		expect(ratio).toBeGreaterThan(1.18);
		expect(ratio).toBeLessThan(1.35);
		const account = agents.locator('span[data-ash-icon-id="account"]').first();
		expect(await account.evaluate(async element => {
			const character = element.getAttribute('data-ash-icon-character')!;
			// Each face has its own drawing. Sample the head center in its native coordinates.
			const headCenter = async (font: string, size: number, y: number): Promise<number> => {
				await document.fonts.load(font, character);
				const canvas = document.createElement('canvas');
				const scale = 4;
				canvas.width = canvas.height = size * scale;
				const context = canvas.getContext('2d')!;
				context.scale(scale, scale);
				context.font = font;
				context.fillText(character, 0, size);
				return context.getImageData(canvas.width / 2, y * scale, 1, 1).data[3]!;
			};
			return { sessions: await headCenter('400 20px "Ash UI Variable"', 20, 6), ide: await headCenter('400 16px "Ash UI Icons"', 16, 7) };
		})).toEqual({ sessions: 0, ide: 255 });
		const briefcase = navigation.locator('[data-ash-icon-id="briefcase"]');
		await expectIconFontLoaded(briefcase);
		const strokes = await briefcase.evaluate(element => {
			const { fontFamily, fontWeight } = getComputedStyle(element, '::before');
			const character = element.getAttribute('data-ash-icon-character')!;
			const canvas = document.createElement('canvas');
			const context = canvas.getContext('2d')!;
			const scale = 16;
			return [12, 16, 20, 24, 28, 32, 56].map(size => {
				canvas.width = canvas.height = size * scale;
				context.scale(scale, scale);
				context.font = `${fontWeight} ${size}px ${fontFamily}`;
				context.fillText(character, 0, size);
				// Sample the left vertical edge below the clasps and above the rounded corner.
				const row = context.getImageData(0, canvas.height * 0.69, canvas.width / 2, 1).data;
				let coverage = 0;
				for (let i = 3; i < row.length; i += 4) coverage += row[i]! / 255;
				return { size, width: coverage / scale };
			});
		});
		for (const { size, width } of strokes) {
			// Allow one integer font unit plus edge antialiasing.
			expect(Math.abs(width - (size === 24 ? 1.5 : 1.25)), `${size}px briefcase`).toBeLessThan(size / 1024 + 0.01);
		}
		const projects = navigation.getByRole('button', { name: 'Projects', exact: true });
		await expect(projects.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'projects');
		await projects.click();
		await expect(projects).toHaveAttribute('aria-current', 'page');
		await expect(projects.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'projects');
		const creator = navigation.getByRole('button', { name: 'Your library', exact: true });
		await expect(creator.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'library');
		await creator.click();
		await expect(creator).toHaveAttribute('aria-current', 'page');
		await expect(creator.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'library');
	} finally {
		await agents.close();
	}
});
