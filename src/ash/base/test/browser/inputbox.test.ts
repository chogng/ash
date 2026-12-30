import assert from 'node:assert/strict';
import { setup, suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { JSDOM } from 'jsdom';
import { Action } from '../../common/actions.js';
import { Lxicon } from '../../common/lxicons.js';
import { ActionBar } from '../../browser/ui/actionbar/actionbar.js';
import { AnchorPosition } from '../../browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { getHoverDelegate, setHoverDelegate, type HoverDelegateSetupOptions } from '../../browser/ui/hover/hoverDelegate.js';
import { HistoryInputBox, InputBox } from '../../browser/ui/inputbox/inputbox.js';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';

suite('InputBox focus selection in the browser', () => {
	const browser = useBrowserTests();
	setup(async () => {
		await browser.page.goto('/inputbox.html');
		await expect(browser.page.locator('body')).toHaveAttribute('data-ready', 'true');
	});

	test('default and explicitly disabled selection preserve click positioning', async () => {
		for (const name of ['Default', 'Disabled selection']) {
			const input = browser.page.getByRole('textbox', { name, exact: true });
			await input.click({ position: { x: 9, y: 12 } });
			assert.deepEqual(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd]), [0, 0]);
		}
	});

	test('first click selects the value while subsequent clicks and drags place the caret normally', async () => {
		const { page } = browser;
		const input = page.getByRole('textbox', { name: 'Select text', exact: true });
		await input.click({ position: { x: 9, y: 12 } });
		assert.deepEqual(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd]), [0, 6]);
		await input.click({ position: { x: 9, y: 12 } });
		assert.deepEqual(await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd]), [0, 0]);
		const bounds = (await input.boundingBox())!;
		await page.mouse.move(bounds.x + 9, bounds.y + 12);
		await page.mouse.down();
		await page.mouse.move(bounds.x + 30, bounds.y + 12, { steps: 5 });
		await page.mouse.up();
		const selection = await input.evaluate((element: HTMLInputElement) => [element.selectionStart!, element.selectionEnd!]);
		assert.equal(selection[0], 0);
		assert.ok(selection[1]! > 0 && selection[1]! < 6);
		await page.getByRole('button', { name: 'Before inputs' }).click();
		await input.click();
		await page.keyboard.insertText('ABCDEF');
		await expect(input).toHaveValue('ABCDEF');
	});

	test('long validation messages wrap within the field and align with editable text', async () => {
		const fields = browser.page.locator('section .ash-input-box-field');
		await expect(fields).toHaveCount(3);
		for (const field of await fields.all()) {
			const bounds = await field.evaluate(box => {
				const input = box.querySelector('input')!;
				const range = document.createRange();
				range.selectNodeContents(box.querySelector('[role="alert"]')!);
				return {
					input: input.getBoundingClientRect().left + parseFloat(getComputedStyle(input).paddingInlineStart),
					message: range.getBoundingClientRect().left,
					lines: range.getClientRects().length,
					overflow: box.scrollWidth - box.clientWidth,
				};
			});
			expect(bounds.message).toBeCloseTo(bounds.input, 0);
			expect(bounds.lines).toBeGreaterThan(1);
			expect(bounds.overflow).toBe(0);
		}
	});

	test('multiline sizing is independent of the field variant', async () => {
		const { page } = browser;
		for (const variant of ['default', 'instructions']) {
			for (const sizing of ['fixed', 'auto']) {
				const input = page.getByRole('textbox', { name: variant + ' ' + sizing, exact: true });
				await expect(input).toHaveCSS('resize', 'none');
				const initial = (await input.boundingBox())!.height;
				if (variant === 'instructions') assert.equal(initial, 136);
				await input.fill('line\n'.repeat(10));
				const height = (await input.boundingBox())!.height;
				if (sizing === 'fixed') assert.equal(height, initial);
				else {
					assert.ok(height > initial);
					const result = await input.evaluate(element => {
						const host = element.parentElement!;
						const dialog = document.createElement('div');
						dialog.setAttribute('role', 'dialog');
						host.before(dialog);
						dialog.append(host);
						const fixedHeight = element.getBoundingClientRect().height;
						dialog.replaceWith(host);
						return [fixedHeight, element.getBoundingClientRect().height];
					});
					assert.deepEqual(result, [initial, height]);
				}
				await input.fill('line\n'.repeat(200));
				assert.ok(await input.evaluate(element => element.scrollHeight > element.clientHeight));
				await input.fill('');
				assert.equal((await input.boundingBox())!.height, initial);
			}
		}
	});

	test('flexible input keeps scrollbar controls fixed while its textarea scrolls', async () => {
		const { page } = browser;
		const input = page.getByRole('textbox', { name: 'Select multiline', exact: true });
		const value = Array.from({ length: 40 }, (_, index) => `input line ${index}`).join('\n');
		await input.fill(value);
		await input.evaluate((element: HTMLTextAreaElement) => { element.scrollTop = 0; });
		await expect.poll(() => input.evaluate((element: HTMLTextAreaElement) => element.scrollHeight > element.clientHeight)).toBe(true);
		const host = input.locator('..');
		const inputBox = host.locator('..');
		await expect.poll(async () => Number(await inputBox.getAttribute('data-content-height'))).toBeGreaterThan(134);
		const track = host.getByRole('scrollbar', { name: 'Vertical scrollbar' });
		const trackOffset = (): Promise<number> => track.evaluate(element => element.getBoundingClientRect().top - element.parentElement!.getBoundingClientRect().top);
		const initialOffset = await trackOffset();
		await input.hover();
		await page.mouse.wheel(0, 200);
		await expect.poll(() => input.evaluate((element: HTMLTextAreaElement) => element.scrollTop)).toBeGreaterThan(0);
		await expect.poll(trackOffset).toBe(initialOffset);
		await expect.poll(async () => Number(await track.getAttribute('aria-valuenow')) - Math.round(await input.evaluate((element: HTMLTextAreaElement) => element.scrollTop))).toBe(0);
		expect(await host.evaluate(element => element.scrollTop)).toBe(0);
		await track.focus();
		await track.press('Home');
		await expect.poll(() => input.evaluate((element: HTMLTextAreaElement) => element.scrollTop)).toBe(0);
		await expect(input).toHaveValue(value);
	});

	test('Tab entry selects text and numeric values and programmatic focus selects multiline values', async () => {
		const { page } = browser;
		await page.getByRole('textbox', { name: 'Disabled selection', exact: true }).focus();
		await page.keyboard.press('Tab');
		const text = page.getByRole('textbox', { name: 'Select text', exact: true });
		await expect(text).toBeFocused();
		await page.keyboard.insertText('123456');
		await expect(text).toHaveValue('123456');
		await page.keyboard.press('Tab');
		const numeric = page.getByRole('spinbutton', { name: 'Select number', exact: true });
		await expect(numeric).toBeFocused();
		await page.keyboard.insertText('42');
		await expect(numeric).toHaveValue('42');
		await page.getByRole('button', { name: 'Before inputs' }).click();
		await numeric.click();
		await page.keyboard.insertText('16');
		await expect(numeric).toHaveValue('16');
		const multiline = page.getByRole('textbox', { name: 'Select multiline', exact: true });
		await multiline.focus();
		await page.keyboard.insertText('new\nvalue');
		await expect(multiline).toHaveValue('new\nvalue');
	});
});

