import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { QuickAccess } from '../../../../../../../test/automation/quickaccess.js';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { modsExtensionPoint, parseExtensionManifest } from '../../../../../workbench/services/extensions/common/extensionManifest.js';

test('a home effect can only declare a standalone toggle without commands, menus or slot selection', async () => {
	const manifest = JSON.parse(await readFile('extensions/snow/package.json', 'utf8'));
	assert.deepEqual(manifest.ashUiTargets, ['agents']);
	assert.equal(manifest.main, undefined);
	assert.equal(manifest.ashDistribution, undefined);
	assert.deepEqual(Object.keys(manifest.contributes), ['mods']);
	const descriptor = { ...manifest, id: 'ash.snow' };
	for (const extra of [{ commands: [{ command: 'example', title: 'Example' }] }, { menus: {} }]) {
		assert.throws(() => parseExtensionManifest(JSON.stringify({ ...manifest, contributes: { ...manifest.contributes, ...extra } }), descriptor));
	}
	const [mod] = manifest.contributes.mods;
	assert.equal(modsExtensionPoint.validate([mod])[0]!.homeEffect?.icon, 'snowflake');
	for (const extra of [{ commands: ['toggle'] }, { scenes: [] }, { menus: [] }, { slot: 'sidebar' }]) {
		assert.throws(() => modsExtensionPoint.validate([{ ...mod, ...extra }]));
		assert.throws(() => modsExtensionPoint.validate([{ ...mod, homeEffect: { ...mod.homeEffect, ...extra } }]));
	}
	assert.throws(() => modsExtensionPoint.validate([mod, { id: 'another', apiVersion: 1, commands: ['toggle'] }]));
});

