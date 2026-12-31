import { NativeLeaf } from './canvasNativeBoard.js';
import { snapshots, snapshotCanvasValue } from './canvasSnapshot.js';
import { bufferedPath, CanvasPathReader, isBufferedContour } from './canvasPathBuffer.js';
import { canvasInput, canvasRuntime } from '../engine/canvasRuntime.js';
import { isFiniteNumber, isPositiveSafeInteger } from '../../../../../base/common/numbers.js';
import { structuralEquals } from '../../../../../base/common/equals.js';
import { isCanvasColor, canvasBlendModes, parseCanvasPaints, type CanvasBlendMode, type CanvasPaint } from './canvasPaint.js';
import { isCanvasOption, isCanvasPoint, isCanvasVertex, type CanvasVertex, CanvasFrameSet, flattenCanvasShapes, mapCanvasShapes } from './canvasShapes.js';
import { resolveCanvasConnectors, type CanvasConnector, type CanvasRouteChanges } from './canvasConnectors.js';
import type { CanvasEffects } from './canvasEffects.js';
import { parseCanvasVectorNetwork, canvasNetworkStrokeContours, type CanvasVectorNetwork } from './canvasVectorNetwork.js';
import { isCanvasVector, type CanvasBooleanOperation, type CanvasPathContour } from './canvasVector.js';
import { canvasTextKeys, parseCanvasTextProperties, type CanvasTextProperties } from './canvasText.js';
import { legacySitesResource, CanvasWorkspaceId } from '../canvasKinds.js';
import { isArtifactName } from '../../../artifact/common/artifactWorkspace.js';
import { localize } from '../../../../../nls.js';
import { isRecord } from '../../../../../base/common/types.js';
import { generateUuid, isUUID } from '../../../../../base/common/uuid.js';
import { canvasPropertyTypes, canvasStyleFields, parseCanvasResources, parseCanvasResourceProperties, resourceShapeKeys, validateCanvasShapeResources, getCanvasLibraryShapes, getCanvasResourceCatalog, type CanvasBindableProperty, type CanvasBindings, type CanvasResources, type CanvasStyleKind, type CanvasLayoutGuide } from './canvasResources.js';
import { parseInteractionProperties, validateCanvasInteractions, type CanvasInteraction } from './canvasInteractions.js';
import type { CanvasFrame, CanvasPoint } from '../canvasGeometry.js';
import { isCommentAuthor, isCommentList, isCommentThread, type CommentAuthor, type ResourceComment, type ResourceCommentThread } from '../../../../../platform/comments/common/comments.js';

export { snapshotCanvasValue };

/** Geometry is in design pixels, independent of zoom and the display's pixel ratio. */
export interface CanvasShapeGeometry extends CanvasFrame {
	readonly id: string;
	readonly comments?: readonly ResourceComment[];
	readonly commentsResolved?: true;
	readonly commentsStartedBy?: CommentAuthor | null;
	readonly fill: string;
	readonly fills?: readonly CanvasPaint[];
	readonly blendMode?: CanvasBlendMode | 'pass-through';
	readonly visible?: boolean;
	readonly locked?: boolean;
	readonly opacity?: number;
	readonly effects?: CanvasEffects;
	readonly layoutGuide?: CanvasLayoutGuide;
	readonly bindings?: CanvasBindings;
	readonly styleBindings?: Partial<Readonly<Record<CanvasStyleKind, string>>>;
	readonly variableModes?: Readonly<Record<string, string>>;
	readonly motion?: CanvasMotion;
	readonly interactions?: readonly CanvasInteraction[];
	readonly flowStart?: string;
	/** Only frames scroll. Offsets belong to a preview session, never to saved geometry. */
	readonly overflowDirection?: 'none' | 'horizontal' | 'vertical' | 'both';
	readonly scrollPosition?: 'scroll' | 'fixed' | 'sticky';
	/** Absolute children keep constraints but do not contribute to auto layout or hug sizing. */
	readonly layoutPositioning?: 'auto' | 'absolute';
	readonly name?: string;
	readonly sizing?: { readonly width: 'fixed' | 'fill'; readonly height: 'fixed' | 'fill'; };
	readonly constraints?: { readonly horizontal: CanvasConstraint; readonly vertical: CanvasConstraint; };
	readonly sizeLimits?: { readonly minWidth?: number; readonly maxWidth?: number; readonly minHeight?: number; readonly maxHeight?: number; };
	/** One-based cell positions are used only when the parent grid uses manual positioning. */
	readonly gridCell?: { readonly column?: number; readonly row?: number; readonly columnSpan?: number; readonly rowSpan?: number; readonly horizontal?: 'start' | 'center' | 'end'; readonly vertical?: 'start' | 'center' | 'end'; };
	/** Instance children identify their corresponding source layer; inherited values are resolved by the model. */
	readonly sourceId?: string;
	/** Only these fields are instance-owned. Their values live on this object, never in a second property store. */
	readonly overrides?: readonly CanvasOverride[];
}

const canvasOverrideFields = ['name', 'width', 'height', 'fill', 'fills', 'blendMode', 'text', 'fontSize', 'strokeWidth', 'nodes', 'closed', 'subpaths', 'network', 'fillRule', 'strokeCap', 'strokeAlignment', 'cornerSmoothing', 'strokeJoin', 'stroke', 'dashArray', 'widthPoints', 'booleanOperation', 'crop', 'assetId', 'assetVersionId', 'autoLayout', 'sizeLimits', 'motion', 'interactions', 'overflowDirection', 'scrollPosition', 'layoutPositioning', 'instance', 'visible', 'opacity', 'fontFamily', 'fontWeight', 'lineHeight', 'letterSpacing', ...canvasTextKeys.filter(key => !['fill', 'fontSize', 'fontFamily', 'fontWeight', 'lineHeight', 'letterSpacing'].includes(key)), 'effects', 'layoutGuide', 'bindings', 'styleBindings', 'variableModes'] as const;
export type CanvasOverride = typeof canvasOverrideFields[number] | `bindings:${CanvasBindableProperty}` | `styleBindings:${CanvasStyleKind}` | `variableModes:${string}`;

/** Resource overrides address individual properties so unrelated source bindings keep inheriting. */
export function getChangedCanvasOverrides(shape: CanvasShape, previous: CanvasShape): readonly CanvasOverride[] {
	const fields: CanvasOverride[] = canvasOverrideFields.filter(field => !['bindings', 'styleBindings', 'variableModes'].includes(field));
	for (const group of ['bindings', 'styleBindings', 'variableModes'] as const) { for (const key of new Set([...Object.keys(shape[group] ?? {}), ...Object.keys(previous[group] ?? {})])) { fields.push(`${group}:${key}` as CanvasOverride); } }
	return fields.filter(field => !(shape.kind === 'text' && (field === 'width' || field === 'height'))
		&& !structuralEquals(getCanvasOverrideValue(shape, field), getCanvasOverrideValue(previous, field)));
}
export function getCanvasOverrideValue(shape: CanvasShape, field: CanvasOverride): unknown {
	const [group, key] = field.split(':');
	return key ? Reflect.get(Reflect.get(shape, group) ?? {}, key) : Reflect.get(shape, field);
}
/** Target is a newly constructed layer. The source and its nested maps remain immutable. */
export function copyCanvasOverride(target: CanvasShape, source: CanvasShape, field: CanvasOverride): void {
	const [group, key] = field.split(':'); const value = getCanvasOverrideValue(source, field);
	if (key) { const values = { ...Reflect.get(target, group) }; if (value === undefined) { Reflect.deleteProperty(values, key); } else { Reflect.set(values, key, value); } Reflect.set(target, group, values); }
	else if (value === undefined) { Reflect.deleteProperty(target, field); } else { Reflect.set(target, field, value); }
}
function isCanvasOverride(value: unknown): value is CanvasOverride {
	if (typeof value !== 'string') { return false; }
	if ((canvasOverrideFields as readonly string[]).includes(value)) { return true; }
	const [group, key, extra] = value.split(':');
	return extra === undefined && !!key && (group === 'bindings' ? Object.hasOwn(canvasPropertyTypes, key) : group === 'styleBindings' ? Object.hasOwn(canvasStyleFields, key) : group === 'variableModes' && isUUID(key));
}
type CanvasComponent = { readonly kind: 'main'; readonly variant?: Readonly<Record<string, string>>; } | { readonly kind: 'set'; readonly properties: readonly string[]; };

export type CanvasConstraint = 'start' | 'center' | 'end' | 'stretch' | 'scale';

export type CanvasGridTrack = { readonly sizing: 'fixed' | 'fill'; readonly value: number; } | { readonly sizing: 'hug'; };
export interface CanvasGrid {
	readonly columns: readonly CanvasGridTrack[];
	readonly rows: readonly CanvasGridTrack[];
	readonly autoRows: boolean;
	readonly positioning: 'auto' | 'manual';
}

