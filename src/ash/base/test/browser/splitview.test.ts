import { Event as AshEvent } from '../../common/event.js';
import { ScrollbarVisibility } from '../../common/scrollable.js';
import { Orientation } from '../../browser/ui/sash/sash.js';
import { GridColumnLayout } from '../../common/virtualizer.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import { JSDOM } from 'jsdom';
import { h } from '../../browser/dom.js';

const browserEnvironment = new JSDOM('<!doctype html><body></body>');
for (const [name, value] of Object.entries({
	window: browserEnvironment.window,
	document: browserEnvironment.window.document,
	Node: browserEnvironment.window.Node,
	Element: browserEnvironment.window.Element,
	HTMLElement: browserEnvironment.window.HTMLElement,
	Event: browserEnvironment.window.Event,
	KeyboardEvent: browserEnvironment.window.KeyboardEvent,
	PointerEvent: browserEnvironment.window.MouseEvent,
})) {
	Object.defineProperty(globalThis, name, {
		configurable: true,
		value,
	});
}

const { LayoutPriority, SplitView, Sizing } = await import(
	'../../browser/ui/splitview/splitview.js'
);

test('SplitView initializes from a descriptor and forwards its typed layout context', () => {
	const context = { lineHeight: 24 };
	const layouts: [number, number, typeof context | undefined][] = [];
	const view = () => ({
		element: document.createElement('div'), onDidChange: AshEvent.None, minimumSize: 0, maximumSize: Infinity,
		layout(size: number, offset: number, ctx: typeof context | undefined) { layouts.push([size, offset, ctx]); },
	});
	using split = new SplitView<typeof context>(document.createElement('div'), {
		descriptor: { size: 400, views: [{ view: view(), size: 100 }, { view: view(), size: 300 }] },
	});
	assert.equal(split.length, 2);
	assert.equal(split.sashes.length, 1);
	assert.equal(split.getViewSize(2), -1);
	split.layout(800, context);
	assert.deepEqual(layouts, [[200, 0, context], [600, 200, context]]);
});

test('SplitView reports both previous and current native scroll positions', () => {
	using split = new SplitView(document.createElement('div'), { scrollbarVisibility: ScrollbarVisibility.Auto });
	Object.defineProperties(split.el, { clientHeight: { value: 80 }, scrollHeight: { value: 400 } });
	const events: number[][] = [];
	using listener = split.onDidScroll(e => events.push([e.oldScrollTop, e.scrollTop, e.height, e.scrollHeight]));
	for (const top of [20, 65]) {
		split.el.scrollTop = top;
		split.el.dispatchEvent(new browserEnvironment.window.Event('scroll'));
	}
	assert.deepEqual(events, [[0, 20, 80, 400], [20, 65, 80, 400]]);
});

