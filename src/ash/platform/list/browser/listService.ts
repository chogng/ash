import { Table, type ITableOptions } from '../../../base/browser/ui/table/tableWidget.js';
import type { ITableColumn, ITableRenderer, ITableVirtualDelegate } from '../../../base/browser/ui/table/table.js';
import { IContextKeyService, type IScopedContextKeyService } from '../../contextkey/browser/contextKeyService.js';
import { addDisposableListener, stopEvent } from '../../../base/browser/dom.js';
import type { IListRenderer, IListVirtualDelegate } from '../../../base/browser/ui/list/list.js';
import { List, type ListWidgetOptions } from '../../../base/browser/ui/list/listWidget.js';
import { defaultListStyles, defaultFindWidgetStyles } from '../../theme/browser/defaultStyles.js';
import { AsyncDataTree, CompressibleAsyncDataTree, type CompressibleAsyncDataTreeOptions, type AsyncDataTreeOptions } from '../../../base/browser/ui/tree/asyncDataTree.js';
import { ObjectTree, type ObjectTreeOptions, type ObjectTreeRendererOptions } from '../../../base/browser/ui/tree/objectTree.js';
import type { AsyncTreeDataSource, TreeIndentGuides } from '../../../base/browser/ui/tree/tree.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../configuration/common/configurationRegistry.js';
import type { IEditorOptions } from '../../editor/common/editor.js';
import { toOpenEditorOptions, type IOpenEditorOptions } from '../../editor/browser/editor.js';
import { Registry } from '../../registry/common/platform.js';

type ListOpenMode = 'doubleClick' | 'singleClick';
export type TreeExpandMode = 'doubleClick' | 'singleClick';

export interface ResourceOpenEvent<T> {
	readonly element: T;
	readonly editorOptions: IEditorOptions;
	readonly sideBySide: boolean;
	readonly browserEvent: MouseEvent | KeyboardEvent;
}

export interface ResourceNavigatorOptions {
	readonly configurationService: IConfigurationService;
	/** Overrides the configured open mode for widgets whose interaction requires a fixed policy. */
	readonly openOnSingleClick?: boolean;
}

interface WorkbenchListOptions<T> extends ListWidgetOptions<T>, ResourceNavigatorOptions {
	/** Set to false for command lists where moving the selection should not open an item. */
	readonly selectionNavigation?: boolean;
}

/** Flat workbench list with shared template caching and resource-opening semantics. */
export class WorkbenchList<T> extends List<T> {
	readonly onDidOpen: Event<ResourceOpenEvent<T>>;

	constructor(user: string, container: HTMLElement, virtualDelegate: IListVirtualDelegate<T>, renderers: readonly IListRenderer<T, any>[], options: WorkbenchListOptions<T>) {
		const { configurationService, openOnSingleClick, selectionNavigation = true, ...listOptions } = options;
		super(container, {
			domFocusable: true,
			keyboardNavigation: true,
			loopNavigation: false,
			scrolling: 'managed',
			...listOptions,
			virtualDelegate, renderers,
			ariaLabel: options.ariaLabel ?? user,
			styles: options.styles ?? defaultListStyles,
			smoothScrolling: options.smoothScrolling ?? configurationService.getValue<boolean>(ListConfiguration.smoothScrolling),
		});
		if (options.smoothScrolling === undefined) {
			this._register(configurationService.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration(ListConfiguration.smoothScrolling)) this.updateOptions({ smoothScrolling: configurationService.getValue<boolean>(ListConfiguration.smoothScrolling) });
			}));
		}
		if (options.keyboardNavigation !== false) {
			this._register(addDisposableListener(this.element, 'keydown', event => {
				if (event.target !== this.element || event.defaultPrevented || event.isComposing || this.activeIndex < 0) return;
				if (event.key !== 'Enter' && event.key !== ' ') return;
				stopEvent(event);
				this.setSelection([this.activeIndex], event);
				this.acceptActive(event);
			}));
		}
		this.onDidOpen = this._register(new ResourceNavigator<T>({
			onPointer: Event.map(this.onPointer, ({ item, browserEvent }) => ({ element: item, browserEvent })),
			onDidDoubleClick: Event.map(this.onDidDoubleClick, ({ item, browserEvent }) => ({ element: item, browserEvent })),
			onDidAccept: Event.map(this.onDidAccept, ({ item, browserEvent }) => ({ element: item, browserEvent })),
			onDidChangeSelection: selectionNavigation ? Event.map(this.onDidChangeSelection, ({ items, browserEvent }) => ({ elements: items, browserEvent })) : Event.None,
		}, configurationService, openOnSingleClick)).onDidOpen;
	}
}