test('InputBox applies search defaults only to search and filter presentations', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	for (const presentation of ['field', 'search', 'filter'] as const) {
		using box = new InputBox(dom.window.document.body, { presentation, ariaLabel: 'Files' });
		assert.equal(box.inputElement.type, presentation === 'field' ? 'text' : 'search');
		assert.equal(box.placeholder, presentation === 'field' ? '' : 'Files');
		assert.equal(!!box.element.querySelector('.ash-input-box-leading-icon'), presentation === 'search');
	}
	dom.window.close();
});

test('InputBox keeps the accessible name when a picker overrides the hint and input semantics', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using search = new InputBox(dom.window.document.body, {
		presentation: 'filter',
		ariaLabel: 'Search files',
		type: 'text', placeholder: 'File name', leadingIcon: Lxicon.listFilter,
		role: 'combobox', ariaControls: 'results', ariaExpanded: true, ariaAutoComplete: 'list',
	});
	const input = search.inputElement;
	assert.equal(input.type, 'text');
	assert.equal(input.placeholder, 'File name');
	assert.equal(input.getAttribute('aria-label'), 'Search files');
	assert.equal(input.getAttribute('role'), 'combobox');
	assert.equal(input.getAttribute('aria-controls'), 'results');
	assert.equal(input.getAttribute('aria-expanded'), 'true');
	assert.equal(input.getAttribute('aria-autocomplete'), 'list');
	assert.equal(search.element.querySelector('.ash-input-box-leading-icon')?.getAttribute('data-ash-icon-id'), Lxicon.listFilter.id);
	dom.window.close();
});

