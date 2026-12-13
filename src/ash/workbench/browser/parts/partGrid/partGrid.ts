import './media/partGrid.css';
import { Dimension, h, isHTMLElement, type IDimension } from '../../../../base/browser/dom.js';
import { Orientation, SplitView, type IView } from '../../../../base/browser/ui/splitview/splitview.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { EditorPartInPartGridContext, EditorPartMovableContext } from '../../../common/contextkeys.js';
import type { IPartGridCellState, PartGridEdge } from '../../../common/partGrid.js';
import { PART_GRID_CLASS } from '../editor/partGridClass.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import type { IEditorGroupView } from '../editor/editor.js';
import type { IEditorPart } from '../editor/editorPart.js';
import { PartGridDropTarget } from './partGridDnd.js';
import { PartGridCardDrag } from './partGridCardDrag.js';
import { PartGridMotion } from './partGridMotion.js';


export interface PartGridLocation {
	readonly edge: PartGridEdge;
	readonly reference?: IEditorPart;
}

function horizontal(edge: PartGridEdge): boolean {
	return edge === 'left' || edge === 'right';
}

export interface IPartGridPartFactory {
	readonly accepts: (input: IResourceEditorInput) => boolean;
	readonly reportError: (error: unknown) => void;
	createPart(): IEditorPart;
	removeIfEmpty(part: IEditorPart): void;
}

export interface IPartGridView {
	readonly element: HTMLElement;
	readonly minimumWidth: number;
	readonly minimumHeight: number;
	readonly onDidChange?: Event<number | undefined>;
	layout(dimension: IDimension): void;
}

interface EdgeCell extends PartGridLocation {
	size: number;
}

/** The host arranges its fixed cells. Moving an outer part keeps the inner splits and their sizes alive. */
export class PartGrid extends Disposable {
	private static readonly owners = new WeakMap<IEditorPart, PartGrid>();
	private readonly center = this._register(new DisposableStore());
	private readonly outer = this._register(new DisposableStore());
	private readonly members = this._register(new DisposableMap<IEditorPart, DisposableStore>());
	private readonly dropTarget = this._register(new MutableDisposable<PartGridDropTarget>());
	private readonly edges = new Map<IEditorPart, EdgeCell>();
	private readonly transferring = new Set<IEditorGroupView>();
	private readonly motion = this._register(new PartGridMotion());
	private factory?: IPartGridPartFactory;
	private content!: IPartGridView;
	private root!: IPartGridView;
	private dimension = new Dimension(0, 0);
	readonly element: HTMLElement;

	constructor(container: HTMLElement, private readonly contextKeys: IContextKeyService) {
		super();
		this.element = h(container.ownerDocument, 'div', { className: PART_GRID_CLASS });
		container.append(this.element);
		this._register(toDisposable(() => {
			this.edges.clear();
			this.element.remove();
		}));
		this._register(new PartGridCardDrag(this));
	}

	static findPart(part: IEditorPart): PartGrid | undefined { return this.owners.get(part); }
	get createdParts(): readonly IEditorPart[] { return [...this.edges.keys()]; }

	setPartFactory(factory: IPartGridPartFactory): void {
		this.factory = factory;
		this.dropTarget.value = new PartGridDropTarget(this, factory);
	}

	private registerPart(part: IEditorPart): void {
		if (this.members.has(part)) return;
		const lifetime = this.members.set(part, new DisposableStore());
		PartGrid.owners.set(part, this);
		const context = this.contextKeys.getContextKeyService(part.domNode);
		const scope = context === this.contextKeys ? lifetime.add(context.createScoped(part.domNode)) : context;
		const member = EditorPartInPartGridContext.bindTo(scope);
		const movable = EditorPartMovableContext.bindTo(scope);
		member.set(true);
		movable.set(this.edges.has(part));
		lifetime.add(toDisposable(() => {
			PartGrid.owners.delete(part);
			delete part.domNode.dataset.partGridEdge;
			member.reset();
			movable.reset();
		}));
	}

	partCell(part: IEditorPart): IPartGridView {
		this.registerPart(part);
		return { element: part.domNode, minimumWidth: 120, minimumHeight: 119, layout: size => part.layout(size) };
	}

	arrange(build: () => IPartGridView): void {
		this.rebuild(() => {
			this.center.clear();
			this.content = build();
		});
	}

	layout(width: number, height: number): void {
		this.dimension = new Dimension(width, height);
		this.root.layout(this.dimension);
	}

	createState<T>(save: (part: IEditorPart) => T): IPartGridCellState<T>[] {
		const indices = new Map<IEditorPart, number>();
		const result: IPartGridCellState<T>[] = [];
		for (const [part, { edge, size, reference }] of this.edges) {
			if (!part.groups.some(group => group.inputs.length)) continue;
			indices.set(part, result.length);
			result.push({ edge, size, reference: reference && indices.get(reference), editors: save(part) });
		}
		return result;
	}

