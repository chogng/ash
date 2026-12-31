import { localize } from '../../../../nls.js';
import type { CommentTarget } from '../../../../workbench/contrib/comments/common/resourceComments.js';
import { matchesResolvedChord } from '../../../../base/common/keybindings.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { commentKey, registerArtifactCommentActions } from '../../artifact/browser/artifactContextActions.js';
import { ArtifactComments } from '../../artifact/browser/artifactComments.js';
import { dataShareSource } from './dataShare.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { artifactFloatingToolbarOptions } from '../../artifact/browser/artifactToolbarActions.js';
import './dataEditorWidget.css';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import type { ArtifactEditorToolbar } from '../../artifact/browser/artifactEditorToolbar.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { type MenuActionViewItemOptions, SubmenuMenuActionViewItem } from '../../../../base/browser/ui/menu/menu.js';
import { MenuId, MenusRegistry, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, type ContextKeyExpression, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import { addDisposableListener, getWindow, getWindowId, h, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import type { ArtifactLinkSelection, ArtifactLocation } from '../../artifact/browser/artifactLinkCommands.js';
import { dashboardHref, dataHref } from '../common/dataDocument.js';
import { canRedoLink, canUndoLink, cardLinked, dataLinkFocus, registerDataLinkActions, dataLinkTargets } from './dataLinkActions.js';
import { dirname } from '../../../../base/common/resources.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { FloatingToolbar, type IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService, type IScopedContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { draftActionRegistrar } from '../../artifact/browser/artifactDraftEditor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ArtifactVersionHistory } from '../../artifact/browser/artifactVersionHistory.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactContextMenu, artifactDropdownProvider } from '../../artifact/browser/artifactContextMenu.js';
import { IArtifactDraftService } from '../../artifact/common/artifactDraftService.js';
import { parseTableText } from '../../../common/delimitedText.js';
import type { DataModel } from '../common/dataModel.js';
import { action, filterActions, filterLabel, visualActions } from './dashboardActions.js';
import { renderVisual, seriesPageSize, visualTitle } from './dataCharts.js';
import { labels } from './dataLabels.js';
import { DataSourcePreview } from './dataSourcePreview.js';
import { fileDataset, refreshData } from './dataRefresh.js';
import { refreshContent, type SourceInput } from '../common/dataSources.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { dataVersions } from './dataDraft.js';

type View = 'dashboard' | 'source';

const data = ArtifactKindContext.isEqualTo('data');
const preview = new RawContextKey<boolean>('sessions.data.preview', false);
const showSources = new RawContextKey<boolean>('sessions.data.showSources', false);
const linked = new RawContextKey<boolean>('sessions.data.linked', false);
const refreshing = new RawContextKey<boolean>('sessions.data.refreshing', false);
const firstRowHeaders = new RawContextKey<boolean>('sessions.data.firstRowHeaders', false);
export const viewMenu = new MenuId('data.view');
export const sourcesMenu = new MenuId('data.sources');
export const sourceOptions = new MenuId('data.sourceOptions');
// Keep the view and source controls together before the shared artifact actions.
MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, { submenu: viewMenu, title: labels.view, group: 'navigation', order: -5, when: data });
MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, { submenu: sourcesMenu, title: labels.source, icon: Lxicon.database, group: 'navigation', order: -4, when: ContextKeyExpr.and(data, showSources.isEqualTo(true)) });
MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, { submenu: sourceOptions, title: labels.settings, icon: Lxicon.ellipsisLarge, group: 'navigation', order: -2, when: data });

const selectedType = new RawContextKey<string>('sessions.data.selectedType', '');
const hasCard = ContextKeyExpr.has(selectedType.key);
const hasQuery = new RawContextKey<boolean>('sessions.data.hasQuery', false);
const grouped = new RawContextKey<boolean>('sessions.data.grouped', false);
const timeSeries = new RawContextKey<boolean>('sessions.data.timeSeries', false);
const multipleSources = new RawContextKey<boolean>('sessions.data.multipleSources', false);
const canCalculate = new RawContextKey<boolean>('sessions.data.canCalculate', false);
const canMoveUp = new RawContextKey<boolean>('sessions.data.canMoveUp', false);
const canMoveDown = new RawContextKey<boolean>('sessions.data.canMoveDown', false);
const canReset = new RawContextKey<boolean>('sessions.data.canReset', false);
const query = hasQuery.isEqualTo(true);
const group = grouped.isEqualTo(true);
const cardTarget = ContextKeyExpr.and(data, preview.isEqualTo(false), hasCard)!;
const commentCommand = 'data.comment';
const visualMenus = [
	['add', labels.add, Lxicon.addLarge, 'navigation_1', 0, undefined],
	['type', labels.type, Lxicon.chart, 'navigation_2', 0, query],
	['group', labels.group, Lxicon.listUnordered, 'navigation_2', 1, ContextKeyExpr.and(query, ContextKeyExpr.notEquals(selectedType.key, 'metric'))],
	['field', labels.field, Lxicon.splitHorizontal, 'navigation_2', 2, query],
	['aggregate', labels.aggregate, Lxicon.listOrdered, 'navigation_2', 3, query],
	['sourceForItem', labels.sourceForItem, Lxicon.database, 'more_1', 0, ContextKeyExpr.and(query, multipleSources.isEqualTo(true))],
	['grain', labels.grain, Lxicon.calendarLarge, 'more_1', 1, timeSeries.isEqualTo(true)],
	['series', labels.series, Lxicon.chart, 'more_1', 2, group],
	['comparison', labels.comparison, Lxicon.chartColumn, 'more_1', 3, group],
	['sort', labels.sort, Lxicon.sort, 'more_1', 4, group],
	['calculated', labels.calculation, Lxicon.numberFormat, 'more_1', 6, canCalculate.isEqualTo(true)],
	['localFilter', labels.localFilter, Lxicon.listFilter, 'more_1', 7, query],
] as const;
const visualItems = visualMenus.map(([name, title, icon, group, order, condition]) => {
	const submenu = new MenuId('data.' + name);
	MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, { submenu, title, icon, group, order, when: ContextKeyExpr.and(data, condition) });
	if (name !== 'add') MenusRegistry.appendMenuItem(Menus.DataCardContext, {
		submenu, title, icon, group: group === 'navigation_2' ? '1_state' : '2_organize', order,
		when: ContextKeyExpr.and(cardTarget, condition),
	});
	return { name, submenu };
});

