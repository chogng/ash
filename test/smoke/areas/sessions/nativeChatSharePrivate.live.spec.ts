import type { ElectronApplication } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { URI } from '../../../../src/ash/base/common/uri.js';
import { parsePrivateShareLink } from '../../../../src/ash/platform/share/common/shareLink.js';
import { launchElectron } from '../../../automation/playwrightElectron.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { readUserSettings, writeUserSettings } from '../../../automation/settings.js';
import { expect, test } from '../../../automation/test.js';
import { seedNativeChatShare } from './nativeChatShareFixture.js';

const origin = process.env.ASH_PRIVATE_SHARE_TEST_ORIGIN;
const certificate = process.env.ASH_PRIVATE_SHARE_TEST_CERTIFICATE;
test.use({ electronWindowMode: 'active', electronUserSettings: { 'window.startupWindow': 'ide', 'workbench.locale': 'zh-CN' } });
test.skip(!origin, 'Set ASH_PRIVATE_SHARE_TEST_ORIGIN to a private Ash share service.');

async function trustTestCertificate(application: ElectronApplication, origin: string): Promise<void> {
	if (!certificate) return;
	const pem = (await readFile(certificate, 'utf8')).replace(/\s+/gu, '');
	await application.evaluate(({ BrowserWindow, session }, fixture) => {
		const sessions = new Set([session.defaultSession, ...BrowserWindow.getAllWindows().map(window => window.webContents.session)]);
		for (const current of sessions) current.setCertificateVerifyProc((request, callback) => {
			callback(request.hostname === fixture.host && request.certificate.data.replace(/\s+/gu, '') === fixture.pem ? 0 : -3);
		});
	}, { host: new URL(origin).hostname, pem });
}

test('Ash opens a private share link as a read-only snapshot in a second desktop profile', { tag: ['@electron-app-server'] }, async ({ application, workbench, testWorkspace, request }, testInfo) => {
	test.setTimeout(100_000);
	const sender = application as ElectronApplication;
	const chat = await seedNativeChatShare(application, workbench, testWorkspace.directory);
	const settings = await readUserSettings(workbench.page);
	const server = new URL(origin!);
	server.port = String(Number(server.port || 443) - 1);
	await writeUserSettings(workbench.page, JSON.stringify({ ...JSON.parse(settings.content), 'ashCloud.serverUrl': server.origin, 'ashCloud.privateChat': true }), settings.revision);
	const senderPage = await workbench.openAgentsWindow('electron');
	await trustTestCertificate(sender, origin!);
	await senderPage.locator(`[data-item="ash:${chat.sessionId}"] .ash-sessions-list-item`).click();
	await expect(senderPage.locator('.ash-native-chat-widget .ash-chat')).toHaveAttribute('data-thread-id', chat.threadId);
	await senderPage.getByRole('toolbar', { name: '会话操作', exact: true }).getByRole('button', { name: '分享', exact: true }).press('Enter');
	const preview = senderPage.getByRole('dialog', { name: '分享', exact: true });
	await expect(preview).toContainText('可访问内网服务且持有链接的人');
	await expect(preview.locator('.ash-share-preview-text')).toContainText(chat.reply);
	await preview.getByRole('button', { name: '创建并复制链接', exact: true }).click();
	const result = preview;
	await expect(result).toContainText('ash://share/');
	await expect(result.getByRole('button', { name: '复制链接', exact: true })).toBeEnabled();
	await expect(result.getByRole('button', { name: /打开链接|系统分享|更新分享内容/u })).toHaveCount(0);
	const url = await sender.evaluate(({ clipboard }) => clipboard.readText());
	const link = parsePrivateShareLink(URI.parse(url));
	expect(link?.origin).toBe(origin);
	const requestOptions = { ignoreHTTPSErrors: !!certificate };
	expect((await request.get(`${origin}/s/${link!.id}`, requestOptions)).status()).toBe(404);
	expect((await request.get(`${origin}/v1/read/${link!.id}`, requestOptions)).status()).toBe(401);
	await senderPage.keyboard.press('Escape');

	const receiverData = testInfo.outputPath('recipient-profile');
	await mkdir(join(receiverData, 'profile'), { recursive: true });
	await writeFile(join(receiverData, 'profile', 'settings.json'), JSON.stringify({ 'window.startupWindow': 'ide', 'workbench.locale': 'zh-CN' }));
	const receiver = await launchElectron({ appServerMode: 'disabled', userDataDirectory: receiverData });
	try {
		await trustTestCertificate(receiver.application, origin!);
		const page = receiver.driver.workbench.page;
		const openShare = () => receiver.application.evaluate(({ app }, value) => {
			app.emit('open-url', { preventDefault() { } }, value);
		}, url);
		await openShare();
		const label = `分享的聊天：${chat.title}（只读）`;
		const doc = page.getByRole('tabpanel', { name: label, exact: true });
		await expect(doc.locator('.view-lines')).toContainText(chat.request);
		await expect(doc.locator('.view-lines')).toContainText(chat.reply);
		await expect(doc).not.toContainText(chat.privateContext);
		await expect(doc.locator('.stanza-editor-input:visible')).toHaveAttribute('aria-readonly', 'true');
		await page.screenshot({ path: testInfo.outputPath('private-share-recipient.png') });
		await receiver.driver.workbench.quickaccess.runCommand('workbench.action.closeActiveEditor');
		await expect(doc).toHaveCount(0);

		await senderPage.bringToFront();
		await new QuickAccess(senderPage).runCommand('sessions.manageNativeShareLinks');
		await senderPage.getByRole('option', { name: new RegExp(chat.title, 'u') }).click();
		await senderPage.getByRole('dialog').getByRole('button', { name: '撤销链接', exact: true }).click();
		await expect.poll(async () => (await request.get(`${origin}/v1/read/${link!.id}`, {
			...requestOptions, headers: { Authorization: `Bearer ${link!.reader}` },
		})).status()).toBe(404);
		await openShare();
		await expect(page.getByRole('article').getByText('此 Ash 分享不可用。请检查网络连接和链接是否仍然有效。', { exact: true })).toBeVisible();
		await expect(doc).toHaveCount(0);
	} finally {
		await receiver.close();
	}
});
