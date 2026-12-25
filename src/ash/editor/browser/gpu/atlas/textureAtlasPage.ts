import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { type IGlyphRasterizer } from '../raster/raster.js';
import { type IReadableTextureAtlasPage, type ITextureAtlasAllocator, type ITextureAtlasPageGlyph } from './atlas.js';
import { TextureAtlasShelfAllocator } from './textureAtlasShelfAllocator.js';
import { TextureAtlasSlabAllocator } from './textureAtlasSlabAllocator.js';

export type AllocatorType = 'shelf' | 'slab' | ((canvas: OffscreenCanvas, textureIndex: number) => ITextureAtlasAllocator);

export class TextureAtlasPage extends Disposable implements IReadableTextureAtlasPage {
	public static readonly maximumGlyphCount = 5_000;
	private readonly _canvas: OffscreenCanvas;
	private readonly _glyphs = new Array<ITextureAtlasPageGlyph>();
	private readonly _allocator: ITextureAtlasAllocator;

	constructor(textureIndex: number, pageSize: number, allocatorType: AllocatorType, private readonly _colorMap: string[]) {
		super();
		this._canvas = new OffscreenCanvas(pageSize, pageSize);
		this._allocator = typeof allocatorType === 'function'
			? allocatorType(this._canvas, textureIndex)
			: allocatorType === 'shelf'
				? new TextureAtlasShelfAllocator(this._canvas, textureIndex)
				: new TextureAtlasSlabAllocator(this._canvas, textureIndex);
		this._register(toDisposable(() => {
			this._canvas.width = 1;
			this._canvas.height = 1;
		}));
	}

	public get version(): number { return this._glyphs.length; }
	public get source(): OffscreenCanvas { return this._canvas; }
	public get glyphs(): readonly ITextureAtlasPageGlyph[] { return this._glyphs; }

	/** TextureAtlas owns the cache across pages. Append dense entries only. */
	public addGlyph(rasterizer: IGlyphRasterizer, chars: string, tokenMetadata: number, decorationStyleSetId: number): Readonly<ITextureAtlasPageGlyph> | undefined {
		if (this._glyphs.length >= TextureAtlasPage.maximumGlyphCount) return undefined;
		const glyph = this._allocator.allocate(rasterizer.rasterizeGlyph(chars, tokenMetadata, decorationStyleSetId, this._colorMap));
		if (!glyph) return undefined;
		if (glyph.glyphIndex !== this._glyphs.length) throw new RangeError('Expected a consecutive atlas glyph index');
		this._glyphs.push(glyph);
		return glyph;
	}

	public getUsagePreview(): Promise<Blob> { return this._allocator.getUsagePreview(); }
	public getStats(): string { return this._allocator.getStats(); }
}