/** Layout settings belong to the frame; children retain their resolved, editable geometry. */
export interface CanvasAutoLayout {
	readonly direction: 'horizontal' | 'vertical' | 'grid';
	readonly gap: number;
	/** Between wrapped lines, or between grid rows. Defaults to gap in older files. */
	readonly crossGap?: number;
	readonly wrap?: boolean;
	readonly grid?: CanvasGrid;
	readonly padding: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number; };
	readonly align: 'start' | 'center' | 'end';
	readonly justify: 'start' | 'center' | 'end' | 'space-between';
	readonly width: 'fixed' | 'hug';
	readonly height: 'fixed' | 'hug';
}

/** Positions are in the object's parent coordinates, matching static geometry. */
export interface CanvasKeyframe {
	readonly offset: number;
	readonly x: number;
	readonly y: number;
	readonly rotation: number;
	readonly opacity: number;
}

export const canvasMotionEffects = ['fade', 'rise', 'drop', 'left', 'right', 'grow', 'pop', 'move', 'scroll'] as const;
const canvasMotionEasings = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out'] as const;
export const defaultCanvasTransitionDuration = 380;

export type CanvasTransitionEffect = Exclude<typeof canvasMotionEffects[number], 'move' | 'scroll'>;

export function isCanvasTransitionEffect(effect: CanvasMotionCue['effect']): effect is CanvasTransitionEffect {
	return effect !== undefined && effect !== 'move' && effect !== 'scroll';
}

/** Step zero opens with the frame. Members of a step share a trigger, independent of paint order. */
export interface CanvasMotionCue {
	readonly step: number;
	readonly index: number;
	readonly after: boolean;
	readonly delay: number;
	readonly easing?: typeof canvasMotionEasings[number];
	readonly effect?: typeof canvasMotionEffects[number];
	readonly exit?: boolean;
	readonly scroll?: number;
}

export interface CanvasMotion {
	readonly cue?: CanvasMotionCue;
	/** The document's later exit. Retained but inactive while the editable cue itself is an exit. */
	readonly out?: CanvasMotionCue & { readonly duration: number; readonly effect: CanvasTransitionEffect; readonly exit: true; };
	readonly duration: number;
	readonly loop: boolean;
	readonly keyframes: readonly CanvasKeyframe[];
}

/** Moving artwork shifts its entire path unless the edit also supplies new keyframes. */
export function translateCanvasMotion(motion: CanvasMotion, from: Pick<CanvasFrame, 'x' | 'y' | 'rotation'>, to: Pick<CanvasFrame, 'x' | 'y' | 'rotation'>): CanvasMotion {
	if (to.x === from.x && to.y === from.y && to.rotation === from.rotation) return motion;
	return JSON.parse(canvasRuntime().translateMotion(canvasInput(motion),
		new Float64Array([from.x, from.y, from.rotation]), new Float64Array([to.x, to.y, to.rotation])));
}

/** Layout, duplication and grouping move the entire animation with the base artwork. */
export function moveCanvasShape<T extends CanvasShape>(shape: T, x: number, y: number, rotation = shape.rotation): T {
	if (shape.x === x && shape.y === y && shape.rotation === rotation) return shape;
	if (shape.kind === 'path' && !shape.motion) {
		const block = bufferedPath(shape);
		if (block) return block.placed({ x, y, width: shape.width, height: shape.height, rotation }) as T;
	}
	const moved = { ...shape, x, y, rotation };
	return shape.motion ? { ...moved, motion: translateCanvasMotion(shape.motion, shape, moved) } : moved;
}

export function offsetCanvasShape<T extends CanvasShape>(shape: T, dx: number, dy: number): T {
	return moveCanvasShape(shape, shape.x + dx, shape.y + dy);
}

/** A shared percentage is displayed by ordinary, editable scene layers. The link survives a cut. */
export type CanvasSceneChart = { readonly link: string; readonly headline: string; } & (
	| { readonly kind: 'columns'; readonly columns: readonly { readonly bar: string; readonly label: string; }[]; readonly primary: number; readonly height: number; readonly maximum: number; }
	| { readonly kind: 'dots'; readonly markers: readonly string[]; }
);

/** In a tall output, align a group's local focus point with a fraction of the scene height. */
export interface CanvasSceneAnchor {
	readonly id: string;
	readonly x: number;
	readonly y: number;
	readonly at: number;
	readonly scale: number;
	readonly bleed?: boolean;
}

/** Root frames with timing play in paint order. A cut retains its interval in the original animation, in milliseconds. */
export interface CanvasSceneTiming {
	readonly duration: number;
	readonly sourceStart?: number;
	readonly sourceDuration?: number;
	readonly caption?: string;
	readonly chart?: CanvasSceneChart;
	readonly portrait?: readonly CanvasSceneAnchor[];
	/** Unanchored artwork is fitted to this output without changing its keyframes. */
	readonly ratio?: '16:9' | '9:16' | '1:1' | '4:5';
}

export const minSceneDuration = 100;
export const maxSceneDuration = 600000;

export function retimeScene(scene: CanvasSceneTiming, duration: number): CanvasSceneTiming {
	if (!Number.isInteger(duration) || duration < minSceneDuration || duration > maxSceneDuration) {
		throw new TypeError(localize('sessions.motion.invalidDuration', 'Scene length must be between 0.1 and 600 seconds.'));
	}
	const { sourceDuration = scene.duration, ...rest } = scene;
	return { ...rest, duration, ...(sourceDuration === duration ? {} : { sourceDuration }) };
}

/** Path points use fractions of the shape bounds, so resizing preserves the curve. */
export interface CanvasPathNode extends CanvasVertex {
	readonly incoming: CanvasPoint;
	readonly outgoing: CanvasPoint;
}

/** Width is a multiplier of strokeWidth; position is a fraction of the contour's arc length. */
export interface CanvasWidthPoint {
	readonly id: string;
	readonly contour: number;
	readonly position: number;
	readonly width: number;
	/** Width derivative along normalized arc length, retained when inserting a point without reshaping the profile. */
	readonly slope?: number;
}

export type CanvasShape = CanvasShapeGeometry & (
	{ readonly kind: 'rectangle' | 'ellipse'; readonly imagePlaceholder?: true; }
	| ({ readonly kind: 'text'; readonly text: string; readonly fontSize: number; } & CanvasTextProperties)
	| { readonly kind: 'path'; readonly connector?: CanvasConnector; readonly network?: CanvasVectorNetwork; readonly nodes: readonly CanvasPathNode[]; readonly closed: boolean; readonly strokeWidth: number; readonly subpaths?: readonly CanvasPathContour[]; readonly fillRule?: 'nonzero' | 'evenodd'; readonly strokeCap?: 'butt' | 'round' | 'square'; readonly strokeAlignment?: 'center' | 'inside' | 'outside'; readonly cornerSmoothing?: number; readonly strokeJoin?: 'miter' | 'round' | 'bevel'; readonly stroke?: string; readonly dashArray?: readonly number[]; readonly widthPoints?: readonly CanvasWidthPoint[]; }
	| { readonly kind: 'group'; readonly children: readonly CanvasShape[]; readonly contentWidth: number; readonly contentHeight: number; readonly booleanOperation?: CanvasBooleanOperation; }
	| {
		readonly kind: 'frame'; readonly children: readonly CanvasShape[]; readonly clip: boolean; readonly scene?: CanvasSceneTiming; readonly speakerNotes?: string; readonly autoLayout?: CanvasAutoLayout; readonly component?: CanvasComponent; readonly instance?: { readonly componentId: string; };
		/** Original zero-based page in this document's source asset, until imported. */
		readonly sourcePage?: number;
	}
	| { readonly kind: 'image'; readonly assetId: string; readonly assetVersionId: string; readonly crop: CanvasImageCrop; }
);

