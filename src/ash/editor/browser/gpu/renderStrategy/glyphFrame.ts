import type { GlyphFrame } from '../../../../../../.build/editor-view/web/ash_editor_view.js';

export interface GlyphFrameModule {
	readonly GlyphFrame: typeof GlyphFrame;
	readonly memory: WebAssembly.Memory;
}

const fixedWidths = new Float64Array(0);
let pending: Promise<GlyphFrameModule | undefined> | undefined;

/** Share the compiled module across editors, never their mutable frames. */
export function loadGlyphFrame(): Promise<GlyphFrameModule | undefined> {
	return pending ??= import('../../../../../../.build/editor-view/web/ash_editor_view.js').then(async bindings => {
		const { memory } = await bindings.default();
		return { GlyphFrame: bindings.GlyphFrame, memory };
	}).catch(() => undefined);
}

// The compact WGSL Cell is a vec2f position and two f32 atlas indices.
export const packedCellBytes = 4 * Float32Array.BYTES_PER_ELEMENT;
export const glyphFields = 5;

/** One Rust-owned instance buffer per strategy. Only borrow Wasm memory
 * during writeBuffer: another frame may grow memory and detach the buffer. */
export class PackedGlyphFrame {
	private readonly frame: GlyphFrame;
	private count = 0;
	private readonly offsets = new WeakMap<Float64Array, number>();

	constructor(private readonly bindings: GlyphFrameModule) {
		this.frame = new bindings.GlyphFrame();
	}

	[Symbol.dispose](): void { this.dispose(); }
	dispose(): void { this.frame.free(); }

	layout(text: string, origin: number, advance: number, tabSize: number, widths = fixedWidths) {
		const positions = this.frame.layout(text, origin, advance, tabSize, widths);
		return { positions: positions.subarray(0, text.length + 1), painted: positions.subarray(text.length + 1) };
	}

	encode(rows: Iterable<{ top: number; lineHeight: number; cells: Float32Array | Float64Array; }>, ratio: number): number {
		this.frame.begin();
		let offset = 0;
		for (const row of rows) {
			if (!row.cells.length) continue;
			if (!(row.cells instanceof Float64Array)) throw new TypeError('Expected GPU glyph metrics');
			// Only consecutive retained rows can share their metrics array. Each
			// rasterizer (and therefore each DPR) owns a separate strategy.
			const previous = this.offsets.get(row.cells);
			const count = row.cells.length / glyphFields;
			if (previous === undefined || !this.frame.retain(previous, count)) {
				if (!this.frame.row(row.top * ratio, row.lineHeight * ratio, row.cells)) throw new RangeError('Invalid GPU glyph frame');
				this.offsets.set(row.cells, offset);
			}
			offset += count;
		}
		return this.count = this.frame.finish();
	}

	upload(queue: GPUQueue, buffer: GPUBuffer, replaced: boolean): void {
		if (this.count === 0) return;
		const address = this.frame.address();
		const runs = replaced ? 1 : this.frame.write_count();
		for (let i = 0; i < runs; i++) {
			const start = replaced ? 0 : this.frame.start(i);
			const end = replaced ? this.count : this.frame.end(i);
			const offset = start * packedCellBytes;
			queue.writeBuffer(buffer, offset, this.bindings.memory.buffer, address + offset, (end - start) * packedCellBytes);
		}
	}
}