export class DataViewItem extends ActionViewItem {
	private control!: SegmentedControl<View>;

	constructor(private readonly menu: SubmenuItemAction) { super(menu); }

	override render(container: HTMLElement): void {
		const [dashboard, source] = this.menu.actions;
		this.control = this._register(new SegmentedControl<View>(container, {
			ariaLabel: this.menu.label, sizing: 'content', inToolbar: true, selectedId: source.checked ? 'source' : 'dashboard',
			items: [{ id: 'dashboard', label: dashboard.label }, { id: 'source', label: source.label }],
			onActivate: view => this.runActionWithContext(view === 'source' ? source : dashboard),
		}));
	}

	override focus(): void { this.control.focus(); }
	override setTabbable(tabbable: boolean): void { this.control.setTabbable(tabbable); }
}

class DataSourceMenu extends ToolBarMenu {
	override readonly tooltip: string;

	constructor(label: string, actions: readonly IAction[], updatedAt: number | undefined) {
		super('data.sources', label, actions, Lxicon.database, { buttonClassName: 'ash-data-source-picker' });
		this.tooltip = updatedAt ? label + ' · ' + new Date(updatedAt).toLocaleString() : label;
	}
}

export class DataEditorWidget extends Disposable {
	readonly shareSource;
	readonly comments: ArtifactComments;
	public readonly domNode: HTMLElement;
	private refreshing = false;
	private readonly dashboard: HTMLElement;
	private readonly preview = this._register(new MutableDisposable<DataSourcePreview>());
	private readonly previewScope = this._register(new MutableDisposable<IScopedContextKeyService>());
	private readonly content = this._register(new DisposableStore());
	private readonly toolbar: FloatingToolbar;
	private readonly dropdown: IContextMenuProvider;
	readonly scope: IContextKeyService;
	private visuals?: ReturnType<typeof visualActions>;
	private readonly menu: ArtifactContextMenu;
	private readonly pages = new Map<number, { groups: number; series: number; }>();
	private selected = -1;
	readonly linkLabel = observableValue<string | undefined>(this, undefined);

