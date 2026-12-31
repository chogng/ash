import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { h } from '../../../base/browser/dom.js';
import assert from 'node:assert/strict';
import { test, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import { BufferDirtyTracker } from '../../browser/gpu/bufferDirtyTracker.js';
import { segmentContent } from '../../browser/gpu/contentSegmenter.js';
import { createObjectCollectionBuffer } from '../../browser/gpu/objectCollectionBuffer.js';
import { type TextureAtlas } from '../../browser/gpu/atlas/textureAtlas.js';
import { type GlyphRasterizer } from '../../browser/gpu/raster/glyphRasterizer.js';
import { RectangleRenderer } from '../../browser/gpu/rectangleRenderer.js';
import { DecorationStyleCache, type IDecorationStyleSet } from '../../browser/gpu/css/decorationStyleCache.js';
import { type ViewContext } from '../../common/viewModel/viewContext.js';
import { type ViewGpuContext } from '../../browser/gpu/viewGpuContext.js';
import { ViewScrollChangedEvent, ViewTokensChangedEvent } from '../../common/viewEvents.js';
import { ViewLineRenderingData } from '../../common/viewModel.js';
import { TextDirection } from '../../common/model.js';
import { ColorId, StandardTokenType, type ITokenPresentation } from '../../common/encodedTokenAttributes.js';
import { type IViewLineTokens } from '../../common/tokens/lineTokens.js';
import { type ViewportData } from '../../common/viewLayout/viewLinesViewportData.js';
import { type ViewLineOptions } from '../../browser/viewParts/viewLines/viewLineOptions.js';
import { observableValue } from '../../../base/common/observable.js';
import { Emitter } from '../../../base/common/event.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { DisposableTracker, installDisposableTracker } from '../../../base/common/lifecycle.js';
import { darkColorTheme } from '../../../platform/theme/common/colorTheme.js';
import { createColorTheme } from '../../../platform/theme/common/colorTheme.js';
import { ColorScheme } from '../../../platform/theme/common/theme.js';
import { FontStyle, TokenMetadata } from '../../common/encodedTokenAttributes.js';
import { SemanticTokenStyleResolver } from '../../browser/gpu/semanticTokenStyle.js';
import { EditorTheme } from '../../common/editorTheme.js';
import { EditorOption } from '../../common/config/editorOptions.js';
import { installEditorTestDom, installEditorTestGlobals } from './editorTestGlobals.js';

const browserEnvironment = new JSDOM('<!doctype html><body></body>');
const installedGlobals = installEditorTestDom(browserEnvironment, ['Node', 'Element', 'HTMLElement']);
suiteTeardown(() => {
	installedGlobals.dispose();
	browserEnvironment.window.close();
});

for (const reverse of [false, true]) {
	test(`GPU decoration cache preserves inherited and explicit styles in reverse order=${reverse}`, () => {
		type Style = Parameters<DecorationStyleCache['getOrCreateEntry']>;
		const explicit: Style = [0, false, 0, false, 0, 0];
		for (let field = 0; field < explicit.length; field++) {
			const cache = new DecorationStyleCache();
			const inherited: Style = [17, true, 0.5, true, 1, 19];
			const overridden = [...inherited] as Style;
			inherited[field] = undefined;
			overridden[field] = explicit[field];
			const styles = reverse ? [overridden, inherited] : [inherited, overridden];
			const ids = styles.map(style => cache.getOrCreateEntry(...style));
			assert.notEqual(ids[0], ids[1]);
			for (let index = 0; index < styles.length; index++) {
				const [color, bold, opacity, strikethrough, strikethroughThickness, strikethroughColor] = styles[index]!;
				assert.deepEqual(cache.getStyleSet(ids[index]!), { id: ids[index], color, bold, opacity, strikethrough, strikethroughThickness, strikethroughColor });
				assert.equal(cache.getOrCreateEntry(...styles[index]!), ids[index]);
			}
		}
	});
}

test('BufferDirtyTracker exposes one inclusive dirty range', () => {
	const tracker = new BufferDirtyTracker();
	assert.equal(tracker.isDirty, false);

	tracker.flag(8, 3);
	tracker.flag(2, 2);

	assert.deepEqual({ offset: tracker.dataOffset, size: tracker.dirtySize, dirty: tracker.isDirty }, { offset: 2, size: 9, dirty: true });
	tracker.clear();
	assert.deepEqual({ offset: tracker.dataOffset, size: tracker.dirtySize, dirty: tracker.isDirty }, { offset: undefined, size: undefined, dirty: false });
});

test('ObjectCollectionBuffer grows and compacts managed entries', () => {
	using collection = createObjectCollectionBuffer([{ name: 'x' }, { name: 'y' }] as const, 1);
	using first = collection.createEntry({ x: 1, y: 2 });
	using second = collection.createEntry({ x: 3, y: 4 });

	assert.equal(collection.entryCount, 2);
	assert.deepEqual([...collection.view.slice(0, collection.viewUsedSize)], [1, 2, 3, 4]);
	first.dispose();
	assert.equal(collection.entryCount, 1);
	assert.deepEqual([...collection.view.slice(0, collection.viewUsedSize)], [3, 4]);

	second.set('y', 9);
	assert.equal(second.get('y'), 9);
});

test('ContentSegmenter returns one entry for a complete grapheme', () => {
	const text = 'A👩‍💻B';
	const segmenter = segmentContent(text, false, false);

	assert.equal(segmenter.getSegmentAtIndex(0), 'A');
	assert.equal(segmenter.getSegmentAtIndex(1), '👩‍💻');
	assert.equal(segmenter.getSegmentAtIndex(2), undefined);
	assert.equal(segmenter.getSegmentAtIndex(text.length - 1), 'B');
});

for (const [property, value] of [
	['color', 0], ['bold', false], ['opacity', 0], ['strikethrough', false],
	['strikethroughThickness', 0], ['strikethroughColor', 0],
] as const) {
	for (const explicitFirst of [false, true]) {
		test(`GPU style cache preserves inherited and explicit ${property} (explicit first: ${explicitFirst})`, () => {
			const cache = new DecorationStyleCache();
			// Keep both entries non-empty so the inherited entry also goes through the cache.
			const inherited: IDecorationStyleSet = {
				color: undefined, bold: undefined, opacity: 1, strikethrough: undefined,
				strikethroughThickness: undefined, strikethroughColor: undefined,
			};
			if (property === 'opacity') { inherited.color = 0x123456ff; inherited.opacity = undefined; }
			const explicit = { ...inherited, [property]: value };
			const styles = explicitFirst ? [explicit, inherited] : [inherited, explicit];
			const ids = styles.map(style => cache.getOrCreateEntry(style.color, style.bold, style.opacity, style.strikethrough, style.strikethroughThickness, style.strikethroughColor));
			assert.notEqual(ids[0], ids[1]);
			for (const [index, style] of styles.entries()) {
				assert.deepEqual(cache.getStyleSet(ids[index]!), { id: ids[index], ...style });
				assert.equal(cache.getOrCreateEntry(style.color, style.bold, style.opacity, style.strikethrough, style.strikethroughThickness, style.strikethroughColor), ids[index]);
			}
			assert.equal(cache.getOrCreateEntry(undefined, undefined, undefined, undefined, undefined, undefined), 0);
			assert.equal(cache.getStyleSet(0), undefined);
		});
	}
}

test('Rust GPU frames pack visible glyphs, retain accurate offsets and skip unchanged writes', async () => {
	const { ViewportRenderStrategy } = await import('../../browser/gpu/renderStrategy/viewportRenderStrategy.js');
	const url = pathToFileURL('.build/editor-view/web/ash_editor_view.js');
	const bindings = await import(url.href);
	const { memory } = bindings.initSync({ module: await readFile(new URL('ash_editor_view_bg.wasm', url)) });
	withGpuBufferUsage(() => {
		const harness = createStrategyHarness();
		using strategy = new ViewportRenderStrategy(harness.context, harness.gpuContext, harness.device,
			{ value: harness.rasterizer }, { memory, GlyphFrame: bindings.GlyphFrame });
		const writes = () => harness.writes.filter(write => write.label === 'Ash Rust GPU glyphs');
		const semantic = Object.freeze([Object.freeze({ startColumn: 0, endColumn: 1, semanticType: 'variable' })]);
		Object.assign(harness.gpuContext, { getSemanticTokens: () => semantic, semanticStyleKey: {} });
		const initial = viewport(['a\t👩‍💻b', '', 'x'], 3500);
		assert.equal(strategy.update(initial, viewLineOptions()), 4);
		assert.equal(writes()[0]!.values.length, 4 * 4);
		assert.deepEqual(writes()[0]!.values.slice(0, 12), [0, 13, 1, 0, 32, 13, 1, 0, 40, 13, 1, 0]);
		assert.deepEqual(strategy.lineGeometries.get(3499)?.leftByOffset, [0, 8, 32, 32, 32, 32, 32, 40, 48]);
		harness.writes.length = 0;
		harness.glyphs.length = 0;
		assert.equal(strategy.update(initial, viewLineOptions()), 4);
		assert.equal(writes().length, 0);
		assert.equal(harness.glyphs.length, 0);
		Object.assign(harness.gpuContext, { semanticStyleKey: {} });
		strategy.update(initial, viewLineOptions());
		assert.equal(harness.glyphs.length, 4);
		Object.assign(harness.gpuContext, { canRender: () => false });
		assert.equal(strategy.update(initial, viewLineOptions()), 0);
		strategy.draw({ draw: () => assert.fail('stale glyphs') } as unknown as GPURenderPassEncoder, initial);
		Object.assign(harness.gpuContext, { canRender: () => true });
		assert.equal(strategy.update(initial, viewLineOptions()), 4);
		assert.equal(writes().at(-1)?.values.length, 16);
	});
});

test('Full-file GPU strategy writes canonical cells and draws from the document row', async () => {
	const { FullFileRenderStrategy } = await import('../../browser/gpu/renderStrategy/fullFileRenderStrategy.js');
	withGpuBufferUsage(() => {
		const harness = createStrategyHarness();
		using strategy = new FullFileRenderStrategy(harness.context, harness.gpuContext, harness.device, { value: harness.rasterizer });
		const viewportData = viewport(['ab'], 4, 7);

		const objectCount = strategy.update(viewportData, viewLineOptions());
		const cellWrite = harness.writes.find(write => write.label === 'Ash full-file GPU cells');
		assert.equal(objectCount, FullFileRenderStrategy.maxSupportedColumns);
		assert.equal(cellWrite?.offset, 3 * 6 * FullFileRenderStrategy.maxSupportedColumns * Float32Array.BYTES_PER_ELEMENT);
		assert.deepEqual(cellWrite?.values.slice(0, 12), [0, 13, 0, 0, 1, 0, 8, 13, 0, 0, 1, 0]);

		let drawArguments: readonly number[] | undefined;
		strategy.draw({ draw: (...args: number[]) => { drawArguments = args; } } as unknown as GPURenderPassEncoder, viewportData);
		assert.deepEqual(drawArguments, [6, FullFileRenderStrategy.maxSupportedColumns, 0, 3 * FullFileRenderStrategy.maxSupportedColumns]);
	});
});

test('Viewport GPU strategy preserves tab stops and complete grapheme cells', async () => {
	const { ViewportRenderStrategy } = await import('../../browser/gpu/renderStrategy/viewportRenderStrategy.js');
	withGpuBufferUsage(() => {
		const harness = createStrategyHarness();
		using strategy = new ViewportRenderStrategy(harness.context, harness.gpuContext, harness.device, { value: harness.rasterizer });
		const content = 'a\t👩‍💻b';
		const objectCount = strategy.update(viewport([content]), viewLineOptions());
		const cellWrite = [...harness.writes].reverse().find(write => write.label === 'Ash viewport GPU cells');
		const cells = cellWrite!.values;

		assert.equal(objectCount, 4);
		assert.deepEqual([cells[0], cells[6], cells[12]], [0, 32, 40]);
		assert.deepEqual([cells[4], cells[10], cells[16]], [1, 1, 1]);
		assert.deepEqual(strategy.lineGeometries.get(0)?.leftByOffset, [0, 8, 32, 32, 32, 32, 32, 40, 48]);
	});
});

test('viewport edits reuse other glyphs and clear stale cells on shortening and DOM fallback', async () => {
	const { ViewportRenderStrategy } = await import('../../browser/gpu/renderStrategy/viewportRenderStrategy.js');
	withGpuBufferUsage(() => {
		const harness = createStrategyHarness();
		using strategy = new ViewportRenderStrategy(harness.context, harness.gpuContext, harness.device, { value: harness.rasterizer });
		let domRow = 0;
		Object.assign(harness.gpuContext, { canRender: (_options: unknown, _viewport: unknown, line: number) => line !== domRow });
		const initial = viewport(['stable', 'abc'], 3500);
		const writes = () => harness.writes.filter(w => w.label === 'Ash viewport GPU cells');
		strategy.update(initial, viewLineOptions());
		harness.writes.length = 0;
		harness.glyphs.length = 0;
		strategy.update(initial, viewLineOptions());
		assert.equal(harness.glyphs.length, 0);
		assert.equal(writes().length, 0);
		strategy.reset();
		strategy.draw({ draw: () => assert.fail('invalidated glyphs cannot be drawn') } as unknown as GPURenderPassEncoder, initial);
		strategy.update(initial, viewLineOptions());
		harness.writes.length = 0;

		strategy.update(viewport(['stable', 'ab'], 3500), viewLineOptions());
		assert.deepEqual(writes(), [{ label: 'Ash viewport GPU cells', offset: (8 + 2) * 24, values: [0, 0, 0, 0, 0, 0] }]);
		harness.writes.length = 0;
		domRow = 3501;
		strategy.update(initial, viewLineOptions());
		assert.equal(strategy.lineGeometries.has(domRow - 1), false);
		assert.deepEqual(writes().map(w => [w.offset, ...w.values]), [[8 * 24, ...new Array(12).fill(0)]]);
	});
});

test('consecutive changed glyph rows share an upload while gaps separate writes', async () => {
	const { ViewportRenderStrategy } = await import('../../browser/gpu/renderStrategy/viewportRenderStrategy.js');
	withGpuBufferUsage(() => {
		const harness = createStrategyHarness();
		using strategy = new ViewportRenderStrategy(harness.context, harness.gpuContext, harness.device, { value: harness.rasterizer });
		strategy.update(viewport(['ab', 'cd', 'ef', 'gh']), viewLineOptions());
		harness.writes.length = 0;
		strategy.update(viewport(['a', 'c', 'ef', 'g']), viewLineOptions());
		assert.deepEqual(harness.writes.filter(w => w.label === 'Ash viewport GPU cells').map(w => [w.offset, w.values.length]),
			[[24, 3 * 6], [7 * 24, 6]]);
	});
});

test('viewport buffers shrink after a wide view and publish replacement bindings', async () => {
	const { ViewportRenderStrategy } = await import('../../browser/gpu/renderStrategy/viewportRenderStrategy.js');
	withGpuBufferUsage(() => {
		const harness = createStrategyHarness();
		using strategy = new ViewportRenderStrategy(harness.context, harness.gpuContext, harness.device, { value: harness.rasterizer });
		const sizes: number[] = [];
		using listener = strategy.onDidChangeBindGroupEntries(() => {
			const resource = strategy.bindGroupEntries[0]!.resource as GPUBufferBinding;
			sizes.push(resource.buffer.size);
		});
		strategy.update(viewport(['a'.repeat(1500)], 3500), viewLineOptions());
		strategy.update(viewport(['short'], 3500), viewLineOptions());
		assert.deepEqual(sizes, [2048 * 24, 8 * 24]);
	});
});

test('GPU strategies send semantic colors and font styles to the glyph atlas', async () => {
	const { ViewportRenderStrategy } = await import('../../browser/gpu/renderStrategy/viewportRenderStrategy.js');
	const { FullFileRenderStrategy } = await import('../../browser/gpu/renderStrategy/fullFileRenderStrategy.js');
	const { ViewGpuContext } = await import('../../browser/gpu/viewGpuContext.js');
	const theme = createColorTheme({
		id: 'gpu-semantic-test', label: 'GPU semantic test', colorScheme: ColorScheme.Dark, semanticTokenRules: [
			{ selector: 'variable', type: 'variable', modifiers: [], foreground: '#123456', fontStyle: 'italic underline' },
		]
	});
	const resolver = new SemanticTokenStyleResolver(theme, true);
	withGpuBufferUsage(() => {
		for (const Strategy of [ViewportRenderStrategy, FullFileRenderStrategy]) {
			const harness = createStrategyHarness();
			let resolutions = 0;
			Object.assign(harness.gpuContext, {
				getSemanticTokens: () => [{ startColumn: 1, endColumn: 4, semanticType: 'variable', semanticModifiers: [] }],
				resolveSemanticStyle: (...args: Parameters<typeof resolver.resolve>) => { resolutions++; return resolver.resolve(...args); },
			});
			using strategy = new Strategy(harness.context, harness.gpuContext, harness.device, { value: harness.rasterizer });
			strategy.update(viewport(['abcde']), viewLineOptions());
			assert.equal(harness.glyphs.length, 5);
			assert.equal(resolutions, 3);
			assert.equal(harness.glyphs[4]?.styleSetId, 0);
			assert.equal(harness.glyphs[3]?.styleSetId, harness.glyphs[1]?.styleSetId);
			assert.equal(harness.glyphs[0]?.styleSetId, 0);
			assert.equal(TokenMetadata.getFontStyle(harness.glyphs[1]!.metadata), FontStyle.Italic | FontStyle.Underline);
			assert.equal(ViewGpuContext.decorationStyleCache.getStyleSet(harness.glyphs[1]!.styleSetId)?.color, 0x123456ff);
		}
	});
});

test('semantic GPU rules follow type, modifier, language, and highlighting preference', () => {
	const theme = createColorTheme({
		id: 'gpu-semantic-specificity', label: 'GPU semantic specificity', colorScheme: ColorScheme.Dark, semanticTokenRules: [
			{ selector: '*.declaration', type: '*', modifiers: ['declaration'], foreground: '#112233' },
			{ selector: 'variable', type: 'variable', modifiers: [], foreground: '#445566' },
			{ selector: 'variable.declaration:typescript', type: 'variable', modifiers: ['declaration'], language: 'typescript', foreground: '#778899', fontStyle: 'bold' },
		]
	});
	const token = { startColumn: 0, endColumn: 1, semanticType: 'variable', semanticModifiers: ['declaration'], semanticLanguage: 'typescript' };
	const enabled = new SemanticTokenStyleResolver(theme, true).resolve(token, 0);
	const disabled = new SemanticTokenStyleResolver(theme, false).resolve(token, 0);
	assert.deepEqual({ color: enabled.color, style: TokenMetadata.getFontStyle(enabled.tokenMetadata) }, { color: 0x778899ff, style: FontStyle.Bold });
	assert.deepEqual(disabled, { tokenMetadata: 0, color: undefined });
});

test('Rectangle GPU rendering draws a clear pass into the caller-owned frame', async () => {
	const installedUsage = installEditorTestGlobals({ GPUBufferUsage: { COPY_DST: 1, STORAGE: 2, UNIFORM: 4, VERTEX: 8 } });
	const passes: GPURenderPassDescriptor[] = [];
	const ready = new DeferredPromise<void>();
	let ended = false;
	const device = {
		lost: new Promise<GPUDeviceLostInfo>(() => { }),
		queue: {
			writeBuffer: () => undefined,
			submit: () => undefined,
		},
		createBuffer: () => ({ destroy: () => undefined }),
		createShaderModule: () => ({}),
		createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
		createBindGroup: () => { void ready.complete(); return {}; },
		createCommandEncoder: () => encoder,
	} as unknown as GPUDevice;
	const encoder = {
		beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
			passes.push(descriptor);
			return { end: () => { ended = true; } };
		},
		finish: () => ({}),
	} as unknown as GPUCommandEncoder;
	const view = {} as GPUTextureView;
	let eventHandlerCount = 0;
	const context = {
		addEventHandler: () => { eventHandlerCount++; },
		removeEventHandler: () => { eventHandlerCount--; },
		viewLayout: {
			getCurrentScrollLeft: () => 10,
			getCurrentScrollTop: () => 20,
		},
	} as unknown as ViewContext;
	const canvas = h(browserEnvironment.window.document, 'canvas');
	canvas.width = 800;
	canvas.height = 600;
	Object.defineProperty(canvas.ownerDocument.defaultView!.navigator, 'gpu', {
		configurable: true,
		value: { getPreferredCanvasFormat: () => 'bgra8unorm' },
	});
	let configured = false;
	const canvasContext = {
		configure: () => { configured = true; },
		getCurrentTexture: () => ({ createView: () => view }),
	} as unknown as GPUCanvasContext;

	try {
		const renderer = new RectangleRenderer(context, observableValue('contentLeft', 0), observableValue('devicePixelRatio', 1), canvas, canvasContext, Promise.resolve(device));
		await ready.p;
		assert.equal(eventHandlerCount, 1);
		assert.equal(configured, true);
		const pass = renderer.beginFrame(encoder, { bigNumbersDelta: 0 } as ViewportData);
		assert.equal(ended, false);
		pass.end();
		const attachment = [...(passes[0]?.colorAttachments ?? [])][0] as GPURenderPassColorAttachment | undefined;
		assert.deepEqual({
			passCount: passes.length,
			view: attachment?.view,
			loadOp: attachment?.loadOp,
			storeOp: attachment?.storeOp,
			clearValue: attachment?.clearValue,
			ended,
		}, {
			passCount: 1,
			view,
			loadOp: 'clear',
			storeOp: 'store',
			clearValue: { r: 0, g: 0, b: 0, a: 0 },
			ended: true,
		});
		renderer.dispose();
		assert.equal(eventHandlerCount, 0);
	} finally {
		installedUsage.dispose();
	}
});

