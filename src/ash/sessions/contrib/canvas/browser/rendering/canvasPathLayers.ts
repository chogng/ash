import { WeakCachedFunction } from '../../../../../base/common/cache.js';
import { NativeLeaf, type NativeBoard } from '../../common/model/canvasNativeBoard.js';
import { svg } from '../../../../../base/browser/dom.js';
import type { CanvasBounds } from '../../common/canvasGeometry.js';
import type { WasmCanvasScene } from '../../common/engine/wasmCanvasScene.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { bufferedPath, pathGeometryKey, traceContour } from '../../common/model/canvasPathBuffer.js';
import { canvasPathStrokeContours, needsCanvasPathGroup, sameCanvasPathGeometry, type CanvasPath } from '../../common/model/canvasVector.js';

export interface PaintArea extends CanvasBounds {
	/** Backing pixels per world unit, including zoom and device scale. */
	readonly pixels: number;
}

function eligible(shape: CanvasShape): shape is CanvasPath {
	return shape.kind === 'path' && shape.visible !== false && (shape.opacity ?? 1) === 1
		&& !shape.fills && !shape.effects && !shape.blendMode && (bufferedPath(shape) ? !shape.widthPoints?.length && (!shape.strokeAlignment || shape.strokeAlignment === 'center') : !needsCanvasPathGroup(shape));
}

function compile(shape: CanvasPath) {
	const path = new Path2D();
	const { width, height } = shape;
	const block = bufferedPath(shape);
	if (block) {
		let start = 0;
		for (const count of block.counts) {
			traceContour(path, block.span(block.length), start, count, width, height, shape.closed);
			start += count * 6;
		}
		return { shape, path };
	}
	for (const { nodes, closed } of canvasPathStrokeContours(shape)) {
		if (!nodes.length) continue;
		path.moveTo(nodes[0].x * width, nodes[0].y * height);
		for (let i = 0; i < nodes.length - (closed ? 0 : 1); i++) {
			const a = nodes[i].outgoing, b = nodes[(i + 1) % nodes.length], c = b.incoming;
			path.bezierCurveTo(a.x * width, a.y * height, c.x * width, c.y * height, b.x * width, b.y * height);
		}
		if (closed) path.closePath();
	}
	return { shape, path };
}

type Geometry = ReturnType<typeof compile>;

type Paint = Pick<CanvasPath, 'width' | 'height' | 'fill' | 'fillRule' | 'closed' | 'stroke' | 'strokeWidth' | 'strokeCap' | 'strokeJoin' | 'dashArray'>;
interface Draw {
	readonly shape: Paint;
	readonly path: Path2D;
	readonly source: object;
	readonly a: number;
	readonly b: number;
	readonly x: number;
	readonly y: number;
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
}

function compileNative(leaf: NativeLeaf, width: number, height: number) {
	const { range, closed, fill, fillRule, strokeWidth } = leaf;
	const path = new Path2D();
	let start = leaf.control;
	for (let i = 0; i < Math.max(1, leaf.contours); i++) {
		const count = leaf.count(i);
		traceContour(path, range.controls, start, count, width, height, closed);
		start += count * 6;
	}
	return { path, shape: { width, height, closed, fill, fillRule, strokeWidth } };
}

// Immutable native geometry can outlive an individual editor surface. Neither
// closing the window nor evicting the document cache should retain any paths.
const pathsByDocument = new WeakCachedFunction((_document: Document) => new WeakMap<NativeLeaf, ReturnType<typeof compileNative>>());

// Keep paint order and the individual fill rules. Adjacent native paths
// often share every paint attribute, including the empty dash list.
function paint(ctx: CanvasRenderingContext2D, { shape, path, a, b, x, y }: Draw, previous?: Paint): Paint {
	const w = shape.width / 2, h = shape.height / 2;
	ctx.setTransform(a, b, -b, a, x - a * w + b * h, y - b * w - a * h);
	if (shape.closed) {
		if (!previous?.closed || shape.fill !== previous.fill) ctx.fillStyle = shape.fill;
		ctx.fill(path, shape.fillRule);
	}
	if (shape.strokeWidth) {
		const style = shape.stroke ?? shape.fill;
		if (!previous?.strokeWidth || style !== (previous.stroke ?? previous.fill)) ctx.strokeStyle = style;
		if (shape.strokeWidth !== previous?.strokeWidth) ctx.lineWidth = shape.strokeWidth;
		if (!previous?.strokeWidth || shape.strokeCap !== previous.strokeCap) ctx.lineCap = shape.strokeCap ?? 'butt';
		if (!previous?.strokeWidth || shape.strokeJoin !== previous.strokeJoin) ctx.lineJoin = shape.strokeJoin ?? 'miter';
		if (!previous?.strokeWidth) ctx.miterLimit = 4;
		if (!previous?.strokeWidth || shape.dashArray !== previous.dashArray) ctx.setLineDash(shape.dashArray ? [...shape.dashArray] : []);
		ctx.stroke(path);
	}
	return shape;
}

