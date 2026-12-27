import { isUUID } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { ArtifactCanvasEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import type { CanvasKind } from '../../common/canvasKinds.js';
import { parseCanvasDocument, type CanvasAsset, type CanvasDocument, type CanvasMotion } from '../../common/model/canvasDocument.js';

interface EditableShape {
	assetId?: string;
	assetVersionId?: string;
	crop?: { x: number; y: number; width: number; height: number; };
	readonly id: string;
	readonly kind: string;
	children?: string[];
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
				for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) {
					if (fields[key] != null) shape[key] = fields[key];
				}
				if (fields.fill != null) shape.fill = fields.fill;
				if (fields.text != null) shape.text = fields.text;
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
				shape.motion = { duration, loop, keyframes };
				break;
			}
			case 'clearMotion':
				delete find(edit.id).motion;
				break;
		}
	}
	return parseCanvasDocument(JSON.stringify(manifest));
}

function invalidObject(): Error {
	return new Error(localize('sessions.artifacts.invalidToolCanvasObject', 'Use an existing object ID, or a new UUID and a valid parent when adding an object.'));
}