interface CanvasImageCrop {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface CanvasVideoSource {
	readonly sha256: string;
	readonly path: string;
	readonly mediaType: 'video/mp4' | 'video/webm';
}

export interface CanvasAssetVersion {
	/** With video the image is the poster used for editing, thumbnails and static exports. */
	readonly video?: CanvasVideoSource;
	readonly id: string;
	readonly sha256: string;
	readonly path: string;
	readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp';
	readonly width: number;
	readonly height: number;
}

export interface CanvasAsset {
	readonly id: string;
	readonly name: string;
	readonly versions: readonly CanvasAssetVersion[];
}

/** The immutable tree owns live content; the file codec writes an indexed object table. */
export function shapeCommentThread(shape: CanvasShape): ResourceCommentThread | undefined {
	return shape.comments?.length ? { messages: shape.comments, resolved: shape.commentsResolved, startedBy: shape.commentsStartedBy } : undefined;
}

export interface CanvasCommentPin {
	readonly id: string;
	readonly point: CanvasPoint;
	readonly thread: ResourceCommentThread;
}

export interface CanvasDocument {
	readonly commentPins?: readonly CanvasCommentPin[];
	readonly schemaVersion: 2;
	readonly mode: CanvasWorkspaceId;
	readonly documentId: string;
	readonly artifactId: string;
	readonly title?: string;
	/** Explicit slide used for previews. An unset cover follows the first visible frame. */
	readonly coverFrameId?: string;
	/** Document creation time in milliseconds; legacy packages may not record it. */
	readonly createdAt?: number;
	/** Page background is canvas presentation, independent of exported object fills. */
	readonly background?: string;
	/** Array order is paint order, from back to front. */
	readonly shapes: readonly CanvasShape[];
	readonly assets: readonly CanvasAsset[];
	readonly resources?: CanvasResources;
}

// The packed writer can reproduce these ordered fields exactly. Record this
// while validating immutable nodes so opening a document never rescans keys.
const plainContours = new WeakSet<readonly CanvasPathNode[]>();
export function canPackCanvasPath(shape: CanvasShape): shape is Extract<CanvasShape, { kind: 'path'; }> {
	return shape.kind === 'path' && !shape.network && plainContours.has(shape.nodes)
		&& !shape.subpaths?.some(contour => !plainContours.has(contour.nodes));
}

function prepareShape(shape: CanvasShape): CanvasShape | undefined {
	if (snapshots.has(shape)) return undefined;
	if (shape.kind === 'text') {
		const text = { ...shape };
		for (const key of canvasTextKeys) {
			if (text[key] === undefined) Reflect.deleteProperty(text, key);
		}
		return text;
	}
	if (shape.kind === 'path' && bufferedPath(shape)) {
		snapshots.add(shape);
		return undefined;
	}
	// A dense path can contain tens of thousands of handles. Track the immutable array as a unit.
	if (shape.kind === 'path' && isBufferedContour(shape.nodes)) {
		snapshots.add(shape.nodes);
		if (shape.subpaths && isBufferedContour(shape.subpaths)) snapshots.add(shape.subpaths);
	}
	if (shape.kind === 'path' && !snapshots.has(shape.nodes)) {
		const nodes = Object.freeze(shape.nodes.map(node => Object.freeze({
			...node, incoming: Object.freeze({ ...node.incoming }), outgoing: Object.freeze({ ...node.outgoing }),
		})));
		snapshots.add(nodes);
		return { ...shape, nodes };
	}
	return shape;
}

export function canvasPreviewScene(document: CanvasDocument): CanvasDocument {
	const cover = document.coverFrameId && document.shapes.find(shape => shape.id === document.coverFrameId && shape.kind === 'frame' && shape.visible !== false);
	const frame = cover ?? document.shapes.find(shape => shape.kind === 'frame' && shape.visible !== false);
	return frame ? { ...document, shapes: [frame] } : document;
}

type CanvasIdentity = Pick<CanvasDocument, 'documentId' | 'artifactId'> & Partial<Pick<CanvasDocument, 'mode' | 'resources' | 'background' | 'title' | 'createdAt' | 'commentPins' | 'coverFrameId'>>;

export function documentFromShapes(shapes: readonly CanvasShape[], identity: CanvasIdentity = { documentId: generateUuid(), artifactId: generateUuid() }, assets: readonly CanvasAsset[] = [], changes?: CanvasRouteChanges): CanvasDocument {
	return snapshotDocument(resolveCanvasConnectors(shapes, changes), identity, assets);
}

function snapshotDocument(shapes: readonly CanvasShape[], identity: CanvasIdentity, assets: readonly CanvasAsset[]): CanvasDocument {
	return snapshotCanvasValue<CanvasDocument>({
		schemaVersion: 2, ...identity, mode: identity.mode ?? CanvasWorkspaceId.Design,
		shapes: mapCanvasShapes(shapes, prepareShape), assets,
	});
}

/** Rejects the complete file before any active document state changes. */
export function parseCanvasDocument(content: string): CanvasDocument { return readDocument(JSON.parse(content), true); }

/** Apply the live store's ID and leaf deltas to the projection from the same revision. */
export function readCanvasPlan(plan: unknown, current?: CanvasDocument): CanvasDocument {
	if (current && isRecord(plan) && Array.isArray(plan.removed)) {
		const removed = new Set(plan.removed);
		const shapes = mapCanvasShapes(current.shapes, shape => removed.has(shape.id) ? null : shape);
		return documentFromShapes(shapes, current, current.assets);
	}
	if (!Array.isArray(plan) || !current) return readDocument(plan, true);
	const ids = new Set<string>();
	const changes = new Map(plan.map(record => {
		const shape = parseShape(record, ids);
		return [shape.id, shape];
	}));
	const shapes = mapCanvasShapes(current.shapes, shape => changes.get(shape.id) ?? shape);
	return documentFromShapes(shapes, current, current.assets);
}

/** Read an owned manifest or a compact cache header through the same validator.
 * Neither tools nor regular JSON opens accept counts in place of anchors. */
export function readCanvasFile(content: string) {
	return readCanvasHeader(JSON.parse(content));
}

export function readCanvasHeader(value: unknown, controls?: Float64Array | readonly Float64Array[], rows?: readonly unknown[], retained?: readonly CanvasShape[]) {
	const reader = new CanvasPathReader(controls);
	const native = rows && { rows, retained, routed: false };
	const document = readDocument(value, true, reader, native);
	if (controls) {
		let length = 0;
		for (const segment of controls instanceof Float64Array ? [controls] : controls) {
			length += segment.length;
			// ASH4 validates each control in PackedPath::read. Legacy cache
			// entries and ASH3 buffers still need the browser check.
			if (!rows) for (let i = 0; i < segment.length; i++) if (!Number.isFinite(segment[i])) throw new Error('Invalid cached canvas controls');
		}
		if (reader.length !== length) throw new Error('Invalid cached canvas size');
	}
	return { document, header: value, reader, routed: native?.routed, cacheable: isRecord(value) && value.schemaVersion === 2 };
}

/** Merge a verified nested window into the already resolved disk view.
 * Parent words are one-based, with zero reserved for root siblings.
 * Only the incoming leaves own controls in this batch. */
export function readCanvasWindow(saved: CanvasDocument, plan: Uint32Array, parents: Uint32Array,
	rows: readonly unknown[], controls: readonly Float64Array[], length: number) {
	const reader = new CanvasPathReader(controls);
	const prior = CanvasFrameSet.get(saved.shapes)?.slots.flat ?? flattenCanvasShapes(saved.shapes);
	const ordered: CanvasShape[] = [];
	let cursor = 0;
	const ids = new Set<string>();
	for (let i = 0; i < plan.length; i += 2) {
		const source = plan[i + 1];
		if (!source) continue;
		for (let j = 0; j < plan[i]; j++) {
			if (source > 1) {
				ordered.push(prior[source - 2 + j]);
				continue;
			}
			const row = rows[cursor++];
			if (row instanceof NativeLeaf) {
				if (row.kind === 'path') reader.skip(row.length);
				const shape = row.view();
				snapshots.add(shape);
				ordered.push(shape);
			} else ordered.push(parseShape(row, ids, undefined, reader));
		}
	}
	if (ordered.length !== parents.length || cursor !== rows.length || reader.length !== length) throw new TypeError('Invalid canvas range');
	const children: (CanvasShape[] | undefined)[] = [];
	for (let i = ordered.length - 1; i >= 0; i--) {
		let shape = ordered[i];
		const group = children[i + 1];
		if (group) {
			if (shape.kind !== 'frame' && shape.kind !== 'group') throw new TypeError('Invalid canvas parent');
			group.reverse();
			const old = shape.children;
			if (group.length !== old.length || group.some((child, j) => child !== old[j])) shape = { ...shape, children: group };
		}
		const owner = parents[i];
		(children[owner] ??= []).push(shape);
	}
	// Retained shapes are immutable and fresh independent leaves are
	// already prepared. Only the changed ownership arrays need a snapshot.
	const document = snapshotCanvasValue({ ...saved, shapes: children[0]?.reverse() ?? [] });
	return { document, header: undefined, reader, routed: false, cacheable: true };
}

function readDocument(value: unknown, allowLibraries: boolean, reader?: CanvasPathReader, native?: { rows: readonly unknown[]; retained?: readonly CanvasShape[]; routed: boolean; }): CanvasDocument {
	const rows = native?.rows;
	if (!isRecord(value)) { throw new TypeError(localize('sessions.design.invalidDocument', 'Invalid design document')); }
	const ids = new Set<string>();
	if (value.version === 1) {
		if (!Array.isArray(value.shapes) || Object.keys(value).some(key => key !== 'version' && key !== 'shapes')) { throw new TypeError(localize('sessions.design.invalidDocument', 'Invalid design document')); }
		const shapes = value.shapes.map(shape => parseShape(shape, ids));
		if (flattenCanvasShapes(shapes).some(shape => shape.kind === 'frame' || shape.kind === 'image')) { throw new TypeError(localize('sessions.design.invalidUnsupportedVersion1Object', 'Unsupported version 1 object')); }
		return documentFromShapes(shapes);
	}
	if (value.schemaVersion !== 2 || typeof value.documentId !== 'string' || !isUUID(value.documentId) || !Array.isArray(value.artifactOrder) || value.artifactOrder.length !== 1 || typeof value.artifactOrder[0] !== 'string' || !isUUID(value.artifactOrder[0]) || !isRecord(value.artifacts) || !isRecord(value.assets)
		|| value.title !== undefined && !isArtifactName(value.title)
		|| value.createdAt !== undefined && (!isFiniteNumber(value.createdAt) || value.createdAt < 0)
		|| Object.keys(value).some(key => !['schemaVersion', 'documentId', 'title', 'createdAt', 'artifactOrder', 'artifacts', 'assets', 'resources'].includes(key))) { throw new TypeError(localize('sessions.design.invalidDocument', 'Invalid design document')); }
	const artifactId = value.artifactOrder[0];
	const artifact = value.artifacts[artifactId];
	if (Object.keys(value.artifacts).length !== 1 || !isRecord(artifact) || artifact.kind !== 'composition' || !Array.isArray(artifact.roots) || !isRecord(artifact.objects)
		|| Object.keys(artifact).some(key => !['kind', 'mode', 'roots', 'objects', 'background', 'commentPins', 'coverFrameId'].includes(key))) { throw new TypeError(localize('sessions.design.invalidComposition', 'Invalid design composition')); }
	let commentPins: CanvasCommentPin[] | undefined;
	if (artifact.commentPins !== undefined) {
		const unique = new Set<string>();
		if (!Array.isArray(artifact.commentPins)) throw new TypeError(localize('sessions.design.invalidComposition', 'Invalid design composition'));
		commentPins = artifact.commentPins.map((item: unknown) => {
			if (!isRecord(item) || typeof item.id !== 'string' || !isUUID(item.id) || unique.has(item.id) || !isCommentThread(item.thread)) {
				throw new TypeError(localize('sessions.design.invalidComposition', 'Invalid design composition'));
			}
			unique.add(item.id);
			return { id: item.id, point: parsePoint(item.point), thread: item.thread };
		});
	}
	if (artifact.background !== undefined && !isCanvasColor(artifact.background)) { throw new TypeError(localize('sessions.design.invalidComposition', 'Invalid design composition')); }
	// Design reads composition files from retired workspaces.
	const mode = artifact.mode === undefined || artifact.mode === 'make' || artifact.mode === legacySitesResource ? CanvasWorkspaceId.Design : artifact.mode;
	if (!Object.values(CanvasWorkspaceId).includes(mode as CanvasWorkspaceId)) { throw new TypeError(localize('sessions.artifacts.invalidMode', 'Invalid Artifacts document mode.')); }
	const objects = artifact.objects;
	// Native records have already been checked for preorder by Rust. Keep
	// checking each edge without rebuilding a second UUID lookup table.
	let cursor = 0;
	// Resolve each edge as it is parsed. Register the owner before descending so
	// a back edge fails without first constructing a second, nested object tree.
	function readObject(id: unknown): CanvasShape {
		if (typeof id !== 'string' || !isUUID(id) || ids.has(id)) { throw new TypeError(localize('sessions.design.invalidObjectOwnership', 'Invalid design object ownership')); }
		const object = rows ? rows[cursor++] : objects[id];
		// Retained slots already own their validated controls. Only fresh
		// rows advance the reader for this batch.
		if (typeof object === 'number') {
			const shape = native?.retained?.[object];
			if (shape?.id === id) {
				ids.add(id);
				return shape;
			}
		}
		if (!isRecord(object) || object.id !== id) { throw new TypeError(localize('sessions.design.invalidObjectReference', 'Invalid design object reference')); }
		if (rows && reader && object instanceof NativeLeaf) {
			if (object.kind === 'path') reader.skip(object.length);
			const shape = object.view();
			ids.add(id);
			snapshots.add(shape);
			return shape;
		}
		if ((object.kind === 'group' || object.kind === 'frame') && !Array.isArray(object.children)) { throw new TypeError(localize('sessions.design.invalidContainer', 'Invalid design container')); }
		return parseShape(object, ids, readObject, reader);
	}
	const shapes = artifact.roots.map(readObject);
	const { coverFrameId } = artifact;
	if (coverFrameId !== undefined && (mode !== CanvasWorkspaceId.Slides || typeof coverFrameId !== 'string' || !shapes.some(shape => shape.kind === 'frame' && shape.id === coverFrameId))) {
		throw new TypeError(localize('sessions.design.invalidObjectReference', 'Invalid design object reference'));
	}
	if (ids.size !== (rows?.length ?? Object.keys(objects).length)) { throw new TypeError(localize('sessions.design.invalidUnownedDesignObject', 'Unowned design object')); }
	const versionIds = new Set<string>();
	const assets = Object.entries(value.assets).map(([id, asset]): CanvasAsset => {
		if (!isUUID(id) || !isRecord(asset) || asset.id !== id || typeof asset.name !== 'string' || !Array.isArray(asset.versions) || asset.versions.length === 0 || Object.keys(asset).some(key => !['id', 'name', 'versions'].includes(key))) { throw new TypeError(localize('sessions.design.invalidAsset', 'Invalid design asset')); }
		const versions = asset.versions.map((version: unknown): CanvasAssetVersion => {
			if (!isRecord(version) || typeof version.id !== 'string' || !isUUID(version.id) || versionIds.has(version.id) || typeof version.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(version.sha256) || !isCanvasOption(version.mediaType, ['image/png', 'image/jpeg', 'image/webp']) || !isPositiveSafeInteger(version.width) || !isPositiveSafeInteger(version.height)
				|| version.path !== `assets/${version.sha256}` || Object.keys(version).some(key => !['id', 'sha256', 'path', 'mediaType', 'width', 'height', 'video'].includes(key))) { throw new TypeError(localize('sessions.design.invalidAssetVersion', 'Invalid design asset version')); }
			let video: CanvasVideoSource | undefined;
			if (version.video !== undefined) {
				const source = version.video;
				if (!isRecord(source) || typeof source.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(source.sha256)
					|| source.path !== `assets/${source.sha256}` || (source.mediaType !== 'video/mp4' && source.mediaType !== 'video/webm')
					|| Object.keys(source).some(key => !['sha256', 'path', 'mediaType'].includes(key))) {
					throw new TypeError(localize('sessions.design.invalidAssetVersion', 'Invalid design asset version'));
				}
				video = { sha256: source.sha256, path: source.path, mediaType: source.mediaType };
			}
			versionIds.add(version.id);
			return { id: version.id, sha256: version.sha256, path: version.path, mediaType: version.mediaType, width: version.width, height: version.height, ...(video && { video }) };
		});
		return { id, name: asset.name, versions };
	});
	const sourcePages = new Set<number>();
	let interactions = false;
	for (const shape of flattenCanvasShapes(shapes)) {
		if (shape.flowStart || shape.interactions) interactions = true;
		if (shape.kind === 'frame' && shape.sourcePage !== undefined) {
			if (mode !== CanvasWorkspaceId.Slides || !shapes.includes(shape) || sourcePages.has(shape.sourcePage)) {
				throw new TypeError(localize('sessions.design.invalidFrame', 'Invalid design frame'));
			}
			sourcePages.add(shape.sourcePage);
		}
		if (shape.kind === 'image' && !assets.some(asset => asset.id === shape.assetId && asset.versions.some(version => version.id === shape.assetVersionId))) { throw new TypeError(localize('sessions.design.invalidMissingDesignAssetVersion', 'Missing design asset version')); }
	}
	const resources = value.resources === undefined ? undefined : parseCanvasResources(value.resources, value => {
		if (!allowLibraries) { throw new TypeError(localize('sessions.design.invalidResources', 'Invalid design resource, binding, or circular variable alias.')); }
		return readDocument(value, false);
	});
	if (interactions) validateCanvasInteractions(shapes, ids, getCanvasResourceCatalog(resources).variables);
	const libraryShapes = getCanvasLibraryShapes(resources);
	for (const shape of flattenCanvasShapes(libraryShapes)) {
		if (ids.has(shape.id)) throw new TypeError(localize('sessions.design.invalidObjectOwnership', 'Invalid design object ownership'));
		ids.add(shape.id);
	}
	const allShapes = [...shapes, ...libraryShapes];
	validateCanvasComponents(allShapes);
	if (resources) validateCanvasShapeResources(allShapes, resources);
	const routed = resolveCanvasConnectors(shapes);
	if (native) native.routed = routed !== shapes;
	return snapshotDocument(routed, { documentId: value.documentId, artifactId, mode: mode as CanvasWorkspaceId, ...(coverFrameId ? { coverFrameId } : {}), ...(commentPins?.length ? { commentPins } : {}), ...(value.title === undefined ? {} : { title: value.title }), ...(value.createdAt === undefined ? {} : { createdAt: value.createdAt as number }), ...(artifact.background === undefined ? {} : { background: artifact.background as string }), ...(resources ? { resources } : {}) }, assets);
}

function isPositiveNumber(value: unknown): value is number {
	return isFiniteNumber(value) && value > 0;
}

function parsePoint(value: unknown): CanvasPoint {
	if (!isCanvasPoint(value)) {
		throw new TypeError(localize('sessions.design.invalidPathPoint', 'Invalid design path point'));
	}
	return { x: value.x, y: value.y };
}

const pathOptions = Object.entries({ fillRule: ['nonzero', 'evenodd'], strokeCap: ['butt', 'round', 'square'], strokeAlignment: ['center', 'inside', 'outside'], strokeJoin: ['miter', 'round', 'bevel'] });
// Scalar styles and contours are fully owned by the reader. Other path
// properties can contain caller-owned data and need the general snapshot.
const contourKeys = ['nodes', 'closed', 'strokeWidth', 'subpaths', 'cornerSmoothing', 'stroke', ...pathOptions.map(([key]) => key)];
const simplePathKeys = new Set(['id', 'kind', 'x', 'y', 'width', 'height', 'rotation', 'fill', ...contourKeys]);

function parseNodes(value: unknown): readonly CanvasPathNode[] {
	if (!Array.isArray(value) || value.length < 2 || value.length > 10000) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); }
	// Parsing owns these new records. Freeze them here so the immutable
	// projection can share both the primary contour and its subpaths.
	let plain = true;
	const nodes = value.map((node: unknown): CanvasPathNode => {
		if (!isRecord(node)) throw new TypeError(localize('sessions.design.invalidPathNode', 'Invalid design path node'));
		// The common anchor has no optional vertex fields. Avoid copying it
		// through a rest object, while preserving noncanonical key order.
		const keys = Object.keys(node);
		if (keys.length === 4 && keys[0] === 'x' && keys[1] === 'y' && isFiniteNumber(node.x) && isFiniteNumber(node.y)) {
			return Object.freeze({ x: node.x, y: node.y, incoming: Object.freeze(parsePoint(node.incoming)), outgoing: Object.freeze(parsePoint(node.outgoing)) });
		}
		plain = false;
		const { incoming, outgoing, ...vertex } = node;
		if (!isCanvasVertex(vertex)) throw new TypeError(localize('sessions.design.invalidPathNode', 'Invalid design path node'));
		return Object.freeze({ ...vertex, incoming: Object.freeze(parsePoint(incoming)), outgoing: Object.freeze(parsePoint(outgoing)) });
	});
	if (plain) plainContours.add(nodes);
	snapshots.add(nodes);
	return Object.freeze(nodes);
}

