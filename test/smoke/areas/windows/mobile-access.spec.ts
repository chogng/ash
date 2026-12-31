import { chromium, devices, type Page } from '@playwright/test';
import jsQRModule from 'jsqr';
import { execFileSync, spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createServer as createViteServer, type ProxyOptions } from 'vite';
import { APP_SERVER_METHODS as methods } from '../../../../.build/protocol/typescript/index.js';
import { developmentAshPackagePath } from '../../../../src/ash/platform/environment/node/developmentArtifacts.js';
import { launchElectron } from '../../../automation/playwrightElectron.js';
import { createSshFixture } from '../../../automation/ssh.js';
import { connectProfile } from '../sessions/sessionProfileFixture.js';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { expect, test } from '../../../automation/test.js';

test.use({ electronWindowMode: 'hidden' });

async function freePort(): Promise<number> {
	const listener = createServer().listen(0, '127.0.0.1');
	await once(listener, 'listening');
	const address = listener.address();
	if (!address || typeof address === 'string') throw new Error('Missing listener');
	await new Promise<void>(resolve => listener.close(() => resolve()));
	return address.port;
}

async function invitation(desktop: Page): Promise<URL> {
	const image = desktop.getByRole('img', { name: 'Scan this QR code to connect to Ash' });
	await expect(image).toBeVisible();
	const pixels = await image.evaluate(async (element: HTMLImageElement) => {
		await element.decode();
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = 384;
		const context = canvas.getContext('2d')!;
		context.drawImage(element, 0, 0, canvas.width, canvas.height);
		return Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data);
	});
	const decode = typeof jsQRModule === 'function' ? jsQRModule : jsQRModule.default;
	const result = decode(Uint8ClampedArray.from(pixels), 384, 384);
	if (!result) throw new Error('Could not decode the desktop invitation');
	return new URL(result.data);
}

