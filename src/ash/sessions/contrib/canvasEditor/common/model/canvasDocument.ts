import { validateCanvasComponents } from './componentGraph.js';
import { NativeLeaf } from './canvasNativeBoard.js';
import { snapshots, snapshotCanvasValue } from './canvasSnapshot.js';
import { bufferedPath, CanvasPathReader, isBufferedContour } from './canvasPathBuffer.js';
import { canvasInput, canvasRuntime } from '../engine/canvasRuntime.js';
import { isFiniteNumber } from '../../../../../base/common/numbers.js';
import { structuralEquals } from '../../../../../base/common/equals.js';
import { isCanvasColor, type CanvasBlendMode, type CanvasPaint } from './canvasPaint.js';
import { isCanvasOption, isCanvasPoint, isCanvasVertex, type CanvasVertex, CanvasFrameSet, flattenCanvasShapes, mapCanvasShapes } from './canvasShapes.js';
import { resolveCanvasConnectors, type CanvasConnector, type CanvasRouteChanges } from './canvasConnectors.js';
import type { CanvasEffects } from './canvasEffects.js';
import { parseCanvasVectorNetwork, canvasNetworkStrokeContours, type CanvasVectorNetwork } from './canvasVectorNetwork.js';
import { isCanvasVector, type CanvasBooleanOperation, type CanvasPathContour } from './canvasVector.js';
import { canvasTextKeys, parseCanvasTextProperties, type CanvasTextProperties } from './canvasText.js';
import { CanvasWorkspaceId } from '../canvasKinds.js';
import { isArtifactName } from '../../../artifact/common/artifactWorkspace.js';
import { localize } from '../../../../../nls.js';
import { isRecord } from '../../../../../base/common/types.js';
import { generateUuid, isUUID } from '../../../../../base/common/uuid.js';
import { canvasPropertyTypes, canvasStyleFields, parseCanvasResources, getCanvasLibraryShapes, getCanvasResourceCatalog, type CanvasBindableProperty, type CanvasBindings, type CanvasResources, type CanvasStyleKind, type CanvasLayoutGuide } from './canvasResources.js';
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
export function canvasFieldDifferences(shape: CanvasShape, previous: CanvasShape): readonly CanvasOverride[] {
	const fields: CanvasOverride[] = canvasOverrideFields.filter(field => !['bindings', 'styleBindings', 'variableModes'].includes(field));
	for (const group of ['bindings', 'styleBindings', 'variableModes'] as const) { for (const key of new Set([...Object.keys(shape[group] ?? {}), ...Object.keys(previous[group] ?? {})])) { fields.push(`${group}:${key}` as CanvasOverride); } }
	return fields.filter(field => !structuralEquals(getCanvasOverrideValue(shape, field), getCanvasOverrideValue(previous, field)));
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

// Only a validated, immutable snapshot can skip a second layout and routing pass.
const fixedDocuments = new WeakSet<CanvasDocument>();
export function hasFixedCanvasLayout(document: CanvasDocument): boolean { return fixedDocuments.has(document); }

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

function readAssets(table: Record<string, unknown>, images: readonly [string, string][]): CanvasAsset[] {
	if (!images.length && !Object.keys(table).length) return [];
	const result = canvasRuntime().canvasAssets(JSON.stringify({ assets: table, images }));
	if (result === 'asset') throw new TypeError(localize('sessions.design.invalidAsset', 'Invalid design asset'));
	if (result === 'version') throw new TypeError(localize('sessions.design.invalidAssetVersion', 'Invalid design asset version'));
	if (result === 'reference') throw new TypeError(localize('sessions.design.invalidMissingDesignAssetVersion', 'Missing design asset version'));
	// Retain canonical property order for the synchronous snapshot writer.
	return (Object.values(table) as CanvasAsset[]).map(({ id, name, versions }) => ({
		id, name, versions: versions.map(({ id, sha256, path, mediaType, width, height, video }) => ({
			id, sha256, path, mediaType, width, height, ...(video && { video: { sha256: video.sha256, path: video.path, mediaType: video.mediaType } }),
		})),
	}));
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
	const { artifacts, assets: assetTable, resources: rawResources, ...documentHeader } = value;
	if (!isRecord(artifacts) || !isRecord(assetTable) || !Array.isArray(value.artifactOrder) || typeof value.artifactOrder[0] !== 'string'
		|| typeof value.documentId !== 'string' || value.title !== undefined && !isArtifactName(value.title)) {
		throw new TypeError(localize('sessions.design.invalidDocument', 'Invalid design document'));
	}
	const artifactId = value.artifactOrder[0];
	const artifact = artifacts[artifactId];
	if (Object.keys(artifacts).length !== 1 || !isRecord(artifact) || !Array.isArray(artifact.roots) || !isRecord(artifact.objects)) {
		throw new TypeError(localize('sessions.design.invalidComposition', 'Invalid design composition'));
	}
	const { objects, roots, commentPins: threads, ...composition } = artifact;
	const mode = canvasRuntime().documentMode(JSON.stringify({ document: documentHeader, artifact: composition }));
	if (mode === 'document') throw new TypeError(localize('sessions.design.invalidDocument', 'Invalid design document'));
	if (mode === 'composition') throw new TypeError(localize('sessions.design.invalidComposition', 'Invalid design composition'));
	if (mode === 'mode') throw new TypeError(localize('sessions.artifacts.invalidMode', 'Invalid Artifacts document mode.'));
	let commentPins: CanvasCommentPin[] | undefined;
	if (threads !== undefined) {
		const unique = new Set<string>();
		if (!Array.isArray(threads)) throw new TypeError(localize('sessions.design.invalidComposition', 'Invalid design composition'));
		commentPins = threads.map((item: unknown) => {
			if (!isRecord(item) || typeof item.id !== 'string' || !isUUID(item.id) || unique.has(item.id) || !isCommentThread(item.thread)) {
				throw new TypeError(localize('sessions.design.invalidComposition', 'Invalid design composition'));
			}
			unique.add(item.id);
			return { id: item.id, point: parsePoint(item.point), thread: item.thread };
		});
	}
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
	const shapes = roots.map(readObject);
	const { coverFrameId } = artifact;
	if (coverFrameId !== undefined && (mode !== CanvasWorkspaceId.Slides || typeof coverFrameId !== 'string' || !shapes.some(shape => shape.kind === 'frame' && shape.id === coverFrameId))) {
		throw new TypeError(localize('sessions.design.invalidObjectReference', 'Invalid design object reference'));
	}
	if (ids.size !== (rows?.length ?? Object.keys(objects).length)) { throw new TypeError(localize('sessions.design.invalidUnownedDesignObject', 'Unowned design object')); }
	const images: [string, string][] = [];
	const sourcePages = new Set<number>();
	let interactions = false, components = false, connectors = false;
	let fixed = !value.resources;
	for (const shape of flattenCanvasShapes(shapes)) {
		if (shape.sourceId || shape.overrides || shape.kind === 'frame' && (shape.component || shape.instance)) components = true;
		if (shape.kind === 'path' && shape.connector) connectors = true;
		if (fixed && (shape.sizeLimits || shape.width < 0.001 || shape.height < 0.001 || shape.scrollPosition === 'fixed'
			|| shape.kind === 'frame' && (shape.autoLayout || shape.instance)
			|| shape.kind === 'text' && shape.textAutoResize && shape.textAutoResize !== 'none')) fixed = false;
		if (shape.flowStart || shape.interactions) interactions = true;
		if (shape.kind === 'frame' && shape.sourcePage !== undefined) {
			if (mode !== CanvasWorkspaceId.Slides || !shapes.includes(shape) || sourcePages.has(shape.sourcePage)) {
				throw new TypeError(localize('sessions.design.invalidFrame', 'Invalid design frame'));
			}
			sourcePages.add(shape.sourcePage);
		}
		if (shape.kind === 'image') images.push([shape.assetId, shape.assetVersionId]);
	}
	const assets = readAssets(assetTable, images);
	const resources = rawResources === undefined ? undefined : parseCanvasResources(rawResources, value => {
		if (!allowLibraries) { throw new TypeError(localize('sessions.design.invalidResources', 'Invalid design resource, binding, or circular variable alias.')); }
		return readDocument(value, false);
	}, shapes);
	if (interactions) validateCanvasInteractions(shapes, getCanvasResourceCatalog(resources).variables);
	const libraryShapes = getCanvasLibraryShapes(resources);
	for (const shape of flattenCanvasShapes(libraryShapes)) {
		if (ids.has(shape.id)) throw new TypeError(localize('sessions.design.invalidObjectOwnership', 'Invalid design object ownership'));
		ids.add(shape.id);
	}
	const allShapes = [...shapes, ...libraryShapes];
	if (components || libraryShapes.length) validateCanvasComponents(allShapes);
	const routed = connectors ? resolveCanvasConnectors(shapes) : shapes;
	if (native) native.routed = routed !== shapes;
	const document = snapshotDocument(routed, { documentId: value.documentId, artifactId, mode: mode as CanvasWorkspaceId, ...(coverFrameId ? { coverFrameId } : {}), ...(commentPins?.length ? { commentPins } : {}), ...(value.title === undefined ? {} : { title: value.title }), ...(value.createdAt === undefined ? {} : { createdAt: value.createdAt as number }), ...(artifact.background === undefined ? {} : { background: artifact.background as string }), ...(resources ? { resources } : {}) }, assets);
	if (fixed && !components && !connectors) fixedDocuments.add(document);
	return document;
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
const frameKeys = ['id', 'kind', 'x', 'y', 'width', 'height', 'rotation', 'fill'];
const layoutKeys = ['name', 'sizing', 'constraints', 'sizeLimits', 'gridCell'];
const resourceShapeKeys = ['opacity', 'visible', 'locked', 'fontFamily', 'fontWeight', 'lineHeight', 'letterSpacing', 'effects', 'layoutGuide', 'bindings', 'styleBindings', 'variableModes'];
const layerKeys = [...layoutKeys, ...resourceShapeKeys];
const simpleShapeKeys = new Set([...frameKeys, ...layoutKeys]);
const simplePathKeys = new Set([...frameKeys, ...contourKeys]);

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
	// Simple primitives need only the common geometry and layout projection.
	// Validate layout in Rust before retaining any nested, caller-owned fields.
	if (value.kind === 'rectangle' || value.kind === 'ellipse') {
		const keys = Object.keys(value);
		const { id, x, y, width, height, rotation, fill, kind } = value;
		if (keys.length === frameKeys.length) {
			const shape = Object.freeze({ id, x, y, width, height, rotation, fill, kind });
			snapshots.add(shape);
			return shape;
		}
		if (keys.every(key => simpleShapeKeys.has(key) && value[key] !== undefined)) {
			return snapshotCanvasValue({ id, x, y, width, height, rotation, fill, ...parseLayerProperties(value), kind });
		}
	}
	if (value.kind === 'path' && Object.keys(value).every(key => simplePathKeys.has(key))) {
		const { id, x, y, width, height, rotation, fill } = value;
		const shape = parsePath(value, { id, x, y, width, height, rotation, fill }, reader);
		snapshots.add(shape);
		return Object.freeze(shape);
	}
	if ((value.sourceId !== undefined && (typeof value.sourceId !== 'string' || !isUUID(value.sourceId))) || (value.overrides !== undefined && (!Array.isArray(value.overrides) || new Set(value.overrides).size !== value.overrides.length || value.overrides.some(field => !isCanvasOverride(field))))) { throw new TypeError(localize('sessions.design.invalidComponent', 'Invalid component or instance')); }
	const geometry: CanvasShapeGeometry = { ...(value.fills !== undefined ? { fills: value.fills as readonly CanvasPaint[] } : {}), ...(value.blendMode !== undefined ? { blendMode: value.blendMode as CanvasShapeGeometry['blendMode'] } : {}), id: value.id, x: value.x, y: value.y, width: value.width, height: value.height, rotation: value.rotation, fill: value.fill, ...(value.sourceId === undefined ? {} : { sourceId: value.sourceId as string }), ...(value.overrides === undefined ? {} : { overrides: value.overrides as CanvasOverride[] }), ...(value.motion === undefined ? {} : { motion: value.motion as CanvasMotion }), ...parseLayerProperties(value), ...parseInteractionProperties(value) };
	const keys = [...frameKeys, 'fills', 'blendMode', ...resourceShapeKeys];
	for (const key of [...layoutKeys, 'sourceId', 'overrides', 'interactions', 'flowStart', 'overflowDirection', 'scrollPosition', 'layoutPositioning']) { if (value[key] !== undefined) { keys.push(key); } }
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
			shape = { ...geometry, kind: 'frame', clip: value.clip, ...(value.sourcePage === undefined ? {} : { sourcePage: value.sourcePage }), ...(value.scene === undefined ? {} : { scene: value.scene as CanvasSceneTiming }), ...(value.speakerNotes === undefined ? {} : { speakerNotes: value.speakerNotes }), children: value.children.map(readObject ?? (child => parseShape(child, ids))), ...(value.autoLayout === undefined ? {} : { autoLayout: value.autoLayout as CanvasAutoLayout }), ...(value.component === undefined ? {} : { component: value.component as CanvasComponent }), ...(value.instance === undefined ? {} : { instance: value.instance as { componentId: string; } }) };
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

function parseLayerProperties(value: Record<string, unknown>): Partial<CanvasShapeGeometry> {
	if (value.name !== undefined && (typeof value.name !== 'string' || value.name.length > 1024)) { throw new TypeError(localize('sessions.design.invalidLayerName', 'Invalid layer name')); }
	const { sizing, constraints, sizeLimits: limits, gridCell: cell, autoLayout, scene, motion, component, kind, opacity, visible, locked, fills, blendMode, effects, bindings, styleBindings, variableModes, layoutGuide, fontFamily, fontWeight, letterSpacing, lineHeight } = value;
	const misplacedText = kind !== 'text' && (fontFamily !== undefined || fontWeight !== undefined || letterSpacing !== undefined || lineHeight !== undefined);
	if (sizing !== undefined || constraints !== undefined || limits !== undefined || cell !== undefined || autoLayout !== undefined
		|| scene !== undefined || motion !== undefined || component !== undefined || opacity !== undefined || visible !== undefined || locked !== undefined
		|| fills !== undefined || blendMode !== undefined || effects !== undefined || misplacedText
		|| bindings !== undefined || styleBindings !== undefined || variableModes !== undefined || layoutGuide !== undefined) {
		const input = JSON.stringify({
			kind, sizing, constraints, sizeLimits: limits, gridCell: cell, autoLayout, scene, motion, component, opacity, visible, locked, fills, blendMode, effects, bindings, styleBindings, variableModes, layoutGuide,
			...(misplacedText && { fontFamily, fontWeight, lineHeight, letterSpacing }),
		});
		// Repeated instances and grid siblings often share exactly the same layout.
		if (!checkedProperties.has(input)) {
			const error = canvasRuntime().invalidLayerProperty(input);
			if (error) throw new TypeError(layerError(error));
			if (!scene && !motion && !component && input.length <= 1024) {
				if (checkedProperties.size >= 32) checkedProperties.clear();
				checkedProperties.add(input);
			}
		}
	}
	const properties: Record<string, unknown> = {};
	for (const key of layerKeys) {
		if (value[key] !== undefined) properties[key] = value[key];
	}
	return properties as Partial<CanvasShapeGeometry>;
}

const checkedProperties = new Set<string>();

function layerError(key: string): string {
	switch (key) {
		case 'paint': return localize('sessions.design.invalidPaint', 'Invalid design fill, gradient, or blend mode');
		case 'effects': return localize('sessions.design.invalidEffects', 'Invalid design effect, shadow, or blur.');
		case 'resources': return localize('sessions.design.invalidResources', 'Invalid design resource, binding, or circular variable alias.');
		case 'sizing': return localize('sessions.design.invalidSizing', 'Invalid layer sizing');
		case 'constraints': return localize('sessions.design.invalidConstraints', 'Invalid layer constraints');
		case 'limits': return localize('sessions.design.invalidSizeLimits', 'Invalid minimum or maximum dimensions');
		case 'cell': return localize('sessions.design.invalidGridCell', 'Invalid grid cell');
		case 'layout': return localize('sessions.design.invalidAutoLayout', 'Invalid auto layout');
		case 'grid': return localize('sessions.design.invalidGrid', 'Invalid grid layout');
		case 'chart': return localize('sessions.motion.invalidChart', 'Invalid scene chart.');
		case 'scene': return localize('sessions.motion.invalidScene', 'Invalid scene timing or caption.');
		case 'keyframe': return localize('sessions.design.invalidKeyframe', 'Invalid design keyframe');
		case 'order': return localize('sessions.design.invalidDesignKeyframesMustBeOrderedFromZeroToOne', 'Design keyframes must be ordered from zero to one');
		case 'motion': return localize('sessions.design.invalidMotion', 'Invalid design motion');
		case 'component': return localize('sessions.design.invalidComponent', 'Invalid component or instance');
		default: return localize('sessions.design.invalidShape', 'Invalid design shape');
	}
}

export function serializeCanvasDocument(document: CanvasDocument): string {
	return canvasRuntime().encodeCanvas(canvasInput(document));
}