test('GPU initialization and canvas resizing request a fresh host frame and stop after disposal', async () => {
	const { ViewLinesGpu } = await import('../../browser/viewParts/viewLinesGpu/viewLinesGpu.js');
	const { ViewGpuContext } = await import('../../browser/gpu/viewGpuContext.js');
	const tracker = new DisposableTracker();
	using deletedGlyphs = new Emitter<void>();
	const originalDevice = ViewGpuContext.device;
	const originalDeviceSync = ViewGpuContext.deviceSync;
	const atlasDescriptor = Object.getOwnPropertyDescriptor(ViewGpuContext, 'atlas')!;
	const ready = new DeferredPromise<GPUDevice>();
	ViewGpuContext.device = ready.p;
	ViewGpuContext.deviceSync = undefined;
	Object.defineProperty(ViewGpuContext, 'atlas', {
		configurable: true,
		get: () => ({ onDidDeleteGlyphs: deletedGlyphs.event }),
	});
	const dimensions = observableValue('canvasDimensions', { width: 800, height: 300 });
	const handlers = new Set<object>();
	const context = {
		addEventHandler: (handler: object) => handlers.add(handler),
		removeEventHandler: (handler: object) => handlers.delete(handler),
	} as unknown as ViewContext;
	const gpuContext = {
		canvas: { domNode: h(browserEnvironment.window.document, 'canvas') },
		canvasDevicePixelDimensions: dimensions,
		devicePixelRatio: observableValue('pixelRatio', 1),
	} as unknown as ViewGpuContext;
	let requests = 0;
	const hostReady = new DeferredPromise<void>();
	using tracking = installDisposableTracker(tracker);
	const view = new ViewLinesGpu(context, gpuContext, () => {
		requests++;
		if (requests === 2) void hostReady.complete();
	});
	try {
		// This range belongs to the frame before the model was replaced.
		view.renderText({
			getViewLineRenderingData: () => { throw new RangeError('Stale viewport'); },
		} as unknown as ViewportData);
		view.onDidRender();
		await ready.complete({ lost: new Promise<GPUDeviceLostInfo>(() => { }) } as GPUDevice);
		await hostReady.p;
		assert.deepEqual(
			{ requests, dirty: view.shouldRender(), handlers: handlers.size },
			{ requests: 2, dirty: true, handlers: 1 },
		);
		view.onDidRender();
		const scroll = {
			oldWidth: 400, oldHeight: 300, oldScrollWidth: 480, oldScrollHeight: 300, oldScrollLeft: 0, oldScrollTop: 0,
			scrollWidth: 500, scrollHeight: 300, scrollLeft: 0, scrollTop: 0, width: 400, height: 300,
			scrollWidthChanged: true, scrollHeightChanged: false, scrollLeftChanged: false, scrollTopChanged: false,
			widthChanged: false, heightChanged: false, inSmoothScrolling: false,
		};
		view.handleEvents([new ViewScrollChangedEvent(scroll)]);
		assert.equal(view.shouldRender(), false, 'publishing text width does not redraw the same GPU frame');
		view.handleEvents([new ViewScrollChangedEvent({ ...scroll, scrollLeft: 20, scrollLeftChanged: true })]);
		assert.equal(view.shouldRender(), true);
		view.onDidRender();
		view.handleEvents([new ViewTokensChangedEvent([{ fromLineNumber: 1, toLineNumber: 96 }])]);
		assert.equal(view.shouldRender(), true);
		view.onDidRender();
		dimensions.set({ width: 400, height: 300 });
		assert.deepEqual({ requests, dirty: view.shouldRender() }, { requests: 3, dirty: true });
		view.dispose();
		dimensions.set({ width: 600, height: 300 });
		assert.deepEqual({ requests, handlers: handlers.size }, { requests: 3, handlers: 0 });
	} finally {
		view.dispose();
		deletedGlyphs.dispose();
		ViewGpuContext.device = originalDevice;
		ViewGpuContext.deviceSync = originalDeviceSync;
		Object.defineProperty(ViewGpuContext, 'atlas', atlasDescriptor);
	}
	tracker.assertNoLeaks();
});

