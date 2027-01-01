import { localize } from '../../../../../nls.js';
import type { ArtifactCanvasEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import type { CanvasKind } from '../canvasKinds.js';
import { canvasInput, canvasRuntime, type CanvasStore } from '../engine/canvasRuntime.js';
import { readCanvasPlan, type CanvasAsset, type CanvasDocument } from '../model/canvasDocument.js';
import type { CanvasTextMeasurer } from '../model/canvasText.js';
import type { CanvasResources } from '../model/canvasResources.js';

/** Both editor and tool proposals use the same measurement and projection callbacks. */
export function canvasTransactionHost(current: CanvasDocument | undefined, measure?: CanvasTextMeasurer): Parameters<CanvasStore['prepareTools']>[5] {
	return {
		project: input => readCanvasPlan(JSON.parse(input), current),
		text(input, width, height, auto, wrap) {
			if (!measure) return Float64Array.of(width, height);
			const shape = { ...JSON.parse(input), width, height, ...(wrap && { textAutoResize: 'height' }) };
			const size = measure(shape, auto ? undefined : width);
			return Float64Array.of(size.width, size.height);
		},
	};
}

/** A draft has no live projection. It uses the same preflight as a working copy. */
export function canvasEdits(kind: CanvasKind, manifest: string, edits: readonly ArtifactCanvasEdit[], images?: ReadonlyMap<string, CanvasAsset>, measure?: CanvasTextMeasurer): CanvasDocument {
	using writer = canvasRuntime().CanvasStore.openDraft(manifest);
	using draft = prepareCanvasEdits(kind, { writer, base: writer.version, measure }, edits, images);
	return draft.projection;
}

/** Keep the checked Rust root private until archival, permissions and version checks succeed. */
export function prepareCanvasEdits(kind: CanvasKind, source: { writer: CanvasStore; base: string; resources?: CanvasResources; measure?: CanvasTextMeasurer; }, edits: readonly ArtifactCanvasEdit[], images?: ReadonlyMap<string, CanvasAsset>) {
	const { writer, base, resources, measure } = source;
	const current: CanvasDocument | undefined = writer.projection(0);
	try {
		return writer.prepareTools(base, kind, canvasInput(edits), canvasInput(Object.fromEntries(images ?? [])), resources && canvasInput(resources), canvasTransactionHost(current, measure));
	} catch (error) {
		const failure = error instanceof Error && /^edit\[(\d+)\]\.(\w+)$/.exec(error.message);
		if (!failure) throw error;
		const edit = edits[Number(failure[1])];
		throw new Error(toolError(failure[2], edit), { cause: error });
	}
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