function parsePath(value: Record<string, unknown>, geometry: CanvasShapeGeometry, reader?: CanvasPathReader): Extract<CanvasShape, { kind: 'path'; }> {
	if ((!value.network && typeof value.closed !== 'boolean') || !isFiniteNumber(value.strokeWidth) || value.strokeWidth < 0) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); }
	const properties: Record<string, unknown> = {};
	if (value.connector !== undefined) {
		const connector = value.connector;
		if (!isRecord(connector) || typeof connector.from !== 'string' || !isUUID(connector.from) || typeof connector.to !== 'string' || !isUUID(connector.to) || connector.from === connector.to || Object.keys(connector).length !== 2 || value.network || value.closed || value.subpaths) {
			throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path'));
		}
		properties.connector = { from: connector.from, to: connector.to };
	}
	if (value.cornerSmoothing !== undefined) { if (!isFiniteNumber(value.cornerSmoothing) || value.cornerSmoothing < 0 || value.cornerSmoothing > 1) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); } properties.cornerSmoothing = value.cornerSmoothing; }
	for (const [key, options] of pathOptions) {
		if (value[key] !== undefined) { if (!isCanvasOption(value[key], options)) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); } properties[key] = value[key]; }
	}
	if (value.stroke !== undefined) { if (!isCanvasColor(value.stroke)) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); } properties.stroke = value.stroke; }
	if (value.dashArray !== undefined) { if (!Array.isArray(value.dashArray) || value.dashArray.length > 32 || value.dashArray.some(n => !isFiniteNumber(n) || n < .01)) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); } properties.dashArray = value.dashArray; }
	if (value.widthPoints !== undefined) {
		const ids = new Set<string>();
		if (!Array.isArray(value.widthPoints) || value.widthPoints.length > 1000) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); }
		properties.widthPoints = value.widthPoints.map(point => {
			if (!isRecord(point) || Object.keys(point).some(key => !['id', 'contour', 'position', 'width', 'slope'].includes(key)) || typeof point.id !== 'string' || !isUUID(point.id) || ids.has(point.id) || !Number.isInteger(point.contour) || Number(point.contour) < 0 || !isFiniteNumber(point.position) || point.position < 0 || point.position > 1 || !isFiniteNumber(point.width) || point.width < 0 || point.width > 10000 || point.slope !== undefined && !isFiniteNumber(point.slope)) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); }
			ids.add(point.id); return { id: point.id, contour: Number(point.contour), position: point.position, width: point.width, ...(point.slope !== undefined ? { slope: point.slope } : {}) };
		});
	}
	if (reader) {
		const fields = { ...geometry, ...properties, closed: value.closed as boolean, strokeWidth: value.strokeWidth };
		const shape = reader.read(value, typeof value.nodes === 'number' && !Object.keys(value).every(key => simplePathKeys.has(key))
			? snapshotCanvasValue(fields) : fields);
		if (shape) {
			if (shape.widthPoints?.some(point => point.contour > (shape.subpaths?.length ?? 0))) throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path'));
			if (shape.subpaths) snapshots.add(shape.subpaths);
			return shape;
		}
	}
	if (value.subpaths !== undefined) {
		if (!Array.isArray(value.subpaths) || value.subpaths.length > 1000) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); }
		const contours = value.subpaths.map((contour): CanvasPathContour => {
			if (!isRecord(contour) || typeof contour.closed !== 'boolean' || Object.keys(contour).some(key => !['nodes', 'closed', 'fill'].includes(key))) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); }
			if (contour.fill !== undefined && !isCanvasColor(contour.fill)) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); }
			return Object.freeze({ nodes: parseNodes(contour.nodes), closed: contour.closed, ...(contour.fill ? { fill: contour.fill as string } : {}) });
		});
		snapshots.add(contours);
		properties.subpaths = Object.freeze(contours);
	}
	let shape: Extract<CanvasShape, { kind: 'path'; }>;
	if (value.network !== undefined) {
		if (value.subpaths !== undefined || value.nodes !== undefined && (!Array.isArray(value.nodes) || value.nodes.length) || value.closed !== undefined && value.closed !== false) { throw new TypeError(localize('sessions.design.invalidNetwork', 'Invalid vector network')); }
		shape = { ...geometry, ...properties, kind: 'path', network: parseCanvasVectorNetwork(value.network), nodes: [], closed: false, strokeWidth: value.strokeWidth };
	} else { shape = { ...geometry, ...properties, kind: 'path', nodes: parseNodes(value.nodes), closed: value.closed as boolean, strokeWidth: value.strokeWidth }; }
	const contourCount = shape.network ? canvasNetworkStrokeContours(shape.network).length : 1 + (shape.subpaths?.length ?? 0);
	if (shape.widthPoints?.some(point => point.contour >= contourCount)) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); }
	if (shape.nodes.length + (shape.subpaths?.reduce((sum, contour) => sum + contour.nodes.length, 0) ?? 0) > 10000) { throw new TypeError(localize('sessions.design.invalidPath', 'Invalid design path')); }
	return shape;
}

