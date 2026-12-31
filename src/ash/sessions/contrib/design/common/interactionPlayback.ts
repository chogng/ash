import { WeakCachedFunction } from '../../../../base/common/cache.js';
import { canvasRuntime } from '../../canvasEditor/common/engine/canvasRuntime.js';
import { interactionVariants, interactionComponent, interactionFrames, type InteractionFrame, type CanvasInteraction, type InteractionTransition, type InteractionStep, type InteractionSpring, type InteractionValue } from '../../canvasEditor/common/model/canvasInteractions.js';
import { canvasSlots, flattenCanvasShapes, mapCanvasShapes } from '../../canvasEditor/common/model/canvasShapes.js';
import type { CanvasTextMeasurer } from '../../canvasEditor/common/model/canvasText.js';
import { applyInteractionScroll, interactionScrollBy, interactionScrollFrames, interactionScrollOffset, rememberInteractionScroll, interactionScrollTo, interactionVisibleShapes, type InteractionScrollPositions } from './interactionScroll.js';
import type { CanvasPoint } from '../../canvasEditor/common/canvasGeometry.js';
import { resolveCanvasLayout } from '../../canvasEditor/common/model/layout.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { remapCanvasInstance, resolveCanvasComponents } from '../../canvasEditor/common/model/components.js';
import { emptyCanvasResources, getCanvasResourceCatalog, resolveCanvasVariable, getCanvasLibraryShapes, resolveCanvasResources, type CanvasResources } from '../../canvasEditor/common/model/canvasResources.js';

interface OverlayState { readonly frame: InteractionFrame; readonly settings: NonNullable<InteractionStep['overlay']>; }
export interface InteractionState { readonly frame: InteractionFrame; readonly overlays: readonly OverlayState[]; }
export interface InteractionSnapshot { readonly state: InteractionState; readonly history: readonly InteractionState[]; readonly scroll: InteractionScrollPositions; readonly values: Readonly<Record<string, InteractionValue>>; readonly modes: Readonly<Record<string, string>>; }
export interface InteractionEffect { readonly from: InteractionFrame; readonly transition: InteractionTransition; readonly url?: string; readonly failed?: boolean; readonly scroll?: { readonly from: InteractionScrollPositions; readonly to: InteractionScrollPositions; }; }

