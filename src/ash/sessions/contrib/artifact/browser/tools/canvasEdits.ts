import { isUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { ArtifactCanvasEdit } from '../../../../services/appTools/common/artifactTools.js';
import { parseArtifactCanvasDocument, type ArtifactCanvasDocument, type ArtifactCanvasMotion } from '../../common/model/artifactCanvasDocument.js';

interface EditableShape {
	readonly id: string;
	readonly kind: string;
	children?: string[];
	motion?: ArtifactCanvasMotion;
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

export function canvasEdits(serialized: string, edits: readonly ArtifactCanvasEdit[]): ArtifactCanvasDocument {
	// Start from the native codec's own snapshot. Only object records and their ownership lists can change.
	const manifest = JSON.parse(serialized) as { artifactOrder: string[]; artifacts: Record<string, EditableComposition>; };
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
				if (!isUuid(edit.id) || Object.hasOwn(objects, edit.id)) throw invalidObject();
				const children = edit.parent == null ? roots : find(edit.parent).children;
				if (!children) throw invalidObject();
				const { shape } = edit;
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
	return parseArtifactCanvasDocument(JSON.stringify(manifest));
}

function invalidObject(): Error {
	return new Error(localize('sessions.artifacts.invalidToolCanvasObject', 'Use an existing object ID, or a new UUID and a valid parent when adding an object.'));
}
