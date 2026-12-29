import { Event as AshEvent } from '../../common/event.js';
import { Orientation } from '../../browser/ui/sash/sash.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import { JSDOM } from 'jsdom';
import type { IPositionedRectangle } from '../../browser/geometry.js';
import { h } from '../../browser/dom.js';
import type { IBoundarySashes } from '../../browser/ui/sash/sash.js';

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

const { GridView } = await import('../../browser/ui/grid/gridview.js');

suite('GridView rendered scrolling', () => {
	const browser = useBrowserTests();
	test('focusing overflowing controls keeps the grid fixed while pane content can scroll', async () => {
		const { page } = browser;
		await page.goto('/gridview.html');
		const grid = page.locator('.ash-grid');
		const pane = page.locator('.scroller');
		await expect(pane).toBeVisible();
		const before = await pane.boundingBox();
		await page.getByRole('button', { name: 'Edge control', exact: true }).focus();
		await expect(page.getByRole('button', { name: 'Edge control', exact: true })).toBeFocused();
		expect(await grid.evaluate(element => [element.scrollLeft, element.scrollTop])).toEqual([0, 0]);
		expect(await pane.boundingBox()).toEqual(before);
		await pane.hover();
		await page.mouse.wheel(0, 200);
		await expect.poll(() => pane.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
		expect(await grid.evaluate(element => [element.scrollLeft, element.scrollTop])).toEqual([0, 0]);
	});
});

test('GridView delivers physical boundary sashes through nested axes and clears detached leaves', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		class BoundaryView extends TestView {
			boundaries: IBoundarySashes = {};
			setBoundarySashes(sashes: IBoundarySashes): void { this.boundaries = sashes; }
		}
		const topLeft = new BoundaryView(dom.window.document, 'topLeft');
		const bottomLeft = new BoundaryView(dom.window.document, 'bottomLeft');
		const topRight = new BoundaryView(dom.window.document, 'topRight');
		const bottomRight = new BoundaryView(dom.window.document, 'bottomRight');
		using grid = GridView.deserialize({
			orientation: Orientation.HORIZONTAL, width: 800, height: 600, root: {
				type: 'branch', size: 800,
				data: [[topLeft, bottomLeft], [topRight, bottomRight]].map(views => ({
					type: 'branch', size: 400,
					data: views.map(view => ({ type: 'leaf', data: view, size: 200 })),
				})),
			}
		}, { fromJSON: data => data as TestView });
		dom.window.document.body.append(grid.element);
		grid.layout(800, 400);
		assert.ok(topLeft.boundaries.right);
		assert.equal(topLeft.boundaries.right, topRight.boundaries.left);
		assert.equal(topLeft.boundaries.right, bottomLeft.boundaries.right);
		assert.equal(topLeft.boundaries.right.orientation, Orientation.VERTICAL);
		assert.ok(topLeft.boundaries.bottom);
		assert.equal(topLeft.boundaries.bottom, bottomLeft.boundaries.top);
		assert.equal(topLeft.boundaries.bottom.orientation, Orientation.HORIZONTAL);
		assert.equal(topLeft.boundaries.left, undefined);
		assert.equal(topLeft.boundaries.top, undefined);
		assert.equal(bottomRight.boundaries.right, undefined);
		assert.equal(bottomRight.boundaries.bottom, undefined);
		const outerLeft = new BoundaryView(dom.window.document, 'left');
		const outside = GridView.deserialize({
			orientation: Orientation.HORIZONTAL, width: 800, height: 600, root: {
				type: 'branch', size: 800,
				data: [outerLeft, new TestView(dom.window.document, 'right')].map(data => ({ type: 'leaf', data, size: 400 })),
			}
		}, { fromJSON: data => data as TestView });
		dom.window.document.body.append(outside.element);
		try {
			const outerSash = outerLeft.boundaries.right;
			assert.ok(outerSash);
			grid.boundarySashes = { left: outerSash };
			assert.equal(topLeft.boundaries.left, outerSash);
			assert.equal(bottomLeft.boundaries.left, outerSash);
			grid.style({ separatorBorder: 'red' });
			assert.equal(grid.element.querySelectorAll('.ash-split-view-separator-border').length, 3);
			grid.style({});
			assert.equal(grid.element.querySelectorAll('.ash-split-view-pane-with-separator').length, 0);
			grid.boundarySashes = {};
		} finally { outside.dispose(); }
		grid.removeView([0, 0]);
		assert.deepEqual(topLeft.boundaries, {});
		assert.equal(bottomLeft.boundaries.top, undefined);
		assert.equal(bottomLeft.boundaries.right, topRight.boundaries.left);
		grid.dispose();
		for (const view of [topLeft, bottomLeft, topRight, bottomRight]) {
			assert.deepEqual(view.boundaries, {});
		}
	} finally {
		dom.window.close();
	}
});

