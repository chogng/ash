import { languagePackCatalog as chineseCatalog } from '../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import { TAB_CLOSE_ACTION_ID, TabList, type TabListItem } from '../../browser/ui/tablist/tabList.js';
import { scheduleAtNextAnimationFrame } from '../../browser/scheduler.js';
import type { IAction } from '../../common/actions.js';
import { registerLxicon } from '../../common/lxiconsUtil.js';
import { resetNlsResolver, setNlsMessages } from '../../../nls.js';
import { toDisposable } from '../../common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../common/utils.js';

const customCloseIcon = registerLxicon('tablist-test-close', { fontCharacter: 'A' });

suite('TabList incremental updates', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('refresh preserves the manually focused tab, its tab stop and overflow position', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using tabs = new TabList<string>(dom.window.document.body, {
				ariaLabel: 'Documents',
				onActivate: () => { },
			});
			const items = [tab('first'), tab('second'), tab('third')];
			assert.ok(tabs.scrollable);
			const viewport = tabs.scrollable.scrollableElement;
			installMetrics(viewport, { width: 100, height: 24, scrollWidth: 300, scrollHeight: 24 });
			viewport.getBoundingClientRect = () => rect(0, 0, 100, 24);
			tabs.setTabs(items, 'first');
			const buttons = [...tabs.element.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
			buttons.forEach((button, index) => {
				button.parentElement!.getBoundingClientRect = () =>
					rect(index * 100 - viewport.scrollLeft, 0, index * 100 + 100 - viewport.scrollLeft, 24);
			});
			tabs.focusSelected();
			assert.equal(dom.window.document.activeElement, buttons[0]);
			buttons[0]!.dispatchEvent(keyboardEvent(dom.window, 'End'));
			assert.equal(viewport.scrollLeft, 200);
			tabs.setTabs(
				items.map(item => ({ ...item })),
				'first',
			);
			await new Promise<void>(resolve => {
				const frame = scheduleAtNextAnimationFrame(dom.window as unknown as Window, () => {
					frame.dispose();
					resolve();
				});
			});
			assert.equal(dom.window.document.activeElement, buttons[2]);
			assert.deepEqual(
				buttons.map(button => button.tabIndex),
				[-1, -1, 0],
			);
			assert.equal(viewport.scrollLeft, 200, 'Refreshing must not scroll the keyboard-focused tab out of view');
			assert.equal(buttons[0]!.getAttribute('aria-selected'), 'true');
		} finally {
			dom.window.close();
		}
	});

	test('an editor opened during pointer activation gets its tab stop with the updated row', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using tabs = new TabList<string>(dom.window.document.body, { ariaLabel: 'Documents', onActivate: () => { } });
			tabs.setTabs([tab('first'), tab('next')], 'first');
			const first = tabs.element.querySelector('#first-tab')!;
			const pointer = (type: string) => {
				const event = new dom.window.MouseEvent(type, { bubbles: true, button: 0 });
				Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 1 } });
				return event;
			};
			first.dispatchEvent(pointer('pointerdown'));
			tabs.setTabs([tab('first'), tab('next')], 'next');
			assert.equal(tabs.element.querySelector('#next-tab')?.getAttribute('aria-selected'), 'true');
			tabs.setTabs([tab('first'), tab('second')], 'second');
			tabs.setTabs([tab('first'), tab('third')], 'third');
			assert.equal(tabs.element.querySelector('#third-tab'), null);
			assert.ok(tabs.element.querySelector('#next-tab'));
			first.dispatchEvent(pointer('pointercancel'));
			await Promise.resolve();
			assert.equal(tabs.element.querySelector('#second-tab'), null);
			assert.equal(tabs.element.querySelector('#third-tab')?.getAttribute('tabindex'), '0');
			tabs.focusSelected();
			assert.equal(dom.window.document.activeElement, tabs.element.querySelector('#third-tab'));
		} finally {
			dom.window.close();
		}
	});

	test('closing a focused tab hands focus to the remaining tab without stealing external focus', () => {
		const dom = new JSDOM('<!doctype html><body><input></body>');
		try {
			using tabs = new TabList<string>(dom.window.document.body, {
				ariaLabel: 'Documents',
				onActivate: () => { },
				onClose: () => tabs.setTabs([tab('first')], 'first'),
			});
			tabs.setTabs([tab('first'), tab('second')], 'second');
			const second = tabs.element.querySelector<HTMLButtonElement>('#second-tab')!;
			second.focus();
			second.dispatchEvent(keyboardEvent(dom.window, 'Delete'));
			assert.equal(dom.window.document.activeElement, tabs.element.querySelector('#first-tab'));
			const input = dom.window.document.querySelector('input')!;
			input.focus();
			tabs.setTabs([tab('third')], 'third');
			assert.equal(dom.window.document.activeElement, input);
		} finally {
			dom.window.close();
		}
	});

	test('toolbar updates retain custom actions and focus while refreshing close metadata', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using tabs = new TabList<string>(dom.window.document.body, {
				ariaLabel: 'Documents',
				onActivate: () => { },
				onClose: () => { },
			});
			const pin: IAction = { id: 'pin', label: 'Pin', tooltip: 'Pin', enabled: true, run: () => { } };
			const item = { ...tab('first'), actions: { ariaLabel: 'File actions', items: [pin] } };
			tabs.setTabs([item], 'first');
			const toolbar = tabs.element.querySelector('.ash-tab-actions')!;
			const pinButton = toolbar.querySelector<HTMLButtonElement>('[data-action-id="pin"] button')!;
			pinButton.focus();
			tabs.setTabs(
				[{ ...item, label: 'Renamed', actions: { ...item.actions, ariaLabel: 'Renamed actions' } }],
				'first',
			);
			assert.equal(tabs.element.querySelector('.ash-tab-actions'), toolbar);
			assert.equal(dom.window.document.activeElement, pinButton);
			assert.equal(toolbar.getAttribute('aria-label'), 'Renamed actions');
			toolbar.querySelector<HTMLButtonElement>('.ash-tab-close-action button')!.focus();
			tabs.setTabs([{ ...item, label: 'Renamed again', closeActionTooltip: 'Close shortcut' }], 'first');
			const close = toolbar.querySelector<HTMLButtonElement>('.ash-tab-close-action button')!;
			assert.equal(dom.window.document.activeElement, close);
			assert.equal(close.getAttribute('aria-label'), 'Close Renamed again');
			assert.equal(close.title, 'Close shortcut');
		} finally {
			dom.window.close();
		}
	});

	test('reordering a tab preserves focus on its nested close button', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using tabs = new TabList<string>(dom.window.document.body, {
				ariaLabel: 'Documents',
				onActivate: () => { },
				onClose: () => { },
			});
			const items = [tab('first'), tab('second')];
			tabs.setTabs(items, 'second');
			const close = tabs.element.querySelector<HTMLButtonElement>(
				'[data-action-id="second"] .ash-tab-close-action button',
			)!;
			close.focus();
			tabs.setTabs([...items].reverse(), 'second');
			assert.equal(dom.window.document.activeElement, close);
		} finally {
			dom.window.close();
		}
	});

	test('custom tab controls stay mounted across activation and rename until their tab is removed', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			const mounted: string[] = [], disposed: string[] = [], activated: string[] = [];
			using tabs = new TabList<string>(dom.window.document.body, {
				ariaLabel: 'Documents', onActivate: id => activated.push(id),
				renderTab(container, button, action, store) {
					mounted.push(action.id);
					container.append(button);
					store.add(toDisposable(() => disposed.push(action.id)));
					return () => { button.dataset.selectedLabel = action.checked ? action.label : ''; };
				},
			});
			const first = tab('first'), second = tab('second');
			tabs.setTabs([first, second], first.id);
			tabs.focusSelected();
			const button = tabs.element.querySelector<HTMLButtonElement>('#first-tab')!;
			assert.equal(button.dataset.selectedLabel, 'first');
			assert.equal(button.getAttribute('aria-controls'), 'first-panel');
			button.dispatchEvent(keyboardEvent(dom.window, 'ArrowRight'));
			const next = tabs.element.querySelector<HTMLButtonElement>('#second-tab')!;
			next.click();
			assert.deepEqual(activated, [second.id]);
			tabs.setTabs([first, second], second.id);
			tabs.setTabs([first, { ...second, label: 'Renamed' }], second.id);
			assert.equal(dom.window.document.activeElement, next);
			assert.equal(button.dataset.selectedLabel, '');
			assert.equal(next.dataset.selectedLabel, 'Renamed');
			assert.deepEqual(mounted, [first.id, second.id]);
			assert.deepEqual(disposed, []);
			tabs.setTabs([second], second.id);
			assert.deepEqual(disposed, [first.id]);
		} finally {
			dom.window.close();
		}
	});

	test('removing the focused primary action returns focus to its tab', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using tabs = new TabList<string>(dom.window.document.body, {
				ariaLabel: 'Documents',
				onActivate: () => { },
			});
			const primaryAction: IAction = {
				id: 'archive',
				label: 'Archive',
				tooltip: 'Archive',
				enabled: true,
				run: () => { },
			};
			tabs.setTabs([{ ...tab('first'), primaryAction }], 'first');
			tabs.element.querySelector<HTMLButtonElement>('.ash-tab-primary-action button')!.focus();
			tabs.setTabs([tab('first')], 'first');
			assert.equal(tabs.element.querySelector('.ash-tab-actions'), null);
			assert.equal(dom.window.document.activeElement, tabs.element.querySelector('#first-tab'));
		} finally {
			dom.window.close();
		}
	});

	test('equivalent snapshots do not mutate tabs and selection leaves other tabs untouched', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using tabs = new TabList<string>(dom.window.document.body, {
				ariaLabel: 'Categories',
				onActivate: () => { },
			});
			const items = [tab('first'), tab('second'), tab('third')];
			tabs.setTabs(items, 'first');
			const group = tabs.element.querySelector('[role="tablist"]')!;
			const [first, second, third] = group.querySelectorAll<HTMLButtonElement>('[role="tab"]');
			const observer = new dom.window.MutationObserver(() => { });
			using observation = toDisposable(() => observer.disconnect());
			observer.observe(group, { attributes: true, childList: true, subtree: true });
			tabs.setTabs(
				items.map(item => ({ ...item })),
				'first',
			);
			assert.deepEqual(
				observer.takeRecords(),
				[],
				'Equivalent item objects must not rewrite DOM attributes or content',
			);
			tabs.setTabs(
				items.map(item => ({ ...item })),
				'second',
			);
			const mutations = observer.takeRecords();
			assert.ok(mutations.length > 0);
			assert.ok(
				mutations.every(
					mutation =>
						mutation.type === 'attributes' &&
						['class', 'aria-selected', 'tabindex'].includes(mutation.attributeName!),
				),
			);
			assert.ok(
				mutations.every(mutation => !third!.parentElement!.contains(mutation.target)),
				'An unrelated tab needs no DOM updates',
			);
			assert.deepEqual(
				[first!.getAttribute('aria-selected'), second!.getAttribute('aria-selected')],
				['false', 'true'],
			);
			assert.deepEqual([first!.tabIndex, second!.tabIndex, third!.tabIndex], [-1, 0, -1]);
			tabs.setTabs(items, 'second', new Set(['second', 'third']));
			assert.equal(third!.getAttribute('aria-selected'), 'true');
			assert.equal(third!.parentElement!.classList.contains('checked'), false);
		} finally {
			dom.window.close();
		}
	});

	test('retained tabs still update and clear label, tooltip, state and ARIA metadata', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using tabs = new TabList<string>(dom.window.document.body, {
				ariaLabel: 'Documents',
				onActivate: () => { },
			});
			const initial = tab('first');
			tabs.setTabs([initial], 'first');
			const button = tabs.element.querySelector<HTMLButtonElement>('[role="tab"]')!;
			const changed = {
				...initial,
				label: 'Renamed',
				description: 'Folder',
				tooltip: 'New tooltip',
				ariaLabel: 'Renamed document',
				ariaDescription: 'Unsaved',
				tabId: 'renamed-tab',
				panelId: 'renamed-panel',
				state: 'dirty',
				preview: true,
			};
			tabs.setTabs([changed], 'first');
			assert.equal(tabs.element.querySelector('#renamed-tab'), button);
			assert.equal(button.querySelector('.ash-icon-label-text')!.textContent, 'Renamed');
			assert.equal(button.title, 'New tooltip');
			assert.equal(button.getAttribute('aria-label'), 'Renamed document');
			assert.equal(button.getAttribute('aria-description'), 'Unsaved');
			assert.equal(button.getAttribute('aria-controls'), 'renamed-panel');
			assert.equal(button.parentElement!.dataset.state, 'dirty');
			tabs.setTabs([{ ...initial, panelId: undefined }], 'first');
			assert.equal(button.id, initial.tabId);
			assert.equal(button.title, '');
			tabs.setPresentation('underline');
			assert.equal(button.title, '');
			tabs.setTabs([{ ...initial, tooltip: initial.label }], 'first');
			assert.equal(button.title, '');
			tabs.setTabs([{ ...initial, tooltip: 'Extra details' }], 'first');
			assert.equal(button.title, 'Extra details');
			tabs.setTabs([{ ...initial, panelId: undefined }], 'first');
			assert.equal(button.title, '');
			tabs.setPresentation('navigation');
			assert.equal(button.title, '');
			assert.equal(button.getAttribute('aria-label'), initial.label);
			assert.equal(button.getAttribute('aria-description'), null);
			assert.equal(button.getAttribute('aria-controls'), null);
			assert.equal(button.parentElement!.dataset.state, undefined);
			assert.equal(button.parentElement!.classList.contains('preview'), false);
		} finally {
			dom.window.close();
		}
	});
});