/** One contiguous run of paths occupies its original position in the SVG
 * sibling list. SVG ancestors still apply clipping, visibility and opacity. */
class PathLayer {
	readonly element: SVGForeignObjectElement;
	private draws: Draw[] = [];
	private area?: PaintArea;

	constructor(private readonly ctx: CanvasRenderingContext2D, readonly parentId?: string) {
		const canvas = ctx.canvas;
		this.element = svg(canvas.ownerDocument, 'foreignObject', { attributes: { 'aria-hidden': 'true' } });
		canvas.style.display = 'block';
		this.element.append(canvas);
	}

	render(draws: Draw[], area: PaintArea, parent: CanvasShape | undefined, rows: Float64Array, row: number): void {
		const { ctx, element } = this;
		const width = Math.ceil(area.width * area.pixels), height = Math.ceil(area.height * area.pixels);
		if (this.area !== area) {
			if (ctx.canvas.width !== width) ctx.canvas.width = width;
			if (ctx.canvas.height !== height) ctx.canvas.height = height;
			element.setAttribute('width', String(width));
			element.setAttribute('height', String(height));
		}
		// The backing store stays aligned to screen pixels even inside rotated groups.
		const { pixels } = area;
		let a = pixels, b = 0, x = -area.x * pixels, y = -area.y * pixels;
		if (parent) {
			// The visible row already includes every ancestor's rotation and scale.
			const w = rows[row + 3] / 2, h = rows[row + 4] / 2;
			a *= rows[row + 5];
			b = pixels * rows[row + 6];
			x = (rows[row + 1] - area.x) * pixels - a * w + b * h;
			y = (rows[row + 2] - area.y) * pixels - b * w - a * h;
			if (parent.kind === 'group') {
				const scale = parent.width / parent.contentWidth;
				a *= scale;
				b *= scale;
			}
		}
		const transform = new DOMMatrix([a, b, -b, a, x, y]).inverse().toString();
		if (element.getAttribute('transform') !== transform) element.setAttribute('transform', transform);

		let previous: Paint | undefined;
		// A jump replaces the whole surface. The backing store already
		// clips to its own bounds, so only local edits need a dirty clip.
		if (this.area !== area) {
			if (this.area) ctx.clearRect(0, 0, width, height);
			this.area = area;
			this.draws = draws;
			ctx.save();
			for (const draw of draws) previous = paint(ctx, draw, previous);
			ctx.restore();
			return;
		}
		let left = width, top = height, right = 0, bottom = 0;
		const include = (draw: Draw) => {
			left = Math.min(left, draw.left); top = Math.min(top, draw.top);
			right = Math.max(right, draw.right); bottom = Math.max(bottom, draw.bottom);
		};
		for (let i = 0; i < Math.max(draws.length, this.draws.length); i++) {
			if (this.draws[i] === draws[i]) continue;
			if (this.draws[i]) include(this.draws[i]);
			if (draws[i]) include(draws[i]);
		}
		this.draws = draws;
		if (right <= left || bottom <= top) return;

		// Replay overlapping neighbors in paint order, clipped to the old and
		// new ink. Otherwise translucent edges accumulate on repeated drags.
		ctx.save();
		ctx.beginPath();
		ctx.rect(left, top, right - left, bottom - top);
		ctx.clip();
		ctx.clearRect(left, top, right - left, bottom - top);
		for (const draw of draws) {
			if (draw.left < right && draw.right > left && draw.top < bottom && draw.bottom > top) previous = paint(ctx, draw, previous);
		}
		ctx.restore();
	}