/** One preview owns its navigation stack. It never writes to the design document. */
export class InteractionPlayback {
	public state: InteractionState;
	private history: readonly InteractionState[] = [];
	private values: Readonly<Record<string, InteractionValue>> = {};
	private modes: Readonly<Record<string, string>> = {};
	private scroll: InteractionScrollPositions = {};
	private readonly sources: readonly CanvasShape[];
	constructor(private readonly shapes: readonly CanvasShape[], start: string, private readonly resources: CanvasResources = emptyCanvasResources, private readonly measureText?: CanvasTextMeasurer) {
		this.sources = resolveCanvasResources([...shapes, ...getCanvasLibraryShapes(resources)], resources);
		const frames = interactionFrames(shapes);
		this.state = { frame: frames.find(frame => frame.id === start) ?? frames[0], overlays: [] };
	}
	public get activeFrame(): InteractionFrame { return this.materialize(this.state.overlays.at(-1)?.frame ?? this.state.frame); }
	public get canBack(): boolean { return this.history.length > 0; }
	public snapshot(): InteractionSnapshot { return { state: this.state, history: this.history, scroll: this.scroll, values: this.values, modes: this.modes }; }
	public restore(snapshot: InteractionSnapshot): void { this.state = snapshot.state; this.history = snapshot.history; this.scroll = snapshot.scroll; this.values = snapshot.values; this.modes = snapshot.modes; }
	/** Pausing at each yield lets the browser finish one animation before evaluating the next action. */
	public *run(interaction: CanvasInteraction, sourceId?: string): Generator<InteractionEffect> {
		const componentId = sourceId ? interactionComponent([this.activeFrame], sourceId)?.id : undefined;
		const catalog = getCanvasResourceCatalog(this.resources);
		const host = {
			read: (id: string) => JSON.stringify(this.variable(id)),
			variableType: (id: string) => catalog.variables.find(variable => variable.id === id)?.type,
			hasMode: (id: string, mode: string) => !!catalog.collections.find(collection => collection.id === id)?.modes.some(item => item.id === mode),
		};
		using actions = new (canvasRuntime().CanvasActions)(JSON.stringify(interaction.actions));
		for (let row = actions.resume(host); row; row = actions.resume(host)) {
			const { action, write, failed } = JSON.parse(row) as { action: InteractionStep; write?: InteractionValue; failed?: boolean; };
			const from = this.scene;
			if (failed) { yield { from, transition: action.transition, failed }; continue; }
			if (action.action === 'setVariable' || action.action === 'setMode') {
				if (action.action === 'setVariable') this.values = { ...this.values, [action.variableId!]: write! };
				else this.modes = { ...this.modes, [action.collectionId!]: write as string };
				yield { from, transition: action.transition };
				continue;
			}
			if (action.action === 'scrollTo') {
				const component = sourceId ? interactionComponent([this.activeFrame], sourceId) : undefined;
				const target = component && flattenCanvasShapes([component]).find(shape => shape.sourceId === action.destination)?.id || action.destination!;
				const before = this.scroll; this.scroll = interactionScrollTo(this.activeFrame, target, this.scroll);
				if (before !== this.scroll) { yield { from, transition: action.transition, scroll: { from: before, to: this.scroll } }; }
				continue;
			}
			if (action.action === 'url') { if (action.url) { yield { from, transition: action.transition, url: action.url }; } continue; }
			if (this.execute(action, sourceId && interactionComponent([this.activeFrame], sourceId) ? sourceId : componentId ?? sourceId)) { yield { from, transition: action.transition }; }
		}
	}
	private variable(id: string): InteractionValue | undefined { return resolveCanvasVariable(this.resources, id, { ...this.resources.modes, ...this.modes }, undefined, this.values); }
	private materialize(frame: InteractionFrame): InteractionFrame { return resolveCanvasLayout(resolveCanvasResources([frame], { ...this.resources, modes: { ...this.resources.modes, ...this.modes } }, this.values), [frame], this.measureText)[0] as InteractionFrame; }
	private execute(interaction: InteractionStep, sourceId?: string): boolean {
		const { action } = interaction;
		if (action === 'changeTo') { return sourceId ? this.changeVariant(sourceId, interaction.destination!) : false; }
		const { frame, overlays } = this.state;
		const destination = interaction.destination && interactionFrames(this.shapes).find(frame => frame.id === interaction.destination);
		const change = canvasRuntime().navigation(action, [frame.id, ...overlays.map(item => item.frame.id)], destination ? destination.id : undefined, this.canBack, !!interaction.resetScroll);
		if (!change) return false;
		if (change === 'back') {
			this.state = this.history.at(-1)!;
			this.history = this.history.slice(0, -1);
		} else if (change === 'close') {
			this.state = { frame, overlays: overlays.slice(0, -1) };
		} else if (destination) {
			this.rememberScroll(destination, !!interaction.resetScroll);
			if (change === 'push') this.history = [...this.history, this.state];
			if (change === 'replace' || change === 'push') this.state = { frame: destination, overlays: [] };
			if (change === 'swap' || change === 'overlay') {
				const settings = interaction.overlay ?? { position: 'center', closeOutside: true, background: true } as const;
				this.state = { frame, overlays: [...(change === 'swap' ? overlays.slice(0, -1) : overlays), { frame: destination, settings }] };
			}
		}
		return true;
	}
	private changeVariant(sourceId: string, destination: string): boolean {
		const active = this.state.overlays.at(-1)?.frame ?? this.state.frame;
		const trees = [active, ...this.sources];
		const instance = interactionComponent([active], sourceId);
		const target = interactionVariants(trees, sourceId).find(frame => frame.id === destination);
		if (!instance?.instance || !target) { return false; }
		const previous = flattenCanvasShapes(this.sources).find(shape => shape.id === instance.instance!.componentId) as InteractionFrame | undefined;
		const remapped = remapCanvasInstance(instance, target, previous, true);
		const resolved = resolveCanvasResources(resolveCanvasComponents([remapped], this.sources), this.resources)[0];
		const update = (frame: InteractionFrame) => resolveCanvasResources(mapCanvasShapes([frame], shape => shape.id === instance.id ? resolved : shape), this.resources)[0] as InteractionFrame;
		if (this.state.overlays.length) { this.state = { ...this.state, overlays: this.state.overlays.map((overlay, index) => index === this.state.overlays.length - 1 ? { ...overlay, frame: update(overlay.frame) } : overlay) }; }
		else { this.state = { ...this.state, frame: update(this.state.frame) }; }
		return true;
	}