suite('TabList rendered layout', () => {
	const browser = useBrowserTests();

	test('fit tabs keep short labels at natural width and compress the longest labels together before overflow', async () => {
		const { page } = browser;
		await page.goto('/tablist.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const row = page.locator('#fit');
		const resize = (width: number) => row.evaluate((element, width) => { element.style.width = `${width}px`; }, width);
		const widths = () => row.locator('.ash-tab').evaluateAll(tabs => tabs.map(tab => tab.getBoundingClientRect().width));
		const natural = await widths();
		expect(natural[0]).toBeLessThan(90);
		expect(natural.slice(2)).toEqual([240, 240]);

		await resize(520);
		const compressed = await widths();
		expect(compressed.slice(0, 2)).toEqual(natural.slice(0, 2));
		expect(compressed[2]).toBeLessThan(240);
		expect(compressed[2]).toBeGreaterThan(112);
		expect(compressed[2]).toBeCloseTo(compressed[3]!, 1);
		await expect(row.locator('.ash-overflow-action')).toHaveCount(0);

		await resize(180);
		await expect(row.locator('.ash-overflow-action')).toBeVisible();
		await expect(row.getByRole('tab', { selected: true })).toHaveText('An even longer document title that reaches the width limit');
		await resize(800);
		await expect.poll(widths).toEqual(natural);
		await expect(row.locator('.ash-overflow-action')).toHaveCount(0);
	});

	for (const presentation of ['inset', 'flush'] as const)
		for (const count of [1, 3]) {
			test(`keeps the last tab's drop feedback through trailing whitespace (${presentation}, ${count} tabs)`, async () => {
				const { page } = browser;
				await page.goto('/tablist.html');
				await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
				await page.evaluate(({ count, presentation }) => window.ashTabListIntegration.documentTabs(count, presentation), { count, presentation });
				const strip = page.locator('#document .ash-tab-list');
				const tabs = strip.getByRole('tab');
				const source = tabs.filter({ hasText: 'File 0' });
				const last = tabs.filter({ hasText: `File ${count - 1}` }).locator('..');
				const viewport = (await strip.boundingBox())!;
				const sourceBounds = (await source.boundingBox())!;
				const lastBounds = (await last.boundingBox())!;
				const trailingX = lastBounds.x + lastBounds.width + 40;
				expect(trailingX).toBeLessThan(viewport.x + viewport.width);
				const blankIsDropTarget = await strip.getByRole('tablist').evaluate((element, point) =>
					element.contains(element.ownerDocument.elementFromPoint(point.x, point.y)),
					{ x: trailingX, y: lastBounds.y + lastBounds.height / 2 },
				);
				expect(blankIsDropTarget, 'The trailing whitespace must participate in the tab row hit area').toBe(true);
				await page.mouse.move(sourceBounds.x + sourceBounds.width / 2, sourceBounds.y + sourceBounds.height / 2);
				await page.mouse.down();
				try {
					await page.mouse.move(sourceBounds.x + sourceBounds.width / 2 + 12, sourceBounds.y + sourceBounds.height / 2, { steps: 4 });
					await expect(source.locator('..')).toHaveClass(/ash-dnd-dragging/u);
					await page.mouse.move(lastBounds.x + lastBounds.width - 3, lastBounds.y + lastBounds.height / 2, { steps: 8 });
					await page.mouse.move(lastBounds.x + lastBounds.width - 3, lastBounds.y + lastBounds.height / 2);
					await expect(last).toHaveClass(/ash-dnd-drop-after/u);
					await page.mouse.move(trailingX, lastBounds.y + lastBounds.height / 2, { steps: 4 });
					await page.mouse.move(trailingX, lastBounds.y + lastBounds.height / 2);
					await expect(last).toHaveClass(/ash-dnd-drop-after/u);
				} finally {
					await page.mouse.up();
				}
				await expect(tabs).toHaveText(count === 1 ? ['File 0'] : ['File 1', 'File 2', 'File 0']);
				await expect(strip.locator('.ash-dnd-dragging, .ash-dnd-drop-before, .ash-dnd-drop-after')).toHaveCount(0);
			});
		}

	for (const edge of ['first', 'last'] as const) {
		test(`keeps the ${edge} insertion marker inside the viewport at the overflow boundary`, async () => {
			const { page } = browser;
			await page.goto('/tablist.html');
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.evaluate(() => window.ashTabListIntegration.documentTabs(6, 'flush'));
			const strip = page.locator('#document .ash-tab-list');
			const tabs = strip.getByRole('tab');
			await (edge === 'first' ? tabs.first() : tabs.last()).focus();
			const source = tabs.nth(edge === 'first' ? 1 : 4);
			const last = (edge === 'first' ? tabs.first() : tabs.last()).locator('..');
			const sourceBounds = (await source.boundingBox())!;
			const lastBounds = (await last.boundingBox())!;
			await page.mouse.move(sourceBounds.x + sourceBounds.width / 2, sourceBounds.y + sourceBounds.height / 2);
			await page.mouse.down();
			try {
				await page.mouse.move(sourceBounds.x + sourceBounds.width / 2 + 12, sourceBounds.y + sourceBounds.height / 2, { steps: 4 });
				await expect(source.locator('..')).toHaveClass(/ash-dnd-dragging/u);
				const targetX = edge === 'first' ? lastBounds.x + 3 : lastBounds.x + lastBounds.width - 3;
				await page.mouse.move(targetX, lastBounds.y + lastBounds.height / 2, { steps: 8 });
				await page.mouse.move(targetX, lastBounds.y + lastBounds.height / 2);
				await expect(last).toHaveClass(edge === 'first' ? /ash-dnd-drop-before/u : /ash-dnd-drop-after/u);
				const geometry = await last.evaluate((element, edge) => {
					const bounds = element.getBoundingClientRect();
					const viewport = element.closest('.ash-scrollbar-viewport')!.getBoundingClientRect();
					const marker = getComputedStyle(element, '::before');
					const markerWidth = parseFloat(marker.width);
					const markerLeft = edge === 'first' ? bounds.left + parseFloat(marker.left) : bounds.right - parseFloat(marker.right) - markerWidth;
					return { markerLeft, markerRight: markerLeft + markerWidth, markerWidth, viewportLeft: viewport.left, viewportRight: viewport.right };
				}, edge);
				expect(geometry.markerWidth).toBe(2);
				expect(geometry.markerLeft).toBeGreaterThanOrEqual(geometry.viewportLeft);
				expect(geometry.markerRight).toBeLessThanOrEqual(geometry.viewportRight);
			} finally {
				await page.mouse.up();
			}
			await expect(tabs).toHaveText(edge === 'first' ? ['File 1', 'File 0', 'File 2', 'File 3', 'File 4', 'File 5'] : ['File 0', 'File 1', 'File 2', 'File 3', 'File 5', 'File 4']);
		});
	}

	test('shows the dragging cursor only during a drag, not when opening a context menu', async () => {
		const { page } = browser;
		await page.goto('/tablist.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const tab = page.locator('#document').getByRole('tab');
		const source = tab.locator('..');
		await expect(source).toHaveAttribute('draggable', 'true');
		for (const button of ['right', 'left', 'middle'] as const) {
			await tab.hover();
			await page.mouse.down({ button });
			try {
				await expect(tab).toHaveCSS('cursor', 'pointer');
				await expect(source).not.toHaveClass(/ash-dnd-dragging/u);
			} finally {
				await page.mouse.up({ button });
			}
			await expect(tab).toHaveCSS('cursor', 'pointer');
		}
		await source.dispatchEvent('dragstart', { dataTransfer: await page.evaluateHandle(() => new DataTransfer()) });
		await expect(source).toHaveClass(/ash-dnd-dragging/u);
		await expect(tab).toHaveCSS('cursor', 'grabbing');
		await source.dispatchEvent('dragend');
		await expect(source).not.toHaveClass(/ash-dnd-dragging/u);
		await expect(tab).toHaveCSS('cursor', 'pointer');
	});

	test('tabs center the compact menu indicator without resizing the trigger', async () => {
		const { page } = browser;
		await page.goto('/tablist.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => {
			window.ashTabListIntegration.categoryActions(true, true);
		});
		const trigger = page.getByRole('button', { name: 'Preview action' });
		await expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
		const icon = trigger.locator('.ash-icon');
		await expect(icon).toHaveAttribute('data-ash-icon-id', 'chevron-down-compact');
		await trigger.hover();
		const button = (await trigger.boundingBox())!;
		const glyph = (await icon.boundingBox())!;
		expect([glyph.width, glyph.height]).toEqual([12, 12]);
		expect(button.width).toBeGreaterThan(glyph.width);
		expect(glyph.x + glyph.width / 2).toBeCloseTo(button.x + button.width / 2);
		expect(glyph.y + glyph.height / 2).toBeCloseTo(button.y + button.height / 2);
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`centers actionless labels at their content width across presentations (${locale})`, async () => {
			const { page } = browser;
			await page.goto(`/tablist.html?locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const tabs = page.locator('#categories').getByRole('tab');
			for (const presentation of ['inset', 'flush', 'navigation', 'underline'] as const) {
				await page.evaluate(value => window.ashTabListIntegration.presentation(value), presentation);
				if (presentation === 'underline') {
					await tabs.nth(1).hover();
					await expect(tabs.nth(1).locator('..')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				}
				for (const tab of await tabs.all()) {
					const geometry = await tab.evaluate(element => {
						const bounds = element.getBoundingClientRect();
						const label = element.querySelector('.ash-icon-label')!.getBoundingClientRect();
						const style = getComputedStyle(element);
						return {
							centerOffset: label.left + label.width / 2 - bounds.left - bounds.width / 2,
							verticalOffset: label.top + label.height / 2 - bounds.top - bounds.height / 2,
							width: bounds.width,
							contentWidth: label.width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight),
						};
					});
					expect(Math.abs(geometry.centerOffset), presentation).toBeLessThanOrEqual(1);
					expect(Math.abs(geometry.verticalOffset), presentation).toBeLessThanOrEqual(1);
					expect(geometry.width, presentation).toBeCloseTo(geometry.contentWidth, 1);
				}
				expect((await tabs.first().boundingBox())!.width).toBeLessThan(64);
				expect((await tabs.last().boundingBox())!.width).toBeGreaterThan(180);
			}
			await page.evaluate(() => window.ashTabListIntegration.presentation('inset'));
			await page.evaluate(() =>
				window.ashTabListIntegration.sizing({ mode: 'fixed', minWidth: 120, maxWidth: 120 }),
			);
			const fixedBounds = (await tabs.first().boundingBox())!;
			const fixedLabel = (await tabs.first().locator('.ash-icon-label').boundingBox())!;
			expect(fixedBounds.width).toBe(120);
			expect(fixedLabel.x + fixedLabel.width / 2).toBeCloseTo(fixedBounds.x + fixedBounds.width / 2, 1);
			await page.evaluate(() => window.ashTabListIntegration.categoryActions(true));
			await expect(tabs.first()).toHaveCSS('justify-content', 'flex-start');
			const action = page.locator('#categories').getByRole('button', { name: 'Preview action' });
			await action.focus();
			await page.evaluate(() => window.ashTabListIntegration.categoryActions(false));
			await expect(action).toHaveCount(0);
			await expect(tabs.first()).toBeFocused();
			await expect(tabs.first()).toHaveCSS('justify-content', 'center');
			const documentTab = page.locator('#document').getByRole('tab');
			await expect(documentTab).toHaveCSS('justify-content', 'flex-start');
			const documentBounds = (await documentTab.locator('..').boundingBox())!;
			const closeBounds = (await page.locator('#document .ash-tab-close-action').boundingBox())!;
			expect(documentBounds.width).toBe(120);
			expect(closeBounds.x + closeBounds.width).toBeLessThanOrEqual(documentBounds.x + documentBounds.width);
		});
	}

	for (const locale of ['en', 'zh-CN'])
		test(`owns label geometry, overflow and interaction without changing document tabs (${locale})`, async () => {
			const { page } = browser;
			await page.goto(`/tablist.html?locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const root = page.locator('#navigation > .ash-tab-list');
			const tabs = root.getByRole('tab');
			await expect(root.getByRole('tablist')).toHaveAccessibleName('Categories');
			const documentTab = page.locator('#document').getByRole('tab');
			await expect(documentTab).toHaveCSS('font-weight', '600');
			await expect(documentTab).toHaveCSS('height', '24px');
			await expect(documentTab.locator('..')).toHaveCSS('border-radius', '4px');
			await expect(documentTab.locator('..')).toHaveCSS('width', '120px');
			for (const tab of await tabs.all()) {
				await expect(tab).toHaveCSS('font-size', '14px');
				await expect(tab).toHaveCSS('font-weight', '400');
				await expect(tab).toHaveCSS('height', '28px');
				await expect(tab).toHaveCSS('padding-left', '12px');
				await expect(tab).toHaveCSS('padding-right', '12px');
				await expect(tab).toHaveCSS('border-radius', '8px');
			}
			const group = (await root.boundingBox())!;
			const first = (await tabs.first().boundingBox())!;
			const last = (await tabs.last().boundingBox())!;
			expect(first.x).toBeCloseTo(group.x, 1);
			expect(last.x + last.width).toBeCloseTo(group.x + group.width, 1);
			expect((await tabs.nth(1).boundingBox())!.width).toBeGreaterThan(first.width);
			for (const theme of ['light', 'dark', 'hcDark', 'hcLight'] as const) {
				await page.evaluate(theme => window.ashTabListIntegration.theme(theme), theme);
				await tabs.first().click();
				await tabs.nth(1).hover();
				await expect(tabs.nth(1).locator('..')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				await tabs.first().press('ArrowRight');
				await expect(tabs.nth(1)).toBeFocused();
				await expect(tabs.nth(1)).toHaveCSS('outline-style', 'solid');
				await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
				await tabs.nth(1).press('Enter');
				await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
				await expect(tabs.nth(1).locator('..')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				if (theme.startsWith('hc')) {
					await expect(tabs.nth(1).locator('..')).not.toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
				}
			}
			await page.locator('#navigation').evaluate(element => {
				element.style.width = '120px';
			});
			expect((await root.boundingBox())!.width).toBeLessThanOrEqual(120);
			await tabs.nth(1).press('End');
			await expect(tabs.last()).toBeFocused();
			await expect
				.poll(() => root.locator('.ash-scrollbar-viewport').evaluate(element => element.scrollLeft))
				.toBeGreaterThan(0);
			await page.evaluate(async () => {
				window.ashTabListIntegration.refresh();
				await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			});
			await expect(tabs.last()).toBeFocused();
			await expect(tabs.last()).toHaveAttribute('tabindex', '0');
			await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
			const visible = (await root.boundingBox())!;
			const focused = (await tabs.last().boundingBox())!;
			expect(focused.x + focused.width).toBeLessThanOrEqual(visible.x + visible.width + 1);
			await tabs.last().press('Home');
			await expect(tabs.first()).toBeFocused();
			await expect
				.poll(() => root.locator('.ash-scrollbar-viewport').evaluate(element => element.scrollLeft))
				.toBe(0);
		});
});

test('TabList owns manual selection semantics and roving focus', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const activations: string[] = [];
	const tabList = new TabList(dom.window.document.body, {
		ariaLabel: 'Documents',
		onActivate: (value: string) => activations.push(value),
	});
	const tabs = [tab('first'), tab('second')];
	tabList.setTabs(tabs, 'first');
	dom.window.document.body.append(tabList.element);
	const elements = tabList.element.querySelectorAll<HTMLButtonElement>("[role='tab']");
	const tablist = tabList.element.querySelector<HTMLElement>("[role='tablist']");
	assert.equal(tabList.element.dataset.scrollDirection, 'horizontal');
	assert.equal(tabList.element.classList.contains('ash-tab-list-flush'), true);
	assert.equal(tabList.element.querySelector('.ash-scrollbar-track-vertical')?.hasAttribute('hidden'), true);
	const first = elements[0];
	const second = elements[1];
	assert.ok(first);
	assert.ok(second);
	assert.equal(tablist?.getAttribute('role'), 'tablist');
	assert.equal(tablist?.getAttribute('aria-label'), 'Documents');
	assert.deepEqual(
		[...(tablist?.children ?? [])].map(container => container.getAttribute('role')),
		['presentation', 'presentation'],
	);
	assert.deepEqual(
		[...(tablist?.children ?? [])].map(container => container.firstElementChild?.getAttribute('role')),
		['tab', 'tab'],
	);
	assert.deepEqual(
		[...elements].map(element => element.getAttribute('aria-selected')),
		['true', 'false'],
	);
	assert.deepEqual(
		[...tabList.element.querySelectorAll('.ash-tab')].map(element => element.classList.contains('checked')),
		[true, false],
	);
	assert.deepEqual(
		[...elements].map(element => element.tabIndex),
		[0, -1],
	);
	assert.equal(first.getAttribute('aria-controls'), 'first-panel');

	first.focus();
	first.dispatchEvent(keyboardEvent(dom.window, 'ArrowRight'));
	assert.equal(dom.window.document.activeElement, second);
	assert.equal(second.getAttribute('aria-selected'), 'false');
	assert.deepEqual(activations, []);
	second.click();
	assert.deepEqual(activations, ['second']);

	tabList.setTabs(tabs, 'second');
	assert.deepEqual(
		[...tabList.element.querySelectorAll<HTMLElement>("[role='tab']")].map(element =>
			element.getAttribute('aria-selected'),
		),
		['false', 'true'],
	);
	assert.deepEqual(
		[...tabList.element.querySelectorAll('.ash-tab')].map(element => element.classList.contains('checked')),
		[false, true],
	);

	tabList.dispose();
	dom.window.close();
});

test('TabList retains label targets and focus while selection, state and order change', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const activated: string[] = [];
		const closed: string[] = [];
		using tabs = new TabList(dom.window.document.body, {
			ariaLabel: 'Documents',
			onActivate: (value: string) => activated.push(value),
			onClose: value => closed.push(value),
		});
		const first = tab('first');
		const second = tab('second');
		tabs.setTabs([first, second], 'second');
		const label = tabs.element.querySelector<HTMLButtonElement>('#first-tab')!;
		const text = label.querySelector('.ash-icon-label-text')!.firstElementChild;
		label.focus();
		tabs.setTabs([{ ...second }, { ...first, value: 'updated', preview: true, state: 'dirty' }], 'first');
		assert.equal(tabs.element.querySelector('#first-tab'), label);
		assert.equal(label.querySelector('.ash-icon-label-text')!.firstElementChild, text);
		assert.equal(dom.window.document.activeElement, label);
		assert.deepEqual(
			[
				label.getAttribute('aria-selected'),
				label.closest('.ash-tab')?.classList.contains('preview'),
				label.closest<HTMLElement>('.ash-tab')?.dataset.state,
			],
			['true', true, 'dirty'],
		);
		label.click();
		label.closest('.ash-tab')!.querySelector<HTMLButtonElement>('.ash-tab-close-action button')!.click();
		assert.deepEqual({ activated, closed }, { activated: ['updated'], closed: ['updated'] });
		tabs.setTabs([first], 'first');
		assert.equal(tabs.element.querySelector('#first-tab'), label);
		assert.equal(label.closest<HTMLElement>('.ash-tab')?.dataset.state, undefined);
	} finally {
		dom.window.close();
	}
});

test('TabList exposes its ActionBar edge treatment as a presentation', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const tabList = new TabList<string>(dom.window.document.body, {
		ariaLabel: 'Inset tabs',
		presentation: 'inset',
		onActivate: () => undefined,
	});
	assert.equal(tabList.element.classList.contains('ash-tab-list-inset'), true);
	tabList.setPresentation('flush');
	assert.equal(tabList.element.classList.contains('ash-tab-list-inset'), false);
	assert.equal(tabList.element.classList.contains('ash-tab-list-flush'), true);
	tabList.setPresentation('inset');
	assert.equal(tabList.element.classList.contains('ash-tab-list-inset'), true);
	assert.equal(tabList.element.classList.contains('ash-tab-list-flush'), false);
	tabList.dispose();
	dom.window.close();
});

test('TabList reveals selected and keyboard-focused tabs when horizontal content overflows', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const tabList = new TabList(dom.window.document.body, {
		ariaLabel: 'Overflowing tabs',
		onActivate: () => undefined,
	});
	dom.window.document.body.append(tabList.element);
	const viewport = tabList.element.querySelector<HTMLElement>('.ash-scrollbar-viewport');
	assert.ok(viewport);
	installMetrics(viewport, { width: 100, height: 24, scrollWidth: 300, scrollHeight: 24 });
	viewport.getBoundingClientRect = () => rect(0, 0, 100, 24);
	const originalGetBoundingClientRect = dom.window.HTMLElement.prototype.getBoundingClientRect;
	dom.window.HTMLElement.prototype.getBoundingClientRect = function (): DOMRect {
		if (this.classList.contains('ash-tab'))
			return this.dataset.actionId === 'second' ? rect(150, 0, 200, 24) : rect(0, 0, 50, 24);
		return originalGetBoundingClientRect.call(this);
	};

	tabList.setTabs([tab('first'), tab('second')], 'second');
	await new Promise<void>(resolve => scheduleAtNextAnimationFrame(dom.window as unknown as Window, resolve));

	assert.equal(viewport.scrollLeft, 100);
	viewport.scrollLeft = 0;
	const second = tabList.element.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
	second.focus();
	assert.equal(viewport.scrollLeft, 100);
	assert.equal(dom.window.document.activeElement, second);
	assert.equal(second.getAttribute('aria-selected'), 'true');
	second.blur();
	viewport.scrollLeft = 0;
	second.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true }));
	second.focus();
	assert.equal(viewport.scrollLeft, 0, 'pointer focus must not move the pressed tab before its click');
	dom.window.document.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true }));
	second.blur();
	second.focus();
	assert.equal(viewport.scrollLeft, 100);
	tabList.dispose();
	dom.window.close();
});