	constructor(
		private readonly doc: Document, title: string, public readonly source: DataModel,
		private readonly editorToolbar: ArtifactEditorToolbar,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IFileDialogService private readonly fileDialog: IFileDialogService,
		@IFileService private readonly files: IFileService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IArtifactDraftService private readonly store: IArtifactDraftService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IContextMenuService contextMenus: IContextMenuService,
		@IActionViewItemService views: IActionViewItemService,
	) {
		super();
		this.shareSource = dataShareSource(instantiation, source, () => !this.isDisposed);
		this.domNode = h(doc, 'section', { className: 'ash-data-workspace', attributes: { 'data-artifact-mode': 'data', 'aria-label': title } });
		this._register(toDisposable(() => this.domNode.remove()));
		const scope = this.scope = this._register(contextKeys.createScoped(this.domNode));
		ArtifactKindContext.bindTo(scope).set('data');
		const scoped = this._register(instantiation.createChild(new ServiceCollection([IContextKeyService, scope])));
		this.menu = this._register(scoped.createInstance(ArtifactContextMenu, { getActionsContext: () => this }));
		this.dashboard = h(doc, 'div', { className: 'ash-data-dashboard', attributes: { 'aria-label': labels.dashboard, role: 'region', tabindex: '-1' } });
		dataLinkFocus.bindTo(this._register(scope.createScoped(this.dashboard))).set(true);
		this.dropdown = artifactDropdownProvider(contextMenus, {
			getMenuActionViewItem: (item, options) => {
				if (!(item instanceof SubmenuItemAction)) return undefined;
				return views.lookUp(Menus.ArtifactFloatingToolbar, item.item.submenu)?.(item, { ...options, actionContext: this }, scoped, getWindowId(getWindow(this.domNode)) ?? 0);
			},
		});
		this.toolbar = this._register(scoped.createInstance(FloatingToolbar, this.domNode, {
			menuId: Menus.ArtifactFloatingToolbar,
			toolbarOptions: artifactFloatingToolbarOptions,
			menuOptions: { shouldForwardArgs: true, preserveEmptySubmenus: true },
			responsiveBehavior: { overflowsLast: item => item instanceof SubmenuItemAction },
			horizontalInset: 16,
			actionContext: this,
			ariaLabel: labels.visuals,
			contextMenuProvider: this.dropdown,
		} satisfies IFloatingToolbarOptions));
		this.domNode.append(this.dashboard, this.toolbar.element);
		this.comments = this._register(new ArtifactComments(this.domNode, {
			title: () => this.domNode.getAttribute('aria-label') ?? '',
			surface: () => this.preview.value?.domNode ?? this.dashboard,
			commentAt: event => this.commentAt(event),
			list: () => Object.keys(source.content.comments ?? {}).map(id => this.commentTarget(id)),
			reveal: target => this.revealTarget(target.id),
			write: (target, thread) => source.setComment(target.id, thread),
			togglePins: visible => this.domNode.classList.toggle('hide-comment-pins', !visible),
			focus: () => this.focus(),
		}, instantiation));
		this.comments.bindToolbar(editorToolbar);
		this._register(addDisposableListener(this.domNode, 'keydown', event => {
			const surface = this.preview.value?.domNode ?? this.dashboard;
			if (event.target !== surface || event.defaultPrevented || event.isComposing) return;
			if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
			stopEvent(event);
			if (!this.preview.value) this.select(-1);
			this.openCardMenu(surface);
		}));
		this._register(addDisposableListener(this.domNode, 'contextmenu', event => {
			const surface = this.preview.value?.domNode ?? this.dashboard;
			if (event.defaultPrevented || !surface.contains(event.target as Node) || (event.target as Element).closest('button, input, textarea, [data-widget-id]')) return;
			stopEvent(event);
			if (!this.preview.value) this.select(-1);
			surface.focus({ preventScroll: true });
			this.openCardMenu(surface, event);
		}));
		this._register(addDisposableListener(this.domNode, 'paste', event => {
			if (this.comments.contains(event.target as Node)) return;
			const text = event.clipboardData?.getData('text/plain');
			if (!this.preview.value && text) {
				event.preventDefault();
				void this.importData('clipboard', text);
			}
		}));
		this._register(autorun(reader => {
			source.version.read(reader);
			this.comments.hide();
			this.updateEditorToolbar();
			this.menu.hide();
			this.toolbar.actions.hideDropdown();
			this.pages.clear();
			if (!this.preview.value) this.render();
		}));
	}

	private commentTarget(id: string): CommentTarget {
		const widget = id.startsWith('widget:') && this.source.dashboard.widgets.find(item => item.id === id.slice(7));
		const source = id.startsWith('source:') && this.source.datasets.find(item => item.id === id.slice(7));
		const label = widget ? visualTitle(this.source, widget) : source ? labels.source + ' · ' + (source.source?.name ?? labels.manual) : labels.dashboard;
		return { id, label, thread: this.source.content.comments?.[id] };
	}

	private get selectedCard(): HTMLElement | undefined {
		return this.dashboard.querySelector<HTMLElement>('.ash-data-card.selected') ?? undefined;
	}

	private captureLocation() {
		const { source, selected, preview } = this;
		const surface = preview.value;
		const version = source.version.get();
		const heading = this.selectedCard?.querySelector('.ash-data-card-heading');
		return {
			identity: { id: source.id, type: source.kind },
			anchor: heading?.getBoundingClientRect() ?? (surface?.domNode ?? this.dashboard).querySelector<HTMLElement>('.ash-data-summary') ?? undefined,
			isCurrent: () => !this.isDisposed && this.domNode.isConnected && preview.value === surface &&
				this.selected === selected && source.version.get() === version,
			focus: () => this.focus(),
		};
	}

	location(): ArtifactLocation {
		const card = this.selectedCard?.dataset.widgetId;
		return {
			...this.captureLocation(), current: this.preview.value ? dataHref('source', this.source.current.id)
				: card ? dataHref('widget', card) : dashboardHref,
			placeholder: localize('sessions.artifacts.links.goToData', 'Search dashboard items and sources'),
		};
	}

	linkSelection(): ArtifactLinkSelection | undefined {
		const id = this.selectedCard?.dataset.widgetId;
		if (!id || this.preview.value) return;
		return {
			...this.captureLocation(), href: this.source.cardLink(id),
			setLink: href => this.source.setCardLink(id, href),
		};
	}

	revealLocation(href: string): boolean {
		if (this.isDisposed) return false;
		const destination = dataLinkTargets(this).find(href);
		if (!destination) return false;
		destination.open();
		return true;
	}

	navigate(id: string): void {
		this.revealTarget(id)?.focus({ preventScroll: true });
	}

	private revealTarget(id: string): HTMLElement | undefined {
		if (id.startsWith('source:')) {
			if (this.source.current.id !== id.slice(7) && !this.source.selectSource(id.slice(7))) return;
			this.switchTo('source');
			return this.preview.value?.domNode;
		}
		this.switchTo('dashboard');
		const index = this.source.dashboard.widgets.findIndex(item => 'widget:' + item.id === id);
		if (id === 'dashboard') {
			this.select(-1);
			this.dashboard.scrollTop = 0;
			return this.dashboard;
		}
		if (index < 0) return;
		this.select(index);
		const card = this.dashboard.querySelector<HTMLElement>('.ash-data-card.selected');
		card?.scrollIntoView({ block: 'nearest' });
		return card ?? undefined;
	}

