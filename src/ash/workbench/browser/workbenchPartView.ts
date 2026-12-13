import { NO_GRID_EDGE_INSETS, type IGridEdgeInsets } from './parts/partGrid/partGridGap.js';
import { h } from '../../base/browser/dom.js';
import { Dimension } from '../../base/browser/dom.js';
import { type IPositionedRectangle } from '../../base/browser/geometry.js';
import type { Event } from '../../base/common/event.js';
import type { WorkbenchPartId } from '../services/layout/browser/layoutService.js';
import type { Part } from './part.js';
import type { IBoundarySashes } from '../../base/browser/ui/sash/sash.js';
import type { LayoutPriority } from '../../base/browser/ui/splitview/splitview.js';

export interface WorkbenchPartViewOptions {
	/** Whether the hosting Grid may snap this Part closed through its Sash. */
	readonly snap?: boolean;
	readonly priority?: () => LayoutPriority;
	/** Apply padding inside the Part when its surface extends under an overlay. */
	readonly insetTarget?: 'frame' | 'part';
}

/** Adapts one Workbench Part to the generic Grid view contract. */
export class WorkbenchPartView<TPartId extends string = WorkbenchPartId> {
	readonly frame: HTMLDivElement;
	readonly snap: boolean;
	private frameInsets = NO_GRID_EDGE_INSETS;

	constructor(
		readonly partId: TPartId,
		readonly part: Part,
		private readonly options: WorkbenchPartViewOptions = {},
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
	getContentSize(dimension: { readonly width: number; readonly height: number; }): Dimension {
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
