import { h } from '../../../../../base/browser/dom.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import type { ObjectTreeElement } from '../../../../../base/browser/ui/tree/objectTreeModel.js';
import { ObjectTreeElementCollapseState } from '../../../../../base/browser/ui/tree/tree.js';
import { Event } from '../../../../../base/common/event.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun, observableFromEvent } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { defaultListStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { ViewPane, type IViewPaneOptions } from '../../../../../workbench/browser/parts/views/viewPane.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { CustomizeEditorPane } from '../customizeEditor.js';

import '../media/customizeView.css';

type ResourceGroup = 'plugins' | 'skills';
const sidebarRowHeight = 32;
type NavigationItem = {
	readonly kind: 'catalog';
	readonly id: 'discover' | ResourceGroup | 'connectors';
	readonly label: string;
} | {
	readonly kind: 'resource';
	readonly id: string;
	readonly category: ResourceGroup;
	readonly resourceId: string;
	readonly label: string;
};

function resourceTreeId(category: ResourceGroup, id: string): string {
	return `${category}:${id}`;
}

/** Projects the retained Customize editor's catalog into the Sessions sidebar. */
export class CustomizeView extends ViewPane {
	private readonly tree: WorkbenchObjectTree<NavigationItem>;

	constructor(
		parent: HTMLElement,
		options: IViewPaneOptions,
		@IEditorService editors: IEditorService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IAccessibleViewService accessible: IAccessibleViewService,
		@IConfigurationService configurationService: IConfigurationService,
		@IStorageService storage: IStorageService,
	) {
		super(parent, options);
		const document = this.contentElement.ownerDocument;
		const title = localize('customize.title', 'Customize');
		const verbosity = AccessibilityVerbositySettingId.Customize;
		const root = h(document, 'nav', { className: 'ash-sessions-sidebar-links ash-customize-navigation', attributes: { 'aria-label': title } });
		this.contentElement.append(root);
		this.tree = this._register(new WorkbenchObjectTree<NavigationItem>(root, {
			configurationService,
			ariaLabel: title,
			styles: {
				...defaultListStyles,
				listHoverBackground: 'var(--ash-sessions-sidebar-hover-background)',
				listActiveSelectionBackground: 'var(--ash-tabList-activeBackground)',
				listInactiveSelectionBackground: 'var(--ash-tabList-activeBackground)',
			},
			scrolling: 'managed',
			getHeight: item => sidebarRowHeight + (item.kind === 'resource' ? 2 : item.id === 'discover' ? 0 : 8),
			reuseRows: true,
			indent: 0,
			indentGuides: 'none',
			multipleSelectionSupport: false,
			expandOnlyOnTwistieClick: true,
			expandOnDoubleClick: false,
			modelOptions: { identityProvider: { getId: item => item.id } },
			accessibilityProvider: { getAriaLabel: item => item.label },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: item => item.label },
			rowClassName: item => item.kind === 'resource' ? 'ash-customize-resource-row'
				: item.id === 'discover' ? undefined : 'ash-customize-category-row',
			renderElement: item => {
				const label = h(document, 'span', { className: 'ash-customize-navigation-label', properties: { title: item.label } }, item.label);
				const row = h(document, 'span', { className: 'ash-customize-navigation-item' });
				if (item.kind === 'resource') appendIcon(item.category === 'skills' ? Lxicon.skill : Lxicon.extensions, row);
				else if (item.id === 'discover') appendIcon(Lxicon.telescope, row);
				row.append(label);
				return row;
			},
			renderTwistie: (_item, state, container) => {
				container.classList.toggle('ash-tree-twistie-hidden', !state.collapsible);
				if (state.collapsible) appendIcon(state.expanded ? Lxicon.chevronDownCompact : Lxicon.chevronRightCompact, container);
			},
		}));
		this.tree.domNode.classList.add('ash-customize-navigation-tree');
		const hint = accessible.getOpenAriaHint(verbosity);
		if (hint) this.tree.element.setAttribute('aria-description', hint);
		this._register(contextKeys.createScoped(root)).createKey('sessionsCustomizeSidebarFocused', true);