test('GridView sash updates lay out only leaves whose geometry changes', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const sidebar = new TestView(dom.window.document, 'sidebar', 100);
		const editor = new TestView(dom.window.document, 'editor', 100);
		const chat = new TestView(dom.window.document, 'chat', 100);
		using grid = GridView.deserialize({
			orientation: Orientation.HORIZONTAL, width: 800, height: 600, root: {
				type: 'branch', size: 800,
				data: [
					{ type: 'leaf', data: sidebar, size: 200 },
					{ type: 'leaf', data: editor, size: 400 },
					{ type: 'leaf', data: chat, size: 200 },
				],
			}
		}, { fromJSON: data => data as TestView });
		dom.window.document.body.append(grid.element);
		grid.layout(800, 400);
		const initialLayouts = [sidebar, editor, chat].map(view => view.layouts.length);
		const sash = grid.element.querySelectorAll<HTMLElement>('.ash-sash')[1]!;
		sash.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 600 }));
		dom.window.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: 640 }));
		dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup', { clientX: 640 }));
		assert.deepEqual([sidebar, editor, chat].map((view, index) => view.layouts.length - initialLayouts[index]!), [0, 1, 1]);
		assert.deepEqual(editor.layouts.at(-1), { width: 440, height: 400, top: 0, left: 200 });
		assert.deepEqual(chat.layouts.at(-1), { width: 160, height: 400, top: 0, left: 640 });
		Object.defineProperty(editor, 'minimumWidth', { value: 110 });
		sash.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 640 }));
		dom.window.dispatchEvent(new dom.window.MouseEvent('pointermove', { clientX: 640 }));
		dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup', { clientX: 640 }));
		assert.deepEqual([sidebar, editor, chat].map((view, index) => view.layouts.length - initialLayouts[index]!), [0, 2, 1]);
		// Explicit refresh must still reach content whose inset or constraints changed.
		grid.layout(800, 400);
		assert.deepEqual([sidebar, editor, chat].map((view, index) => view.layouts.length - initialLayouts[index]!), [1, 3, 2]);
	} finally {
		dom.window.close();
	}
});

class TestView {
	readonly onDidChange = AshEvent.None;
	toJSON(): object { return { id: this.id }; }
	readonly element: HTMLDivElement;
	readonly layouts: IPositionedRectangle[] = [];

	constructor(
		ownerDocument: Document,
		readonly id: string,
		readonly minimumWidth = 0,
		readonly maximumWidth = Number.POSITIVE_INFINITY,
		readonly minimumHeight = 0,
		readonly maximumHeight = Number.POSITIVE_INFINITY,
	) {
		this.element = h(ownerDocument, 'div');
		this.element.dataset.viewId = id;
	}

	layout(width: number, height: number, top: number, left: number): void {
		const bounds = { width, height, top, left };
		this.layouts.push(bounds);
	}
}

test('GridView adds and removes leaves by GridLocation', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const left = new TestView(dom.window.document, 'left', 100);
	const editor = new TestView(dom.window.document, 'editor', 100);
	const panel = new TestView(dom.window.document, 'panel', 100);
	const gridview = GridView.deserialize({
		orientation: Orientation.HORIZONTAL, width: 800, height: 600, root: {
			type: 'branch',
			size: 600,
			data: [
				{ type: 'leaf', data: left, size: 200 },
				{ type: 'leaf', data: editor, size: 400 },
			],
		}
	}, { fromJSON: data => data as TestView });
	dom.window.document.body.append(gridview.element);
	gridview.layout(600, 400);

	gridview.addView(panel, { type: 'split', index: 1 }, [1, 1]);

	assert.deepEqual(gridview.getViewLocation(editor), [1, 0]);
	assert.deepEqual(gridview.getViewLocation(panel), [1, 1]);
	assert.deepEqual(gridview.getViewSize([1, 0]), { width: 400, height: 200 });
	assert.deepEqual(gridview.getViewSize([1, 1]), { width: 400, height: 200 });

	assert.equal(gridview.removeView([1, 1]), panel);
	assert.deepEqual(gridview.getViewLocation(editor), [1]);
	assert.deepEqual(gridview.getViewSize([1]), { width: 400, height: 400 });
	assert.equal(panel.element.parentElement, null);

	gridview.dispose();
	dom.window.close();
});

test('GridView replaces a hidden view in place with its visibility and saved size intact', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const first = new TestView(dom.window.document, 'first');
		const previous = new TestView(dom.window.document, 'previous');
		const next = new TestView(dom.window.document, 'next');
		using grid = GridView.deserialize({
			orientation: Orientation.HORIZONTAL, width: 600, height: 400,
			root: {
				type: 'branch', size: 400,
				data: [{ type: 'leaf', data: first, size: 400 }, { type: 'leaf', data: previous, size: 200, visible: false }],
			},
		}, { fromJSON: data => data as TestView });
		dom.window.document.body.append(grid.element);
		grid.layout(600, 400);
		const pane = first.element.parentElement;
		assert.ok(previous.element.isConnected);
		assert.throws(() => grid.replaceView([1], first), /same view twice/);
		grid.replaceView([1], next);
		assert.ok(pane?.isConnected && first.element.parentElement === pane);
		assert.equal(previous.element.parentElement, null);
		assert.equal(grid.hasView(previous), false);
		assert.deepEqual(grid.getViewLocation(next), [1]);
		assert.equal(grid.isViewVisible([1]), false);
		assert.equal(grid.getViewCachedVisibleSize([1]), 200);
		grid.setViewVisible([1], true);
		assert.equal(next.layouts.at(-1)!.width, 200);
	} finally { dom.window.close(); }
});

