import type { CanvasVisibleShapes } from './live/canvasVisibleScene.js';
import type { CanvasBounds } from '../../common/canvasGeometry.js';
import { getCanvasVectorContours, ensureCanvasVectorGeometry } from './canvasVectorGeometry.js';
import type { CanvasShape } from '../../common/model/canvasDocument.js';
import type { CanvasTextShape, CanvasTextStyle } from '../../common/model/canvasText.js';
import { canvasEffects, supportsCanvasShadowSpread } from '../../common/model/canvasEffects.js';
import { canvasPathData, canvasPathFillContours, needsCanvasPathGroup, type CanvasPath } from '../../common/model/canvasVector.js';
import { canvasEndpointContours, canvasStrokeLayers, canvasVariableStrokeContours } from '../../common/model/canvasVectorStroke.js';

/** Resolve editor-specific networks and arrowheads once in local coordinates. */
function contours(shape: CanvasPath) {
	const bounds = { x: 0, y: 0, width: shape.width, height: shape.height };
	const fills = canvasPathFillContours(shape);
	const paths: object[] = [...new Set(fills.map(contour => contour.fill))].map(fill => ({
		d: canvasPathData(fills.filter(contour => contour.fill === fill), bounds), fill, fillRule: shape.network ? 'nonzero' : shape.fillRule,
	}));
	if (shape.strokeWidth) {
		const variable = canvasVariableStrokeContours(shape);
		const stroke = shape.stroke ?? shape.fill;
		if (!variable.length) {
			for (const layer of canvasStrokeLayers(shape)) {
				paths.push({
					d: canvasPathData(layer.contours, bounds), fill: 'none', stroke, strokeWidth: layer.width,
					alignment: layer.alignment, fillRule: shape.fillRule,
					cap: !needsCanvasPathGroup(shape) || shape.dashArray?.length ? shape.strokeCap : 'butt', join: shape.strokeJoin, dash: shape.dashArray?.join(' ')
				});
			}
		}
		const ends = [...variable, ...canvasEndpointContours(shape)];
		if (ends.length) paths.push({ d: canvasPathData(ends, bounds), fill: stroke, strokeOutline: true });
	}
	return paths;
}

/** The live renderer accepts editable controls for compound paths. Their
 * generated outlines can be much larger than the original network or stops.
 * Portable still and Motion snapshots keep the existing draw contract. */
function liveContours(shape: CanvasPath) {
	if (!needsCanvasPathGroup(shape)) return contours(shape);
	const { width, height, fill, nodes, closed, subpaths, network, widthPoints, strokeWidth, stroke, strokeCap,
		strokeJoin, strokeAlignment, dashArray, fillRule, cornerSmoothing } = shape;
	return {
		width, height, fill, nodes, closed, subpaths, network, widthPoints, strokeWidth, stroke, strokeCap,
		strokeJoin, strokeAlignment, dashArray, fillRule, cornerSmoothing
	};
}

/** Keep link styling without including link destinations in the native job. */
function typography(style: CanvasTextStyle) {
	const { fontFamily, fontSize, fontStyle, fontWeight, fill, lineHeight, lineHeightUnit, letterSpacing, letterSpacingUnit, textCase, textAlign, textDirection, textWrap, textTrim, paragraphIndent, paragraphSpacing, listType, fontFeatures, fontVariations } = style;
	return {
		fontFamily, fontSize, fontStyle, fontWeight, fill, lineHeight, lineHeightUnit, letterSpacing, letterSpacingUnit, textCase, textAlign, textDirection, textWrap, textTrim, paragraphIndent, paragraphSpacing, listType,
		textDecoration: style.textDecoration ?? (style.textLink ? 'underline' : undefined),
		kerning: fontFeatures?.kern, weightAxis: fontVariations?.wght,
	};
}

