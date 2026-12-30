import { isUUID } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { ArtifactCanvasEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import type { CanvasKind } from '../canvasKinds.js';
import { defaultCanvasTransitionDuration, documentFromShapes, parseCanvasDocument, retimeScene, translateCanvasMotion, type CanvasAsset, type CanvasAutoLayout, type CanvasDocument, type CanvasMotion, type CanvasSceneTiming, type CanvasShape } from '../model/canvasDocument.js';
import { resolveSceneCharts } from '../model/canvasSceneChart.js';
import { canvasPropertyTypes, resolveCanvasResources, supportsCanvasProperty, type CanvasResources } from '../model/canvasResources.js';

interface EditableShape {
	bindings?: Record<string, string>;
	styleBindings?: Record<string, string>;
	variableModes?: Record<string, string>;
	assetId?: string;
	assetVersionId?: string;
	crop?: { x: number; y: number; width: number; height: number; };
	readonly id: string;
	readonly kind: CanvasShape['kind'];
	readonly autoLayout?: CanvasAutoLayout;
	children?: string[];
	name?: string;
	scene?: CanvasSceneTiming;
	motion?: CanvasMotion;
	x: number;
	y: number;
	width: number;
	height: number;
	rotation: number;
	fill: string;
	text?: string;
	fontSize?: number;
	clip?: boolean;
}

interface EditableComposition { readonly roots: string[]; readonly objects: Record<string, EditableShape>; }

export function canvasEdits(kind: CanvasKind, serialized: string, edits: readonly ArtifactCanvasEdit[], images?: ReadonlyMap<string, CanvasAsset>): CanvasDocument {
	// Start from the native codec's own snapshot. Only object records and their ownership lists can change.
	const manifest = JSON.parse(serialized) as { assets: Record<string, CanvasAsset>; artifactOrder: string[]; artifacts: Record<string, EditableComposition>; };
	const { roots, objects } = manifest.artifacts[manifest.artifactOrder[0]];
	const systems = edits.some(edit => edit.type === 'bindDesign') ? parseCanvasDocument(serialized).resources : undefined;
	const changedText = new Set<string>();
	const find = (id: string) => {
		if (!Object.hasOwn(objects, id)) throw invalidObject();
		return objects[id];
	};
	const remove = (id: string) => {
		const shape = find(id);
		for (const child of shape.children ?? []) remove(child);
		delete objects[id];
	};
	for (const edit of edits) {
		switch (edit.type) {
			case 'add': {
				if (!isUUID(edit.id) || Object.hasOwn(objects, edit.id)) throw invalidObject();
				const children = edit.parent == null ? roots : find(edit.parent).children;
				if (!children) throw invalidObject();
				const { shape } = edit;
				if (shape.kind === 'libraryImage') {
					const image = images?.get(shape.asset);
					if (!image || kind === 'slides' && (!edit.parent || find(edit.parent).kind !== 'frame')) throw invalidObject();
					const version = image.versions[0];
					const existing = manifest.assets[image.id];
					if (existing && !existing.versions.some(v => v.id === version.id && v.sha256 === version.sha256)) throw invalidObject();
					manifest.assets[image.id] ??= image;
					objects[edit.id] = {
						id: edit.id, kind: 'image', ...shape.bounds, rotation: 0, fill: '#ffffff',
						assetId: image.id, assetVersionId: version.id, crop: { x: 0, y: 0, width: 1, height: 1 },
					};
					children.push(edit.id);
					break;
				}
				objects[edit.id] = {
					id: edit.id, kind: shape.kind, ...shape.bounds, rotation: 0, fill: shape.fill,
					...(shape.kind === 'text' && { text: shape.text, fontSize: shape.font }),
					...(shape.kind === 'frame' && { children: [], clip: shape.clip }),
				};
				children.push(edit.id);
				break;
			}
			case 'bindDesign': {
				if (kind !== 'design' && kind !== 'slides') throw invalidObject();
				bindDesign(find(edit.id), edit, systems);
				break;
			}
			case 'update': {
				const shape = find(edit.id);
				const { fields } = edit;
				if (shape.kind !== 'text' && (fields.text != null || fields.font != null)) throw invalidObject();
				const previous = { x: shape.x, y: shape.y, rotation: shape.rotation };
				for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) {
					if (fields[key] != null && fields[key] !== shape[key]) {
						shape[key] = fields[key];
						if (key === 'width' || key === 'height') delete shape.bindings?.[key];
					}
				}
				if (shape.motion) shape.motion = translateCanvasMotion(shape.motion, previous, shape);
				if (fields.fill != null && shape.fill !== fields.fill) {
					shape.fill = fields.fill;
					delete shape.bindings?.fill;
					delete shape.styleBindings?.fill;
				}
				if (fields.text != null) {
					if (fields.text !== shape.text) {
						changedText.add(shape.id);
						delete shape.bindings?.text;
					}
					shape.text = fields.text;
				}
				if (fields.font != null && fields.font !== shape.fontSize) {
					shape.fontSize = fields.font;
					delete shape.bindings?.fontSize;
					delete shape.styleBindings?.text;
				}
				break;
			}
			case 'remove': {
				const owner = roots.includes(edit.id) ? roots : Object.values(objects).find(shape => shape.children?.includes(edit.id))?.children;
				if (!owner) throw invalidObject();
				owner.splice(owner.indexOf(edit.id), 1);
				remove(edit.id);
				break;
			}
			case 'motion': {
				const shape = find(edit.id);
				const duration = edit.duration ?? shape.motion?.duration;
				const loop = edit.repeat ?? shape.motion?.loop;
				const keyframes = edit.keyframes ?? shape.motion?.keyframes;
				if (duration === undefined || loop === undefined || keyframes === undefined) {
					throw new Error(localize('sessions.artifacts.incompleteToolMotion', 'New motion needs a duration, repeat setting and keyframes.'));
				}
				shape.motion = { ...shape.motion, duration, loop, keyframes };
				break;
			}
			case 'slideExit': {
				const shape = find(edit.id);
				const motion = kind === 'slides' ? shape.motion : undefined;
				let out = motion?.out;
				if (edit.action === 'add') {
					if (!motion?.cue || motion.cue.exit || motion.loop || out || !edit.effect) {
						throw new Error(localize('sessions.artifacts.slideExitAdd', 'Choose an exit effect and a slide object with an entrance and no separate exit.'));
					}
					out = {
						effect: edit.effect, exit: true, step: motion.cue.step + 1, index: 0, after: false,
						duration: defaultCanvasTransitionDuration, delay: 0,
					};
				} else if (!motion?.cue || !out) {
					throw new Error(localize('sessions.artifacts.slideExitRequired', 'Choose a slide object that already has a separate exit animation.'));
				}
				if (edit.action === 'remove') {
					if ([edit.effect, edit.duration, edit.delay, edit.easing, edit.step, edit.after].some(value => value != null)) {
						throw new Error(localize('sessions.artifacts.slideExitRemoveFields', 'To remove a separate exit, omit the effect and timing settings.'));
					}
					shape.motion = { ...motion, out: undefined };
					break;
				}
				if (edit.step != null && edit.step !== out.step && edit.step <= motion.cue.step) {
					throw new Error(localize('sessions.artifacts.slideExitStep', 'The exit must start after the primary animation.'));
				}
				shape.motion = {
					...motion,
					out: {
						...out, effect: edit.effect ?? out.effect, duration: edit.duration ?? out.duration, delay: edit.delay ?? out.delay,
						easing: edit.easing === 'default' ? undefined : edit.easing ?? out.easing,
						step: edit.step ?? out.step, after: edit.after ?? out.after,
					},
				};
				break;
			}
			case 'clearMotion':
				delete find(edit.id).motion;
				break;
			case 'scene': {
				const frame = find(edit.id);
				if (kind !== 'motion' || frame.kind !== 'frame' || !roots.includes(edit.id)) {
					throw new Error(localize('sessions.motion.sceneFrameRequired', 'A scene needs a top-level frame in a Motion document.'));
				}
				const duration = edit.duration ?? frame.scene?.duration;
				if (duration === undefined) throw new Error(localize('sessions.motion.missingDuration', 'A new scene needs a duration in milliseconds.'));
				const timing = retimeScene(frame.scene ?? { duration }, duration);
				frame.scene = edit.caption == null ? timing : { ...timing, caption: edit.caption || undefined };
				if (edit.name != null) frame.name = edit.name;
				if (edit.position != null) {
					const scenes = roots.filter(id => find(id).scene);
					if (!Number.isInteger(edit.position) || edit.position < 1 || edit.position > scenes.length) throw invalidObject();
					scenes.splice(scenes.indexOf(edit.id), 1);
					scenes.splice(edit.position - 1, 0, edit.id);
					let index = 0;
					for (const [slot, id] of roots.entries()) {
						if (find(id).scene) roots[slot] = scenes[index++];
					}
				}
				break;
			}
		}
	}
	const next = parseCanvasDocument(JSON.stringify(manifest));
	const shapes = kind === 'motion' && changedText.size ? resolveSceneCharts(next.shapes, shape => changedText.has(shape.id))
		: systems ? resolveCanvasResources(next.shapes, next.resources) : next.shapes;
	return shapes === next.shapes ? next : documentFromShapes(shapes, next, next.assets);
}

