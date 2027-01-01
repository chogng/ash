// Compare shaped UTF-16 clusters and the ink at 96 CSS px per em against
// the retained browser shaper. No font bytes or paths leave this process.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { create } from 'fontkit';
import * as hb from 'harfbuzzjs';
import { initSync, CanvasOutlineFont } from '../../../.build/canvas-render/web/ash_canvas_render.js';

initSync({ module: readFileSync(new URL('../../../.build/canvas-render/web/ash_canvas_render_bg.wasm', import.meta.url)) });
const noto = 'test/smoke/fixtures/design-fonts/NotoSans.ttf';
const samples = [
	{ name: 'ligatures', file: noto, text: 'office AV B8' },
	{ name: 'tracking', file: noto, text: 'office AV', features: { liga: 0, clig: 0 } },
	{ name: 'combining', file: noto, text: 'q\u0301q\u0301e\u0301' },
	{ name: 'alternates', file: noto, text: 'Aa0', features: { aalt: 2 } },
	{ name: 'variable', file: noto, text: 'Variable fi 7', variations: { wght: 760, wdth: 83 } },
	{ name: 'CJK', file: 'resources/fonts/runtime/AshSansSC-Regular.ttf', text: '\u5de5\u4f5c\u4e2d\u6587' },
];
for (const [name, filename, text] of [
	['Japanese', 'msgothic.ttc', '\u65e5\u672c\u8a9e\u3042\u30ab'],
	['Korean', 'malgun.ttf', '\ud55c\uad6d\uc5b4'],
]) {
	const file = process.env.WINDIR && join(process.env.WINDIR, 'Fonts', filename);
	if (file && existsSync(file)) samples.push({ name, file, text });
}
const bidi = process.env.ASH_TEST_BIDI_FONT || (process.env.WINDIR && join(process.env.WINDIR, 'Fonts', 'arial.ttf'));
if (bidi && existsSync(bidi)) {
	samples.push(
		{ name: 'Arabic', file: bidi, text: '\u0645\u0631\u062d\u0628\u0627', rtl: true },
		{ name: 'Hebrew', file: bidi, text: '(\u05e9\u05dc\u05d5\u05dd)', rtl: true },
	);
} else console.warn('Set ASH_TEST_BIDI_FONT to a TrueType font with Arabic and Hebrew coverage to run RTL comparisons.');

function compare({ name, text, file, features = {}, variations = {}, rtl = false }) {
	const raw = readFileSync(file);
	const sourceFile = create(raw);
	const base = sourceFile.fonts?.[0] ?? sourceFile;
	const font = Object.keys(variations).length ? base.getVariation(variations) : base;
	const bytes = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
	const old = new hb.Font(new hb.Face(new hb.Blob(bytes), 0));
	old.setScale(font.unitsPerEm, font.unitsPerEm);
	old.setVariations(Object.entries(variations).map(([k, v]) => new hb.Variation(k, v)));
	const buffer = new hb.Buffer();
	buffer.addText(text);
	buffer.guessSegmentProperties();
	buffer.setDirection(rtl ? hb.Direction.RTL : hb.Direction.LTR);
	hb.shape(old, buffer, Object.entries(features).map(([k, v]) => new hb.Feature(k, v)));
	const infos = buffer.getGlyphInfos(), positions = buffer.getGlyphPositions();
	const source = new CanvasOutlineFont(raw);
	try {
		const faces = JSON.parse(source.faces());
		assert.equal(faces.length, sourceFile.fonts?.length ?? 1);
		assert.equal(faces[0].familyName, base.familyName);
		assert.equal(faces[0].postscriptName, base.postscriptName);
		assert.equal(faces[0].unitsPerEm, font.unitsPerEm);
		assert.equal(faces[0].weight, base['OS/2'].usWeightClass);
		assert.deepEqual(Object.keys(faces[0].variationAxes).sort(), Object.keys(base.variationAxes).sort());
		assert.ok(source.covers(0, text));
		assert.ok(!source.covers(faces.length, text));
		const { glyphs, outlines } = JSON.parse(source.shape(0, text, rtl, JSON.stringify({ features, variations })));
		assert.deepEqual(glyphs.map(g => [g.id, g.cluster]), infos.map(g => [g.codepoint, g.cluster]), name);
		assert.equal(outlines.length, new Set(glyphs.map(g => g.id)).size);
		let advance = 0, position = 0, bounds = 0;
		const scale = 96 / font.unitsPerEm;
		const paths = [];
		for (const [i, g] of glyphs.entries()) {
			assert.notEqual(g.id, 0, name);
			advance += g.xAdvance - positions[i].xAdvance;
			position = Math.max(position, Math.abs(advance), Math.abs(g.xOffset - positions[i].xOffset), Math.abs(g.yOffset - positions[i].yOffset));
			const ink = outlines[g.ink];
			const ref = font.getGlyph(g.id).path;
			if (!ref.commands.length) { assert.equal(ink.contours.length, 0); continue; }
			const { minX, maxX, minY, maxY } = ref.bbox;
			const [x, y, w, h] = ink.bounds;
			bounds = Math.max(bounds, Math.abs(x - minX), Math.abs(y - maxY), Math.abs(x + w - maxX), Math.abs(y - h - minY));
			paths.push({ ref: ref.toSVG(), ink, scale });
		}
		return { name, glyphs: glyphs.length, position: position * scale, bounds: bounds * scale, paths };
	} finally { source.free(); }
}

function inkError(samples) {
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = 240;
	const context = canvas.getContext('2d', { willReadFrequently: true });
	function pixels(path, scale) {
		context.setTransform(1, 0, 0, 1, 0, 0);
		context.clearRect(0, 0, 240, 240);
		context.setTransform(scale, 0, 0, -scale, 50, 160);
		context.fill(path);
		return context.getImageData(0, 0, 240, 240).data;
	}
	let diff = 0, total = 0;
	for (const { ref, ink, scale } of samples) {
		const [x, y, w, h] = ink.bounds;
		const actual = new Path2D();
		for (const row of ink.contours) {
			actual.moveTo(x + w * row[0][0], y - h * row[0][1]);
			for (let i = 0; i < row.length; i++) {
				const a = row[i], b = row[(i + 1) % row.length];
				actual.bezierCurveTo(x + w * a[4], y - h * a[5], x + w * b[2], y - h * b[3], x + w * b[0], y - h * b[1]);
			}
			actual.closePath();
		}
		const before = pixels(new Path2D(ref), scale), after = pixels(actual, scale);
		for (let i = 3; i < before.length; i += 4) {
			diff += Math.abs(before[i] - after[i]);
			total += before[i];
		}
	}
	return diff / total;
}

const browser = await chromium.launch();
try {
	const page = await browser.newPage({ deviceScaleFactor: 1 });
	const results = [];
	for (const sample of samples) {
		const { paths, ...row } = compare(sample);
		const difference = await page.evaluate(inkError, paths);
		results.push({ ...row, difference });
	}
	console.table(results);
	for (const row of results) {
		assert.ok(row.position < .5 && row.bounds < .5 && row.difference < .03, row.name);
	}
} finally { await browser.close(); }