for (const failure of ['initialization', 'device-loss'] as const) {
	test(`GPU ${failure} invalidates cached geometry and requests a DOM frame`, async () => {
		const { ViewLinesGpu } = await import('../../browser/viewParts/viewLinesGpu/viewLinesGpu.js');
		const { ViewGpuContext } = await import('../../browser/gpu/viewGpuContext.js');
		const originalDevice = ViewGpuContext.device;
		const originalDeviceSync = ViewGpuContext.deviceSync;
		const atlasDescriptor = Object.getOwnPropertyDescriptor(ViewGpuContext, 'atlas')!;
		const ready = new DeferredPromise<GPUDevice>();
		const lost = new DeferredPromise<GPUDeviceLostInfo>();
		const initialized = new DeferredPromise<void>();
		const fallback = new DeferredPromise<void>();
		using deletedGlyphs = new Emitter<void>();
		const handlers = new Set<object>();
		const context = {
			addEventHandler: (handler: object) => handlers.add(handler),
			removeEventHandler: (handler: object) => handlers.delete(handler),
		} as unknown as ViewContext;
		ViewGpuContext.device = ready.p;
		ViewGpuContext.deviceSync = undefined;
		Object.defineProperty(ViewGpuContext, 'atlas', {
			configurable: true,
			get: () => ({ onDidDeleteGlyphs: deletedGlyphs.event })
		});
		const gpuContext = {
			canvas: { domNode: h(browserEnvironment.window.document, 'canvas') },
			canvasDevicePixelDimensions: observableValue('canvasDimensions', { width: 800, height: 300 }),
			devicePixelRatio: observableValue('pixelRatio', 1),
			dispose: () => { void fallback.complete(); },
		} as unknown as ViewGpuContext;
		let requests = 0;
		const view = new ViewLinesGpu(context, gpuContext, () => {
			requests++;
			if (requests === 2) void initialized.complete();
		});
		try {
			if (failure === 'initialization') {
				await ready.error(new Error('Deliberate GPU device failure'));
			} else {
				await ready.complete({ lost: lost.p } as GPUDevice);
				await initialized.p;
				await lost.complete({ reason: 'unknown', message: 'Deliberate GPU device loss' } as GPUDeviceLostInfo);
			}
			await fallback.p;
			assert.equal(requests, failure === 'initialization' ? 2 : 3);
			assert.equal(view.shouldRender(), true);
			assert.equal(view.getLineWidth(1), undefined);
			view.renderText({ getViewLineRenderingData: () => { throw new Error('GPU rendering continued after fallback'); } } as unknown as ViewportData);
		} finally {
			view.dispose();
			ViewGpuContext.device = originalDevice;
			ViewGpuContext.deviceSync = originalDeviceSync;
			Object.defineProperty(ViewGpuContext, 'atlas', atlasDescriptor);
		}
		assert.equal(handlers.size, 0);
	});
}

