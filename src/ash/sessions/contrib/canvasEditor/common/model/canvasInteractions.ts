import { isCanvasOption, flattenCanvasShapes, getCanvasShapePath, mapCanvasShapes } from './canvasShapes.js';
import { isFiniteNumber } from '../../../../../base/common/numbers.js';
import { isUUID } from '../../../../../base/common/uuid.js';
import { isArtifactWebLink } from '../../../artifact/common/artifactWebLink.js';
import type { CanvasShape, CanvasShapeGeometry } from './canvasDocument.js';
import { isCanvasColor } from './canvasPaint.js';
import { findLast } from '../../../../../base/common/arraysFind.js';
import { isRecord } from '../../../../../base/common/types.js';
import type { CanvasVariable, CanvasVariableType } from './canvasResources.js';
import { localize } from '../../../../../nls.js';

const maxCanvasInteractions = 100;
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
export function mapInteractionActions(actions: readonly InteractionStep[], map: (action: InteractionStep) => InteractionStep | undefined): readonly InteractionStep[] {
	return actions.flatMap(action => { const next = map(action); return next ? [{ ...next, ...(next.branches ? { branches: next.branches.map(branch => ({ ...branch, actions: mapInteractionActions(branch.actions, map) })) } : {}) }] : []; });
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
	const clicks = shape.interactions?.filter(item => item.trigger === 'click');
	if (!clicks?.length) return (shape.interactions?.length ?? 0) < maxCanvasInteractions ? {} : undefined;
	const [step] = clicks[0].actions;
	if (clicks.length !== 1 || clicks[0].actions.length !== 1 || step.branches || step.transition.type !== 'instant' ||
		step.resetScroll !== undefined || step.overlay || step.variableId || step.collectionId || step.modeId || step.value) return undefined;
	const href = canvasLinkHref(step);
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
	const only = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every(key => keys.includes(key));
	const finite = (value: unknown, min: number, max: number): boolean => isFiniteNumber(value) && value >= min && value <= max;
	if (value.flowStart !== undefined && (value.kind !== 'frame' || typeof value.flowStart !== 'string' || !value.flowStart.trim() || value.flowStart.length > 1024)) { invalid(); }
	for (const [key, options] of [['overflowDirection', ['none', 'horizontal', 'vertical', 'both']], ['scrollPosition', ['scroll', 'fixed', 'sticky']], ['layoutPositioning', ['auto', 'absolute']]] as const) { if (value[key] !== undefined && !(options as readonly unknown[]).includes(value[key])) { invalid(); } }
	if (value.overflowDirection !== undefined && value.kind !== 'frame') { invalid(); }
	let actionCount = 0;
	const parseActions = (value: unknown, depth: number): readonly InteractionStep[] => {
		if (!Array.isArray(value) || depth > 16 || value.length > 1000) { return invalid(); }
		return value.map(raw => {
			if (++actionCount > 1000 || !isRecord(raw) || !only(raw, ['action', 'destination', 'relative', 'url', 'transition', 'overlay', 'variableId', 'value', 'collectionId', 'modeId', 'branches', 'resetScroll']) || !isCanvasOption(raw.action, ['navigate', 'back', 'overlay', 'swap', 'close', 'url', 'changeTo', 'setVariable', 'setMode', 'conditional', 'scrollTo'])) { return invalid(); }
			const { transition, overlay } = raw;
			if (raw.relative !== undefined) {
				if (raw.action !== 'navigate' || !isRelativePage(raw.relative) || raw.destination !== undefined || raw.url !== undefined) invalid();
			} else if (raw.destination !== undefined || isCanvasOption(raw.action, ['navigate', 'overlay', 'swap', 'changeTo', 'scrollTo'])) {
				if (typeof raw.destination !== 'string' || !isUUID(raw.destination)) invalid();
			}
			if (raw.url !== undefined && (typeof raw.url !== 'string' || raw.url.length > 2048 || raw.url !== '' && !isInteractionUrl(raw.url)) || raw.action === 'url' && raw.url === undefined) { invalid(); }
			if (!isRecord(transition) || !only(transition, ['type', 'duration', 'easing', 'direction', 'spring']) || !isCanvasOption(transition.type, ['instant', 'dissolve', 'smart', 'moveIn', 'moveOut', 'push', 'slideIn', 'slideOut', 'scroll']) || !finite(transition.duration, 1, transition.easing === 'spring' ? 60000 : 10000) || !isCanvasOption(transition.easing, ['linear', 'easeIn', 'easeOut', 'easeInOut', 'spring']) || !isCanvasOption(transition.direction, ['left', 'right', 'top', 'bottom'])) { return invalid(); }
			if (raw.resetScroll !== undefined && (typeof raw.resetScroll !== 'boolean' || !isCanvasOption(raw.action, ['navigate', 'overlay', 'swap'])) || (raw.action === 'scrollTo' ? !isCanvasOption(transition.type, ['instant', 'scroll']) : transition.type === 'scroll')) { invalid(); }
			const spring = transition.spring;
			if (spring !== undefined && (!isRecord(spring) || !only(spring, ['mass', 'stiffness', 'damping', 'initialVelocity']) || !finite(spring.mass, 0.1, 100) || !finite(spring.stiffness, 1, 10000) || !finite(spring.damping, 0.1, 1000) || !finite(spring.initialVelocity, -100, 100)) || transition.easing === 'spring' && spring === undefined) { invalid(); }
			if (overlay !== undefined && (!isRecord(overlay) || !only(overlay, ['position', 'closeOutside', 'background']) || !isCanvasOption(overlay.position, ['center', 'topLeft', 'topRight', 'bottomLeft', 'bottomRight']) || typeof overlay.closeOutside !== 'boolean' || typeof overlay.background !== 'boolean')) { invalid(); }
			if (raw.variableId !== undefined && (typeof raw.variableId !== 'string' || !isUUID(raw.variableId)) || raw.collectionId !== undefined && (typeof raw.collectionId !== 'string' || !isUUID(raw.collectionId)) || raw.modeId !== undefined && (typeof raw.modeId !== 'string' || !isUUID(raw.modeId))) { invalid(); }
			if (raw.action === 'setVariable' && (typeof raw.variableId !== 'string' || !isUUID(raw.variableId) || raw.value === undefined) || raw.action === 'setMode' && (typeof raw.collectionId !== 'string' || !isUUID(raw.collectionId) || typeof raw.modeId !== 'string' || !isUUID(raw.modeId))) { invalid(); }
			const expression = raw.value === undefined ? undefined : readInteractionExpression(raw.value);
			let branches: InteractionStep['branches'];
			if (raw.branches !== undefined) {
				if (raw.action !== 'conditional' || !Array.isArray(raw.branches) || !raw.branches.length || raw.branches.length > 100) { return invalid(); }
				branches = raw.branches.map((branch, index, all) => {
					if (!isRecord(branch) || !only(branch, ['condition', 'actions']) || branch.condition === undefined && (index === 0 || index !== all.length - 1)) { return invalid(); }
					return { ...(branch.condition === undefined ? {} : { condition: readInteractionExpression(branch.condition) }), actions: parseActions(branch.actions, depth + 1) };
				});
			} else if (raw.action === 'conditional') { invalid(); }
			return { ...raw, ...(expression ? { value: expression } : {}), ...(branches ? { branches } : {}) } as unknown as InteractionStep;
		});
	};
	let interactions: CanvasInteraction[] | undefined;
	if (value.interactions !== undefined) {
		if (!Array.isArray(value.interactions) || value.interactions.length > maxCanvasInteractions) { return invalid(); }
		const ids = new Set<string>();
		interactions = value.interactions.map(raw => {
			if (!isRecord(raw) || !only(raw, ['id', 'trigger', 'actions', 'action', 'destination', 'delay', 'key', 'url', 'transition', 'overlay'])) { return invalid(); }
			if (typeof raw.id !== 'string' || !isUUID(raw.id) || ids.has(raw.id) || !isCanvasOption(raw.trigger, ['click', 'hover', 'press', 'drag', 'enter', 'leave', 'down', 'up', 'key', 'delay'])) { return invalid(); }
			ids.add(raw.id);
			if (raw.delay !== undefined && !finite(raw.delay, 1, 60000) || raw.trigger === 'delay' && raw.delay === undefined) { invalid(); }
			if (raw.key !== undefined && (typeof raw.key !== 'string' || !raw.key || raw.key.length > 64) || raw.trigger === 'key' && raw.key === undefined) { invalid(); }
			const { id, trigger, delay, key, actions, ...legacy } = raw;
			if (actions !== undefined && Object.keys(legacy).length) { invalid(); }
			actionCount = 0;
			const parsed = parseActions(actions ?? [legacy], 0);
			if (!parsed.length) { invalid(); }
			return { id, trigger, ...(delay === undefined ? {} : { delay }), ...(key === undefined ? {} : { key }), actions: parsed } as CanvasInteraction;
		});
	}
	return { ...Object.fromEntries(['overflowDirection', 'scrollPosition', 'layoutPositioning'].filter(key => value[key] !== undefined).map(key => [key, value[key]])), ...(interactions ? { interactions } : {}), ...(value.flowStart === undefined ? {} : { flowStart: value.flowStart as string }) };
}