test('TabList coalesces geometry reads and reveals the latest selection in a frame', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using tabs = new TabList(dom.window.document.body, { ariaLabel: 'Editors', onActivate: () => { } });
		assert.ok(tabs.scrollable);
		const viewport = tabs.scrollable.scrollableElement;
		installMetrics(viewport, { width: 100, height: 24, scrollWidth: 300, scrollHeight: 24 });
		let reads = 0;
		Object.defineProperty(viewport, 'clientWidth', {
			configurable: true,
			get: () => {
				reads++;
				return 100;
			},
		});
		viewport.getBoundingClientRect = () => rect(0, 0, 100, 24);
		const items = [tab('first'), tab('second')];
		tabs.setTabs(items, 'first');
		const second = tabs.element.querySelector<HTMLElement>('[data-action-id="second"]')!;
		second.getBoundingClientRect = () => rect(150, 0, 200, 24);
		tabs.setTabs(items, 'second');
		tabs.setTabs(items, 'second');
		assert.equal(reads, 0, 'Updating labels and selection must not force layout synchronously');
		await new Promise<void>(resolve => scheduleAtNextAnimationFrame(dom.window as unknown as Window, resolve));
		assert.equal(reads, 1);
		assert.equal(viewport.scrollLeft, 100);
	} finally {
		dom.window.close();
	}
});