	private renderCommentPin(parent: HTMLElement, id: string, lifetime = this.content): void {
		const thread = this.source.content.comments?.[id];
		if (!thread || thread.resolved) return;
		const target = this.commentTarget(id);
		const pin = lifetime.add(this.comments.createPin(parent, anchor => this.comments.open(target, anchor)));
		pin.element.classList.add('ash-data-comment-pin');
		pin.update(id, localize('comments.at', 'Comments at {0}', target.label), thread);
	}

	private updateEditorToolbar(): void {
		const { scope, toolbar } = this.editorToolbar;
		const link = this.source.current.source;
		this.scope.bufferChangeEvents(() => {
			this.scope.setContext(preview.key, !!this.preview.value);
			this.scope.setContext(canUndoLink.key, !this.preview.value && this.source.canUndoLink);
			this.scope.setContext(canRedoLink.key, !this.preview.value && this.source.canRedoLink);
		});
		toolbar.hideDropdown();
		scope.bufferChangeEvents(() => {
			scope.setContext(preview.key, !!this.preview.value);
			scope.setContext(showSources.key, !!link || this.source.datasets.length > 1);
			scope.setContext(multipleSources.key, this.source.datasets.length > 1);
			scope.setContext(firstRowHeaders.key, this.source.analysis.header);
			scope.setContext(linked.key, !!link?.uri);
			scope.setContext(refreshing.key, this.refreshing);
		});
		// Renaming a source can change the picker label without changing any context key.
		toolbar.refresh();
	}

	static registerActions(): void {
		registerWorkbenchContribution('sessions.data.toolbar', WorkbenchPhase.BlockRestore, accessor => {
			const views = accessor.get(IActionViewItemService);
			const store = new DisposableStore();
			for (const { name, submenu } of visualItems) {
				store.add(views.register(Menus.ArtifactFloatingToolbar, submenu, (_action, options: MenuActionViewItemOptions) => {
					const widget = options.actionContext;
					if (!(widget instanceof DataEditorWidget)) return undefined;
					const menu = widget.visuals?.[name];
					if (!menu) return undefined;
					if (options.submenuOptions) return new SubmenuMenuActionViewItem(menu, options);
					return new DropdownMenuActionViewItem(menu, menu.actions, widget.dropdown, {
						...options, iconOnly: true, indicator: 'visible', compactIndicator: true,
					});
				}));
			}
			return store;
		});
		const register = draftActionRegistrar(value => value instanceof DataEditorWidget);
		registerDataLinkActions(register, cardTarget, sourceOptions);
		for (const view of ['dashboard', 'source'] as const) {
			register({
				id: 'data.' + view, title: labels[view], toggled: preview.isEqualTo(view === 'source'),
				menu: { id: viewMenu, group: 'navigation', order: view === 'dashboard' ? 0 : 1 }
			}, widget => widget.switchTo(view));
		}
		const refresh = { id: 'data.refresh', title: labels.refresh, icon: Lxicon.refresh, precondition: refreshing.isEqualTo(false) };
		register(refresh, widget => widget.refresh());
		for (const busy of [false, true]) {
			MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, {
				command: { ...refresh, tooltip: busy ? labels.loading : labels.refresh }, group: 'navigation', order: -3,
				when: ContextKeyExpr.and(data, linked.isEqualTo(true), refreshing.isEqualTo(busy)),
			});
		}
		const addSource = (order: number) => [sourcesMenu, sourceOptions].map(id => ({ id, group: '1_add', order }));
		register({ id: 'data.addFile', title: labels.addFile, icon: Lxicon.addLarge, menu: addSource(0) }, widget => widget.importData('file', undefined, 'add'));
		register({ id: 'data.addClipboard', title: labels.addClipboard, icon: Lxicon.paste, menu: addSource(1) }, widget => widget.importData('clipboard', undefined, 'add'));
		const options = { id: sourceOptions, group: '2_edit' };
		register({ id: 'data.renameSource', title: labels.renameSource, icon: Lxicon.edit, menu: { ...options, order: 0 } }, widget => widget.renameSource());
		register({ id: 'data.relink', title: labels.relink, icon: Lxicon.link, menu: { ...options, order: 1 } }, widget => widget.importData('file', undefined, 'relink'));
		register({ id: 'data.detach', title: labels.detach, icon: Lxicon.closeLarge, menu: { ...options, when: linked.isEqualTo(true), order: 2 } }, widget => {
			const link = widget.source.current.source;
			if (link?.uri) widget.source.updateSource({ name: link.name, kind: 'snapshot', updatedAt: link.updatedAt });
		});
		register({ id: 'data.headers', title: labels.header, icon: Lxicon.layoutGrid, toggled: firstRowHeaders.isEqualTo(true), menu: { ...options, order: 3 } },
			widget => widget.source.setHeader(!widget.source.analysis.header));
		register({ id: 'data.import', title: labels.import, icon: Lxicon.folderOpened, menu: { id: sourceOptions, group: '3_import', order: 0 } }, widget => widget.importData('file'));
		register({ id: 'data.paste', title: labels.paste, icon: Lxicon.paste, menu: { id: sourceOptions, group: '3_import', order: 1 } }, widget => widget.importData('clipboard'));
		register({
			id: 'data.removeSource', title: labels.removeSource, icon: Lxicon.trash, destructive: true,
			menu: { id: sourceOptions, group: '4_remove', when: multipleSources.isEqualTo(true) }
		}, widget => widget.removeSource());