function parseShape(value: unknown, ids: Set<string>, readObject?: (id: unknown) => CanvasShape, reader?: CanvasPathReader): CanvasShape {
	if (!isRecord(value) || typeof value.id !== 'string' || (!readObject && (!isUUID(value.id) || ids.has(value.id)))
		|| !isFiniteNumber(value.x) || !isFiniteNumber(value.y) || !isFiniteNumber(value.rotation)
		|| !isPositiveNumber(value.width) || !isPositiveNumber(value.height)
		|| !isCanvasColor(value.fill)) {
		throw new TypeError(localize('sessions.design.invalidShape', 'Invalid design shape'));
	}
	ids.add(value.id);
	// The eight required scalar properties are already validated. Construct the
	// canonical record once, without copying or freezing any caller-owned data.
	if ((value.kind === 'rectangle' || value.kind === 'ellipse') && Object.keys(value).length === 8) {
		const { id, x, y, width, height, rotation, fill, kind } = value;
		const shape = Object.freeze({ id, x, y, width, height, rotation, fill, kind });
		snapshots.add(shape);
		return shape;
	}
	if (value.kind === 'path' && Object.keys(value).every(key => simplePathKeys.has(key))) {
		const { id, x, y, width, height, rotation, fill } = value;
		const shape = parsePath(value, { id, x, y, width, height, rotation, fill }, reader);
		snapshots.add(shape);
		return Object.freeze(shape);
	}
	if ((value.sourceId !== undefined && (typeof value.sourceId !== 'string' || !isUUID(value.sourceId))) || (value.overrides !== undefined && (!Array.isArray(value.overrides) || new Set(value.overrides).size !== value.overrides.length || value.overrides.some(field => !isCanvasOverride(field))))) { throw new TypeError(localize('sessions.design.invalidComponent', 'Invalid component or instance')); }
	if (value.blendMode !== undefined && value.blendMode !== 'pass-through' && !canvasBlendModes.includes(value.blendMode as CanvasBlendMode)) { throw new TypeError(localize('sessions.design.invalidPaint', 'Invalid design fill, gradient, or blend mode')); }
	const geometry: CanvasShapeGeometry = { ...(value.fills !== undefined ? { fills: parseCanvasPaints(value.fills) } : {}), ...(value.blendMode !== undefined ? { blendMode: value.blendMode as CanvasShapeGeometry['blendMode'] } : {}), id: value.id, x: value.x, y: value.y, width: value.width, height: value.height, rotation: value.rotation, fill: value.fill, ...(value.sourceId === undefined ? {} : { sourceId: value.sourceId as string }), ...(value.overrides === undefined ? {} : { overrides: value.overrides as CanvasOverride[] }), ...(value.motion === undefined ? {} : { motion: parseMotion(value.motion) }), ...parseLayoutProperties(value), ...parseCanvasResourceProperties(value), ...parseInteractionProperties(value) };
	const keys = ['id', 'kind', 'x', 'y', 'width', 'height', 'rotation', 'fill', 'fills', 'blendMode', ...resourceShapeKeys];
	for (const key of ['name', 'sizing', 'constraints', 'sizeLimits', 'gridCell', 'sourceId', 'overrides', 'interactions', 'flowStart', 'overflowDirection', 'scrollPosition', 'layoutPositioning']) { if (value[key] !== undefined) { keys.push(key); } }
	if (value.motion !== undefined) { keys.push('motion'); }
	let shape: CanvasShape;
	switch (value.kind) {
		case 'rectangle': case 'ellipse':
			if (value.kind === 'rectangle' && value.imagePlaceholder === true) {
				keys.push('imagePlaceholder');
				shape = { ...geometry, kind: value.kind, imagePlaceholder: true };
			} else { shape = { ...geometry, kind: value.kind }; }
			break;
		case 'text':
			if (typeof value.text !== 'string' || !isPositiveNumber(value.fontSize)) { throw new TypeError(localize('sessions.design.invalidText', 'Invalid design text')); }
			keys.push('text', ...canvasTextKeys);
			shape = { ...geometry, ...parseCanvasTextProperties(value), kind: 'text', text: value.text, fontSize: value.fontSize };
			break;
		case 'path':
			keys.push(...contourKeys, 'network', 'dashArray', 'widthPoints');
			if (value.connector !== undefined) keys.push('connector');
			shape = parsePath(value, geometry, typeof value.nodes === 'number' ? reader : undefined);
			break;
		case 'image': {
			if (typeof value.assetId !== 'string' || !isUUID(value.assetId) || typeof value.assetVersionId !== 'string' || !isUUID(value.assetVersionId) || !isRecord(value.crop)) { throw new TypeError(localize('sessions.design.invalidImage', 'Invalid design image')); }
			const crop = value.crop;
			if (!isFiniteNumber(crop.x) || !isFiniteNumber(crop.y) || !isPositiveNumber(crop.width) || !isPositiveNumber(crop.height) || crop.x < 0 || crop.y < 0 || crop.x + crop.width > 1 || crop.y + crop.height > 1 || Object.keys(crop).some(key => !['x', 'y', 'width', 'height'].includes(key))) { throw new TypeError(localize('sessions.design.invalidImageCrop', 'Invalid design image crop')); }
			keys.push('assetId', 'assetVersionId', 'crop');
			shape = { ...geometry, kind: 'image', assetId: value.assetId, assetVersionId: value.assetVersionId, crop: { x: crop.x, y: crop.y, width: crop.width, height: crop.height } };
			break;
		}
		case 'frame':
			if (!Array.isArray(value.children) || typeof value.clip !== 'boolean') { throw new TypeError(localize('sessions.design.invalidFrame', 'Invalid design frame')); }
			keys.push('children', 'clip');
			if (value.sourcePage !== undefined) {
				if (typeof value.sourcePage !== 'number' || !Number.isSafeInteger(value.sourcePage) || value.sourcePage < 0 || value.children.length) {
					throw new TypeError(localize('sessions.design.invalidFrame', 'Invalid design frame'));
				}
				keys.push('sourcePage');
			}
			if (value.scene !== undefined) { keys.push('scene'); }
			if (value.speakerNotes !== undefined) {
				if (typeof value.speakerNotes !== 'string') { throw new TypeError(localize('sessions.design.invalidFrame', 'Invalid design frame')); }
				keys.push('speakerNotes');
			}
			if (value.autoLayout !== undefined) { keys.push('autoLayout'); }
			if (value.component !== undefined) { keys.push('component'); }
			if (value.instance !== undefined) { keys.push('instance'); }
			if (value.instance !== undefined && (!isRecord(value.instance) || typeof value.instance.componentId !== 'string' || !isUUID(value.instance.componentId) || Object.keys(value.instance).length !== 1 || value.component !== undefined)) { throw new TypeError(localize('sessions.design.invalidComponent', 'Invalid component or instance')); }
			shape = { ...geometry, kind: 'frame', clip: value.clip, ...(value.sourcePage === undefined ? {} : { sourcePage: value.sourcePage }), ...(value.scene === undefined ? {} : { scene: parseSceneTiming(value.scene) }), ...(value.speakerNotes === undefined ? {} : { speakerNotes: value.speakerNotes }), children: value.children.map(readObject ?? (child => parseShape(child, ids))), ...(value.autoLayout === undefined ? {} : { autoLayout: parseAutoLayout(value.autoLayout) }), ...(value.component === undefined ? {} : { component: parseComponent(value.component) }), ...(value.instance === undefined ? {} : { instance: value.instance as { componentId: string; } }) };
			break;
		case 'group':
			if (!Array.isArray(value.children) || value.children.length < 1 || !isPositiveNumber(value.contentWidth) || !isPositiveNumber(value.contentHeight)
				|| !canvasRuntime().validGroupSize(value.contentWidth, value.contentHeight, value.width, value.height)) { throw new TypeError(localize('sessions.design.invalidGroup', 'Invalid design group')); }
			keys.push('children', 'contentWidth', 'contentHeight', 'booleanOperation');
			if (value.booleanOperation !== undefined && !isCanvasOption(value.booleanOperation, ['union', 'subtract', 'intersect', 'exclude'])) { throw new TypeError(localize('sessions.design.invalidGroup', 'Invalid design group')); }
			shape = { ...geometry, kind: 'group', children: value.children.map(readObject ?? (child => parseShape(child, ids))), contentWidth: value.contentWidth, contentHeight: value.contentHeight, ...(value.booleanOperation ? { booleanOperation: value.booleanOperation } : {}) };
			if (shape.booleanOperation && !isCanvasVector(shape)) { throw new TypeError(localize('sessions.design.invalidGroup', 'Invalid design group')); }
			break;
		default: throw new TypeError(localize('sessions.design.invalidShapeKind', 'Invalid design shape kind'));
	}
	if (value.comments !== undefined) {
		if (!isCommentList(value.comments)
			|| value.commentsStartedBy !== undefined && value.commentsStartedBy !== null && !isCommentAuthor(value.commentsStartedBy)
			|| value.commentsResolved !== undefined && (value.commentsResolved !== true || !value.comments.length)) {
			throw new TypeError(localize('sessions.design.invalidShapeProperty', 'Invalid design shape property'));
		}
		keys.push('comments', 'commentsResolved', 'commentsStartedBy');
		shape = {
			...shape, comments: value.comments.map(message => ({ ...message })),
			...(value.commentsStartedBy !== undefined ? { commentsStartedBy: value.commentsStartedBy } : {}),
			...(value.commentsResolved ? { commentsResolved: true } : {}),
		};
	}
	if (Object.keys(value).some(key => !keys.includes(key))) { throw new TypeError(localize('sessions.design.invalidShapeProperty', 'Invalid design shape property')); }
	return shape;
}