test('TabList can opt its items into native drag-source presentation', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const tabList = new TabList(dom.window.document.body, {
		ariaLabel: 'Draggable tabs',
		draggable: true,
		onActivate: () => undefined,
	});
	tabList.setTabs([tab('first')], 'first');
	const item = tabList.element.querySelector<HTMLElement>('.ash-tab');
	assert.ok(item);
	assert.equal(item.draggable, true);
	assert.equal(item.classList.contains('ash-dnd-draggable'), true);
	const dragImages: Array<{ element: Element; x: number; y: number; }> = [];
	const event = dragEvent(dom.window, 'dragstart');
	Object.defineProperty(event, 'dataTransfer', {
		value: {
			setData() { },
			setDragImage: (element: Element, x: number, y: number) => dragImages.push({ element, x, y }),
		},
	});
	item.querySelector('.ash-tab-label')!.dispatchEvent(event);
	assert.deepEqual(dragImages, [{ element: item, x: 0, y: 0 }]);

	tabList.dispose();
	dom.window.close();
});

test('TabList forwards ActionBar drag positions using tab values', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const drops: Array<{ target: string | undefined; position: string; }> = [];
	let dragging = false;
	const tabList = new TabList<string>(dom.window.document.body, {
		ariaLabel: 'Reorderable tabs',
		draggable: true,
		dragAndDrop: {
			canDrop: () => dragging,
			onDragStart: () => {
				dragging = true;
			},
			onDrop: (target, position) => drops.push({ target, position }),
			onDragEnd: () => {
				dragging = false;
			},
		},
		onActivate: () => undefined,
	});
	tabList.setTabs([tab('first'), tab('second')], 'first');
	dom.window.document.body.append(tabList.element);
	const [first, second] = tabList.element.querySelectorAll<HTMLElement>('.ash-tab');
	assert.ok(first);
	assert.ok(second);
	Object.defineProperty(second, 'getBoundingClientRect', { value: () => ({ left: 100, width: 100 }) });

	first.dispatchEvent(dragEvent(dom.window, 'dragstart'));
	second.dispatchEvent(dragEvent(dom.window, 'dragover', 175));
	second.dispatchEvent(dragEvent(dom.window, 'drop', 175));

	assert.deepEqual(drops, [{ target: 'second', position: 'after' }]);
	assert.equal(dragging, false);
	tabList.dispose();
	dom.window.close();
});

