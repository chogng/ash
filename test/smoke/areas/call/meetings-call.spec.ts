import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { developmentAshPackagePath } from '../../../../build/desktop/runtimeStore.ts';
import { expectFloatingToolbarLayout } from '../../../automation/floatingToolbar.js';
import { launchElectron } from '../../../automation/playwrightElectron.js';
import { expect, test } from '../../../automation/test.js';

test.use({ openWorkspace: false, electronWindowMode: 'active' });

test('Meetings live call connects two Agent Windows with real display names, H.264 screen sharing, spotlight, and chat', { tag: ['@electron-app-server'] }, async ({ application, workbench, testWorkspace }, testInfo) => {
	test.skip(!process.env.ASH_TEST_LIVEKIT_SERVER, 'Requires the pinned LiveKit server executable.');
	test.setTimeout(180_000);
	const children: ChildProcess[] = [];
	let peer: Awaited<ReturnType<typeof launchElectron>> | undefined;
	const port = await tcpPort();
	const signal = await tcpPort();
	const socket = createSocket('udp4');
	socket.bind(0, '127.0.0.1');
	await once(socket, 'listening');
	const udp = socket.address().port;
	socket.close();
	const secret = randomBytes(32).toString('hex');
	const administrator = randomBytes(32).toString('hex');
	const url = `http://127.0.0.1:${port}`;
	const config = join(testWorkspace.directory, 'livekit.yaml');
	await writeFile(config, `port: ${signal}\nbind_addresses: [127.0.0.1]\nrtc:\n  udp_port: ${udp}\n  tcp_port: 0\n  node_ip: 127.0.0.1\n  use_external_ip: false\n  enable_loopback_candidate: true\n  ips:\n    includes: [127.0.0.1/32]\nkeys:\n  ash-test: ${secret}\nlogging:\n  level: error\n`, { mode: 0o600 });

	const start = (binary: string, args: string[], env: NodeJS.ProcessEnv, label: string) => {
		const child = spawn(binary, args, { env, stdio: 'pipe', windowsHide: true });
		children.push(child);
		let failure: Error | undefined;
		child.on('error', error => { failure = error; });
		child.stdout?.resume();
		child.stderr?.on('data', chunk => {
			console.error(`[${label}]`, chunk.toString().trim());
		});
		return () => {
			if (failure) throw failure;
			expect(child.exitCode).toBeNull();
			expect(child.signalCode).toBeNull();
		};
	};

	try {
		const mediaAlive = start(process.env.ASH_TEST_LIVEKIT_SERVER!, ['--config', config], process.env, 'livekit');
		await expect.poll(async () => {
			mediaAlive();
			try { return (await fetch(`http://127.0.0.1:${signal}`)).status; } catch { return 0; }
		}).toBe(200);

		const packageRoot = developmentAshPackagePath(resolve(import.meta.dirname, '../../../..'), 'host-provided-node');
		const origin = await workbench.page.evaluate(() => location.origin);
		const serverAlive = start(
			join(packageRoot, 'bin', process.platform === 'win32' ? 'ash-collab-server.exe' : 'ash-collab-server'),
			[`127.0.0.1:${port}`, join(testWorkspace.directory, 'channels.sqlite3')],
			{
				...process.env,
				ASH_COLLABORATION_BEARER_TOKEN: administrator,
				ASH_COLLABORATION_ALLOWED_ORIGIN: origin,
				ASH_LIVEKIT_SERVER_URL: `ws://127.0.0.1:${signal}`,
				ASH_LIVEKIT_API_URL: `http://127.0.0.1:${signal}`,
				ASH_LIVEKIT_API_KEY: 'ash-test',
				ASH_LIVEKIT_API_SECRET: secret,
			},
			'collab',
		);
		await expect.poll(async () => {
			serverAlive();
			try { return (await fetch(`${url}/v1/channels/read`)).status; } catch { return 0; }
		}).toBe(401);

		const ownerKey = randomBytes(32).toString('hex');
		const peerKey = randomBytes(32).toString('hex');
		const post = async (path: string, key: string, body: unknown): Promise<{ id: string; revision: number; }> => {
			const response = await fetch(`${url}/v1/channels/${path}`, {
				method: 'POST',
				headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
				body: JSON.stringify(body),
			});
			expect(response.status).toBe(200);
			return await response.json();
		};
		let space = await post('create', administrator, { name: 'Meetings live', memberName: 'Alice', credential: ownerKey });
		space = await post('edit', ownerKey, { spaceId: space.id, revision: space.revision, change: { type: 'create', name: 'engineering' } });
		await post('invite', ownerKey, { params: { spaceId: space.id, revision: space.revision, name: 'Bob', role: 'editor' }, credential: peerKey });

		peer = await launchElectron({ appServerMode: 'required', windowMode: 'active', userDataDirectory: join(testWorkspace.directory, 'peer') });

		const alice = await workbench.openAgentsWindow('electron');
		const bob = await peer.driver.workbench.openAgentsWindow('electron');
		if ('windows' in application) {
			const win = await application.browserWindow(alice);
			await win.evaluate(window => { window.restore(); window.show(); });
		}

		await connectAndJoinMeeting(alice, url, ownerKey, 'engineering');
		await connectAndJoinMeeting(bob, url, peerKey, 'engineering');

		const aliceStage = alice.locator('.ash-meeting-call-layout');
		const bobStage = bob.locator('.ash-meeting-call-layout');
		const aliceBar = alice.locator('.ash-meeting-workspace', { has: aliceStage }).locator('.ash-floating-toolbar');
		const bobBar = bob.locator('.ash-meeting-workspace', { has: bobStage }).locator('.ash-floating-toolbar');

		await alice.screenshot({ path: testInfo.outputPath('alice-joined.png') });
		await bob.screenshot({ path: testInfo.outputPath('bob-joined.png') });

		await expect(aliceStage).toContainText('In call · 1 participants', { timeout: 30_000 });
		await expect(bobStage).toContainText('In call · 1 participants', { timeout: 30_000 });
		await expectFloatingToolbarLayout(aliceBar);
		await expectFloatingToolbarLayout(bobBar);

		// Real display names propagate across LiveKit tokens and MediaEvent.
		await expect(aliceStage).toContainText('Bob');
		await expect(bobStage).toContainText('Alice');

		// Microphone starts muted by default.
		await expect(aliceStage).toContainText('Mic muted');
		await expect(bobStage).toContainText('Mic muted');

		// Share current Ash window over real H.264 / LiveKit.
		await alice.bringToFront();
		await aliceBar.getByRole('button', { name: 'Share', exact: true }).click();
		await alice.getByRole('option', { name: /This Ash window/ }).click();
		await alice.getByRole('option', { name: '60 FPS', exact: true }).click();

		await expect(aliceStage).toContainText('You are sharing your screen.', { timeout: 20_000 });
		const screenCard = bobStage.locator('.ash-meeting-call-screen');
		const canvas = screenCard.locator('canvas');
		await expect(canvas).toBeVisible({ timeout: 30_000 });
		await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => el.width), { timeout: 30_000 }).toBeGreaterThan(0);
		await expect(screenCard.locator('figcaption')).toContainText('Alice');

		// Bob toggles spotlight zoom on the live screen.
		await screenCard.getByRole('button', { name: 'Spotlight screen', exact: true }).click();
		await expect(bobStage.locator('.ash-meeting-call-screens')).toHaveClass(/spotlight/);
		await screenCard.getByRole('button', { name: 'Exit spotlight', exact: true }).click();
		await expect(bobStage.locator('.ash-meeting-call-screens')).not.toHaveClass(/spotlight/);

		await alice.screenshot({ path: testInfo.outputPath('alice-sharing.png') });
		await bob.screenshot({ path: testInfo.outputPath('bob-receiving.png') });

		// Stop sharing from the prominent stage banner.
		await alice.bringToFront();
		await aliceStage.locator('.ash-meeting-call-notice').getByRole('button', { name: 'Stop sharing', exact: true }).click();
		await expect(screenCard).toHaveCount(0, { timeout: 15_000 });

		// Real channel chat inside the call drawer.
		await aliceBar.getByRole('button', { name: 'Chat', exact: true }).click();
		await bobBar.getByRole('button', { name: 'Chat', exact: true }).click();
		const aliceInput = aliceStage.locator('.ash-meeting-call-drawer').getByRole('textbox', { name: 'Message', exact: true });
		await aliceInput.click();
		await aliceInput.fill('Hello Bob from Meetings');
		await aliceInput.press('Enter');
		await expect(bobStage.locator('.ash-meeting-call-drawer').getByRole('log')).toContainText('Hello Bob from Meetings', { timeout: 15_000 });

		// Transcript drawer renders MeetingWidget for channel calls.
		await aliceBar.getByRole('button', { name: 'Transcript', exact: true }).click();
		await expect(aliceStage.locator('.ash-meeting-call-drawer .ash-meeting')).toBeVisible();

		// Leave and end cleanly.
		await bobBar.getByRole('button', { name: 'Leave', exact: true }).click();
		await expect(bobStage).toContainText('Call ended', { timeout: 15_000 });
		await aliceBar.getByRole('button', { name: 'Leave', exact: true }).click();
		await expect(aliceStage).toContainText('Call ended', { timeout: 15_000 });
	} finally {
		try {
			await peer?.close();
		} finally {
			for (const child of children.reverse()) {
				if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
				const exited = once(child, 'exit');
				const force = setTimeout(() => child.kill('SIGKILL'), 5000);
				force.unref();
				child.kill();
				try { await exited; } finally { clearTimeout(force); }
			}
		}
	}
});

