import { NativeLeaf } from '../../common/model/canvasNativeBoard.js';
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

function paint(ctx: CanvasRenderingContext2D, { shape, path, a, b, x, y }: Draw): void {
	ctx.setTransform(a, b, -b, a, x, y);
	ctx.translate(-shape.width / 2, -shape.height / 2);
	if (shape.closed) {
		ctx.fillStyle = shape.fill;
		ctx.fill(path, shape.fillRule);
	}
	if (shape.strokeWidth) {
		ctx.strokeStyle = shape.stroke ?? shape.fill;
		ctx.lineWidth = shape.strokeWidth;
		ctx.lineCap = shape.strokeCap ?? 'butt';
		ctx.lineJoin = shape.strokeJoin ?? 'miter';
		ctx.miterLimit = 4;
		ctx.setLineDash(shape.dashArray ? [...shape.dashArray] : []);
		ctx.stroke(path);
	}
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

	render(draws: Draw[], area: PaintArea, parent: CanvasShape | undefined, scene: WasmCanvasScene): void {
		const { ctx, element } = this;
		const width = Math.ceil(area.width * area.pixels), height = Math.ceil(area.height * area.pixels);
		if (this.area !== area) {
			if (ctx.canvas.width !== width) ctx.canvas.width = width;
			if (ctx.canvas.height !== height) ctx.canvas.height = height;
			element.setAttribute('width', String(width));
			element.setAttribute('height', String(height));
		}
		// The backing store stays aligned to screen pixels even inside rotated groups.
		const matrix = new DOMMatrix().scaleSelf(area.pixels).translateSelf(-area.x, -area.y);
		if (parent) {
			const { world, parentScale } = scene.entry(parent.id);
			const scale = parentScale * (parent.kind === 'group' ? parent.width / parent.contentWidth : 1);
			matrix.translateSelf(world.x + world.width / 2, world.y + world.height / 2).rotateSelf(world.rotation)
				.translateSelf(-world.width / 2, -world.height / 2).scaleSelf(scale);
		}
		const transform = matrix.inverse().toString();
		if (element.getAttribute('transform') !== transform) element.setAttribute('transform', transform);

		let left = width, top = height, right = 0, bottom = 0;
		const include = (draw: Draw) => {
			left = Math.min(left, draw.left); top = Math.min(top, draw.top);
			right = Math.max(right, draw.right); bottom = Math.max(bottom, draw.bottom);
		};
		if (this.area !== area) {
			left = top = 0; right = width; bottom = height;
		} else {
			for (let i = 0; i < Math.max(draws.length, this.draws.length); i++) {
				if (this.draws[i] === draws[i]) continue;
				if (this.draws[i]) include(this.draws[i]);
				if (draws[i]) include(draws[i]);
			}
		}
		this.area = area;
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
			if (draw.left < right && draw.right > left && draw.top < bottom && draw.bottom > top) paint(ctx, draw);
		}
		ctx.restore();
	}

	previous(i: number, area: PaintArea): Draw | undefined { return area === this.area ? this.draws[i] : undefined; }
}

/** Keep only active surfaces and weakly cache geometry across viewport changes. */
export class CanvasPathLayers {
	private readonly geometry = new WeakMap<object, Geometry>();
	private readonly layers: PathLayer[] = [];
	private readonly compiled = new WeakMap<NativeLeaf, ReturnType<typeof compileNative>>();
	private native?: ReturnType<WasmCanvasScene['draw']>;
	private used = 0;
	private area?: PaintArea;

	constructor(private readonly document: Document, private readonly scene: WasmCanvasScene) { }

	begin(area: PaintArea | undefined): void {
		this.area = area;
		this.used = 0;
		this.native = area && this.scene.draw(area);
	}

	end(): void { this.layers.length = this.used; }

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

	batch(start: number, parent?: Extract<CanvasShape, { kind: 'frame' | 'group'; }>) {
		const { area, scene, native } = this;
		if (!native || !area || native.board?.frame && !parent) return;
		const { rows, board, flat, siblings } = native;
		const offsets = siblings?.get(parent);
		const first = board?.start ?? 0;
		const offset = (i: number) => offsets ? offsets[i] : (i + first) * 11;
		const at = (slot: number) => board ? board.leaves[slot - first] : flat![slot];
		const initial = at(rows[offset(start)]);
		if (initial.kind !== 'path') return;
		// Bound backing store memory for interleaved documents and high DPI displays.
		const { pixels } = area;
		const w = Math.ceil(area.width * pixels), h = Math.ceil(area.height * pixels);
		if (this.used >= 8 || w > 8192 || h > 8192 || (this.used + 1) * w * h > 16 * 1024 * 1024) return undefined;
		let layer = this.layers[this.used]?.parentId === parent?.id ? this.layers[this.used] : undefined;
		const draws: Draw[] = [];
		const end = offsets?.length ?? rows.length / 11 - first;
		for (let j = start; j < end; j++) {
			const i = offset(j), slot = rows[i], item = at(slot);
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
			const context = this.document.createElement('canvas').getContext('2d');
			if (!context) return undefined;
			layer = this.layers[this.used] = new PathLayer(context, parent?.id);
		}
		this.used++;
		layer.render(draws, area, parent, scene);
		return { id: initial.id, element: layer.element, count: draws.length };
	}
}