test('TabList renders IconLabel content, custom actions, and its standard close action', () => {
	using localization = toDisposable(resetNlsResolver);
	const dom = new JSDOM('<!doctype html><body></body>');
	const closed: string[] = [];
	const tabList = new TabList(dom.window.document.body, {
		ariaLabel: 'Editors',
		onActivate: () => undefined,
		onClose: (value: string) => closed.push(value),
		closeActionIcon: customCloseIcon,
	});
	const pin: IAction = { id: 'pin', label: 'Pin first', tooltip: 'Pin first', enabled: true, run: () => undefined };
	tabList.setTabs([{ ...tab('first'), actions: { ariaLabel: 'First tab actions', items: [pin] } }], 'first');
	dom.window.document.body.append(tabList.element);
	const selected = tabList.element.querySelector<HTMLButtonElement>("[role='tab']");
	const closeButton = tabList.element.querySelector<HTMLButtonElement>('.ash-tab-close-action button');
	assert.ok(selected);
	assert.ok(closeButton);
	assert.equal(selected.querySelector('.ash-icon-label-text')?.textContent, 'first');
	assert.equal(selected.getAttribute('aria-keyshortcuts'), 'Delete');
	assert.equal(tabList.element.querySelector('.ash-tab-actions')?.getAttribute('role'), 'toolbar');
	assert.equal(tabList.element.querySelector('.ash-tab-actions')?.getAttribute('aria-label'), 'First tab actions');
	assert.deepEqual(
		[...tabList.element.querySelectorAll<HTMLElement>('.ash-tab-actions [data-action-id]')].map(
			item => item.dataset.actionId,
		),
		['pin', TAB_CLOSE_ACTION_ID],
	);
	assert.equal(closeButton.title, 'Close');
	assert.equal(closeButton.getAttribute('aria-label'), 'Close first');
	assert.equal(closeButton.closest('.ash-action-view-item')?.getAttribute('data-action-id'), TAB_CLOSE_ACTION_ID);
	assert.equal(closeButton.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'), 'tablist-test-close');

	selected.dispatchEvent(keyboardEvent(dom.window, 'Delete'));
	closeButton.click();
	assert.deepEqual(closed, ['first', 'first']);
	setNlsMessages(
		'zh-CN',
		chineseCatalog.bundles,
	);
	tabList.setTabs([tab('launch.json')], 'launch.json');
	const localizedClose = tabList.element.querySelector<HTMLButtonElement>('.ash-tab-close-action button')!;
	assert.equal(localizedClose.title, '关闭');
	assert.equal(localizedClose.getAttribute('aria-label'), '关闭 launch.json');
	assert.equal(localizedClose.closest('.ash-tab-actions')?.getAttribute('aria-label'), 'launch.json 的操作');
	localizedClose.click();
	assert.deepEqual(closed, ['first', 'first', 'launch.json']);
	localizedClose.focus();
	tabList.setTabs([{ ...tab('launch.json'), closeActionTooltip: '关闭（⌘W）' }], 'launch.json');
	const reboundClose = tabList.element.querySelector<HTMLButtonElement>('.ash-tab-close-action button')!;
	assert.equal(reboundClose.title, '关闭（⌘W）');
	assert.equal(dom.window.document.activeElement, reboundClose);
	tabList.setTabs([tab('launch.json')], 'launch.json');
	assert.equal(tabList.element.querySelector<HTMLButtonElement>('.ash-tab-close-action button')!.title, '关闭');

	tabList.dispose();
	dom.window.close();
});

test('TabList replaces the close button with a primary action while Delete still closes', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const effects: string[] = [];
		using tabs = new TabList(dom.window.document.body, {
			ariaLabel: 'Documents',
			onActivate: () => undefined,
			onClose: (value: string) => effects.push(`close:${value}`),
		});
		const primaryAction: IAction = {
			id: 'archive',
			label: 'Archive',
			tooltip: 'Archive',
			icon: customCloseIcon,
			enabled: true,
			run: () => {
				effects.push('archive');
			},
		};
		tabs.setTabs([{ ...tab('first'), primaryAction }], 'first');
		const button = tabs.element.querySelector<HTMLButtonElement>('.ash-tab-primary-action button')!;
		assert.equal(button.getAttribute('aria-label'), 'Archive');
		assert.equal(tabs.element.querySelector('.ash-tab-close-action'), null);
		button.focus();
		tabs.setTabs([{ ...tab('first'), primaryAction, state: 'dirty' }], 'first');
		assert.equal(dom.window.document.activeElement, button);
		button.click();
		tabs.element.querySelector('[role="tab"]')!.dispatchEvent(keyboardEvent(dom.window, 'Delete'));
		assert.deepEqual(effects, ['archive', 'close:first']);
		tabs.setTabs([tab('first')], 'first');
		tabs.element.querySelector<HTMLButtonElement>('.ash-tab-close-action button')!.click();
		assert.deepEqual(effects, ['archive', 'close:first', 'close:first']);
	} finally {
		dom.window.close();
	}
});

