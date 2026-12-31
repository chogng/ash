import { localize } from '../../../../../nls.js';
import type { ArtifactCanvasEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import type { CanvasKind } from '../canvasKinds.js';
import { canvasInput, canvasRuntime, type CanvasStore } from '../engine/canvasRuntime.js';
import { documentFromShapes, readCanvasPlan, type CanvasAsset, type CanvasDocument, type CanvasShape } from '../model/canvasDocument.js';
import type { CanvasTextShape } from '../model/canvasText.js';
import { resolveCanvasResources, type CanvasResources } from '../model/canvasResources.js';

/** Project dependent layers into the same revision as the text edit that changed them. */
export type CanvasTextResolver = (shapes: readonly CanvasShape[], didChange: (shape: CanvasTextShape) => boolean) => readonly CanvasShape[];

/** Preflight the complete tool batch without publishing or modifying the working copy. */
export function canvasEdits(kind: CanvasKind, source: string | { writer: CanvasStore; base: string; resources?: CanvasResources; }, edits: readonly ArtifactCanvasEdit[], images?: ReadonlyMap<string, CanvasAsset>, resolveTextChanges?: CanvasTextResolver): CanvasDocument {
	let result: string;
	try {
		const batch = canvasInput(edits), assets = canvasInput(Object.fromEntries(images ?? []));
		result = typeof source === 'string' ? canvasRuntime().planCanvasTools(kind, source, batch, assets)
			: source.writer.planTools(source.base, kind, batch, assets, source.resources && canvasInput(source.resources));
	} catch (error) {
		const failure = error instanceof Error && /^edit\[(\d+)\]\.(\w+)$/.exec(error.message);
		if (!failure) throw error;
		const edit = edits[Number(failure[1])];
		throw new Error(toolError(failure[2], edit), { cause: error });
	}
	// Validate feature payloads with the same reader as a reopen, before any host I/O.
	const next = readCanvasPlan(JSON.parse(result), typeof source === 'string' ? undefined : source.writer.projection(0));
	// Live edits use the previous model projection. A new draft only has its initial batch.
	if (typeof source !== 'string') return next;
	let shapes = next.shapes;
	if (resolveTextChanges) {
		const changed = new Set(edits.flatMap(edit => edit.type === 'update' && edit.fields.text != null ? [edit.id] : []));
		if (changed.size) shapes = resolveTextChanges(shapes, shape => changed.has(shape.id));
	}
	if (edits.some(edit => edit.type === 'bindDesign')) shapes = resolveCanvasResources(shapes, next.resources);
	return shapes === next.shapes ? next : documentFromShapes(shapes, next, next.assets);
}

function toolError(reason: string, edit: ArtifactCanvasEdit): string {
	switch (reason) {
		case 'lockedLayer': return localize('sessions.canvas.lockedLayer', 'Unlock the layer and its parents before editing.');
		case 'invalidBinding': return localize('sessions.design.invalidBinding', 'Choose an enabled design system and its exact token, style or theme name.');
		case 'invalidMeasurement': return localize('sessions.design.invalidMeasurement', 'This layer does not support {0}. Spacing requires an auto layout frame, font measurements require text, and stroke width requires a path.', edit.type === 'bindDesign' ? edit.measurement?.property : undefined);
		case 'incompleteMotion': return localize('sessions.artifacts.incompleteToolMotion', 'New motion needs a duration, repeat setting and keyframes.');
		case 'designRequired': return localize('sessions.artifacts.prototypeDesignOnly', 'Prototype interactions require a Design document.');
		case 'invalidArtboard': return localize('sessions.artifacts.invalidArtboard', 'Choose a visible top-level Design frame and supply its name or flow.');
		case 'invalidInteraction': return localize('sessions.artifacts.invalidInteraction', 'Check the rule UUID and trigger settings. Only key triggers need a key and only delay triggers need a delay.');
		case 'invalidInteractionTarget': return localize('sessions.artifacts.invalidInteractionTarget', 'Use a visible source inside a Design artboard. Navigate, overlay and swap require another visible artboard ID. Back and close take no destination.');
		case 'duplicateTrigger': return localize('sessions.artifacts.duplicateTrigger', 'This layer already has that trigger. Reuse its rule ID to replace the interaction.');
		case 'slideExitAdd': return localize('sessions.artifacts.slideExitAdd', 'Choose an exit effect and a slide object with an entrance and no separate exit.');
		case 'slideExitRequired': return localize('sessions.artifacts.slideExitRequired', 'Choose a slide object that already has a separate exit animation.');
		case 'slideExitRemoveFields': return localize('sessions.artifacts.slideExitRemoveFields', 'To remove a separate exit, omit the effect and timing settings.');
		case 'slideExitStep': return localize('sessions.artifacts.slideExitStep', 'The exit must start after the primary animation.');
		case 'sceneFrameRequired': return localize('sessions.motion.sceneFrameRequired', 'A scene needs a top-level frame in a Motion document.');
		case 'missingDuration': return localize('sessions.motion.missingDuration', 'A new scene needs a duration in milliseconds.');
		case 'invalidDuration': return localize('sessions.motion.invalidDuration', 'Scene length must be between 0.1 and 600 seconds.');
		default: return localize('sessions.artifacts.invalidToolCanvasObject', 'Use an existing object ID, or a new UUID and a valid parent when adding an object.');
	}
}