	/** Recycle only the backing store. Different documents must not
	 * inherit the old pixels, transforms or paths. */
	recycle(width: number, height: number): CanvasRenderingContext2D | undefined {
		const { ctx } = this;
		if (this.element.isConnected || ctx.canvas.width !== width || ctx.canvas.height !== height || ctx.isContextLost()) return;
		ctx.clearRect(0, 0, width, height);
		return ctx;
	}

	/** A new camera object can describe the very same backing pixels. */
	reuse(area: PaintArea): boolean {
		const old = this.area;
		if (!old || this.element.isConnected || this.ctx.isContextLost() || old.pixels !== area.pixels || old.x !== area.x || old.y !== area.y ||
			old.width !== area.width || old.height !== area.height) return false;
		this.area = area;
		return true;
	}

	previous(i: number, area: PaintArea): Draw | undefined { return area === this.area ? this.draws[i] : undefined; }
}

/** Keep only active surfaces and weakly cache geometry across viewport changes. */
export class CanvasPathLayers {
	// Reuse a detached canvas only after its previous pane has closed. A weak
	// reference lets the browser reclaim every backing store under pressure.
	private static readonly previous = new WeakMap<NativeBoard, WeakRef<CanvasPathLayers>>();
	private static readonly detached = new WeakMap<Document, WeakRef<CanvasPathLayers>>();
	private readonly geometry = new WeakMap<object, Geometry>();
	private readonly layers: PathLayer[] = [];
	private readonly compiled: WeakMap<NativeLeaf, ReturnType<typeof compileNative>>;
	private native?: ReturnType<WasmCanvasScene['draw']>;
	/** A live Rust bitmap needs only interaction geometry, never a second path bitmap. */
	rasterized = false;
	private used = 0;
	private area?: PaintArea;

	constructor(private readonly document: Document, private readonly scene: WasmCanvasScene) {
		this.compiled = pathsByDocument.get(document);
	}

	begin(area: PaintArea | undefined): void {
		this.area = area;
		this.used = 0;
		this.native = area && this.scene.draw(area);
		const board = this.native?.board;
		if (!board || !area || board.move || this.layers.length) return;
		const prior = CanvasPathLayers.previous.get(board)?.deref();
		if (prior && prior.scene.isDisposed && prior.document === this.document && prior.native?.board === board &&
			prior.layers.length === 1 && prior.layers[0].reuse(area)) {
			this.layers.push(prior.layers[0]);
			prior.layers.length = 0;
		}
		CanvasPathLayers.previous.set(board, new WeakRef(this));
	}

	end(): void {
		this.layers.length = this.used;
		if (this.used && this.native && !this.native.board) CanvasPathLayers.detached.set(this.document, new WeakRef(this));
	}

	private context(width: number, height: number): CanvasRenderingContext2D | null {
		const previous = !this.native?.board && CanvasPathLayers.detached.get(this.document)?.deref();
		if (previous && previous.scene.isDisposed) {
			const ctx = previous.layers.at(-1)?.recycle(width, height);
			if (ctx) {
				previous.layers.pop();
				return ctx;
			}
		}
		const canvas = this.document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		return canvas.getContext('2d');
	}

	count(parent?: CanvasShape): number | undefined {
		const native = this.native;
		if (!native) return;
		const { board, rows, siblings } = native;
		if (!board) return siblings.get(parent)?.length ?? 0;
		if (board.frame && !parent) return rows.length ? 1 : 0;
		return rows.length / 11 - board.start;
	}

	shape(i: number, parent?: CanvasShape): CanvasShape | undefined {
		const native = this.native;
		if (!native) return;
		const { board, rows, siblings, flat } = native;
		if (!board) return flat[rows[siblings.get(parent)![i]]];
		if (board.frame && !parent) return board.frame;
		return board.shape(rows[(i + board.start) * 11]);
	}

	private path(shape: CanvasPath) {
		const key = pathGeometryKey(shape);
		let geometry = this.geometry.get(key);
		if (!geometry || geometry.shape !== shape && !sameCanvasPathGeometry(geometry.shape, shape)) {
			geometry = compile(shape);
			this.geometry.set(key, geometry);
		}
		return { shape, path: geometry.path };
	}

	omit(shape: CanvasShape, siblingCount: number): boolean {
		if (!this.rasterized) return false;
		if (shape.visible === false || shape.opacity === 0) return true;
		// Dense vector boards hit-test in the scene. Keep containers, text,
		// media and interactive targets. Previews always rebuild their full SVG.
		if (shape.kind !== 'rectangle' && shape.kind !== 'ellipse' && shape.kind !== 'path') return false;
		return shape.kind === 'path' && !!NativeLeaf.get(shape)
			|| siblingCount > 256 && !shape.interactions?.length && !shape.motion;
	}

