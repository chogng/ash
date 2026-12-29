import { isUUID } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { ArtifactCanvasEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import type { CanvasKind } from '../../common/canvasKinds.js';
import { defaultCanvasTransitionDuration, documentFromShapes, parseCanvasDocument, retimeScene, translateCanvasMotion, type CanvasAsset, type CanvasDocument, type CanvasMotion, type CanvasSceneTiming } from '../../common/model/canvasDocument.js';
import { resolveSceneCharts } from '../../common/model/canvasSceneChart.js';

interface EditableShape {
	assetId?: string;
	assetVersionId?: string;
	crop?: { x: number; y: number; width: number; height: number; };
	readonly id: string;
	readonly kind: string;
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
			case 'update': {
				const shape = find(edit.id);
				const { fields } = edit;
				if (shape.kind !== 'text' && (fields.text != null || fields.font != null)) throw invalidObject();
				const previous = { x: shape.x, y: shape.y, rotation: shape.rotation };
				for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) {
					if (fields[key] != null) shape[key] = fields[key];
				}
				if (shape.motion) shape.motion = translateCanvasMotion(shape.motion, previous, shape);
				if (fields.fill != null) shape.fill = fields.fill;
				if (fields.text != null) {
					if (fields.text !== shape.text) changedText.add(shape.id);
					shape.text = fields.text;
				}
				if (fields.font != null) shape.fontSize = fields.font;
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
	const shapes = kind === 'motion' && changedText.size ? resolveSceneCharts(next.shapes, changedText) : next.shapes;
	return shapes === next.shapes ? next : documentFromShapes(shapes, next, next.assets);
}

function invalidObject(): Error {
	return new Error(localize('sessions.artifacts.invalidToolCanvasObject', 'Use an existing object ID, or a new UUID and a valid parent when adding an object.'));
}
