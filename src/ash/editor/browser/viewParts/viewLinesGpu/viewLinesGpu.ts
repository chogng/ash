import { MutableDisposable, toDisposable, type IReference } from '../../../../base/common/lifecycle.js';
import { raceCancellation } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { autorun } from '../../../../base/common/observable.js';
import { ViewGpuContext } from '../../gpu/viewGpuContext.js';
import { GPULifecycle } from '../../gpu/gpuDisposable.js';
import { GlyphRasterizer } from '../../gpu/raster/glyphRasterizer.js';
import { BindingId, type GpuLineGeometry, type IGpuRenderStrategy } from '../../gpu/gpu.js';
import { loadGlyphFrame, type GlyphFrameModule } from '../../gpu/renderStrategy/glyphFrame.js';
import { FullFileRenderStrategy } from '../../gpu/renderStrategy/fullFileRenderStrategy.js';
import { ViewportRenderStrategy } from '../../gpu/renderStrategy/viewportRenderStrategy.js';
import { type RenderingContext } from '../../view/renderingContext.js';
import { ViewPart } from '../../view/viewPart.js';
import { type ViewContext } from '../../../common/viewModel/viewContext.js';
import { Position } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';
import { HorizontalPosition, HorizontalRange, type IViewLines, LineVisibleRanges } from '../../view/renderingContext.js';
import { type ViewRevealRangeRequestEvent, type ViewScrollChangedEvent, type ViewTokensChangedEvent } from '../../../common/viewEvents.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { type ViewportData } from '../../../common/viewLayout/viewLinesViewportData.js';
import { ViewLineOptions } from '../viewLines/viewLineOptions.js';
import { TextureAtlas } from '../../gpu/atlas/textureAtlas.js';
import { TextureAtlasPage } from '../../gpu/atlas/textureAtlasPage.js';
import { quadVertices } from '../../gpu/gpuUtils.js';
const GLYPH_INFO_FLOATS = 6;

/** Draws eligible visible text rows through the VS Code-aligned WebGPU glyph-atlas path. */
export class ViewLinesGpu extends ViewPart implements IViewLines {
	private readonly canvas: HTMLCanvasElement;
	private readonly vertexBuffer = this._register(new MutableDisposable<IReference<GPUBuffer>>());
	private readonly layoutInfoBuffer = this._register(new MutableDisposable<IReference<GPUBuffer>>());
	private readonly atlasInfoBuffer = this._register(new MutableDisposable<IReference<GPUBuffer>>());
	private readonly glyphStorageBuffer = this._register(new MutableDisposable<IReference<GPUBuffer>>());
	private readonly atlasTexture = this._register(new MutableDisposable<IReference<GPUTexture>>());
	private readonly renderStrategy = this._register(new MutableDisposable<IGpuRenderStrategy>());
	private readonly renderStrategyBindGroupListener = this._register(new MutableDisposable());
	private readonly atlasListener = this._register(new MutableDisposable());
	private pipeline: GPURenderPipeline | undefined;
	private sampler: GPUSampler | undefined;
	private bindGroup: GPUBindGroup | undefined;
	private uploadedPageVersions: number[] = [];
	private readonly rasterizer = this._register(new MutableDisposable<GlyphRasterizer>());
	private device: GPUDevice | undefined;
	private frameModule: GlyphFrameModule | undefined;
	private initialized = false;
	private failed = false;
	private lastLineGeometries: ReadonlyMap<number, GpuLineGeometry> | undefined;
	private lastViewportData: ViewportData | undefined;
	private visibleObjectCount = 0;
	private readonly uploadedLayout = new Float32Array(6);
	private readonly initialization = new CancellationTokenSource();

	constructor(
		context: ViewContext,
		private readonly viewGpuContext: ViewGpuContext,
		private readonly requestRender: () => void,
	) {
		super(context);
		this._register(toDisposable(() => this.initialization.dispose(true)));
		this.canvas = this.viewGpuContext.canvas.domNode;
		this._register(autorun(reader => {
			this.viewGpuContext.canvasDevicePixelDimensions.read(reader);
			// Canvas changes require a fresh host frame; cached ranges refer to a live model.
			this.setShouldRender();
			this.requestRender();
		}));
		this._register(autorun(reader => {
			this.viewGpuContext.devicePixelRatio.read(reader);
			if (this.device) this.refreshGlyphRasterizer();
		}));
		void this.initWebgpu().catch(() => this.fallbackToDom());
	}

