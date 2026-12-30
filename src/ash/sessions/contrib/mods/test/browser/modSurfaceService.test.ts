import { strict as assert } from 'node:assert';
import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { QuickAccess } from '../../../../../../../test/automation/quickaccess.js';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { modsExtensionPoint } from '../../../../../workbench/services/extensions/common/extensionManifest.js';

test('commands can be declared without scenes and cannot conflict with other Mod declarations', () => {
	const mod = { id: 'counter', apiVersion: 1, commands: ['count'] };
	assert.deepEqual(modsExtensionPoint.validate([mod])[0]?.scenes, []);
	for (const commands of [[], ['bad-'], ['bad/command'], ['same', 'same'], Array.from({ length: 17 }, (_, i) => 'a' + i)]) {
		assert.throws(() => modsExtensionPoint.validate([{ ...mod, commands }]));
	}
	assert.throws(() => modsExtensionPoint.validate([mod, { ...mod, id: 'other' }]));
	assert.throws(() => modsExtensionPoint.validate([{ ...mod, gallery: { command: 'other', title: 'Gallery' } }]));
});

suite('Agent Window Mod surfaces', () => {
	const browser = useBrowserTests();

	async function openModWorkers() {
		const { page } = browser;
		await page.goto('/sessions.html?scenes&modSlots&multiHost&sidebarGroups&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host A'));
		return page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor').getByRole('textbox');
	}

	async function openThemePicker() {
		const { page } = browser;
		await page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor').getByRole('textbox').focus();
		await page.keyboard.insertText('/theme');
		await page.keyboard.press('Enter');
	}

	test('Mod actions retain keyboard focus by ID in a composer band and a named slot', async () => {
		const { page } = browser;
		await openModWorkers();
		for (const slot of ['abovePrompt', 'statusLine']) {
			await page.evaluate(name => window.ashSessionsIntegration.testMods!.show(name), slot);
			const view = page.locator(slot === 'abovePrompt' ? '.ash-composer-band' : '.ash-mod-slot');
			const second = view.getByRole('button', { name: 'Two' });
			await second.focus();
			for (const count of slot === 'abovePrompt' ? [1, 2] : [3, 4]) {
				await page.keyboard.press('Enter');
				await expect(view).toContainText('Count ' + count);
				await expect(second).toBeFocused();
			}
		}
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.actions), ['two', 'two', 'two', 'two']);
	});

	test('a Mod can reorder, rename and remove focused actions without invoking a neighbor', async () => {
		const { page } = browser;
		await openModWorkers();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.show('abovePrompt'));
		const band = page.locator('.ash-composer-band');
		const second = band.getByRole('button', { name: 'Two' });
		await second.focus();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.setButtons([
			{ id: 'two', label: 'Keep going' }, { id: 'three', label: 'Three' },
		]));
		await page.keyboard.press('Enter');
		await expect(band.getByRole('button', { name: 'Keep going' })).toBeFocused();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.setButtons([{ id: 'three', label: 'Three' }]));
		await page.keyboard.press('Enter');
		await expect(band.getByRole('button', { name: 'Cancel' })).toBeFocused();
		await band.getByRole('button', { name: 'Three' }).click();
		await expect(band).toContainText('Count 3');
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.actions), ['two', 'two', 'three']);
	});

	test('a delayed Mod action does not take focus back from the composer', async () => {
		const { page } = browser;
		const editor = await openModWorkers();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.show('abovePrompt'));
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.hold());
		const band = page.locator('.ash-composer-band');
		await band.getByRole('button', { name: 'Two' }).click();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.whenWaiting());
		await editor.focus();
		await expect(editor).toBeFocused();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.release());
		await expect(band).toContainText('Count 1');
		await expect(editor).toBeFocused();
	});

	test('a late foreground Mod command cannot replace a newer picker or reopen after dismissal', async () => {
		const { page } = browser;
		await openModWorkers();
		const commands = new QuickAccess(page);
		const gallery = page.locator('.ash-composer-band');
		for (const action of ['sessions.browseConversationScenes', 'sessions.dismissModViews']) {
			await page.evaluate(() => window.ashSessionsIntegration.testMods!.hold());
			const reply = page.evaluate(() => window.ashSessionsIntegration.testMods!.show('abovePrompt'));
			await page.evaluate(() => window.ashSessionsIntegration.testMods!.whenWaiting());
			await commands.runCommand(action);
			if (action === 'sessions.browseConversationScenes') await expect(gallery.locator('.ash-scene-tile').first()).toBeVisible();
			await page.evaluate(() => window.ashSessionsIntegration.testMods!.release());
			await reply;
			if (action === 'sessions.browseConversationScenes') {
				await expect(gallery.locator('.ash-scene-tile').first()).toBeVisible();
				await page.keyboard.press('Escape');
			}
			await expect(gallery).toHaveCount(0);
		}
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.dismissed), ['first', 'first']);
	});

	test('dismissing a Mod gallery during project loading cancels the pending placement', async () => {
		const { page } = browser;
		await openModWorkers();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.hold('projects'));
		const reply = page.evaluate(() => window.ashSessionsIntegration.testMods!.show('scenes'));
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.whenWaiting());
		await new QuickAccess(page).runCommand('sessions.dismissModViews');
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.release());
		await reply;
		await expect(page.locator('.ash-scene-gallery')).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.dismissed), ['first']);
	});

	test('a newer composer band supersedes a gallery waiting for projects', async () => {
		const { page } = browser;
		await openModWorkers();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.hold('projects'));
		const pending = page.evaluate(() => window.ashSessionsIntegration.testMods!.show('scenes'));
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.whenWaiting());
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.show('abovePrompt', 'second'));
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.release());
		await pending;
		await expect(page.locator('.ash-scene-gallery')).toHaveCount(0);
		await expect(page.locator('.ash-composer-band')).toContainText('/second');
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.dismissed), ['first']);
	});

	test('switching and dismissing foreground views preserves the mounted home effect', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?homeEffect&catalog&modSlots&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const canvas = page.locator('.ash-mod-home-effect > .ash-mod-home-canvas');
		await expect(canvas).toBeVisible();
		const original = await canvas.elementHandle();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.show('scenes'));
		await expect(page.locator('.ash-scene-gallery')).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.show('abovePrompt', 'second'));
		await expect(page.locator('.ash-scene-gallery')).toHaveCount(0);
		await expect(page.locator('.ash-composer-band')).toContainText('/second');
		await new QuickAccess(page).runCommand('sessions.dismissModViews');
		await expect(page.locator('.ash-composer-band')).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.dismissed), ['first', 'second']);
		assert.ok(await canvas.evaluate((node, before) => node === before, original));
	});

	test('different Mod owners can keep a status row, a toast and the theme picker open independently', async () => {
		const { page } = browser;
		await openModWorkers();
		const status = page.locator('[data-mod-slot="statusLine"]');
		const toast = page.locator('[data-mod-slot="toast"]');
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.show('statusLine'));
		await expect(status).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.show('toast', 'second'));
		await expect(toast).toBeVisible();
		await expect(status).toBeVisible();
		await openThemePicker();
		const gallery = page.locator('.ash-scene-gallery');
		await expect(gallery).toBeVisible();
		await expect(status).toBeVisible();
		await expect(toast).toBeVisible();
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.dismissed), []);
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.unloadFirst());
		await expect(status).toHaveCount(0);
		await expect(toast).toBeVisible();
		await expect(gallery).toBeVisible();
		await page.keyboard.press('Escape');
		await new QuickAccess(page).runCommand('sessions.dismissModViews');
		await expect(toast).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.dismissed), ['second']);
	});

	test('a new status row does not dismiss an open gallery or another owner’s row', async () => {
		const { page } = browser;
		await openModWorkers();
		await openThemePicker();
		const gallery = page.locator('.ash-scene-gallery');
		await expect(gallery).toBeVisible();
		for (const owner of ['first', 'second']) {
			await page.evaluate(name => window.ashSessionsIntegration.testMods!.show('statusLine', name), owner);
		}
		const rows = page.locator('[data-mod-slot="statusLine"]');
		await expect(rows).toHaveCount(2);
		await expect(gallery).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.testMods!.unloadFirst());
		await expect(rows).toHaveCount(1);
		await expect(rows).toHaveAttribute('aria-label', 'Fixture · test.second');
		await expect(gallery).toBeVisible();
		await page.keyboard.press('Escape');
		await rows.getByRole('button', { name: 'Close Fixture' }).click();
		await expect(rows).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.testMods!.dismissed), ['second']);
	});

	test('one Mod keeps one view, with the theme picker always anchored above the prompt', async () => {
		const { page } = browser;
		await openModWorkers();
		const show = async (slot: string) => {
			await page.evaluate(name => window.ashSessionsIntegration.testMods!.show(name), slot);
			await expect(page.locator(`[data-mod-slot="${slot}"]`)).toBeVisible();
			await expect(page.locator('.ash-mod-slot')).toHaveCount(1);
		};
		for (const slot of ['titlebar', 'sidebar', 'belowPrompt', 'statusLine', 'transcript', 'toast', 'underlay']) await show(slot);
		await expect(page.locator('.ash-mod-slot')).toHaveCSS('pointer-events', 'none');
		await show('host.inspector');
		await expect(page.locator('.test-mod-inspector .ash-mod-slot')).toBeVisible();
		await show('besidePrompt');
		await expect(page.locator('.test-mod-inspector')).toHaveCount(0);
		await expect(page.locator('.ash-chat-input-container > .ash-mod-slot')).toBeVisible();
		await show('pane');
		await expect(page.locator('.ash-sessions-chat-slot.active > .ash-mod-slot')).toBeVisible();
		await page.setViewportSize({ width: 670, height: 720 });
		await expect(page.locator('.ash-chat-input-part > .ash-mod-slot')).toBeVisible();
		await openThemePicker();
		await expect(page.locator('.ash-mod-slot')).toHaveCount(0);
		await expect(page.locator('.ash-scene-gallery')).toHaveCount(1);
		await expect(page.locator('.ash-scene-gallery .ash-scene-tile').first()).toBeVisible();
		await expect(page.locator('.ash-mod-slot')).toHaveCount(0);
		await expect(page.locator('.ash-scene-gallery')).toBeVisible();
		await page.keyboard.press('Escape');
		await show('statusLine');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.open('Host B'));
		await expect(page.locator('.ash-mod-slot')).toHaveCount(0);
		assert.deepEqual(await page.evaluate(() => window.ashSessionsIntegration.multiHost!.submissions), []);
	});
});