export interface IWorkbenchTableOptions<T> extends ITableOptions<T>, ResourceNavigatorOptions {
	readonly selectionNavigation?: boolean;
}

/** Uses the same open policy as WorkbenchList while keeping native table cell navigation. */
export class WorkbenchTable<T> extends Table<T> {
	readonly contextKeyService: IScopedContextKeyService;
	readonly onDidOpen: Event<ResourceOpenEvent<T>>;
	private readonly contextMenu = this._register(new Emitter<ResourceInput<T, MouseEvent>>());
	readonly onContextMenu = this.contextMenu.event;

	constructor(user: string, container: HTMLElement, delegate: ITableVirtualDelegate<T>, columns: readonly ITableColumn<T, unknown>[],
		renderers: readonly ITableRenderer<unknown, unknown>[], options: IWorkbenchTableOptions<T>,
		@IContextKeyService contextKeys: IContextKeyService) {
		super(user, container, delegate, columns, renderers, { scrolling: 'managed', ...options });
		this.contextKeyService = this._register(contextKeys.createScoped(this.domNode));
		const hasSelection = this.contextKeyService.createKey<boolean>('listHasSelectionOrFocus', false);
		const update = () => hasSelection.set(this.getFocus().length > 0 || this.getSelection().length > 0);
		this._register(this.onDidChangeFocus(update));
		this._register(this.onDidChangeSelection(update));
		const pointer = this._register(new Emitter<ResourceInput<T, MouseEvent>>());
		const doubleClick = this._register(new Emitter<ResourceInput<T, MouseEvent>>());
		const accept = this._register(new Emitter<ResourceInput<T, KeyboardEvent>>());
		for (const type of ['click', 'dblclick', 'contextmenu', 'keydown'] as const) {
			this._register(addDisposableListener(this.domNode, type, event => {
				const target = event.target as HTMLElement;
				if (target.closest('button,a,input,select,textarea')) return;
				const row = target.closest<HTMLElement>('.ash-table-row');
				if (!row || !this.domNode.contains(row)) return;
				const index = Number(row.dataset.index);
				if (!Number.isInteger(index) || index < 0 || index >= this.length) return;
				const element = this.row(index);
				if ('key' in event) {
					if (!event.isComposing && (event.key === 'Enter' || event.key === ' ')) accept.fire({ element, browserEvent: event });
				} else if (event.type === 'contextmenu') {
					this.setFocus([index], event);
					this.contextMenu.fire({ element, browserEvent: event });
				} else {
					(event.type === 'click' ? pointer : doubleClick).fire({ element, browserEvent: event });
				}
			}));
		}
		this.onDidOpen = this._register(new ResourceNavigator<T>({
			onPointer: pointer.event, onDidDoubleClick: doubleClick.event, onDidAccept: accept.event,
			onDidChangeSelection: options.selectionNavigation ? Event.map(this.onDidChangeSelection, e => ({ elements: e.elements, browserEvent: e.browserEvent })) : Event.None,
		}, options.configurationService, options.openOnSingleClick)).onDidOpen;
	}
}

export type WorkbenchObjectTreeOptions<T> = (ObjectTreeOptions<T> | ObjectTreeRendererOptions<T>) & ResourceNavigatorOptions;

/** Platform-integrated ObjectTree with canonical resource-opening semantics. */
export class WorkbenchObjectTree<T> extends ObjectTree<T> {
	private readonly navigator: ResourceNavigator<T>;

	readonly onDidOpen: Event<ResourceOpenEvent<T>>;

