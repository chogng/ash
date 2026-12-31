import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expectMotionFrame, exportArtifactFormat } from '../../../automation/artifacts.js';
import { expect, test } from '../../../automation/test.js';

test('Motion exports desktop files through the native extension without a Chromium renderer', { tag: ['@electron-app-server'] }, async ({ target, workbench, application, testWorkspace }) => {
	test.setTimeout(180000);
	if (!('windows' in application)) throw new Error('Expected Electron application');
	const page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	await page.locator('.ash-new-artifact-button[data-creation-kind="motion"]').click();
	const start = page.locator('.ash-motion-starter:visible');
	await start.getByRole('button', { name: 'Preview Explainer', exact: true }).click();
	await start.getByRole('button', { name: 'Explainer', exact: true }).click();
	await start.getByRole('button', { name: 'Video settings' }).click();
	await page.getByRole('menuitem', { name: 'Length', exact: true }).press('ArrowRight');
	await page.getByText('15s', { exact: true }).click();
	await start.getByRole('button', { name: 'Use template' }).click();
	await expect(page.locator('.ash-motion-editor:visible .ash-motion-shot')).toHaveCount(5);

	const original = await application.evaluateHandle(({ dialog }) => dialog.showSaveDialog);
	const views = await application.evaluateHandle(({ app }) => {
		const opened: string[] = [];
		const record = (_event: Electron.Event, contents: Electron.WebContents) => {
			contents.once('did-finish-load', () => opened.push(contents.getURL()));
		};
		app.on('web-contents-created', record);
		return { opened, dispose: () => app.off('web-contents-created', record) };
	});
	try {
		await page.evaluate(() => {
			for (const key of ['VideoEncoder', 'AudioEncoder', 'OfflineAudioContext']) {
				Object.defineProperty(window, key, { configurable: true, value: undefined });
			}
		});
		const formats = [
			['png', 'Export current frame as PNG', '89504e47'],
			['gif', 'Export animated GIF', '47494638'],
			['mp4', 'Export MP4', '66747970'],
		];
		for (const [extension, label, magic] of formats) {
			const path = join(testWorkspace.directory, 'motion.' + extension);
			await application.evaluate(({ dialog }, filePath) => {
				dialog.showSaveDialog = async () => ({ canceled: false, filePath });
			}, path);
			const button = await exportArtifactFormat(page, label);
			await expect(button).toBeEnabled({ timeout: 75000 });
			const offset = extension === 'mp4' ? 4 : 0;
			const bytes = await readFile(path);
			if (extension === 'png') await expectMotionFrame(page, bytes.toString('base64'));
			expect(bytes.subarray(offset, offset + 4).toString('hex')).toBe(magic);
			if (extension === 'mp4') {
				expect(bytes.includes(Buffer.from('avc1'))).toBe(true);
				expect(bytes.includes(Buffer.from('moov'))).toBe(true);
			}
		}
		const movie = join(testWorkspace.directory, 'motion.mp4');
		const saved = await readFile(movie);
		const button = await exportArtifactFormat(page, 'Export MP4');
		await page.getByRole('button', { name: 'Cancel export', exact: true }).click();
		await expect(button).toBeEnabled();
		expect((await readFile(movie)).equals(saved)).toBe(true);
		expect(await views.evaluate(state => state.opened.filter(url => url.includes('mediaProcessing')))).toEqual([]);
	} finally {
		await views.evaluate(state => { state.dispose(); });
		await views.dispose();
		await application.evaluate(({ dialog }, saved) => { dialog.showSaveDialog = saved; }, original);
		await original.dispose();
	}
});