	public prepareRender(_context: RenderingContext): void {
	}

	public override onConfigurationChanged(): boolean {
		if (!this.initialized) return true;
		this.refreshGlyphRasterizer();
		this.renderStrategy.value?.reset();
		return true;
	}
	public override onCursorStateChanged(): boolean { return true; }
	public override onDecorationsChanged(): boolean { return true; }
	public override onFlushed(): boolean { return true; }
	public override onLinesChanged(): boolean { return true; }
	public override onLinesDeleted(): boolean { return true; }
	public override onLinesInserted(): boolean { return true; }
	public override onLineMappingChanged(): boolean { return true; }
	public override onRevealRangeRequest(_event: ViewRevealRangeRequestEvent): boolean { return true; }
	public override onScrollChanged(event: ViewScrollChangedEvent): boolean {
		// Measuring a wider line can grow the scroll range during rendering.
		// The canvas observes its own dimensions and only needs new offsets here.
		return event.scrollLeftChanged || event.scrollTopChanged;
	}
	// A prefix highlight can arrive after the first text frame without a
	// content edit or a scroll. Invalidate GPU text just like the DOM rows.
	public override onTokensChanged(event: ViewTokensChangedEvent): boolean {
		const viewport = this.lastViewportData;
		return !viewport || event.ranges.some(range => range.fromLineNumber <= viewport.endLineNumber && range.toLineNumber >= viewport.startLineNumber);
	}
	public override onTokensColorsChanged(): boolean { this.renderStrategy.value?.reset(); return true; }
	public override onThemeChanged(): boolean { return true; }
	public override onZonesChanged(): boolean { return true; }

	public render(context: RenderingContext): void {
		this.renderText(context.viewportData);
	}

	public linesVisibleRangesForRange(range: Range, includeNewLines: boolean): LineVisibleRanges[] | null {
		const lineGeometries = this.lastLineGeometries;
		if (!lineGeometries || !this.lastViewportData || !Range.areIntersectingOrTouching(range, this.lastViewportData.visibleRange)) return null;
		const result: LineVisibleRanges[] = [];
		let nextModelLineNumber = includeNewLines
			? this._context.viewModel.coordinatesConverter.convertViewPositionToModelPosition(new Position(range.startLineNumber, 1)).lineNumber
			: 0;
		for (let lineNumber = range.startLineNumber; lineNumber <= range.endLineNumber; lineNumber += 1) {
			const currentModelLineNumber = nextModelLineNumber;
			const continuesInNextLine = lineNumber !== range.endLineNumber;
			if (includeNewLines && continuesInNextLine) {
				nextModelLineNumber = this._context.viewModel.coordinatesConverter.convertViewPositionToModelPosition(new Position(lineNumber + 1, 1)).lineNumber;
			}
			const geometry = lineGeometries.get(lineNumber - 1);
			if (!geometry) continue;
			const startColumn = lineNumber === range.startLineNumber ? range.startColumn : 1;
			const endColumn = continuesInNextLine ? geometry.leftByOffset.length : range.endColumn;
			const left = geometry.leftByOffset[startColumn - 1];
			const right = geometry.leftByOffset[endColumn - 1];
			if (left === undefined || right === undefined) continue;
			let newLineWidth = 0;
			if (includeNewLines && continuesInNextLine) {
				if (currentModelLineNumber !== nextModelLineNumber) newLineWidth = geometry.newLineWidth;
			}
			result.push(new LineVisibleRanges(
				false,
				lineNumber,
				[new HorizontalRange(left, Math.max(0, right - left) + newLineWidth)],
				continuesInNextLine,
			));
		}
		return result.length > 0 ? result : null;
	}

	public visibleRangeForPosition(position: Position): HorizontalPosition | null {
		const geometry = this.lastLineGeometries?.get(position.lineNumber - 1);
		if (!geometry) return null;
		const left = geometry.leftByOffset[position.column - 1];
		return left === undefined ? null : new HorizontalPosition(false, left);
	}

	public getLineWidth(lineNumber: number): number | undefined {
		const geometry = this.lastLineGeometries?.get(lineNumber - 1);
		return geometry?.leftByOffset.at(-1);
	}