	constructor(container: HTMLElement, options: WorkbenchObjectTreeOptions<T>) {
		const { configurationService, openOnSingleClick, ...treeOptions } = options;
		super(container, {
			...treeOptions,
			styles: treeOptions.styles ?? defaultListStyles,
			findWidgetStyles: treeOptions.findWidgetStyles ?? defaultFindWidgetStyles,
			smoothScrolling: treeOptions.smoothScrolling ?? configurationService.getValue<boolean>(ListConfiguration.smoothScrolling),
			indent: treeOptions.indent ?? configurationService.getValue<number>(ListConfiguration.treeIndent),
			indentGuides: treeOptions.indentGuides ?? configurationService.getValue<TreeIndentGuides>(ListConfiguration.treeRenderIndentGuides),
		});
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ListConfiguration.smoothScrolling) && options.smoothScrolling === undefined) this.updateOptions({ smoothScrolling: configurationService.getValue<boolean>(ListConfiguration.smoothScrolling) });
			if (event.affectsConfiguration(ListConfiguration.treeIndent) && options.indent === undefined) this.updateOptions({ indent: configurationService.getValue<number>(ListConfiguration.treeIndent) });
			if (event.affectsConfiguration(ListConfiguration.treeRenderIndentGuides) && options.indentGuides === undefined) this.updateOptions({ indentGuides: configurationService.getValue<TreeIndentGuides>(ListConfiguration.treeRenderIndentGuides) });
		}));
		this.navigator = this._register(new ResourceNavigator<T>(this, configurationService, openOnSingleClick));
		this.onDidOpen = this.navigator.onDidOpen;
	}
}

export interface WorkbenchAsyncDataTreeOptions<T> extends AsyncDataTreeOptions<T>, ResourceNavigatorOptions { }

/** Platform-integrated AsyncDataTree with the same open contract as other Workbench trees. */
export class WorkbenchAsyncDataTree<TInput, T> extends AsyncDataTree<TInput, T> {
	private readonly navigator: ResourceNavigator<T>;

	readonly onDidOpen: Event<ResourceOpenEvent<T>>;

	constructor(container: HTMLElement, dataSource: AsyncTreeDataSource<TInput, T>, options: WorkbenchAsyncDataTreeOptions<T>) {
		const { configurationService, openOnSingleClick, ...treeOptions } = options;
		super(container, dataSource, {
			...treeOptions,
			styles: treeOptions.styles ?? defaultListStyles,
			findWidgetStyles: treeOptions.findWidgetStyles ?? defaultFindWidgetStyles,
			smoothScrolling: treeOptions.smoothScrolling ?? configurationService.getValue<boolean>(ListConfiguration.smoothScrolling),
			indent: treeOptions.indent ?? configurationService.getValue<number>(ListConfiguration.treeIndent),
			indentGuides: treeOptions.indentGuides ?? configurationService.getValue<TreeIndentGuides>(ListConfiguration.treeRenderIndentGuides),
		});
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ListConfiguration.smoothScrolling) && options.smoothScrolling === undefined) this.updateOptions({ smoothScrolling: configurationService.getValue<boolean>(ListConfiguration.smoothScrolling) });
			if (event.affectsConfiguration(ListConfiguration.treeIndent) && options.indent === undefined) this.updateOptions({ indent: configurationService.getValue<number>(ListConfiguration.treeIndent) });
			if (event.affectsConfiguration(ListConfiguration.treeRenderIndentGuides) && options.indentGuides === undefined) this.updateOptions({ indentGuides: configurationService.getValue<TreeIndentGuides>(ListConfiguration.treeRenderIndentGuides) });
		}));
		this.navigator = this._register(new ResourceNavigator<T>(this, configurationService, openOnSingleClick));
		this.onDidOpen = this.navigator.onDidOpen;
	}
}

export interface WorkbenchCompressibleAsyncDataTreeOptions<T> extends CompressibleAsyncDataTreeOptions<T>, Pick<ResourceNavigatorOptions, 'openOnSingleClick'> { }

/** Workbench resource navigation over the shared compressed async tree. */
export class WorkbenchCompressibleAsyncDataTree<TInput, T> extends CompressibleAsyncDataTree<TInput, T> {
	readonly onDidOpen: Event<ResourceOpenEvent<T>>;