function parseLayoutProperties(value: Record<string, unknown>): Pick<CanvasShapeGeometry, 'name' | 'sizing' | 'constraints' | 'sizeLimits' | 'gridCell'> {
	if (value.name !== undefined && (typeof value.name !== 'string' || value.name.length > 1024)) { throw new TypeError(localize('sessions.design.invalidLayerName', 'Invalid layer name')); }
	const sizing = value.sizing;
	if (sizing !== undefined && (!isRecord(sizing) || !['fixed', 'fill'].includes(sizing.width as string) || !['fixed', 'fill'].includes(sizing.height as string) || Object.keys(sizing).some(key => !['width', 'height'].includes(key)))) {
		throw new TypeError(localize('sessions.design.invalidSizing', 'Invalid layer sizing'));
	}
	const constraints = value.constraints;
	const modes = value.kind === 'group' ? ['start', 'center', 'end'] : ['start', 'center', 'end', 'stretch', 'scale'];
	if (constraints !== undefined && (!isRecord(constraints) || !modes.includes(constraints.horizontal as string) || !modes.includes(constraints.vertical as string) || Object.keys(constraints).some(key => !['horizontal', 'vertical'].includes(key)))) {
		throw new TypeError(localize('sessions.design.invalidConstraints', 'Invalid layer constraints'));
	}
	if (value.kind === 'group' && isRecord(sizing) && (sizing.width === 'fill' || sizing.height === 'fill')) {
		throw new TypeError(localize('sessions.design.invalidSizing', 'Invalid layer sizing'));
	}
	const limits = value.sizeLimits;
	if (limits !== undefined && (value.kind === 'group' || !isRecord(limits)
		|| Object.entries(limits).some(([key, limit]) => !['minWidth', 'maxWidth', 'minHeight', 'maxHeight'].includes(key) || !isFiniteNumber(limit) || limit < (key.startsWith('min') ? 0 : 0.001))
		|| (isFiniteNumber(limits.minWidth) && isFiniteNumber(limits.maxWidth) && limits.minWidth > limits.maxWidth)
		|| (isFiniteNumber(limits.minHeight) && isFiniteNumber(limits.maxHeight) && limits.minHeight > limits.maxHeight))) {
		throw new TypeError(localize('sessions.design.invalidSizeLimits', 'Invalid minimum or maximum dimensions'));
	}
	const cell = value.gridCell;
	if (cell !== undefined && (!isRecord(cell) || Object.entries(cell).some(([key, entry]) => ['horizontal', 'vertical'].includes(key)
		? !['start', 'center', 'end'].includes(entry as string)
		: !['column', 'row', 'columnSpan', 'rowSpan'].includes(key) || !Number.isInteger(entry) || (entry as number) < 1 || (entry as number) > 1000))) {
		throw new TypeError(localize('sessions.design.invalidGridCell', 'Invalid grid cell'));
	}
	return { ...(value.name === undefined ? {} : { name: value.name as string }), ...(sizing === undefined ? {} : { sizing: sizing as CanvasShapeGeometry['sizing'] }), ...(constraints === undefined ? {} : { constraints: constraints as CanvasShapeGeometry['constraints'] }), ...(limits === undefined ? {} : { sizeLimits: limits as CanvasShapeGeometry['sizeLimits'] }), ...(cell === undefined ? {} : { gridCell: cell as CanvasShapeGeometry['gridCell'] }) };
}