test('GridView splits the saved weight after resizing without taking space from other panes', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const sidebar = new TestView(dom.window.document, 'sidebar');
		const first = new TestView(dom.window.document, 'first');
		const second = new TestView(dom.window.document, 'second');
		using grid = GridView.deserialize({
			orientation: Orientation.HORIZONTAL, width: 400, height: 600,
			root: {
				type: 'branch', size: 600,
				data: [{ type: 'leaf', data: sidebar, size: 100 }, { type: 'leaf', data: first, size: 300 }],
			},
		}, { fromJSON: data => data as TestView }, { preserveSplitWeights: true });
		grid.layout(800, 600);
		assert.equal(grid.getViewSize([1]).width, 600);
		grid.addView(second, { type: 'split', index: 1 }, [2]);
		const widths = () => [sidebar, first, second].map(view => view.layouts.at(-1)!.width);
		assert.deepEqual(widths(), [200, 300, 300]);
		grid.layout(400, 600);
		assert.deepEqual(widths(), [100, 150, 150]);
	} finally { dom.window.close(); }
});

test('GridView distributes only the insertion branch and lays out its final sizes once', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const sidebar = new TestView(dom.window.document, 'sidebar');
		const first = new TestView(dom.window.document, 'first', 0, Infinity, 100);
		const second = new TestView(dom.window.document, 'second', 0, Infinity, 100);
		const capped = new TestView(dom.window.document, 'capped', 0, Infinity, 100, 200);
		using grid = GridView.deserialize({
			orientation: Orientation.HORIZONTAL, width: 800, height: 600, root: {
				type: 'branch', size: 900,
				data: [
					{ type: 'leaf', data: sidebar, size: 300 },
					{
						type: 'branch', size: 600, data: [
							{ type: 'leaf', data: first, size: 300 },
							{ type: 'leaf', data: second, size: 701.5 },
						]
					},
				],
			}
		}, { fromJSON: data => data as TestView }, { preserveSplitWeights: true });
		dom.window.document.body.append(grid.element);
		grid.layout(900, 1001.5);
		grid.addView(capped, { type: 'distribute' }, [1, 1]);
		assert.deepEqual([first, capped, second].map(view => view.layouts.at(-1)?.height), [400.75, 200, 400.75]);
		assert.deepEqual([first, capped, second].map(view => view.layouts.length), [2, 1, 2]);
		assert.equal(grid.getViewSize([0]).width, 300);
		grid.layout(900, 1001.5);
		assert.deepEqual([first, capped, second].map(view => view.layouts.at(-1)?.height), [400.75, 200, 400.75]);
	} finally { dom.window.close(); }
});

test('GridView moves siblings while preserving their sizes', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const left = new TestView(dom.window.document, 'left');
	const editor = new TestView(dom.window.document, 'editor');
	const gridview = GridView.deserialize({
		orientation: Orientation.HORIZONTAL, width: 800, height: 600, root: {
			type: 'branch',
			size: 600,
			data: [
				{ type: 'leaf', data: left, size: 200 },
				{ type: 'leaf', data: editor, size: 400 },
			],
		}
	}, { fromJSON: data => data as TestView });
	dom.window.document.body.append(gridview.element);
	gridview.layout(600, 400);

	gridview.moveView([], 0, 1);

	assert.deepEqual(gridview.getViewLocation(editor), [0]);
	assert.deepEqual(gridview.getViewLocation(left), [1]);
	assert.deepEqual(gridview.getViewSize([0]), { width: 400, height: 400 });
	assert.deepEqual(gridview.getViewSize([1]), { width: 200, height: 400 });

	gridview.dispose();
	dom.window.close();
});

test('GridView removes an empty nested branch', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const nested = new TestView(dom.window.document, 'nested');
	const editor = new TestView(dom.window.document, 'editor');
	const gridview = GridView.deserialize({
		orientation: Orientation.HORIZONTAL, width: 800, height: 600, root: {
			type: 'branch',
			size: 600,
			data: [
				{
					type: 'branch',
					size: 200,
					data: [
						{ type: 'leaf', data: nested, size: 400 },
					],
				},
				{ type: 'leaf', data: editor, size: 400 },
			],
		}
	}, { fromJSON: data => data as TestView });
	dom.window.document.body.append(gridview.element);
	gridview.layout(600, 400);

	gridview.removeView([0, 0]);

	assert.deepEqual(gridview.getViewLocation(editor), [0]);
	assert.deepEqual(gridview.getViewSize([0]), { width: 600, height: 400 });

	gridview.dispose();
	dom.window.close();
});
