import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ChatWorkingLogoAtlasCache, createChatWorkingLogoAtlas, type IChatWorkingLogoAtlas } from '../../../browser/widget/chatWorkingLogoAtlas.js';
import { ChatWorkingDotsController } from '../../../browser/widget/chatWorkingDotsController.js';
import { chatDotExitIteration, chatDotFrameDuration, chatDotUrl } from '../../../browser/widget/chatWorkingLogoDraw.js';

test('Working logo uses the next available dot seam, including later rotations', () => {
	const at = (frame: number) => frame * chatDotFrameDuration;
	assert.equal(chatDotExitIteration('thinking', at(10)), 54 / 110);
	assert.equal(chatDotExitIteration('thinking', at(53)), 1);
	assert.equal(chatDotExitIteration('running', at(15)), 18 / 75);
	assert.equal(chatDotExitIteration('running', at(75 + 16.5)), 1 + 37 / 75);
	assert.equal(chatDotExitIteration('running', at(75 + 40)), 1 + 56 / 75);
	assert.equal(chatDotExitIteration('reading', at(30)), 1);
});

test('Working logo retains the current seam at exact millisecond boundaries', () => {
	assert.equal(chatDotExitIteration('thinking', 1750), 54 / 110);
	assert.equal(chatDotExitIteration('thinking', 1750.01), 1);
	for (const activity of ['reading', 'writing'] as const) {
		assert.equal(chatDotExitIteration(activity, 2000), 1);
		assert.equal(chatDotExitIteration(activity, 2000.01), 2);
		assert.equal(chatDotExitIteration(activity, 4000), 2);
	}
	assert.equal(chatDotExitIteration('searching', 2000), 3);
	assert.equal(chatDotExitIteration('working', 4000), 3);
	assert.equal(chatDotExitIteration('running', -1), 18 / 75);
});

test('Working logo resolves artifact dot loop seams at 30 fps boundaries', () => {
	const at = (frame: number) => frame * chatDotFrameDuration;
	for (const activity of ['sheet', 'data'] as const) {
		assert.equal(chatDotExitIteration(activity, at(10)), 1);
		assert.equal(chatDotExitIteration(activity, at(27)), 1);
		assert.equal(chatDotExitIteration(activity, at(54 + 10)), 2);
	}
	assert.equal(chatDotExitIteration('slides', at(10)), 28 / 56);
	assert.equal(chatDotExitIteration('design', at(15)), 30 / 60);
	assert.equal(chatDotExitIteration('motion', at(10)), 28 / 56);
	assert.equal(chatDotExitIteration('docs', at(20)), 1);
	assert.equal(chatDotExitIteration('whiteboard', at(20)), 1);
});

test('Working logo loads only the latest still pose and ignores late decodes across turns', async () => {
	const dom = new JSDOM();
	try {
		const host = dom.window.document.createElement('span');
		host.animate = () => assert.fail('Reduced motion should not play any animation');
		const pending = new Map<string, DeferredPromise<void>>();
		dom.window.HTMLImageElement.prototype.decode = function () {
			const request = new DeferredPromise<void>();
			pending.set(this.src, request);
			return request.p;
		};
		using dots = new ChatWorkingDotsController(host);
		const mask = () => host.querySelector<HTMLElement>('.ash-chat-working-logo-atlas')?.style.maskImage;
		dots.update('thinking', true, true);
		assert.equal(pending.size, 0);
		dots.update('thinking', true, false);
		dots.update('reading', true, false);
		assert.deepEqual([...pending.keys()], [chatDotUrl('thinking'), chatDotUrl('reading')]);
		await pending.get(chatDotUrl('reading'))!.complete();
		assert.ok(mask()?.includes(chatDotUrl('reading')));
		await pending.get(chatDotUrl('thinking'))!.complete();
		assert.ok(mask()?.includes(chatDotUrl('reading')));

		dots.update('docs', true, false);
		const previous = pending.get(chatDotUrl('docs'))!;
		dots.reset();
		dots.update('docs', true, false);
		await previous.complete();
		assert.equal(mask(), undefined);
		await pending.get(chatDotUrl('docs'))!.error(new Error('Missing strip'));
		await pending.get(chatDotUrl('writing'))!.complete();
		assert.ok(mask()?.includes(chatDotUrl('writing')));
	} finally { dom.window.close(); }
});