	/** Offsets are session state, including remembered screens, and never become authored geometry. */
	public get scrollRegions(): readonly InteractionFrame[] { return interactionVisibleShapes(applyInteractionScroll(this.activeFrame, this.scroll)).filter((shape): shape is InteractionFrame => shape.kind === 'frame' && !!shape.overflowDirection && shape.overflowDirection !== 'none'); }
	public get scrollFrames(): readonly InteractionFrame[] { return interactionScrollFrames([this.activeFrame]); }
	public scrollOffset(id: string): CanvasPoint { const frame = this.scrollFrames.find(frame => frame.id === id); return frame ? interactionScrollOffset(frame, this.scroll) : { x: 0, y: 0 }; }
	public scrollBy(id: string, delta: CanvasPoint, edge?: boolean): boolean {
		const before = this.scroll;
		this.scroll = interactionScrollBy(this.activeFrame, id, before, delta, edge);
		return this.scroll !== before;
	}
	public scrollEdge(id: string, end: boolean): boolean { return this.scrollBy(id, { x: 0, y: 0 }, end); }
	private rememberScroll(destination: InteractionFrame, reset: boolean): void {
		this.scroll = rememberInteractionScroll(this.activeFrame, destination, this.scroll, reset);
	}
	public sceneAtScroll(positions: InteractionScrollPositions): InteractionFrame { return interactionScene({ frame: applyInteractionScroll(this.materialize(this.state.frame), positions), overlays: this.state.overlays.map(overlay => ({ ...overlay, frame: applyInteractionScroll(this.materialize(overlay.frame), positions) })) }); }
	public get scene(): InteractionFrame { return this.sceneAtScroll(this.scroll); }
	/** Delay clocks belong to the screen, even when the trigger layer is outside its viewport. */
	public get delayHotspots(): readonly CanvasShape[] {
		return interactionVisibleShapes(this.activeFrame, false).filter(shape => shape.interactions?.some(item => item.trigger === 'delay'));
	}
	public get hotspots(): readonly CanvasShape[] {
		return interactionVisibleShapes(applyInteractionScroll(this.activeFrame, this.scroll)).filter(shape => shape.interactions?.length);
	}
}

function interactionScene(state: InteractionState): InteractionFrame {
	const children = [...state.frame.children];
	for (const [index, overlay] of state.overlays.entries()) {
		const { frame, settings } = overlay;
		if (settings.background) { children.push({ id: `overlay-backdrop-${index}`, kind: 'rectangle', x: 0, y: 0, width: state.frame.width, height: state.frame.height, rotation: 0, fill: '#00000066' }); }
		const x = settings.position === 'center' ? (state.frame.width - frame.width) / 2 : settings.position.endsWith('Right') ? state.frame.width - frame.width : 0;
		const y = settings.position === 'center' ? (state.frame.height - frame.height) / 2 : settings.position.startsWith('bottom') ? state.frame.height - frame.height : 0;
		children.push({ ...frame, x, y, rotation: 0 });
	}
	return { ...state.frame, x: 0, y: 0, rotation: 0, clip: true, children };
}

export function interactionProgress(time: number, easing: InteractionTransition['easing']): number {
	return canvasRuntime().interactionProgress(time, easing);
}

/** Intern identities once per scene pair. Text, images and paths keep their
 * payloads in the renderer. The planner only needs content equality. */
