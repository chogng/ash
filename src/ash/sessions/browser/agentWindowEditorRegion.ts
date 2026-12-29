import { observeResize } from '../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../base/browser/scheduler.js';
import { SerializableGrid, Sizing, type ISerializableView } from '../../base/browser/ui/grid/grid.js';
import { Event } from '../../base/common/event.js';
import { Disposable, toDisposable } from '../../base/common/lifecycle.js';
import type { IEditorGroupView } from '../../workbench/browser/parts/editor/editor.js';
import type { EditorSplitPreviewProvider } from '../../workbench/browser/parts/editor/editorDropTarget.js';
import { EDITOR_GROUP_MINIMUM_HEIGHT, editorGroupIdFromGridData } from '../../workbench/browser/parts/editor/editorPart.js';
import { agentWindowEditorGridOptions, planEditorTransfer, projectEditorWidth, type EditorRow } from './agentWindowEditorLayout.js';
import type { MainEditorPart } from './parts/editorPart.js';
import type { TitlebarPart } from './parts/titlebarPart.js';
import type { SidePanePosition } from './workbench.js';

interface EditorRegionState {
	readonly visible: boolean;
	readonly position: SidePanePosition;
	readonly conversation: { width: number; minimumWidth: number; } | undefined;
}

/** Bind a window's editor grid to its titlebar. No tool or tab identity participates in placement. */
export class AgentWindowEditorRegion extends Disposable {
	private hosted: readonly IEditorGroupView[] = [];
	private readonly update: AnimationFrameScheduler;

	constructor(
		private readonly editor: MainEditorPart,
		private readonly titlebar: TitlebarPart,
		private readonly readState: () => EditorRegionState,
	) {
		super();
		this.update = this._register(new AnimationFrameScheduler(editor.domNode.ownerDocument.defaultView!, () => this.layout()));
		this._register(editor.setSplitPreviewProvider(this.preview));
		this._register(titlebar.onDidChangeEditorRegionSpace(() => this.schedule()));
		this._register(editor.onDidChangeEditors(() => this.schedule()));
		this._register(editor.onDidLayout(() => this.schedule()));
		this._register(observeResize([editor.domNode, titlebar.domNode], () => this.schedule(), { box: 'border-box' }));
		this._register(toDisposable(() => this.setHosts([], [])));
		this.schedule();
	}

	schedule(): void { this.update.schedule(); }

	private setHosts(groups: readonly IEditorGroupView[], hosts: readonly HTMLElement[]): void {
		const next = hosts.length ? groups : [];
		for (const group of this.hosted) {
			if (!next.includes(group) && group.domNode.isConnected) group.setTabStripHost(undefined);
		}
		this.hosted = next;
		hosts.forEach((host, index) => groups[index]!.setTabStripHost(host, hosts.length === 1 ? this.editor.domNode : host));
		this.editor.domNode.classList.toggle('ash-editor-group-header-host', hosts.length > 0 || groups.length > 1);
	}

	private context() {
		const { visible, position, conversation } = this.readState();
		// A horizontal divider leaves the window title to the conversation.
		const column = !conversation || position === 'left' || position === 'right';
		return {
			visible: visible && column, leading: !!conversation && position === 'left',
			conversationVisible: !!conversation, conversation: column ? conversation : undefined,
		};
	}

	private layout(): void {
		const { visible, leading, conversationVisible } = this.context();
		const editor = this.editor;
		const columns = visible ? editor.topGroups.map(group => ({
			group, bounds: group.domNode.getBoundingClientRect(), tabs: group.getSingleRowTabStripSize(),
		})).sort((a, b) => a.bounds.left - b.bounds.left) : [];
		const groups = columns.map(item => item.group);
		const reserve = visible && (columns.some(item => item.tabs) || (!editor.hasProductPage && (groups.length > 0 || conversationVisible)));
		const anchor = editor.hasProductPage && columns.length === 1 ? columns[0]!.group.domNode : editor.domNode;
		this.titlebar.layoutEditorRegion({
			bounds: reserve ? anchor.getBoundingClientRect() : undefined, leading, conversationVisible, columns,
		}, hosts => this.setHosts(groups, hosts));
	}

	private readonly preview: EditorSplitPreviewProvider = (group, direction, operation) => {
		const editor = this.editor;
		if (editor.hasProductPage) return undefined;
		const { visible, leading, conversationVisible, conversation } = this.context();
		const { bounds: panel, layout } = editor.currentGridLayout;

		// Run the same Grid mutation as a drop. Only geometry is copied, never
		// editors, input state or live sashes. The detached grid lives for this edge.
		const views = new Map<IEditorGroupView, ProjectedGroup>();
		const document = editor.domNode.ownerDocument;
		using grid = SerializableGrid.deserialize(layout, {
			fromJSON: data => {
				const current = editor.getGroup(editorGroupIdFromGridData(data))!;
				const view = new ProjectedGroup(document, current.minimumWidth);
				views.set(current, view);
				return view;
			},
		}, { document, ...agentWindowEditorGridOptions });
		grid.layout(panel.width, panel.height);
		const target = views.get(group)!;
		const transfer = planEditorTransfer(operation.source?.inputs ?? [], operation.inputs, operation.effect === 'copy');
		const moved = operation.source && transfer.moveGroup ? views.get(operation.source) : undefined;
		const destination = moved ?? new ProjectedGroup(document, group.minimumWidth);
		if (moved) grid.moveView(moved, Sizing.Auto, target, direction);
		else grid.addView(destination, Sizing.Auto, target, direction);

		const width = projectEditorWidth(panel.width, grid.minimumWidth, conversation);
		if (width === undefined) return false;
		const left = leading ? panel.left : panel.right - width;
		grid.layout(width, panel.height, panel.top, left);
		const bounds = destination.bounds;
		let top = bounds.top;
		if (visible && top === panel.top) {
			const columns = [];
			for (const [current, view] of views) {
				if (view === moved || !grid.isViewVisible(view) || view.bounds.top !== top) continue;
				const inputs = current === operation.source ? transfer.remaining : current.inputs;
				columns.push({ bounds: view.bounds, tabs: current.getSingleRowTabStripSize({ inputs, newGroup: false }) });
			}
			const destinationTabs = (operation.source ?? group).getSingleRowTabStripSize({ inputs: transfer.incoming, newGroup: !moved });
			columns.push({ bounds, tabs: destinationTabs });
			const projected: EditorRow = {
				bounds: { left, right: left + width }, leading, conversationVisible, columns,
			};
			if (this.titlebar.measureEditorRegion(projected).slots.length) top = this.titlebar.domNode.getBoundingClientRect().top;
		}
		return { left: bounds.left, top, width: bounds.right - bounds.left, height: bounds.bottom - top };
	};
}

class ProjectedGroup implements ISerializableView {
	readonly onDidChange = Event.None;
	readonly minimumHeight = EDITOR_GROUP_MINIMUM_HEIGHT;
	readonly maximumWidth = Infinity;
	readonly maximumHeight = Infinity;
	readonly element: HTMLElement;
	bounds = { left: 0, top: 0, right: 0, bottom: 0 };

	constructor(document: Document, readonly minimumWidth: number) { this.element = document.createElement('div'); }
	toJSON(): object { return {}; }

	layout(width: number, height: number, top: number, left: number): void {
		this.bounds = { left, top, right: left + width, bottom: top + height };
	}
}