for (const mode of ['code', 'chat'] as const) {
	test(`Phone connects to the running Agent Window and reopens a shared ${mode} thread`, { tag: ['@electron-app-server'] }, async ({ application, workbench, testWorkspace }) => {
		test.setTimeout(90_000);
		if (!('windows' in application)) throw new Error('Expected Electron');
		const desktop = await workbench.openAgentsWindow('electron', mode);
		const commands = new QuickAccess(desktop);
		const origin = 'http://127.0.0.1:' + await freePort();
		// macOS ships OpenSSL. Exercise the two native pickers with an isolated
		// certificate and a loopback-only HTTPS origin on this platform.
		const https = process.platform === 'darwin' ? {
			origin: origin.replace('http:', 'https:'),
			cert: join(testWorkspace.directory, 'phone.pem'), key: join(testWorkspace.directory, 'phone.key'),
		} : undefined;
		if (https) execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-keyout', https.key, '-out', https.cert], { stdio: 'ignore' });
		const browser = await chromium.launch();
		const consent = await application.evaluateHandle(({ dialog }, { origin, https }) => {
			const open = dialog.showOpenDialog;
			dialog.showOpenDialog = async (...args: unknown[]) => {
				const options = args.at(-1) as Electron.OpenDialogOptions;
				if (https && options.title === 'Choose the trusted certificate chain (PEM)') return { canceled: false, filePaths: [https.cert] };
				if (https && options.title === 'Choose the certificate’s private key (PEM)') return { canceled: false, filePaths: [https.key] };
				return Reflect.apply(open, dialog, args);
			};
			const original = dialog.showMessageBox;
			const previous = process.env.ASH_MOBILE_ORIGIN;
			const previousRelay = process.env.ASH_MOBILE_RELAY;
			delete process.env.ASH_MOBILE_RELAY;
			process.env.ASH_MOBILE_ORIGIN = origin;
			dialog.showMessageBox = async (...args: unknown[]) => {
				const options = args.at(-1) as Electron.MessageBoxOptions;
				if (options.message === 'Allow a phone to connect to this Ash profile?' && (options.detail?.includes(origin) || https && options.detail?.includes(https.origin))) {
					return { response: 1, checkboxChecked: false };
				}
				return Reflect.apply(original, dialog, args);
			};
			return () => {
				dialog.showOpenDialog = open;
				dialog.showMessageBox = original;
				if (previousRelay !== undefined) process.env.ASH_MOBILE_RELAY = previousRelay;
				if (previous === undefined) delete process.env.ASH_MOBILE_ORIGIN;
				else process.env.ASH_MOBILE_ORIGIN = previous;
			};
		}, { origin, https });
		try {
			const connect = async (secure?: string) => {
				await commands.runCommand('workbench.action.connectPhone');
				await commands.select(secure ? 'HTTPS on a trusted network' : 'USB or SSH');
				if (secure) {
					const address = desktop.getByPlaceholder('https://ash.example.test:5175');
					await address.fill(secure);
					await address.press('Enter');
				}
				const link = await invitation(desktop);
				expect(link.origin).toBe(secure ?? origin);
				const phone = await browser.newPage({ ...devices['Pixel 7'], ignoreHTTPSErrors: !!secure });
				await phone.goto(link.href);
				await expect(phone.locator('.ash-mobile-titlebar')).toBeVisible();
				expect(new URL(phone.url()).hash).toBe('');
				await expect(desktop.getByText('Phone paired.', { exact: false })).toBeVisible();
				return phone;
			};
			const phone = await connect();
			const title = 'Shared desktop conversation';
			const sessionId = await phone.evaluate(async ({ title, mode }) => {
				const api = globalThis.ashWebWorkbenchHost!.api.session;
				const { session } = await api.create({ commandId: crypto.randomUUID(), title, access: mode === 'chat' ? 'profile' : 'workspace', executionTarget: null, agent: { type: 'default' } });
				await api.createThread({ commandId: crypto.randomUUID(), sessionId: session.sessionId, title: 'Main' });
				return session.sessionId;
			}, { title, mode });
			const stop = desktop.getByRole('button', { name: 'Stop Access', exact: true });
			// Closing the dialog keeps the lease. It can be stopped by the same window later.
			await desktop.getByRole('button', { name: 'Done', exact: true }).click();
			await commands.runCommand('workbench.action.connectPhone');
			await expect(desktop.getByText('Phone paired.', { exact: false })).toBeVisible();
			await stop.click();
			await expect(phone.locator('.ash-mobile-connection')).toBeVisible();
			await expect.poll(() => fetch(origin).then(() => false, () => true)).toBe(true);
			await phone.close();
			const row = desktop.locator('.ash-sessions-list-item').filter({ hasText: title });
			await expect(row).toBeVisible();
			await row.click();
			const resumed = await connect(https?.origin);
			await expect(resumed.locator('.ash-mobile-session-title')).toContainText(title);
			await resumed.evaluate(async sessionId => {
				await globalThis.ashWebWorkbenchHost!.api.session.rename({ commandId: crypto.randomUUID(), sessionId, title: 'Updated on phone' });
			}, sessionId);
			await expect(desktop.locator('.ash-sessions-list-item').filter({ hasText: 'Updated on phone' })).toBeVisible();
			await desktop.getByRole('button', { name: 'Done', exact: true }).click();
			const window = await application.browserWindow(desktop);
			await window.evaluate(w => w.close());
			await expect(resumed.locator('.ash-mobile-connection')).toBeVisible();
			await expect.poll(() => resumed.request.get(https?.origin ?? origin).then(() => false, () => true)).toBe(true);
		} finally {
			await application.evaluate((_, restore) => restore(), consent);
			await consent.dispose();
			await browser.close();
		}
	});
}