		const activePane = () => editors.visibleEditorPanes.find(pane => pane instanceof CustomizeEditorPane);
		const pane = observableFromEvent(this, Event.any(editors.onDidActiveEditorChange, editors.onDidVisibleEditorsChange), activePane);
		const syncSelection = (state = activePane()?.navigation.get()) => {
			const selected = state?.selected && resourceTreeId(state.selected.category, state.selected.id);
			const current = selected && this.tree.getVisibleElements().some(item => item.id === selected) ? selected : state?.current;
			if (this.tree.selection[0]?.id !== current) this.tree.setSelection(current ? [current] : []);
		};
		const open = (item: NavigationItem) => {
			const editor = activePane();
			if (item.kind === 'catalog') editor?.openSidebarCatalog(item.id);
			else editor?.openSidebarResource(item.category, item.resourceId, () => this.focusItem(item.id, item.category));
		};
		this._register(this.tree.onPointer(({ element, browserEvent }) => {
			if (browserEvent.button === 0) open(element);
		}));
		this._register(this.tree.onDidAccept(({ element }) => open(element)));
		this._register(this.tree.onDidChangeSelection(({ browserEvent }) => {
			// Moving focus through the tree does not change the catalog shown in the editor.
			if (browserEvent) syncSelection();
		}));
		const collapseKey = (id: string) => `sessions.customize.sidebar.collapsed.${id}`;
		this._register(this.tree.onDidChangeCollapseState(({ element, collapsed, browserEvent }) => {
			if (browserEvent) storage.store(collapseKey(element.id), collapsed, StorageScope.PROFILE, StorageTarget.MACHINE);
			syncSelection();
		}));

		const discover: ObjectTreeElement<NavigationItem> = { element: { kind: 'catalog', id: 'discover', label: localize('customize.discover', 'Discover') } };
		const connections: ObjectTreeElement<NavigationItem> = { element: { kind: 'catalog', id: 'connectors', label: localize('customize.connections', 'Connections') } };
		const groups = [
			{ id: 'plugins', label: localize('customize.plugins', 'Plugins') },
			{ id: 'skills', label: localize('customize.skills', 'Skills') },
		] as const;
		this._register(autorun(reader => {
			const state = pane.read(reader)?.navigation.read(reader);
			if (!state) {
				this.tree.setChildren([]);
				return;
			}
			const branches = groups.map(({ id, label }): ObjectTreeElement<NavigationItem> => ({
				element: { kind: 'catalog', id, label },
				collapsed: storage.getBoolean(collapseKey(id), StorageScope.PROFILE, false)
					? ObjectTreeElementCollapseState.Collapsed : ObjectTreeElementCollapseState.Expanded,
				children: [...state[id]].sort((left, right) => left.name.localeCompare(right.name)).map(item => ({
					element: { kind: 'resource', id: resourceTreeId(id, item.id), category: id, resourceId: item.id, label: item.name },
				})),
			}));
			this.tree.setChildren([discover, ...branches, connections]);
			if (!this.tree.focus) this.tree.setFocus('discover');
			syncSelection(state);
		}));
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 110, name: `sessionsCustomizeSidebar.${type}`, when: ContextKeyExpr.has('sessionsCustomizeSidebarFocused'),
				getProvider: () => {
					if (!root.contains(document.activeElement)) return undefined;
					const focusedId = this.tree.focus?.id ?? 'discover';
					return new AccessibleContentProvider(AccessibleViewProviderId.Customize, { type },
						() => type === AccessibleViewType.View ? root.innerText : localize('customize.navigationHelp', 'Use Up and Down Arrow, Home or End to move through Customize. Use Right Arrow to expand a group and Left Arrow to collapse it. Press Enter to open a category or show an installed item in the main area.'),
						() => this.focusItem(focusedId), verbosity);
				},
			}));
		}
	}

	private focusItem(id: string, fallback = 'discover'): boolean {
		if (this.isDisposed || !this.tree.element.getClientRects().length) return false;
		const visible = this.tree.getVisibleElements();
		const target = visible.find(item => item.id === id) ?? visible.find(item => item.id === fallback);
		if (!target) return false;
		this.tree.setFocus(target.id);
		this.tree.reveal(target.id);
		this.tree.domFocus();
		return true;
	}

	public override focus(): void { this.focusItem(this.tree.focus?.id ?? 'discover'); }
}