	constructor(container: HTMLElement, dataSource: AsyncTreeDataSource<TInput, T>, options: WorkbenchCompressibleAsyncDataTreeOptions<T>, @IConfigurationService configurationService: IConfigurationService) {
		const { openOnSingleClick, ...treeOptions } = options;
		super(container, dataSource, {
			...treeOptions,
			styles: treeOptions.styles ?? defaultListStyles,
			findWidgetStyles: treeOptions.findWidgetStyles ?? defaultFindWidgetStyles,
			smoothScrolling: treeOptions.smoothScrolling ?? configurationService.getValue<boolean>(ListConfiguration.smoothScrolling),
			indent: treeOptions.indent ?? configurationService.getValue<number>(ListConfiguration.treeIndent),
			indentGuides: treeOptions.indentGuides ?? configurationService.getValue<TreeIndentGuides>(ListConfiguration.treeRenderIndentGuides),
		});
		this.onDidOpen = this._register(new ResourceNavigator<T>(this, configurationService, openOnSingleClick)).onDidOpen;
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ListConfiguration.smoothScrolling) && options.smoothScrolling === undefined) this.updateOptions({ smoothScrolling: configurationService.getValue<boolean>(ListConfiguration.smoothScrolling) });
			if (event.affectsConfiguration(ListConfiguration.treeIndent) && options.indent === undefined) this.updateOptions({ indent: configurationService.getValue<number>(ListConfiguration.treeIndent) });
			if (event.affectsConfiguration(ListConfiguration.treeRenderIndentGuides) && options.indentGuides === undefined) this.updateOptions({ indentGuides: configurationService.getValue<TreeIndentGuides>(ListConfiguration.treeRenderIndentGuides) });
		}));
	}
}

interface ResourceInput<T, E> {
	readonly element: T;
	readonly browserEvent: E;
}

interface ResourceSelection<T> {
	readonly elements: readonly T[];
	readonly browserEvent: UIEvent | undefined;
}

interface ResourceNavigationWidget<T> {
	readonly onPointer: Event<ResourceInput<T, MouseEvent>>;
	readonly onDidDoubleClick: Event<ResourceInput<T, MouseEvent>>;
	readonly onDidAccept: Event<{ readonly element: T; readonly browserEvent?: MouseEvent | KeyboardEvent; }>;
	readonly onDidChangeSelection: Event<ResourceSelection<T>>;
}

/** Shared interaction policy behind every Platform List resource-capable wrapper. */
class ResourceNavigator<T> extends Disposable {
	private readonly _onDidOpen = this._register(new Emitter<ResourceOpenEvent<T>>());

	readonly onDidOpen: Event<ResourceOpenEvent<T>> = this._onDidOpen.event;

	constructor(widget: ResourceNavigationWidget<T>, private readonly configurationService: IConfigurationService, private readonly openOnSingleClick: boolean | undefined) {
		super();
		this._register(widget.onPointer((event) => this.onPointer(event)));
		this._register(widget.onDidDoubleClick((event) => this.onDoubleClick(event)));
		this._register(widget.onDidAccept(({ element, browserEvent }) => {
			if (isKeyboardEvent(browserEvent)) this.onAccept({ element, browserEvent });
		}));
		this._register(widget.onDidChangeSelection((event) => this.onSelection(event)));
	}

	private onPointer(event: ResourceInput<T, MouseEvent>): void {
		if (!this.shouldOpenOnSingleClick() || event.browserEvent.detail === 2) return;
		this.open(event.element, toOpenEditorOptions(event.browserEvent), event.browserEvent);
	}

	private onDoubleClick(event: ResourceInput<T, MouseEvent>): void {
		this.open(event.element, toOpenEditorOptions(event.browserEvent, true), event.browserEvent);
	}

	private onAccept(event: ResourceInput<T, KeyboardEvent>): void {
		this.open(event.element, {
			editorOptions: { pinned: event.browserEvent.key !== ' ', preserveFocus: event.browserEvent.key === ' ' },
			openToSide: event.browserEvent.ctrlKey || event.browserEvent.metaKey || event.browserEvent.altKey,
		}, event.browserEvent);
	}

	private onSelection(event: ResourceSelection<T>): void {
		if (!isKeyboardEvent(event.browserEvent) || event.elements.length !== 1 || event.browserEvent.key === 'Enter' || event.browserEvent.key === ' ') return;
		this.open(event.elements[0]!, { editorOptions: { pinned: false, preserveFocus: true }, openToSide: false }, event.browserEvent);
	}

