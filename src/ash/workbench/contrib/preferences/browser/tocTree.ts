import { defaultFindWidgetStyles, defaultListStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { h } from '../../../../base/browser/dom.js';
import { ObjectTree, type ObjectTreeCollapseStateChangeEvent, type ObjectTreeFindResult } from '../../../../base/browser/ui/tree/objectTree.js';
import type { ObjectTreeElement } from '../../../../base/browser/ui/tree/objectTreeModel.js';
import { TreeFindMatchType, TreeFindMode } from '../../../../base/browser/ui/tree/tree.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { SettingsNavigation, type SettingsCategoryDescriptor, type SettingsCategoryGroupDescriptor, type SettingsNavigationDescriptor } from './settingsLayout.js';
import type { SettingsTreeModel } from './settingsTreeModels.js';

export type SettingsTOCEntry =
	| { readonly kind: 'group'; readonly id: string; readonly group: SettingsCategoryGroupDescriptor; }
	| { readonly kind: 'category'; readonly id: string; readonly category: SettingsCategoryDescriptor; readonly searchKeywords: readonly string[]; };

export type SettingsTOCOpenEntry = Extract<SettingsTOCEntry, { readonly kind: 'category'; }>;

export interface TOCTreeOptions {
	readonly ariaLabel: string;
	readonly categoryLabel: (category: SettingsCategoryDescriptor) => string;
	readonly categoryDescription: (category: SettingsCategoryDescriptor) => string;
	readonly groupLabel: (group: SettingsCategoryGroupDescriptor) => string;
	readonly groupDescription: (group: SettingsCategoryGroupDescriptor) => string;
}

/** Projects the product hierarchy and contributed layout groups into Settings TOC entries. */
export class TOCTreeModel {
	constructor(
		private readonly content: Pick<SettingsTreeModel<unknown>, 'isSearching' | 'getNode' | 'countVisibleItems'>,
		private readonly navigation: () => readonly SettingsNavigationDescriptor[] = () => SettingsNavigation,
	) { }

	public get isSearching(): boolean {
		return this.content.isSearching;
	}

	public get children(): readonly ObjectTreeElement<SettingsTOCEntry>[] {
		return this.navigation().flatMap(entry => {
			const node = this.navigationElement(entry);
			return node ? [node] : [];
		});
	}

	private navigationElement(entry: SettingsNavigationDescriptor): ObjectTreeElement<SettingsTOCEntry> | undefined {
		if ('categories' in entry) {
			const children = entry.categories.flatMap(category => {
				const node = this.categoryElement(category);
				return node ? [node] : [];
			});
			if (children.length === 0) return undefined;
			return {
				element: { kind: 'group', id: `group.${entry.id}`, group: entry },
				children,
				collapsible: true,
				collapsed: true,
			};
		}
		return this.categoryElement(entry);
	}

	private contentSearchKeywords(categoryId: string): readonly string[] {
		const keywords: string[] = [];
		const visit = (id: string): void => {
			const node = this.content.getNode(id);
			if (!node) return;
			keywords.push(node.element.id, node.element.title, node.element.description, ...node.element.keywords ?? []);
			for (const child of node.children) visit(child.element.id);
		};
		visit(categoryId);
		return keywords;
	}

	private categoryElement(category: SettingsCategoryDescriptor): ObjectTreeElement<SettingsTOCEntry> | undefined {
		if (this.content.isSearching && this.content.countVisibleItems(category.id) === 0) return undefined;
		// Extension-declared sections use the same IDs as their content groups.
		const children = category.id.startsWith('extension.') && category.groups.length > 1
			? category.groups.flatMap(group => {
				const child = this.categoryElement({
					...category,
					id: `${category.id}.group.${group.id}`,
					label: group.label,
					description: group.description,
					groups: [],
				});
				return child ? [child] : [];
			})
			: [];
		return {
			element: { kind: 'category', id: category.id, category, searchKeywords: this.contentSearchKeywords(category.id) },
			children,
			collapsible: children.length > 0,
		};
	}
}

/** Settings table of contents backed exclusively by TOCTreeModel/layout identities. */
export class TOCTree extends Disposable {
	public readonly element: HTMLDivElement;
	private readonly openEmitter = this._register(new Emitter<SettingsTOCOpenEntry>());
	private readonly tree: ObjectTree<SettingsTOCEntry>;

	public readonly onDidOpen: Event<SettingsTOCOpenEntry> = this.openEmitter.event;
	public readonly onDidChangeCollapseState: Event<ObjectTreeCollapseStateChangeEvent<SettingsTOCEntry>>;
	public readonly onDidChangeFind: Event<ObjectTreeFindResult<SettingsTOCEntry>>;

	constructor(container: HTMLElement, private readonly model: TOCTreeModel, private readonly options: TOCTreeOptions) {
		super();
		const document = container.ownerDocument;
		this.tree = this._register(new ObjectTree(container, {
			styles: defaultListStyles,
			findWidgetStyles: defaultFindWidgetStyles,
			ariaLabel: options.ariaLabel,
			scrolling: 'managed',
			expandOnlyOnTwistieClick: false,
			findMatchType: TreeFindMatchType.Contiguous,
			findMode: TreeFindMode.Filter,
			getHeight: document.defaultView?.ResizeObserver ? () => 26 : undefined,
			indent: 12,
			keyboardNavigationLabelProvider: {
				getKeyboardNavigationLabel: entry => this.keyboardLabel(entry),
			},
			modelOptions: {
				defaultCollapseState: 'collapsed',
				identityProvider: { getId: entry => entry.id },
			},
			selectionPresentation: 'subtle',
			renderElement: entry => this.renderEntry(document, entry),
		}));
		this.tree.domNode.classList.add('ash-settings-sidebar-scrollable');
		this.element = this.tree.element;
		this.element.classList.add('ash-settings-navigation-tree', 'ash-settings-toc-tree');
		this.tree.setChildren(model.children);
		this.onDidChangeCollapseState = this.tree.onDidChangeCollapseState;
		this.onDidChangeFind = this.tree.onDidChangeFind;
		this._register(this.tree.onDidChangeSelection(({ elements, browserEvent }) => {
			const entry = elements[0];
			if (entry && entry.kind !== 'group' && browserEvent) this.openEmitter.fire(entry);
		}));
		this._register(this.tree.onDidAccept(({ element, node }) => {
			if (node.collapsible) this.tree.toggleCollapsed(element.id);
			if (element.kind !== 'group') this.openEmitter.fire(element);
		}));
	}

	public get focus(): SettingsTOCEntry | undefined {
		return this.tree.focus;
	}

	public refresh(): void {
		const selection = this.tree.selection.map(entry => entry.id);
		const focus = this.tree.focus?.id;
		this.tree.setChildren(this.model.children);
		this.tree.setSelection(selection.filter(id => this.tree.model.has(id)));
		if (focus && this.tree.model.has(focus)) this.tree.setFocus(focus);
	}

	public expandTo(id: string): boolean {
		return this.tree.model.has(id) && this.tree.expandTo(id);
	}

	public setSelection(ids: readonly string[]): void {
		this.tree.setSelection(ids.filter(id => this.tree.model.has(id)));
	}

	public setFindPattern(pattern: string): void {
		// Matching settings already determine category membership. A second text
		// filter would discard valid categories for queries containing only filters.
		this.tree.findMode = this.model.isSearching ? TreeFindMode.Highlight : TreeFindMode.Filter;
		this.tree.setFindPattern(pattern);
	}

	public scrollToTop(): void {
		this.tree.scrollTop = 0;
	}

	public domFocus(): void {
		this.tree.domFocus();
	}

	public rerender(): void {
		this.tree.rerender();
	}

	private keyboardLabel(entry: SettingsTOCEntry): string {
		if (entry.kind === 'group') return `${this.options.groupLabel(entry.group)} ${this.options.groupDescription(entry.group)}`;
		return [
			this.options.categoryLabel(entry.category),
			this.options.categoryDescription(entry.category),
			...(entry.category.keywords ?? []),
			...entry.searchKeywords,
		].join(' ');
	}

	private renderEntry(document: Document, entry: SettingsTOCEntry): HTMLElement {
		const label = h(document, 'span');
		label.className = 'ash-settings-navigation-label';
		if (entry.kind === 'group') label.dataset.settingsGroupId = entry.group.id;
		else label.dataset.settingsCategoryId = entry.category.id;
		label.textContent = entry.kind === 'group'
			? this.options.groupLabel(entry.group)
			: this.options.categoryLabel(entry.category);
		return label;
	}
}