async function connectAndJoinMeeting(page: Page, url: string, credential: string, channelName: string): Promise<void> {
	await page.bringToFront();
	await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Meetings', exact: true }).click();
	const catalog = page.locator('.ash-meetings-view');
	await expect(catalog).toBeVisible();

	await catalog.locator('.ash-meetings-toolbar-actions').getByRole('button', { name: 'New Meeting', exact: true }).click();
	const toolbar = page.locator('.ash-meeting-workspace .ash-floating-toolbar');
	await toolbar.getByRole('button', { name: 'Invite', exact: true }).click();
	await page.getByRole('option', { name: /Create or join a Team Space…/ }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Join with Invitation', exact: true }).click();
	const invitation = page.getByRole('textbox', { name: 'Join with Invitation', exact: true });
	await invitation.fill(JSON.stringify({ serverUrl: url, credential }));
	await invitation.press('Enter');
	await expect(page.getByText(/Connected to Team Space/).first()).toBeVisible({ timeout: 15_000 });

	await toolbar.getByRole('button', { name: 'Invite', exact: true }).click();
	await page.getByRole('option', { name: new RegExp(`#${channelName}`) }).click();
}

async function tcpPort(): Promise<number> {
	const socket = createServer();
	await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
	const address = socket.address();
	if (!address || typeof address === 'string') throw new Error('Missing test service port');
	await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
	return address.port;
}