	private shouldOpenOnSingleClick(): boolean {
		return this.openOnSingleClick ?? this.configurationService.getValue<ListOpenMode>(ListConfiguration.openMode) === 'singleClick';
	}

	private open(element: T, options: IOpenEditorOptions, browserEvent: MouseEvent | KeyboardEvent): void {
		this._onDidOpen.fire(Object.freeze({ element, editorOptions: Object.freeze(options.editorOptions), sideBySide: options.openToSide, browserEvent }));
	}
}

function isKeyboardEvent(event: UIEvent | undefined): event is KeyboardEvent {
	return event !== undefined && typeof (event as KeyboardEvent).key === 'string';
}

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);

export const ListConfiguration = Object.freeze({
	smoothScrolling: configurationRegistry.registerConfiguration<boolean>({
		key: 'workbench.list.smoothScrolling',
		defaultValue: false,
		scope: ConfigurationScope.WINDOW,
		schema: { type: 'boolean' },
		parse(value: unknown): boolean {
			if (typeof value !== 'boolean') throw new TypeError(localize('list.smoothScrollingInvalid', 'List smooth scrolling must be a boolean'));
			return value;
		},
		setting: {
			valueType: 'boolean',
			get title() { return localize('list.smoothScrollingTitle', 'Smooth scrolling in lists'); },
			get description() { return localize('list.smoothScrollingDescription', 'Controls whether lists and trees scroll with a short animation.'); },
		},
	}),
	treeIndent: configurationRegistry.registerConfiguration<number>({
		key: 'workbench.tree.indent',
		defaultValue: 8,
		scope: ConfigurationScope.WINDOW,
		schema: { type: 'number', minimum: 4, maximum: 40 },
		parse(value: unknown): number {
			if (typeof value !== 'number' || !Number.isFinite(value) || value < 4 || value > 40) throw new TypeError(localize('list.treeIndentInvalid', 'Tree indent must be between 4 and 40 pixels'));
			return value;
		},
		setting: {
			valueType: 'number',
			get title() { return localize('list.treeIndentTitle', 'Tree indentation'); },
			get description() { return localize('list.treeIndentDescription', 'Controls tree indentation in pixels.'); },
			minimum: 4,
			maximum: 40,
		},
	}),
	treeRenderIndentGuides: configurationRegistry.registerConfiguration<'none' | 'onHover' | 'always'>({
		key: 'workbench.tree.renderIndentGuides',
		defaultValue: 'onHover',
		scope: ConfigurationScope.WINDOW,
		schema: { type: 'string', enum: ['none', 'onHover', 'always'] },
		parse(value: unknown): 'none' | 'onHover' | 'always' {
			if (value !== 'none' && value !== 'onHover' && value !== 'always') throw new TypeError(localize('list.treeGuidesInvalid', 'Unknown tree indent guide mode: {0}', String(value)));
			return value;
		},
		setting: {
			valueType: 'select',
			get title() { return localize('list.treeGuidesTitle', 'Tree indent guides'); },
			get description() { return localize('list.treeGuidesDescription', 'Controls when tree indent guides are visible.'); },
			get options() {
				return [
					{ value: 'none', label: localize('list.treeGuidesNone', 'None') },
					{ value: 'onHover', label: localize('list.treeGuidesOnHover', 'On hover') },
					{ value: 'always', label: localize('list.treeGuidesAlways', 'Always') },
				] as const;
			},
		},
	}),
	openMode: configurationRegistry.registerConfiguration<ListOpenMode>({
		key: 'workbench.list.openMode',
		defaultValue: 'singleClick',
		parse(value: unknown): ListOpenMode {
			if (value !== 'singleClick' && value !== 'doubleClick') throw new TypeError(`Unknown list open mode: ${String(value)}`);
			return value;
		},
	}),
	treeExpandMode: configurationRegistry.registerConfiguration<TreeExpandMode>({
		key: 'workbench.tree.expandMode',
		defaultValue: 'singleClick',
		parse(value: unknown): TreeExpandMode {
			if (value !== 'singleClick' && value !== 'doubleClick') throw new TypeError(`Unknown tree expand mode: ${String(value)}`);
			return value;
		},
	}),
});