const transitions = new WeakCachedFunction((from: CanvasShape) => new WeakCachedFunction((to: CanvasShape) => {
	const ids = new Map<string, number>();
	const intern = (key: string) => {
		if (!ids.has(key)) ids.set(key, ids.size + 1);
		return ids.get(key)!;
	};
	const project = (root: CanvasShape) => {
		const { flat, parents } = 'children' in from && 'children' in to ? canvasSlots([root]) : { flat: [root], parents: [-1] };
		const rows = new Float64Array(flat.length * 11);
		for (const [i, shape] of flat.entries()) {
			const { kind, name, x, y, width, height, rotation, fill } = shape;
			const content = kind === 'text' ? intern(shape.text) : kind === 'image' ? intern(shape.assetVersionId) : kind === 'path' ? intern(JSON.stringify(shape.nodes)) : 0;
			const rgba = Number.parseInt(fill.slice(1) + (fill.length === 7 ? 'ff' : ''), 16);
			rows.set([parents[i] ?? -1, intern(kind + ':' + (name ?? kind)), content, x, y, width, height, rotation, rgba, shape.opacity ?? 1, Number(shape.visible !== false)], i * 11);
		}
		return { flat, rows };
	};
	const a = project(from), b = project(to);
	return { source: a.flat, target: b.flat, pairs: canvasRuntime().transitionPairs(a.rows, b.rows) };
}));

export function smartAnimate(from: CanvasShape, to: CanvasShape, t: number): CanvasShape {
	const { source, target, pairs } = transitions.get(from).get(to);
	const poses = canvasRuntime().sampleTransition(pairs, t);
	let root: CanvasShape | undefined;
	const groups: CanvasShape[][] = [];
	for (let i = 0, j = 0; i < pairs.length; i += 19, j += 7) {
		const parent = pairs[i], previous = source[pairs[i + 1]], next = target[pairs[i + 2]];
		const opacity = poses[j + 6];
		let layer: CanvasShape;
		if (!next) layer = { ...previous, id: 'exit-' + previous.id, opacity };
		else if (!previous) layer = { ...next, opacity };
		else {
			const fill = '#' + poses[j + 5].toString(16).padStart(8, '0');
			layer = { ...next, x: poses[j], y: poses[j + 1], width: poses[j + 2], height: poses[j + 3], rotation: poses[j + 4], fill, opacity, visible: true };
			if ('children' in layer && 'children' in previous) {
				const children: CanvasShape[] = [];
				groups[i / 19] = children;
				layer = { ...layer, children };
			}
		}
		if (parent >= 0) groups[parent].push(layer);
		else root = layer;
	}
	return root!;
}

export interface InteractionAnimationLayer { readonly shape: CanvasShape; readonly x: number; readonly y: number; readonly opacity: number; }
export function sampleInteractionTransition(from: InteractionFrame, to: InteractionFrame, transition: InteractionTransition, progress: number): readonly InteractionAnimationLayer[] {
	if (transition.type === 'instant' || progress >= 1) return [{ shape: to, x: 0, y: 0, opacity: 1 }];
	const t = transitionProgress(transition, progress);
	if (transition.type === 'smart') return [{ shape: smartAnimate(from, to, t), x: 0, y: 0, opacity: 1 }];
	const rows = canvasRuntime().transitionLayers(transition.type, transition.direction, t, Math.max(from.width, to.width), Math.max(from.height, to.height));
	return [0, 4].map(i => ({ shape: rows[i] ? to : from, x: rows[i + 1] || 0, y: rows[i + 2] || 0, opacity: rows[i + 3] }));
}

export function transitionProgress(transition: InteractionTransition, progress: number): number {
	if (progress >= 1) return 1;
	return transition.easing === 'spring' && transition.spring
		? springProgress(progress * interactionTransitionDuration(transition) / 1000, transition.spring)
		: interactionProgress(progress, transition.easing);
}

export function springProgress(time: number, spring: InteractionSpring): number {
	return canvasRuntime().springProgress(spring.mass, spring.stiffness, spring.damping, spring.initialVelocity, time);
}

const settlingTimes = new WeakCachedFunction((spring: InteractionSpring) =>
	canvasRuntime().springProgress(spring.mass, spring.stiffness, spring.damping, spring.initialVelocity));

export function interactionTransitionDuration(transition: InteractionTransition): number {
	return transition.easing === 'spring' && transition.spring ? settlingTimes.get(transition.spring) : transition.duration;
}