	public getPositionAtCoordinate(lineNumber: number, mouseContentHorizontalOffset: number): Position | undefined {
		if (!Number.isFinite(mouseContentHorizontalOffset)) throw new RangeError('GPU hit-test offset must be finite');
		const geometry = this.lastLineGeometries?.get(lineNumber - 1);
		if (!geometry) return undefined;
		const offsets = geometry.leftByOffset;
		let column = 0;
		while (column + 1 < offsets.length) {
			const left = offsets[column];
			let nextColumn = column + 1;
			while (nextColumn < offsets.length && offsets[nextColumn] === left) nextColumn += 1;
			const right = offsets[nextColumn];
			if (left === undefined || right === undefined || mouseContentHorizontalOffset < left + (right - left) / 2) break;
			column = nextColumn;
		}
		return new Position(lineNumber, column + 1);
	}

	public renderText(viewportData: ViewportData): void {
		if (!this.initialized || !this.device) return;
		try {
			const viewLineOptions = new ViewLineOptions(this._context.configuration, this._context.theme.type);
			this.refreshGlyphRasterizer();
			this.ensureRenderStrategy(viewportData);
			this.visibleObjectCount = this.renderStrategy.value!.update(viewportData, viewLineOptions);
			this.ensureGpuResources();
			this.updateAtlasStorageAndTexture();
			this.lastLineGeometries = this.renderStrategy.value!.lineGeometries;
			this.lastViewportData = viewportData;
			this.draw(viewportData);
		} catch {
			this.fallbackToDom();
		}
	}

	public async initWebgpu(): Promise<void> {
		const bindings = loadGlyphFrame();
		const pendingDevice = ViewGpuContext.device;
		const device = ViewGpuContext.deviceSync ?? (pendingDevice ? await raceCancellation(pendingDevice, this.initialization.token) : undefined);
		if (this.isDisposed || !device) return;
		this.frameModule = await raceCancellation(bindings, this.initialization.token);
		if (this.isDisposed) return;
		this.device = device;
		const renderer = new WeakRef(this);
		void device.lost.then(() => renderer.deref()?.fallbackToDom());
		const atlas = ViewGpuContext.atlas;
		this.atlasListener.value = atlas.onDidDeleteGlyphs(() => {
			this.uploadedPageVersions.length = 0;
			this.renderStrategy.value?.reset();
		});
		this.initialized = true;
		// Device initialization can finish after edits changed the visible rows.
		this.setShouldRender();
		this.requestRender();
	}

	private fallbackToDom(): void {
		if (this.isDisposed || this.failed) return;
		this.failed = true;
		this.initialized = false;
		this.device = undefined;
		this.lastLineGeometries = undefined;
		this.lastViewportData = undefined;
		this.atlasListener.clear();
		this.renderStrategyBindGroupListener.clear();
		this.renderStrategy.clear();
		this.rasterizer.clear();
		this.vertexBuffer.clear();
		this.layoutInfoBuffer.clear();
		this.atlasInfoBuffer.clear();
		this.glyphStorageBuffer.clear();
		this.atlasTexture.clear();
		this.pipeline = undefined;
		this.bindGroup = undefined;
		this.sampler = undefined;
		this.viewGpuContext.dispose();
		// The host re-renders retained DOM rows and replaces GPU hit-test geometry.
		this.setShouldRender();
		this.requestRender();
	}