function parseAutoLayout(value: unknown): CanvasAutoLayout {
	const padding = isRecord(value) && isRecord(value.padding) ? value.padding : undefined;
	if (!isRecord(value) || !['horizontal', 'vertical', 'grid'].includes(value.direction as string) || !isFiniteNumber(value.gap) || value.gap < 0
		|| (value.crossGap !== undefined && (!isFiniteNumber(value.crossGap) || value.crossGap < 0))
		|| (value.wrap !== undefined && typeof value.wrap !== 'boolean')
		|| (value.direction === 'grid' && (!isRecord(value.grid) || value.wrap === true))
		|| !['start', 'center', 'end'].includes(value.align as string) || !['start', 'center', 'end', 'space-between'].includes(value.justify as string)
		|| !['fixed', 'hug'].includes(value.width as string) || !['fixed', 'hug'].includes(value.height as string)
		|| !padding || ['top', 'right', 'bottom', 'left'].some(key => !isFiniteNumber(padding[key]) || padding[key] < 0)
		|| Object.keys(padding).some(key => !['top', 'right', 'bottom', 'left'].includes(key))
		|| Object.keys(value).some(key => !['direction', 'gap', 'crossGap', 'wrap', 'grid', 'padding', 'align', 'justify', 'width', 'height'].includes(key))) {
		throw new TypeError(localize('sessions.design.invalidAutoLayout', 'Invalid auto layout'));
	}
	if (value.grid !== undefined) {
		const grid = value.grid;
		const tracksValid = (tracks: unknown): boolean => Array.isArray(tracks) && tracks.length > 0 && tracks.length <= 1000 && tracks.every(track => isRecord(track)
			&& (track.sizing === 'hug' ? Object.keys(track).length === 1 : ['fixed', 'fill'].includes(track.sizing as string) && isPositiveNumber(track.value) && Object.keys(track).every(key => ['sizing', 'value'].includes(key))));
		if (!isRecord(grid) || !tracksValid(grid.columns) || !tracksValid(grid.rows) || typeof grid.autoRows !== 'boolean' || !['auto', 'manual'].includes(grid.positioning as string)
			|| Object.keys(grid).some(key => !['columns', 'rows', 'autoRows', 'positioning'].includes(key))) {
			throw new TypeError(localize('sessions.design.invalidGrid', 'Invalid grid layout'));
		}
	}
	return value as unknown as CanvasAutoLayout;
}

function parseSceneChart(value: unknown): CanvasSceneChart {
	const id = (item: unknown): item is string => typeof item === 'string' && isUUID(item);
	const column = (item: unknown): item is { bar: string; label: string; } => isRecord(item) && Object.keys(item).length === 2 && id(item.bar) && id(item.label);
	if (isRecord(value) && id(value.link) && id(value.headline)) {
		const { kind, link, headline } = value;
		if (kind === 'dots' && Object.keys(value).length === 4 && Array.isArray(value.markers) && value.markers.length > 0 && value.markers.every(id)) {
			return { kind, link, headline, markers: value.markers };
		}
		if (kind === 'columns' && Object.keys(value).length === 7 && Array.isArray(value.columns) && value.columns.every(column)
			&& typeof value.primary === 'number' && Number.isInteger(value.primary) && value.primary >= 0 && value.primary < value.columns.length
			&& isPositiveNumber(value.height) && isPositiveNumber(value.maximum)) {
			return { kind, link, headline, columns: value.columns, primary: value.primary, height: value.height, maximum: value.maximum };
		}
	}
	throw new TypeError(localize('sessions.motion.invalidChart', 'Invalid scene chart.'));
}

function isSceneAnchor(value: unknown): value is CanvasSceneAnchor {
	return isRecord(value) && typeof value.id === 'string' && isUUID(value.id) && isFiniteNumber(value.x) && isFiniteNumber(value.y)
		&& isFiniteNumber(value.at) && value.at >= 0 && value.at <= 1 && isPositiveNumber(value.scale)
		&& (value.bleed === undefined || typeof value.bleed === 'boolean')
		&& Object.keys(value).every(key => ['id', 'x', 'y', 'at', 'scale', 'bleed'].includes(key));
}

function parseSceneTiming(value: unknown): CanvasSceneTiming {
	if (!isRecord(value) || !isPositiveNumber(value.duration) || !Number.isInteger(value.duration)
		|| value.duration < minSceneDuration || value.duration > maxSceneDuration
		|| value.sourceStart !== undefined && (!isFiniteNumber(value.sourceStart) || value.sourceStart < 0)
		|| value.sourceDuration !== undefined && !isPositiveNumber(value.sourceDuration)
		|| (value.sourceStart ?? 0) + (value.sourceDuration ?? value.duration) > maxSceneDuration + 1e-6
		|| value.caption !== undefined && typeof value.caption !== 'string'
		|| value.ratio !== undefined && value.ratio !== '16:9' && value.ratio !== '9:16' && value.ratio !== '1:1' && value.ratio !== '4:5'
		|| value.portrait !== undefined && (!Array.isArray(value.portrait) || !value.portrait.every(isSceneAnchor))
		|| Object.keys(value).some(key => !['duration', 'sourceStart', 'sourceDuration', 'caption', 'ratio', 'chart', 'portrait'].includes(key))) {
		throw new TypeError(localize('sessions.motion.invalidScene', 'Invalid scene timing or caption.'));
	}
	return {
		duration: value.duration,
		...(value.sourceStart !== undefined && { sourceStart: value.sourceStart }),
		...(value.sourceDuration !== undefined && { sourceDuration: value.sourceDuration }),
		...(value.caption !== undefined && { caption: value.caption }),
		...(value.ratio !== undefined && { ratio: value.ratio }),
		...(value.chart !== undefined && { chart: parseSceneChart(value.chart) }),
		...(value.portrait !== undefined && { portrait: value.portrait }),
	};
}

