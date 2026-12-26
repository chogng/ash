import { h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { isReducedMotion } from '../../../../../base/browser/ui/animations/animations.js';
import type { ObjectTree } from '../../../../../base/browser/ui/tree/objectTree.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import type { SessionListElement } from './sessionsListCommon.js';

interface ProjectChange {
	readonly from: number;
	readonly exiting?: HTMLElement;
}

function rowEnd(row: HTMLElement): number {
	return parseFloat(row.style.top) + parseFloat(row.style.height);
}

function projectRows(header: HTMLElement): HTMLElement[] {
	const rows: HTMLElement[] = [];
	const depth = Number(header.dataset.treeDepth);
	for (let row = header.nextElementSibling; isHTMLElement(row) && Number(row.dataset.treeDepth) > depth; row = row.nextElementSibling) {
		rows.push(row);
	}
	return rows;
}

// The list recycles removed rows synchronously. Keep only an inert visual copy.
function copyProjectRows(header: HTMLElement): HTMLElement {
	const copy = h(header.ownerDocument, 'div', { className: 'ash-sessions-list-virtual' });
	copy.inert = true;
	copy.setAttribute('aria-hidden', 'true');
	for (const row of projectRows(header)) copy.append(row.cloneNode(true));
	for (const node of copy.querySelectorAll('[id]')) node.removeAttribute('id');
	return copy;
}

/** Virtual rows are siblings. Reveal the children from the top and move the rows below
 * by the same distance, leaving the tree in charge of selection, focus and scrolling. */
export class SessionsListProjectMotion extends Disposable {
	private waiting = new Set<string>();
	private readonly changes = new Map<string, ProjectChange>();
	private readonly animations: Animation[] = [];
	private readonly running = new Map<string, ProjectChange>();

	constructor(private readonly tree: ObjectTree<SessionListElement>) {
		super();
		this._register(tree.onDidRenderRows(() => this.play()));
		this._register(tree.onDidScroll(() => this.stop()));
	}

	// The model already has the new expansion state. The DOM still has the previous rows.
	willRender(): void {
		const { element, model } = this.tree;
		this.changes.clear();
		if (typeof element.animate !== 'function' || isReducedMotion(element)) {
			this.waiting.clear();
			this.stop();
			return;
		}
		const waiting = this.waiting;
		this.waiting = new Set();
		const progress = this.animations[0]?.effect?.getComputedTiming().progress ?? 1;
		for (const header of element.querySelectorAll<HTMLElement>(':scope > .ash-sessions-list-subgroup-row')) {
			const id = header.dataset.treeId!;
			const node = model.getNode(id);
			if (node?.element.template !== 'project' || !node.collapsible) continue;
			const wasExpanded = header.dataset.treeExpanded === 'true' && !waiting.has(id);
			if (wasExpanded === !node.collapsed) continue;
			if (!node.collapsed && !node.children.length) {
				// Chat may fetch the first page only after opening the project.
				this.waiting.add(id);
				continue;
			}

			// A second press reverses from the visible fraction, including the easing.
			const previous = this.running.get(id);
			const target = wasExpanded ? 1 : 0;
			const from = previous ? previous.from + (target - previous.from) * progress : target;
			this.changes.set(id, { from, exiting: node.collapsed ? copyProjectRows(header) : undefined });
		}
		this.stop();
	}

	private play(): void {
		if (!this.changes.size) return;
		const { element } = this.tree;
		let shift = 0;
		const closing = Array.from(this.changes.values()).some(change => change.exiting);
		const timing = { duration: 150, easing: closing ? 'cubic-bezier(.165, .84, .44, 1)' : 'ease-out' };
		const rows = element.querySelectorAll<HTMLElement>(':scope > .ash-tree-row');
		for (let index = 0; index < rows.length; index++) {
			const row = rows[index];
			if (shift) this.animations.push(row.animate({ translate: [`0 ${shift}px`, '0 0'] }, timing));
			const id = row.dataset.treeId!;
			const change = this.changes.get(id);
			if (!change) continue;
			const { from, exiting } = change;
			const children = exiting ? Array.from(exiting.children).filter(isHTMLElement) : projectRows(row);
			if (!children.length) continue;
			this.running.set(id, change);
			const start = parseFloat(children[0].style.top);
			const height = rowEnd(children[children.length - 1]) - start;
			const to = exiting ? 0 : 1;
			if (exiting) element.append(exiting);
			// When several projects fold together, copies still have their old list offsets.
			const top = rowEnd(row);
			for (const child of children) {
				const offset = rowEnd(child) - start;
				if (exiting) child.style.top = `${top + parseFloat(child.style.top) - start}px`;
				const frame = (amount: number, translate: number) => ({
					opacity: amount,
					translate: `0 ${translate}px`,
					clipPath: `inset(0 0 ${offset - height * amount}px)`,
				});
				this.animations.push(child.animate([frame(from, shift), frame(to, 0)], { ...timing, fill: 'both' }));
			}
			shift += (from - to) * height;
			if (!exiting) index += children.length;
		}
		this.changes.clear();
		const first = this.animations[0];
		if (first) first.onfinish = () => this.stop();
	}

	private stop(): void {
		for (const animation of this.animations) {
			animation.onfinish = null;
			animation.cancel();
		}
		this.animations.length = 0;
		for (const change of this.running.values()) change.exiting?.remove();
		this.running.clear();
	}

	protected override disposeCore(): void {
		this.stop();
		super.disposeCore();
	}
}