function scrollTargets(shapes: readonly CanvasShape[], id: string): ReadonlySet<string | undefined> {
	const scope = interactionScrollScope(shapes, id);
	return new Set(scope ? flattenCanvasShapes([scope]).flatMap(shape => [shape.id, shape.sourceId]) : []);
}

/** Validate all actions in one pass. Only a scroll action needs its enclosing frame and descendants. */
export function validateCanvasInteractions(shapes: readonly CanvasShape[], ids: ReadonlySet<string>, variables: readonly CanvasVariable[]): void {
	const objects = flattenCanvasShapes(shapes);
	const targets = new Set(interactionFrames(shapes).map(frame => frame.id));
	const variants = new Set(objects.filter(shape => shape.kind === 'frame' && shape.component?.kind === 'main').map(shape => shape.id));
	for (const shape of objects) {
		if (shape.flowStart && !targets.has(shape.id)) invalid();
		let allowed: ReadonlySet<string | undefined> | undefined;
		for (const interaction of shape.interactions ?? []) {
			for (const action of flattenInteractionActions(interaction.actions)) {
				const { destination } = action;
				if (destination && ids.has(destination)) {
					if (action.action === 'scrollTo') {
						allowed ??= scrollTargets(shapes, shape.id);
						if (!allowed.has(destination)) invalid();
					} else if (action.action === 'changeTo' ? !variants.has(destination) :
						['navigate', 'overlay', 'swap'].includes(action.action) && !targets.has(destination)) invalid();
				}
				if (action.action === 'setVariable') {
					const type = interactionExpressionType(action.value!, variables);
					const variable = variables.find(item => item.id === action.variableId);
					if (type && variable && type !== variable.type && !(variable.type === 'color' && type === 'string' &&
						action.value!.kind === 'literal' && isCanvasColor(action.value!.value))) invalidInteractionExpression();
				}
				for (const branch of action.branches ?? []) {
					const type = branch.condition && interactionExpressionType(branch.condition, variables);
					if (type && type !== 'boolean') invalidInteractionExpression();
				}
			}
		}
	}
}