suite('SplitView rendered separators', () => {
	const browser = useBrowserTests();
	test('a windowed separator retains pointer capture during a scroll and is released on pointerup', async () => {
		const { page } = browser;
		await page.goto('/splitview.html?orientation=horizontal&windowed');
		const viewport = page.locator('#app');
		const handles = viewport.locator('.ash-sash');
		const panes = viewport.locator('.ash-split-view-pane');
		await expect(handles).toHaveCount(2);
		const bounds = (await handles.first().boundingBox())!;
		const x = bounds.x + bounds.width / 2;
		await page.mouse.move(x, bounds.y + 10);
		await page.mouse.down();
		await viewport.evaluate(element => { element.scrollLeft = 300; });
		await expect(panes.first()).toHaveCSS('left', '200px');
		await expect(handles.first()).toHaveClass(/ash-sash-active/);
		await page.mouse.move(x + 25, bounds.y + 10);
		await expect(panes.first()).toHaveCSS('left', '225px');
		await page.mouse.up();
		await expect(handles).toHaveCount(1);
		await viewport.evaluate(element => { element.scrollLeft = 0; });
		await expect(handles).toHaveCount(2);
		await expect(panes.first()).toHaveCSS('width', '225px');
		await expect(handles.first()).toHaveCSS('left', '225px');
	});

	for (const orientation of ['horizontal', 'vertical']) {
		test(`${orientation} handle feedback stays short while the full boundary resizes`, async () => {
			const { page } = browser;
			await page.goto(`/splitview.html?orientation=${orientation}&presentation=handle`);
			await page.waitForFunction(() => !!window.ashSplitViewFixture);
			await page.locator('#app').evaluate(element => {
				(element as HTMLElement).style.setProperty('--ash-description-foreground', 'rgb(128, 128, 128)');
				(element as HTMLElement).style.setProperty('--ash-focusBorder', 'rgb(0, 100, 200)');
			});
			const sash = page.locator('.ash-sash').first();
			await expect(page.locator('#app')).toHaveClass(/ash-sash-handle-scope/);
			const bounds = (await sash.boundingBox())!;
			const horizontalSplit = orientation === 'horizontal';
			const x = bounds.x + (horizontalSplit ? bounds.width / 2 : 10);
			const y = bounds.y + (horizontalSplit ? 10 : bounds.height / 2);
			await page.mouse.move(x, y);
			await expect(sash).toHaveClass(/ash-sash-hover/);
			const feedback = () => sash.evaluate(element => {
				const style = getComputedStyle(element, '::after');
				return { width: style.width, height: style.height, color: style.backgroundColor, top: style.top, left: style.left };
			});
			await expect.poll(async () => (await feedback()).color).toBe('rgb(128, 128, 128)');
			const grip = await feedback();
			expect(horizontalSplit ? grip.height : grip.width).toBe('60px');
			expect(horizontalSplit ? grip.width : grip.height).toBe('3px');
			const pane = page.locator('.ash-split-view-pane').first();
			const before = (await pane.boundingBox())!;
			await page.mouse.down();
			await expect(sash).toHaveClass(/ash-sash-active/);
			await page.mouse.move(x + (horizontalSplit ? 20 : 0), y + (horizontalSplit ? 0 : 20));
			await page.mouse.up();
			const after = (await pane.boundingBox())!;
			expect(horizontalSplit ? after.width : after.height).toBe((horizontalSplit ? before.width : before.height) + 20);
			await sash.focus();
			await sash.press(horizontalSplit ? 'ArrowRight' : 'ArrowDown');
			await expect.poll(async () => (await feedback()).color).toBe('rgb(0, 100, 200)');
			await page.evaluate(() => window.ashSplitViewFixture.setFeedbackPresentation(false));
			const full = await feedback();
			expect(parseFloat(horizontalSplit ? full.height : full.width)).toBe(horizontalSplit ? bounds.height : bounds.width);
			await page.evaluate(() => window.ashSplitViewFixture.setFeedbackPresentation(true));
			expect(horizontalSplit ? (await feedback()).height : (await feedback()).width).toBe('60px');
		});

		test(`${orientation} separators stay between panes with visible space`, async () => {
			const { page } = browser;
			await page.goto(`/splitview.html?orientation=${orientation}`);
			await page.waitForFunction(() => !!window.ashSplitViewFixture);
			const separators = () => page.locator('.ash-split-view-pane:not([hidden])').evaluateAll(panes => panes.map(pane => getComputedStyle(pane, '::before').content));
			expect(await separators()).toEqual(['none', '""', '""']);
			await page.evaluate(() => window.ashSplitViewFixture.setVisible(0, false));
			expect(await separators()).toEqual(['none', '""']);
			await page.evaluate(() => window.ashSplitViewFixture.setVisible(1, false));
			expect(await separators()).toEqual(['none']);
			await page.evaluate(() => window.ashSplitViewFixture.setVisible(0, true));
			expect(await separators()).toEqual(['none', '""']);
			await page.evaluate(() => window.ashSplitViewFixture.setVisible(1, true));
			expect(await separators()).toEqual(['none', '""', '""']);
			await page.evaluate(() => window.ashSplitViewFixture.resize(0, 0));
			expect(await separators()).toEqual(['none', 'none', '""']);
			await page.evaluate(() => window.ashSplitViewFixture.resize(1, 0));
			expect(await separators()).toEqual(['none', 'none', 'none']);
			await page.evaluate(() => window.ashSplitViewFixture.resize(0, 100));
			expect(await separators()).toEqual(['none', 'none', '""']);
			await page.evaluate(() => window.ashSplitViewFixture.resize(1, 100));
			expect(await separators()).toEqual(['none', '""', '""']);
		});

		test(`${orientation} separators paint above positioned pane content`, async () => {
			const { page } = browser;
			await page.goto(`/splitview.html?orientation=${orientation}`);
			await page.waitForFunction(() => !!window.ashSplitViewFixture);
			// Tabs and scrollbars create stacking layers above ordinary pane content.
			const pane = page.locator('.ash-split-view-pane').nth(1);
			await pane.locator(':scope > div').evaluate(element => {
				element.style.position = 'relative';
				element.style.zIndex = '3';
				element.style.backgroundColor = 'rgb(200, 200, 200)';
			});
			const bounds = (await pane.boundingBox())!;
			const screenshot = await page.screenshot({
				clip: {
					x: bounds.x + (orientation === 'vertical' ? 20 : 0),
					y: bounds.y + (orientation === 'horizontal' ? 20 : 0),
					width: 1,
					height: 1,
				}
			});
			const pixel = await page.evaluate(async data => {
				const image = new Image();
				image.src = `data:image/png;base64,${data}`;
				await image.decode();
				const canvas = document.createElement('canvas');
				canvas.width = canvas.height = 1;
				const context = canvas.getContext('2d')!;
				context.drawImage(image, 0, 0);
				return [...context.getImageData(0, 0, 1, 1).data];
			}, screenshot.toString('base64'));
			expect(pixel).toEqual([18, 52, 86, 255]);
		});
	}
});

class TestView {
	readonly onDidChange = AshEvent.None;
	readonly element: HTMLDivElement;
	readonly layouts: Array<{
		readonly size: number;
		readonly offset: number;
		readonly orthogonalSize: number;
	}> = [];
	visible = true;

	constructor(
		ownerDocument: Document,
		readonly minimumSize: number,
		readonly maximumSize: number,
		readonly snap = false,
	) {
		this.element = h(ownerDocument, 'div');
	}

	layout(size: number, offset: number, orthogonalSize: number): void {
		this.layouts.push({ size, offset, orthogonalSize });
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
	}
}

test('SplitView recomputes equal shares when a minimum releases another pane from its maximum', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using split = new SplitView<number>(dom.window.document.body);
		const views = [[500, Infinity], [310, Infinity], [100, 280], [100, Infinity]].map(
			([min, max]) => new TestView(dom.window.document, min, max),
		);
		split.layout(1300, 400);
		for (const view of views) split.addView(view, Sizing.Distribute);
		const sizes = () => views.map((_, index) => split.getViewSize(index));
		assert.deepEqual(sizes(), [500, 310, 245, 245]);
		assert.deepEqual(views.map(view => view.layouts.length), [4, 3, 2, 1]);
		split.resizeView(3, 180);
		split.distributeViewSizes();
		assert.deepEqual(sizes(), [500, 310, 245, 245]);
	} finally { dom.window.close(); }
});