	batch(start: number, parent?: Extract<CanvasShape, { kind: 'frame' | 'group'; }>) {
		const { area, native } = this;
		if (this.rasterized || !native || !area || native.board?.frame && !parent) return;
		const { rows, board, flat, siblings } = native;
		const offsets = siblings?.get(parent);
		const first = board?.start ?? 0;
		const offset = (i: number) => offsets ? offsets[i] : (i + first) * 11;
		const at = (slot: number) => board ? board.leaves[slot - first] : flat![slot];
		const initial = at(rows[offset(start)]);
		// A plain group has no ink, clip or compositing of its own. Its
		// native paths already include the group transform. Batch adjacent
		// groups at their original sibling position, retaining SVG ancestors.
		let grouped: number[] | undefined, groups = 0;
		if (initial.kind === 'group' && offsets && flat && siblings) {
			grouped = [];
			for (let i = start; i < offsets.length; i++) {
				const group = flat[rows[offsets[i]]];
				if (group.kind !== 'group' || group.booleanOperation || group.visible === false || (group.opacity ?? 1) !== 1
					|| group.blendMode || group.effects || group.fills || group.motion) break;
				const children = siblings.get(group);
				if (!children || children.some(offset => {
					const child = flat[rows[offset]];
					return child.kind !== 'path' || !NativeLeaf.get(child);
				})) break;
				for (const offset of children) grouped.push(offset);
				groups++;
			}
			if (!groups) return;
		} else if (initial.kind !== 'path') return;
		// Bound backing store memory for interleaved documents and high DPI displays.
		const { pixels } = area;
		const w = Math.ceil(area.width * pixels), h = Math.ceil(area.height * pixels);
		if (this.used >= 8 || w > 8192 || h > 8192 || (this.used + 1) * w * h > 16 * 1024 * 1024) return undefined;
		let layer = this.layers[this.used]?.parentId === parent?.id ? this.layers[this.used] : undefined;
		const draws: Draw[] = [];
		const end = grouped?.length ?? offsets?.length ?? rows.length / 11 - first;
		for (let j = grouped ? 0 : start; j < end; j++) {
			const i = grouped ? grouped[j] : offset(j), slot = rows[i], item = at(slot);
			if (item.kind !== 'path') break;
			const source = board?.positions.get(slot) ?? item;
			const x = (rows[i + 1] - area.x) * pixels, y = (rows[i + 2] - area.y) * pixels;
			const a = rows[i + 5] * pixels, b = rows[i + 6] * pixels;
			const previous = layer?.previous(draws.length, area);
			// The same leaf can move when only an ancestor was edited.
			if (previous?.source === source && previous.x === x && previous.y === y && previous.a === a && previous.b === b) {
				draws.push(previous);
				continue;
			}
			const leaf = item instanceof NativeLeaf ? item : NativeLeaf.get(item);
			let compiled: { shape: Paint; path: Path2D; };
			if (leaf) {
				let path = this.compiled.get(leaf);
				if (!path) {
					path = compileNative(leaf, rows[i + 3], rows[i + 4]);
					this.compiled.set(leaf, path);
				}
				compiled = path;
			} else {
				if (item instanceof NativeLeaf || !eligible(item)) break;
				compiled = this.path(item);
			}
			draws.push({
				shape: compiled.shape, path: compiled.path, source, x, y, a, b,
				left: Math.floor((rows[i + 7] - area.x) * pixels) - 1, top: Math.floor((rows[i + 8] - area.y) * pixels) - 1,
				right: Math.ceil((rows[i + 9] - area.x) * pixels) + 1, bottom: Math.ceil((rows[i + 10] - area.y) * pixels) + 1,
			});
		}
		if (!draws.length) return undefined;
		if (!layer) {
			const context = this.context(w, h);
			if (!context) return undefined;
			layer = this.layers[this.used] = new PathLayer(context, parent?.id);
		}
		this.used++;
		layer.render(draws, area, parent, rows, parent && native.containers ? native.containers.get(parent)! : 0);
		return { id: initial.id, element: layer.element, count: groups || draws.length };
	}
}
