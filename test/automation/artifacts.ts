import { expect, type Page } from '@playwright/test';

export async function startArtifactChat(page: Page, name = 'Chat'): Promise<void> {
	const conversation = page.locator('[data-part="sessions"]');
	const chat = page.locator('.ash-sessions-titlebar-side-pane').getByRole('button', { name, exact: true });
	await expect(chat).toBeVisible();
	await expect(chat.getByText(name, { exact: true })).toBeVisible();
	await expect(conversation).toBeHidden();
	await chat.click();
	await expect(conversation).toBeVisible();
	await expect(chat).toBeHidden();
}

export async function openArtifactExport(page: Page) {
	const header = page.locator('.ash-artifact-editor-header:visible');
	const toggle = header.getByRole('button', { name: /^(Show|Hide) (Canvas )?Properties$/u });
	if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
	const section = page.getByRole('region', { name: 'Export', exact: true });
	await expect(section).toBeVisible();
	return section;
}

export async function exportArtifactFormat(page: Page, label: string) {
	const section = await openArtifactExport(page);
	await section.getByRole('combobox', { name: 'Export format' }).selectOption({ label });
	const button = section.getByRole('button', { name: 'Export', exact: true });
	await button.click();
	return button;
}

/** Compare the two device buffers before CSS scaling or lossy movie encoding. */
export async function expectMotionFrame(page: Page, base64: string): Promise<void> {
	const preview = page.locator('.ash-motion-editor:visible .ash-motion-picture > canvas');
	const match = await preview.evaluate(async (node, data) => {
		const surface = node as HTMLCanvasElement;
		const image = document.createElement('img');
		image.src = 'data:image/png;base64,' + data;
		await image.decode();
		const { width, height } = surface;
		if (width !== image.naturalWidth || height !== image.naturalHeight) return false;
		const copy = document.createElement('canvas');
		copy.width = width;
		copy.height = height;
		const context = copy.getContext('2d')!;
		context.drawImage(image, 0, 0);
		const expected = surface.getContext('2d')!.getImageData(0, 0, width, height).data;
		const actual = context.getImageData(0, 0, width, height).data;
		return actual.every((byte, index) => byte === expected[index]);
	}, base64);
	expect(match, 'The exported PNG must match the Motion preview pixel for pixel').toBe(true);
}