test('SplitView appends panes in one layout and exposes their rendered offsets', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using split = new SplitView<number>(dom.window.document.body, { orientation: Orientation.HORIZONTAL });
		split.layout(600, 100);
		const views = Array.from({ length: 4 }, () => new TestView(dom.window.document, 50, Infinity));
		split.addViews(views.map(view => ({ view, sizing: { type: 'distribute' } })));
		assert.deepEqual(views.map(view => view.layouts.length), [1, 1, 1, 1]);
		assert.equal(split.el.querySelectorAll('.ash-sash').length, 3);
		const offsets = () => views.map((_, index) => split.getViewOffset(index));
		assert.deepEqual(offsets(), [0, 150, 300, 450]);
		split.resizeView(0, 180.5);
		assert.deepEqual(offsets(), [0, 180.5, 330.5, 480.5]);
		split.setViewVisible(1, false);
		assert.equal(split.getViewOffset(1), split.getViewOffset(2));
		assert.equal(split.getViewOffset(3), views[3]!.layouts.at(-1)!.offset);
	} finally { dom.window.close(); }
});

test('SplitView mounts only the render range and keeps offscreen focus and drag capture until release', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		const { document } = window;
		let range = { start: 0, end: 3 };
		let created = 0;
		let layouts = 0;
		using split = new SplitView<number>(document.body, { orientation: Orientation.HORIZONTAL, getRenderRange: () => range });
		split.addViews(Array.from({ length: 1000 }, (_, index) => ({
			sizing: 100,
			view: {
				onDidChange: AshEvent.None, minimumSize: 30, maximumSize: 200,
				get element() {
					created++;
					const element = document.createElement('button');
					element.textContent = String(index);
					return element;
				},
				layout() { layouts++; },
			},
		})));
		assert.equal(created, 0);
		assert.equal(split.el.childElementCount, 0);
		split.layout(100_000, 40);
		const panes = () => [...split.el.querySelectorAll('button')].map(button => Number(button.textContent));
		const handles = () => [...split.el.querySelectorAll<HTMLElement>('.ash-sash')].map(element => element.style.left);
		const scroll = (start: number) => {
			range = { start, end: start + 3 };
			split.refreshRenderRange();
		};
		assert.equal(split.getViewOffset(950), 95_000);
		assert.equal(split.sashes[950], undefined);
		assert.equal(created, 3);
		const first = split.el.querySelector('button')!;
		first.focus();
		const retained = split.sashes[2];
		scroll(1);
		assert.equal(layouts, 4);
		assert.equal(split.sashes[2], retained);
		assert.deepEqual(panes(), [0, 1, 2, 3]);
		assert.equal(document.activeElement, first);
		const focused = split.sashes[1]!.element;
		focused.focus();
		assert.ok(!first.isConnected);
		scroll(997);
		assert.equal(created, 7);
		assert.deepEqual(panes(), [997, 998, 999]);
		assert.deepEqual(handles(), ['200px', '99800px', '99900px']);
		assert.equal(document.activeElement, focused);
		focused.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		assert.ok(split.getViewSize(1) > 100);
		assert.equal(document.activeElement, focused);
		focused.blur();
		assert.equal(split.sashes[1], undefined);
		assert.ok(!focused.isConnected);

		const dragged = split.sashes[998]!.element;
		dragged.dispatchEvent(pointerEvent(window, 'pointerdown', 0));
		scroll(495);
		assert.equal(split.sashes[998]!.element, dragged);
		window.dispatchEvent(pointerEvent(window, 'pointermove', 18));
		assert.deepEqual(handles(), ['49600px', '49700px', '49800px', '99918px']);
		assert.equal(split.getViewSize(999), 82);
		window.dispatchEvent(pointerEvent(window, 'pointerup', 18));
		assert.ok(!dragged.isConnected);
		assert.equal(split.sashes[998], undefined);
		scroll(997);
		assert.deepEqual(handles(), ['99800px', '99918px']);
		assert.equal(split.getViewOffset(999), 99918);
		range = { start: 0, end: 0 };
		split.refreshRenderRange();
		assert.equal(split.el.childElementCount, 0);
	} finally { window.close(); }
});

