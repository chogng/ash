import { readSavedCanvas } from '../../../automation/canvas.js';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../../../automation/test.js';
import { URI } from '../../../../src/ash/base/common/uri.js';
import { artifactFilesRoot } from '../../../../src/ash/platform/artifactCatalog/common/artifactFiles.js';
import { canvasModes, type CanvasKind } from '../../../../src/ash/sessions/contrib/canvas/common/canvasKinds.js';
import { documentFromShapes, serializeCanvasDocument, type CanvasShape } from '../../../../src/ash/sessions/contrib/canvas/common/model/canvasDocument.js';
import { createSlides } from '../../../../src/ash/sessions/test/browser/fixtures/artifactExampleShapes.js';

test.use({ electronWindowMode: process.env.ASH_TEST_VISIBLE_WINDOWS === '1' ? 'inactive' : 'hidden' });

function initialShapes(kind: CanvasKind): readonly CanvasShape[] {
	if (kind === 'slides') return createSlides();
	if (kind === 'motion') return createSlides().map(shape => ({ ...shape, scene: { duration: 5000 } }));
	return [{ kind: 'rectangle', id: randomUUID(), fill: '#45aaff', x: 80, y: 80, width: 140, height: 90, rotation: 0 }];
}

const surface = (page: Page, kind: CanvasKind) => kind === 'motion'
	? page.locator('.ash-motion-editor:visible')
	: page.locator('.ash-artifacts-workspace:visible .ash-sessions-design-view');
const header = (page: Page) => page.locator('.ash-artifact-editor-header:visible');

async function openPackage(page: Page, id: string, kind: CanvasKind) {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	// A catalog refresh can replace the button between focus and key dispatch.
	// Click waits for a stable, actionable card and resolves a replacement if detached.
	await page.locator(`[data-artifact-workspace="canvas:${id}"]`).click();
	if (kind === 'motion') {
		await expect(surface(page, kind).locator('.ash-motion-stage')).toBeVisible();
	} else {
		await expect(surface(page, kind).locator('.ash-canvas-viewport')).toHaveAttribute('data-canvas-engine', 'rust');
	}
}

async function edit(page: Page, kind: CanvasKind) {
	if (kind === 'slides') {
		await header(page).getByRole('button', { name: 'Add slide', exact: true }).click();
	} else if (kind === 'motion') {
		const player = page.locator('.ash-motion-editor:visible');
		await player.locator('.ash-motion-shot').nth(1).click();
		await player.getByRole('button', { name: 'Tweaks', exact: true }).click();
		await player.getByRole('textbox', { name: 'Text 1' }).fill('First writer');
		await expect(player.locator('.ash-motion-picture')).toContainText('First writer');
	} else {
		const shape = surface(page, kind).locator('rect[data-shape-id]').first();
		const x = Number(await shape.getAttribute('x'));
		const box = (await shape.boundingBox())!;
		await page.mouse.move(box.x + 40, box.y + 30);
		await page.mouse.down();
		await page.mouse.move(box.x + 64, box.y + 30, { steps: 4 });
		await page.mouse.up();
		await expect(shape).toHaveAttribute('x', String(x + 24));
	}
}

async function expectSavedEdit(page: Page, kind: CanvasKind, shapes: readonly CanvasShape[]) {
	if (kind === 'slides') {
		const slides = page.locator('[data-artifact-mode="slides"]:visible');
		await expect(slides.locator('.ash-slide-thumbnail:visible, .ash-index-rail-marks:visible > span')).toHaveCount(shapes.length);
	} else if (kind === 'motion') {
		const player = page.locator('.ash-motion-editor:visible');
		await player.locator('.ash-motion-shot').nth(1).click();
		await expect(player.locator('.ash-motion-picture')).toContainText('First writer');
	} else {
		await expect(surface(page, kind).locator('rect[data-shape-id]').first()).toHaveAttribute('x', String(shapes[0].x));
	}
}