const artwork = { font: '12px sans-serif', fontSize: 12, width: 12, height: 12, layers: [] };
const options = { width: 24, height: 24, color: 'white', artwork };
const atlas = (dispose: () => void = () => { }): IChatWorkingLogoAtlas => Object.assign(toDisposable(dispose), {
	url: 'blob:synthetic-atlas', width: 336, height: 336, frameWidth: 24, frameHeight: 24,
});

test('Working logo atlas shares pending and ready frames, then releases them with its window', async () => {
	const dom = new JSDOM();
	let renders = 0;
	let releases = 0;
	try {
		using cache = new ChatWorkingLogoAtlasCache(dom.window as unknown as Window, async () => { renders++; return atlas(() => releases++); });
		const first = cache.acquire(options);
		const second = cache.acquire({ color: 'white', height: 24, width: 24, artwork });
		assert.equal(first.object, second.object);
		await first.object;
		first.dispose();
		second.dispose();
		using reused = cache.acquire(options);
		assert.equal(await reused.object, await first.object);
		assert.equal(renders, 1);
		assert.equal(releases, 0);
		dom.window.dispatchEvent(new dom.window.Event('pagehide'));
		assert.equal(releases, 1);
		assert.throws(() => cache.acquire(options), isCancellationError);
	} finally { dom.window.close(); }
});

test('Working logo atlas evicts only unused entries when its memory budget is exceeded', async () => {
	const dom = new JSDOM();
	const released: number[] = [];
	try {
		using cache = new ChatWorkingLogoAtlasCache(dom.window as unknown as Window, async (_, value) => atlas(() => released.push(value.width)), 500_000);
		const first = cache.acquire(options);
		await first.object;
		using second = cache.acquire({ ...options, width: 25 });
		await second.object;
		assert.deepEqual(released, []);
		first.dispose();
		assert.deepEqual(released, [24]);
	} finally { dom.window.close(); }
});

test('Working logo atlas cancels the last pending consumer and disposes a late render', async () => {
	const dom = new JSDOM();
	let complete!: (value: IChatWorkingLogoAtlas) => void;
	let token!: CancellationToken;
	let releases = 0;
	try {
		using cache = new ChatWorkingLogoAtlasCache(dom.window as unknown as Window, (_, __, cancellation) => {
			token = cancellation;
			return new Promise(resolve => { complete = resolve; });
		});
		const reference = cache.acquire(options);
		await Promise.resolve();
		const rejection = assert.rejects(reference.object, isCancellationError);
		reference.dispose();
		assert.equal(token.isCancellationRequested, true);
		complete(atlas(() => releases++));
		await rejection;
		assert.equal(releases, 1);
	} finally { dom.window.close(); }
});

test('Working logo atlas retries failed generation and validates allocation boundaries', async () => {
	const dom = new JSDOM();
	let renders = 0;
	try {
		using cache = new ChatWorkingLogoAtlasCache(dom.window as unknown as Window, async () => {
			if (++renders === 1) throw new Error('Synthetic raster failure');
			return atlas();
		});
		using first = cache.acquire(options);
		await assert.rejects(first.object, /Synthetic raster failure/);
		using retry = cache.acquire(options);
		await retry.object;
		assert.equal(renders, 2);
		for (const width of [0, -1, 0.5, 129, NaN]) assert.throws(() => cache.acquire({ ...options, width }), RangeError);
		assert.throws(() => cache.acquire({ ...options, color: 'currentColor' }), TypeError);
		await assert.rejects(createChatWorkingLogoAtlas(dom.window as unknown as Window, options, CancellationToken.Cancelled), isCancellationError);
	} finally { dom.window.close(); }
});