// Measurement, live edits, stills and native shots share one run contract.
export function canvasTypography(shape: CanvasTextShape) {
	const { text, textVerticalAlign, textTruncate, maxLines } = shape;
	const textAutoResize = shape.textAutoResize === 'width' && (shape.sizing?.width === 'fill' || shape.sizeLimits?.maxWidth) ? 'height' : shape.textAutoResize;
	const textRuns = shape.textRuns?.map(({ start, end, style }) => ({ start, end, style: typography(style) }));
	return { ...typography(shape), text, textVerticalAlign, textTruncate, textAutoResize, maxLines, textRuns };
}

interface Still {
	readonly versions: Set<string>;
	readonly text: string[];
}

function layer(shape: CanvasShape, still?: Still, origin?: CanvasBounds, shallow = false): object {
	const { id, kind, x, y, width, height, rotation, opacity, fill, fills, blendMode, motion } = shape;
	const effects = canvasEffects(shape).filter(effect => effect.visible !== false).map(effect =>
		('spread' in effect && effect.spread && !supportsCanvasShadowSpread(shape)) ? { ...effect, spread: 0 } : effect);
	const base = {
		id, kind, x: x - (origin?.x ?? 0), y: y - (origin?.y ?? 0), width, height, rotation, opacity, fill, fills, blendMode, effects,
		motion: !still && motion ? { duration: motion.duration, loop: motion.loop, keyframes: motion.keyframes } : undefined
	};
	switch (shape.kind) {
		case 'path': return { ...base, paths: shallow ? liveContours(shape) : contours(shape) };
		case 'rectangle': case 'ellipse': return base;
		case 'image':
			still?.versions.add(shape.assetVersionId);
			return { ...base, assetVersionId: shape.assetVersionId, crop: shape.crop };
		case 'text':
			still?.text.push(shape.text);
			return { ...base, ...canvasTypography(shape) };
		case 'frame': return { ...base, clip: shape.clip, children: shallow ? [] : children(shape.children, still) };
		case 'group': {
			if (shape.booleanOperation) {
				const d = canvasPathData(getCanvasVectorContours(shape), { x: 0, y: 0, width, height });
				return { ...base, kind: 'path', paths: [{ d }] };
			}
			return { ...base, contentWidth: shape.contentWidth, contentHeight: shape.contentHeight, children: shallow ? [] : children(shape.children, still) };
		}
	}
}

function children(shapes: readonly CanvasShape[], still?: Still, origin?: CanvasBounds) {
	return shapes.filter(shape => shape.visible !== false && (shape.opacity !== 0 || !still && shape.motion)).map(shape => layer(shape, still, origin));
}

/** Project only drawable state. Both hosts resolve paths before crossing the Rust boundary. */
export async function resolveCanvasScene(root: CanvasShape): Promise<object> {
	await ensureCanvasVectorGeometry([root]);
	return layer(root);
}

/** Translate only the roots into the export window. Static artwork uses the
 * authored pose, even when a slide entrance starts fully transparent. */
export async function resolveCanvasStill(shapes: readonly CanvasShape[], bounds: CanvasBounds) {
	await ensureCanvasVectorGeometry(shapes);
	const { width, height } = bounds;
	const still: Still = { versions: new Set(), text: [] };
	const root = {
		kind: 'group', id: '', x: 0, y: 0, rotation: 0, width, height,
		contentWidth: width, contentHeight: height, children: children(shapes, still, bounds),
	};
	return { root, ...still };
}

export interface CanvasNode {
	readonly index: number;
	readonly shape: CanvasShape;
	readonly children?: ReadonlyMap<string, CanvasNode>;
}

interface Edit {
	readonly from?: number;
	count?: number;
	readonly shape?: object;
	readonly placement?: readonly number[];
	readonly children?: readonly Edit[];
}

interface Placement {
	readonly slots: readonly number[];
	readonly shape: CanvasShape;
}

// A drag preserves the immutable local artwork, including text runs and
// vector controls. Boolean operands are part of the compiled contour.
function sameArtwork(a: CanvasShape, b: CanvasShape): boolean {
	if (a === b) return true;
	if (a.kind !== b.kind) return false;
	const keys = Object.keys(a);
	return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && (
		key === 'x' || key === 'y' || key === 'rotation'
		|| key === 'children' && (a.kind === 'frame' || a.kind === 'group' && !a.booleanOperation)
		|| Reflect.get(a, key) === Reflect.get(b, key)));
}