test('InputBox retains the query and caller actions when a toolbar replaces its search trigger', () => {
	const dom = new JSDOM();
	try {
		const { document } = dom.window;
		using more = new Action('more', 'More');
		using input = new InputBox(document.body, { presentation: 'search', ariaLabel: 'Files', actions: [more] });
		const search = () => ({ id: 'search', label: 'Files', icon: Lxicon.search, enabled: true, tooltip: '', run: () => input.focus() });
		using toolbar = new ActionBar(document.body, {
			actions: [search()],
			actionViewItemProvider: (action, options) => input.asActionViewItem(action, options),
		});
		const trigger = () => toolbar.getItemElement(0)!.querySelector('button')!;
		assert.equal(input.element.inert, true);
		trigger().click();
		assert.ok(input.hasFocus());
		input.value = 'Draft';
		toolbar.setActions([search()]);
		assert.equal(input.value, 'Draft');
		assert.equal(input.element.hidden, false);
		assert.equal(trigger().getAttribute('aria-expanded'), 'true');
		assert.equal(input.element.querySelectorAll('button').length, 2);
		input.setActions([]);
		const close = input.element.querySelector('button')!;
		assert.equal(close.getAttribute('aria-label'), 'Close search');
		close.click();
		assert.equal(input.value, '');
		assert.equal(document.activeElement, trigger());
		assert.equal(trigger().getAttribute('aria-expanded'), 'false');
		input.setActions([more]);
		toolbar.clear();
		assert.equal(input.element.querySelectorAll('button').length, 1);
		assert.equal(input.element.inert, false);
		assert.equal(more.isDisposed, false);
	} finally { dom.window.close(); }
});

test('InputBox hosts caller-owned actions on either side and preserves their enabled state', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using previous = new Action('previous', 'Previous');
	using next = new Action('next', 'Next');
	previous.icon = Lxicon.chevronLeft;
	next.icon = Lxicon.chevronRight;
	using box = new InputBox(dom.window.document.body, {
		presentation: 'field', enabled: false, leadingActions: [previous], actions: [next],
	});
	const bars = [...box.element.querySelectorAll<HTMLElement>('.ash-action-bar')];
	assert.deepEqual(bars, [box.inputElement.previousElementSibling, box.inputElement.nextElementSibling]);
	assert.ok(bars.every(bar => bar.inert));
	previous.enabled = false;
	box.enabled = true;
	assert.ok(bars.every(bar => !bar.inert));
	assert.deepEqual(bars.map(bar => bar.querySelector<HTMLButtonElement>('.ash-button-secondary')?.disabled), [true, false]);
	box.dispose();
	assert.equal(dom.window.document.body.childElementCount, 0);
	dom.window.close();
});

test('InputBox keeps leading and replacement actions in the host tab order', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using back = new Action('back', 'Back');
	using next = new Action('next', 'Next');
	using more = new Action('more', 'More');
	using box = new InputBox(dom.window.document.body, { leadingActions: [back], actions: [next, more] });
	const tabOrder = () => [...box.element.querySelectorAll<HTMLElement>('button, input')].map(control => control.tabIndex);
	assert.deepEqual(tabOrder(), [0, 0, 0, -1]);
	box.setTabbable(false);
	assert.deepEqual(tabOrder(), [-1, -1, -1, -1]);
	box.setActions(undefined);
	box.setActions([more]);
	assert.deepEqual(tabOrder(), [-1, -1, -1]);
	box.setTabbable(true);
	assert.deepEqual(tabOrder(), [0, 0, 0]);
	dom.window.close();
});

