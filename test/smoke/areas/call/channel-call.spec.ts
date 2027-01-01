import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { developmentAshPackagePath } from '../../../../build/desktop/runtimeStore.ts';
import { readEditorScrollPosition } from '../../../automation/editor.js';
import { Editors } from '../../../automation/editors.js';
import { launchElectron } from '../../../automation/playwrightElectron.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { expect, test } from '../../../automation/test.js';

const texture = process.env.ASH_TEST_CALL_RENDERER === 'texture';
const interactive = process.env.ASH_TEST_CALL_RENDERER === 'interaction';
const ownWindow = texture || interactive || process.env.ASH_TEST_CALL_RENDERER === '1';
const screenWindow = ownWindow ? 'This Ash window' : process.env.ASH_TEST_CALL_SCREEN_WINDOW;
test.use({ openWorkspace: false, electronArgs: texture ? ['--ash-offscreen-workbench'] : [], electronWindowMode: screenWindow ? 'active' : undefined });

test('Channel calls connect two Desktop profiles and apply live membership changes', { tag: ['@electron-app-server'] }, async ({ application, workbench, testWorkspace }, testInfo) => {
	test.skip(!process.env.ASH_TEST_LIVEKIT_SERVER, 'Requires the pinned LiveKit server executable and physical audio devices.');
	test.setTimeout(180_000);
	const children: ChildProcess[] = [];
	let peer: Awaited<ReturnType<typeof launchElectron>> | undefined;
	const port = await tcpPort();
	const signal = await tcpPort();
	const socket = createSocket('udp4');
	socket.bind(0, '127.0.0.1'); await once(socket, 'listening');
	const udp = socket.address().port; socket.close();
	const secret = randomBytes(32).toString('hex');
	const administrator = randomBytes(32).toString('hex');
	const url = `http://127.0.0.1:${port}`;
	const config = join(testWorkspace.directory, 'livekit.yaml');
	await writeFile(config, `port: ${signal}\nbind_addresses: [127.0.0.1]\nrtc:\n  udp_port: ${udp}\n  tcp_port: 0\n  node_ip: 127.0.0.1\n  use_external_ip: false\n  enable_loopback_candidate: true\n  ips:\n    includes: [127.0.0.1/32]\nkeys:\n  ash-test: ${secret}\nlogging:\n  level: error\n`, { mode: 0o600 });
	const start = (binary: string, args: string[], env: NodeJS.ProcessEnv) => {
		const child = spawn(binary, args, { env, stdio: 'pipe', windowsHide: true });
		children.push(child);
		let failure: Error | undefined;
		child.on('error', error => { failure = error; });
		child.stdout?.resume(); child.stderr?.resume();
		return () => { if (failure) throw failure; expect(child.exitCode).toBeNull(); expect(child.signalCode).toBeNull(); };
	};
	try {
		const mediaAlive = start(process.env.ASH_TEST_LIVEKIT_SERVER!, ['--config', config], process.env);
		await expect.poll(async () => { mediaAlive(); try { return (await fetch(`http://127.0.0.1:${signal}`)).status; } catch { return 0; } }).toBe(200);
		const packageRoot = developmentAshPackagePath(resolve(import.meta.dirname, '../../../..'), 'host-provided-node');
		const serverAlive = start(join(packageRoot, 'bin', process.platform === 'win32' ? 'ash-collab-server.exe' : 'ash-collab-server'), [`127.0.0.1:${port}`, join(testWorkspace.directory, 'channels.sqlite3')], {
			...process.env, ASH_COLLABORATION_BEARER_TOKEN: administrator,
			ASH_COLLABORATION_ALLOWED_ORIGIN: await workbench.page.evaluate(() => location.origin),
			ASH_LIVEKIT_SERVER_URL: `ws://127.0.0.1:${signal}`, ASH_LIVEKIT_API_URL: `http://127.0.0.1:${signal}`,
			ASH_LIVEKIT_API_KEY: 'ash-test', ASH_LIVEKIT_API_SECRET: secret,
		});
		await expect.poll(async () => { serverAlive(); try { return (await fetch(`${url}/v1/channels/read`)).status; } catch { return 0; } }).toBe(401);
		const ownerKey = randomBytes(32).toString('hex');
		const peerKey = randomBytes(32).toString('hex');
		const request = async (path: string, key: string, body: unknown): Promise<{ id: string; revision: number; }> => {
			const response = await fetch(`${url}/v1/channels/${path}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
			expect(response.status).toBe(200);
			return await response.json();
		};
		let space = await request('create', administrator, { name: 'LiveKit collaboration', memberName: 'Alice', credential: ownerKey });
		space = await request('edit', ownerKey, { spaceId: space.id, revision: space.revision, change: { type: 'create', name: 'engineering' } });
		await request('invite', ownerKey, { params: { spaceId: space.id, revision: space.revision, name: 'Bob', role: 'editor' }, credential: peerKey });
		peer = await launchElectron({ appServerMode: 'required', windowMode: screenWindow ? 'active' : undefined, userDataDirectory: join(testWorkspace.directory, 'peer') });
		const alice = workbench.page;
		const bob = peer.driver.workbench.page;
		await peer.application.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
		const counts = observeScreenChannels(alice, bob);
		await joinChannel(alice, url, ownerKey);
		await expect(alice.locator('.ash-call').getByRole('status')).toHaveText('Connected · Microphone off', { timeout: 30_000 });
		await joinChannel(bob, url, peerKey);
		const ownerCall = alice.locator('.ash-call');
		const peerCall = bob.locator('.ash-call');
		for (const call of [ownerCall, peerCall]) {
			await expect(call.getByRole('status')).toHaveText('Connected · Microphone off', { timeout: 30_000 });
			await expect(call.getByRole('button', { name: 'Invite speaker', exact: true })).toBeHidden();
		}
		// The participant list contains remote peers. The local microphone is shown in the status.
		for (const call of [ownerCall, peerCall]) {
			await expect(call.getByRole('list', { name: 'People in this call' }).getByRole('listitem')).toHaveCount(1);
		}
		if (screenWindow) {
			let exercise: (() => Promise<void>) | undefined;
			if (ownWindow) {
				if (!('windows' in application)) { throw new Error('Electron required'); }
				const win = await application.browserWindow(alice);
				expect(await win.evaluate(window => window.webContents.isOffscreen())).toBe(texture);
				const scale = await alice.evaluate(() => devicePixelRatio);
				const resize = async (width: number, height: number) => {
					await win.evaluate((window, size) => window.setContentSize(size.w, size.h), { w: Math.round(width / scale), h: Math.round(height / scale) });
					await expect.poll(() => alice.evaluate(() => innerWidth)).toBe(Math.round(width / scale));
				};
				await resize(1920, 1080);
				await observeEncoder(alice, !interactive);
				if (interactive) {
					exercise = async () => {
						await exerciseWorkbench(alice, bob, () => resize(1640, 1280), counts);
						await resize(1920, 1080);
					};
				}
			}
			await measureScreenShare(alice, bob, screenWindow, counts, exercise);
			if (interactive) {
				await expect(alice.locator('body > #app')).toHaveCount(1);
				const editor = workbench.editors.groupAt(0).editor;
				await editor.element.click();
				await editor.waitForTypeInEditor('restored');
				await command(alice, 'ash.call.open');
				await selectScreen(alice, screenWindow, 60);
				await ownerCall.getByRole('button', { name: 'Start sharing', exact: true }).click();
				await expect(bob.locator('.call-screen canvas')).toHaveJSProperty('width', 1920, { timeout: 15_000 });
				// Simulate a lost canvas without crashing the machine's GPU process.
				await alice.locator('body > canvas[content=drawable]').dispatchEvent('contextlost');
				await expect(alice.locator('body > #app')).toHaveCount(1);
				await expect(bob.locator('.call-screen canvas')).toHaveCount(0);
				await expect(ownerCall.getByRole('button', { name: 'Share screen', exact: true })).toBeVisible();
			}
			await ownerCall.getByRole('button', { name: 'End for everyone', exact: true }).click();
			await expect(ownerCall.getByRole('status')).toHaveText('Call ended · Microphone off');
			return;
		}
		for (const [speaker, receiver] of [[peerCall, ownerCall], [ownerCall, peerCall]] as const) {
			await speaker.getByRole('button', { name: 'Unmute microphone', exact: true }).click();
			if (process.env.ASH_TEST_CALL_ALLOW_NO_MICROPHONE === '1') {
				await expect(speaker.getByRole('status')).toContainText(/Connected · Microphone on|microphone unavailable/);
				if ((await speaker.getByRole('status').textContent())?.includes('microphone unavailable')) {
					testInfo.annotations.push({ type: 'device-limitation', description: 'No microphone input device: physical capture was not validated; real transport is covered by the Rust channels test.' });
					// A rejected unmute must preserve playback and all other call controls.
					await speaker.getByRole('button', { name: 'Stop listening', exact: true }).click();
					await expect(speaker.getByRole('status')).toHaveText('Connected · Microphone off');
					await speaker.getByRole('button', { name: 'Resume listening', exact: true }).click();
					continue;
				}
			}
			await expect(speaker.getByRole('status')).toHaveText('Connected · Microphone on');
			await expect(receiver.getByRole('listitem').filter({ hasText: /^(?:Alice|Bob|Participant \d+)$/ })).toHaveCount(1);
			await speaker.getByRole('button', { name: 'Mute microphone', exact: true }).click();
			await expect(receiver.getByRole('listitem').filter({ hasText: /microphone off/ })).toHaveCount(1);
		}
		await peerCall.getByRole('button', { name: 'Stop listening', exact: true }).click();
		await peerCall.getByRole('button', { name: 'Resume listening', exact: true }).click();
		await alice.screenshot({ path: testInfo.outputPath('owner-connected.png') });
		await bob.screenshot({ path: testInfo.outputPath('peer-connected.png') });

		await command(alice, 'ash.collaboration.open');
		await alice.getByRole('button', { name: 'Members and Permissions', exact: true }).click();
		await alice.getByRole('option', { name: /^Bob/ }).click();
		await alice.getByRole('dialog').getByRole('button', { name: 'Change Role', exact: true }).click();
		await alice.getByRole('option', { name: 'Viewer', exact: true }).click();
		await expect(peerCall.getByRole('button', { name: 'Unmute microphone', exact: true })).toBeDisabled({ timeout: 30_000 });
		await expect(peerCall.getByRole('status')).toHaveText('Connected · Microphone off', { timeout: 30_000 });
		await command(alice, 'ash.call.open');
		await expect(ownerCall.getByRole('status')).toHaveText('Connected · Microphone off', { timeout: 30_000 });
		await expect(ownerCall.getByRole('button', { name: 'Unmute microphone', exact: true })).toBeEnabled();
		await bob.screenshot({ path: testInfo.outputPath('peer-viewer.png') });

		await command(alice, 'ash.collaboration.open');
		await alice.getByRole('button', { name: 'Members and Permissions', exact: true }).click();
		await alice.getByRole('option', { name: /^Bob/ }).click();
		await alice.getByRole('dialog').getByRole('button', { name: 'Remove Member', exact: true }).click();
		await alice.getByRole('dialog').filter({ hasText: 'Revoke access for Bob?' }).getByRole('button', { name: 'Remove Member', exact: true }).click();
		await expect(peerCall.getByRole('status')).toContainText('call access denied', { timeout: 30_000 });
		await expect(peerCall.getByRole('list', { name: 'People in this call' })).toBeHidden();
		await bob.screenshot({ path: testInfo.outputPath('peer-revoked.png') });
		await command(alice, 'ash.call.open');
		await expect(ownerCall.getByRole('status')).toHaveText('Connected · Microphone off', { timeout: 30_000 });
		await ownerCall.getByRole('button', { name: 'End for everyone', exact: true }).click();
		await expect(ownerCall.getByRole('status')).toHaveText('Call ended · Microphone off');
	} finally {
		try {
			if (peer) {
				await peer.application.context().tracing.stop({ path: testInfo.outputPath('peer-trace.zip') }).catch(() => undefined);
				await peer.close();
			}
		} finally {
			for (const child of children.reverse()) {
				if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
				const exited = once(child, 'exit');
				const force = setTimeout(() => child.kill('SIGKILL'), 5000); force.unref(); child.kill();
				try { await exited; } finally { clearTimeout(force); }
			}
		}
	}
});

// Inspect encoder inputs on the isolated sender. Only the throughput test
// draws a frame counter. The interaction test shares the unmodified editor.
async function observeEncoder(page: Page, animate: boolean): Promise<void> {
	await page.evaluate(animate => {
		const metrics = { start: 0, frames: 0, input: 0 };
		Object.assign(window, { ashCaptureMetrics: metrics });
		const encode = VideoEncoder.prototype.encode;
		VideoEncoder.prototype.encode = function (frame, options) {
			if (!metrics.start) { metrics.start = performance.now(); metrics.frames = 0; }
			metrics.input++;
			const formats = document.documentElement.dataset;
			formats.ashTestFrameFormat ??= String(frame.format);
			if (formats.ashTestFrameFormat !== String(frame.format)) { formats.ashTestFrameFormat = 'mixed'; }
			encode.call(this, frame, options);
		};
		if (!animate) { return; }
		const marker = document.createElement('canvas');
		marker.width = 384;
		marker.height = 32;
		marker.style.cssText = 'position:fixed;top:0;left:0;z-index:2147483647;pointer-events:none;width:20vw;height:3vh;';
		document.getElementById('app')!.append(marker);
		const context = marker.getContext('2d')!;
		let id = 0;
		const draw = () => {
			metrics.frames++;
			const code = 0xa50000 | (++id & 0xffff);
			for (let bit = 0; bit < 24; bit++) {
				context.fillStyle = code & (1 << bit) ? '#fff' : '#000';
				context.fillRect(bit * 16, 0, 16, 32);
			}
			requestAnimationFrame(draw);
		};
		draw();
	}, animate);
}

function observeScreenChannels(alice: Page, bob: Page) {
	const counts = { binaryFrames: 0, uploads: 0, gaps: 0 };
	const sequences = new Map<string, number>();
	bob.on('websocket', socket => {
		if (/^ws:\/\/127\.0\.0\.1:\d+\/screen$/.test(socket.url())) {
			socket.on('framereceived', ({ payload }) => {
				if (Buffer.isBuffer(payload) && payload[0] === 1 && payload[1] !== 0) {
					counts.binaryFrames++;
					const track = payload.toString('utf8', 12, 12 + payload.readUInt16BE(8));
					const previous = sequences.get(track);
					const sequence = payload.readUInt32BE(4);
					if (previous !== undefined && sequence !== (previous + 1 >>> 0)) {
						counts.gaps++;
						if (counts.gaps < 5) { console.log('Sequence discontinuity', previous, sequence); }
					}
					sequences.set(track, sequence);
				}
			});
		}
	});
	alice.on('websocket', socket => {
		if (/^ws:\/\/127\.0\.0\.1:\d+\/screen$/.test(socket.url())) {
			socket.on('framesent', ({ payload }) => {
				if (Buffer.isBuffer(payload) && payload[0] === 2) { counts.uploads++; }
			});
		}
	});
	return counts;
}

// Compare the real, composited sender window with decoded video. Weight changed
// pixels separately so an unchanged toolbar cannot mask a frozen editor.
async function exerciseWorkbench(alice: Page, bob: Page, resize: () => Promise<void>, counts: ReturnType<typeof observeScreenChannels>): Promise<void> {
	await alice.bringToFront();
	const video = bob.locator('.call-screen canvas');
	const editor = new Editors(alice).groupAt(0).editor;
	let previous: Uint8Array<ArrayBuffer> | undefined;
	const check = async (step: string) => {
		const screenshot = new Uint8Array(await alice.screenshot());
		await expect.poll(async () => {
			const result = await video.evaluate(async (canvas: HTMLCanvasElement, { screenshot, previous }) => {
				const sample = document.createElement('canvas');
				sample.width = 480;
				sample.height = 270;
				const ctx = sample.getContext('2d', { willReadFrequently: true, alpha: false })!;
				const read = (source: HTMLCanvasElement | ImageBitmap) => {
					const scale = Math.min(sample.width / source.width, sample.height / source.height);
					const w = source.width * scale, h = source.height * scale;
					ctx.clearRect(0, 0, sample.width, sample.height);
					ctx.drawImage(source, (sample.width - w) / 2, (sample.height - h) / 2, w, h);
					return ctx.getImageData(0, 0, sample.width, sample.height).data;
				};
				const decode = async (data: Uint8Array<ArrayBuffer>) => {
					const image = await createImageBitmap(new Blob([data], { type: 'image/png' }));
					try { return read(image); } finally { image.close(); }
				};
				const now = await decode(screenshot);
				const before = previous && await decode(previous);
				const received = read(canvas);
				let changed = 0, difference = 0, error = 0;
				for (let i = 0; i < now.length; i++) {
					if (i % 4 === 3) { continue; }
					const delta = Math.abs(received[i] - now[i]);
					error += delta;
					if (before && Math.abs(now[i] - before[i]) > 25) { changed++; difference += delta; }
				}
				return { changed, mae: error / (sample.width * sample.height * 3), changedMae: difference / Math.max(1, changed) };
			}, { screenshot, previous });
			console.log('Screen comparison', step, result);
			return (!previous || result.changed > 100) && result.mae < 6 && result.changedMae < 20;
		}, { message: 'Remote workbench matches ' + step, timeout: 4000 }).toBe(true);
		previous = screenshot;
	};
	await check('call');
	await command(alice, 'workbench.action.files.newUntitledFile');
	await editor.waitForEditorFocus();
	const code = Array.from({ length: 100 }, (_, index) => [
		`function formatPrice${index}(amount) {`,
		`    const rate = ${index + 1} / 100;`,
		'    return (amount * rate).toFixed(2);',
		'}',
	].join('\n')).join('\n');
	await alice.keyboard.insertText(code);
	await editor.waitForEditorContents(text => text.includes('formatPrice99'));
	await check('paste');
	await editor.element.hover();
	const before = (await readEditorScrollPosition(editor.element)).top;
	const start = performance.now();
	const baseline = counts.binaryFrames;
	for (let i = 0; i < 90; i++) { await alice.mouse.wheel(0, -43); }
	await expect.poll(async () => (await readEditorScrollPosition(editor.element)).top).toBeLessThan(before - 1000);
	console.log('Scroll delivery', { frames: counts.binaryFrames - baseline, ms: performance.now() - start });
	await alice.waitForTimeout(300);
	await check('wheel');
	// Keep a native-resolution receiver frame in the smoke report so fine
	// text and compression artifacts can also be checked at 1:1 scale.
	const decoded = await video.evaluate(async (canvas: HTMLCanvasElement) => {
		const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
		if (!png) { throw new Error('Failed to read decoded editor'); }
		return new Uint8Array(await png.arrayBuffer());
	});
	await writeFile(test.info().outputPath('received-editor.png'), decoded);
	await resize();
	await alice.waitForTimeout(300);
	await check('resize');
	const picker = new QuickAccess(alice);
	await picker.open('>workbench');
	await check('command palette');
	await picker.close();
	await check('dismiss palette');
	const idle = counts.binaryFrames;
	await alice.waitForTimeout(5500);
	expect(counts.binaryFrames).toBeGreaterThan(idle);
	await editor.element.click();
	await alice.keyboard.press('Enter');
	await alice.keyboard.type('// resumed after idle', { delay: 45 });
	await editor.waitForEditorContents(text => text.includes('resumed after idle'));
	await check('resume');
	console.log('Interactive call', counts);
	expect(counts.gaps).toBe(0);
	await command(alice, 'ash.call.open');
}

async function selectScreen(alice: Page, title: string, fps: number): Promise<void> {
	const owner = alice.locator('.ash-call');
	await alice.bringToFront();
	await owner.getByRole('button', { name: 'Share screen', exact: true }).click();
	const picker = owner.getByRole('combobox', { name: 'Display or window to share' });
	await expect(picker).toBeVisible();
	const match = picker.locator('option').filter({ hasText: title });
	await expect(match).toHaveCount(1);
	await expect(match).toHaveText('Window: ' + title + ' (1920 × 1080)');
	await picker.selectOption(await match.getAttribute('value') as string);
	await owner.getByRole('combobox', { name: 'Maximum frame rate' }).selectOption(String(fps));
}

async function measureScreenShare(alice: Page, bob: Page, title: string, counts: ReturnType<typeof observeScreenChannels>, exercise?: () => Promise<void>): Promise<void> {
	const fps = Number(process.env.ASH_TEST_SCREEN_FPS ?? 60);
	const media = await bob.context().newCDPSession(bob);
	const properties = new Map<string, string>();
	media.on('Media.playerPropertiesChanged', event => {
		for (const property of event.properties) {
			if (/decoder|platform|hardware/i.test(property.name)) { properties.set(property.name, property.value); }
		}
	});
	await media.send('Media.enable');
	const owner = alice.locator('.ash-call');
	await selectScreen(alice, title, fps);
	const trace = ownWindow ? await alice.context().newCDPSession(alice) : undefined;
	const events = new Map<string, number>();
	trace?.on('Tracing.dataCollected', ({ value }) => {
		for (const event of value) {
			if (/::(PrepareGpuFrame|PrepareCpuFrame|BitstreamBufferReady)$/.test(event.name)) { events.set(event.name, (events.get(event.name) ?? 0) + 1); }
		}
	});
	await trace?.send('Tracing.start', { categories: 'media', transferMode: 'ReportEvents' });
	await owner.getByRole('button', { name: 'Start sharing', exact: true }).click();
	await bob.bringToFront();
	const canvas = bob.locator('.call-screen canvas');
	try {
		await expect(canvas).toHaveJSProperty('width', 1920, { timeout: 15_000 });
		await expect(canvas).toHaveJSProperty('height', 1080);
		await expect(canvas).toBeVisible();
		await expect(bob.locator('.call-screen img')).toBeHidden();
		// Trace the entire interactive run, including scaling after resize.
		await exercise?.();
		// Stop the trace before timing. Media tracing can perturb the sender.
		if (trace) {
			const finished = new Promise<void>(resolve => trace.once('Tracing.tracingComplete', () => resolve()));
			await trace.send('Tracing.end');
			await finished;
			const format = await alice.evaluate(() => document.documentElement.dataset.ashTestFrameFormat);
			const gpu = events.get('VideoEncodeAcceleratorAdapter::PrepareGpuFrame') ?? 0;
			const cpu = events.get('VideoEncodeAcceleratorAdapter::PrepareCpuFrame') ?? 0;
			const encoded = events.get('MojoVideoEncodeAcceleratorService::BitstreamBufferReady') ?? 0;
			console.log(exercise ? 'Interactive sender' : 'Sender warmup', { offscreen: texture, format, gpu, cpu, encoded });
			expect(encoded).toBeGreaterThan(0);
			expect(['BGRA', 'RGBA', 'BGRX', 'RGBX']).toContain(format);
			expect(gpu).toBeGreaterThan(0);
			expect(cpu).toBe(0);
		}
		if (exercise) {
			console.log('Interactive decoder', Object.fromEntries(properties));
			expect(properties.get('kIsPlatformVideoDecoder')).toBe('true');
			return;
		}
		const result = await canvas.evaluate(async (element: HTMLCanvasElement, checkMarkers) => {
			const strip = document.createElement('canvas');
			strip.width = 384;
			strip.height = 1;
			const probe = strip.getContext('2d', { willReadFrequently: true })!;
			const ids = new Set<number>();
			let verify = false;
			const context = element.getContext('2d')!;
			const original = context.drawImage;
			let drawn = 0;
			let refreshes = 0;
			let presentedDraws = 0;
			let last = 0;
			const refresh = () => {
				if (drawn !== last) { presentedDraws++; }
				last = drawn;
				refreshes++;
				animation = requestAnimationFrame(refresh);
			};
			let animation = requestAnimationFrame(refresh);
			// Observe actual decoder outputs without copying or reading back GPU surfaces.
			context.drawImage = new Proxy(original, {
				apply(target, receiver, args) {
					const result = Reflect.apply(target, receiver, args);
					if (args[0] instanceof VideoFrame) {
						drawn++;
						if (verify) {
							probe.drawImage(args[0], 0, 16, 384, 1, 0, 0, 384, 1);
							const row = probe.getImageData(0, 0, 384, 1).data;
							let code = 0;
							for (let bit = 0; bit < 24; bit++) {
								if (row[4 * (bit * 16 + 8)] > 127) { code |= 1 << bit; }
							}
							if ((code >>> 16) === 0xa5) { ids.add(code & 0xffff); }
						}
					}
					return result;
				},
			});
			const video = document.createElement('video');
			const stream = element.captureStream();
			video.muted = true;
			video.srcObject = stream;
			let presented = 0;
			const record: VideoFrameRequestCallback = (_, metadata) => {
				presented = metadata.presentedFrames;
				callback = video.requestVideoFrameCallback(record);
			};
			let callback = video.requestVideoFrameCallback(record);
			try {
				await video.play();
				await new Promise(resolve => setTimeout(resolve, 1000));
				const start = performance.now();
				verify = checkMarkers;
				const baseline = drawn;
				const initialRefreshes = refreshes;
				const initialDraws = presentedDraws;
				const first = presented;
				await new Promise(resolve => setTimeout(resolve, 8000));
				const seconds = (performance.now() - start) / 1000;
				return {
					width: video.videoWidth, height: video.videoHeight,
					drawnFPS: (drawn - baseline) / seconds,
					uniqueFPS: ids.size / seconds,
					refreshHz: (refreshes - initialRefreshes) / seconds,
					updatedFPS: (presentedDraws - initialDraws) / seconds,
					presentedFPS: (presented - first) / seconds,
				};
			} finally {
				cancelAnimationFrame(animation);
				video.cancelVideoFrameCallback(callback);
				context.drawImage = original;
				stream.getTracks().forEach(track => track.stop());
				video.srcObject = null;
			}
		}, ownWindow);
		if (ownWindow) {
			console.log('Sender rates', await alice.evaluate(() => {
				const { start, frames, input } = (window as Window & typeof globalThis & { ashCaptureMetrics: { start: number; frames: number; input: number; }; }).ashCaptureMetrics;
				const elapsed = (performance.now() - start) / 1000;
				return { sourceFPS: frames / elapsed, encoderFPS: input / elapsed };
			}));
		}
		console.log('Desktop screen playback', { fps, ...counts, ...result }, Object.fromEntries(properties));
		if (process.platform === 'darwin') {
			expect(properties.get('kVideoDecoderName')).toBe('VideoToolboxVideoDecoder');
		}
		if (process.platform === 'darwin' || process.platform === 'win32') {
			expect(properties.get('kIsPlatformVideoDecoder')).toBe('true');
		}
		expect(counts.binaryFrames).toBeGreaterThan(0);
		if (ownWindow) {
			expect(counts.uploads).toBeGreaterThan(0);
			expect(result.uniqueFPS).toBeGreaterThanOrEqual(fps * 0.9);
		}
		expect(result.drawnFPS).toBeGreaterThanOrEqual(fps * 0.9);
		expect(result.updatedFPS).toBeGreaterThanOrEqual(Math.min(result.refreshHz, fps) * 0.9);
	} finally {
		await trace?.detach();
		await media.detach();
		await alice.bringToFront();
		await owner.getByRole('button', { name: 'Stop sharing', exact: true }).click({ timeout: 5000 });
		await expect(canvas).toHaveCount(0);
	}
}

async function command(page: Page, commandId: string): Promise<void> {
	await page.bringToFront();
	await new QuickAccess(page).runCommand(commandId);
}

async function joinChannel(page: Page, url: string, credential: string): Promise<void> {
	await command(page, 'ash.collaboration.open');
	await page.getByRole('button', { name: 'Connect Channels', exact: true }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Join with Invitation', exact: true }).click();
	const invitation = page.getByRole('textbox', { name: 'Join with Invitation', exact: true });
	await invitation.fill(JSON.stringify({ serverUrl: url, credential })); await invitation.press('Enter');
	await page.getByRole('treeitem', { name: 'engineering', exact: true }).click();
	await page.getByRole('button', { name: 'Join or start channel call', exact: true }).click();
	await command(page, 'ash.call.open');
}

async function tcpPort(): Promise<number> {
	const socket = createServer();
	await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
	const address = socket.address();
	if (!address || typeof address === 'string') throw new Error('Missing test service port');
	await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
	return address.port;
}
