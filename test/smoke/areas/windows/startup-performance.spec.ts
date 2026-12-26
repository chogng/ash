import type { DownloadItem, Event as ElectronEvent } from 'electron';
import { readFile } from 'node:fs/promises';
import { Editor } from '../../../automation/editor.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { expect, test } from '../../../automation/test.js';

test('Desktop Startup Performance opens in Code, exports and attaches to a draft only by choice', { tag: '@electron-ui' }, async ({ application, workbench }, testInfo) => {
	if (!('windows' in application)) { throw new Error('Expected Electron'); }
	const { page, quickaccess } = workbench;
	await quickaccess.runCommand('perfview.show');
	const report = new Editor(page.getByRole('tabpanel', { name: 'Startup Performance', exact: true }));
	await report.waitForEditorContents(text => text.includes('Workbench shell ready') && text.includes('Workbench restored'));
	await expect(report.input).toHaveAttribute('aria-readonly', 'true');

	const exportPath = testInfo.outputPath('startup-performance.txt');
	const nativeWindow = await application.browserWindow(page);
	await nativeWindow.evaluate((window, path) => {
		window.webContents.session.once('will-download', (_event: ElectronEvent, item: DownloadItem) => {
			if (item.getFilename() === 'startup-performance.txt') { item.setSavePath(path); }
		});
	}, exportPath);
	await quickaccess.runCommand('perfview.export');
	await expect.poll(() => readFile(exportPath, 'utf8').catch(() => '')).toContain('Workbench restored');
	const summary = await readFile(exportPath, 'utf8');
	expect(summary).toContain('Workbench shell ready');
	expect(summary).toMatch(/Contributions blocking restoration\n[\s\S]*workbench\.contrib\.perfview/u);
	expect(summary).not.toContain('Agents shell ready');

	await quickaccess.runCommand('perfview.reportIssue');
	const reporter = page.locator('.ash-issue-reporter');
	await expect(reporter.getByRole('combobox', { name: 'Issue type' })).toHaveValue('1');
	const option = reporter.getByRole('checkbox', { name: 'Include startup performance' });
	await expect(option).not.toBeChecked();
	await reporter.getByText('Preview the report that will be submitted', { exact: true }).click();
	const preview = reporter.locator('pre');
	await expect(preview).not.toContainText('Workbench shell ready');
	await option.focus();
	await option.press('Space');
	await expect(preview).toContainText(summary);
	await option.press('Space');
	await expect(preview).not.toContainText('Workbench shell ready');
});

test('Desktop Startup Performance uses the Agents window clock and Chinese localization', { tag: '@electron-app-server' }, async ({ workbench, target, restartWorkbench }) => {
	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const picker = workbench.page.getByRole('dialog', { name: 'Select Display Language' });
	await picker.getByRole('combobox').fill('简体中文');
	await picker.getByRole('combobox').press('Enter');
	const restarted = await restartWorkbench();
	const agents = await restarted.workbench.openAgentsWindow(target.kind);
	await expect.poll(() => agents.evaluate(() => performance.getEntriesByName('ash.sessions.restored').length)).toBe(1);
	const quickaccess = new QuickAccess(agents);
	await quickaccess.runCommand('perfview.show');
	const report = new Editor(agents.getByRole('tabpanel', { name: '启动性能', exact: true }));
	await report.waitForEditorContents(text => text.includes('Agents 窗口外壳已就绪') && text.includes('已恢复 Agents 窗口') && !text.includes('工作台外壳已就绪'));
	await quickaccess.runCommand('perfview.reportIssue');
	await expect(agents.getByRole('checkbox', { name: '附带启动性能数据' })).toBeVisible();

	const codeMode = agents.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true });
	await codeMode.click();
	await quickaccess.runCommand('perfview.show');
	await report.waitForEditorContents(text => text.includes('已恢复 Agents 窗口'));
	await expect(codeMode).toHaveAttribute('aria-pressed', 'true');
});