test('TabList supports vertical ActionBar navigation and scrolling', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const tabList = new TabList(dom.window.document.body, {
		ariaLabel: 'Terminal instances',
		orientation: 'vertical',
		onActivate: () => undefined,
	});
	tabList.setTabs([{ ...tab('first'), state: 'running' }], 'first');
	dom.window.document.body.append(tabList.element);
	const actionBar = tabList.element.querySelector<HTMLElement>("[role='tablist']");
	assert.equal(tabList.element.dataset.scrollDirection, 'vertical');
	assert.equal(actionBar?.getAttribute('aria-orientation'), 'vertical');
	assert.equal(actionBar?.classList.contains('vertical'), true);
	assert.equal(actionBar?.querySelector('.ash-tab.checked') !== null, true);
	assert.equal(actionBar?.querySelector<HTMLElement>('.ash-tab')?.dataset.state, 'running');

	tabList.dispose();
	dom.window.close();
});

test('TabList rejects ambiguous item and selection identities', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const tabList = new TabList(dom.window.document.body, { ariaLabel: 'Tabs', onActivate: () => undefined });
	assert.throws(() => tabList.setTabs([tab('same'), tab('same')], 'same'), /Duplicate TabList item ID/);
	assert.throws(() => tabList.setTabs([tab('first')], 'missing'), /Selected TabList item is not available/);

	tabList.dispose();
	dom.window.close();
});