function parseMotionCue(value: unknown): CanvasMotionCue {
	if (!isRecord(value) || !isFiniteNumber(value.step) || !Number.isSafeInteger(value.step) || value.step < 0
		|| !isFiniteNumber(value.index) || !Number.isSafeInteger(value.index) || value.index < 0
		|| typeof value.after !== 'boolean' || !isFiniteNumber(value.delay) || value.delay < 0
		|| (value.exit !== undefined && typeof value.exit !== 'boolean')
		|| (value.effect !== undefined && !canvasMotionEffects.some(effect => effect === value.effect))
		|| (value.easing !== undefined && !canvasMotionEasings.some(easing => easing === value.easing))
		|| (value.scroll !== undefined && (!isFiniteNumber(value.scroll) || value.scroll < 0 || value.scroll > 100))
		|| Object.keys(value).some(key => !['step', 'index', 'after', 'delay', 'easing', 'effect', 'exit', 'scroll'].includes(key))) {
		throw new TypeError(localize('sessions.design.invalidMotion', 'Invalid design motion'));
	}
	return {
		step: value.step, index: value.index, after: value.after, delay: value.delay,
		...(value.exit !== undefined && { exit: value.exit }),
		...(value.scroll !== undefined && { scroll: value.scroll }),
		...(value.effect !== undefined && { effect: value.effect as CanvasMotionCue['effect'] }),
		...(value.easing !== undefined && { easing: value.easing as CanvasMotionCue['easing'] }),
	};
}

function parseMotion(value: unknown): CanvasMotion {
	if (!isRecord(value) || !isPositiveNumber(value.duration) || typeof value.loop !== 'boolean' || !Array.isArray(value.keyframes) || value.keyframes.length < 2
		|| Object.keys(value).some(key => !['duration', 'loop', 'keyframes', 'cue', 'out'].includes(key))) {
		throw new TypeError(localize('sessions.design.invalidMotion', 'Invalid design motion'));
	}
	const keyframes = value.keyframes.map((frame: unknown): CanvasKeyframe => {
		if (!isRecord(frame) || !isFiniteNumber(frame.offset) || frame.offset < 0 || frame.offset > 1
			|| !isFiniteNumber(frame.x) || !isFiniteNumber(frame.y) || !isFiniteNumber(frame.rotation)
			|| !isFiniteNumber(frame.opacity) || frame.opacity < 0 || frame.opacity > 1
			|| Object.keys(frame).some(key => !['offset', 'x', 'y', 'rotation', 'opacity'].includes(key))) {
			throw new TypeError(localize('sessions.design.invalidKeyframe', 'Invalid design keyframe'));
		}
		return { offset: frame.offset, x: frame.x, y: frame.y, rotation: frame.rotation, opacity: frame.opacity };
	});
	if (keyframes[0].offset !== 0 || keyframes.at(-1)!.offset !== 1 || keyframes.some((frame, index) => index > 0 && frame.offset <= keyframes[index - 1].offset)) {
		throw new TypeError(localize('sessions.design.invalidDesignKeyframesMustBeOrderedFromZeroToOne', 'Design keyframes must be ordered from zero to one'));
	}
	const cue = value.cue === undefined ? undefined : parseMotionCue(value.cue);
	const motion = { duration: value.duration, loop: value.loop, keyframes, ...(cue && { cue }) };
	if (value.out === undefined) return motion;
	if (!cue || (cue.exit && (!isCanvasTransitionEffect(cue.effect) || !cue.step)) || motion.loop || !isRecord(value.out) || !isPositiveNumber(value.out.duration)) {
		throw new TypeError(localize('sessions.design.invalidMotion', 'Invalid design motion'));
	}
	const { duration, ...rest } = value.out;
	const out = parseMotionCue(rest);
	if (!out.exit || !isCanvasTransitionEffect(out.effect) || !out.step || (!cue.exit && out.step <= cue.step) || out.scroll !== undefined) {
		throw new TypeError(localize('sessions.design.invalidMotion', 'Invalid design motion'));
	}
	return { ...motion, out: { ...out, effect: out.effect, exit: true, duration } };
}

export function serializeCanvasDocument(document: CanvasDocument): string {
	return canvasRuntime().encodeCanvas(canvasInput(document));
}

function parseComponent(value: unknown): CanvasComponent {
	const name = (text: unknown): text is string => typeof text === 'string' && text.trim().length > 0 && text.length <= 256;
	if (isRecord(value)) {
		if (value.kind === 'set' && Array.isArray(value.properties) && value.properties.length > 0 && value.properties.length <= 32 && value.properties.every(name) && new Set(value.properties).size === value.properties.length && Object.keys(value).every(key => ['kind', 'properties'].includes(key))) { return { kind: 'set', properties: value.properties as string[] }; }
		if (value.kind === 'main' && Object.keys(value).every(key => ['kind', 'variant'].includes(key)) && (value.variant === undefined || (isRecord(value.variant) && Object.entries(value.variant).every(([key, value]) => name(key) && name(value))))) { return value as unknown as CanvasComponent; }
	}
	throw new TypeError(localize('sessions.design.invalidComponent', 'Invalid component or instance'));
}

/** References may be missing after a main is deleted, but must never point to ordinary layers or form cycles. */
function validateCanvasComponents(shapes: readonly CanvasShape[]): void {
	let objects: Map<string, CanvasShape> | undefined;
	const fail = (): never => { throw new TypeError(localize('sessions.design.invalidComponent', 'Invalid component or instance')); };
	const visit = (shape: CanvasShape, insideInstance: boolean, parentSet?: Extract<CanvasShape, { kind: 'frame'; }>): void => {
		if (shape.sourceId && !insideInstance) { fail(); }
		if (shape.overrides && !insideInstance && !(shape.kind === 'frame' && shape.instance)) { fail(); }
		if (shape.kind !== 'frame' && shape.kind !== 'group') { return; }
		if (shape.kind === 'frame' && shape.component && insideInstance) { fail(); }
		if (shape.kind === 'frame' && shape.component?.kind === 'main' && shape.component.variant && !parentSet) { fail(); }
		if (shape.kind === 'frame' && shape.component?.kind === 'set') {
			const properties = shape.component.properties;
			const combinations = new Set<string>();
			for (const child of shape.children) {
				if (child.kind !== 'frame' || child.component?.kind !== 'main') { fail(); }
				const variant = (child as Extract<CanvasShape, { kind: 'frame'; }>).component;
				const values = variant?.kind === 'main' ? variant.variant : undefined;
				if (!values || Object.keys(values).length !== properties.length || properties.some(property => !Object.hasOwn(values, property))) { fail(); }
				const key = JSON.stringify(properties.map(property => values![property]));
				if (combinations.has(key)) { fail(); }
				combinations.add(key);
			}
		}
		if (shape.kind === 'frame' && shape.instance) {
			objects ??= new Map(flattenCanvasShapes(shapes).map(shape => [shape.id, shape]));
			const source = objects.get(shape.instance.componentId);
			if (source && (source.kind !== 'frame' || source.component?.kind !== 'main')) { fail(); }
		}
		for (const child of shape.children) { visit(child, insideInstance || (shape.kind === 'frame' && !!shape.instance), shape.kind === 'frame' && shape.component?.kind === 'set' ? shape : undefined); }
	};
	shapes.forEach(shape => visit(shape, false));
	if (!objects) return;
	const visiting = new Set<string>(); const visited = new Set<string>();
	const check = (shape: CanvasShape): void => {
		if (visited.has(shape.id)) { return; }
		if (visiting.has(shape.id)) { fail(); }
		visiting.add(shape.id);
		if (shape.kind === 'frame' && shape.instance) { const source = objects!.get(shape.instance.componentId); if (source) { check(source); } }
		if (shape.kind === 'frame' || shape.kind === 'group') { shape.children.forEach(check); }
		visiting.delete(shape.id); visited.add(shape.id);
	};
	shapes.forEach(check);
}