suite('Agent Window home effects', () => {
	const browser = useBrowserTests();

	test('only the selected home effect mounts its layers, survives reload and releases its virtual tiles', async () => {
		const { page } = browser;
		await page.route(/\/fixture(?:-[^/]+)?\.json$/, async route => {
			const response = await route.fetch();
			const fixture = await response.json();
			const snow = fixture.catalog.extensions.find((item: { id: string; }) => item.id === 'ash.snow');
			const manifest = JSON.parse(snow.manifestJson);
			Object.assign(manifest, { name: 'firefly', publisher: 'test', displayName: 'Firefly' });
			manifest.contributes.mods[0].id = 'firefly';
			manifest.contributes.mods[0].homeEffect.turnOff = 'Turn firefly off';
			const manifestJson = JSON.stringify(manifest);
			const manifestSha256 = 'sha256:' + createHash('sha256').update(manifestJson).digest('hex');
			fixture.catalog.extensions.push({ ...snow, name: 'firefly', id: 'test.firefly', publisher: 'test', displayName: 'Firefly', manifestJson, manifestSha256, packageSha256: manifestSha256 });
			const code = `
				export function createHomeEffect(surface) {
					globalThis.liveTiles = 0;
					return surface.scene({
						grid: { columns: 1000, rows: 1000, size: 64,
							create() { globalThis.liveTiles++; return 1; },
							dispose() { globalThis.liveTiles--; }
						},
						update({tiles}) {
							return { layers: [{kind:'dots', color:'#ff0000', points:tiles.flatMap(t=>[t.x+20,t.y+20,4,1])}] };
						}
					});
				}
			`;
			fixture.resources['test.firefly'] = { 'browser/extension.ts': Buffer.from(code).toString('base64') };
			await route.fulfill({ response, json: fixture });
		});
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		const canvas = page.locator('.ash-sessions-chat-slot.active > .ash-mod-home-effect > .ash-mod-home-canvas');
		const toggle = page.locator('.ash-sessions-titlebar-right [data-action-id="sessions.homeEffect"] button');
		await expect(toggle).toHaveAccessibleName('Turn snow off');
		const layers = page.locator('.ash-mod-home-effect > canvas');
		const bank = page.locator('.ash-mod-home-effect > .ash-snow-bank');
		await expect(layers).toHaveCount(2);
		await expect(bank).toBeVisible();
		const picker = new QuickAccess(page);
		await picker.runCommand('sessions.selectHomeEffect');
		await picker.select('Firefly');
		await expect(toggle).toHaveAccessibleName('Turn firefly off');
		await expect(layers).toHaveCount(1);
		await expect(bank).toHaveCount(0);
		await expect(canvas).toHaveCount(1);
		await page.reload();
		await expect(toggle).toHaveAccessibleName('Turn firefly off');
		const workers = () => Promise.all(page.workers().map(worker => worker.evaluate(() => Reflect.get(globalThis, 'liveTiles') ?? 0)));
		await expect.poll(async () => (await workers()).some(count => count > 0 && count < 2048)).toBe(true);
		await picker.runCommand('sessions.selectHomeEffect');
		await picker.items.filter({ hasText: /snow/i }).click();
		await expect(toggle).toHaveAccessibleName('Turn snow off');
		await expect(layers).toHaveCount(2);
		await expect(bank).toBeVisible();
		await expect(canvas).toHaveCount(1);
		await expect.poll(async () => (await workers()).every(count => count === 0)).toBe(true);
	});

	test('the built-in home effect draws in its Worker and stays on the new chat page', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const canvas = page.locator('.ash-sessions-chat-slot.active > .ash-mod-home-effect > .ash-mod-home-canvas');
		const toggle = page.locator('.ash-sessions-titlebar-right [data-action-id="sessions.homeEffect"] button');
		await expect(canvas).toBeVisible();
		const edge = page.locator('.ash-snow-bank');
		await expect(edge).toBeVisible();
		await expect(toggle).toHaveAccessibleName('Turn snow off');
		await expect(toggle.locator('[data-ash-icon-id="snowflake"]')).toBeVisible();
		const worker = page.workers().find(w => w.url().includes('extensionHostWorker'))!;
		assert.equal(await worker.evaluate(() => '__ashRequest' in globalThis || '__ashInitialization' in globalThis), false);
		const pixels = () => canvas.evaluate(node => {
			const source = node as HTMLCanvasElement;
			const copy = document.createElement('canvas');
			copy.width = source.width;
			copy.height = source.height;
			const ctx = copy.getContext('2d')!;
			ctx.drawImage(source, 0, 0);
			const data = ctx.getImageData(0, 0, copy.width, copy.height).data;
			let count = 0;
			for (let i = 3; i < data.length; i += 4) if (data[i]) count++;
			return count;
		});
		await expect.poll(pixels).toBeGreaterThan(80);
		await browser.info.attach('home.png', { body: await page.screenshot(), contentType: 'image/png' });
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect(edge).toBeHidden();
		await expect.poll(pixels).toBeGreaterThan(80);
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', 'ash-high-contrast-dark'));
		await expect(canvas).toHaveCount(0);
		await expect(edge).toHaveCount(0);
		await expect(toggle).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', 'ash-dark'));
		await expect.poll(pixels).toBeGreaterThan(80);
		await expect(edge).toHaveCount(0);
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await expect(edge).toBeVisible();
		await toggle.click();
		await expect(page.locator('.ash-mod-home-effect')).toHaveCount(0);
		await expect(edge).toHaveCount(0);
		await expect(canvas).toHaveCount(0);
		await expect(toggle.locator('[data-ash-icon-id="snowflake-off"]')).toBeVisible();
		await expect(toggle).toHaveAccessibleName('Turn snow on');
		await page.reload();
		await expect(toggle).toHaveAccessibleName('Turn snow on');
		await expect(canvas).toHaveCount(0);
		await toggle.click();
		await expect.poll(pixels).toBeGreaterThan(80);
		await page.goto('/sessions.html?homeEffect&multiHost&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.newSession"] button').click();
		await expect(canvas).toBeVisible();
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		await expect(toggle).toHaveCount(0);
		await expect(canvas).toHaveCount(0);
	});

	test('the snow home effect wraps the composer edge with shaded grains and leaves the editor clear', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', 'ash-dark'));
		const edge = page.locator('.ash-snow-bank');
		await expect(edge).toBeVisible();
		const worker = page.workers().find(w => w.url().includes('extensionHostWorker'))!;
		// Advance the actual Worker clock in small batches to reach a deep bank.
		await worker.evaluate(() => {
			const frame = requestAnimationFrame;
			let time = performance.now(), remaining = 1200;
			globalThis.requestAnimationFrame = callback => {
				if (remaining-- > 0 && remaining % 32) {
					callback(time += 250);
					return 0;
				}
				return frame(() => callback(time += 250));
			};
		});
		const sample = () => edge.evaluate(node => {
			const source = node as HTMLCanvasElement;
			const card = node.closest('.ash-sessions-chat-slot')!.querySelector('form.ash-sessions-chat-input-card')!;
			const bounds = node.getBoundingClientRect(), box = card.getBoundingClientRect();
			const copy = document.createElement('canvas');
			copy.width = bounds.width;
			copy.height = bounds.height;
			const ctx = copy.getContext('2d')!;
			ctx.drawImage(source, 0, 0, copy.width, copy.height);
			const y = Math.round(box.top - bounds.top);
			const pixels = ctx.getImageData(32, y - 6, copy.width - 64, 8).data;
			const colors = new Set<number>();
			for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] === 255) colors.add(pixels[i]);
			return {
				shades: colors.size,
				overlap: ctx.getImageData(32, y + 1, copy.width - 64, 1).data.some((v, i) => i % 4 === 3 && v > 128),
				clear: bounds.bottom <= box.top + parseFloat(getComputedStyle(card).paddingTop) && getComputedStyle(node).pointerEvents === 'none',
			};
		});
		await expect.poll(sample).toMatchObject({ overlap: true, clear: true });
		await expect.poll(async () => (await sample()).shades).toBeGreaterThan(4);
		const original = await edge.elementHandle();
		await page.setViewportSize({ width: 720, height: 660 });
		await expect.poll(sample).toMatchObject({ overlap: true, clear: true });
		await expect.poll(() => edge.evaluate(node => {
			const card = node.closest('.ash-sessions-chat-slot')!.querySelector('form.ash-sessions-chat-input-card')!;
			return node.getBoundingClientRect().width - card.getBoundingClientRect().width;
		})).toBe(8);
		assert.ok(await original!.evaluate(node => node.isConnected));
	});

	test('resetting Snow replaces both snow profiles and releases the delayed ground layer', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		const toggle = page.locator('[data-action-id="sessions.homeEffect"] button');
		const bank = page.locator('.ash-mod-home-effect > .ash-snow-bank');
		const ground = page.locator('.ash-mod-home-effect > .ash-snow-ground');
		const sample = async () => {
			await expect(bank).toBeVisible();
			await expect(ground).toHaveCount(0);
			const worker = page.workers().find(w => w.url().includes('extensionHostWorker'))!;
			// Advance the same amount on each mount, then let the normal clock resume.
			await worker.evaluate(() => new Promise<void>(resolve => {
				const frame = requestAnimationFrame;
				let time = performance.now(), remaining = 3460;
				globalThis.requestAnimationFrame = callback => {
					if (!remaining--) {
						globalThis.requestAnimationFrame = frame;
						resolve();
						return frame(callback);
					}
					if (remaining % 48 === 0) return frame(() => callback(time += 250));
					callback(time += 250);
					return 0;
				};
			}));
			await expect(ground).toBeVisible();
			const profile = (layer: typeof ground) => layer.evaluate(node => {
				const root = node.parentElement!.getBoundingClientRect();
				const rect = node.getBoundingClientRect();
				const copy = document.createElement('canvas');
				copy.width = rect.width;
				copy.height = rect.height;
				const ctx = copy.getContext('2d')!;
				ctx.drawImage(node as HTMLCanvasElement, 0, 0, copy.width, copy.height);
				const pixels = ctx.getImageData(0, 0, copy.width, copy.height).data;
				const shades = new Set<number>();
				const depths: number[] = [];
				for (let x = 0; x < copy.width; x += 4) {
					let height = 0;
					for (let y = 0; y < copy.height; y++) {
						const i = 4 * (y * copy.width + x);
						if (pixels[i + 3] < 128) continue;
						shades.add(pixels[i]);
						height++;
					}
					depths.push(height);
				}
				return { depths, shades: shades.size, aligned: rect.width === root.width && Math.abs(rect.bottom - root.bottom) < 1 };
			});
			await expect.poll(async () => (await profile(ground)).shades).toBeGreaterThan(4);
			const bottom = await profile(ground);
			assert.ok(bottom.aligned);
			return { bank: (await profile(bank)).depths, ground: bottom.depths };
		};
		const first = await sample();
		await toggle.click();
		await expect(ground).toHaveCount(0);
		await toggle.click();
		const second = await sample();
		assert.notDeepEqual(first.ground, second.ground);
		assert.notDeepEqual(first.bank, second.bank);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect(ground).toBeHidden();
		await toggle.click();
		await expect(ground).toHaveCount(0);
	});

	test('a Canvas 2D home effect animates and masks the composer without its own frame loop', async () => {
		const { page } = browser;
		// Replace only the test package's entry, keeping the real mount, Worker and input.
		const firefly = `
			export function createHomeEffect(surface) {
				let x = 0;
				return surface.animate({
					update({ layout, delta }) {
						x = (x + delta * 60) % 80;
						return { state: layout.reducedMotion ? 0 : x };
					},
					draw2D(ctx, x, { layout }) {
						ctx.fillStyle = '#ffcf40';
						ctx.fillRect(x, 2, 4, 4);
						ctx.fillRect(layout.composer.x, layout.composer.y, 16, 16);
					},
				});
			}
		`;
		await page.route(/\/fixture(?:-[^/]+)?\.json$/, async route => {
			const response = await route.fetch();
			const fixture = await response.json();
			fixture.resources['ash.snow']['browser/extension.ts'] = Buffer.from(firefly).toString('base64');
			await route.fulfill({ response, json: fixture });
		});
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		const canvas = page.locator('.ash-sessions-chat-slot.active > .ash-mod-home-effect > .ash-mod-home-canvas');
		const sample = () => canvas.evaluate(node => {
			const source = node as HTMLCanvasElement;
			const box = source.closest('.ash-sessions-chat-slot')!.querySelector('form.ash-sessions-chat-input-card')!.getBoundingClientRect();
			const bounds = source.getBoundingClientRect();
			const copy = document.createElement('canvas');
			copy.width = source.clientWidth;
			copy.height = source.clientHeight;
			const ctx = copy.getContext('2d')!;
			ctx.drawImage(source, 0, 0, copy.width, copy.height);
			const pixels = ctx.getImageData(0, 3, 84, 1).data;
			const index = pixels.findIndex((alpha, i) => i % 4 === 3 && alpha > 128);
			return {
				x: Math.floor(index / 4),
				inside: ctx.getImageData(box.left - bounds.left + 5, box.top - bounds.top + 5, 1, 1).data[3],
			};
		});
		await expect.poll(async () => (await sample()).x).toBeGreaterThan(3);
		assert.equal((await sample()).inside, 0);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect.poll(sample).toEqual({ x: 0, inside: 0 });
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await expect.poll(async () => (await sample()).x).toBeGreaterThan(3);
	});

	test('the home effect reuses the same two canvases as snow density changes', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorTheme', 'ash-light'));
		const canvas = page.locator('.ash-sessions-chat-slot.active > .ash-mod-home-effect > .ash-mod-home-canvas');
		await expect(canvas).toBeVisible();
		const primary = await canvas.elementHandle();
		const worker = page.workers().find(w => w.url().includes('extensionHostWorker'))!;
		const supported = await worker.evaluate(() => {
			const probe = new OffscreenCanvas(1, 1).getContext('webgl2', { failIfMajorPerformanceCaveat: true });
			probe?.getExtension('WEBGL_lose_context')?.loseContext();
			return !!probe;
		});
		const large = { width: 2400, height: 1400 };
		await page.setViewportSize(large);
		await expect.poll(() => canvas.evaluate(node => (node as HTMLCanvasElement).width)).toBeGreaterThan(1800);
		if (supported) await expect.poll(() => primary!.evaluate(node => node.isConnected)).toBe(false);
		const second = await canvas.elementHandle();
		await page.setViewportSize({ width: 1280, height: 800 });
		await expect.poll(() => primary!.evaluate(node => node.isConnected)).toBe(true);
		await page.setViewportSize(large);
		await expect.poll(() => second!.evaluate(node => node.isConnected)).toBe(true);
		await expect(canvas).toHaveCount(1);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect.poll(() => primary!.evaluate(node => node.isConnected)).toBe(true);
	});

	test('a home effect settles a pending alternate canvas request on failure or disposal', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?homeEffect&catalog&locale=en');
		await expect(page.locator('.ash-mod-home-canvas')).toBeVisible();
		const url = page.workers().find(worker => worker.url().includes('extensionHostWorker'))!.url();
		const results = await page.evaluate(async url => {
			const worker = new Worker(url, { type: 'module' });
			const entryPoint = URL.createObjectURL(new Blob([`
				export function createHomeEffect(surface) {
					const request = surface.getAlternateCanvas();
					const same = request === surface.getAlternateCanvas();
					let disposed = false;
					request.then(canvas => postMessage({ same, unavailable: canvas === undefined, disposed }));
					return { layout() {}, pointer() {}, dispose() { disposed = true; } };
				}
			`], { type: 'text/javascript' }));
			const next = () => new Promise<unknown>((resolve, reject) => {
				worker.onmessage = event => resolve(event.data);
				worker.onerror = event => reject(new Error(event.message));
			});
			try {
				const activated = next();
				worker.postMessage({ type: 'activate', id: 1, homeRegistration: 'ash.mod.test', entryPoint });
				const results = [await activated];
				for (const type of ['alternateCanvas', 'dispose']) {
					const { port1, port2 } = new MessageChannel();
					try {
						const canvas = new OffscreenCanvas(1, 1);
						const response = next();
						port1.onmessage = event => {
							results.push(event.data);
							port1.postMessage({ type });
						};
						worker.postMessage({ type: 'homeEffect', canvas, port: port2 }, [canvas, port2]);
						results.push(await response);
					} finally { port1.close(); }
				}
				return results;
			} finally {
				worker.terminate();
				URL.revokeObjectURL(entryPoint);
			}
		}, url);
		assert.deepEqual(results, [
			{ id: 1, success: true, result: [{ kind: 'dataChannel', registrationId: 'ash.mod.test', channelId: 'mod.ui.v1' }] },
			{ type: 'requestAlternateCanvas' },
			{ same: true, unavailable: true, disposed: false },
			{ type: 'requestAlternateCanvas' },
			{ same: true, unavailable: true, disposed: true },
		]);
	});

	test('the home effect can grab a background handle without intercepting the composer', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?homeEffect&catalog&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await expect(page.getByRole('button', { name: '关闭飘雪', exact: true })).toBeVisible();
		const slot = page.locator('.ash-sessions-chat-slot.active');
		const form = slot.locator('form.ash-sessions-chat-input-card');
		const worker = page.workers().find(w => w.url().includes('extensionHostWorker'))!;
		await worker.evaluate(() => {
			// Advance the Worker's own clock until a draggable region appears.
			const frame = requestAnimationFrame;
			let time = performance.now();
			globalThis.requestAnimationFrame = callback => frame(() => callback(time += 250));
		});
		await expect(async () => {
			const rect = (await form.boundingBox())!;
			await page.mouse.move(rect.x + 50, rect.y - 4);
			await expect(slot).toHaveClass(/ash-mod-grab/, { timeout: 200 });
		}).toPass({ timeout: 5000 });
		await page.mouse.down();
		await expect(slot).toHaveClass(/ash-mod-grabbing/);
		const rect = (await form.boundingBox())!;
		await page.mouse.move(rect.x + 250, rect.y - 4, { steps: 16 });
		await page.mouse.up();
		await expect(slot).not.toHaveClass(/ash-mod-grabbing/);
		await form.locator('.ash-chat-input-editor .stanza-editor').click({ position: { x: 40, y: 10 } });
		const hints = await page.evaluateHandle(() => {
			const received: unknown[] = [];
			MessagePort.prototype.postMessage = new Proxy(MessagePort.prototype.postMessage, {
				apply(post, port, args) {
					if (args[0]?.type === 'inputActivity') received.push(args[0]);
					return Reflect.apply(post, port, args);
				},
			});
			return received;
		});
		await page.keyboard.insertText('test');
		await expect(form.locator('.view-lines')).toContainText('test');
		assert.deepEqual(await hints.jsonValue(), [{ type: 'inputActivity' }]);
	});
});