test('InputBox groups the text tooltip with its actions without sharing targets or other fields', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const delegate = getHoverDelegate();
	const hovers: HoverDelegateSetupOptions[] = [];
	using registration = setHoverDelegate({
		...delegate,
		setupHover(options) {
			hovers.push(options);
			return delegate.setupHover(options);
		},
	});
	using more = new Action('more', 'More');
	more.icon = Lxicon.chevronDownCompact;
	more.tooltip = 'More options';
	using box = new InputBox(dom.window.document.body, {
		presentation: 'inline-action', tooltip: 'Edit value', hoverAnchorPosition: AnchorPosition.Below,
	});
	box.setActions([more]);
	using other = new InputBox(dom.window.document.body, { tooltip: 'Edit value' });
	assert.deepEqual(hovers.map(hover => hover.target), [box.inputElement, box.element.querySelector('button'), other.inputElement]);
	assert.ok(hovers[0].groupId);
	assert.equal(hovers[0].groupId, hovers[1].groupId);
	assert.notEqual(hovers[0].groupId, hovers[2].groupId);
	assert.equal(hovers[0].anchorPosition, AnchorPosition.Below);
	assert.equal(hovers[1].anchorPosition, AnchorPosition.Below);
	box.dispose();
	assert.equal(box.inputElement.hasAttribute('title'), false);
	dom.window.close();
});

test('InputBox supports custom dropdowns and default buttons in the same field', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using back = new Action('back', 'Back');
	using more = new Action('more', 'More');
	back.icon = Lxicon.chevronLeft;
	const supplied: string[] = [];
	let cancelled = 0;
	using box = new InputBox(dom.window.document.body, {
		leadingActions: [back], actions: [more],
		actionViewItemProvider: (action, options) => {
			supplied.push(action.id);
			if (action === back) return undefined;
			return new DropdownMenuActionViewItem(action, [back], {
				showContextMenu: request => {
					request.cancellationToken?.onCancellationRequested(() => {
						cancelled++;
						request.onHide?.(true);
					});
				},
			}, { ...options, compactIndicator: true });
		},
	});
	assert.deepEqual(supplied, ['back', 'more']);
	const [previous, dropdown] = box.element.querySelectorAll<HTMLButtonElement>('button');
	assert.equal(previous.getAttribute('aria-label'), 'Back');
	assert.equal(previous.hasAttribute('aria-haspopup'), false);
	assert.equal(dropdown.getAttribute('aria-haspopup'), 'menu');
	assert.equal(dropdown.querySelectorAll('.ash-icon').length, 1);
	assert.equal(dropdown.querySelector('.ash-icon')?.getAttribute('data-ash-icon-id'), 'chevron-down-compact');
	more.label = 'More options';
	assert.equal(dropdown.getAttribute('aria-label'), 'More options');
	assert.equal(dropdown.querySelector('.ash-button-content'), null);
	dropdown.click();
	assert.equal(dropdown.getAttribute('aria-expanded'), 'true');
	box.enabled = false;
	assert.equal(cancelled, 1);
	assert.equal(dropdown.getAttribute('aria-expanded'), 'false');
	box.enabled = true;
	dropdown.click();
	box.dispose();
	assert.equal(cancelled, 2);
	assert.equal(more.isDisposed, false);
	dom.window.close();
});