	private ensureGpuResources(): void {
		const device = this.device!;
		if (!this.pipeline) {
			const presentationFormat = this.canvas.ownerDocument.defaultView!.navigator.gpu.getPreferredCanvasFormat();
			this.viewGpuContext.ctx.configure({ device, format: presentationFormat, alphaMode: 'premultiplied' });
			const shader = device.createShaderModule({ label: 'Ash ViewLinesGpu shader', code: this.renderStrategy.value!.wgsl });
			this.pipeline = device.createRenderPipeline({
				label: 'Ash ViewLinesGpu pipeline',
				layout: 'auto',
				vertex: {
					module: shader,
					entryPoint: 'vs',
					buffers: [{
						arrayStride: 2 * Float32Array.BYTES_PER_ELEMENT,
						attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }],
					}],
				},
				fragment: {
					module: shader,
					entryPoint: 'fs',
					targets: [{
						format: presentationFormat,
						blend: {
							color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
							alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
						},
					}],
				},
				primitive: { topology: 'triangle-list' },
			});
			this.sampler = device.createSampler({ magFilter: 'nearest', minFilter: 'nearest' });
			this.vertexBuffer.value = GPULifecycle.createBuffer(device, {
				label: 'Ash ViewLinesGpu quad',
				size: quadVertices.byteLength,
				usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
			}, quadVertices as Float32Array<ArrayBuffer>);
			this.layoutInfoBuffer.value = GPULifecycle.createBuffer(device, {
				label: 'Ash ViewLinesGpu layout',
				size: 6 * Float32Array.BYTES_PER_ELEMENT,
				usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
			});
			this.atlasInfoBuffer.value = GPULifecycle.createBuffer(device, {
				label: 'Ash ViewLinesGpu atlas dimensions',
				size: 2 * Float32Array.BYTES_PER_ELEMENT,
				usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
			});
			this.glyphStorageBuffer.value = GPULifecycle.createBuffer(device, {
				label: 'Ash ViewLinesGpu glyph metadata',
				size: TextureAtlas.maximumPageCount * TextureAtlasPage.maximumGlyphCount * GLYPH_INFO_FLOATS * Float32Array.BYTES_PER_ELEMENT,
				usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
			});
		}
	}

	private createAtlasTexture(): void {
		const atlas = this.viewGpuContext.atlas;
		this.atlasTexture.value = GPULifecycle.createTexture(this.device!, {
			label: 'Stanza ViewLinesGpu glyph atlas',
			size: { width: atlas.pageSize, height: atlas.pageSize, depthOrArrayLayers: atlas.pages.length },
			format: 'rgba8unorm',
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
		});
		this.uploadedPageVersions = [];
		this.device!.queue.writeBuffer(this.atlasInfoBuffer.value!.object, 0, new Float32Array([atlas.pageSize, atlas.pageSize]));
		this.rebuildBindGroup();
	}

	private rebuildBindGroup(): void {
		if (!this.pipeline || !this.atlasTexture.value || !this.layoutInfoBuffer.value || !this.atlasInfoBuffer.value || !this.glyphStorageBuffer.value || !this.renderStrategy.value) return;
		this.bindGroup = this.device!.createBindGroup({
			label: 'Stanza ViewLinesGpu bindings',
			layout: this.pipeline!.getBindGroupLayout(0),
			entries: [
				{ binding: BindingId.GlyphInfo, resource: { buffer: this.glyphStorageBuffer.value.object } },
				{ binding: BindingId.Texture, resource: this.atlasTexture.value.object.createView({ dimension: '2d-array' }) },
				{ binding: BindingId.TextureSampler, resource: this.sampler! },
				{ binding: BindingId.LayoutInfoUniform, resource: { buffer: this.layoutInfoBuffer.value.object } },
				{ binding: BindingId.AtlasDimensionsUniform, resource: { buffer: this.atlasInfoBuffer.value.object } },
				...this.renderStrategy.value!.bindGroupEntries,
			],
		});
	}

	private updateAtlasStorageAndTexture(): void {
		const atlas = this.viewGpuContext.atlas;
		// Resolving this frame's glyphs can add a page. Rebind the resized array
		// and upload its pages before drawing cells that reference the new layer.
		if (this.atlasTexture.value?.object.depthOrArrayLayers !== atlas.pages.length) this.createAtlasTexture();
		for (let pageIndex = 0; pageIndex < atlas.pages.length; pageIndex++) {
			const page = atlas.pages[pageIndex]!;
			if (this.uploadedPageVersions[pageIndex] === page.version) continue;
			// Atlas pages are append-only. Each editor tracks its own uploaded
			// prefix, reset on page eviction and texture replacement.
			const first = this.uploadedPageVersions[pageIndex] ?? 0;
			const glyphValues = new Float32Array((page.version - first) * GLYPH_INFO_FLOATS);
			let left = atlas.pageSize, top = atlas.pageSize, right = 0, bottom = 0;
			for (let i = first; i < page.version; i++) {
				const glyph = page.glyphs[i]!;
				const offset = (glyph.glyphIndex - first) * GLYPH_INFO_FLOATS;
				left = Math.min(left, glyph.x);
				top = Math.min(top, glyph.y);
				right = Math.max(right, glyph.x + glyph.w);
				bottom = Math.max(bottom, glyph.y + glyph.h);
				glyphValues[offset] = glyph.x;
				glyphValues[offset + 1] = glyph.y;
				glyphValues[offset + 2] = glyph.w;
				glyphValues[offset + 3] = glyph.h;
				glyphValues[offset + 4] = glyph.originOffsetX;
				glyphValues[offset + 5] = glyph.originOffsetY;
			}
			this.device!.queue.writeBuffer(
				this.glyphStorageBuffer.value!.object,
				(pageIndex * TextureAtlasPage.maximumGlyphCount + first) * GLYPH_INFO_FLOATS * Float32Array.BYTES_PER_ELEMENT,
				glyphValues as Float32Array<ArrayBuffer>,
			);
			if (right > left && bottom > top) {
				this.device!.queue.copyExternalImageToTexture(
					{ source: page.source, origin: { x: left, y: top } },
					{ texture: this.atlasTexture.value!.object, origin: { x: left, y: top, z: pageIndex } },
					{ width: right - left, height: bottom - top },
				);
			}
			this.uploadedPageVersions[pageIndex] = page.version;
		}
	}

	private draw(viewportData: ViewportData): void {
		const dimensions = this.viewGpuContext.canvasDevicePixelDimensions.get();
		const contentLeft = Math.ceil(this.viewGpuContext.contentLeft.get() * this.viewGpuContext.devicePixelRatio.get());
		const layout = this.uploadedLayout;
		if (layout[0] !== dimensions.width || layout[1] !== dimensions.height || layout[2] !== contentLeft) {
			layout[0] = dimensions.width;
			layout[1] = dimensions.height;
			layout[2] = contentLeft;
			layout[4] = Math.max(0, dimensions.width - contentLeft);
			layout[5] = dimensions.height;
			this.device!.queue.writeBuffer(this.layoutInfoBuffer.value!.object, 0, layout);
		}
		const encoder = this.device!.createCommandEncoder({ label: 'Stanza ViewLinesGpu frame' });
		const pass = this.viewGpuContext.rectangleRenderer.beginFrame(encoder, viewportData);
		if (this.visibleObjectCount > 0 && contentLeft < dimensions.width) {
			pass.setPipeline(this.pipeline!);
			pass.setBindGroup(0, this.bindGroup!);
			pass.setVertexBuffer(0, this.vertexBuffer.value!.object);
			pass.setScissorRect(contentLeft, 0, dimensions.width - contentLeft, dimensions.height);
			this.renderStrategy.value!.draw(pass, viewportData);
		}
		pass.end();
		this.device!.queue.submit([encoder.finish()]);
	}

	private refreshGlyphRasterizer(): void {
		const fontFamily = this._context.configuration.options.get(EditorOption.fontFamily);
		const fontSize = this._context.configuration.options.get(EditorOption.fontSize);
		const devicePixelRatio = this.viewGpuContext.devicePixelRatio.get();
		const current = this.rasterizer.value;
		if (current && current.fontFamily === fontFamily && current.fontSize === fontSize && current.devicePixelRatio === devicePixelRatio) return;
		this.rasterizer.value = new GlyphRasterizer(fontSize, fontFamily, devicePixelRatio, ViewGpuContext.decorationStyleCache);
		this.renderStrategy.clear();
		this.renderStrategyBindGroupListener.clear();
	}

	private ensureRenderStrategy(viewportData: ViewportData): void {
		if (this.renderStrategy.value?.type === 'viewport') { return; }
		let fullFile = !this.frameModule && viewportData.endLineNumber < FullFileRenderStrategy.maxSupportedLines;
		for (let line = viewportData.startLineNumber; fullFile && line <= viewportData.endLineNumber; line++) {
			fullFile = this._context.viewModel.getLineMaxColumn(line) < FullFileRenderStrategy.maxSupportedColumns;
		}
		if (fullFile && this.renderStrategy.value) { return; }
		const Strategy = fullFile ? FullFileRenderStrategy : ViewportRenderStrategy;
		const strategy = new Strategy(this._context, this.viewGpuContext, this.device!, { value: this.rasterizer.value! }, this.frameModule);
		this.renderStrategy.value = strategy;
		this.renderStrategyBindGroupListener.value = strategy.onDidChangeBindGroupEntries(() => this.rebuildBindGroup());
	}
}
