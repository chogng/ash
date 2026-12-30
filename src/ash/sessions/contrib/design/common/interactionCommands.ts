import { interactionScrollTargets } from './interactionScroll.js';
import { interactionVariants, defaultInteractionTransition, interactionFrames, interactionOwner, type CanvasInteraction } from '../../canvasEditor/common/model/canvasInteractions.js';
import { mapCanvasShapes } from '../../canvasEditor/common/model/canvasShapes.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { getCanvasLibraryShapes } from '../../canvasEditor/common/model/canvasResources.js';
import type { CanvasModel } from '../../canvasEditor/common/model/canvasModel.js';

/** Wires, hotspot settings and flow names are ordinary immutable document edits. */
export class InteractionCommands {
	constructor(private readonly model: CanvasModel) { }
	public connect(ids: ReadonlySet<string>, destination: string): void {
		const shapes = this.model.value.shapes;
		const frames = interactionFrames(shapes);
		const isScreen = frames.some(frame => frame.id === destination);
		const sources = [...shapes, ...getCanvasLibraryShapes(this.model.value.resources)];
		const updates = new Map<string, CanvasShape>();
		const hasFlow = frames.some(frame => frame.flowStart);
		for (const { shape } of this.model.getShapeEntries(ids)) {
			if ((shape.interactions?.length ?? 0) >= 100) { continue; }
			const owner = interactionOwner(shapes, shape.id);
			const isScroll = interactionScrollTargets(shapes, shape.id, false).some(target => target.id === destination);
			const isVariant = interactionVariants(sources, shape.id).some(frame => frame.id === destination);
			if (!isScroll && !isVariant && (!isScreen || !owner || owner.id === destination)) { continue; }
			updates.set(shape.id, { ...shape, interactions: [...shape.interactions ?? [], { id: generateUuid(), trigger: 'click', actions: [{ action: isScroll ? 'scrollTo' : isVariant ? 'changeTo' : 'navigate', destination, transition: defaultInteractionTransition }] }] });
			if (!isScroll && !isVariant && owner && !hasFlow && ![...updates.values()].some(shape => shape.flowStart)) { updates.set(owner.id, { ...updates.get(owner.id) ?? owner, flowStart: localize('sessions.design.interactions.defaultFlow', 'Flow 1') }); }
		}
		if (updates.size) this.model.applyEdit(mapCanvasShapes(shapes, shape => updates.get(shape.id) ?? shape));
	}
	public setScroll(id: string, settings: Pick<Partial<CanvasShape>, 'overflowDirection' | 'scrollPosition' | 'layoutPositioning'>): void {
		const entry = this.model.getShapeEntry(id);
		if (!entry) return;
		const { shape, parent } = entry;
		const next = { ...shape, ...settings };
		if (parent?.kind === 'frame' && parent.autoLayout && next.scrollPosition === 'fixed' && next.layoutPositioning !== 'absolute') { next.scrollPosition = 'scroll'; }
		this.model.replaceShape(next);
	}
	public setInteractions(id: string, interactions: readonly CanvasInteraction[]): void {
		const shape = this.model.getShapeEntry(id)?.shape;
		if (shape) { this.model.replaceShape({ ...shape, interactions }); }
	}
	public setFlow(id: string, name: string | undefined): void {
		const shape = interactionFrames(this.model.value.shapes).find(shape => shape.id === id);
		if (shape) { const { flowStart: _flowStart, ...rest } = shape; const flowStart = name?.trim().slice(0, 1024); this.model.replaceShape({ ...rest, ...(flowStart ? { flowStart } : {}) }); }
	}
}
