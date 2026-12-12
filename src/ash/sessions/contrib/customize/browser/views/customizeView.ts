import { h } from '../../../../../base/browser/dom.js';
import type { ObjectTreeElement } from '../../../../../base/browser/ui/tree/objectTreeModel.js';
import { ObjectTreeElementCollapseState } from '../../../../../base/browser/ui/tree/tree.js';
import { Event } from '../../../../../base/common/event.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun, observableFromEvent } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ViewPane, type IViewPaneOptions } from '../../../../../workbench/browser/parts/views/viewPane.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { SidebarTree } from '../../../../browser/parts/sidebar/sidebarTree.js';
import { CustomizeEditorPane } from '../customizeEditor.js';

import '../media/customizeView.css';

type ResourceGroup = 'plugins' | 'skills';
type NavigationItem = {
	readonly kind: 'catalog';
	readonly id: 'discover' | ResourceGroup | 'connectors';
	readonly label: string;
} | {
	readonly kind: 'resource';
	readonly icon?: Icon;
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
	private readonly tree: SidebarTree<NavigationItem>;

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
		const activePane = () => editors.visibleEditorPanes.find(pane => pane instanceof CustomizeEditorPane);
		this.tree = this._register(new SidebarTree<NavigationItem>(root, {
			configurationService,
			ariaLabel: title,
			getId: item => item.id,
			equalElements: (left, right) => left.label === right.label
				&& (left.kind !== 'resource' || right.kind !== 'resource' || left.icon?.id === right.icon?.id),
			getLabel: item => item.label,
			getRowKind: item => item.kind === 'resource' ? 'child' : item.id === 'discover' ? undefined : 'group',
			getIcon: item => item.kind === 'resource'
				? item.icon ?? (item.category === 'skills' ? Lxicon.skill : Lxicon.extensions)
				: item.id === 'discover' ? Lxicon.telescope : undefined,
			getAction: item => () => {
				const editor = activePane();
				if (item.kind === 'catalog') editor?.openSidebarCatalog(item.id);
				else editor?.openSidebarResource(item.category, item.resourceId, () => this.focusItem(item.id, item.category));
			},
		}));
		const hint = accessible.getOpenAriaHint(verbosity);
		if (hint) this.tree.element.setAttribute('aria-description', hint);
		this._register(contextKeys.createScoped(root)).createKey('sessionsCustomizeSidebarFocused', true);

		const pane = observableFromEvent(this, Event.any(editors.onDidActiveEditorChange, editors.onDidVisibleEditorsChange), activePane);
		const syncSelection = (state = activePane()?.navigation.get()) => {
			const selected = state?.selected && resourceTreeId(state.selected.category, state.selected.id);
			const current = selected && this.tree.getVisibleElements().some(item => item.id === selected) ? selected : state?.current;
			this.tree.setCurrent(current);
		};
		const collapseKey = (id: string) => `sessions.customize.sidebar.collapsed.${id}`;
		this._register(this.tree.onDidChangeCollapseState(({ element, collapsed }) => {
			storage.store(collapseKey(element.id), collapsed, StorageScope.PROFILE, StorageTarget.MACHINE);
			syncSelection();
		}));

		const discover: ObjectTreeElement<NavigationItem> = { element: { kind: 'catalog', id: 'discover', label: localize('customize.discover', 'Discover') } };
		const connections: ObjectTreeElement<NavigationItem> = { element: { kind: 'catalog', id: 'connectors', label: localize('customize.connections', 'Connections') } };
		const groups = [
			{ id: 'plugins', label: localize('customize.plugins', 'Plugins') },
			{ id: 'skills', label: localize('customize.skills', 'Skills') },
		] as const;
		this._register(autorun(reader => {
			const installed = pane.read(reader)?.navigationGroups.read(reader);
			if (!installed) {
				this.tree.updateRows([]);
				return;
			}
			const branches = groups.map(({ id, label }): ObjectTreeElement<NavigationItem> => ({
				element: { kind: 'catalog', id, label },
				collapsed: storage.getBoolean(collapseKey(id), StorageScope.PROFILE, false)
					? ObjectTreeElementCollapseState.Collapsed : ObjectTreeElementCollapseState.Expanded,
				children: [...installed[id]].sort((left, right) => left.name.localeCompare(right.name)).map(item => ({
					element: { kind: 'resource', id: resourceTreeId(id, item.id), category: id, resourceId: item.id, label: item.name, icon: item.icon },
				})),
			}));
			this.tree.updateRows([discover, ...branches, connections]);
			if (!this.tree.focus) this.tree.setFocus('discover');
			syncSelection();
		}));
		this._register(autorun(reader => syncSelection(pane.read(reader)?.navigation.read(reader))));
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 110, name: `sessionsCustomizeSidebar.${type}`, when: ContextKeyExpr.has('sessionsCustomizeSidebarFocused'),
				getProvider: () => {
					if (!root.contains(document.activeElement)) return undefined;
					const focusedId = this.tree.focus?.id ?? 'discover';
					return new AccessibleContentProvider(AccessibleViewProviderId.Customize, { type },
						() => type === AccessibleViewType.View ? root.innerText : localize('customize.navigationHelp', 'Use Up and Down Arrow, Home or End to move through Customize. Press Enter on a category to open it and toggle its group if it has one. Use Right Arrow to expand a group and Left Arrow to collapse it without opening the category. Press Enter on an installed item to show its details in the main area.'),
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
