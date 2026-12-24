import './dataEditorWidget.css';
import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { dirname } from '../../../../base/common/resources.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { FloatingToolbar } from '../../../../platform/actions/browser/floatingToolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ArtifactVersionHistory } from '../../artifact/browser/artifactVersionHistory.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactContextMenu, artifactDropdownProvider } from '../../artifact/browser/widget/artifactContextMenu.js';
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
import { dataVersions } from './dataVersions.js';

type View = 'dashboard' | 'source';

export class DataEditorWidget extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly views: SegmentedControl<View>;
	private readonly dashboard: HTMLElement;
	private readonly preview = this._register(new MutableDisposable<DataSourcePreview>());
	private readonly content = this._register(new DisposableStore());
	private readonly toolbar: FloatingToolbar;
	private readonly menu: ArtifactContextMenu;
	private readonly pages = new Map<number, { groups: number; series: number; }>();
	private selected = -1;

	constructor(
		private readonly doc: Document, title: string, public readonly source: DataModel,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IFileDialogService private readonly fileDialog: IFileDialogService,
		@IFileService private readonly files: IFileService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IArtifactDraftService private readonly store: IArtifactDraftService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
	) {
		super();
		this.domNode = h(doc, 'section', { className: 'ash-data-workspace', attributes: { 'data-artifact-mode': 'data', 'aria-label': title } });
		this._register(toDisposable(() => this.domNode.remove()));
		const scope = this._register(contextKeys.createScoped(this.domNode));
		ArtifactKindContext.bindTo(scope).set('data');
		const scoped = this._register(instantiation.createChild(new ServiceCollection([IContextKeyService, scope])));
		this.menu = this._register(scoped.createInstance(ArtifactContextMenu, { getActionsContext: () => this }));
		const header = h(doc, 'div', { className: 'ash-data-header' });
		this.views = this._register(new SegmentedControl<View>(header, {
			ariaLabel: labels.view, sizing: 'content', selectedId: 'dashboard',
			items: [{ id: 'dashboard', label: labels.dashboard }, { id: 'source', label: labels.source }],
			onActivate: view => this.switchTo(view),
		}));
		const controls = h(doc, 'div', { className: 'ash-data-sources' });
		header.append(controls);
		const picker = this._register(new Button(controls, {
			...defaultButtonStyles, label: labels.sources, icon: Lxicon.database, presentation: 'quiet',
			onClick: () => this.openMenu(picker.element, Separator.join(source.datasets.map(({ id, source: link }, index) =>
				action('source.' + index, link?.name ?? labels.manual, Lxicon.database, () => {
					if (source.current.id !== id) source.selectSource(id);
				}, id === source.current.id)), this.addSourceActions())),
		}));
		picker.element.classList.add('ash-data-source-picker');
		picker.element.setAttribute('aria-haspopup', 'menu');
		const refresh = this._register(new Button(controls, {
			...defaultButtonStyles, label: labels.refresh, title: labels.refresh, icon: Lxicon.refresh, iconOnly: true, presentation: 'quiet',
			onClick: () => void this.refresh(refresh),
		}));
		const options = this._register(new Button(controls, {
			...defaultButtonStyles, label: labels.settings, title: labels.settings, icon: Lxicon.ellipsis, iconOnly: true, presentation: 'quiet',
			onClick: () => this.openMenu(options.element, this.sourceActions()),
		}));
		options.element.setAttribute('aria-haspopup', 'menu');
		this._register(autorun(reader => {
			source.version.read(reader);
			const link = source.current.source;
			picker.hidden = !link && source.datasets.length === 1;
			picker.label = link?.name ?? labels.manual;
			picker.element.setAttribute('aria-label', picker.label);
			picker.setTitle([picker.label, link?.updatedAt && new Date(link.updatedAt).toLocaleString()].filter(Boolean).join(' · '));
			refresh.hidden = !link?.uri;
		}));
		this.dashboard = h(doc, 'div', { className: 'ash-data-dashboard', attributes: { 'aria-label': labels.dashboard, role: 'region' } });
		this.toolbar = this._register(scoped.createInstance(FloatingToolbar, this.domNode, {
			menuId: Menus.ArtifactToolbar,
			horizontalInset: 16,
			actionContext: this,
			ariaLabel: labels.visuals,
			compact: true,
			contextMenuProvider: artifactDropdownProvider(scoped.get(IContextMenuService)),
		}));
		this.domNode.append(header, this.dashboard, this.toolbar.element);
		this._register(addDisposableListener(this.domNode, 'paste', event => {
			const text = event.clipboardData?.getData('text/plain');
			if (!this.preview.value && text) {
				event.preventDefault();
				void this.importData('clipboard', text);
			}
		}));
		this._register(autorun(reader => {
			source.version.read(reader);
			this.menu.hide();
			this.toolbar.actions.hideDropdown();
			this.pages.clear();
			if (!this.preview.value) this.render();
		}));
	}

	private switchTo(view: View): void {
		if ((view === 'source') === !!this.preview.value) return;
		this.hideMenus();
		this.views.setSelection(view);
		this.dashboard.hidden = view === 'source';
		if (view === 'source') {
			this.source.selectedWidgetId = undefined;
			this.toolbar.element.style.display = 'none';
			this.content.clear();
			this.dashboard.replaceChildren();
			const preview = this.preview.value = new DataSourcePreview(this.doc, this.source);
			this.domNode.append(preview.domNode);
		} else {
			this.preview.clear();
			this.render();
		}
	}

	private openMenu(owner: HTMLElement, actions: readonly IAction[], event?: MouseEvent): void {
		this.menu.show({
			anchor: event ? { x: event.clientX, y: event.clientY, targetWindow: this.doc.defaultView! } : owner,
			actions, autoSelectFirstItem: !event,
			restoreFocus: () => owner.focus({ preventScroll: true }),
		});
	}

	private addSourceActions(): IAction[] {
		return [
			action('addFile', labels.addFile, Lxicon.add, () => this.importData('file', undefined, 'add')),
			action('addClipboard', labels.addClipboard, Lxicon.paste, () => this.importData('clipboard', undefined, 'add')),
		];
	}

	private sourceActions(): IAction[] {
		const { source } = this;
		const link = source.current.source;
		return Separator.join(this.addSourceActions(), [
			action('renameSource', labels.renameSource, Lxicon.edit, async () => {
				const version = source.version.get();
				const name = (await this.quickInput.input({ title: labels.renameSource, value: link?.name ?? labels.manual }))?.trim();
				if (name && !this.isDisposed && version === source.version.get()) source.updateSource({ kind: 'manual', ...link, name });
			}),
			action('relink', labels.relink, Lxicon.link, () => this.importData('file', undefined, 'relink')),
			...(link?.uri ? [action('detach', labels.detach, Lxicon.close, () => {
				source.updateSource({ name: link.name, kind: 'snapshot', updatedAt: link.updatedAt });
			})] : []),
			action('headers', labels.header, Lxicon.layoutGrid, () => source.setHeader(!source.analysis.header), source.analysis.header),
		], [
			action('import', labels.import, Lxicon.folderOpened, () => this.importData('file')),
			action('paste', labels.paste, Lxicon.paste, () => this.importData('clipboard')),
		], source.datasets.length > 1 ? [{
			...action('removeSource', labels.removeSource, Lxicon.trash, () => this.removeSource()), destructive: true,
		}] : []);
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

	private async refresh(button: Button): Promise<void> {
		const version = this.source.version.get();
		button.enabled = false;
		button.setTitle(labels.loading);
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
				button.enabled = true;
				button.setTitle(labels.refresh);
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
			this.source.selectedWidgetId = undefined;
			const welcome = h(doc, 'div', { className: 'ash-data-welcome' });
			appendIcon(Lxicon.chartColumn, welcome);
			const buttons = h(doc, 'div', { className: 'ash-data-buttons' });
			welcome.append(h(doc, 'h2', {}, labels.empty), h(doc, 'p', {}, labels.hint), buttons);
			this.content.add(new Button(buttons, { ...defaultButtonStyles, presentation: 'primary', label: labels.import, icon: Lxicon.folderOpened, onClick: () => void this.importData('file') }));
			this.content.add(new Button(buttons, { ...defaultButtonStyles, presentation: 'secondary', label: labels.paste, icon: Lxicon.paste, onClick: () => void this.importData('clipboard') }));
			dashboard.append(welcome);
			return;
		}
		const analysis = source.analysis;
		const { widgets } = source.dashboard;
		const filter = analysis.filters.length > 0;
		const summary = h(doc, 'div', { className: 'ash-data-summary' });
		summary.append(h(doc, 'span', {}, filter ? labels.filtered + '  ' + analysis.filtered.length + ' / ' + analysis.records.length : labels.dashboard));
		const filterButton = this.content.add(new Button(summary, {
			...defaultButtonStyles, presentation: filter ? 'secondary' : 'quiet', icon: Lxicon.listFilter,
			label: filterLabel(analysis),
			onClick: () => this.openMenu(filterButton.element, filterActions(source, this.quickInput)),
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
					this.openMenu(owner, this.commands().menu, event);
				};
				const edit = this.content.add(new Button(heading, {
					...defaultButtonStyles, label: labels.edit, title: labels.edit, icon: Lxicon.ellipsis, iconOnly: true, presentation: 'quiet',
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
					if (event.target === card && (event.key === 'Enter' || event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) {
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

	private commands() {
		const version = this.source.version.get();
		return visualActions(this.source, this.selected, this.quickInput, (widgets, queries, index, sourceId) => {
			if (this.isDisposed || this.source.version.get() !== version) return;
			this.selected = index;
			this.source.selectedWidgetId = widgets[index]?.id;
			this.source.setDashboard(queries, widgets, sourceId);
			this.focus();
		});
	}

	private select(index: number): void {
		if (this.selected === index && this.dashboard.querySelector('.selected')) return;
		this.selected = index;
		const card = this.dashboard.querySelectorAll('.ash-data-card')[index];
		this.source.selectedWidgetId = card ? this.source.dashboard.widgets[index]?.id : undefined;
		this.dashboard.querySelector('.selected')?.classList.remove('selected');
		card?.classList.add('selected');
		const { primary, secondary } = this.commands();
		this.toolbar.setActions(primary, secondary);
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
		else (this.dashboard.querySelector<HTMLElement>('.ash-data-card.selected') ?? this.dashboard.querySelector('button'))?.focus();
	}
	public getAccessibilityHelp(): string { return labels.help; }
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
