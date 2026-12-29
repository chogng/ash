import type { IDimension } from '../../base/browser/dom.js';
import { Orientation } from '../../base/browser/ui/sash/sash.js';
import { clamp } from '../../base/common/numbers.js';
import type { IEditorGroupViewOptions } from '../../workbench/browser/parts/editor/editor.js';
import { EditorInputCapabilities, type IResourceEditorInput } from '../../workbench/common/editor.js';
import type { EditorLayoutNode, EditorWorkingSetLayout } from '../../workbench/services/editor/common/editorWorkingSet.js';
import type { SessionsDetailsPosition } from '../../workbench/services/sessions/common/configuration.js';

/** Agent Window opts in here. Workbench and the standalone IDE retain their own group defaults. */
export const agentWindowEditorGroupOptions = {
	minimumWidth: 280,
	showHeader: true,
	showEditorToolbar: true,
	overlayTabClose: true,
	tabOverflow: 'menu',
	// Reserve a readable active tab at the caption edge. Its rendered width
	// still follows the label and the space shared with its siblings.
	separateTabRow: {
		minimumHostedTabWidth: height => 136 * height / 28,
		hostedActionsWidth({ style, button, layout, editor, split }) {
			// Panel and group maximize share a single slot. Reserve the hosted
			// padding and separator even when measuring a local strip.
			const size = (token: string) => parseFloat(style.getPropertyValue(token)) || 0;
			const group = layout || (split ? button : 0);
			const commands = editor === undefined ? 0 : (editor || button) + size('--ash-spacing-size80');
			const separator = commands && group ? size('--ash-strokeThickness') : 0;
			return commands + separator + (group ? group + size('--ash-spacing-size40') : 0);
		},
	},
} satisfies IEditorGroupViewOptions;

export const agentWindowEditorGridOptions = { preserveSplitWeights: true } as const;

/** Reuse the source group when a split moves all its tabs. A mixed copy still moves singletons. */
export function planEditorTransfer(source: readonly IResourceEditorInput[], selection: readonly IResourceEditorInput[], copy: boolean) {
	const selected = new Set(selection);
	const remaining = source.filter(input => !selected.has(input) || (copy && !((input.capabilities ?? EditorInputCapabilities.None) & EditorInputCapabilities.Singleton)));
	// Drops open the selection in source order, even when the drag started on a later tab.
	const incoming = source.length ? source.filter(input => selected.has(input)) : selection;
	return { moveGroup: !copy && source.length > 0 && !remaining.length, remaining, incoming };
}

const minimumConversationOnSplit = 320;
const columnRestoreMargin = 40;

type HorizontalBounds = Pick<DOMRect, 'left' | 'right'>;

export interface EditorColumn {
	readonly bounds: HorizontalBounds;
	readonly tabs: IDimension | undefined;
}

export interface EditorRow {
	readonly bounds: HorizontalBounds | undefined;
	readonly leading: boolean;
	readonly conversationVisible: boolean;
	readonly columns: readonly EditorColumn[];
}

/** Main titlebar bounds already exclude native buttons and pinned actions, on either side. */
export interface EditorTitlebarSpace {
	readonly start: number;
	readonly end: number;
	readonly height: number;
	readonly gap: number;
	readonly centerMinimum: number;
	readonly controlsWidth: number;
	readonly padding: number;
}

export interface EditorRegionLayout {
	readonly width: number;
	readonly visible: boolean;
	readonly slots: readonly { offset: number; width: number; }[];
	readonly minimumWidth: number;
}