test('SplitView delegates independent resizing to sparse measurements and never enumerates offscreen panes', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		const columns = new GridColumnLayout();
		columns.setColumns(1_000_000, 100);
		let range: { start: number; end: number; pinned?: number; } = { start: 0, end: 3 };
		let readOnly = false;
		let created = 0;
		let reads = 0;
		const writes: number[][] = [];
		using split = new SplitView<number>(window.document.body, {
			orientation: Orientation.HORIZONTAL,
			getRenderRange: () => range,
			independentLayout: {
				get viewCount() { return columns.columnCount; },
				get readOnly() { return readOnly; },
				minimumSize: 40, maximumSize: 200, defaultSize: 100,
				getViewSize(index) { reads++; return columns.columnWidth(index); },
				getViewOffset(index) { reads++; return columns.columnOffset(index); },
				setViewSize(index, width) {
					writes.push([index, width]);
					columns.setColumnWidth(index, width);
				},
				createView(index) {
					created++;
					const element = window.document.createElement('div');
					element.textContent = String(index);
					return { element, layout() { } };
				},
				getSashLabel: index => 'Width ' + index,
			},
		});
		const render = () => split.layout(columns.columnOffset(columns.columnCount), 24);
		const changes: number[] = [];
		const resets: number[] = [];
		using preview = split.onDidChangeViewSizes(render);
		using change = split.onDidSashChange(index => changes.push(index));
		using reset = split.onDidSashReset(index => resets.push(index));
		render();
		assert.equal(split.length, 1_000_000);
		assert.equal(created, 3);
		const first = split.sashes[0]!.element;
		first.dispatchEvent(pointerEvent(window, 'pointerdown', 0));
		window.dispatchEvent(pointerEvent(window, 'pointermove', 12));
		window.dispatchEvent(pointerEvent(window, 'pointermove', 35));
		assert.deepEqual(changes, []);
		assert.equal(split.getViewSize(0), 135);
		assert.equal(split.getViewSize(1), 100);
		assert.equal(split.getViewOffset(1), 135);
		assert.equal(split.sashes[1]!.element.style.left, '235px');
		range = { start: 999_998, end: 1_000_000 };
		split.refreshRenderRange();
		assert.equal(created, 5);
		assert.ok(first.isConnected);
		window.dispatchEvent(pointerEvent(window, 'pointerup', 35));
		assert.deepEqual(changes, [0]);
		assert.ok(!first.isConnected);
		assert.equal(split.el.querySelectorAll('.ash-sash').length, 2);
		range = { ...range, pinned: 2 };
		split.refreshRenderRange();
		assert.deepEqual([...split.el.querySelectorAll('.ash-split-view-pane')].map(pane => pane.textContent), ['0', '1', '999998', '999999']);
		assert.equal(split.el.querySelectorAll('.ash-sash').length, 4);
		range = { start: 999_998, end: 1_000_000 };
		split.refreshRenderRange();
		assert.equal(split.el.querySelectorAll('.ash-sash').length, 2);
		const last = split.sashes[999_999]!.element;
		assert.equal(last.getAttribute('aria-label'), 'Width 999999');
		assert.equal(last.style.left, '100000035px');
		dragSash(window, last, -200);
		assert.equal(last.getAttribute('aria-valuenow'), '40');
		dragSash(window, last, 500);
		assert.equal(last.getAttribute('aria-valuenow'), '200');
		assert.equal(columns.columnWidth(999_998), 100);
		assert.deepEqual(changes, [0, 999_999, 999_999]);
		last.dispatchEvent(new window.MouseEvent('dblclick'));
		last.dispatchEvent(new window.MouseEvent('dblclick'));
		assert.deepEqual(resets, [999_999]);
		assert.equal(last.style.left, '100000035px');
		readOnly = true;
		render();
		assert.equal(last.getAttribute('aria-disabled'), 'true');
		dragSash(window, last, 30);
		last.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }));
		split.resizeView(0, 120);
		assert.deepEqual(writes, [[0, 112], [0, 135], [999_999, 40], [999_999, 200], [999_999, 100]]);
		readOnly = false;
		split.resetSash(0);
		assert.equal(columns.uniformStride, 100);
		assert.ok(reads < 250);
		last.focus();
		columns.setColumns(0, 100);
		render();
		assert.equal(split.el.childElementCount, 0);
	} finally { window.close(); }
});

test('SplitView resets a vertical override even when its height matches the current content', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		let height: number | undefined = 28;
		let content = 28;
		let readOnly = false;
		using split = new SplitView<number>(window.document.body, {
			orientation: Orientation.VERTICAL,
			independentLayout: {
				viewCount: 1, minimumSize: 18, maximumSize: 800, defaultSize: 28,
				get readOnly() { return readOnly; },
				getViewSize: () => height ?? content,
				getViewOffset: () => 0,
				setViewSize: (_, size) => height = size,
				resetViewSize() {
					if (height === undefined) return false;
					height = undefined;
					return true;
				},
				createView: () => ({ element: window.document.createElement('div'), layout() { } }),
			},
		});
		const render = () => split.layout(split.getViewSize(0), 48);
		const resets: number[] = [];
		using preview = split.onDidChangeViewSizes(render);
		using reset = split.onDidSashReset(index => resets.push(index));
		render();
		const sash = split.sashes[0]!.element;
		const doubleClick = () => sash.dispatchEvent(new window.MouseEvent('dblclick'));
		doubleClick();
		content = 65;
		render();
		doubleClick();
		assert.equal(sash.style.top, '65px');
		assert.deepEqual(resets, [0]);
		dragSash(window, sash, -15);
		assert.equal(height, 50);
		readOnly = true;
		render();
		doubleClick();
		split.resetSash(0);
		assert.equal(height, 50);
		readOnly = false;
		split.resetSash(0);
		assert.equal(sash.style.top, '65px');
		assert.deepEqual(resets, [0]);
	} finally { window.close(); }
});

test('SplitView keeps virtual panes ordered across moves and insertions on the vertical axis', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		using split = new SplitView<number>(window.document.body, { getRenderRange: () => ({ start: 1, end: 4 }) });
		const pane = (label: string) => {
			const view = new TestView(window.document, 50, 50);
			view.element.textContent = label;
			return view;
		};
		split.addViews(['A', 'B', 'C', 'D', 'E'].map(label => ({ sizing: 50, view: pane(label) })));
		split.layout(250, 100);
		assert.equal(split.el.textContent, 'BCD');
		split.moveView(2, 4);
		assert.equal(split.el.textContent, 'BDE');
		split.addView(pane('X'), 50, 2);
		assert.equal(split.el.textContent, 'BXD');
		split.removeView(0);
		assert.equal(split.el.textContent, 'XDE');
		assert.deepEqual([...split.el.querySelectorAll<HTMLElement>('.ash-split-view-pane')].map(el => el.style.top), ['50px', '100px', '150px']);
	} finally { window.close(); }
});

test('SplitView distributes fractional space by priority and leaves fixed and hidden panes alone', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using split = new SplitView<number>(dom.window.document.body, { orientation: Orientation.HORIZONTAL });
		const view = (min: number, priority = LayoutPriority.Normal) => Object.assign(new TestView(dom.window.document, min, Infinity), { priority });
		split.addView(new TestView(dom.window.document, 40, 40), 40);
		split.addView(view(100), { type: 'invisible', cachedVisibleSize: 180 });
		for (const pane of [view(500), view(250, LayoutPriority.High), view(100), view(100), view(100, LayoutPriority.Low)]) {
			split.addView(pane, 300);
		}
		split.layout(1542.5, 400);
		split.distributeViewSizes();
		assert.deepEqual(Array.from({ length: split.length }, (_, index) => split.getViewSize(index)), [40, 0, 500, 250, 226, 226, 300.5]);
		assert.equal(split.getViewCachedVisibleSize(1), 180);
	} finally { dom.window.close(); }
});