/** Deleting a target removes its wires in the same undo entry. Missing library targets stay inert. */
export function reconcileInteractionLinks(shapes: readonly CanvasShape[], previous: readonly CanvasShape[]): readonly CanvasShape[] {
	// Only surviving links and flow starts can require cleanup. Avoid building
	// both ID sets on each edit of a drawing without any references.
	const hasLinks = (shape: CanvasShape): boolean => !!shape.interactions || !!shape.flowStart
		|| (shape.kind === 'text' && !!shape.textRuns?.some(run => run.style.textLink))
		|| ((shape.kind === 'frame' || shape.kind === 'group') && shape.children.some(hasLinks));
	if (!shapes.some(hasLinks)) return shapes;
	const currentShapes = flattenCanvasShapes(shapes), previousShapes = flattenCanvasShapes(previous);
	const roots = new Set(interactionFrames(shapes).map(shape => shape.id));
	const targets = new Set([...roots, ...currentShapes.filter(shape => shape.kind === 'frame' && shape.component?.kind === 'main').map(shape => shape.id)]);
	const removed = new Set(previousShapes.filter(shape => shape.kind === 'frame' && (!shape.component || shape.component.kind === 'main') && !targets.has(shape.id)).map(shape => shape.id));
	const currentIds = new Set(currentShapes.map(shape => shape.id));
	const removedLayers = new Set(previousShapes.filter(shape => !currentIds.has(shape.id)).map(shape => shape.id));
	return mapCanvasShapes(shapes, shape => {
		let result = shape;
		if (shape.interactions) {
			let allowed: ReadonlySet<string | undefined> | undefined;
			result = {
				...result, interactions: shape.interactions.map(interaction => ({
					...interaction, actions: mapInteractionActions(interaction.actions, action => {
						if (!action.destination) { return action; }
						if ((action.action === 'scrollTo' ? removedLayers : removed).has(action.destination)) { return; }
						// Reparenting a target to another screen also removes the wire in this history entry.
						if (action.action !== 'scrollTo' || !currentIds.has(action.destination)) return action;
						allowed ??= scrollTargets(shapes, shape.id);
						return allowed.has(action.destination) ? action : undefined;
					})
				})).filter(interaction => interaction.actions.length)
			};
		}
		if (shape.kind === 'text' && shape.textRuns && removed.size) {
			const textRuns = shape.textRuns.map(run => {
				const id = run.style.textLink && frameIdFromHref(run.style.textLink);
				if (!id || !removed.has(id)) return run;
				const { textLink: _link, ...style } = run.style;
				return { ...run, style };
			});
			if (result.kind === 'text') result = { ...result, textRuns };
		}
		if (shape.flowStart && !roots.has(shape.id)) { const { flowStart: _flowStart, ...rest } = result; result = rest; }
		return result;
	});
}