		const comment = { id: commentCommand, title: localize('comments.comment', 'Comment'), icon: Lxicon.shapeComment, precondition: cardTarget };
		registerArtifactCommentActions({ menu: Menus.DataCardContext, when: cardTarget }, comment);
		register(comment, widget => widget.commentAt());
		const cardAction = (condition: ContextKeyExpression | undefined, order: number, contextOrder: number, contextGroup = '4_manage', group = 'more_2') => {
			const when = ContextKeyExpr.and(cardTarget, condition);
			return {
				precondition: when, menu: [
					{ id: Menus.ArtifactFloatingToolbar, group, order, when },
					{ id: Menus.DataCardContext, group: contextGroup, order: contextOrder, when },
				],
			};
		};
		register({ id: 'data.limit', title: labels.top, icon: Lxicon.listOrdered, ...cardAction(group, 5, 5, '2_organize', 'more_1') }, widget => widget.visuals?.limit?.());
		register({ id: 'data.rename', title: labels.rename, icon: Lxicon.edit, ...cardAction(ContextKeyExpr.notEquals(selectedType.key, 'text'), 0, 0) }, widget => widget.visuals?.rename?.());
		register({ id: 'data.editText', title: labels.editText, icon: Lxicon.edit, ...cardAction(selectedType.isEqualTo('text'), 0, 0) }, widget => widget.visuals?.rename?.());
		register({ id: 'data.up', title: labels.up, icon: Lxicon.arrowUp, ...cardAction(canMoveUp.isEqualTo(true), 1, 8, '2_organize') }, widget => widget.visuals?.up?.());
		register({ id: 'data.down', title: labels.down, icon: Lxicon.arrowDown, ...cardAction(canMoveDown.isEqualTo(true), 2, 9, '2_organize') }, widget => widget.visuals?.down?.());
		register({ id: 'data.remove', title: labels.remove, icon: Lxicon.trash, destructive: true, ...cardAction(undefined, 3, 2) }, widget => widget.visuals?.remove?.());
		const reset = canReset.isEqualTo(true);
		register({
			id: 'data.reset', title: labels.reset, icon: Lxicon.refresh, precondition: ContextKeyExpr.and(data, reset, preview.isEqualTo(false)),
			menu: [
				{ id: Menus.ArtifactFloatingToolbar, group: 'more_2', order: 4, when: ContextKeyExpr.and(data, reset) },
				{ id: Menus.DataCardContext, group: '4_manage', order: 1, when: ContextKeyExpr.and(cardTarget, reset) },
			],
		}, widget => widget.visuals?.reset?.());
	}

	sourcePicker(addActions: readonly IAction[]): ToolBarMenu {
		const { source } = this;
		const link = source.current.source;
		return new DataSourceMenu(link?.name ?? labels.manual, Separator.join(
			source.datasets.map(({ id, source: item }, index) => action('source.' + index, item?.name ?? labels.manual, Lxicon.database, () => {
				if (source.current.id !== id) source.selectSource(id);
			}, id === source.current.id)), [...addActions]), link?.updatedAt);
	}

	private switchTo(view: View): void {
		if ((view === 'source') === !!this.preview.value) return;
		this.hideMenus();
		this.comments.hide();
		this.dashboard.hidden = view === 'source';
		if (view === 'source') {
			this.source.selectedWidgetId = undefined;
			this.toolbar.element.style.display = 'none';
			this.content.clear();
			this.dashboard.replaceChildren();
			const preview = this.preview.value = new DataSourcePreview(this.doc, this.source,
				(header, lifetime) => this.renderCommentPin(header, 'source:' + this.source.current.id, lifetime));
			this.linkLabel.set(undefined, undefined);
			this.domNode.append(preview.domNode);
			this.previewScope.value = this.scope.createScoped(preview.domNode);
			dataLinkFocus.bindTo(this.previewScope.value).set(true);
		} else {
			this.previewScope.clear();
			this.preview.clear();
			this.render();
		}
		this.comments.layout();
		this.updateEditorToolbar();
	}

	private commentAt(event?: MouseEvent): void {
		const card = event ? (event.target as Element).closest<HTMLElement>('[data-widget-id]') : this.dashboard.querySelector<HTMLElement>('.ash-data-card.selected');
		const id = this.preview.value ? 'source:' + this.source.current.id : card ? 'widget:' + card.dataset.widgetId : 'dashboard';
		this.comments.open(this.commentTarget(id), card ?? this.preview.value?.domNode ?? this.comments.element);
	}

	private openCardMenu(owner: HTMLElement, event?: MouseEvent): void {
		const controls = this.visuals;
		this.menu.show({
			menuId: Menus.DataCardContext,
			anchor: event ? { x: event.clientX, y: event.clientY, targetWindow: this.doc.defaultView! } : owner,
			resolveSubmenu: item => {
				const entry = visualItems.find(({ submenu }) => submenu === item.item.submenu);
				return entry && controls?.[entry.name];
			},
			autoSelectFirstItem: !event,
			restoreFocus: () => owner.focus({ preventScroll: true }),
		});
	}

	private async renameSource(): Promise<void> {
		const { source } = this;
		const link = source.current.source;
		const version = source.version.get();
		const name = (await this.quickInput.input({ title: labels.renameSource, value: link?.name ?? labels.manual }))?.trim();
		if (name && !this.isDisposed && version === source.version.get()) source.updateSource({ kind: 'manual', ...link, name });
	}

	private async checkpoint(version: number): Promise<void> {
		if (this.source.version.get() !== version || this.isDisposed) throw new Error(labels.changed);
		const target = dataVersions(this.store, this.source);
		const history = new ArtifactVersionHistory(this.files, dirname(dirname(target.resource)), target.resource);
		await history.checkpoint(target.capture(), 'before');
	}

	private async removeSource(): Promise<void> {
		const version = this.source.version.get();
		try {
			const result = await this.dialogs.confirm({ message: labels.removePrompt, detail: this.source.current.source?.name ?? labels.manual, primaryButton: labels.removeSource });
			if (!result.confirmed || this.isDisposed) return;
			await this.checkpoint(version);
			if (!this.isDisposed && this.source.version.get() === version) this.source.removeSource();
		} catch (error) { this.report(error); }
	}

	private report(error: unknown): void {
		if (!this.isDisposed) this.notifications.error(error instanceof Error ? error : String(error));
	}

	private async refresh(): Promise<void> {
		if (this.refreshing) return;
		const version = this.source.version.get();
		this.refreshing = true;
		this.updateEditorToolbar();
		try {
			const dataset = await refreshData(this.source, this.files, this.dialogs, false);
			if (!dataset || this.isDisposed) return;
			await this.checkpoint(version);
			if (this.isDisposed || version !== this.source.version.get()) return;
			this.source.restore(dataset);
			await this.store.save(this.source);
			status(labels.loaded);
		} catch (error) { this.report(error); }
		finally {
			if (!this.isDisposed) {
				this.refreshing = false;
				this.updateEditorToolbar();
			}
		}
	}

	private async importData(from: 'file' | 'clipboard', text?: string, mode: 'replace' | 'add' | 'relink' = 'replace'): Promise<void> {
		const version = this.source.version.get();
		try {
			let dataset: SourceInput;
			if (from === 'file') {
				const file = (await this.fileDialog.showOpenDialog({
					title: labels.import, canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
					filters: [{ name: 'CSV, TSV', extensions: ['csv', 'tsv'] }],
				}))?.[0];
				if (!file || this.isDisposed) return;
				dataset = await fileDataset(this.files, file);
				if (mode === 'relink' && !dataset.source?.uri) throw new Error(labels.unlinked);
			} else {
				const rows = parseTableText(text ?? await this.clipboard.readText(), 'auto');
				if (!rows?.some(row => row.some(cell => cell.trim()))) throw new Error(labels.invalid);
				dataset = { rows, source: { kind: 'clipboard', name: labels.clipboard, updatedAt: Date.now() } };
			}
			if (this.isDisposed) return;
			if (this.source.version.get() !== version) throw new Error(labels.changed);
			const occupied = !this.empty || !!this.source.current.source || !this.source.current.automatic;
			const relink = occupied && mode === 'relink'
				? refreshContent(this.source.content, this.source.current, this.source.analysis.header, dataset) : undefined;
			if (occupied && mode !== 'add') {
				const result = await this.dialogs.confirm({
					message: mode === 'relink' ? labels.relinkPrompt : labels.replace,
					detail: mode === 'relink' ? labels.relinkDetail : labels.replaceDetail, primaryButton: labels.confirm,
				});
				if (!result.confirmed || this.isDisposed) return;
				await this.checkpoint(version);
			}
			if (this.isDisposed) return;
			if (this.source.version.get() !== version) throw new Error(labels.changed);
			this.selected = -1;
			if (relink) this.source.restore(relink);
			else this.source.replaceSource(dataset, occupied && mode === 'add');
			this.switchTo('dashboard');
			this.focus();
		} catch (error) { this.report(error); }
	}

	private get empty(): boolean {
		return this.source.datasets.length === 1 && !this.source.dashboard.widgets.some(item => item.type === 'text')
			&& !this.source.rows.some(row => row.some(value => value.trim()));
	}

	private render(): void {
		const { doc, dashboard, source } = this;
		const focused = dashboard.contains(doc.activeElement);
		const scrollTop = dashboard.scrollTop;
		this.content.clear();
		dashboard.replaceChildren();
		this.toolbar.element.style.display = this.empty ? 'none' : '';
		if (this.empty) {
			this.select(-1);
			const welcome = h(doc, 'div', { className: 'ash-data-welcome' });
			appendIcon(Lxicon.chartColumn, welcome);
			const buttons = h(doc, 'div', { className: 'ash-data-buttons' });
			welcome.append(h(doc, 'h2', {}, labels.empty), h(doc, 'p', {}, labels.hint), buttons);
			this.content.add(new Button(buttons, { ...defaultButtonStyles, presentation: 'primary', label: labels.import, icon: Lxicon.folderOpened, onClick: () => void this.importData('file') }));
			this.content.add(new Button(buttons, { ...defaultButtonStyles, presentation: 'secondary', label: labels.paste, icon: Lxicon.paste, onClick: () => void this.importData('clipboard') }));
			this.renderCommentPin(welcome, 'dashboard');
			dashboard.append(welcome);
			return;
		}
		const analysis = source.analysis;
		const { widgets } = source.dashboard;
		const filter = analysis.filters.length > 0;
		const summary = h(doc, 'div', { className: 'ash-data-summary' });
		summary.append(h(doc, 'span', {}, filter ? labels.filtered + '  ' + analysis.filtered.length + ' / ' + analysis.records.length : labels.dashboard));
		this.renderCommentPin(summary, 'dashboard');
		const filterButton = this.content.add(new Button(summary, {
			...defaultButtonStyles, presentation: filter ? 'secondary' : 'quiet', icon: Lxicon.listFilter,
			label: filterLabel(analysis),
			onClick: () => this.menu.show({
				anchor: filterButton.element, actions: filterActions(source, this.quickInput), autoSelectFirstItem: true,
				restoreFocus: () => filterButton.element.focus({ preventScroll: true }),
			}),
		}));
		filterButton.element.setAttribute('aria-haspopup', 'menu');
		const body = h(doc, 'div', { className: 'ash-data-body' }, summary);
		dashboard.append(body);
		const cards = h(doc, 'div', { className: 'ash-data-cards' });
		body.append(cards);
		if (source.selectedWidgetId) this.selected = widgets.findIndex(widget => widget.id === source.selectedWidgetId);
		if (this.selected < 0) this.selected = Math.max(0, widgets.findIndex(item => item.type === 'bar' || item.type === 'line'));
		this.selected = Math.min(this.selected, Math.max(0, widgets.length - 1));
		if (!widgets.length) {
			body.append(h(doc, 'p', {}, labels.emptyLayout));
			if (filter) this.content.add(new Button(body, { ...defaultButtonStyles, presentation: 'secondary', label: labels.clear, onClick: () => source.setFilters([]) }));
		} else {
			for (const [index, item] of widgets.entries()) {
				const query = source.queryFor(item);
				const points = query ? source.result(query).labels : [];
				const title = visualTitle(source, item);
				const card = h(doc, 'section', {
					className: 'ash-data-card', attributes: {
						'data-visual': item.type, 'data-widget-id': item.id, 'data-index': String(index), 'aria-label': title, 'aria-haspopup': 'menu', tabindex: '0',
					}
				});
				const heading = h(doc, 'div', { className: 'ash-data-card-heading' }, h(doc, 'h3', {}, title));
				const show = (owner: HTMLElement, event?: MouseEvent) => {
					this.select(index);
					this.openCardMenu(owner, event);
				};
				this.renderCommentPin(heading, 'widget:' + item.id);
				const openLink = () => {
					this.select(index);
					void this.instantiation.get(ICommandService).executeCommand('data.openLink', this);
				};
				if (source.cardLink(item.id)) {
					const label = localize({ bundle: 'ash.artifacts', key: 'sheetOpenLink' }, 'Open link');
					this.content.add(new Button(heading, {
						...defaultButtonStyles, label, title: label, icon: Lxicon.link, iconOnly: true, presentation: 'quiet', onClick: openLink,
					}));
					this.content.add(addDisposableListener(card, 'click', event => {
						if (!(event.ctrlKey || event.metaKey) || (event.target as Element).closest('button, a, input')) return;
						stopEvent(event);
						openLink();
					}));
				}
				const edit = this.content.add(new Button(heading, {
					...defaultButtonStyles, label: labels.edit, title: labels.edit, icon: Lxicon.ellipsisLarge, iconOnly: true, presentation: 'quiet',
					onClick: () => show(edit.element),
				}));
				edit.element.setAttribute('aria-haspopup', 'menu');
				card.append(heading);
				this.content.add(addDisposableListener(card, 'focusin', () => this.select(index)));
				this.content.add(addDisposableListener(card, 'contextmenu', event => {
					stopEvent(event);
					card.focus({ preventScroll: true });
					show(card, event);
				}));
				this.content.add(addDisposableListener(card, 'keydown', event => {
					if (event.target !== card || event.isComposing || event.defaultPrevented) return;
					if (matchesResolvedChord(commentKey.chords[0], event)) {
						stopEvent(event);
						if (!event.repeat) void this.instantiation.get(ICommandService).executeCommand(commentCommand, this);
					} else if (event.key === 'Enter' || event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) {
						stopEvent(event);
						show(card);
					}
				}));
				const size = item.type === 'line' ? 500 : 10;
				const page = this.pages.get(index) ?? { groups: 0, series: 0 };
				const seriesCount = renderVisual(card, source, item, page.groups * size, size, page.series * seriesPageSize);
				this.pager(card, index, 'groups', points.length, size);
				this.pager(card, index, 'series', seriesCount, seriesPageSize);
				cards.append(card);
			}
		}
		this.select(this.selected);
		dashboard.scrollTop = scrollTop;
		if (focused) this.focus();
	}

	private pager(card: HTMLElement, index: number, axis: 'groups' | 'series', count: number, size: number): void {
		if (count <= size) return;
		const page = this.pages.get(index) ?? { groups: 0, series: 0 };
		const start = page[axis] * size;
		const footer = h(this.doc, 'div', { className: 'ash-data-pages', attributes: { 'data-axis': axis } });
		const turn = (delta: number) => {
			this.pages.set(index, axis === 'groups' ? { groups: page.groups + delta, series: 0 } : { ...page, series: page.series + delta });
			this.render();
			const buttons = this.dashboard.querySelectorAll<HTMLButtonElement>('.ash-data-card.selected [data-axis="' + axis + '"] button');
			const next = delta < 0 ? 0 : 1;
			(buttons[next]?.disabled ? buttons[1 - next] : buttons[next])?.focus({ preventScroll: true });
		};
		const prefix = axis === 'series' ? labels.seriesPage + ' ' : '';
		this.content.add(new Button(footer, { ...defaultButtonStyles, label: prefix + labels.previousPage, iconOnly: true, icon: Lxicon.arrowLeft, presentation: 'quiet', enabled: start > 0, onClick: () => turn(-1) }));
		footer.append(h(this.doc, 'span', {}, prefix + (start + 1) + '–' + Math.min(start + size, count) + ' / ' + count));
		this.content.add(new Button(footer, { ...defaultButtonStyles, label: prefix + labels.next, iconOnly: true, icon: Lxicon.arrowRight, presentation: 'quiet', enabled: start + size < count, onClick: () => turn(1) }));
		card.append(footer);
	}

	canInsertAssetText(): boolean { return !this.refreshing; }

	insertAssetText(text: string): void {
		this.switchTo('dashboard');
		this.commands().addText(text);
	}

	private commands() {
		const version = this.source.version.get();
		const selected = this.selected;
		return visualActions(this.source, this.selected, this.quickInput, (widgets, queries, index, sourceId) => {
			if (this.isDisposed || this.preview.value || !this.domNode.isConnected || this.selected !== selected || this.source.version.get() !== version) return;
			this.selected = index;
			this.source.selectedWidgetId = widgets[index]?.id;
			this.source.setDashboard(queries, widgets, sourceId);
			this.focus();
		});
	}

	private select(index: number): void {
		if (this.selected === index && this.dashboard.querySelector('.selected')) return;
		this.menu.hide();
		this.selected = index;
		const card = this.dashboard.querySelectorAll('.ash-data-card')[index];
		this.source.selectedWidgetId = card ? this.source.dashboard.widgets[index]?.id : undefined;
		this.dashboard.querySelector('.selected')?.classList.remove('selected');
		card?.classList.add('selected');
		const href = card && this.source.cardLink(this.source.dashboard.widgets[index].id);
		this.linkLabel.set(href ? dataLinkTargets(this).label(href) : undefined, undefined);
		const visuals = this.visuals = this.commands();
		this.scope.bufferChangeEvents(() => {
			this.scope.setContext(cardLinked.key, !!href);
			this.scope.setContext(selectedType.key, this.source.dashboard.widgets[index]?.type ?? '');
			this.scope.setContext(hasQuery.key, !!visuals.query);
			this.scope.setContext(grouped.key, visuals.query?.group != null);
			this.scope.setContext(timeSeries.key, !!visuals.grain);
			this.scope.setContext(multipleSources.key, this.source.datasets.length > 1);
			this.scope.setContext(canCalculate.key, !!visuals.calculated);
			this.scope.setContext(canMoveUp.key, !!visuals.up);
			this.scope.setContext(canMoveDown.key, !!visuals.down);
			this.scope.setContext(canReset.key, !!visuals.reset);
		});
		this.toolbar.actions.refresh();
	}

	public setTitle(title: string): void {
		this.domNode.setAttribute('aria-label', title);
	}
	public hideMenus(): void {
		this.menu.hide();
		this.toolbar.actions.hideDropdown();
	}
	public focus(): void {
		if (this.preview.value) this.preview.value.domNode.focus();
		else (this.selectedCard ?? (this.empty ? this.dashboard.querySelector('button') : this.dashboard))?.focus();
	}
	public getAccessibilityHelp(): string {
		return labels.help + '\n' + localize('sessions.artifacts.links.dataHelp', 'Use <keybinding:data.goToLocation> to go to the dashboard, a card or a source. Use <keybinding:data.copyLocationLink> to copy a link to the current location. On a card, press <keybinding:data.link> to add or edit a link. Press Enter to choose a destination or Escape to cancel.');
	}
	public getAccessibleContent(): string {
		if (this.preview.value) return this.preview.value.getAccessibleContent();
		if (this.empty) return labels.hint;
		return this.source.dashboard.widgets.map(widget => {
			const query = this.source.queryFor(widget);
			if (!query) return widget.title;
			const result = this.source.result(query);
			return visualTitle(this.source, widget) + '\n' + (result.series.map(series =>
				series.points.map(p => [series.name, p.label, p.value === undefined ? '—' : p.value + (query.comparison ? '%' : '')].filter(Boolean).join(' ')).join('\n')).join('\n') || labels.none);
		}).join('\n\n');
	}
}