test('ViewGpuContext exposes observable canvas geometry and releases view handlers', async () => {
	const pendingAdapter = new DeferredPromise<GPUAdapter | null>();
	let destroyedLateDevices = 0;
	const resizeCallbacks: ResizeObserverCallback[] = [];
	let disconnected = false;
	class TestResizeObserver implements ResizeObserver {
		constructor(callback: ResizeObserverCallback) { resizeCallbacks.push(callback); }
		public observe(): void { }
		public unobserve(): void { }
		public disconnect(): void { disconnected = true; }
		public takeRecords(): ResizeObserverEntry[] { return []; }
	}
	const canvasContext = { configure: () => undefined, unconfigure: () => undefined } as unknown as GPUCanvasContext;
	const canvasPrototype = browserEnvironment.window.HTMLCanvasElement.prototype;
	const originalGetContext = Object.getOwnPropertyDescriptor(canvasPrototype, 'getContext');
	const originalResizeObserver = Object.getOwnPropertyDescriptor(browserEnvironment.window, 'ResizeObserver');
	const originalGpu = Object.getOwnPropertyDescriptor(browserEnvironment.window.navigator, 'gpu');
	Object.defineProperty(canvasPrototype, 'getContext', {
		configurable: true,
		value: (type: string) => type === 'webgpu' ? canvasContext : null,
	});
	Object.defineProperty(browserEnvironment.window, 'ResizeObserver', { configurable: true, value: TestResizeObserver });
	Object.defineProperty(browserEnvironment.window.navigator, 'gpu', {
		configurable: true,
		value: {
			getPreferredCanvasFormat: () => 'bgra8unorm',
			requestAdapter: () => pendingAdapter.p,
		},
	});
	const configurationEmitter = new Emitter<{ hasChanged(option: EditorOption): boolean; }>();
	const state = { contentLeft: 24, verticalScrollbarSize: 12 };
	const handlers = new Set<object>();
	const context = {
		configuration: {
			onDidChange: configurationEmitter.event,
			options: {
				get(option: EditorOption) {
					if (option === EditorOption.layoutInfo) return { contentLeft: state.contentLeft };
					if (option === EditorOption.scrollbar) return { verticalScrollbarSize: state.verticalScrollbarSize };
					throw new RangeError(`Unexpected editor option: ${option}`);
				},
			},
		},
		theme: new EditorTheme(darkColorTheme),
		addEventHandler: (handler: object) => handlers.add(handler),
		removeEventHandler: (handler: object) => handlers.delete(handler),
		viewLayout: {},
	} as unknown as ViewContext;

	try {
		const { ViewGpuContext } = await import('../../browser/gpu/viewGpuContext.js');
		const gpuContext = new ViewGpuContext(context);
		browserEnvironment.window.document.body.append(gpuContext.canvas.domNode);
		assert.deepEqual({
			className: gpuContext.canvas.domNode.className,
			ariaHidden: gpuContext.canvas.domNode.getAttribute('aria-hidden'),
			context: gpuContext.ctx,
			devicePixelRatio: gpuContext.devicePixelRatio.get(),
			contentLeft: gpuContext.contentLeft.get(),
			dimensions: gpuContext.canvasDevicePixelDimensions.get(),
			paddingRight: gpuContext.canvas.domNode.style.paddingRight,
			handlerCount: handlers.size,
		}, {
			className: 'stanza-editor-gpu-canvas',
			ariaHidden: 'true',
			context: canvasContext,
			devicePixelRatio: 1,
			contentLeft: 24,
			dimensions: { width: 300, height: 150 },
			paddingRight: '12px',
			handlerCount: 2,
		});

		resizeCallbacks[0]!([{
			target: gpuContext.canvas.domNode,
			devicePixelContentBoxSize: [{ inlineSize: 640, blockSize: 480 }],
		} as unknown as ResizeObserverEntry], {} as ResizeObserver);
		state.contentLeft = 40;
		state.verticalScrollbarSize = 16;
		configurationEmitter.fire({ hasChanged: option => option === EditorOption.layoutInfo || option === EditorOption.scrollbar });
		assert.deepEqual({
			dimensions: gpuContext.canvasDevicePixelDimensions.get(),
			contentLeft: gpuContext.contentLeft.get(),
			paddingRight: gpuContext.canvas.domNode.style.paddingRight,
		}, {
			dimensions: { width: 640, height: 480 },
			contentLeft: 40,
			paddingRight: '16px',
		});

		gpuContext.dispose();
		assert.deepEqual({ handlerCount: handlers.size, disconnected, connected: gpuContext.canvas.domNode.isConnected }, { handlerCount: 0, disconnected: true, connected: false });
		const pendingDevice = ViewGpuContext.device!;
		browserEnvironment.window.dispatchEvent(new browserEnvironment.window.Event('pagehide'));
		await pendingAdapter.complete({
			requestDevice: async () => ({ destroy: () => { destroyedLateDevices++; } }) as GPUDevice,
		} as GPUAdapter);
		await assert.rejects(pendingDevice, { name: 'CancellationError' });
		assert.deepEqual({ destroyedLateDevices, device: ViewGpuContext.device, ready: ViewGpuContext.deviceSync }, { destroyedLateDevices: 1, device: undefined, ready: undefined });
	} finally {
		browserEnvironment.window.dispatchEvent(new browserEnvironment.window.Event('pagehide'));
		configurationEmitter.dispose();
		if (originalGetContext) Object.defineProperty(canvasPrototype, 'getContext', originalGetContext);
		if (originalResizeObserver) Object.defineProperty(browserEnvironment.window, 'ResizeObserver', originalResizeObserver);
		else Reflect.deleteProperty(browserEnvironment.window, 'ResizeObserver');
		if (originalGpu) Object.defineProperty(browserEnvironment.window.navigator, 'gpu', originalGpu);
		else Reflect.deleteProperty(browserEnvironment.window.navigator, 'gpu');
	}
});

