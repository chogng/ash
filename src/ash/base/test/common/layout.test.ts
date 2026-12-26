import { strict as assert } from 'node:assert';
import { test } from 'mocha';
import {
	AnchorAlignment,
	AnchorAxisAlignment,
	AnchorPosition,
	layout2d,
} from '../../common/layout.js';

const viewport = { left: 0, top: 0, width: 800, height: 600 };
const view = { width: 200, height: 120 };

test('layout2d uses the requested side and alignment when they fit', () => {
	const result = layout2d(
		viewport,
		view,
		{ left: 100, top: 100, width: 80, height: 30 },
		{ gap: 4 },
	);

	assert.equal(result.left, 100);
	assert.equal(result.top, 134);
	assert.equal(result.anchorAlignment, AnchorAlignment.Left);
	assert.equal(result.anchorPosition, AnchorPosition.Below);
});

test('layout2d flips above when there is no room below', () => {
	const result = layout2d(
		viewport,
		view,
		{ left: 100, top: 550, width: 80, height: 30 },
		{ gap: 4 },
	);

	assert.equal(result.top, 426);
	assert.equal(result.anchorPosition, AnchorPosition.Above);
});

test('layout2d flips cross-axis alignment before clamping', () => {
	const result = layout2d(
		viewport,
		view,
		{ left: 750, top: 100, width: 40, height: 30 },
	);

	assert.equal(result.left, 590);
	assert.equal(result.anchorAlignment, AnchorAlignment.Right);
});

test('layout2d centers a view on its anchor and clamps it at the viewport edge', () => {
	const centered = layout2d(viewport, { width: 120, height: 40 }, { left: 100, top: 50, width: 24, height: 24 }, { anchorAlignment: AnchorAlignment.Center });
	const clamped = layout2d(viewport, { width: 120, height: 40 }, { left: 780, top: 50, width: 24, height: 24 }, { anchorAlignment: AnchorAlignment.Center });

	assert.deepEqual([centered.left, clamped.left, clamped.anchorAlignment], [52, 680, AnchorAlignment.Center]);
});

test('layout2d respects a non-zero visual viewport origin', () => {
	const result = layout2d(
		{ left: 30, top: 20, width: 300, height: 200 },
		{ width: 400, height: 260 },
		{ left: 100, top: 80, width: 40, height: 20 },
	);

	assert.equal(result.left, 30);
	assert.equal(result.top, 20);
});

test('layout2d keeps a popup visible after the anchor scrolls past either viewport edge', () => {
	const visible = { left: 30, top: 20, width: 300, height: 200 };
	assert.equal(layout2d(visible, view, { left: 50, top: -100, width: 30, height: 20 }).top, 20);
	assert.equal(layout2d(visible, view, { left: 400, top: 30, width: 30, height: 20 }, {
		anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
	}).left, 130);
});

test('layout2d supports horizontal anchored views', () => {
	const result = layout2d(
		viewport,
		{ width: 160, height: 100 },
		{ left: 700, top: 200, width: 80, height: 40 },
		{
			anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
			anchorPosition: AnchorPosition.Below,
			anchorAlignment: AnchorAlignment.Left,
			gap: 8,
		},
	);

	assert.equal(result.left, 532);
	assert.equal(result.top, 200);
	assert.equal(result.anchorPosition, AnchorPosition.Above);
});

test('automatic alignment uses the local region when both sides fit the window', () => {
	const anchor = { left: 250, top: 120, width: 30, height: 28 };
	const place = (left: number, width: number) => layout2d(viewport, view, anchor, {
		anchorAlignment: AnchorAlignment.Auto, alignmentRegion: { ...viewport, left, width },
	});
	assert.equal(place(0, 300).left, 80);
	assert.equal(place(220, 580).left, 250);
	assert.equal(place(0, 530).left, 250);
});

test('automatic alignment prioritizes window fit and clamps on the roomier side', () => {
	const place = (left: number, width: number, regionLeft: number) => layout2d(
		{ ...viewport, left: 50 }, { ...view, width }, { left, top: 550, width: 20, height: 24 },
		{ anchorAlignment: AnchorAlignment.Auto, alignmentRegion: { ...viewport, left: regionLeft, width: 150 } },
	);
	assert.equal(place(170, 200, 50).left, 170);
	assert.equal(place(720, 200, 700).left, 540);
	const right = place(380, 550, 260);
	assert.deepEqual([right.left, right.anchorAlignment, right.anchorPosition], [300, AnchorAlignment.Left, AnchorPosition.Above]);
	const left = place(510, 550, 500);
	assert.deepEqual([left.left, left.anchorAlignment], [50, AnchorAlignment.Right]);
});
