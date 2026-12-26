import { interactionPath, interactionScrollTargets, interactionVariants } from './interactionTargets.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { flattenCanvasShapes, type CanvasShape } from '../../../canvasEditor/common/model/canvasDocument.js';
import { getCanvasLibraryShapes } from '../../../canvasEditor/common/model/canvasResources.js';
import type { CanvasModel } from '../../../canvasEditor/common/model/canvasModel.js';
import { defaultInteractionTransition, interactionFrames, interactionOwner, type CanvasInteraction } from '../../../canvasEditor/common/model/canvasInteractions.js';

/** Wires, hotspot settings and flow names are ordinary immutable document edits. */
export class InteractionCommands {
	constructor(private readonly model: CanvasModel) { }
	public connect(ids: ReadonlySet<string>, destination: string): void {
		const shapes = this.model.value.shapes;
		const isScreen = interactionFrames(shapes).some(frame => frame.id === destination);
		const sources = [...shapes, ...getCanvasLibraryShapes(this.model.value.resources)];
		const updates = new Map<string, CanvasShape>();
		const hasFlow = interactionFrames(shapes).some(frame => frame.flowStart);
		for (const shape of flattenCanvasShapes(shapes)) {
			const owner = interactionOwner(shapes, shape.id);
			if (!ids.has(shape.id) || (shape.interactions?.length ?? 0) >= 100) { continue; }
			const isScroll = interactionScrollTargets(shapes, shape.id, false).some(target => target.id === destination);
			const isVariant = interactionVariants(sources, shape.id).some(frame => frame.id === destination);
			if (!isScroll && !isVariant && (!isScreen || !owner || owner.id === destination)) { continue; }
			updates.set(shape.id, { ...shape, interactions: [...shape.interactions ?? [], { id: generateUuid(), trigger: 'click', actions: [{ action: isScroll ? 'scrollTo' : isVariant ? 'changeTo' : 'navigate', destination, transition: defaultInteractionTransition }] }] });
			if (!isScroll && !isVariant && owner && !hasFlow && ![...updates.values()].some(shape => shape.flowStart)) { updates.set(owner.id, { ...updates.get(owner.id) ?? owner, flowStart: localize('sessions.design.interactions.defaultFlow', 'Flow 1') }); }
		}
		this.commit(updates);
	}
	public setScroll(id: string, settings: Pick<Partial<CanvasShape>, 'overflowDirection' | 'scrollPosition' | 'layoutPositioning'>): void {
		const path = interactionPath(this.model.value.shapes, id), shape = path.at(-1), parent = path.at(-2);
		if (!shape) { return; }
		const next = { ...shape, ...settings };
		if (parent?.kind === 'frame' && parent.autoLayout && next.scrollPosition === 'fixed' && next.layoutPositioning !== 'absolute') { next.scrollPosition = 'scroll'; }
		this.commit(new Map([[id, next]]));
	}
	public setInteractions(id: string, interactions: readonly CanvasInteraction[]): void {
		const shape = flattenCanvasShapes(this.model.value.shapes).find(shape => shape.id === id);
		if (shape) { this.commit(new Map([[id, { ...shape, interactions }]])); }
	}
	public setFlow(id: string, name: string | undefined): void {
		const shape = interactionFrames(this.model.value.shapes).find(shape => shape.id === id);
		if (shape) { const { flowStart: _flowStart, ...rest } = shape; const flowStart = name?.trim().slice(0, 1024); this.commit(new Map([[id, { ...rest, ...(flowStart ? { flowStart } : {}) }]])); }
	}
	private commit(updates: ReadonlyMap<string, CanvasShape>): void {
		const update = (shape: CanvasShape): CanvasShape => {
			const result = updates.get(shape.id) ?? shape;
			return result.kind === 'frame' || result.kind === 'group' ? { ...result, children: result.children.map(update) } : result;
		};
		this.model.applyEdit(this.model.value.shapes.map(update));
	}
}