/** Both the live grid and the drag projection supply column bounds in window coordinates. */
export function layoutEditorRegion(row: EditorRow, space: EditorTitlebarSpace): EditorRegionLayout {
	const { bounds, columns, leading, conversationVisible } = row;
	const { start, end, height, gap, centerMinimum, controlsWidth, padding } = space;
	const empty = { width: 0, visible: false, slots: [], minimumWidth: 0 };
	if (!bounds) return empty;

	const boundary = leading ? bounds.right : bounds.left;
	const controls = controlsWidth ? controlsWidth + gap : 0;
	const remaining = leading ? end - boundary : boundary - start;
	if (conversationVisible && remaining < centerMinimum + controls) return empty;

	// With the conversation hidden, the layout controls share the editor's side of the titlebar.
	const available = end - start - (conversationVisible ? 0 : controls);
	const width = Math.min(available, leading ? boundary - start - gap : end - Math.max(boundary, start));
	if (width <= 0) return empty;
	const left = leading ? start : end - width;
	const right = left + width;
	const slots = [];
	let minimumWidth = 0;
	for (const column of columns) {
		const x = Math.max(left, column.bounds.left);
		const size = Math.min(right, column.bounds.right) - x;
		// One clipped edge moves the entire row. A wider neighbor cannot compensate.
		if (!column.tabs || column.tabs.height > height || column.tabs.width + padding > size) {
			// Keep the conversation actions at the divider even when all tabs move down.
			return { ...empty, width, visible: conversationVisible };
		}
		slots.push({ offset: x - left, width: size });
		minimumWidth += column.tabs.width + padding;
	}
	return { width, slots, minimumWidth, visible: conversationVisible || slots.length > 0 };
}

/** Constrain the user's requested width without replacing their preferred split ratio. */
export function editorPaneWidth(available: number, requested: number, minimum: number, conversationMinimum: number): number {
	return clamp(requested, minimum, available - conversationMinimum);
}

/** Preserve a visible conversation when adding a column, even if the window could hide it. */
export function projectEditorWidth(current: number, minimum: number, conversation: { width: number; minimumWidth: number; } | undefined): number | undefined {
	const reserved = conversation ? Math.min(conversation.width, Math.max(conversation.minimumWidth, minimumConversationOnSplit)) : 0;
	const width = editorPaneWidth(current + (conversation?.width ?? 0), current, minimum, reserved);
	return width >= minimum ? width : undefined;
}

/** A narrow side list is summoned as an overlay. Its visibility is local to this pane and size. */
export class AgentWindowSideList {
	private narrow = false;
	private overlayVisible: boolean | undefined;

	constructor(private readonly minimumDockedWidth: number) { }

	layout(width: number): boolean {
		const narrow = width > 0 && width < this.minimumDockedWidth;
		if (narrow === this.narrow) return false;
		this.narrow = narrow;
		this.overlayVisible = undefined;
		return true;
	}

	presentation(position: SessionsDetailsPosition): { position: 'floating'; enabled: boolean; } | undefined {
		if (!this.narrow || (position !== 'left' && position !== 'right')) {
			this.overlayVisible = undefined;
			return undefined;
		}
		this.overlayVisible ??= false;
		return { position: 'floating', enabled: this.overlayVisible };
	}

	toggle(): boolean {
		if (this.overlayVisible === undefined) return false;
		this.overlayVisible = !this.overlayVisible;
		return true;
	}
}

/** Keep the original grid and sash proportions across a temporary vertical arrangement. */
export class AgentWindowEditorColumns {
	private saved: { layout: EditorWorkingSetLayout; minimum: number; groups: readonly number[]; } | undefined;

	get preferredLayout(): EditorWorkingSetLayout | undefined { return this.saved?.layout; }

	resize(width: number, minimum: number, groups: readonly number[], readLayout: () => EditorWorkingSetLayout): EditorWorkingSetLayout | undefined {
		const previous = this.saved?.groups;
		if (previous && (previous.length !== groups.length || groups.some(id => !previous.includes(id)))) {
			this.saved = undefined;
		}
		if (groups.length < 2) return undefined;
		if (this.saved) {
			if (width < this.saved.minimum + columnRestoreMargin) return undefined;
			const { layout } = this.saved;
			this.saved = undefined;
			return layout;
		}
		if (width >= minimum) return undefined;
		const layout = readLayout();
		const leaves = (node: EditorLayoutNode): EditorLayoutNode[] => node.type === 'leaf' ? [node] : node.data.flatMap(leaves);
		this.saved = { layout, minimum, groups };
		return {
			...layout, orientation: Orientation.VERTICAL,
			root: { type: 'branch', size: layout.width, data: leaves(layout.root).map(leaf => ({ ...leaf, size: layout.height / groups.length })) },
		};
	}
}