async function phoneProxy(root: string, configure: ProxyOptions['configure'], reuseCertificate = false) {
	const cert = join(root, 'proxy.pem');
	const key = join(root, 'proxy.key');
	if (!reuseCertificate) execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
	const relayPort = await freePort();
	const port = await freePort();
	const origin = 'https://127.0.0.1:' + port;
	const proxy = await createViteServer({
		configFile: false, root: root, appType: 'custom', logLevel: 'silent',
		server: {
			host: '127.0.0.1', port, strictPort: true, hmr: false,
			https: { cert: await readFile(cert), key: await readFile(key) },
			proxy: {
				'/': {
					target: 'http://127.0.0.1:' + relayPort, ws: true, headers: { 'x-forwarded-proto': 'https' },
					configure,
				},
			},
		},
	});
	await proxy.listen();
	return { proxy, origin, cert, relayPort };
}

test('A public HTTPS proxy routes the phone to the selected desktop thread across an SSH interruption', { tag: ['@electron-app-server', '@darwin'] }, async ({ testWorkspace }) => {
	test.setTimeout(100_000);
	const packageRoot = developmentAshPackagePath(resolve(import.meta.dirname, '../../../..'));
	const ssh = await createSshFixture(join(packageRoot, 'bin/ash-app-server-daemon'));
	let proxy: Awaited<ReturnType<typeof createViteServer>> | undefined;
	let desktop: Awaited<ReturnType<typeof launchElectron>> | undefined;
	let seed: Awaited<ReturnType<typeof connectProfile>> | undefined;
	let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
	try {
		let wrongRoute = true;
		let checks = 0;
		// The public side is simulated on loopback, using real OpenSSH.
		const edge = await phoneProxy(ssh.root, proxy => proxy.on('proxyRes', (res, req) => {
			if (req.url !== '/ash/mobile-ready') return;
			checks++;
			if (wrongRoute) res.headers['x-ash-gateway'] = 'another-desktop';
		}));
		proxy = edge.proxy;
		const { origin, cert, relayPort } = edge;
		const relay = ssh.host + ':' + relayPort;
		const environment: NodeJS.ProcessEnv = { ...process.env, ASH_SSH_PATH: ssh.ssh, NODE_EXTRA_CA_CERTS: cert };
		delete environment.ASH_MOBILE_RELAY;
		delete environment.ASH_MOBILE_ORIGIN;
		desktop = await launchElectron({
			appServerMode: 'required', userDataDirectory: join(ssh.root, 'desktop'), workspaceDirectory: testWorkspace.directory,
			workspacePermissions: 'development', windowMode: 'hidden',
			environment,
		});
		const { application, driver: { workbench } } = desktop;
		const page = await workbench.openAgentsWindow('electron', 'code');
		seed = await connectProfile(application, undefined, testWorkspace.directory, workbench.page);
		const title = 'Existing desktop thread';
		const { session } = await seed.client.request(methods['session/create'], {
			commandId: randomUUID(), access: 'workspace', title, agent: { type: 'default' }, executionTarget: null,
		});
		await page.locator('.ash-sessions-list-item').filter({ hasText: title }).click();
		await application.evaluate(({ dialog }, { origin, relay }) => {
			const original = dialog.showMessageBox;
			dialog.showMessageBox = async (...args: unknown[]) => {
				const options = args.at(-1) as Electron.MessageBoxOptions;
				if (options.message === 'Allow a phone to connect to this Ash profile?') {
					if (!options.detail?.includes(origin) || !options.detail.includes(relay) || !options.detail.includes('proxy can read')) throw new Error('Missing relay warning');
					return { response: 1, checkboxChecked: false };
				}
				return Reflect.apply(original, dialog, args);
			};
		}, { origin, relay: ssh.host });
		const commands = new QuickAccess(page);
		const connect = async () => {
			await commands.runCommand('workbench.action.connectPhone');
			await commands.select('Remote tunnel');
			const alias = page.getByPlaceholder('ash-relay:5175');
			await alias.fill(relay);
			await alias.press('Enter');
			const url = page.getByPlaceholder('https://ash.example.com');
			await url.fill(origin);
			await url.press('Enter');
		};
		await connect();
		const failure = page.getByRole('dialog', { name: 'Error' });
		await expect(failure).toContainText('Could not verify the phone tunnel');
		await expect(page.locator('.ash-mobile-access img')).toHaveCount(0);
		expect(checks).toBe(1);
		await expect.poll(() => fetch('http://127.0.0.1:' + relayPort).then(() => false, () => true)).toBe(true);
		await page.keyboard.press('Escape');
		await expect(failure).toBeHidden();

		wrongRoute = false;
		await connect();
		const link = await invitation(page);
		expect(link.origin).toBe(origin);
		expect(link.search).toBe('');
		browser = await chromium.launch();
		const phone = await browser.newPage({ ...devices['Pixel 7'], ignoreHTTPSErrors: true });
		await phone.goto(link.href);
		await expect(phone.locator('.ash-mobile-session-title')).toContainText(title);
		await expect(page.getByText('Phone paired.', { exact: false })).toBeVisible();
		const before = ssh.connectionCount;
		const verified = checks;
		ssh.disconnect();
		await expect.poll(() => checks, { timeout: 20_000 }).toBeGreaterThan(verified);
		await expect.poll(() => ssh.connectionCount, { timeout: 20_000 }).toBeGreaterThan(before);
		await expect(page.getByText('Phone paired.', { exact: false })).toBeVisible();
		await expect.poll(() => phone.evaluate(() => globalThis.ashWebWorkbenchHost?.api.appServer.recovery?.status), { timeout: 20_000 }).toBe('idle');
		await phone.evaluate(async sessionId => {
			await globalThis.ashWebWorkbenchHost!.api.session.rename({ commandId: crypto.randomUUID(), sessionId, title: 'After tunnel recovery' });
		}, session.sessionId);
		await expect(page.locator('.ash-sessions-list-item').filter({ hasText: 'After tunnel recovery' })).toBeVisible();
		await page.getByRole('button', { name: 'Stop Access', exact: true }).click();
		await expect(phone.locator('.ash-mobile-connection')).toBeVisible();
		await expect.poll(() => fetch('http://127.0.0.1:' + relayPort).then(() => false, () => true)).toBe(true);
	} finally {
		try {
			await browser?.close();
			await seed?.close();
			await desktop?.close();
		} finally {
			try { await proxy?.close(); }
			finally { await ssh.close(); }
		}
	}
});

