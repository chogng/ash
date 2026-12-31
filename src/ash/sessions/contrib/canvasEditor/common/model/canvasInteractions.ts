import { canvasInput, canvasRuntime, type CanvasStore } from '../engine/canvasRuntime.js';
import { canvasSlots, flattenCanvasShapes, getCanvasShapePath, mapCanvasShapes } from './canvasShapes.js';
import { isUUID } from '../../../../../base/common/uuid.js';
import { isArtifactWebLink } from '../../../artifact/common/artifactWebLink.js';
import type { CanvasShape, CanvasShapeGeometry } from './canvasDocument.js';
import { findLast } from '../../../../../base/common/arraysFind.js';
import type { CanvasVariable, CanvasVariableType } from './canvasResources.js';
import { localize } from '../../../../../nls.js';

export type InteractionTrigger = 'click' | 'hover' | 'press' | 'drag' | 'enter' | 'leave' | 'down' | 'up' | 'key' | 'delay';
export type InteractionAction = 'navigate' | 'back' | 'overlay' | 'swap' | 'close' | 'url' | 'changeTo' | 'setVariable' | 'setMode' | 'conditional' | 'scrollTo';
export interface InteractionTransition {
	readonly type: 'instant' | 'dissolve' | 'smart' | 'moveIn' | 'moveOut' | 'push' | 'slideIn' | 'slideOut' | 'scroll';
	readonly duration: number;
	readonly easing: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'spring';
	readonly spring?: InteractionSpring;
	readonly direction: 'left' | 'right' | 'top' | 'bottom';
}
export interface InteractionSpring { readonly mass: number; readonly stiffness: number; readonly damping: number; readonly initialVelocity: number; }
export interface InteractionStep {
	readonly action: InteractionAction;
	readonly destination?: string;
	readonly relative?: RelativePage;
	readonly url?: string;
	readonly resetScroll?: boolean;
	readonly transition: InteractionTransition;
	readonly overlay?: { readonly position: 'center' | 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight'; readonly closeOutside: boolean; readonly background: boolean; };
	readonly variableId?: string;
	readonly value?: InteractionExpression;
	readonly collectionId?: string;
	readonly modeId?: string;
	readonly branches?: readonly { readonly condition?: InteractionExpression; readonly actions: readonly InteractionStep[]; }[];
}
export interface CanvasInteraction {
	/** IDs are local to the layer, so inherited interactions keep a stable identity. */
	readonly id: string;
	readonly trigger: InteractionTrigger;
	readonly delay?: number;
	readonly key?: string;
	readonly actions: readonly InteractionStep[];
}
/** All consumers traverse the same action tree, including conditional destinations. */
export function flattenInteractionActions(actions: readonly InteractionStep[]): readonly InteractionStep[] {
	return actions.flatMap(action => [action, ...(action.branches?.flatMap(branch => flattenInteractionActions(branch.actions)) ?? [])]);
}

export const defaultInteractionTransition: InteractionTransition = Object.freeze({ type: 'instant', duration: 300, easing: 'easeOut', direction: 'left' });
export type InteractionFrame = Extract<CanvasShape, { kind: 'frame'; }>;
export function interactionFrames(shapes: readonly CanvasShape[]): readonly InteractionFrame[] {
	return shapes.filter((shape): shape is InteractionFrame => shape.kind === 'frame' && !shape.component);
}
export function interactionOwner(shapes: readonly CanvasShape[], id: string): InteractionFrame | undefined {
	const [root] = getCanvasShapePath(shapes, id);
	return root?.kind === 'frame' && !root.component ? root : undefined;
}

/** A hotspot switches its nearest containing instance, including nested interactive components. */
export function interactionComponent(shapes: readonly CanvasShape[], id: string): InteractionFrame | undefined {
	return findLast(getCanvasShapePath(shapes, id), (shape): shape is InteractionFrame => shape.kind === 'frame' && (!!shape.instance || shape.component?.kind === 'main'));
}

export function interactionVariants(shapes: readonly CanvasShape[], id: string): readonly InteractionFrame[] {
	const component = interactionComponent(shapes, id);
	const mainId = component?.instance?.componentId ?? component?.id;
	const set = flattenCanvasShapes(shapes).find(shape => shape.kind === 'frame' && shape.component?.kind === 'set' && shape.children.some(child => child.id === mainId));
	return set?.kind === 'frame' ? set.children.filter((shape): shape is InteractionFrame => shape.kind === 'frame' && shape.component?.kind === 'main' && shape.id !== mainId) : [];
}

/** Scroll actions stay within one screen, or within their reusable component definition. */
export function interactionScrollScope(shapes: readonly CanvasShape[], id: string): InteractionFrame | undefined { return interactionOwner(shapes, id) ?? interactionComponent(shapes, id); }

export const relativePages = ['next', 'previous', 'first', 'last'] as const;
export type RelativePage = typeof relativePages[number];

function isRelativePage(value: unknown): value is RelativePage {
	return relativePages.some(page => page === value);
}

export function frameHref(id: string): string { return '#frame-' + id; }
export function relativePageHref(page: RelativePage): string { return '#slide-' + page; }

export function frameIdFromHref(href: string): string | undefined {
	return href.startsWith('#frame-') && isUUID(href.slice(7)) ? href.slice(7) : undefined;
}

function relativePageFromHref(href: string): RelativePage | undefined {
	const page = href.startsWith('#slide-') && href.slice(7);
	return isRelativePage(page) ? page : undefined;
}

/** Text runs store a local fragment. Object links use native prototype actions. */
export function canvasLinkAction(href: string): Pick<InteractionStep, 'action' | 'destination' | 'relative' | 'url'> | undefined {
	if (isArtifactWebLink(href)) return { action: 'url', url: href };
	const destination = frameIdFromHref(href);
	if (destination) return { action: 'navigate', destination };
	const relative = relativePageFromHref(href);
	if (relative) return { action: 'navigate', relative };
	return undefined;
}

export function canvasLinkHref(step: InteractionStep): string | undefined {
	if (step.action === 'url' && isArtifactWebLink(step.url)) return step.url;
	if (step.action !== 'navigate') return undefined;
	if (step.destination) return frameHref(step.destination);
	if (step.relative) return relativePageHref(step.relative);
	return undefined;
}

export function isCanvasLinkFrame(shape: CanvasShape): shape is InteractionFrame {
	return shape.kind === 'frame' && !shape.component && shape.visible !== false && shape.opacity !== 0;
}

export function canvasLinkFrames(shapes: readonly CanvasShape[]) {
	return shapes.filter(isCanvasLinkFrame);
}

/** Relative references are resolved against the current visible order at activation or export. */
export function resolveCanvasPage<T extends { readonly id: string; }>(frames: readonly T[], source: string | undefined, href: string): T | undefined {
	const id = frameIdFromHref(href);
	if (id) return frames.find(frame => frame.id === id);
	const relative = relativePageFromHref(href);
	if (!relative) return undefined;
	const index = frames.findIndex(frame => frame.id === source);
	if (index < 0) return undefined;
	switch (relative) {
		case 'next': return frames[index + 1];
		case 'previous': return frames[index - 1];
		case 'first': return frames[0];
		case 'last': return frames.at(-1);
	}
}

/** Leave conditional, multi-action and animated prototype interactions to the interaction editor. */
export function canvasObjectLink(shape: CanvasShape): { href?: string; } | undefined {
	if (!shape.interactions?.length) return {};
	const index = canvasRuntime().linkSlot(JSON.stringify(shape.interactions));
	if (index === undefined) return undefined;
	if (index === shape.interactions.length) return {};
	const href = canvasLinkHref(shape.interactions[index].actions[0]);
	return href ? { href } : undefined;
}

export function isInteractionUrl(value: string): boolean {
	if (/[\r\n\u0000]/u.test(value)) { return false; }
	try { return ['https:', 'http:', 'mailto:'].includes(new URL(value).protocol); } catch { return false; }
}

function invalid(): never {
	throw new TypeError(localize('sessions.design.interactions.invalid', 'Invalid interaction or flow starting point.'));
}

/** File boundary: legacy single actions are migrated once; the model only owns action arrays. */
export function parseInteractionProperties(value: Record<string, unknown>): Pick<CanvasShapeGeometry, 'interactions' | 'flowStart' | 'overflowDirection' | 'scrollPosition' | 'layoutPositioning'> {
	if (value.interactions === undefined && value.flowStart === undefined && value.overflowDirection === undefined
		&& value.scrollPosition === undefined && value.layoutPositioning === undefined) return {};
	const { kind, flowStart, interactions, overflowDirection, scrollPosition, layoutPositioning } = value;
	const input = canvasInput({ kind, flowStart, interactions, overflowDirection, scrollPosition, layoutPositioning });
	const result = canvasRuntime().readInteractions(input);
	if (result === undefined) invalid();
	const properties: ReturnType<typeof parseInteractionProperties> = JSON.parse(result);
	for (const row of properties.interactions ?? []) {
		for (const action of flattenInteractionActions(row.actions)) {
			if (action.url && !isInteractionUrl(action.url)) invalid();
		}
	}
	return properties;
}

function linkLayers(shapes: readonly CanvasShape[], text: boolean) {
	const { flat, parents } = canvasSlots(shapes);
	return flat.map((shape, i) => ({
		id: shape.id, parent: parents[i], sourceId: shape.sourceId, frame: shape.kind === 'frame',
		component: shape.kind === 'frame' ? shape.component?.kind : undefined, instance: shape.kind === 'frame' && !!shape.instance,
		links: shape.flowStart || shape.interactions || text && shape.kind === 'text' && shape.textRuns?.some(run => run.style.textLink)
			? { flowStart: shape.flowStart, interactions: shape.interactions, textRuns: text && shape.kind === 'text' ? shape.textRuns : undefined } : undefined,
	}));
}

export function validateCanvasInteractions(shapes: readonly CanvasShape[], variables: readonly CanvasVariable[]): void {
	const types = Object.fromEntries(variables.map(variable => [variable.id, variable.type]));
	if (canvasRuntime().invalidLinks(canvasInput(linkLayers(shapes, false)), JSON.stringify(types))) invalid();
}

/** Deleting a target removes its wires in the same undo entry. Missing library targets stay inert. */
export function reconcileInteractionLinks(shapes: readonly CanvasShape[], store: CanvasStore): readonly CanvasShape[] {
	// Only surviving links and flow starts can require cleanup. Avoid building
	// both ID sets on each edit of a drawing without any references.
	const hasLinks = (shape: CanvasShape): boolean => !!shape.interactions || !!shape.flowStart
		|| (shape.kind === 'text' && !!shape.textRuns?.some(run => run.style.textLink))
		|| ((shape.kind === 'frame' || shape.kind === 'group') && shape.children.some(hasLinks));
	if (!shapes.some(hasLinks)) return shapes;
	const layers = linkLayers(shapes, true);
	const changes = new Map<string, { flowStart?: string | null; interactions?: readonly CanvasInteraction[]; textRuns?: Extract<CanvasShape, { kind: 'text'; }>['textRuns']; }>(
		JSON.parse(store.reconcileLinks(canvasInput(layers))));
	return !changes.size ? shapes : mapCanvasShapes(shapes, shape => {
		const patch = changes.get(shape.id);
		if (!patch) return shape;
		const { flowStart, ...fields } = patch;
		const next = { ...shape, ...fields };
		if (flowStart === null) Reflect.deleteProperty(next, 'flowStart');
		return next;
	});
}

export type InteractionValue = string | number | boolean;
export type InteractionOperator = '+' | '-' | '*' | '/' | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'and' | 'or';
export type InteractionExpression =
	| { readonly kind: 'literal'; readonly value: InteractionValue; }
	| { readonly kind: 'variable'; readonly id: string; }
	| { readonly kind: 'unary'; readonly operator: '-' | 'not'; readonly operand: InteractionExpression; }
	| { readonly kind: 'binary'; readonly operator: InteractionOperator; readonly left: InteractionExpression; readonly right: InteractionExpression; };
export function invalidInteractionExpression(): never { throw new TypeError(localize('sessions.design.interactions.invalidExpression', 'Enter a valid expression with compatible values and operators.')); }

export function readInteractionExpression(value: unknown): InteractionExpression {
	const input = JSON.stringify(value);
	if (!input || !canvasRuntime().validExpression(input)) return invalidInteractionExpression();
	return JSON.parse(input);
}

export function interactionExpressionType(expression: InteractionExpression, variables: readonly CanvasVariable[]): CanvasVariableType | undefined {
	const types = Object.fromEntries(variables.map(variable => [variable.id, variable.type]));
	const type = canvasRuntime().expressionType(JSON.stringify(expression), JSON.stringify(types));
	if (type === undefined) return invalidInteractionExpression();
	return type ? type as CanvasVariableType : undefined;
}