test('InputBox updates trailing actions without replacing the draft, selection or leading controls', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using back = new Action('back', 'Back');
	using more = new Action('more', 'More');
	using next = new Action('next', 'Next');
	using box = new InputBox(dom.window.document.body, { leadingActions: [back], actions: [more] });
	const leading = box.element.querySelector('button')!;
	box.value = 'B2:C4';
	box.focus();
	box.select({ start: 3, end: 5 });
	box.setActions([more], (action, options) => new DropdownMenuActionViewItem(action, [back], { showContextMenu() { } }, options));
	const dropdown = box.element.querySelector('[aria-haspopup="menu"]')!;
	assert.equal(dropdown.getAttribute('aria-label'), 'More');
	box.setActions([next]);
	assert.equal(dropdown.isConnected, false);
	assert.equal(box.element.querySelector('[aria-haspopup="menu"]')?.getAttribute('aria-label'), 'Next');
	box.setActions(undefined);
	assert.deepEqual([...box.element.querySelectorAll('button')], [leading]);
	assert.ok(box.hasFocus());
	assert.equal(box.value, 'B2:C4');
	assert.deepEqual([box.inputElement.selectionStart, box.inputElement.selectionEnd], [3, 5]);
	dom.window.close();
});

test('Disabling an InputBox cancels pending dropdown actions even if the field is immediately re-enabled', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using more = new Action('more', 'More');
	using box = new InputBox(dom.window.document.body);
	let shown = false;
	box.setActions([more], (action, options) => new DropdownMenuActionViewItem(action, async () => [more], {
		showContextMenu() { shown = true; },
	}, options));
	box.element.querySelector('button')!.click();
	box.enabled = false;
	box.enabled = true;
	await Promise.resolve();
	assert.equal(shown, false);
	box.setActions([]);
	assert.equal(box.element.querySelector('button'), null);
	assert.equal(box.element.classList.contains('ash-input-box-with-actions'), false);
	dom.window.close();
});

test('Flexible InputBox preserves multiline editing, selection and validation without changing default numeric inputs', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using input = new InputBox(dom.window.document.body, { flexibleHeight: true, flexibleMaxHeight: 134, presentation: 'compact' });
	using numeric = new InputBox(dom.window.document.body, { type: 'number' });
	const changed: string[] = [];
	input.onDidChange(value => changed.push(value));
	input.value = '中文😀\nsecond';
	input.focus();
	input.select({ start: 2, end: 4 });
	input.showValidation('Invalid pattern');
	assert.deepEqual({ tag: input.inputElement.tagName, value: input.value, selection: [input.inputElement.selectionStart, input.inputElement.selectionEnd], changed, invalid: input.inputElement.getAttribute('aria-invalid') }, {
		tag: 'TEXTAREA', value: '中文😀\nsecond', selection: [2, 4], changed: ['中文😀\nsecond'], invalid: 'true',
	});
	numeric.inputElement.valueAsNumber = 3;
	numeric.step = '2';
	assert.deepEqual([numeric.inputElement.tagName, numeric.inputElement.type, numeric.inputElement.valueAsNumber, numeric.step], ['INPUT', 'number', 3, '2']);
	input.dispose(); numeric.dispose();
	dom.window.close();
});

test('Flexible history input retains multiline entries and restores the multiline draft', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using input = new HistoryInputBox(dom.window.document.body, { flexibleHeight: true, history: new Set(['saved\nquery']) });
	input.value = 'current\ndraft';
	input.showPreviousValue();
	assert.equal(input.value, 'saved\nquery');
	input.showNextValue();
	assert.equal(input.value, 'current\ndraft');
	input.addToHistory();
	assert.deepEqual(input.getHistory(), ['saved\nquery', 'current\ndraft']);
	input.dispose();
	dom.window.close();
});

test('InputBox exposes value, keyboard, focus, and selection behavior', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const inputBox = new InputBox(dom.window.document.body, {
		placeholder: 'Search',
		ariaLabel: 'Search commands',
	});
	dom.window.document.body.append(inputBox.element);
	const values: string[] = [];
	const keys: string[] = [];
	let focusCount = 0;
	let blurCount = 0;
	inputBox.onDidChange((value) => values.push(value));
	inputBox.onKeyDown((event) => keys.push(event.key));
	inputBox.onDidFocus(() => focusCount += 1);
	inputBox.onDidBlur(() => blurCount += 1);

	inputBox.value = 'command';
	inputBox.value = 'command';
	assert.deepEqual(values, ['command']);
	assert.equal(inputBox.placeholder, 'Search');
	assert.equal(
		inputBox.inputElement.getAttribute('aria-label'),
		'Search commands',
	);

	inputBox.focus();
	assert.equal(inputBox.hasFocus(), true);
	inputBox.select({ start: 1, end: 4 });
	assert.equal(inputBox.inputElement.selectionStart, 1);
	assert.equal(inputBox.inputElement.selectionEnd, 4);
	inputBox.inputElement.dispatchEvent(new dom.window.KeyboardEvent(
		'keydown',
		{ bubbles: true, key: 'ArrowDown' },
	));
	inputBox.blur();
	assert.deepEqual(keys, ['ArrowDown']);
	assert.equal(focusCount, 1);
	assert.equal(blurCount, 1);

	inputBox.dispose();
	dom.window.close();
});