test('SplitView options default to vertical proportional layout', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using split = new SplitView<number>(dom.window.document.body);
		split.addView(new TestView(dom.window.document, 0, Infinity), 200);
		split.addView(new TestView(dom.window.document, 0, Infinity), 600);
		split.layout(800, 400);
		split.layout(400, 400);
		assert.equal(split.orientation, Orientation.VERTICAL);
		assert.deepEqual([split.getViewSize(0), split.getViewSize(1)], [100, 300]);
	} finally { dom.window.close(); }
});

test('SplitView proportional layout preserves unequal pane ratios on either axis', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		for (const orientation of [Orientation.HORIZONTAL, Orientation.VERTICAL] as const) {
			using split = new SplitView<number>(dom.window.document.body, { orientation: orientation, proportionalLayout: true });
			for (const size of [200, 300, 500]) split.addView(new TestView(dom.window.document, 80, Infinity), size);
			split.layout(1_000, 400);
			split.layout(800, 600);
			assert.deepEqual([0, 1, 2].map(index => split.getViewSize(index)), [160, 240, 400]);
			split.layout(2_000, 300);
			assert.deepEqual([0, 1, 2].map(index => split.getViewSize(index)), [400, 600, 1_000]);
		}
	} finally { dom.window.close(); }
});

test('SplitView owns constrained pixel sizes and positions', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	const fixed = new TestView(dom.window.document, 35, 35);
	const center = new TestView(dom.window.document, 100, Infinity);
	const side = new TestView(dom.window.document, 180, 600);
	split.addView(fixed, 35);
	split.addView(center, 100);
	split.addView(side, 220);

	split.layout(500, 300);

	assert.equal(split.length, 3);
	assert.deepEqual(
		[0, 1, 2].map((index) => split.getViewSize(index)),
		[35, 172.5, 292.5],
	);
	assert.equal(split.el.querySelectorAll('.ash-sash').length, 1);
	const panes = split.el.querySelectorAll<HTMLElement>(
		'.ash-split-view-pane',
	);
	assert.equal(panes[0]?.style.left, '0px');
	assert.equal(panes[1]?.style.left, '35px');
	assert.equal(panes[2]?.style.left, '207.5px');
	assert.equal(panes[2]?.style.width, '292.5px');
	assert.deepEqual(side.layouts.at(-1), {
		size: 292.5,
		offset: 207.5,
		orthogonalSize: 300,
	});

	split.dispose();
	dom.window.close();
});

test('SplitView separates completed user resizing from code, visibility and reset notifications', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
		for (let index = 0; index < 3; index++) {
			split.addView(new TestView(dom.window.document, 50, Infinity), 200);
		}
		split.layout(600, 100);
		const completed: number[] = [];
		const resets: number[] = [];
		let geometryChanges = 0;
		split.onDidChangeViewSizes(() => geometryChanges++);
		split.onDidSashChange(index => completed.push(index));
		split.onDidSashReset(index => {
			resets.push(index);
			split.resetSash(index);
		});

		split.resizeView(0, 250);
		split.setViewVisible(2, false);
		split.setViewVisible(2, true);
		split.moveView(1, 2);
		split.moveView(2, 1);
		split.resetSash(0);
		split.distributeViewSizes();
		assert.ok(geometryChanges > 0);
		assert.deepEqual(completed, []);
		assert.deepEqual(resets, []);

		const first = split.sashes[0]!.element;
		first.dispatchEvent(pointerEvent(dom.window, 'pointerdown', 0));
		dom.window.dispatchEvent(pointerEvent(dom.window, 'pointermove', 30));
		dom.window.dispatchEvent(pointerEvent(dom.window, 'pointermove', 70));
		assert.deepEqual([0, 1, 2].map(index => split.getViewSize(index)), [270, 130, 200]);
		assert.deepEqual(completed, [], 'live geometry is available before the user completes the resize');
		dom.window.dispatchEvent(pointerEvent(dom.window, 'pointerup', 70));
		assert.deepEqual(completed, [0]);

		const second = split.sashes[1]!.element;
		second.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		assert.deepEqual(completed, [0, 1], 'keyboard resizing uses the same completion contract');
		second.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }));
		assert.deepEqual(resets, [1]);
		assert.deepEqual(completed, [0, 1], 'double-click reset has its own notification');
		assert.equal(split.getViewSize(1), split.getViewSize(2));
	} finally {
		dom.window.close();
	}
});

test('SplitView clamps absolute sash drag deltas without boundary jumps', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	const first = new TestView(dom.window.document, 100, 260);
	split.addView(first, 200);
	split.addView(new TestView(dom.window.document, 100, Infinity), 200);
	split.layout(400, 100);
	const sash = split.el.querySelector<HTMLElement>('.ash-sash');
	assert.ok(sash);

	const initialLayouts = first.layouts.length;
	let changes = 0;
	split.onDidChangeViewSizes(() => changes++);
	sash.dispatchEvent(pointerEvent(dom.window, 'pointerdown', 0));
	dom.window.dispatchEvent(pointerEvent(dom.window, 'pointermove', 150));
	dom.window.dispatchEvent(pointerEvent(dom.window, 'pointermove', 150));
	dom.window.dispatchEvent(pointerEvent(dom.window, 'pointermove', 140));
	dom.window.dispatchEvent(pointerEvent(dom.window, 'pointerup', 140));

	assert.equal(first.layouts.length - initialLayouts, 1);
	assert.equal(changes, 1);
	assert.deepEqual(
		[split.getViewSize(0), split.getViewSize(1)],
		[260, 140],
	);

	split.dispose();
	dom.window.close();
});

