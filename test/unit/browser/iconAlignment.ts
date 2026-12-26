import { expect, type Locator } from '@playwright/test';

/** Check layout independently of the optical weight of asymmetric glyphs. */
export async function expectIconLayout(icon: Locator): Promise<void> {
	await expect(icon).toBeVisible();
	const layout = await icon.evaluate(element => {
		const style = getComputedStyle(element);
		const { display, alignItems, justifyContent, width, height, fontSize, lineHeight } = style;
		return { display, alignItems, justifyContent, width, height, fontSize, lineHeight };
	});
	expect(layout).toMatchObject({
		display: expect.stringMatching(/^(inline-)?flex$/),
		alignItems: 'center', justifyContent: 'center',
		width: layout.fontSize, height: layout.fontSize, lineHeight: layout.fontSize,
	});
}

/** Compare symmetric artwork to its painted slot, including antialiased edges. */
export async function expectCenteredIcon(slot: Locator, offset = 0, alignment: 'exact' | 'pixel-snapped' = 'exact'): Promise<void> {
	const page = slot.page();
	const icon = slot.locator('.ash-icon:visible');
	await expect(icon).toBeVisible();
	await page.evaluate(() => document.fonts.ready);
	const before = await icon.boundingBox();
	// Red covers the whole square and green only the glyph. Subtract blue to
	// ignore the neutral surroundings, even when the clip starts between pixels.
	const style = await page.addStyleTag({
		content: `
		[data-measure-icon] {
			position: relative !important;
			left: ${offset}px !important;
			top: ${offset}px !important;
			background: red !important;
			box-shadow: none !important;
			transition: none !important;
		}
		[data-measure-icon] .ash-icon { color: yellow !important; }
	` });
	await slot.evaluate(node => node.setAttribute('data-measure-icon', ''));
	try {
		const { x, y, width, height } = (await slot.boundingBox())!;
		expect(width).toBeCloseTo(height, 1);
		const pixels = await page.screenshot({
			clip: {
				x: Math.floor(x) - 1, y: Math.floor(y) - 1,
				width: Math.ceil(width) + 3, height: Math.ceil(height) + 3,
			}
		});
		const delta = await page.evaluate(async bytes => {
			const image = await createImageBitmap(new Blob([Uint8Array.from(bytes)]));
			const { width, height } = image;
			const ctx = new OffscreenCanvas(width, height).getContext('2d')!;
			ctx.drawImage(image, 0, 0);
			image.close();
			const { data } = ctx.getImageData(0, 0, width, height);
			function center(channel: number) {
				let x = 0, y = 0, total = 0;
				for (let i = 0; i < width * height; i++) {
					// Only the interior can contain ink. A tinted row or rounded
					// background edge can contribute green outside the square.
					if (channel === 1 && data[4 * i]! - data[4 * i + 2]! < 250) continue;
					const weight = Math.max(0, data[4 * i + channel]! - data[4 * i + 2]!);
					total += weight;
					x += i % width * weight;
					y += Math.floor(i / width) * weight;
				}
				if (!total) throw new Error('Missing icon or slot');
				return { x: x / total, y: y / total };
			}
			const slot = center(0);
			const icon = center(1);
			return { x: icon.x - slot.x, y: icon.y - slot.y };
		}, [...pixels]);
		// Native text can snap to the nearest device pixel. Agent Window uses
		// fractional insets, so its painted center must still match the slot.
		const rounding = alignment === 'pixel-snapped' ? 0.5 : 0;
		expect(Math.max(Math.abs(delta.x), Math.abs(delta.y)), JSON.stringify({ offset, delta })).toBeLessThan(rounding + 0.25);
	} finally {
		await slot.evaluate(node => node.removeAttribute('data-measure-icon'));
		await style.evaluate(node => node.parentNode?.removeChild(node));
	}
	expect(await icon.boundingBox()).toEqual(before);
}