test('InputBox owns enabled, read-only, and validation accessibility state', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const inputBox = new InputBox(dom.window.document.body, {
		enabled: false,
		readOnly: true,
	});

	assert.equal(inputBox.enabled, false);
	assert.equal(inputBox.element.classList.contains('is-disabled'), true);
	assert.equal(inputBox.inputElement.readOnly, true);
	inputBox.enabled = true;
	inputBox.readOnly = false;
	assert.equal(inputBox.enabled, true);
	assert.equal(inputBox.inputElement.readOnly, false);

	inputBox.showValidation('A value is required');
	assert.equal(inputBox.inputElement.getAttribute('aria-invalid'), 'true');
	assert.ok(inputBox.inputElement.getAttribute('aria-describedby'));
	const message = dom.window.document.getElementById(inputBox.inputElement.getAttribute('aria-describedby')!)!;
	assert.equal(message.hidden, false);
	inputBox.showValidation('A valid number is required', 'accessible');
	assert.equal(message.hidden, true);
	assert.equal(message.textContent, 'A valid number is required');
	assert.equal(inputBox.inputElement.getAttribute('aria-describedby'), message.id);
	assert.equal(inputBox.inputElement.getAttribute('aria-invalid'), 'true');
	inputBox.showValidation('A value is required');
	assert.equal(message.hidden, false);
	const description = dom.window.document.createElement('p');
	description.id = 'rule';
	dom.window.document.body.append(description);
	inputBox.inputElement.setAttribute('aria-describedby', `${description.id} ${message.id}`);
	inputBox.showValidation('Still required');
	assert.equal(inputBox.inputElement.getAttribute('aria-describedby'), `${description.id} ${message.id}`);
	inputBox.showValidation('');
	assert.equal(inputBox.inputElement.hasAttribute('aria-invalid'), false);
	assert.equal(inputBox.inputElement.getAttribute('aria-describedby'), description.id);

	inputBox.dispose();
	dom.window.close();
});

test('InputBox supports numeric field presentation', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const inputBox = new InputBox(dom.window.document.body, {
		type: 'number',
		presentation: 'field',
	});

	assert.equal(inputBox.inputElement.type, 'number');
	inputBox.step = '1';
	assert.equal(inputBox.step, '1');
	assert.equal(inputBox.element.classList.contains('ash-input-box-field'), true);
	dom.window.close();
});

test('HistoryInputBox navigates saved values and restores the uncommitted input', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const inputBox = new HistoryInputBox(dom.window.document.body, {
		history: new Set(['first', 'second']),
		showHistoryHint: () => true,
	});
	inputBox.value = 'draft';
	inputBox.focus();
	assert.equal(inputBox.inputElement.getAttribute('aria-keyshortcuts'), 'ArrowUp ArrowDown');
	inputBox.showPreviousValue();
	assert.equal(inputBox.value, 'second');
	inputBox.showPreviousValue();
	assert.equal(inputBox.value, 'first');
	inputBox.showNextValue();
	inputBox.showNextValue();
	assert.equal(inputBox.value, 'draft');

	inputBox.showPreviousValue();
	inputBox.value = 'edited';
	inputBox.showNextValue();
	assert.equal(inputBox.value, 'edited');
	inputBox.addToHistory();
	assert.deepEqual(inputBox.getHistory(), ['first', 'second', 'edited']);
	inputBox.dispose();
	dom.window.close();
});