/** Walk the same culled siblings as the interaction layer. A retained slot is
 * local to its parent. Reparented nodes therefore get fresh local transforms. */
export function projectCanvasEdits(shapes: readonly CanvasShape[], previous?: ReadonlyMap<string, CanvasNode>, layers?: CanvasVisibleShapes, editingId?: string, uploads?: ReadonlySet<string>) {
	const still: Still = { versions: new Set(), text: [] };
	let needsBackground = false;
	function visit(list: readonly CanvasShape[], prior?: ReadonlyMap<string, CanvasNode>, parent?: CanvasShape): { nodes: ReadonlyMap<string, CanvasNode>; edits: Edit[]; changed: boolean; placement?: Placement; } {
		const nodes = new Map<string, CanvasNode>();
		const edits: Edit[] = [];
		let run: Edit | undefined;
		let placement: Placement | undefined;
		const count = layers?.count(parent) ?? list.length;
		let changed = false;
		for (let i = 0; i < count; i++) {
			const shape = layers?.shape(i, parent) ?? list[i];
			if (shape.visible === false || shape.opacity === 0 || shape.id === editingId) continue;
			// Most artwork can remain transparent above the editor grid. Only
			// backdrop-dependent paint needs the actual page inside the bitmap.
			needsBackground ||= !!(shape.blendMode && shape.blendMode !== 'normal' && shape.blendMode !== 'pass-through'
				|| shape.fills?.some(fill => fill.visible !== false && fill.blendMode && fill.blendMode !== 'normal')
				|| shape.effects && canvasEffects(shape).some(effect => effect.visible !== false && (effect.type === 'background-blur'
					|| 'blendMode' in effect && effect.blendMode && effect.blendMode !== 'normal')));
			const old = prior?.get(shape.id);
			const index = nodes.size;
			const children = shape.kind === 'frame' || shape.kind === 'group' && !shape.booleanOperation
				? visit(shape.children, old?.children, shape) : undefined;
			// A document swap can reuse an image ID with different bytes. Only
			// layers referencing the new upload need to invalidate their ink.
			const same = old && !(shape.kind === 'image' && uploads?.has(shape.assetVersionId)) && sameArtwork(old.shape, shape);
			const moved = same && (old.shape.x !== shape.x || old.shape.y !== shape.y || old.shape.rotation !== shape.rotation);
			if (shape.kind === 'image') still.versions.add(shape.assetVersionId);
			// Compress untouched siblings only at their original slots. Reorders
			// must remain explicit so Rust invalidates the overlapping pixels.
			if (same && !moved && old.index === index && !children?.changed && (children || !old.children?.size)) {
				if (run) run.count = (run.count ?? 1) + 1;
				else edits.push(run = { from: index });
				nodes.set(shape.id, old.shape === shape ? old : { index, shape, children: children?.nodes });
				continue;
			}
			run = undefined;
			// A direct placement is valid only if this is the sole change at
			// every depth and the retained parent-relative slots still match.
			if (changed || !same || old.index !== index) placement = undefined;
			else if (moved && !children?.changed) placement = { slots: [index], shape };
			else if (!moved && children?.placement) placement = { slots: [index, ...children.placement.slots], shape: children.placement.shape };
			changed = true;
			edits.push({
				from: old?.index,
				shape: same ? undefined : layer(shape, still, undefined, true),
				placement: moved ? [shape.x, shape.y, shape.rotation] : undefined,
				children: children?.changed ? children.edits : !children && old?.children?.size ? [] : undefined,
			});
			nodes.set(shape.id, { index, shape, children: children?.nodes });
		}
		const resized = nodes.size !== (prior?.size ?? 0);
		return { nodes, edits, changed: changed || resized, placement: resized ? undefined : placement };
	}
	return { ...visit(shapes, previous), versions: still.versions, needsBackground };
}