function tab(id: string): TabListItem<string> {
	return { id, value: id, label: id, tabId: `${id}-tab`, panelId: `${id}-panel` };
}

function keyboardEvent(targetWindow: { readonly KeyboardEvent: typeof KeyboardEvent; }, key: string): KeyboardEvent {
	return new targetWindow.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key });
}

function dragEvent(targetWindow: { readonly Event: typeof Event; }, type: string, clientX = 0): DragEvent {
	const event = new targetWindow.Event(type, { bubbles: true, cancelable: true }) as DragEvent;
	Object.defineProperty(event, 'clientX', { value: clientX });
	return event;
}

function installMetrics(
	viewport: HTMLElement,
	metrics: {
		readonly width: number;
		readonly height: number;
		readonly scrollWidth: number;
		readonly scrollHeight: number;
	},
): void {
	Object.defineProperties(viewport, {
		clientWidth: { configurable: true, get: () => metrics.width },
		clientHeight: { configurable: true, get: () => metrics.height },
		scrollWidth: { configurable: true, get: () => metrics.scrollWidth },
		scrollHeight: { configurable: true, get: () => metrics.scrollHeight },
	});
}

function rect(left: number, top: number, right: number, bottom: number): DOMRect {
	return {
		left,
		top,
		right,
		bottom,
		x: left,
		y: top,
		width: right - left,
		height: bottom - top,
		toJSON: () => ({}),
	} as DOMRect;
}
