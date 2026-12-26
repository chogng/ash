import './media/part.css';
import { Dimension, h, type IDimension } from '../../base/browser/dom.js';
import { Emitter, type Event } from '../../base/common/event.js';
import { toDisposable } from '../../base/common/lifecycle.js';
import type { IPositionedRectangle } from '../../base/browser/geometry.js';
import type { ISerializableView, LayoutPriority } from '../../base/browser/ui/grid/grid.js';
import { NO_GRID_EDGE_INSETS, type IGridEdgeInsets } from './parts/partGrid/partGridGap.js';
import type { WorkbenchPartId } from '../services/layout/browser/layoutService.js';
import type { IThemeService } from '../../platform/theme/common/themeService.js';
import type { IStorageService } from '../../platform/storage/common/storage.js';
import { Component } from '../common/component.js';
import type { IBoundarySashes } from '../../base/browser/ui/sash/sash.js';

export interface IPartOptions {
	/** Total horizontal border width, supplied by the Part's presentation owner. */
	readonly borderWidth?: () => number;
}

export interface ILayoutContentResult {
	readonly contentSize: IDimension;
}

/**
 * Base class for a persistent visual region in the browser workbench shell.
 *
 * Parts own their layout constraints. WorkbenchLayout decides topology and
 * delegates the resulting pixel dimensions through `layout`.
 */
export abstract class Part extends Component {
	readonly domNode: HTMLElement;
	protected readonly titleDomNode: HTMLDivElement;
	protected readonly contentDomNode: HTMLDivElement;
	private readonly _onDidChangeConstraints = this._register(new Emitter<void>());

	readonly onDidChangeConstraints: Event<void> =
		this._onDidChangeConstraints.event;

	protected constructor(
		container: HTMLElement,
		id: string,
		themeService: IThemeService,
		storageService: IStorageService,
		private readonly partOptions: IPartOptions = {},
	) {
		super(id, themeService, storageService);
		const ownerDocument = container.ownerDocument;
		const domNode = h(ownerDocument, 'section');
		this.domNode = domNode;
		this._register(toDisposable(() => domNode.remove()));
		domNode.className = `ash-workbench-part ash-workbench-${id}`;
		domNode.dataset.part = id;
		this.titleDomNode = h(ownerDocument, 'div');
		this.titleDomNode.className = 'ash-workbench-part-title';
		this.contentDomNode = h(ownerDocument, 'div');
		this.contentDomNode.className = 'ash-workbench-part-content';
		domNode.append(this.titleDomNode, this.contentDomNode);
		container.append(domNode);
	}

	get minimumWidth(): number { return 0; }
	get maximumWidth(): number { return Number.POSITIVE_INFINITY; }
	get minimumHeight(): number { return 0; }
	get maximumHeight(): number { return Number.POSITIVE_INFINITY; }
	get preferredWidth(): number | undefined { return undefined; }

	layout(_dimension: IDimension): void { }

	/** Grid owns these separators; subclasses may attach presentation for the current boundaries. */
	setBoundarySashes(_sashes: IBoundarySashes): void { }

	/** Converts Grid border-box dimensions without measuring DOM after Grid writes. */
	protected layoutContents(width: number, height: number): ILayoutContentResult {
		const borderWidth = this.partOptions.borderWidth?.() ?? 0;
		return { contentSize: new Dimension(Math.max(0, width - borderWidth), Math.max(0, height)) };
	}

	setVisible(visible: boolean): void {
		this.domNode.hidden = !visible;
	}

	/** Notifies the runtime layout after a subclass changes its constraints. */
	protected notifyConstraintsChanged(): void {
		this._onDidChangeConstraints.fire();
	}
}

interface PartViewOptions {
	/** Whether the hosting Grid may snap this Part closed through its Sash. */
	readonly snap?: boolean;
	readonly priority?: () => LayoutPriority;
	/** Apply padding inside the Part when its surface extends under an overlay. */
	readonly insetTarget?: 'frame' | 'part';
}

/** Adapts one Workbench Part to the generic Grid view contract. */
export class PartView<TPartId extends string = WorkbenchPartId> implements ISerializableView {
	readonly frame: HTMLDivElement;
	readonly snap: boolean;
	private frameInsets = NO_GRID_EDGE_INSETS;

	constructor(
		readonly partId: TPartId,
		readonly part: Part,
		private readonly options: PartViewOptions = {},
	) {
		const frame = h(part.domNode.ownerDocument, 'div');
		this.frame = frame;
		frame.className = 'ash-workbench-part-frame';
		frame.append(part.domNode);
		this.snap = options.snap === true;
	}

	get element(): HTMLElement {
		return this.frame;
	}

	get priority(): LayoutPriority | undefined {
		return this.options.priority?.();
	}

	get minimumWidth(): number {
		return this.part.minimumWidth + this.frameInsets.left + this.frameInsets.right;
	}

	get maximumWidth(): number {
		return this.part.maximumWidth + this.frameInsets.left + this.frameInsets.right;
	}

	get minimumHeight(): number {
		return this.part.minimumHeight + this.frameInsets.top + this.frameInsets.bottom;
	}

	get maximumHeight(): number {
		return this.part.maximumHeight + this.frameInsets.top + this.frameInsets.bottom;
	}

	get preferredWidth(): number | undefined {
		const width = this.part.preferredWidth;
		return width === undefined ? undefined : width + this.frameInsets.left + this.frameInsets.right;
	}

	get onDidChange(): Event<void> {
		return this.part.onDidChangeConstraints;
	}

	layout(bounds: IPositionedRectangle): void {
		this.part.layout(this.getContentSize(bounds));
	}

	/** Nested hosts use the same inset calculation as the Part they are mounted inside. */
	getContentSize(dimension: IDimension): Dimension {
		return new Dimension(
			Math.max(0, dimension.width - this.frameInsets.left - this.frameInsets.right),
			Math.max(0, dimension.height - this.frameInsets.top - this.frameInsets.bottom),
		);
	}

	setVisible(visible: boolean): void {
		this.part.setVisible(visible);
	}

	setBoundarySashes(sashes: IBoundarySashes): void {
		this.part.setBoundarySashes(sashes);
	}

	setFrameInsets(insets: IGridEdgeInsets): void {
		if (
			this.frameInsets.top === insets.top &&
			this.frameInsets.right === insets.right &&
			this.frameInsets.bottom === insets.bottom &&
			this.frameInsets.left === insets.left
		) {
			return;
		}
		this.frameInsets = insets;
		const target = this.options.insetTarget === 'part' ? this.part.domNode : this.frame;
		target.style.paddingTop = `${insets.top}px`;
		target.style.paddingRight = `${insets.right}px`;
		target.style.paddingBottom = `${insets.bottom}px`;
		target.style.paddingLeft = `${insets.left}px`;
	}

	toJSON(): TPartId {
		return this.partId;
	}
}