function fixedGlyphAtlas(): TextureAtlas {
	return {
		getGlyph: () => ({
			pageIndex: 0,
			glyphIndex: 1,
			x: 0,
			y: 0,
			w: 8,
			h: 10,
			originOffsetX: 0,
			originOffsetY: 0,
			fontBoundingBoxAscent: 8,
			fontBoundingBoxDescent: 2,
		}),
	} as unknown as TextureAtlas;
}

interface BufferWrite {
	readonly label: string;
	readonly offset: number;
	readonly values: number[];
}

function createStrategyHarness(): {
	readonly context: ViewContext;
	readonly gpuContext: ViewGpuContext;
	readonly device: GPUDevice;
	readonly rasterizer: GlyphRasterizer;
	readonly writes: BufferWrite[];
	readonly glyphs: { readonly chars: string; readonly metadata: number; readonly styleSetId: number; }[];
} {
	const writes: BufferWrite[] = [];
	const glyphs: { chars: string; metadata: number; styleSetId: number; }[] = [];
	const labels = new WeakMap<object, string>();
	const device = {
		queue: {
			writeBuffer: (buffer: object, offset: number, data: AllowSharedBufferSource, dataOffset?: number, size?: number) => {
				let values: Float32Array;
				if (data instanceof ArrayBuffer) {
					const byteOffset = dataOffset ?? 0;
					values = new Float32Array(data, byteOffset, size === undefined ? undefined : size / Float32Array.BYTES_PER_ELEMENT);
				} else {
					const view = data as ArrayBufferView;
					values = new Float32Array(view.buffer, view.byteOffset, view.byteLength / Float32Array.BYTES_PER_ELEMENT);
				}
				writes.push({ label: labels.get(buffer) ?? '', offset, values: [...values] });
			},
		},
		createBuffer: (descriptor: GPUBufferDescriptor) => {
			const buffer = { size: descriptor.size, destroy: () => undefined };
			labels.set(buffer, descriptor.label?.toString() ?? '');
			return buffer;
		},
	} as unknown as GPUDevice;
	const context = {
		theme: { value: darkColorTheme },
		addEventHandler: () => undefined,
		removeEventHandler: () => undefined,
		viewLayout: {
			getCurrentScrollLeft: () => 0,
			getCurrentScrollTop: () => 0,
		},
	} as unknown as ViewContext;
	const gpuContext = {
		devicePixelRatio: observableValue('devicePixelRatio', 1),
		atlas: {
			getGlyph: (_rasterizer: GlyphRasterizer, chars: string, metadata: number, styleSetId: number) => {
				glyphs.push({ chars, metadata, styleSetId });
				return fixedGlyphAtlas().getGlyph(_rasterizer, chars, metadata, styleSetId, 0);
			}
		},
		decorationStyleCache: new DecorationStyleCache(),
		decorationCssRuleExtractor: { getStyleRules: () => [] },
		canvas: {},
		canRender: () => true,
		getSemanticTokens: () => [],
		resolveSemanticStyle: (_token: unknown, metadata: number) => ({ tokenMetadata: metadata, color: undefined }),
	} as unknown as ViewGpuContext;
	const rasterizer = {
		devicePixelRatio: 1,
		getTextMetrics: () => ({ width: 8 }),
	} as unknown as GlyphRasterizer;
	return { context, gpuContext, device, rasterizer, writes, glyphs };
}