test('SplitView retains and restores hidden view size', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	const sidebar = new TestView(dom.window.document, 180, 600);
	const editor = new TestView(dom.window.document, 120, Infinity);
	split.addView(sidebar, 220);
	split.addView(editor, 580);
	split.layout(800, 600);

	split.setViewVisible(0, false);
	assert.equal(split.getViewCachedVisibleSize(0), 220);
	assert.equal(split.getViewSize(1), 800);
	assert.equal(sidebar.visible, false);
	assert.equal(sidebar.element.parentElement?.parentElement, split.el);

	split.setViewVisible(0, true);
	assert.equal(split.getViewSize(0), 220);
	assert.equal(split.getViewSize(1), 580);
	assert.equal(sidebar.visible, true);

	split.dispose();
	dom.window.close();
});

test('SplitView retains independently requested sizes through viewport constraints and visibility changes', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const document = dom.window.document;
		using split = new SplitView<number>(document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
		split.addView(Object.assign(new TestView(document, 50, 320), { preserveSize: true }), 160);
		split.addView(Object.assign(new TestView(document, 150, Infinity), { priority: LayoutPriority.High }), 0);
		split.addView(Object.assign(new TestView(document, 50, 480), { preserveSize: true }), { type: 'invisible', cachedVisibleSize: 220 });
		const sizes = () => [0, 1, 2].map(index => split.getViewSize(index));
		const choices = () => [0, 2].map(index => split.getViewLayoutSize(index));
		const changes: Array<[number, number]> = [];
		using listener = split.onDidSashChangePreferredSize(index => changes.push([index, split.getViewLayoutSize(index)]));

		split.layout(600, 100);
		split.setViewVisible(2, true);
		assert.deepEqual(sizes(), [160, 220, 220]);
		dragSash(dom.window, split.sashes[0]!.element, -30);
		split.sashes[1]!.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		assert.deepEqual(choices(), [130, 210]);
		assert.deepEqual(changes, [[0, 130], [2, 210]]);

		split.layout(350, 100);
		assert.deepEqual(sizes(), [60, 150, 140]);
		dragSash(dom.window, split.sashes[0]!.element, 0);
		split.setViewVisible(2, false);
		assert.deepEqual(sizes(), [130, 220, 0]);
		assert.deepEqual(choices(), [130, 210]);
		split.setViewVisible(2, true);
		split.resizeView(0, 160);
		assert.deepEqual(choices(), [160, 210]);
		split.layout(600, 100);
		assert.deepEqual(sizes(), [160, 230, 210]);
		assert.deepEqual(changes, [[0, 130], [2, 210]]);
	} finally {
		dom.window.close();
	}
});

test('SplitView snaps a leading view closed and restores it from the edge sash', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	const sidebar = new TestView(dom.window.document, 180, 600, true);
	split.addView(sidebar, 220);
	split.addView(new TestView(dom.window.document, 120, Infinity), 580);
	split.layout(800, 600);

	dragSash(dom.window, requiredSash(split.el), -140);

	assert.equal(split.isViewVisible(0), false);
	assert.equal(split.getViewCachedVisibleSize(0), 220);
	assert.equal(sidebar.visible, false);
	assert.equal(requiredSash(split.el).style.left, '0px');

	dragSash(dom.window, requiredSash(split.el), 100);

	assert.equal(split.isViewVisible(0), true);
	assert.equal(split.getViewSize(0), 180);
	assert.equal(split.getViewSize(1), 620);
	assert.equal(sidebar.visible, true);

	split.dispose();
	dom.window.close();
});

test('SplitView snaps a trailing view closed and restores it from the edge sash', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.VERTICAL });
	const panel = new TestView(dom.window.document, 80, Infinity, true);
	split.addView(new TestView(dom.window.document, 120, Infinity), 500);
	split.addView(panel, 200);
	split.layout(700, 900);

	dragSash(dom.window, requiredSash(split.el), 170);

	assert.equal(split.isViewVisible(1), false);
	assert.equal(split.getViewCachedVisibleSize(1), 200);
	assert.equal(panel.visible, false);
	assert.equal(requiredSash(split.el).style.top, '700px');

	dragSash(dom.window, requiredSash(split.el), -50);

	assert.equal(split.isViewVisible(1), true);
	assert.equal(split.getViewSize(0), 620);
	assert.equal(split.getViewSize(1), 80);
	assert.equal(panel.visible, true);

	split.dispose();
	dom.window.close();
});

test('SplitView sashes support keyboard resizing', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	split.addView(new TestView(dom.window.document, 40, Infinity), 100);
	split.addView(new TestView(dom.window.document, 40, Infinity), 100);
	split.layout(200, 100);
	const sash = split.el.querySelector<HTMLElement>('.ash-sash');
	assert.ok(sash);

	sash.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
		bubbles: true,
		key: 'ArrowRight',
	}));

	assert.deepEqual(
		[split.getViewSize(0), split.getViewSize(1)],
		[110, 90],
	);

	split.dispose();
	dom.window.close();
});

test('SplitView Alt-drag resizes the enclosed pane symmetrically', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	split.addView(new TestView(dom.window.document, 100, 400), 200);
	split.addView(new TestView(dom.window.document, 100, 400), 200);
	split.addView(new TestView(dom.window.document, 100, 400), 200);
	split.layout(600, 200);
	const sash = split.el.querySelectorAll<HTMLElement>(':scope > .ash-sash')[0];
	assert.ok(sash);

	dragSash(dom.window, sash, 30, true);

	assert.deepEqual([split.getViewSize(0), split.getViewSize(1), split.getViewSize(2)], [230, 140, 230]);
	split.dispose();
	dom.window.close();
});