function bindDesign(shape: EditableShape, edit: Extract<ArtifactCanvasEdit, { type: 'bindDesign'; }>, resources?: CanvasResources): void {
	const library = resources?.libraries.find(library => library.enabled && library.id === edit.system);
	const system = library?.document.resources;
	const invalid = () => new Error(localize('sessions.design.invalidBinding', 'Choose an enabled design system and its exact token, style or theme name.'));
	if (!system || edit.color == null && edit.style == null && edit.effect == null && edit.mode == null && edit.measurement == null) throw invalid();
	if (edit.color != null) {
		const colors = system.variables.filter(item => item.type === 'color' && item.name === edit.color);
		if (colors.length !== 1 || shape.kind === 'image') throw invalid();
		shape.bindings = { ...shape.bindings, fill: colors[0].id };
		delete shape.styleBindings?.fill;
	}
	if (edit.style != null) {
		const styles = system.styles.filter(item => item.kind === 'text' && item.name === edit.style);
		if (styles.length !== 1 || shape.kind !== 'text') throw invalid();
		shape.styleBindings = { ...shape.styleBindings, text: styles[0].id };
		for (const property of Object.keys(styles[0].values)) delete shape.bindings?.[property];
	}
	if (edit.mode != null) {
		const modes = system.collections.flatMap(collection => collection.modes.filter(mode => mode.name === edit.mode)
			.map(mode => [collection.id, mode.id]));
		if (!modes.length) throw invalid();
		shape.variableModes = { ...shape.variableModes, ...Object.fromEntries(modes) };
	}
	if (edit.effect != null) {
		const styles = system.styles.filter(item => item.kind === 'effect' && item.name === edit.effect);
		if (styles.length !== 1) throw invalid();
		shape.styleBindings = { ...shape.styleBindings, effect: styles[0].id };
	}
	if (edit.measurement != null) {
		const { property, token } = edit.measurement;
		const matches = system.variables.filter(item => item.type === 'number' && item.name === token);
		if (matches.length !== 1 || !Object.hasOwn(canvasPropertyTypes, property) || canvasPropertyTypes[property] !== 'number') throw invalid();
		if (!supportsCanvasProperty(shape, property)) {
			throw new Error(localize('sessions.design.invalidMeasurement', 'This layer does not support {0}. Spacing requires an auto layout frame, font measurements require text, and stroke width requires a path.', property));
		}
		shape.bindings = { ...shape.bindings, [property]: matches[0].id };
	}
}

function invalidObject(): Error {
	return new Error(localize('sessions.artifacts.invalidToolCanvasObject', 'Use an existing object ID, or a new UUID and a valid parent when adding an object.'));
}