function viewport(contents: readonly string[], startLineNumber = 1, bigNumbersDelta = 0): ViewportData {
	const lines = contents.map(content => new ViewLineRenderingData(
		1,
		content.length + 1,
		content,
		false,
		false,
		true,
		lineTokens(content),
		[],
		4,
		0,
		TextDirection.LTR,
		false,
	));
	return {
		startLineNumber,
		selections: [],
		endLineNumber: startLineNumber + lines.length - 1,
		relativeVerticalOffset: lines.map((_, index) => index * 20),
		bigNumbersDelta,
		lineHeight: 20,
		getViewLineRenderingData: (lineNumber: number) => lines[lineNumber - startLineNumber]!,
	} as unknown as ViewportData;
}

function viewLineOptions(): ViewLineOptions {
	return {
		spaceWidth: 8,
		useMonospaceOptimizations: false,
		fontLigatures: '',
	} as ViewLineOptions;
}

function lineTokens(content: string): IViewLineTokens {
	const tokens: IViewLineTokens = {
		languageIdCodec: { encodeLanguageId: () => 0, decodeLanguageId: () => 'plaintext' },
		equals: other => other === tokens,
		getCount: () => 1,
		getStandardTokenType: () => StandardTokenType.Other,
		getForeground: () => ColorId.DefaultForeground,
		getEndOffset: () => content.length,
		getClassName: () => '',
		getInlineStyle: () => '',
		getPresentation: (): ITokenPresentation => ({ foreground: ColorId.DefaultForeground, italic: false, bold: false, underline: false, strikethrough: false }),
		findTokenIndexAtOffset: () => 0,
		getLineContent: () => content,
		getMetadata: () => 0,
		getLanguageId: () => 'plaintext',
		getTokenText: () => content,
		forEach: callback => callback(0),
	};
	return tokens;
}

function withGpuBufferUsage(callback: () => void): void {
	const installedUsage = installEditorTestGlobals({ GPUBufferUsage: { COPY_DST: 1, STORAGE: 2, UNIFORM: 4, VERTEX: 8 } });
	try {
		callback();
	} finally {
		installedUsage.dispose();
	}
}