export type InteractionValue = string | number | boolean;
export type InteractionOperator = '+' | '-' | '*' | '/' | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'and' | 'or';
export type InteractionExpression =
	| { readonly kind: 'literal'; readonly value: InteractionValue; }
	| { readonly kind: 'variable'; readonly id: string; }
	| { readonly kind: 'unary'; readonly operator: '-' | 'not'; readonly operand: InteractionExpression; }
	| { readonly kind: 'binary'; readonly operator: InteractionOperator; readonly left: InteractionExpression; readonly right: InteractionExpression; };
export const interactionOperatorPrecedence: Readonly<Record<InteractionOperator, number>> = { or: 1, and: 2, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6 };
export function invalidInteractionExpression(): never { throw new TypeError(localize('sessions.design.interactions.invalidExpression', 'Enter a valid expression with compatible values and operators.')); }

/** Persist identities, not variable names. Neither imported expressions nor typed input execute JavaScript. */
export function readInteractionExpression(value: unknown): InteractionExpression {
	let count = 0;
	const visit = (raw: unknown, depth: number): InteractionExpression => {
		if (!isRecord(raw) || ++count > 256 || depth > 32) { return invalidInteractionExpression(); }
		const only = (keys: readonly string[]): boolean => Object.keys(raw).every(key => keys.includes(key));
		if (raw.kind === 'literal' && only(['kind', 'value']) && (typeof raw.value === 'boolean' || isFiniteNumber(raw.value) || typeof raw.value === 'string' && raw.value.length <= 4096)) { return { kind: 'literal', value: raw.value as InteractionValue }; }
		if (raw.kind === 'variable' && only(['kind', 'id']) && typeof raw.id === 'string' && isUUID(raw.id)) { return { kind: 'variable', id: raw.id }; }
		if (raw.kind === 'unary' && only(['kind', 'operator', 'operand']) && (raw.operator === '-' || raw.operator === 'not')) { return { kind: 'unary', operator: raw.operator, operand: visit(raw.operand, depth + 1) }; }
		if (raw.kind === 'binary' && only(['kind', 'operator', 'left', 'right']) && typeof raw.operator === 'string' && Object.hasOwn(interactionOperatorPrecedence, raw.operator)) { return { kind: 'binary', operator: raw.operator as InteractionOperator, left: visit(raw.left, depth + 1), right: visit(raw.right, depth + 1) }; }
		return invalidInteractionExpression();
	};
	return visit(value, 0);
}

/** Missing library variables are unresolved; known type errors are rejected at the input boundary. */
export function interactionExpressionType(expression: InteractionExpression, variables: readonly CanvasVariable[]): CanvasVariableType | undefined {
	if (expression.kind === 'literal') { return typeof expression.value as 'string' | 'number' | 'boolean'; }
	if (expression.kind === 'variable') { return variables.find(variable => variable.id === expression.id)?.type; }
	if (expression.kind === 'unary') { const type = interactionExpressionType(expression.operand, variables); const expected = expression.operator === 'not' ? 'boolean' : 'number'; if (type && type !== expected) { invalidInteractionExpression(); } return expected; }
	const a = interactionExpressionType(expression.left, variables), b = interactionExpressionType(expression.right, variables);
	const requireTypes = (allowed: readonly CanvasVariableType[]): void => { if (a && !allowed.includes(a) || b && !allowed.includes(b)) { invalidInteractionExpression(); } };
	if (expression.operator === 'and' || expression.operator === 'or') { requireTypes(['boolean']); return 'boolean'; }
	if (expression.operator === '==' || expression.operator === '!=') { if (a && b && a !== b) { invalidInteractionExpression(); } return 'boolean'; }
	if (['<', '<=', '>', '>='].includes(expression.operator)) { requireTypes(['number']); return 'boolean'; }
	if (expression.operator === '+') { requireTypes(['number', 'string']); return a === 'string' || b === 'string' ? 'string' : a && b ? 'number' : undefined; }
	requireTypes(['number']); return 'number';
}
