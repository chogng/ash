import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import type { CreateArtifactOperation } from '../../../../../platform/agentHost/common/appServerApi.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';
import { QuickAccess } from '../../../../../../../test/automation/quickaccess.js';

suite('Design workspace', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('Global design systems search, replace, clear the default and remove without affecting the source', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'multiHost');
		const commands = new QuickAccess(page);
		await commands.runCommand('sessions.manage.design');
		const source = (color: string) => page.evaluate(value => window.ashSessionsIntegration.chooseDesignTokens('Palette', JSON.stringify({
			version: 1, color: { tokens: [{ name: 'ink', value, usage: 'Use on paper' }] },
		}), true), color);
		await source('#133044');
		await page.getByRole('button', { name: 'Import file', exact: true }).click();
		await page.getByRole('button', { name: 'Save design system' }).click();
		const more = page.getByRole('button', { name: 'More actions for Palette' });
		await expect(more).toBeEnabled();
		const search = page.getByPlaceholder('Search design systems');
		await search.fill('noise');
		await expect(page.getByText('No matching design systems.')).toBeVisible();
		await search.fill('PALet');
		const pin = page.getByRole('button', { name: 'Set as default' });
		await pin.click();
		await source('#5a90d1');
		await more.click();
		await page.getByRole('menuitem', { name: 'Replace from file' }).click();
		const replace = page.getByRole('dialog', { name: 'Replace Palette' });
		await expect(replace.getByRole('textbox')).toHaveValue('Palette');
		await replace.getByText('Inspect tokens').click();
		await expect(replace).toContainText('#5a90d1');
		await expect(replace).toContainText('Use on paper');
		await replace.getByRole('button', { name: 'Replace', exact: true }).click();
		await expect(page.getByRole('button', { name: 'Clear default' })).toBeVisible();
		await page.getByRole('button', { name: 'Clear default' }).click();
		await expect(pin).toBeVisible();
		await more.click();
		await page.getByRole('menuitem', { name: 'Edit name and notes' }).click();
		const edit = page.getByRole('dialog', { name: 'Edit design system' });
		await edit.getByRole('textbox', { name: 'Usage notes' }).fill('Use on light surfaces.');
		await edit.getByRole('button', { name: 'Save changes' }).click();
		await expect(edit).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.chooseExportFile('zip'));
		await more.click();
		await page.getByRole('menuitem', { name: 'Export ZIP' }).click();
		await expect(pin).toBeEnabled();
		await page.setViewportSize({ width: 824, height: 550 });
		await page.screenshot({ path: info.outputPath('design-systems-narrow-settings.png'), animations: 'disabled' });
		await more.click();
		await page.getByRole('menuitem', { name: 'Remove', exact: true }).click();
		await page.getByRole('button', { name: 'Remove', exact: true }).click();
		await expect(more).toHaveCount(0);
		await expect(page.getByText(/Import a tokens.json file/u)).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.chooseExportedDesignSystem());
		await page.getByRole('button', { name: 'Import file', exact: true }).click();
		const restored = page.getByRole('dialog', { name: 'Review design system' });
		await expect(restored.getByRole('textbox', { name: 'Design system name' })).toHaveValue('Palette');
		await expect(restored.getByRole('textbox', { name: 'Usage notes' })).toHaveValue('Use on light surfaces.');
		await restored.getByText('Inspect tokens').click();
		await expect(restored).toContainText('#5a90d1');
		await restored.getByText('View tokens.json').click();
		await expect(restored.locator('pre')).toContainText('"usage": "Use on paper"');
		await restored.getByRole('button', { name: 'Save design system' }).click();
		await expect(pin).toBeEnabled();
	});

	test('Global design systems show localized previews and labels in a compact window', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 820, height: 540 });
		await openSessionsPage(page, 'multiHost&locale=zh-CN');
		const labels: Record<string, string> = JSON.parse(await readFile('localization/zh-CN/design.json', 'utf8')).ash;
		await new QuickAccess(page).runCommand('sessions.manage.design');
		const source = await readFile('examples/design-systems/Harbor/tokens.json', 'utf8');
		await page.evaluate(content => window.ashSessionsIntegration.chooseDesignTokens('Harbor', content, true), source);
		const button = page.getByRole('button', { name: labels['sessions.design.importTokens'], exact: true });
		await expect(button).toBeEnabled();
		await button.scrollIntoViewIfNeeded();
		await page.screenshot({ path: info.outputPath('design-systems-settings-zh.png'), animations: 'disabled' });
		await button.click();
		const dialog = page.getByRole('dialog', { name: labels['sessions.design.reviewSystem'] });
		await expect(dialog.getByText(labels['sessions.design.singleEffect'])).toBeVisible();
		await dialog.getByText(labels['sessions.design.inspectTokens']).click();
		await expect(dialog).toContainText('Floating surfaces');
		await expect(dialog.getByRole('button', { name: labels['sessions.design.saveSystem'] })).toBeInViewport();
		await page.screenshot({ path: info.outputPath('design-systems-review-zh.png'), animations: 'disabled' });
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		await expect(page.getByRole('button', { name: labels['sessions.design.setDefault'] })).toHaveCount(0);
	});

	test('Global design systems extract to an unsent chat and only share a reviewed agent proposal', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'multiHost');
		const commands = new QuickAccess(page);
		await commands.runCommand('sessions.manage.design');
		await page.evaluate(() => window.ashSessionsIntegration.chooseDesignSource(':root { --ink: #302e2c }'));
		await page.getByRole('button', { name: 'Extract with agent' }).click();
		const input = page.locator('.ash-chat-input-container:visible').last();
		await expect(input).toContainText('Extract a reusable design system');
		await expect(input).toContainText('theme.css');
		const picker = input.getByRole('button', { name: /Choose design systems for this chat/u });
		await expect(picker).toContainText('No design system');
		await page.screenshot({ path: info.outputPath('design-system-extract.png'), animations: 'disabled' });
		const tokensJson = JSON.stringify({ version: 1, color: { tokens: [{ name: 'ink', value: '#302e2c' }] } });
		const propose = () => page.evaluate(tokensJson => window.ashSessionsIntegration.designSystemTool({
			type: 'draftDesignSystem', name: 'Clay', tokensJson, guidance: 'Use for body text.', sources: ['theme.css'],
		}), tokensJson);
		const list = (turn?: string) => page.evaluate(id => window.ashSessionsIntegration.designSystemTool({ type: 'listDesignSystems', offset: 0 }, id), turn);
		const dialog = page.getByRole('dialog', { name: 'Review design system' });
		const interrupted = propose().catch(error => String(error));
		await expect(dialog).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.stopDesignReview());
		await expect(dialog).toHaveCount(0);
		expect(await interrupted).toMatch(/abort/iu);
		expect(await list()).toEqual({ systems: [], nextOffset: null });
		const declined = propose();
		await expect(dialog).toContainText('theme.css');
		await expect(dialog.getByRole('textbox', { name: 'Usage notes' })).toHaveValue('Use for body text.');
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		expect(await declined).toEqual({ status: 'declined' });
		expect(await list()).toEqual({ systems: [], nextOffset: null });
		const accepted = propose();
		await dialog.getByRole('textbox', { name: 'Design system name' }).fill('Clay UI');
		await dialog.getByRole('textbox', { name: 'Usage notes' }).fill('Use for small labels.');
		await dialog.getByRole('button', { name: 'Save design system' }).click();
		expect(await accepted).toMatchObject({ status: 'saved', name: 'Clay UI' });
		expect(await list()).toMatchObject({ systems: [{ name: 'Clay UI', guidance: 'Use for small labels.', variables: [{ name: 'ink', values: { Light: '#302e2c' } }] }] });
		expect(await list('other')).toEqual({ systems: [], nextOffset: null });
		const followUp = await page.evaluate(() => window.ashSessionsIntegration.designSystemTool({ type: 'listDesignSystems', offset: 0 }, 'follow-up', true));
		expect(followUp).toEqual(await list());
		await picker.click();
		await page.getByRole('option', { name: /Clay UI/u }).click();
		await expect(picker).toContainText('Clay UI');
		await expect(input).toContainText('theme.css');
		const another = propose();
		const title = 'Harbor design system for product illustrations and presentations';
		await dialog.getByRole('textbox', { name: 'Design system name' }).fill(title);
		await dialog.getByRole('button', { name: 'Save design system' }).click();
		expect(await another).toMatchObject({ status: 'saved', name: title });
		await picker.click();
		await page.getByRole('option', { name: /Choose multiple systems/u }).click();
		await page.getByRole('option', { name: /Harbor design system/u }).click();
		await page.keyboard.press('Enter');
		await expect(picker).toContainText('2 systems');
		await page.setViewportSize({ width: 760, height: 540 });
		await expect(picker).toBeInViewport({ ratio: 1 });
		await expect.poll(() => input.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
		await expect(picker).toHaveAccessibleName(/Clay UI, Harbor design system/u);
		await page.screenshot({ path: info.outputPath('design-system-multiple.png'), animations: 'disabled' });
		await picker.click();
		await page.getByRole('option', { name: 'No design system', exact: true }).click();
		await expect(picker).toContainText('No design system');
	});

	test('Global design systems apply the bundled authoring example through review, creation and a bound theme edit', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		const skill = await readFile('crates/skills/assets/ash-design-systems/SKILL.md', 'utf8');
		const [manifest, artwork] = [...skill.matchAll(/```json\n([\s\S]*?)\n```/gu)].map(match => match[1]);
		const proposal = page.evaluate(tokensJson => window.ashSessionsIntegration.designSystemTool({
			type: 'draftDesignSystem', name: 'Overview', tokensJson, guidance: 'Use ink on paper.', sources: ['theme.css'],
		}), manifest);
		await page.getByRole('button', { name: 'Save design system' }).click();
		const { id } = await proposal as { id: string; };
		const frame = crypto.randomUUID(), text = crypto.randomUUID();
		const create: CreateArtifactOperation = {
			type: 'createArtifact',
			...JSON.parse(artwork.replaceAll('FRAME_UUID', frame).replaceAll('TEXT_UUID', text).replaceAll('SYSTEM_UUID', id)),
		};
		const result = await page.evaluate(operation => window.ashSessionsIntegration.designSystemTool(operation), create);
		expect(result).toMatchObject({ saved: true, title: 'Overview' });
		const read = async () => {
			const snapshot = await page.evaluate(() => window.ashSessionsIntegration.designSystemTool({ type: 'readBoundArtifact' })) as { revision: string; content: string; };
			const document = JSON.parse(snapshot.content);
			expect(snapshot.content).not.toContain('Use ink on paper.');
			expect(document.resources.libraries).toEqual([{ id, name: 'Overview', version: expect.any(String) }]);
			return { revision: snapshot.revision, objects: document.artifacts[document.artifactOrder[0]].objects };
		};
		const dark = await read();
		const { systems: [system] } = await page.evaluate(() => window.ashSessionsIntegration.designSystemTool({ type: 'listDesignSystems', offset: 0 })) as {
			systems: { variables: { name: string; id: string; }[]; textStyles: { id: string; }[]; effects: { id: string; }[]; }[];
		};
		expect(dark.objects[frame]).toMatchObject({ fill: '#112233', width: 360, styleBindings: { effect: system.effects[0].id } });
		expect(dark.objects[text]).toMatchObject({
			text: 'Overview', fill: '#ffffff', fontSize: 32,
			bindings: { fill: system.variables.find(item => item.name === 'heading-ink')!.id }, styleBindings: { text: system.textStyles[0].id },
		});
		const edit = await page.evaluate(({ frame, id, revision }) => window.ashSessionsIntegration.designSystemTool({
			type: 'editBoundCanvas', revision, edits: [{ type: 'bindDesign', id: frame, system: id, mode: 'Light' }],
		}), { frame, id, revision: dark.revision });
		expect(edit).toMatchObject({ saved: true });
		const light = await read();
		expect(light.revision).not.toEqual(dark.revision);
		expect(light.objects[frame]).toMatchObject({ fill: '#ffffff', effects: [{ blur: 12 }] });
		expect(light.objects[text]).toMatchObject({ fill: '#112233', bindings: dark.objects[text].bindings });
	});

	test('Global design systems review a profile import, pin the default and create an editable snapshot in one step', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'multiHost');
		const commands = new QuickAccess(page);
		await commands.runCommand('sessions.manage.design');
		const source = await readFile('examples/design-systems/Harbor/tokens.json', 'utf8');
		await page.evaluate(content => window.ashSessionsIntegration.chooseDesignTokens('Harbor', content, true), source);
		await expect(page.getByRole('button', { name: 'Import file', exact: true })).toBeEnabled();
		await page.screenshot({ path: info.outputPath('design-systems-settings-empty.png'), animations: 'disabled' });
		await page.getByRole('button', { name: 'Import file', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Review design system' });
		await expect(dialog.getByRole('textbox')).toHaveValue('Harbor');
		await expect(dialog.locator('figure')).toHaveCount(2);
		await dialog.screenshot({ path: info.outputPath('design-systems-review.png') });
		await dialog.getByText('Inspect tokens').click();
		await expect(dialog).toContainText('#f8f5ec / #102529');
		await dialog.getByRole('button', { name: 'Save design system' }).click();
		await expect(dialog).toHaveCount(0);
		await page.getByRole('button', { name: 'Set as default' }).click();
		await expect(page.getByRole('button', { name: 'Clear default' })).toBeVisible();
		await page.screenshot({ path: info.outputPath('design-systems-settings.png') });
		await page.keyboard.press('Escape');
		await expect(page.getByRole('button', { name: 'Clear default' })).toHaveCount(0);
		await commands.runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const card = canvas.getByRole('button', { name: 'Harbor', exact: true });
		await card.click();
		await expect(canvas.locator('.ash-canvas-world svg[data-shape-id] rect').first()).toHaveAttribute('fill', '#f8f5ec');
		await page.keyboard.press('ControlOrMeta+z');
		await expect(card).toBeVisible();
		await canvas.getByRole('button', { name: 'Manage design systems' }).click();
		await expect(page.getByRole('button', { name: 'Clear default' })).toBeVisible();
	});

	test('Design systems import a token file, preview bound artwork and keep the blank frame path available', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const source = await readFile('examples/design-systems/Harbor/tokens.json', 'utf8');
		await page.evaluate(content => window.ashSessionsIntegration.chooseDesignTokens('Harbor', content), source);
		await canvas.getByRole('button', { name: 'Import design system' }).click();
		const sample = canvas.getByRole('button', { name: 'Harbor', exact: true });
		await expect(sample).toBeFocused();
		await expect(sample.locator('svg > rect').first()).toHaveAttribute('fill', '#f8f5ec');
		await canvas.screenshot({ path: info.outputPath('design-system-preview.png') });
		await canvas.getByRole('button', { name: 'Blank frame' }).click();
		await expect(canvas.getByRole('button', { name: 'Desktop', exact: true })).toBeFocused();
		await canvas.getByRole('button', { name: 'Design systems', exact: true }).click();
		await expect(sample).toBeFocused();
		await page.keyboard.press('Enter');
		const frame = canvas.locator('.ash-canvas-world svg[data-shape-id]').first();
		await expect(frame).toHaveAttribute('width', '640');
		await expect(frame.locator('rect').first()).toHaveAttribute('fill', '#f8f5ec');
		await expect(frame).toContainText('Harbor');
		await expect(canvas.locator('.ash-design-systems')).toHaveCount(0);
		await canvas.screenshot({ path: info.outputPath('design-system-inserted.png') });
		await expect(canvas).toBeFocused();
		await page.keyboard.press('ControlOrMeta+z');
		await expect(sample).toBeVisible();
	});

	test('Design system previews stay above the toolbar on a small canvas', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 760, height: 600 });
		await openSessionsPage(page, 'multiHost');
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const add = canvas.getByRole('button', { name: 'Import design system' });
		for (const [name, surface] of [['Pine', '#123c33'], ['Sky', '#add0ef'], ['Dune', '#f8deb9'], ['Ink', '#141525']]) {
			await page.evaluate(({ name, surface }) => window.ashSessionsIntegration.chooseDesignTokens(name, JSON.stringify({
				version: 1, color: { tokens: [{ name: 'surface', value: surface }] },
			})), { name, surface });
			await add.click();
			await expect(canvas.getByRole('button', { name, exact: true })).toBeVisible();
		}
		await canvas.screenshot({ path: info.outputPath('design-systems-narrow.png') });
		const cards = await canvas.locator('.ash-design-systems .ash-canvas-start-choices button').evaluateAll(elements =>
			elements.map(element => element.getBoundingClientRect().top));
		expect(cards[0]).toBe(cards[1]);
		expect(cards[2]).toBeGreaterThan(cards[0]);
		expect(cards[3]).toBe(cards[2]);
		const toolbar = canvas.locator('.ash-floating-toolbar:not(.ash-canvas-selection-toolbar)');
		const footer = (await add.boundingBox())!;
		expect(footer.y + footer.height).toBeLessThan((await toolbar.boundingBox())!.y);
		await canvas.getByRole('button', { name: 'Dune', exact: true }).click();
		await expect(canvas.locator('.ash-canvas-world svg[data-shape-id] rect').first()).toHaveAttribute('fill', '#f8deb9');
	});

	test('Design comments support free canvas positions and frame selections', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await canvas.getByRole('button', { name: 'Desktop', exact: true }).click();
		const comment = page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'Comment', exact: true });
		const panel = page.getByRole('dialog', { name: 'Comments', exact: true });
		await comment.click();
		await expect(comment).toHaveAttribute('aria-pressed', 'true');
		const surface = canvas.locator('.ash-canvas-viewport');
		await expect(surface).toHaveClass(/ash-comment-review/);
		await expect(surface).toHaveCSS('cursor', /url\(/);
		await expect(comment.locator('.ash-icon-shape-comment-filled')).toBeVisible();
		await expect(surface).toHaveCSS('outline-style', 'solid');
		await page.keyboard.press('Enter');
		const input = panel.getByRole('textbox', { name: 'Comment text' });
		await expect(input).toBeVisible();
		await input.fill('Keep this frame');
		await input.press('Enter');
		await expect(canvas.getByRole('button', { name: /^Shape comments/ })).toHaveCount(1);
		await surface.click({ position: { x: 10, y: 10 } });
		await input.fill('Center here');
		await input.press('Enter');
		const marker = canvas.getByRole('button', { name: /^Comments at/ });
		await expect(marker).toBeVisible();
		await marker.click();
		await expect(panel).toContainText('Center here');
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');
		await expect(comment).toHaveAttribute('aria-pressed', 'false');
		await expect(surface).not.toHaveClass(/ash-comment-review/);
	});

	test('Design shape tools remember the choice and wait for activation before placing a single shape', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await openSessionsPage(page, 'multiHost');
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const viewport = canvas.locator('.ash-canvas-viewport');
		const tools = canvas.getByRole('toolbar', { name: 'Canvas tools' });
		const picker = tools.getByRole('button', { name: 'Shape tools', exact: true });
		const ellipse = tools.getByRole('button', { name: 'Ellipse', exact: true });
		const rectangle = tools.getByRole('button', { name: 'Rectangle', exact: true });
		const point = { x: 210, y: 170 };
		const grid = page.getByRole('toolbar', { name: 'Shape tools', exact: true });
		const option = (name: string) => grid.getByRole('button', { name, exact: true });
		await picker.click();
		await expect(grid.getByRole('button')).toHaveCount(10);
		await expect(option('Rectangle')).toBeFocused();
		await expect(option('Rounded rectangle').locator('.ash-canvas-shape-icon')).toBeVisible();
		await option('Ellipse').click();
		await expect(ellipse).toHaveAttribute('aria-pressed', 'false');
		await viewport.click({ position: point });
		await expect(viewport.locator('[data-shape-id]')).toHaveCount(0);

		await ellipse.click();
		await expect(ellipse).toHaveAttribute('aria-pressed', 'true');
		await expect(canvas).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(ellipse).toHaveAttribute('aria-pressed', 'false');
		await ellipse.click();
		await expect(viewport.locator('[data-shape-id]')).toHaveCount(0);
		await viewport.click({ position: point });
		const placed = viewport.locator('ellipse[data-shape-id]');
		await expect(placed).toHaveAttribute('cx', String(point.x));
		await expect(placed).toHaveAttribute('cy', String(point.y));
		await expect(placed).toHaveAttribute('rx', '60');
		await expect(placed).toHaveAttribute('ry', '40');
		await expect(ellipse).toHaveAttribute('aria-pressed', 'false');
		await viewport.click({ position: { x: 40, y: 40 } });
		await expect(viewport.locator('[data-shape-id]')).toHaveCount(1);
		await page.keyboard.press('ControlOrMeta+z');
		await expect(viewport.locator('[data-shape-id]')).toHaveCount(0);

		await ellipse.click();
		await picker.click();
		await expect(option('Ellipse')).toHaveAttribute('aria-pressed', 'true');
		await option('Rectangle').click();
		await expect(rectangle).toHaveAttribute('aria-pressed', 'true');
		await viewport.dragTo(viewport, { sourcePosition: point, targetPosition: { x: 310, y: 230 } });
		const box = viewport.locator('rect[data-shape-id]');
		await expect(box).toHaveAttribute('width', '100');
		await expect(box).toHaveAttribute('height', '60');
		await expect(rectangle).toHaveAttribute('aria-pressed', 'false');

		await picker.click();
		await page.keyboard.press('ArrowRight');
		await expect(option('Rounded rectangle')).toBeFocused();
		await page.keyboard.press('Enter');
		const rounded = tools.getByRole('button', { name: 'Rounded rectangle' });
		await expect(rounded).toHaveAttribute('aria-pressed', 'false');
		await expect(rounded.locator('.ash-canvas-shape-icon')).toBeVisible();
		await expect(viewport.locator('[data-shape-id]')).toHaveCount(1);
		await rounded.click();
		await viewport.click({ position: { x: 410, y: 150 } });
		await expect(viewport.locator('path[data-shape-id]')).toHaveAttribute('d', /C/);
		await expect(rounded).toHaveAttribute('aria-pressed', 'false');
	});

	test('Design frame choices stay centered above the toolbar and create a fitted frame from the keyboard', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1440, height: 900 });
		await openSessionsPage(page, 'multiHost');
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const choices = canvas.locator('.ash-design-frame-choices');
		const desktop = choices.getByRole('button', { name: 'Desktop' });
		const phone = choices.getByRole('button', { name: 'Phone' });
		await expect(choices.getByRole('button')).toHaveCount(6);
		const toolbar = canvas.locator('.ash-floating-toolbar:not(.ash-canvas-selection-toolbar)');
		await expect(toolbar.getByRole('button', { name: 'Preview HTML', exact: true })).toHaveCount(0);
		await expect(toolbar.getByRole('button', { name: 'Build with Agent', exact: true })).toHaveCount(0);
		await desktop.hover();
		await expect(desktop.locator('.ash-icon-add-large')).toBeVisible();
		await canvas.screenshot({ path: info.outputPath('design-first-frame.png') });
		const bounds = (await choices.boundingBox())!;
		const viewport = (await canvas.boundingBox())!;
		expect(bounds.x + bounds.width / 2).toBeCloseTo(viewport.x + viewport.width / 2, 0);
		await canvas.press('+');
		await canvas.press('ArrowRight');
		expect(await choices.boundingBox()).toEqual(bounds);
		await page.mouse.move(0, 0);
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await page.setViewportSize({ width: 760, height: 600 });
		await canvas.press('Tab');
		await expect(desktop).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(phone).toBeFocused();
		const size = page.getByRole('tooltip');
		await expect(size).toHaveText('390 × 844 px');
		const hint = (await canvas.locator('.ash-design-start p').boundingBox())!;
		expect((await size.boundingBox())!.y).toBeGreaterThanOrEqual(hint.y + hint.height);
		const landscape = (await choices.getByRole('button', { name: 'Landscape' }).boundingBox())!;
		expect(landscape.y).toBeGreaterThan((await phone.boundingBox())!.y);
		expect(landscape.y + landscape.height).toBeLessThan((await toolbar.boundingBox())!.y);
		await expect(toolbar.getByRole('button', { name: 'Code', exact: true })).toBeVisible();
		await expect(toolbar.getByRole('button', { name: 'Select (V)', exact: true })).toBeVisible();
		expect(await toolbar.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
		await canvas.screenshot({ path: info.outputPath('design-first-frame-narrow.png') });
		await page.keyboard.press('Enter');
		await expect(choices).toBeHidden();
		await expect(canvas).toBeFocused();
		const frame = canvas.locator('.ash-canvas-world svg[data-shape-id]');
		await expect(frame).toHaveAttribute('width', '390');
		await expect(frame).toHaveAttribute('height', '844');
		const placed = (await frame.boundingBox())!;
		const narrow = (await canvas.boundingBox())!;
		expect(placed.x + placed.width / 2).toBeCloseTo(narrow.x + narrow.width / 2, 0);
		expect(placed.y).toBeGreaterThanOrEqual(narrow.y);
		expect(placed.y + placed.height).toBeLessThan((await toolbar.boundingBox())!.y);
		await canvas.screenshot({ path: info.outputPath('design-first-frame-created.png') });
		await page.keyboard.press('Delete');
		await expect(frame).toHaveCount(0);
		await expect(choices.getByRole('button')).toHaveCount(6);
		await desktop.click();
		await expect(frame).toHaveAttribute('viewBox', '0 0 1440 1024');
		await expect(choices).toHaveCount(0);
		await expect(canvas).toBeFocused();
	});

	test('Design header plays the selected artboard and offers static artboards by name', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const header = page.locator('.ash-artifact-title-actions[data-toolbar-kind="design"]');
		const play = header.getByRole('button', { name: 'Play', exact: true });
		const choose = header.getByRole('button', { name: 'Choose artboard to play', exact: true });
		await expect(play).toBeDisabled();
		await expect(choose).toBeDisabled();
		await canvas.getByRole('button', { name: 'Phone', exact: true }).click();
		await expect(play).toBeEnabled();
		await choose.click();
		const menu = page.getByRole('menu');
		await expect(menu.getByText('Static artboards', { exact: true })).toHaveAttribute('role', 'presentation');
		await expect(menu.getByRole('menuitem')).toHaveCount(1);
		await page.screenshot({ path: info.outputPath('design-play-menu.png') });
		await page.keyboard.press('Home');
		const phone = menu.getByRole('menuitem', { name: 'Phone' });
		await expect(phone).toBeFocused();
		await phone.press('Enter');
		const preview = page.getByRole('region', { name: 'Play preview' });
		await expect(preview).toBeFocused();
		await expect(preview).not.toHaveClass(/on-canvas/);
		const bar = preview.locator('.ash-artifact-presentation-toolbar');
		await expect(bar.getByRole('button', { name: 'Restart flow' })).toBeVisible();
		await expect(bar.getByRole('button', { name: 'Next page' })).toHaveCount(0);
		await preview.screenshot({ path: info.outputPath('design-preview.png') });
		await bar.getByRole('button', { name: 'Close preview' }).click();
		await expect(preview).toBeHidden();
		await play.click();
		await expect(preview).toBeFocused();
		await page.keyboard.press('Escape');
		await canvas.press('ControlOrMeta+Enter');
		await expect(preview).toBeFocused();
		await page.keyboard.press('Escape');
		await canvas.getByRole('button', { name: 'Code', exact: true }).click();
		await canvas.getByRole('button', { name: 'Preview HTML', exact: true }).click();
		const source = canvas.getByRole('textbox', { name: 'Generated code' });
		const html = canvas.locator('iframe.ash-design-html-preview.ash-artifact-preview');
		await expect(source).toBeVisible();
		await expect(html).toBeVisible();
		await expect(html).toHaveAttribute('sandbox', 'allow-scripts');
		await expect(html).toHaveJSProperty('srcdoc', await source.inputValue());
		await expect(html.contentFrame().locator('[data-design-kind="frame"]')).toBeVisible();
		await expect(preview).toBeHidden();
		await expect(page.locator('.ash-artifact-presentation-toolbar:visible')).toHaveCount(0);
		await page.screenshot({ path: info.outputPath('design-html-preview.png') });
		await canvas.getByRole('button', { name: 'Design', exact: true }).click();
		await expect(html).toBeHidden();
		await expect(html).toHaveJSProperty('srcdoc', '');
	});

	test('Design keeps the artboard chooser in the header overflow and restores the split button', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const header = page.locator('.ash-artifact-title-actions[data-toolbar-kind="design"]');
		const play = header.getByRole('button', { name: 'Play', exact: true });
		const more = header.getByRole('button', { name: 'More Actions', exact: true });
		await expect(play).toBeDisabled();
		await header.evaluate(node => node.style.maxWidth = '64px');
		await more.click();
		const choose = page.getByRole('menuitem', { name: 'Choose artboard to play' });
		await expect(choose).toBeDisabled();
		await page.keyboard.press('Escape');
		await page.getByRole('region', { name: 'Design canvas' }).getByRole('button', { name: 'Phone', exact: true }).click();
		await more.click();
		await choose.press('ArrowRight');
		await page.getByRole('menuitem', { name: 'Phone', exact: true }).click();
		const preview = page.getByRole('region', { name: 'Play preview' });
		await expect(preview).toBeFocused();
		await preview.press('Escape');
		await header.evaluate(node => node.style.removeProperty('max-width'));
		await expect(play).toBeEnabled();
		await expect(header.getByRole('button', { name: 'Choose artboard to play' })).toBeEnabled();
	});

	test('Agent-created Design layers and rules play immediately and accept a revision in the open editor', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		const home = crypto.randomUUID(), details = crypto.randomUUID(), button = crypto.randomUUID();
		const label = crypto.randomUUID(), back = crypto.randomUUID(), visit = crypto.randomUUID(), leave = crypto.randomUUID();
		const create: CreateArtifactOperation = {
			type: 'createArtifact', kind: 'design', title: 'Plant shop',
			content: {
				type: 'canvas', edits: [
					{ type: 'add', id: details, parent: null, shape: { kind: 'frame', bounds: { x: 400, y: 0, width: 280, height: 180 }, fill: '#ffffff', clip: true } },
					{ type: 'artboard', id: details, name: 'Details' },
					{ type: 'add', id: back, parent: details, shape: { kind: 'text', bounds: { x: 24, y: 36, width: 180, height: 42 }, text: 'Return', fill: '#114422', font: 20 } },
					{ type: 'interaction', id: back, rule: leave, trigger: 'click', action: 'back' },
					{ type: 'add', id: home, parent: null, shape: { kind: 'frame', bounds: { x: 0, y: 0, width: 360, height: 540 }, fill: '#ffffff', clip: true } },
					{ type: 'artboard', id: home, name: 'Shop', flow: 'Browse' },
					{ type: 'add', id: button, parent: home, shape: { kind: 'frame', bounds: { x: 20, y: 180, width: 320, height: 52 }, fill: '#143f33', clip: true } },
					{ type: 'add', id: label, parent: button, shape: { kind: 'text', bounds: { x: 16, y: 12, width: 225, height: 28 }, text: 'View details', fill: '#ffffff', font: 18 } },
					{ type: 'interaction', id: button, rule: visit, trigger: 'click', action: 'navigate', destination: details },
				]
			},
		};
		const result = await page.evaluate(operation => window.ashSessionsIntegration.designSystemTool(operation), create) as { revision: string; };
		const read = await page.evaluate(() => window.ashSessionsIntegration.designSystemTool({ type: 'readBoundArtifact' })) as { content: string; };
		const document = JSON.parse(read.content);
		const layers = document.artifacts[document.artifactOrder[0]].objects;
		expect(layers[button].interactions).toMatchObject([{ id: visit, trigger: 'click', actions: [{ action: 'navigate', destination: details }] }]);
		expect(await page.evaluate(id => window.ashSessionsIntegration.openCanvasArtifact(id), document.documentId)).toBe(true);
		const play = page.locator('.ash-artifact-title-actions[data-toolbar-kind="design"]').getByRole('button', { name: 'Play', exact: true });
		const preview = page.getByRole('region', { name: 'Play preview' });
		const status = preview.getByRole('status');
		await play.click();
		await expect(status).toHaveText('Shop');
		await preview.getByRole('button', { name: /^View details/ }).click({ position: { x: 3, y: 8 } });
		await expect(status).toHaveText('Details');
		await preview.getByRole('button', { name: /^Return/ }).click();
		await expect(status).toHaveText('Shop');
		await page.keyboard.press('Escape');
		const edit = await page.evaluate(({ revision, button, label, details, visit, back, leave }) => window.ashSessionsIntegration.designSystemTool({
			type: 'editBoundCanvas', revision, edits: [
				{ type: 'update', id: label, fields: { text: 'Quick view' } },
				{ type: 'interaction', id: button, rule: visit, trigger: 'click', action: 'overlay', destination: details },
				{ type: 'interaction', id: back, rule: leave, trigger: 'click', action: 'close' },
			],
		}), { revision: result.revision, button, label, details, visit, back, leave });
		expect(edit).toMatchObject({ saved: true });
		await play.click();
		const quick = preview.getByRole('button', { name: /^Quick view/ });
		await quick.press('Enter');
		await expect(status).toHaveText('Details');
		await expect(preview.locator('[data-shape-id="' + button + '"]')).toBeVisible();
		await preview.getByRole('button', { name: /^Return/ }).click();
		await expect(quick).toBeVisible();
		await page.keyboard.press('Escape');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const layer = '[data-shape-id="' + button + '"]';
		const bounds = (await canvas.locator('.ash-canvas-world ' + layer).boundingBox())!;
		await page.mouse.click(bounds.x + bounds.width * 0.9, bounds.y + bounds.height / 2);
		const properties = page.locator('.ash-sessions-design-properties:visible');
		if (!await properties.isVisible()) await canvas.locator('.ash-canvas-object-toolbar').getByRole('button', { name: 'Shape properties' }).click();
		const interactions = properties.locator('.ash-interaction-properties');
		await interactions.locator('summary').click();
		const action = interactions.getByRole('combobox', { name: 'Action', exact: true });
		await expect(action).toHaveValue('overlay');
		await action.selectOption('navigate');
		await expect(interactions.getByRole('combobox', { name: 'Destination' })).toHaveValue(details);
		await play.click();
		await quick.click();
		await expect(status).toHaveText('Details');
		await expect(preview.locator(layer)).toHaveCount(0);
		await page.keyboard.press('Escape');
	});

	test('Design header plays the Window Garden prototype without selecting the menu target', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const source = await readFile('examples/design-prototypes/WindowGarden.ash');
		await page.evaluate(content => window.ashSessionsIntegration.chooseAshFile(content), Array.from(source));
		await canvas.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Open design' }).click();
		const header = page.locator('.ash-artifact-title-actions[data-toolbar-kind="design"]');
		const play = header.getByRole('button', { name: 'Play', exact: true });
		await expect(play).toBeEnabled();
		await play.press('ArrowDown');
		const menu = page.getByRole('menu');
		await expect(menu.getByRole('menuitem', { name: 'Sweet basil' })).toBeVisible();
		await expect(menu.getByRole('menuitem', { name: 'Care guide' })).toBeVisible();
		await page.screenshot({ path: info.outputPath('design-prototype-menu.png') });
		await menu.getByRole('menuitem', { name: 'Care guide' }).click();
		const preview = page.getByRole('region', { name: 'Play preview' });
		await expect(preview.getByRole('status')).toHaveText('Care guide');
		await page.keyboard.press('Escape');
		await play.click();
		await expect(preview.getByRole('status')).toHaveText('Sweet basil');
		const guide = (await preview.getByRole('button', { name: /^Care guide/ }).boundingBox())!;
		const controls = (await preview.locator('.ash-artifact-presentation-toolbar').boundingBox())!;
		expect(guide.y + guide.height).toBeLessThanOrEqual(controls.y);
		await page.screenshot({ path: info.outputPath('design-prototype-start.png') });
		const add = preview.getByRole('button', { name: /^Add to cart/ });
		await add.click();
		await expect(preview.getByRole('status')).toHaveText('Shopping cart');
		await page.screenshot({ path: info.outputPath('design-prototype-cart.png') });
		await preview.getByRole('button', { name: /^Keep browsing/ }).click();
		await add.click();
		await preview.getByRole('button', { name: /^Confirm pickup/ }).click();
		await expect(preview.getByRole('status')).toHaveText('Pickup');
		await preview.getByRole('button', { name: /^Back to shop/ }).click();
		await expect(add).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(preview).toBeHidden();
	});

	test('Design frame choices have Chinese labels and remain usable in a short high-contrast window', async () => {
		const { page, info } = browserTests;
		await page.setViewportSize({ width: 1560, height: 900 });
		await openSessionsPage(page, 'multiHost&locale=zh-CN');
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: '设计画布' });
		const choices = canvas.getByRole('group', { name: '选择首个画板的尺寸。' });
		await expect(choices.locator('.ash-button-label')).toHaveText(['桌面端', '手机', '美式信纸', '正方形', '竖版', '横版']);
		await canvas.screenshot({ path: info.outputPath('design-first-frame-zh.png') });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await page.setViewportSize({ width: 900, height: 400 });
		const square = choices.getByRole('button', { name: '正方形' });
		await expect(square).toHaveAccessibleDescription('1080 × 1080 px');
		await expect(square).toBeInViewport({ ratio: 1 });
		await canvas.screenshot({ path: info.outputPath('design-first-frame-compact.png') });
		await square.click();
		await expect(choices).toBeHidden();
		await expect(canvas.locator('.ash-canvas-world svg[data-shape-id]')).toHaveAttribute('viewBox', '0 0 1080 1080');
		await page.getByRole('button', { name: '选择要播放的画板' }).click();
		const menu = page.getByRole('menu');
		await expect(menu.getByRole('menuitem')).toHaveCount(1);
		await expect(menu.getByRole('menuitem', { name: '正方形' })).toBeVisible();
	});
});