for (const kind of ['whiteboard', 'design', 'slides', 'motion'] as const) {
	test(`Independent desktop windows transfer ${kind} write access without losing edits`, { tag: ['@electron-app-server'] }, async ({ application, workbench }) => {
		if (!('windows' in application)) throw new Error('Expected Electron');
		test.setTimeout(90000);
		const profile = await application.evaluate(() => process.env.ASH_HOME!);
		const id = randomUUID();
		const directory = join(artifactFilesRoot(URI.file(profile)).fsPath, kind, id);
		const manifest = join(directory, 'manifest.json');
		const shapes = initialShapes(kind);
		const source = documentFromShapes(shapes, { documentId: id, artifactId: randomUUID(), mode: canvasModes[kind], title: 'Shared canvas' });
		await mkdir(directory, { recursive: true });
		await writeFile(manifest, serializeCanvasDocument(source));
		const read = () => readSavedCanvas(manifest);
		const first = await workbench.openAgentsWindow('electron');
		await openPackage(first, id, kind);
		const opening = application.waitForEvent('window');
		await application.evaluate(({ app }) => {
			app.emit('second-instance', {}, [], process.cwd(), { launchArguments: ['--agents-window', '--new-window'] });
		});
		const second = await opening;
		// A raw Electron window event can precede restoration of the selected tab.
		await second.locator('.ash-sessions-window[aria-busy="false"]').waitFor({ state: 'visible' });
		const native = await application.browserWindow(first);
		const other = await application.browserWindow(second);
		expect(await native.evaluate(w => w.webContents.getOSProcessId())).not.toBe(await other.evaluate(w => w.webContents.getOSProcessId()));
		await openPackage(second, id, kind);
		await expect(surface(second, kind)).toHaveJSProperty('inert', true);
		const tab = second.locator('[data-part="titlebar"]').getByRole('tab', { selected: true });
		await expect(tab).toBeVisible();
		await expect(tab).toHaveText('[Read-only] Shared canvas');
		await expect(surface(first, kind)).toHaveJSProperty('inert', false);
		await first.bringToFront();
		await edit(first, kind);
		await expect.poll(async () => {
			const saved = await read();
			if (kind === 'slides') return saved.shapes.length === shapes.length + 1;
			if (kind === 'motion') return JSON.stringify(saved.shapes).includes('First writer');
			return saved.shapes[0].x === shapes[0].x + 24;
		}).toBe(true);
		const updated = await read();
		await second.bringToFront();
		await expect(surface(second, kind)).toHaveJSProperty('inert', true);
		await second.keyboard.press('r');
		await second.keyboard.press('ControlOrMeta+s');
		await expect(surface(second, kind)).toHaveJSProperty('inert', true);
		expect(await read()).toEqual(updated);
		await Promise.all([first.waitForEvent('close'), native.evaluate(w => w.close())]);
		await second.bringToFront();
		await expect(surface(second, kind)).toHaveJSProperty('inert', false);
		await expect(tab).toHaveText('Shared canvas');
		await expectSavedEdit(second, kind, updated.shapes);
		await header(second).getByRole('button', { name: 'Artifact menu' }).click();
		await second.getByRole('menuitem', { name: 'Rename', exact: true }).click();
		const rename = header(second).getByRole('textbox', { name: 'Rename artifact' });
		await rename.fill('Second writer');
		await rename.press('Enter');
		await expect.poll(async () => (await read()).title).toBe('Second writer');
		await Promise.all([second.waitForEvent('close'), other.evaluate(w => w.close())]);
		const reopened = await workbench.openAgentsWindow('electron');
		await openPackage(reopened, id, kind);
		await expect(header(reopened)).toContainText('Second writer');
		await expect(surface(reopened, kind)).toHaveJSProperty('inert', false);
		await expectSavedEdit(reopened, kind, updated.shapes);
		expect(await read()).toEqual({ ...updated, title: 'Second writer' });
	});
}
