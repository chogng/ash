import { Separator, type IAction } from '../../../common/actions.js';
import type { IToolBarResponsiveBehaviorOptions } from './toolbar.js';

/** Indices belong to the original primary list, so a state refresh can reuse the fit with fresh actions. */
export interface ToolbarFit {
	readonly primary: number[];
	readonly overflow: number[];
	readonly moreIndex: number;
	readonly shrinkable: Map<number, number>;
	readonly reservedWidth?: number;
}

/** Natural widths are measured once, in primary / More / trailing order. A missing width means display:none. */
export function fitActions(
	actions: readonly IAction[],
	widths: readonly (number | undefined)[],
	availableWidth: number,
	gap: number,
	hasSecondary: boolean,
	position: number,
	options: IToolBarResponsiveBehaviorOptions,
): ToolbarFit {
	const candidates: number[] = [];
	const minimum = new Map<number, number>();
	for (const [index, action] of actions.entries()) {
		if (action.id === Separator.ID || widths[index] === undefined) continue;
		candidates.push(index);
		if (options.kind) {
			minimum.set(index, Math.max(0, options.getActionMinWidth?.(action) ?? options.actionMinWidth ?? 20));
		}
	}
	const minItems = Math.max(0, Math.trunc(options.minItems ?? 0));
	if (options.overflowFrom !== 'start') candidates.reverse();
	if (!minItems && options.overflowsLast) {
		const last = options.overflowsLast;
		candidates.sort((a, b) => Number(last(actions[a])) - Number(last(actions[b])));
	}
	const trailing = widths.slice(actions.length + 1).filter(width => width !== undefined);
	const moreWidth = widths[actions.length] ?? 0;

	function project(count: number) {
		const removed = new Set(candidates.slice(0, count));
		const showMore = hasSecondary || count > 0;
		const primary: number[] = [];
		const overflow: number[] = [];
		let moreIndex = -1;
		let divider: number | undefined;
		let menuDivider: number | undefined;
		let groupStarted = false;
		let lastVisible: number | undefined;
		for (const [index, action] of actions.entries()) {
			if (showMore && index === position) {
				moreIndex = primary.length;
				divider = undefined;
				groupStarted = false;
			}
			if (action.id === Separator.ID) {
				if (groupStarted && widths[index] !== undefined) divider ??= index;
				if (overflow.length) menuDivider ??= index;
			} else if (widths[index] === undefined) {
				// Leave style-hidden controls mounted so a later layout can observe them.
				primary.push(index);
			} else if (removed.has(index)) {
				if (menuDivider !== undefined) overflow.push(menuDivider);
				menuDivider = undefined;
				overflow.push(index);
			} else {
				if (divider !== undefined) primary.push(divider);
				divider = undefined;
				groupStarted = true;
				lastVisible = index;
				primary.push(index);
			}
		}
		if (showMore && moreIndex < 0) moreIndex = primary.length;
		const shrinkable = new Map<number, number>();
		let width = trailing.reduce((total, value) => total + value, 0) + (showMore ? moreWidth : 0);
		let slots = trailing.length + Number(showMore);
		for (const index of primary) {
			const natural = widths[index];
			if (natural === undefined) continue;
			const min = options.kind === 'all' || lastVisible === index ? minimum.get(index) : undefined;
			if (min !== undefined) shrinkable.set(index, min);
			width += min ?? natural;
			slots++;
		}
		return { primary, overflow, moreIndex, shrinkable, width: width + Math.max(0, slots - 1) * gap };
	}

	const allow = options.allowOverflow;
	const canOverflow = typeof allow === 'function' ? allow() : allow !== false;
	let limit = canOverflow ? Math.max(0, candidates.length - minItems) : 0;
	let reservedWidth: number | undefined;
	if (minItems > 0) {
		const required = project(limit).width;
		if (options.reserveMinWidth !== false) reservedWidth = required;
		else if (canOverflow && required > availableWidth) limit = candidates.length;
	}
	let fit = project(0);
	for (let count = 1; count <= limit && fit.width > availableWidth; count++) fit = project(count);
	return { ...fit, reservedWidth };
}