test('SplitView rebases an active drag when Alt changes', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	split.addView(new TestView(dom.window.document, 100, 400), 200);
	split.addView(new TestView(dom.window.document, 100, 400), 200);
	split.addView(new TestView(dom.window.document, 100, 400), 200);
	split.layout(600, 200);
	const sash = requiredSash(split.el);

	sash.dispatchEvent(dragEvent(dom.window, sash, 'pointerdown', 0));
	dom.window.dispatchEvent(dragEvent(dom.window, sash, 'pointermove', 30));
	assert.deepEqual([split.getViewSize(0), split.getViewSize(1), split.getViewSize(2)], [230, 170, 200]);
	dom.window.dispatchEvent(dragEvent(dom.window, sash, 'pointermove', 31, true));
	assert.deepEqual([split.getViewSize(0), split.getViewSize(1), split.getViewSize(2)], [230, 170, 200]);
	dom.window.dispatchEvent(dragEvent(dom.window, sash, 'pointermove', 41, true));
	assert.deepEqual([split.getViewSize(0), split.getViewSize(1), split.getViewSize(2)], [240, 150, 210]);
	dom.window.dispatchEvent(dragEvent(dom.window, sash, 'pointermove', 42));
	assert.deepEqual([split.getViewSize(0), split.getViewSize(1), split.getViewSize(2)], [240, 150, 210]);
	dom.window.dispatchEvent(dragEvent(dom.window, sash, 'pointerup', 42));

	split.dispose();
	dom.window.close();
});

test('SplitView keeps a snap sash stable while its view hides and restores', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	dom.window.document.body.append(split.el);
	split.addView(new TestView(dom.window.document, 100, 400, true), 160);
	split.addView(new TestView(dom.window.document, 100, Infinity), 440);
	split.layout(600, 200);
	const sash = requiredSash(split.el);
	sash.focus();

	dragSash(dom.window, sash, -120);
	assert.equal(split.isViewVisible(0), false);
	assert.equal(requiredSash(split.el), sash);
	assert.equal(dom.window.document.activeElement, sash);
	assert.equal(sash.classList.contains('ash-sash-minimum'), true);

	dragSash(dom.window, sash, 60);
	assert.equal(split.isViewVisible(0), true);
	assert.equal(requiredSash(split.el), sash);
	assert.equal(dom.window.document.activeElement, sash);

	split.dispose();
	dom.window.close();
});

test('SplitView keyboard resizing crosses snap boundaries', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	split.addView(new TestView(dom.window.document, 100, 400, true), 100);
	split.addView(new TestView(dom.window.document, 100, Infinity), 500);
	split.layout(600, 200);
	const sash = requiredSash(split.el);

	sash.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' }));
	assert.equal(split.isViewVisible(0), false);
	sash.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }));
	assert.equal(split.isViewVisible(0), true);
	assert.equal(split.getViewSize(0), 100);

	split.dispose();
	dom.window.close();
});

test('SplitView disables a hidden outer snap sash when edge snapping is disabled', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	split.startSnappingEnabled = false;
	split.addView(new TestView(dom.window.document, 100, 400, true), 140);
	split.addView(new TestView(dom.window.document, 100, Infinity), 460);
	split.layout(600, 200);
	const sash = requiredSash(split.el);

	dragSash(dom.window, sash, -100);
	assert.equal(split.isViewVisible(0), false);

	assert.equal(sash.classList.contains('ash-sash-disabled'), true);
	assert.equal(sash.getAttribute('aria-disabled'), 'true');
	dragSash(dom.window, sash, 60);
	assert.equal(split.isViewVisible(0), false);

	split.startSnappingEnabled = true;
	assert.equal(sash.classList.contains('ash-sash-minimum'), true);
	dragSash(dom.window, sash, 60);
	assert.equal(split.isViewVisible(0), true);

	split.dispose();
	dom.window.close();
});

test('SplitView uses VS Code trailing snap threshold boundaries', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	split.addView(new TestView(dom.window.document, 100, Infinity), 500);
	split.addView(new TestView(dom.window.document, 100, 400, true), 100);
	split.layout(600, 200);
	const sash = requiredSash(split.el);

	dragSash(dom.window, sash, 50);
	assert.equal(split.isViewVisible(1), false);
	dragSash(dom.window, sash, -50);
	assert.equal(split.isViewVisible(1), false);
	dragSash(dom.window, sash, -51);
	assert.equal(split.isViewVisible(1), true);

	split.dispose();
	dom.window.close();
});

test('SplitView emits reset for a visible logical boundary', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	split.addView(new TestView(dom.window.document, 100, 400), 200);
	split.addView(new TestView(dom.window.document, 100, 400), 200);
	split.layout(400, 200);
	let resetBoundary = -1;
	split.onDidSashReset((index) => resetBoundary = index);

	requiredSash(split.el).dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }));

	assert.equal(resetBoundary, 0);
	split.dispose();
	dom.window.close();
});

test('SplitView keeps one interactive handle across hidden non-snapping panes', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	split.addView(new TestView(dom.window.document, 100, 400, true), 200);
	split.addView(new TestView(dom.window.document, 100, 400), { type: 'invisible', cachedVisibleSize: 200 });
	split.addView(new TestView(dom.window.document, 100, 400), 200);
	split.layout(400, 200);
	const leading = split.sashes[0]!.element;
	const trailing = split.sashes[1]!.element;
	const resets: number[] = [];
	split.onDidSashReset(index => resets.push(index));

	assert.equal(leading.style.left, trailing.style.left);
	assert.equal(leading.getAttribute('aria-disabled'), 'false');
	assert.equal(trailing.getAttribute('aria-disabled'), 'true');
	leading.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }));
	assert.deepEqual(resets, [0]);

	split.setViewVisible(1, true);
	assert.notEqual(leading.style.left, trailing.style.left);
	assert.equal(trailing.getAttribute('aria-disabled'), 'false');
	split.dispose();
	dom.window.close();
});

