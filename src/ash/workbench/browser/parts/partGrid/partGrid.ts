import './media/partGrid.css';
import { Dimension, h, isHTMLElement } from '../../../../base/browser/dom.js';
import { Orientation, SerializableGrid, type GridNodeDescriptor, type ISerializableView } from '../../../../base/browser/ui/grid/grid.js';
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

type PartDescriptor = GridNodeDescriptor<ISerializableView> & { orientation?: Orientation; };

interface EdgeCell extends PartGridLocation {
	size: number;
}

/** The host arranges its fixed cells. Moving an outer part keeps the inner splits and their sizes alive. */
export class PartGrid extends Disposable {
	private static readonly owners = new WeakMap<IEditorPart, PartGrid>();
	private readonly outer = this._register(new DisposableStore());
	private readonly members = this._register(new DisposableMap<IEditorPart, DisposableStore>());
	private readonly dropTarget = this._register(new MutableDisposable<PartGridDropTarget>());
	private readonly edges = new Map<IEditorPart, EdgeCell>();
	private readonly transferring = new Set<IEditorGroupView>();
	private readonly motion = this._register(new PartGridMotion());
	private factory?: IPartGridPartFactory;
	private content!: ISerializableView;
	private root!: SerializableGrid<ISerializableView>;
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

	partCell(part: IEditorPart): ISerializableView {
		this.registerPart(part);
		return {
			element: part.domNode,
			onDidChange: Event.None,
			minimumWidth: 120, minimumHeight: 119,
			maximumWidth: Infinity, maximumHeight: Infinity,
			layout: (width, height) => part.layout(new Dimension(width, height)),
			setBoundarySashes: sashes => part.setBoundarySashes?.(sashes),
			toJSON: () => part.groups.map(group => group.id),
		};
	}

	arrange(build: () => ISerializableView): void {
		this.rebuild(build);
	}

	layout(width: number, height: number): void {
		this.dimension = new Dimension(width, height);
		this.root.layout(width, height);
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

	private rebuild(build?: () => ISerializableView): void {
		const focused = this.element.ownerDocument.activeElement;
		const restoreFocus = isHTMLElement(focused) && this.element.contains(focused);
		this.outer.clear();
		if (build) this.content = build();
		const cells = new Map<IEditorPart, ISerializableView>();
		const children = new Map<IEditorPart | undefined, IEditorPart[]>();
		for (const [part, entry] of this.edges) {
			cells.set(part, this.partCell(part));
			const siblings = children.get(entry.reference) ?? [];
			siblings.push(part);
			children.set(entry.reference, siblings);
		}

		// Each new edge wraps the previous arrangement. Combine consecutive cuts on
		// the same axis so a single Grid branch owns all their boundaries.
		const describe = (reference: IEditorPart | undefined, width: number, height: number, size: number,
			count = children.get(reference)?.length ?? 0): PartDescriptor => {
			if (!count) return { data: reference ? cells.get(reference)! : this.content, size };
			const part = children.get(reference)![count - 1]!;
			const entry = this.edges.get(part)!;
			const row = horizontal(entry.edge);
			const orientation = row ? Orientation.HORIZONTAL : Orientation.VERTICAL;
			const remainder = Math.max(0, (row ? width : height) - entry.size);
			const edge = describe(part, row ? entry.size : width, row ? height : entry.size, entry.size);
			const inner = describe(reference, row ? remainder : width, row ? height : remainder, remainder, count - 1);
			const leading = entry.edge === 'top' || entry.edge === 'left';
			const ordered = leading ? [edge, inner] : [inner, edge];
			return {
				orientation, size,
				groups: ordered.flatMap(node => 'groups' in node && node.orientation === orientation ? node.groups : [node]),
			};
		};
		const { width, height } = this.dimension;
		const root = describe(undefined, width, height, width);
		const grid = this.root = this.outer.add(SerializableGrid.from<ISerializableView>({
			orientation: root.orientation ?? Orientation.HORIZONTAL, groups: 'groups' in root ? root.groups : [root],
		}, {
			proportionalLayout: false, styles: { separatorBorder: 'var(--ash-border)' },
		}));
		this.element.append(grid.element);
		if (this.edges.size) grid.element.classList.add('ash-part-grid-edge-split');
		const saveSizes = () => {
			// A persisted edge includes any parts docked to that edge. Fold the
			// children into their parent in reverse insertion order.
			const sizes = new Map([...cells].map(([part, view]) => [part, { ...grid.getViewSize(view) }]));
			for (const [part, entry] of [...this.edges].reverse()) {
				const axis = horizontal(entry.edge) ? 'width' : 'height';
				entry.size = sizes.get(part)![axis];
				if (entry.reference) sizes.get(entry.reference)![axis] += entry.size;
			}
		};
		this.outer.add(grid.onDidSashChange(saveSizes));
		this.outer.add(grid.onDidSashReset(saveSizes));
		if (width || height) grid.layout(width, height);
		if (restoreFocus && focused.isConnected) focused.focus({ preventScroll: true });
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