	async restore<T>(state: readonly IPartGridCellState<T>[], restore: (part: IEditorPart, editors: T) => Promise<void>): Promise<void> {
		const factory = this.factory;
		if (!factory) throw new Error('Restoring a part grid requires its part factory');
		const restored: IEditorPart[] = [];
		for (const saved of state) {
			if (this.isDisposed) return;
			const reference = saved.reference === undefined ? undefined : restored[saved.reference];
			const part = factory.createPart();
			this.addPart(part, {
				edge: saved.edge, reference: reference && this.edges.has(reference) ? reference : undefined,
			}, saved.size);
			restored.push(part);
			try { await restore(part, saved.editors); }
			finally { if (!this.isDisposed) factory.removeIfEmpty(part); }
		}
	}

	addPart(part: IEditorPart, location: PartGridLocation, size: number): void {
		this.edges.set(part, { ...location, size });
		this.registerPart(part);
		part.domNode.dataset.partGridEdge = location.edge;
		this.rebuild();
	}

	/** The innermost sibling takes the removed leaf's place. Keep parents before children for restoration. */
	private detach(part: IEditorPart): void {
		const entries = [...this.edges];
		const replacement = entries.find(([, cell]) => cell.reference === part)?.[0];
		if (!replacement) {
			this.edges.delete(part);
			return;
		}
		this.edges.clear();
		for (const [other, cell] of entries) {
			if (other === replacement) continue;
			if (other === part) {
				this.edges.set(replacement, cell);
				replacement.domNode.dataset.partGridEdge = cell.edge;
			} else {
				this.edges.set(other, cell.reference === part ? { ...cell, reference: replacement } : cell);
			}
		}
	}

	removeCell(part: IEditorPart): void {
		if (!this.edges.has(part)) return;
		this.detach(part);
		this.members.deleteAndDispose(part);
		this.rebuild();
	}

	private initialSize({ edge, reference }: PartGridLocation): number {
		const surface = reference?.domNode ?? this.element;
		return (horizontal(edge) ? surface.clientWidth : surface.clientHeight) / (reference ? 2 : 3);
	}

	moveCell(part: IEditorPart, location: PartGridLocation): void {
		const previous = this.edges.get(part);
		if (!previous || location.reference === part || (location.reference && !this.edges.has(location.reference))) return;
		if (previous.edge === location.edge && previous.reference === location.reference && this.createdParts.at(-1) === part) return;
		const size = !location.reference && !previous.reference && horizontal(previous.edge) === horizontal(location.edge)
			? previous.size : this.initialSize(location);
		this.motion.run(this.createdParts.map(cell => cell.domNode), () => {
			this.detach(part);
			this.addPart(part, location, size);
		});
	}

	async mergeCell(part: IEditorPart, targetPart: IEditorPart): Promise<void> {
		const factory = this.factory;
		if (!factory || part === targetPart || !this.edges.has(part) || !this.edges.has(targetPart)) return;
		const groups = part.groups;
		if (groups.some(group => this.transferring.has(group))) return;
		const target = targetPart.activeGroup;
		const transfers = groups.flatMap(group => group.inputs.map(input => ({ group, input, target })));
		if (!transfers.length || transfers.some(({ input }) => !factory.accepts(input))) return;
		for (const group of groups) this.transferring.add(group);
		try {
			await movePartEditors(transfers);
			target.focus();
		} catch (error) {
			factory.reportError(error);
		} finally {
			for (const group of groups) this.transferring.delete(group);
			factory.removeIfEmpty(part);
		}
	}

	isTransferring(group: IEditorGroupView): boolean { return this.transferring.has(group); }

	async moveEditorsIntoNewPart(location: PartGridLocation, source: IEditorGroupView, inputs: readonly IResourceEditorInput[], copy = false): Promise<void> {
		const factory = this.factory;
		if (!factory || this.isDisposed || this.transferring.has(source) || !inputs.length || !inputs.every(input => source.inputs.includes(input) && factory.accepts(input))) return;
		if (location.reference && !this.edges.has(location.reference)) return;
		const part = factory.createPart();
		this.addPart(part, location, this.initialSize(location));
		const target = part.activeGroup;
		const sourcePart = this.createdParts.find(candidate => candidate.groups.includes(source));
		this.transferring.add(source);
		try {
			if (copy) {
				for (const input of inputs) {
					const preferredEditorId = source.editors.find(editor => editor.input === input)?.paneId;
					const copied = input.copy?.() ?? input;
					await target.openEditor(copied, { pinned: true, preferredEditorId });
					target.restoreEditorViewState(copied, source.saveEditorViewState(input));
				}
			} else {
				await movePartEditors(inputs.map(input => ({ group: source, input, target })));
			}
			target.focus();
		} finally {
			this.transferring.delete(source);
			factory.removeIfEmpty(part);
			if (sourcePart) factory.removeIfEmpty(sourcePart);
		}
	}