test('SplitView resize crosses adjacent constraints into farther panes', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	split.addView(new TestView(dom.window.document, 100, 300), 150);
	split.addView(new TestView(dom.window.document, 100, 160), 150);
	split.addView(new TestView(dom.window.document, 100, 400), 300);
	split.layout(600, 200);
	const sashes = split.el.querySelectorAll<HTMLElement>(':scope > .ash-sash');
	const first = sashes[0];
	assert.ok(first);

	dragSash(dom.window, first, 100);

	assert.deepEqual([split.getViewSize(0), split.getViewSize(1), split.getViewSize(2)], [250, 100, 250]);
	split.dispose();
	dom.window.close();
});

test('SplitView exposes only the sash next to a run of hidden snap views', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	split.addView(new TestView(dom.window.document, 100, Infinity), 400);
	split.addView(new TestView(dom.window.document, 100, 400, true), 200);
	split.addView(new TestView(dom.window.document, 100, 400, true), { type: 'invisible', cachedVisibleSize: 200 });
	split.layout(600, 200);
	split.setViewVisible(1, false);
	const sashes = split.el.querySelectorAll<HTMLElement>(':scope > .ash-sash');
	assert.equal(sashes.length, 2);

	assert.equal(sashes[0]?.classList.contains('ash-sash-maximum'), true);
	assert.equal(sashes[1]?.classList.contains('ash-sash-disabled'), true);
	dragSash(dom.window, sashes[0]!, -60);
	assert.equal(split.isViewVisible(1), true);
	assert.equal(sashes[1]?.classList.contains('ash-sash-maximum'), true);

	dragSash(dom.window, sashes[1]!, -60);
	assert.equal(split.isViewVisible(2), true);
	split.dispose();
	dom.window.close();
});

test('SplitView publishes snap visibility after applying the complete resize', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	const observedSizes: number[][] = [];
	class ObservingView extends TestView {
		override setVisible(visible: boolean): void {
			super.setVisible(visible);
			if (visible && split.length === 2) {
				observedSizes.push([split.getViewSize(0), split.getViewSize(1)]);
			}
		}
	}
	split.addView(new TestView(dom.window.document, 100, Infinity), 400);
	split.addView(new ObservingView(dom.window.document, 100, 500, true), 200);
	split.layout(600, 200);
	observedSizes.length = 0;
	const sash = requiredSash(split.el);
	dragSash(dom.window, sash, 160);
	dragSash(dom.window, sash, -60);

	assert.deepEqual(observedSizes, [[500, 100]]);
	split.dispose();
	dom.window.close();
});

test('SplitView validates view constraints before mounting', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const split = new SplitView<number>(dom.window.document.body, { proportionalLayout: false, orientation: Orientation.HORIZONTAL });
	assert.throws(
		() => split.addView(
			new TestView(dom.window.document, 100, 40),
			100,
		),
		/maximum size/,
	);
	assert.equal(split.length, 0);
	split.dispose();
	dom.window.close();
});

function pointerEvent(
	targetWindow: typeof browserEnvironment.window,
	type: string,
	clientX: number,
): Event {
	return new targetWindow.MouseEvent(type, {
		bubbles: true,
		button: 0,
		clientX,
	});
}

function requiredSash(container: HTMLElement): HTMLElement {
	const sash = container.querySelector<HTMLElement>(':scope > .ash-sash');
	assert.ok(sash);
	return sash;
}

function dragSash(
	targetWindow: typeof browserEnvironment.window,
	sash: HTMLElement,
	delta: number,
	altKey = false,
): void {
	sash.dispatchEvent(dragEvent(targetWindow, sash, 'pointerdown', 0, altKey));
	targetWindow.dispatchEvent(dragEvent(targetWindow, sash, 'pointermove', delta, altKey));
	targetWindow.dispatchEvent(dragEvent(targetWindow, sash, 'pointerup', delta, altKey));
}

function dragEvent(targetWindow: typeof browserEnvironment.window, sash: HTMLElement, type: string, coordinate: number, altKey = false): MouseEvent {
	const vertical = sash.classList.contains('ash-sash-vertical');
	return new targetWindow.MouseEvent(type, {
		bubbles: true,
		button: 0,
		altKey,
		clientX: vertical ? coordinate : 0,
		clientY: vertical ? 0 : coordinate,
	});
}

test('SplitView keeps fixed panes stable, swaps live panes and reveals the overflowing edge', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const { document } = dom.window;
		using split = new SplitView<number>(document.body, { orientation: Orientation.HORIZONTAL, scrollbarVisibility: ScrollbarVisibility.Auto });
		const views = [false, true, true].map(proportionalLayout => ({
			element: document.createElement('input'), onDidChange: AshEvent.None, minimumSize: 100, maximumSize: Infinity, proportionalLayout, layout() { },
		}));
		split.addViews(views.map((view, index) => ({ view, sizing: (index + 1) * 100 })));
		split.layout(600, 300);
		split.layout(1100, 300);
		assert.deepEqual(views.map((_, index) => split.getViewSize(index)), [100, 400, 600]);
		split.resizeSash(1, 80);
		assert.deepEqual(views.map((_, index) => split.getViewSize(index)), [100, 480, 520]);
		views[0]!.element.focus();
		split.swapViews(0, 2);
		assert.deepEqual(views.map((_, index) => split.getViewSize(index)), [100, 480, 520]);
		assert.equal(document.activeElement, views[0]!.element);
		assert.deepEqual(Array.from(split.el.querySelectorAll('input')), views.map(view => view.element).reverse());
		split.layout(250, 300);
		assert.equal(split.contentSize, 300);
		split.revealView(2);
		assert.equal(split.el.scrollLeft, 50);
		assert.deepEqual(split.removeAllViews(), [...views].reverse());
		assert.equal(split.length, 0);
	} finally { dom.window.close(); }
});