test('Hosted Ash Cloud pairs an existing desktop with no SSH configuration and restores the same tab', { tag: ['@electron-app-server', '@darwin'] }, async ({ testWorkspace }) => {
	const executable = process.env.ASH_TEST_CLOUD_BIN;
	test.skip(!executable, 'Requires a built ash-cloud binary');
	test.setTimeout(100_000);
	const root = testWorkspace.directory;
	const workspaceDirectory = join(root, 'workspace');
	await mkdir(workspaceDirectory);
	let disconnect: (() => void) | undefined;
	let registrations = 0;
	const observed: Buffer[] = [];
	const { proxy, cert, relayPort, origin } = await phoneProxy(root, undefined);
	const relay = await phoneProxy(root, proxy => {
		proxy.on('proxyReqWs', (_outgoing, request, socket) => {
			observed.push(Buffer.from(JSON.stringify(request.headers)));
			if (request.url === '/ash/mobile/host') {
				registrations++;
				disconnect = () => socket.destroy();
			}
		});
		// Both relay-to-device directions after TLS termination. Server frames
		// have no WebSocket masking. Keep the capture in memory only.
		proxy.on('open', socket => socket.on('data', (data: Buffer) => observed.push(data)));
	}, true);
	const web = spawn(executable!, ['mobile-web', '--port', String(relayPort), '--origin', origin, '--relay-origin', relay.origin, '--assets', resolve(import.meta.dirname, '../../../../.build/desktop/web/ash')], { stdio: 'ignore' });
	const cloud = spawn(executable!, ['mobile-relay', '--port', String(relay.relayPort), '--origin', relay.origin, '--client-origin', origin], { stdio: 'ignore' });
	let desktop: Awaited<ReturnType<typeof launchElectron>> | undefined;
	let seed: Awaited<ReturnType<typeof connectProfile>> | undefined;
	let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
	try {
		await Promise.all([once(web, 'spawn'), once(cloud, 'spawn')]);
		browser = await chromium.launch();
		const phone = await browser.newPage({ ...devices['Pixel 7'], ignoreHTTPSErrors: true });
		await expect.poll(async () => (await phone.request.get(origin + '/ash/mobile/')).status()).toBe(200);
		expect((await phone.request.get(relay.origin + '/ash/mobile/')).status()).toBe(404);
		expect((await phone.request.get(relay.origin + '/ash/mobile/config')).status()).toBe(404);
		expect((await phone.request.post(relay.origin + '/ash/session')).status()).toBe(404);
		const direct = 'http://127.0.0.1:' + relayPort + '/ash/mobile/';
		expect((await phone.request.get(direct, { headers: { Host: new URL(origin).host } })).status()).toBe(403);
		expect((await phone.request.get(direct, { headers: { 'X-Forwarded-Proto': 'https' } })).status()).toBe(403);
		for (const path of ['/admin', '/v1/pair', '/ash/workspace/list', '/browser/workbench/workbench.html', '/browser/sessions/sessions.html', '/build-metrics.json']) {
			expect((await phone.request.get(origin + path)).status()).toBe(404);
		}
		const environment: NodeJS.ProcessEnv = { ...process.env, NODE_EXTRA_CA_CERTS: cert, ASH_CLOUD_MOBILE_ORIGIN: origin, ASH_SSH_PATH: join(root, 'no-ssh') };
		delete environment.ASH_MOBILE_RELAY;
		delete environment.ASH_MOBILE_ORIGIN;
		desktop = await launchElectron({
			appServerMode: 'required', userDataDirectory: join(root, 'desktop'), workspaceDirectory, workspacePermissions: 'development', windowMode: 'hidden',
			environment,
		});
		const { application, driver: { workbench } } = desktop;
		const page = await workbench.openAgentsWindow('electron', 'code');
		seed = await connectProfile(application, undefined, workspaceDirectory, workbench.page);
		const title = 'Existing Ash Cloud conversation';
		const { session } = await seed.client.request(methods['session/create'], {
			commandId: randomUUID(), access: 'workspace', title, agent: { type: 'default' }, executionTarget: null,
		});
		await page.locator('.ash-sessions-list-item').filter({ hasText: title }).click();
		await application.evaluate(({ dialog }, origin) => {
			const original = dialog.showMessageBox;
			dialog.showMessageBox = async (...args: unknown[]) => {
				const options = args.at(-1) as Electron.MessageBoxOptions;
				if (options.message === 'Allow a phone to connect to this Ash profile?') {
					if (!options.detail?.includes(origin) || !options.detail.includes('Ash Cloud') || !options.detail.includes('end-to-end encrypted')) throw new Error('Missing Cloud disclosure');
					return { response: 1, checkboxChecked: false };
				}
				return Reflect.apply(original, dialog, args);
			};
		}, origin);
		const commands = new QuickAccess(page);
		await commands.runCommand('workbench.action.connectPhone');
		await commands.select('Ash Cloud');
		const link = await invitation(page);
		expect(link.origin).toBe(origin);
		expect(link.search).toBe('');
		const params = new URLSearchParams(link.hash.slice(1));
		const ticket = params.get('ash-mobile-v2')!;
		expect(params.has('ash-ticket')).toBe(false);
		expect(link.pathname).toBe('/ash/mobile/');
		// The relay sees only this routing digest. An arbitrary proof must
		// neither authenticate a socket nor consume the real invitation.
		const tryRoute = (invalidProof = false) => phone.evaluate(async ({ relay, ticket, invalidProof }) => {
			const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ticket));
			const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
			const socket = new WebSocket(relay.replace('https:', 'wss:') + '/ash/mobile/connect', 'ash-mobile-v2.claim.' + id);
			return new Promise<number>(resolve => {
				socket.onmessage = () => {
					if (invalidProof) { invalidProof = false; socket.send(new Uint8Array(146)); }
					else { socket.close(); resolve(0); }
				};
				socket.onclose = event => resolve(event.code);
			});
		}, { relay: relay.origin, ticket, invalidProof });
		await phone.goto(origin + '/ash/mobile/config');
		expect(await tryRoute(true)).toBe(4401);
		const recordTypes = new Set<string>();
		phone.on('websocket', socket => {
			if (!socket.url().endsWith('/ash/mobile/connect')) return;
			socket.on('framesent', ({ payload }) => recordTypes.add(typeof payload === 'string' ? 'text' : 'encrypted request'));
			socket.on('framereceived', ({ payload }) => recordTypes.add(typeof payload === 'string' ? 'text' : 'encrypted response'));
		});
		await phone.addInitScript(() => {
			if (location.hash.includes('ash-mobile-v2=')) sessionStorage.setItem('ash.storage.workspace.sessions.mobile', JSON.stringify({
				version: 1, entries: { previousDevice: { value: 'previous-draft', target: 0 } },
			}));
		});
		await phone.goto(link.href);
		await expect(phone.locator('.ash-mobile-session-title')).toContainText(title);
		await expect(page.getByText('Phone paired.', { exact: false })).toBeVisible();
		expect(new URL(phone.url()).hash).toBe('');
		expect(await phone.evaluate(() => sessionStorage.getItem('ash.storage.workspace.sessions.mobile'))).not.toContain('previous-draft');
		expect(await phone.evaluate(() => localStorage.getItem('ash.storage.workspace.sessions.mobile'))).toBeNull();
		expect(await tryRoute()).toBe(4401);
		const lock = phone.getByRole('button', { name: 'End-to-end encrypted' });
		await expect(lock).toBeVisible();
		await lock.click();
		await expect(phone.getByText('The relay can see connection times', { exact: false })).toBeVisible();
		await phone.reload();
		await expect(phone.locator('.ash-mobile-session-title')).toContainText(title);
		const count = registrations;
		disconnect!();
		await expect.poll(() => registrations, { timeout: 20_000 }).toBeGreaterThan(count);
		await expect(page.getByText('Phone paired.', { exact: false })).toBeVisible();
		await expect.poll(() => phone.evaluate(() => globalThis.ashWebWorkbenchHost?.api.appServer.recovery?.status), { timeout: 20_000 }).toBe('idle');
		expect(await tryRoute()).toBe(4401);
		await phone.evaluate(async sessionId => {
			await globalThis.ashWebWorkbenchHost!.api.session.rename({ commandId: crypto.randomUUID(), sessionId, title: 'Updated over Ash Cloud' });
		}, session.sessionId);
		await expect(page.locator('.ash-sessions-list-item').filter({ hasText: 'Updated over Ash Cloud' })).toBeVisible();
		await expect(lock).toBeVisible();
		const credential = await phone.evaluate(() => sessionStorage.getItem('ash.mobile.v2.session'));
		expect(credential?.length).toBe(64);
		expect([...recordTypes].sort()).toEqual(['encrypted request', 'encrypted response']);
		const wire = Buffer.concat(observed);
		expect(wire.length).toBeGreaterThan(4096);
		for (const value of [ticket, credential!, title, 'Updated over Ash Cloud', session.sessionId, workspaceDirectory, 'workspaceRoot', 'jsonrpc']) {
			expect(wire.includes(value), 'A private value crossed the relay in plaintext').toBe(false);
		}
		await page.getByRole('button', { name: 'Stop Access', exact: true }).click();
		await expect(phone.locator('.ash-mobile-connection')).toHaveText('Open a new link');
		await expect(lock).toBeHidden();
		expect(await phone.evaluate(() => sessionStorage.getItem('ash.mobile.v2.session') === null)).toBe(true);
	} finally {
		try {
			await browser?.close();
			await seed?.close();
			await desktop?.close();
		} finally {
			for (const process of [cloud, web]) {
				if (process.pid && process.exitCode === null && process.signalCode === null) {
					const closed = once(process, 'close');
					process.kill();
					await closed;
				}
			}
			await Promise.all([relay.proxy.close(), proxy.close()]);
		}
	}
});