	async moveActiveEditor(part: IEditorPart, edge: PartGridEdge, toWindowEdge: boolean): Promise<void> {
		if (!this.members.has(part)) return;
		const group = part.activeGroup;
		const input = group.activeInput;
		if (!input) return;
		const reference = !toWindowEdge && this.edges.has(part) ? part : undefined;
		const inputs = group.selectedInputs.includes(input) ? group.selectedInputs : [input];
		await this.moveEditorsIntoNewPart({ edge, reference }, group, inputs);
	}

	private rebuild(update?: () => void): void {
		const focused = this.element.ownerDocument.activeElement;
		const restoreFocus = isHTMLElement(focused) && this.element.contains(focused);
		this.outer.clear();
		this.element.replaceChildren();
		update?.();
		// Assemble children first, then size outer splits before their descendants.
		const cells = new Map<IEditorPart | undefined, IPartGridView>();
		const layouts: { split: SplitView; index: number; entry: EdgeCell; }[] = [];
		const children = new Map<IEditorPart | undefined, IEditorPart[]>();
		for (const [part, entry] of this.edges) {
			const siblings = children.get(entry.reference) ?? [];
			siblings.push(part);
			children.set(entry.reference, siblings);
		}
		for (const reference of [undefined, ...this.edges.keys()].reverse()) {
			let root = reference ? this.partCell(reference) : this.content;
			for (const part of children.get(reference) ?? []) {
				const entry = this.edges.get(part)!;
				const cell = cells.get(part)!;
				const leading = entry.edge === 'left' || entry.edge === 'top';
				const orientation = horizontal(entry.edge) ? Orientation.HORIZONTAL : Orientation.VERTICAL;
				const branch = this.split(orientation, leading ? cell : root, leading ? root : cell, 'ash-part-grid-edge-split', this.outer);
				const index = leading ? 0 : 1;
				this.outer.add(branch.split.onDidSashChange(() => { entry.size = branch.split.getViewLayoutSize(index); }));
				layouts.push({ split: branch.split, index, entry });
				root = branch.cell;
			}
			cells.set(reference, root);
		}
		this.root = cells.get(undefined)!;
		this.element.append(this.root.element);
		this.root.layout(this.dimension);
		for (const { split, index, entry } of layouts.reverse()) split.resizeView(index, entry.size);
		if (restoreFocus && focused.isConnected) focused.focus({ preventScroll: true });
	}

	split(orientation: Orientation, leading: IPartGridView, trailing: IPartGridView, className: string, lifetime = this.center) {
		const horizontal = orientation === Orientation.HORIZONTAL;
		const element = h(this.element.ownerDocument, 'div', { className: 'ash-part-grid-split ' + className });
		const split = lifetime.add(new SplitView(element, { orientation, styles: { separatorBorder: 'var(--ash-border)' } }));
		for (const cell of [leading, trailing]) {
			const view: IView = {
				element: cell.element,
				get minimumSize() { return horizontal ? cell.minimumWidth : cell.minimumHeight; },
				maximumSize: Infinity,
				onDidChange: cell.onDidChange ?? Event.None,
				layout: (size, _offset, cross) => cell.layout(horizontal ? new Dimension(size, cross) : new Dimension(cross, size)),
			};
			split.addView(view, { type: 'distribute' });
		}
		const cell = {
			element,
			get minimumWidth() { return horizontal ? split.minimumSize : Math.max(leading.minimumWidth, trailing.minimumWidth); },
			get minimumHeight() { return horizontal ? Math.max(leading.minimumHeight, trailing.minimumHeight) : split.minimumSize; },
			layout: ({ width, height }: IDimension) => split.layout(horizontal ? width : height, horizontal ? height : width),
		};
		return { split, cell };
	}
}

export async function movePartEditors(transfers: { group: IEditorGroupView; input: IResourceEditorInput; target: IEditorGroupView; }[]): Promise<void> {
	const moved: { entry: typeof transfers[number]; index: number; }[] = [];
	try {
		for (const entry of transfers) {
			const index = entry.group.inputs.indexOf(entry.input);
			await entry.group.moveEditorTo(entry.input, entry.target, entry.target.inputs.length);
			moved.push({ entry, index });
		}
	} catch (error) {
		for (const { entry: { group, input, target }, index } of moved.reverse()) {
			await target.moveEditorTo(input, group, index);
		}
		throw error;
	}
}
