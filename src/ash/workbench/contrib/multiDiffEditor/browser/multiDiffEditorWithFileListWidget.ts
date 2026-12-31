import { Event } from '../../../../base/common/event.js';
import '../../../browser/media/changesStatsWidget.css';
import { FloatingDetails } from '../../../browser/floatingDetails.js';
import { h, type IDimension } from '../../../../base/browser/dom.js';
import { Orientation } from '../../../../base/browser/ui/sash/sash.js';
import { LayoutPriority, SplitView } from '../../../../base/browser/ui/splitview/splitview.js';
import { Disposable, DisposableStore, MutableDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { basename, dirname, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { MultiDiffEditorWidget } from '../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorWidget.js';
import type { IDocumentDiffItem } from '../../../../editor/browser/widget/multiDiffEditor/model.js';
import type { DiffLineStatistics } from '../../../../editor/common/diff/documentDiffProvider.js';
import type { DiffModelState } from '../../../../editor/common/diff/diffModel.js';
import { localize } from '../../../../nls.js';
import { getFlatContextMenuActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IMenuService } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { MultiDiffEditorFileListContextMenu, MultiDiffEditorFileListFocusedContext, type MultiDiffEditorFileListViewMode } from '../common/multiDiffEditor.js';
import { MultiDiffEditorFileList, type IMultiDiffEditorFileListItem } from './multiDiffEditorFileList.js';
import { multiDiffEditorItemKey, type MultiDiffEditorInputItem } from './multiDiffEditorInput.js';

interface IMultiDiffFile extends IMultiDiffEditorFileListItem {
	readonly item: MultiDiffEditorInputItem;
}

export type MultiDiffFileListPosition = 'left' | 'right' | 'top' | 'bottom' | 'floating';
export interface IMultiDiffFileListPresentation {
	readonly position: MultiDiffFileListPosition;
	/** A temporary pane-local choice that leaves the saved file list preference intact. */
	readonly enabled?: boolean;
	readonly category?: (item: MultiDiffEditorInputItem) => { id: string; label: string; } | undefined;
}

/** Composes the same diff widget with an optional, resizable Workbench file navigator. */
export class MultiDiffEditorWithFileListWidget extends Disposable {
	private static readonly MIN_DIFF_WIDTH = 300;
	private static readonly MIN_LIST_WIDTH = 180;
	/** Even a compact diff needs at least as much space as its file navigator. */
	static readonly MIN_SIDE_BY_SIDE_WIDTH = 2 * MultiDiffEditorWithFileListWidget.MIN_LIST_WIDTH;
	private readonly split = this._register(new MutableDisposable<SplitView<number>>());
	private readonly floating = this._register(new MutableDisposable<FloatingDetails>());
	private position: MultiDiffFileListPosition = 'right';
	private get vertical(): boolean { return this.position === 'top' || this.position === 'bottom'; }
	private get listIndex(): number { return this.position === 'right' || this.position === 'bottom' ? 1 : 0; }
	private presentation: IMultiDiffFileListPresentation | undefined;
	private readonly fileList = this._register(new MutableDisposable<DisposableStore & { readonly list: MultiDiffEditorFileList<IMultiDiffFile>; }>());
	private readonly listContainer: HTMLElement;
	private items: readonly MultiDiffEditorInputItem[] = [];
	private enabled = false;
	private viewMode: MultiDiffEditorFileListViewMode = 'list';
	private visible = false;
	private dimension: IDimension = { width: 0, height: 0 };

	constructor(
		private readonly container: HTMLElement,
		private readonly diffContainer: HTMLElement,
		private readonly editor: MultiDiffEditorWidget,
		private readonly renderDetails: ((row: HTMLElement, item: MultiDiffEditorInputItem) => IDisposable | void) | undefined,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IMenuService private readonly menus: IMenuService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
	) {
		super();
		this.listContainer = h(container.ownerDocument, 'div', { className: 'ash-multi-diff-file-list' });
		this.createSplit();
	}

	private createSplit(): void {
		const vertical = this.vertical;
		const split = this.split.value = new SplitView<number>(this.container, {
			orientation: vertical ? Orientation.VERTICAL : Orientation.HORIZONTAL,
			proportionalLayout: false,
			styles: { separatorBorder: 'var(--ash-multiDiffEditor-border)' },
		});
		const widget = this;
		split.addView({
			element: this.diffContainer, maximumSize: Infinity,
			onDidChange: Event.None,
			get minimumSize() {
				if (!widget.visible || widget.position === 'floating') return 0;
				if (vertical) return Math.max(0, Math.min(120, widget.dimension.height - 64));
				// Keep an explicitly positioned list beside the diff even in narrow groups.
				return Math.max(0, Math.min(MultiDiffEditorWithFileListWidget.MIN_DIFF_WIDTH, widget.dimension.width - MultiDiffEditorWithFileListWidget.MIN_LIST_WIDTH));
			},
			layout: (size, _offset, cross = 0) => this.editor.layout(vertical ? { width: cross, height: size } : { width: size, height: cross }),
		}, 0);
		if (this.position === 'floating') return;
		split.addView({
			element: this.listContainer,
			onDidChange: Event.None,
			get minimumSize() { return vertical ? Math.min(widget.dimension.height, 64) : Math.min(widget.dimension.width, MultiDiffEditorWithFileListWidget.MIN_LIST_WIDTH); },
			maximumSize: Infinity,
			priority: this.presentation ? LayoutPriority.Low : LayoutPriority.Normal,
			layout: (size, _offset, cross = 0) => this.fileList.value?.list.tree.layout(vertical ? size : cross, vertical ? cross : size),
		}, vertical ? 144 : 240, this.listIndex);
		split.setViewVisible(this.listIndex, this.visible);
	}

	private createFloatingList(): FloatingDetails {
		const content = h(this.container.ownerDocument, 'div', { className: 'ash-floating-file-list' });
		content.append(this.listContainer);
		return new FloatingDetails(this.container, {
			domNode: content,
			minimumWidth: MultiDiffEditorWithFileListWidget.MIN_LIST_WIDTH,
			icon: Lxicon.diffChanges,
			getTitle: () => localize('sessions.changes.title', 'Changes'),
			layout: size => this.fileList.value?.list.tree.layout(size.height, size.width),
		});
	}

	setPresentation(presentation: IMultiDiffFileListPresentation): void {
		const previous = this.presentation;
		this.presentation = presentation;
		if (presentation.category !== previous?.category) this.updateFileList();
		this.layout(this.dimension);
	}

	setItems(items: readonly MultiDiffEditorInputItem[]): void {
		this.items = items;
		this.updateFileList();
		this.layout(this.dimension);
	}

	setFileListState(enabled: boolean, viewMode: MultiDiffEditorFileListViewMode): void {
		if (this.enabled === enabled && this.viewMode === viewMode) return;
		this.enabled = enabled;
		if (this.viewMode !== viewMode) {
			this.viewMode = viewMode;
			if (enabled) this.updateFileList();
		}
		this.layout(this.dimension);
	}

	layout(dimension: IDimension): void {
		this.dimension = dimension;
		const fitsBeside = dimension.width >= MultiDiffEditorWithFileListWidget.MIN_DIFF_WIDTH + MultiDiffEditorWithFileListWidget.MIN_LIST_WIDTH;
		const position = this.presentation?.position ?? 'right';
		const visible = this.enabled && this.items.length > 0 && (!!this.presentation || fitsBeside);
		if (visible && this.position !== position) {
			this.floating.clear();
			this.position = position;
			this.createSplit();
		}
		if (visible !== this.visible) {
			this.visible = visible;
			if (visible) {
				this.mountFileList();
				this.updateFileList();
			} else {
				if (this.listContainer.contains(this.listContainer.ownerDocument.activeElement)) this.editor.focus();
				this.fileList.clear();
			}
			if (this.position !== 'floating') this.split.value!.setViewVisible(this.listIndex, visible);
		}
		if (this.vertical) this.split.value!.layout(dimension.height, dimension.width);
		else this.split.value!.layout(dimension.width, dimension.height);
		if (this.position === 'floating') {
			if (visible) {
				const overlay = this.floating.value ??= this.createFloatingList();
				overlay.layout(dimension, 0, 280);
			} else {
				this.floating.clear();
			}
		}
	}

	private mountFileList(): void {
		const list = this.instantiation.createInstance(MultiDiffEditorFileList<IMultiDiffFile>, this.listContainer, {
			ariaLabel: localize('multiDiff.changedFiles', 'Changed Files'),
			openOnSingleClick: true, expandOnlyOnTwistieClick: true,
			group: (file: IMultiDiffFile) => {
				const repository = this.viewMode === 'tree' ? file.item.fileList?.group : undefined;
				const category = this.presentation?.category?.(file.item);
				if (!repository || !category) return repository ?? category;
				return { id: JSON.stringify([repository.id, category.id]), label: repository.label + ' / ' + category.label };
			},
			renderDetails: (row: HTMLElement, file: IMultiDiffFile) => this.renderDetails?.(row, file.item),
		});
		const resources = new DisposableStore();
		this.fileList.value = Object.assign(resources, { list: resources.add(list) });
		const tree = list.tree;
		const context = resources.add(this.contextKeys.createScoped(tree.element));
		MultiDiffEditorFileListFocusedContext.bindTo(context).set(true);
		resources.add(tree.onDidOpen(({ element, browserEvent, editorOptions }) => {
			if (element.type === 'folder') {
				if ('key' in browserEvent && (browserEvent.key === 'Enter' || browserEvent.key === ' ')) tree.toggleCollapsed(element.id);
				return;
			}
			if (tree.selection.length > 1 && !('key' in browserEvent)) return;
			const { original, modified } = element.item;
			this.editor.reveal({ original: original.resource, modified: modified.resource }, { highlight: false });
			if (!editorOptions.preserveFocus) this.editor.focus();
		}));
		resources.add(tree.onContextMenu(({ anchor, element }) => {
			if (element?.type !== 'file') return;
			tree.domFocus();
			const selection = tree.selection.includes(element) ? tree.selection : [element];
			const items = selection.flatMap(row => row.type === 'file' ? [row.item] : []);
			const actions = getFlatContextMenuActions(this.menus.getMenuActions(MultiDiffEditorFileListContextMenu, context, { arg: items }));
			if (actions.length) this.contextMenus.showContextMenu({ getAnchor: () => anchor, getActions: () => actions });
		}));
	}

	private updateFileList(): void {
		const list = this.fileList.value?.list;
		if (!list) return;
		const roots = new Map<string, URI>();
		const entries = this.items.map(item => {
			const resource = item.modified.preferredResource ?? item.goToFile?.resource ?? item.modified.resource;
			const pathResource = resource.with({ query: null, fragment: null });
			const workspaceRoot = this.workspace.getWorkspaceFolder(pathResource)?.uri;
			const rootKey = JSON.stringify([resource.scheme, resource.authority]);
			if (!item.fileList && !workspaceRoot) {
				let root = roots.get(rootKey) ?? dirname(pathResource);
				while (!extUriBiasedIgnorePathCase.isEqualOrParent(pathResource, root)) {
					const parent = dirname(root);
					if (parent.path === root.path) break;
					root = parent;
				}
				roots.set(rootKey, root);
			}
			return { item, resource, pathResource, workspaceRoot, rootKey };
		});
		list.setFiles(entries.map(({ item, resource, pathResource, workspaceRoot, rootKey }) => {
			const root = workspaceRoot ?? roots.get(rootKey);
			const relative = root && extUriBiasedIgnorePathCase.isEqualOrParent(pathResource, root)
				? pathResource.path.split('/').slice(root.path.replace(/\/+$/u, '').split('/').length).join('/') : undefined;
			const path = item.fileList?.path ?? (relative || basename(resource));
			return {
				type: 'file', id: multiDiffEditorItemKey(item), item, resource, path,
				status: this.presentation ? item.fileList?.status : undefined,
				label: this.viewMode === 'tree' || item.label === path ? undefined : item.label,
			};
		}), this.viewMode, !!this.presentation?.category);
	}
}

export function renderStatistics(row: HTMLElement, item: MultiDiffEditorInputItem, comparison: IDocumentDiffItem | undefined, statistics: DiffLineStatistics | undefined = item.fileList?.statistics, preview = false): IDisposable | void {
	if (item.binary || item.unavailableMessage) return;
	const render = (additions: number, deletions: number): void => {
		if (!additions && !deletions) return;
		const document = row.ownerDocument;
		const label = localize('multiDiff.fileLineChanges', '{0} additions, {1} deletions', additions, deletions);
		const stats = h(document, 'span', {
			className: 'ash-changes-stats ash-multi-diff-file-list-stats',
			attributes: { role: 'img', 'aria-label': label, title: label },
		});
		if (additions) stats.append(h(document, 'span', { className: 'ash-changes-stats-added' }, `+${additions}`));
		if (deletions) stats.append(h(document, 'span', { className: 'ash-changes-stats-removed' }, `−${deletions}`));
		row.append(stats);
	};
	if (statistics) {
		render(statistics.additions, statistics.deletions);
		return;
	}

	// Composed captures and Git comparisons can reuse the editor's lazy diff for a mounted row.
	if (!comparison || comparison.binary) return;
	const lifetime = new DisposableStore();
	const retention = comparison.retain?.();
	if (retention) lifetime.add(retention);
	void (preview && comparison.resolvePreview ? comparison.resolvePreview() : comparison.resolve()).then(model => {
		if (lifetime.isDisposed) return;
		if (!model) { lifetime.dispose(); return; }
		const update = (state: DiffModelState): void => {
			if (state.kind === 'ready' && !state.quitEarly) {
				const additions = model.modified.getValueLength()
					? state.diff.changes.reduce((count, change) => count + change.modified.length, 0) : 0;
				const deletions = model.original.getValueLength()
					? state.diff.changes.reduce((count, change) => count + change.original.length, 0) : 0;
				render(additions, deletions);
			}
			lifetime.dispose();
		};
		if (model.state.kind === 'loading') {
			lifetime.add(model.onDidChange(state => {
				if (state.kind !== 'loading') update(state);
			}));
		} else {
			update(model.state);
		}
	}, () => lifetime.dispose());
	return lifetime;
}
