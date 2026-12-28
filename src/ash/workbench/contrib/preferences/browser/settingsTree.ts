import './media/settingsTree.css';
import '../../../browser/media/settingsCard.css';
import { createSettingRow, setSettingRowTitle } from '../../../browser/settingRow.js';
import type { ObjectTreeNode } from '../../../../base/browser/ui/tree/objectTreeModel.js';
import { Disposable, toDisposable, DisposableMap, type IDisposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import {
	getSettingsSections, SettingsSearchQuery, type SettingsHost, type SettingsSearchTarget,
	type SettingsSectionContribution, type SettingsSectionReference, type SettingsTreeElement,
	type SettingsTreeGroup, type SettingsTreeItem, type SettingsTreeModel, type SettingsTreeNode,
} from './settingsTreeModels.js';
import { h, isHTMLElement, addDisposableListener, getWindow, stopEvent } from '../../../../base/browser/dom.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILanguagePackService } from '../../../../platform/languagePacks/common/languagePacks.js';
import { ILocaleService, LocalizationConfiguration } from '../../../services/localization/common/locale.js';
import { ILocalizationService } from '../../../services/localization/common/localizationService.js';
import type { ISelectSetting, ISetting } from '../../../services/preferences/common/preferences.js';
import { createSettingWidget, type SettingWidget, type SettingWidgetOptions } from './settingsWidgets.js';

import { Emitter, type Event } from '../../../../base/common/event.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import {
	defaultButtonStyles,
	defaultCheckboxStyles,
	defaultCountBadgeStyles,
	defaultInputBoxStyles,
	defaultMenuStyles,
	defaultProgressBarStyles,
	defaultSelectBoxStyles,
	defaultToggleStyles,
} from '../../../../platform/theme/browser/defaultStyles.js';
import './media/settingsSection.css';
import { CountBadge } from '../../../../base/browser/ui/countBadge/countBadge.js';
import { KeybindingLabel } from '../../../../base/browser/ui/keybindinglabel/keybindinglabel.js';
import { getKeybindingLabel, KeybindingLabelStyle } from '../../../../base/common/keybindingLabels.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { HelpIcon } from '../../../../base/browser/ui/button/helpIcon.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { createWorkbenchDialogOptions } from '../../../browser/parts/dialogs/dialog.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { Menu } from '../../../../base/browser/ui/menu/menu.js';
import { AnchorAlignment, ContextView, ContextViewFocusRestore } from '../../../../base/browser/ui/contextview/contextview.js';
import { textMenuProvider } from '../../../../base/browser/contextmenu.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { InputBox, searchBoxOptions } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { getWindowIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { Checkbox, Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import { Action, Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { AccessibleContentProvider, AccessibleViewType, type AccessibleViewProviderId, type AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { settingsLayoutItem } from './settingsLayout.js';
import type { ManagementMenuOption, ManagementFormField, ManagementFormListRow, ManagementFormModel, ManagementFormRecord, ManagementReportBlock, ManagementTableCell } from '../../../services/management/common/managementForms.js';

interface SettingsTreeOptions<T> {
	readonly model: SettingsTreeModel<T>;
	readonly rootClassName: string;
	readonly groupClassName: string;
	readonly groupDescriptionClassName: string;
	readonly itemsClassName: string;
	readonly renderReference?: (reference: SettingsSectionReference) => HTMLElement;
	readonly renderItem: (item: SettingsTreeItem<T>) => HTMLElement;
	readonly updateItem?: (item: SettingsTreeItem<T>, element: HTMLElement) => void;
	readonly disposeItem?: (item: SettingsTreeItem<T>, element: HTMLElement) => void;
}

interface RenderedSettingsGroup<T> {
	readonly kind: 'group';
	readonly element: HTMLElement;
	readonly heading: HTMLHeadingElement | undefined;
	readonly description: HTMLParagraphElement | undefined;
	readonly items: HTMLElement;
	group: SettingsTreeGroup;
}

interface RenderedSettingsItem<T> {
	readonly kind: 'item';
	readonly element: HTMLElement;
	item: SettingsTreeItem<T>;
}

type RenderedSettingsNode<T> = RenderedSettingsGroup<T> | RenderedSettingsItem<T>;

/**
 * Keyed Settings tree that retains controls owned by Preferences renderers.
 *
 * Stable model IDs retain item DOM, focus, and control-local state across
 * filtering, sorting, and structural updates. This specialized renderer does
 * not nest Settings inputs, selects, or buttons inside an interactive tree row.
 */
export class SettingsTree<T> extends Disposable {
	readonly element: HTMLDivElement;
	readonly model: SettingsTreeModel<T>;
	private readonly options: SettingsTreeOptions<T>;
	private readonly rendered = new Map<string, RenderedSettingsNode<T>>();

	constructor(container: HTMLElement, options: SettingsTreeOptions<T>) {
		super();
		this.options = options;
		this.model = options.model;
		this.element = h(container.ownerDocument, 'div');
		this.element.className = `ash-settings-tree ${options.rootClassName}`;
		container.append(this.element);
		this._register(options.model.onDidChange(event => this.render(
			event.kind === 'structure' && event.node ? settingsRootId(event.node) : undefined,
		)));
		this._register(toDisposable(() => {
			for (const rendered of this.rendered.values()) this.disposeRenderedNode(rendered);
			this.rendered.clear();
			this.element.remove();
		}));
		this.render();
	}

	getItemElement(id: string): HTMLElement | undefined {
		const rendered = this.rendered.get(id);
		return rendered?.kind === 'item' ? rendered.element : undefined;
	}

	/** Focuses a visible item and opens its disclosure when it has one. */
	revealItem(id: string): boolean {
		const element = this.getItemElement(id);
		if (!element || !this.element.contains(element)) return false;
		if (element.tagName === 'DETAILS') (element as HTMLDetailsElement).open = true;
		const target = [...element.querySelectorAll<HTMLElement>('summary, button:not(:disabled), input:not(:disabled), [tabindex="0"]')]
			.find(candidate => !candidate.closest('[hidden]'));
		if (!target && !element.hasAttribute('tabindex')) element.tabIndex = -1;
		(target ?? element).scrollIntoView?.({ block: 'nearest' });
		(target ?? element).focus({ preventScroll: true });
		return true;
	}

	getGroupElement(id: string): HTMLElement | undefined {
		const rendered = this.rendered.get(id);
		return rendered?.kind === 'group' ? rendered.element : undefined;
	}

	setNavigationTarget(targetId: string | undefined): void {
		this.model.setNavigationTarget(targetId);
		this.element.classList.toggle('has-navigation-target', targetId !== undefined);
		if (targetId === undefined) delete this.element.dataset.settingsNavigationTargetId;
		else this.element.dataset.settingsNavigationTargetId = targetId;
	}

	setQuery(query: string): void {
		this.model.setQuery(query);
	}

	private render(changedRoot?: string): void {
		const document = this.element.ownerDocument;
		const focused = document.activeElement;
		const hadFocus = this.element.contains(focused);
		const children = this.options.model.visibleChildren.map(node => {
			// A service can finish loading during search. Only its category needs new controls.
			if (changedRoot && node.element.id !== changedRoot) {
				const existing = this.rendered.get(node.element.id);
				if (existing?.element.parentElement === this.element) return existing.element;
			}
			return this.renderNode(node);
		});
		reconcileSettingsChildren(this.element, children);
		for (const [id, rendered] of this.rendered) {
			if (this.options.model.has(id)) continue;
			this.disposeRenderedNode(rendered);
			this.rendered.delete(id);
		}
		// Reordering a retained row can blur its control even though it stays in the tree.
		if (hadFocus && isHTMLElement(focused) && document.activeElement === document.body && this.element.contains(focused)) {
			focused.focus({ preventScroll: true });
		}
	}

	private renderNode(node: ObjectTreeNode<SettingsTreeElement<T>>): HTMLElement {
		return node.element.kind === 'item'
			? this.renderItem(node.element)
			: this.renderGroup(node, node.element);
	}

	private renderItem(item: SettingsTreeItem<T>): HTMLElement {
		const previous = this.rendered.get(item.id);
		if (previous?.kind === 'item') {
			if (previous.item.layout !== item.layout) {
				previous.element.classList.toggle('ash-settings-section-block', item.layout === 'section');
			}
			previous.item = item;
			this.options.updateItem?.(item, previous.element);
			return previous.element;
		}
		if (previous) this.disposeRenderedNode(previous);
		const element = this.options.renderItem(item);
		element.classList.toggle('ash-settings-section-block', item.layout === 'section');
		element.dataset.settingsTreeItemId = item.id;
		if (element.dataset.settingsItemId && element.dataset.settingsItemId !== item.id) {
			throw new TypeError(`Rendered Settings item '${item.id}' has conflicting identity '${element.dataset.settingsItemId}'`);
		}
		if (!element.dataset.settingsItemId) {
			element.dataset.settingsItemId = item.id;
			element.dataset.settingsItemKind = 'setting';
		}
		this.rendered.set(item.id, { kind: 'item', element, item });
		return element;
	}

	private renderGroup(node: ObjectTreeNode<SettingsTreeElement<T>>, group: SettingsTreeGroup): HTMLElement {
		const previous = this.rendered.get(group.id);
		let rendered: RenderedSettingsGroup<T>;
		if (previous?.kind === 'group') {
			rendered = previous;
			rendered.group = group;
		} else {
			if (previous) this.disposeRenderedNode(previous);
			rendered = this.createGroup(node, group);
			this.rendered.set(group.id, rendered);
		}
		if (rendered.heading) {
			rendered.heading.hidden = group.hideHeading === true;
			if (group.header && this.options.renderReference) {
				const header = this.options.renderReference(group.header);
				if (rendered.heading.firstChild !== header) rendered.heading.replaceChildren(header);
			} else if (rendered.heading.childElementCount || rendered.heading.textContent !== group.title) {
				rendered.heading.textContent = group.title;
			}
		}
		if (rendered.description) rendered.description.textContent = group.description;
		rendered.element.classList.toggle('collapsed', node.collapsed);
		rendered.element.classList.toggle('is-navigation-target', this.model.navigationTarget === group.id);
		rendered.element.dataset.settingsTreeGroupId = group.id;
		const children = node.collapsed
			? []
			: node.children.filter((child) => child.visible).map((child) => this.renderNode(child));
		reconcileSettingsChildren(rendered.items, children);
		return rendered.element;
	}

	private createGroup(node: ObjectTreeNode<SettingsTreeElement<T>>, group: SettingsTreeGroup): RenderedSettingsGroup<T> {
		if (group.frame && this.options.renderReference) {
			const element = this.options.renderReference(group.frame.outer);
			element.classList.add('ash-settings-tree-group');
			return { kind: 'group', element, items: this.options.renderReference(group.frame.items), heading: undefined, description: undefined, group };
		}
		const document = this.element.ownerDocument;
		const element = h(document, 'section');
		element.className = `ash-settings-tree-group ${this.options.groupClassName}`;
		const items = h(document, 'div');
		items.className = this.options.itemsClassName;
		items.classList.add('ash-settings-item-list');
		const rootId = settingsRootId(node);
		const heading = h(document, 'h4');
		heading.className = 'ash-settings-tree-group-title';
		element.append(heading);
		let description: HTMLParagraphElement | undefined;
		if (!node.parent || node.parent.element === undefined) {
			element.classList.add('is-settings-root', `ash-${rootId}-settings`, 'ash-configuration-settings');
		} else {
			description = h(document, 'p');
			description.className = `ash-settings-tree-group-description ${this.options.groupDescriptionClassName}`;
			element.classList.add(`ash-${rootId}-settings-group`);
			description.classList.add(`ash-${rootId}-settings-group-description`);
			items.classList.add(`ash-${rootId}-settings-list`, 'ash-settings-card');
			element.append(description);
		}
		element.append(items);
		return { kind: 'group', element, heading, description, items, group };
	}

	private disposeRenderedNode(rendered: RenderedSettingsNode<T>): void {
		if (rendered.kind === 'item') this.options.disposeItem?.(rendered.item, rendered.element);
		rendered.element.remove();
	}
}

function settingsRootId<T>(node: ObjectTreeNode<SettingsTreeElement<T>>): string {
	let current = node;
	while (current.parent?.element !== undefined) current = current.parent;
	return current.element.id;
}

function reconcileSettingsChildren(container: HTMLElement, children: readonly HTMLElement[]): void {
	// Remove filtered rows before matching the remaining siblings. Otherwise a
	// single removal can move every following row, including the focused one.
	if (children.length < container.childElementCount) {
		const retained = new Set<Element>(children);
		for (const child of [...container.children]) {
			if (!retained.has(child)) child.remove();
		}
	}
	let current = container.firstChild;
	for (const child of children) {
		if (child === current) {
			current = current.nextSibling;
			continue;
		}
		container.insertBefore(child, current);
	}
	while (current) {
		const next = current.nextSibling;
		current.remove();
		current = next;
	}
}

/** Creates and retains one Widget per stable Settings ID. */
export class SettingsRenderer extends Disposable {
	private readonly pages = new Map<string, SettingsPageRenderer<ISetting | SettingsSectionReference>>();
	private readonly widgets = this._register(new DisposableMap<string, SettingWidget>());

	constructor(private readonly container: HTMLElement, private readonly options: SettingWidgetOptions, @IInstantiationService private readonly instantiationService: IInstantiationService) {
		super();
		this._register(toDisposable(() => this.pages.clear()));
	}

	/** Routes references to the pages owned by this Settings opening. */
	public registerPages(pages: readonly SettingsPageRenderer[]): IDisposable {
		const registration = new Map<string, SettingsPageRenderer>();
		for (const page of pages) {
			if (this.pages.has(page.rendererId) || registration.has(page.rendererId)) throw new Error('Settings page is already registered');
			registration.set(page.rendererId, page);
		}
		for (const [id, page] of registration) this.pages.set(id, page);
		return toDisposable(() => {
			for (const id of registration.keys()) this.pages.delete(id);
		});
	}

	/** Resolve visible tree nodes and allow searchable catalogs to load before their rows mount. */
	public updatePageVisibility(model: SettingsTreeModel<ISetting | SettingsSectionReference>, enabled: boolean,
		shouldLoadPage?: (page: SettingsPageRenderer) => boolean): void {
		const visiblePages = new Set<string>();
		const visibleSettings = new Set<string>();
		for (const item of model.visibleItems) {
			if ('rendererId' in item.value) visiblePages.add(item.value.rendererId);
			else visibleSettings.add(item.id);
		}
		for (const page of this.pages.values()) {
			const eager = (model.isSearching && page.loadForSearch) || (!(page instanceof SettingsSection) && shouldLoadPage?.(page));
			page.setVisible(enabled && (visiblePages.has(page.rendererId) || !!page.settingIds?.some(id => visibleSettings.has(id)) || !!eager));
		}
	}

	public get hasUnsavedChanges(): boolean {
		return [...this.pages.values()].some(page => page.hasUnsavedChanges);
	}

	/** Routes a request to the registered owner of an item. */
	public requestItemReveal(request: SettingsItemRevealRequest): void {
		for (const page of this.pages.values()) if (page.requestItemReveal(request)) return;
	}

	public confirmClose(): boolean | Promise<boolean> {
		return this.hasUnsavedChanges ? this.confirmDirtyPages() : true;
	}

	private async confirmDirtyPages(): Promise<boolean> {
		for (const page of this.pages.values()) {
			if (page.hasUnsavedChanges && !await page.confirmClose()) return false;
		}
		return true;
	}

	public createTree<T extends ISetting | SettingsSectionReference>(container: HTMLElement, options: Omit<SettingsTreeOptions<T>, 'renderReference' | 'renderItem' | 'updateItem' | 'disposeItem'>): SettingsTree<T> {
		return new SettingsTree(container, {
			...options,
			renderReference: reference => this.render(reference),
			renderItem: item => this.render(item.value),
			updateItem: item => this.update(item.value),
			disposeItem: item => { if (!('rendererId' in item.value)) this.widgets.deleteAndDispose(item.id); },
		});
	}

	public render(setting: ISetting | SettingsSectionReference): HTMLElement {
		if ('rendererId' in setting) {
			const page = this.pages.get(setting.rendererId);
			if (!page) throw new Error('Settings page renderer is not registered');
			return page.renderItem(setting);
		}
		const existing = this.widgets.get(setting.id);
		if (existing) return existing.domNode;
		const widget = createSettingWidget(this.container, this.resolveSetting(setting), this.options, this.instantiationService);
		this.widgets.set(setting.id, widget);
		return widget.domNode;
	}

	private update(setting: ISetting | SettingsSectionReference): void {
		if ('rendererId' in setting) return;
		this.widgets.get(setting.id)?.update(this.resolveSetting(setting));
	}

	private resolveSetting(setting: ISetting): ISetting {
		if (setting.id !== LocalizationConfiguration.locale || setting.valueType !== 'select') return setting;
		// The language selector uses the ordinary select widget and the locale service's restart flow.
		return this.instantiationService.invokeFunction((accessor): ISelectSetting => {
			const locale = accessor.get(ILocaleService);
			const packs = accessor.get(ILanguagePackService);
			const localization = accessor.get(ILocalizationService);
			const configuration = accessor.get(IConfigurationService);
			const key = LocalizationConfiguration.locale;
			return {
				...setting,
				title: localization.translate('ash.settings', 'displayLanguage.select', 'Interface language'),
				description: localization.translate('ash.settings', 'displayLanguage.description', 'Choose the language used by the Ash interface.'),
				get options() {
					const options = packs.catalogs.map(catalog => ({ value: catalog.locale, label: catalog.localizedLanguageName }))
						.sort((left, right) => left.value.localeCompare(right.value));
					const preference = configuration.getValue<string>(key);
					// A saved preference remains valid when its Extensions language pack is removed.
					if (!options.some(option => option.value === preference)) options.push({ value: preference, label: preference });
					return options;
				},
				binding: {
					id: setting.id,
					defaultValue: setting.configuration.defaultValue,
					onDidChange: listener => configuration.onDidChangeConfiguration(event => { if (event.affectsConfiguration(key)) listener(); }),
					getValue: () => configuration.getValue(key),
					isDefault: () => configuration.inspect(key).userLocalValue === undefined,
					updateValue: value => locale.setLocale({ id: String(value), label: String(value) }),
					resetValue: () => locale.clearLocalePreference(),
				},
			};
		});
	}

	public focusSetting(id: string): void {
		const widget = this.widgets.get(id);
		widget?.domNode.scrollIntoView({ block: 'nearest' });
		widget?.focus();
	}
}

export interface SettingsItemRevealRequest {
	readonly sectionId: string;
	readonly itemId: string;
	readonly unavailableMessage: string;
}

/**
 * Owns retained section controls within Preferences. Search and navigation carry
 * only data references; domain services never implement this renderer contract.
 */
export abstract class SettingsPageRenderer<T extends ISetting | SettingsSectionReference = ISetting | SettingsSectionReference> extends Disposable {
	public readonly rendererId = generateUuid();
	public abstract readonly categoryId: string;
	public get settingIds(): readonly string[] | undefined { return undefined; }
	public get hasUnsavedChanges(): boolean { return false; }
	public confirmClose(): boolean | Promise<boolean> { return true; }
	public abstract readonly onDidChange: Event<void>;
	/** Requests that the host reveal this category or one of its items without its global search filter. */
	public readonly onDidRequestReveal?: Event<string | void>;
	public get loadForSearch(): boolean { return false; }
	public requestItemReveal(_request: SettingsItemRevealRequest): boolean { return false; }
	public setEditorToolbarHost(_host: HTMLElement | undefined): void { }
	public readonly sectionSearch?: { readonly search: (query: string) => void; readonly focus: () => void; };
	private readonly elements = new Map<string, HTMLElement>();

	public getNodes(query = new SettingsSearchQuery('')): readonly SettingsTreeNode<T>[] {
		this.elements.clear();
		return this.buildNodes(query);
	}

	protected abstract buildNodes(query: SettingsSearchQuery): readonly SettingsTreeNode<T>[];
	public abstract setVisible(visible: boolean): void;

	protected getRetainedElement(itemId: string): HTMLElement | undefined { return this.elements.get(itemId); }

	protected retainElement(itemId: string, element: HTMLElement): SettingsSectionReference {
		this.elements.set(itemId, element);
		return { rendererId: this.rendererId, itemId, hidden: !!element.hidden };
	}

	protected retainItem(item: Omit<SettingsTreeItem<SettingsSectionReference>, 'kind' | 'value'>, element: HTMLElement): SettingsTreeNode<SettingsSectionReference> {
		return { element: { ...item, kind: 'item', value: this.retainElement(item.id, element) } };
	}

	protected retainSection(item: Omit<SettingsTreeItem<SettingsSectionReference>, 'kind' | 'layout' | 'value'>, element: HTMLElement): SettingsTreeNode<SettingsSectionReference> {
		return this.retainItem({ ...item, layout: 'section' }, element);
	}

	public renderItem(reference: SettingsSectionReference): HTMLElement {
		const element = this.elements.get(reference.itemId);
		if (reference.rendererId !== this.rendererId || !element) throw new Error('Unknown Settings section');
		return element;
	}

	public override dispose(): void {
		this.elements.clear();
		super.dispose();
	}
}

interface SettingsSectionContent extends IDisposable {
	/** Called after mounting, including when an already visible section is opened again. */
	setVisible(visible: boolean): void;
	readonly hasUnsavedChanges?: boolean;
	confirmClose?(): boolean | Promise<boolean>;
}

interface SettingsSectionWidget extends SettingsSectionContent {
	readonly domNode: HTMLElement;
	readonly onDidChange?: Event<void>;
	readonly sectionSearch?: SettingsPageRenderer['sectionSearch'];
}

/** Hosts an existing component as one tree node, retaining drafts when navigation hides it. */
class SettingsSection extends SettingsPageRenderer<SettingsSectionReference> {
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	public override readonly sectionSearch: SettingsPageRenderer['sectionSearch'] = undefined;
	private readonly element: HTMLElement;
	private content: SettingsSectionContent | undefined;
	private readonly createContent: ((container: HTMLElement) => SettingsSectionContent | undefined) | undefined;
	private visible = false;
	private pendingShow = false;

	constructor(container: HTMLElement, public readonly categoryId: string,
		private readonly item: Omit<SettingsTreeItem<SettingsSectionReference>, 'kind' | 'layout' | 'value'>,
		content: SettingsSectionWidget | ((container: HTMLElement) => SettingsSectionContent | undefined),
		private readonly options: { readonly group?: SettingsTreeGroup; readonly loadForSearch?: boolean; readonly accessibility?: IDisposable; } = {}) {
		super();
		if (options.accessibility) this._register(options.accessibility);
		if (typeof content === 'function') {
			this.element = h(container.ownerDocument, 'div');
			this.createContent = content;
		} else {
			this.element = content.domNode;
			this.content = this._register(content);
			this.sectionSearch = content.sectionSearch;
			if (content.onDidChange) this._register(content.onDidChange(() => this.changed.fire()));
		}
	}

	protected override buildNodes(): readonly SettingsTreeNode<SettingsSectionReference>[] {
		const item = this.retainSection(this.item, this.element);
		return this.options.group ? [{ element: this.options.group, children: [item] }] : [item];
	}

	/** Allow a read-only catalog to discover search matches before its node becomes visible. */
	public override get loadForSearch(): boolean { return this.options.loadForSearch ?? false; }
	public override get hasUnsavedChanges(): boolean { return this.content?.hasUnsavedChanges ?? false; }
	public override confirmClose(): boolean | Promise<boolean> { return this.content?.confirmClose?.() ?? true; }

	public setVisible(visible: boolean): void {
		if (!visible && this.visible) this.content?.setVisible(false);
		this.visible = visible;
		if (!visible || this.pendingShow) return;
		this.pendingShow = true;
		// Hosts can select a node before attaching the Settings surface to the document.
		queueMicrotask(() => {
			this.pendingShow = false;
			if (!this.visible || this.isDisposed || !this.element.isConnected && !this.loadForSearch) return;
			if (!this.content) {
				const component = this.createContent?.(this.element);
				if (!component) return;
				this.content = this._register(component);
			}
			this.content.setVisible(true);
		});
	}
}

interface SettingsSectionPlacement extends Pick<SettingWidgetOptions, 'compactSelectIndicator'> {
	readonly hideInnerTitle?: boolean;
	readonly closeSettings?: () => Promise<boolean>;
	readonly overlayContainer?: HTMLElement;
	readonly mode?: () => 'chat' | 'code';
	readonly showEditor?: () => void | Promise<void>;
	readonly requestItemReveal?: (request: SettingsItemRevealRequest) => void;
	readonly runAfterClose?: (operation: () => Promise<void>, showEditor?: boolean) => Promise<void>;
	readonly categoryId?: string;
	readonly projectSettings?: boolean;
	readonly loadOnMount?: boolean;
	readonly openResource?: (resource: URI) => Promise<void>;
}

/** Each Settings host owns its contributed models and the sections that render them. */
export function createContributedSettingsSections(
	instantiation: IInstantiationService,
	owner: DisposableStore,
	container: HTMLElement,
	host: SettingsHost,
	placement: SettingsSectionPlacement,
	sections = getSettingsSections(host, instantiation),
): readonly SettingsPageRenderer[] {
	const resources = new DisposableStore();
	try {
		const renderers = sections.map(section => createContributedSettingsSection(instantiation, resources, container, host, section, placement));
		owner.add(resources);
		return renderers;
	} catch (error) {
		resources.dispose();
		throw error;
	}
}

interface SettingsFormDialog {
	readonly createModel: (instantiation: IInstantiationService) => ManagementFormModel & IDisposable & {
		readonly hasChanges: boolean;
		readonly isSaving: boolean;
		save(): Promise<boolean>;
	};
	readonly saveLabel: string;
	readonly cancelLabel: string;
}

export interface SettingsSectionContext extends SettingsSectionPlacement {
	readonly container: HTMLElement;
	readonly host: SettingsHost;
	readonly openFormDialog: (dialog: SettingsFormDialog) => Promise<void>;
}

/** Instantiates a registered section in its owning Settings surface. */
export function createContributedSettingsSection(instantiation: IInstantiationService, resources: DisposableStore, container: HTMLElement, host: SettingsHost,
	section: SettingsSectionContribution, placement?: SettingsSectionPlacement,
): SettingsPageRenderer {
	const openResource = async (resource: URI): Promise<void> => {
		await instantiation.invokeFunction(accessor => accessor.get(IEditorService)).openEditor({ resource });
	};
	const provider = section.accessibleViewProviderId;
	const verbosity = section.accessibilityVerbositySettingId;
	let formDialog: Promise<void> | undefined;
	const context: SettingsSectionContext = {
		container, host, openResource, ...placement,
		openFormDialog: options => formDialog ??= showSettingsFormDialog(instantiation, resources, context, options, provider, verbosity)
			.finally(() => { formDialog = undefined; }),
	};
	if ('createModel' in section) {
		const model = resources.add(section.createModel(instantiation, context));
		return resources.add(new SettingsCompositionRenderer(instantiation, context, placement?.categoryId ?? section.categoryId, model, provider, verbosity));
	}
	const model = 'createForm' in section ? section.createForm(instantiation, context, resources) : resources.add(instantiation.createInstance(section.model));
	return resources.add(instantiation.createInstance(ManagementFormRenderer, {
		loadOnMount: section.loadOnMount, ...context, editorToolbar: host === 'sessions' ? section.editorToolbar : undefined,
	}, model, provider, verbosity));
}

async function showSettingsFormDialog(instantiation: IInstantiationService, owner: DisposableStore, context: SettingsSectionContext,
	options: SettingsFormDialog, provider: AccessibleViewProviderId, verbosity: AccessibilityVerbositySettingId): Promise<void> {
	const resources = owner.add(new DisposableStore());
	try {
		const parent = context.overlayContainer ?? context.container;
		const document = parent.ownerDocument;
		const content = h(document, 'div');
		const contextView = resources.add(new ContextView(content));
		const contextViewService: IContextViewService = {
			container: content,
			show: options => contextView.show(options),
			hide: reason => contextView.hide(reason),
			layout: () => contextView.layout(),
		};
		const services = resources.add(instantiation.createChild(new ServiceCollection([IContextViewService, contextViewService])));
		const model = resources.add(options.createModel(services));
		const form = resources.add(services.createInstance(ManagementFormRenderer, {
			container: content, compactSelectIndicator: context.compactSelectIndicator,
		}, model, provider, verbosity));
		content.append(form.renderSection());
		const dialog = resources.add(new Dialog(parent, model.title, [options.saveLabel, options.cancelLabel], createWorkbenchDialogOptions({
			layout: 'form',
			extraClasses: ['ash-settings-form-dialog'],
			closeOnBackdropClick: true,
			disableDefaultAction: true,
			cancelId: 1,
			canClose: () => !model.isSaving,
			confirmDiscard: { dialogService: instantiation.get(IDialogService), isDirty: () => model.hasChanges },
			renderBody: body => body.append(content),
			buttonOptions: [{
				run: async () => {
					if (await model.save() && !resources.isDisposed) await dialog.requestClose();
				}
			}],
		}, instantiation.getOptional(IHostService))));
		const updateActions = () => {
			dialog.getButton(0).enabled = model.hasChanges && !model.isSaving;
			dialog.getButton(1).enabled = !model.isSaving;
		};
		updateActions();
		if (model.onDidChange) resources.add(model.onDidChange(updateActions));
		const result = dialog.show();
		form.setVisible(true);
		await result;
	} finally {
		if (owner.delete(resources)) resources.dispose();
	}
}

type SettingsEditorToolbar = true | { readonly tabPanel: HTMLElement; } | { readonly host: HTMLElement; };

export type SettingsCompositionItem =
	| { readonly kind: 'setting'; readonly setting: ISetting; }
	| {
		readonly kind: 'form';
		readonly model: ManagementFormModel & { readonly itemId: string; readonly records?: never; };
		readonly transient?: boolean;
		/** Keep the form and its drafts while omitting it from the current scope. */
		readonly visible?: boolean;
		readonly children?: readonly SettingsCompositionItem[];
		/** A stable form can put its heading actions, including scope tabs, in the Agent Window editor toolbar or a local host. */
		readonly editorToolbar?: SettingsEditorToolbar;
	}
	| (SettingsSearchTarget & { readonly kind: 'control'; readonly id: string; readonly element: HTMLElement; readonly layout?: 'section'; })
	| ({
		readonly kind: 'widget';
		readonly id: string;
		readonly title: string;
		readonly description: string;
		readonly keywords?: readonly string[];
	} & ({
		readonly help?: string;
		create(instantiation: IInstantiationService, container: HTMLElement): SettingsSectionWidget & { getAccessibleContent?(): string; };
	} | {
		mount(instantiation: IInstantiationService, container: HTMLElement): SettingsSectionContent | undefined;
	}))
	| {
		readonly kind: 'group';
		readonly group: Omit<SettingsTreeGroup, 'header' | 'frame'>;
		readonly heading?: HTMLElement;
		readonly frame?: { readonly outer: HTMLElement; readonly items: HTMLElement; };
		readonly children: readonly SettingsCompositionItem[];
		readonly headingHost?: SettingsHost;
		readonly visible?: boolean;
	};

export interface SettingsCompositionModel extends IDisposable {
	readonly settingIds?: readonly string[];
	readonly onDidChange: Event<void>;
	readonly onDidRequestReveal?: SettingsPageRenderer['onDidRequestReveal'];
	readonly sectionSearch?: SettingsPageRenderer['sectionSearch'];
	readonly loadForSearch?: boolean;
	getItems(query: SettingsSearchQuery): readonly SettingsCompositionItem[];
	setVisible?(visible: boolean): void;
}

/** Projects configuration rows, service forms and existing widgets through the same Settings tree. */
class SettingsCompositionRenderer extends SettingsPageRenderer {
	private readonly transientForms = new Set<string>();
	private editorToolbarForm: ManagementFormRenderer | undefined;
	public readonly onDidChange: Event<void>;
	public override readonly onDidRequestReveal: SettingsPageRenderer['onDidRequestReveal'];
	public override readonly sectionSearch: SettingsPageRenderer['sectionSearch'];
	public override get loadForSearch(): boolean { return this.model.loadForSearch ?? false; }
	public override get hasUnsavedChanges(): boolean { return [...this.sections].some(([, section]) => section.hasUnsavedChanges); }
	public override async confirmClose(): Promise<boolean> {
		for (const [, section] of this.sections) {
			if (section.hasUnsavedChanges && !await section.confirmClose()) return false;
		}
		return true;
	}
	public override get settingIds(): readonly string[] | undefined { return this.model.settingIds; }
	private readonly sections = this._register(new DisposableMap<string, SettingsPageRenderer<SettingsSectionReference>>());

	constructor(
		private readonly instantiation: IInstantiationService,
		private readonly options: SettingsSectionContext,
		public readonly categoryId: string,
		private readonly model: SettingsCompositionModel,
		private readonly provider: AccessibleViewProviderId,
		private readonly verbosity: AccessibilityVerbositySettingId,
	) {
		super();
		this.onDidChange = model.onDidChange;
		this.onDidRequestReveal = model.onDidRequestReveal;
		this.sectionSearch = model.sectionSearch;
	}

	protected override buildNodes(query: SettingsSearchQuery): readonly SettingsTreeNode<ISetting | SettingsSectionReference>[] {
		const previousToolbarForm = this.editorToolbarForm;
		this.editorToolbarForm = undefined;
		const nodes = this.projectItems(this.model.getItems(query));
		if (previousToolbarForm !== this.editorToolbarForm) previousToolbarForm?.setEditorToolbarHost(undefined);
		for (const id of this.transientForms) {
			if (this.getRetainedElement(id)) continue;
			this.sections.deleteAndDispose(id);
			this.transientForms.delete(id);
		}
		return nodes;
	}

	private projectItems(items: readonly SettingsCompositionItem[], keywords: readonly string[] = []): readonly SettingsTreeNode<ISetting | SettingsSectionReference>[] {
		const nodes: SettingsTreeNode<ISetting | SettingsSectionReference>[] = [];
		for (const item of items) {
			if (item.kind === 'group') {
				const children = this.projectItems(item.children, [...keywords, ...item.group.keywords ?? []]);
				if (item.visible === false) continue;
				if (item.headingHost && item.headingHost !== this.options.host) {
					nodes.push(...children);
				} else {
					const { id } = item.group;
					const header = item.heading && this.retainElement(`${id}.heading`, item.heading);
					const frame = item.frame && {
						outer: this.retainElement(`${id}.frame`, item.frame.outer),
						items: this.retainElement(`${id}.items`, item.frame.items),
					};
					nodes.push({ element: { ...item.group, header, frame }, children });
				}
				continue;
			}
			if (item.kind === 'setting') {
				nodes.push(settingsLayoutItem({ ...item.setting, keywords: [...item.setting.keywords ?? [], ...keywords] }));
				continue;
			}
			if (item.kind === 'control') {
				const { element, id, title, description, layout, tags, keywords: terms } = item;
				nodes.push(this.retainItem({ id, title, description, layout, tags, keywords: [...terms ?? [], ...keywords] }, element));
				continue;
			}
			const id = item.kind === 'form' ? item.model.itemId : item.id;
			if (item.kind === 'form' && item.transient) this.transientForms.add(id);
			let section = this.sections.get(id);
			if (!section) {
				section = item.kind === 'form'
					? this.instantiation.createInstance(ManagementFormRenderer, {
						...this.options, projectSettings: false, nested: item.children !== undefined,
						editorToolbar: this.options.host === 'sessions' ? item.editorToolbar : undefined,
					}, item.model, this.provider, this.verbosity)
					: this.createWidgetSection(item);
				this.sections.set(id, section);
			}
			const root = section.getNodes()[0];
			const node = root?.element.kind === 'group' ? root.children?.[Symbol.iterator]().next().value?.element : root?.element;
			if (node?.kind !== 'item') throw new Error(`Settings composition requires a single form item: ${id}`);
			const row = this.retainItem({ ...node, keywords: [...node.keywords ?? [], ...keywords] }, section.renderItem(node.value));
			if (item.kind === 'form' && item.visible === false) continue;
			const nested = section instanceof ManagementFormRenderer ? section.nestedFrame : undefined;
			if (item.kind === 'form' && item.editorToolbar && section instanceof ManagementFormRenderer) {
				if (typeof item.editorToolbar === 'object' && 'host' in item.editorToolbar) {
					section.setEditorToolbarHost(item.editorToolbar.host);
				} else {
					this.editorToolbarForm = section;
				}
			}
			if (item.kind === 'form' && item.children && nested) {
				const frame = {
					outer: this.retainElement(`${id}.frame`, nested.outer),
					items: this.retainElement(`${id}.items`, nested.items),
				};
				const children = this.projectItems(item.children, [...keywords, ...node.keywords ?? []]);
				nodes.push({ element: { kind: 'group', id: `${id}.group`, title: node.title, description: '', frame }, children: [row, ...children] });
			} else {
				nodes.push(row);
			}
		}
		return nodes;
	}

	private createWidgetSection(item: Extract<SettingsCompositionItem, { kind: 'widget'; }>): SettingsSection {
		const container = this.options.container;
		const { id, title, description, keywords } = item;
		if ('mount' in item) return new SettingsSection(container, this.categoryId, { id, title, description, keywords }, element => item.mount(this.instantiation, element));
		const { help } = item;
		const widget = item.create(this.instantiation, container.ownerDocument.createElement('div'));
		const accessibility = help && widget.getAccessibleContent ? this.instantiation.invokeFunction(accessor => registerSectionAccessibility(widget.domNode, this.provider, this.verbosity,
			accessor.get(IConfigurationService), accessor.get(IContextKeyService), accessor.get(IAccessibleViewService),
			() => widget.domNode.isConnected, () => help, () => widget.getAccessibleContent!())) : undefined;
		return new SettingsSection(container, this.categoryId, { id, title, description, keywords }, widget, { accessibility });
	}

	public setVisible(visible: boolean): void {
		for (const [id, section] of this.sections) {
			section.setVisible(visible && (this.getRetainedElement(`${id}.frame`) ?? this.getRetainedElement(id))?.isConnected === true);
		}
		this.model.setVisible?.(visible);
	}

	public override setEditorToolbarHost(host: HTMLElement | undefined): void {
		this.editorToolbarForm?.setEditorToolbarHost(host);
	}
}

function registerSectionAccessibility(
	element: HTMLElement,
	providerId: AccessibleViewProviderId,
	verbosity: AccessibilityVerbositySettingId,
	configuration: IConfigurationService,
	contextKeys: IContextKeyService,
	accessibleView: IAccessibleViewService,
	isVisible: () => boolean,
	help: () => string,
	content: () => string,
	toolbar?: HTMLElement,
): IDisposable {
	const resources = new DisposableStore();
	const key = `settingsSection-${generateUuid()}`;
	const scope = resources.add(contextKeys.createScoped(element));
	scope.createKey(key, true);
	if (toolbar) resources.add(contextKeys.createScoped(toolbar)).createKey(key, true);
	const updateHint = (): void => {
		const hint = accessibleView.getOpenAriaHint(verbosity);
		if (hint) element.setAttribute('aria-description', hint);
		else element.removeAttribute('aria-description');
	};
	resources.add(configuration.onDidChangeConfiguration(event => { if (event.affectsConfiguration(verbosity)) updateHint(); }));
	for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
		resources.add(AccessibleViewRegistry.register({
			type, priority: 110, name: `${key}-${type}`, when: ContextKeyExpr.has(key),
			getProvider: () => {
				const focused = element.ownerDocument.activeElement;
				if (!isVisible() || !isHTMLElement(focused) || !element.contains(focused) && !toolbar?.contains(focused)) return undefined;
				return new AccessibleContentProvider(providerId, { type }, type === AccessibleViewType.Help ? help : content,
					() => { if (focused.isConnected) focused.focus(); }, verbosity);
			},
		}));
	}
	updateHint();
	return resources;
}

/** Renders service-backed sections from data while preserving controls and focus across updates. */
export class ManagementFormRenderer extends SettingsPageRenderer<SettingsSectionReference> {
	public readonly categoryId: string;
	public override readonly sectionSearch: SettingsPageRenderer['sectionSearch'] = undefined;
	public override readonly onDidRequestReveal: SettingsPageRenderer['onDidRequestReveal'] = undefined;
	public override get loadForSearch(): boolean { return this.model.loadForSearch ?? false; }
	public override get settingIds(): readonly string[] | undefined { return this.model.settingIds; }
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private readonly domNode: HTMLElement;
	private readonly titleDomNode: HTMLElement | undefined;
	private readonly descriptionDomNode: HTMLElement | undefined;
	private readonly fieldsDomNode: HTMLElement;
	private readonly headingActions: HTMLElement | undefined;
	private readonly editorToolbar: HTMLElement | undefined;
	private readonly toolbarTabPanel: HTMLElement | undefined;
	private readonly disclosureSummary: HTMLElement | undefined;
	private readonly disclosureButton: Button | undefined;
	private readonly disclosureCount: CountBadge | undefined;
	private readonly disclosureCountContainer: HTMLElement | undefined;
	private readonly nestedItems: HTMLElement | undefined;
	private readonly recordItems: HTMLElement | undefined;
	private readonly recordStatus: HTMLElement | undefined;
	private readonly revealRecord = this._register(new Emitter<string>());
	private pendingReveal: SettingsItemRevealRequest | undefined;
	private readonly openResource: SettingsSectionPlacement['openResource'];
	private recordGeneration = 0;
	private readonly records = this._register(new DisposableMap<string, ManagementRecord>());
	private orderedRecords: readonly ManagementRecord[] = [];
	private readonly controls = new Map<string, Button | DropdownMenuActionViewItem | InputBox<boolean> | ProgressBar | SelectBox | Switch | SettingsSectionList | SettingsSecretInput | SettingsSectionTable | SettingsCheckboxList | TabList<string> | HTMLElement>();
	private readonly fieldContainers = new Map<string, HTMLElement>();
	private readonly groupActions = new Map<string, HTMLElement>();
	private readonly activeActions = new Map<string, readonly string[]>();
	private readonly actionsDomNode: HTMLElement;
	private readonly helpButton: Button | undefined;
	private readonly fields = new Map<string, ManagementFormField>();
	private readonly descriptions = new Map<string, HTMLElement>();
	private readonly settingRows = new Map<string, HTMLElement>();
	private isVisible = false;
	private searching = false;
	private pendingFocus: HTMLElement | undefined;
	private readonly generalRows: boolean;
	private readonly compactSelectIndicator: boolean;
	private readonly loadOnMount: boolean;
	private readonly projectSettings: boolean;
	private readonly projectFields: boolean;

	constructor(host: HTMLElement | (SettingsSectionPlacement & { readonly container: HTMLElement; readonly host?: SettingsHost; readonly nested?: boolean; readonly editorToolbar?: SettingsEditorToolbar; }), private readonly model: ManagementFormModel, providerId: AccessibleViewProviderId, verbosity: AccessibilityVerbositySettingId,
		@IContextViewService private readonly contextView: IContextViewService,
		@IContextMenuService private readonly contextMenu: IContextMenuService,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IAccessibleViewService accessibleView: IAccessibleViewService,
	) {
		super();
		const { container, categoryId, host: settingsHost, compactSelectIndicator, hideInnerTitle, loadOnMount, projectSettings, openResource, nested, editorToolbar } = isHTMLElement(host) ? { container: host } : host;
		this.onDidRequestReveal = model.onDidRequestReveal;
		this.toolbarTabPanel = typeof editorToolbar === 'object' && 'tabPanel' in editorToolbar ? editorToolbar.tabPanel : undefined;
		this.categoryId = categoryId ?? model.categoryId;
		this.openResource = openResource;
		this.generalRows = settingsHost === 'sessions' && !model.presentation;
		this.compactSelectIndicator = compactSelectIndicator ?? false;
		this.loadOnMount = loadOnMount ?? false;
		const hasRecords = model.records !== undefined;
		this.projectFields = projectSettings !== false && !hasRecords && model.groupId === null
			&& model.fields.some(field => !field.parent && (field.nodeId || field.kind === 'list' && field.projectRows));
		this.projectSettings = !!projectSettings && !hasRecords && model.groupId === null && model.fields.some(field => field.settingId)
			&& model.fields.every(field => field.kind === 'status' || !!field.settingId);
		const document = container.ownerDocument;
		const disclosure = model.disclosure && !nested ? h(document, 'details', { className: 'ash-settings-section-disclosure' }) : undefined;
		this.domNode = disclosure ?? h(document, 'div');
		this.domNode.classList.add('ash-settings-section');
		const catalog = model.presentation && model.presentation !== 'row';
		if (catalog) this.domNode.classList.add(`ash-settings-${model.presentation}`);
		if (model.focusable) this.domNode.tabIndex = 0;
		if (model.itemId && !nested && !this.projectSettings && !this.projectFields && !hasRecords) { this.domNode.dataset.settingsItemId = model.itemId; }
		this.actionsDomNode = h(document, 'div', { className: 'ash-settings-section-actions' });
		if (settingsHost === 'sessions' && (model.presentation === 'row' || model.presentation === 'catalog-entry')) {
			const { element, copy } = createSettingRow(document);
			element.classList.add('ash-settings-list-row');
			this.domNode.classList.add('ash-settings-card-section');
			this.titleDomNode = h(document, 'h4');
			setSettingRowTitle(element, this.titleDomNode);
			this.descriptionDomNode = h(document, 'span', { className: 'ash-configuration-setting-description' });
			copy.append(this.titleDomNode, this.descriptionDomNode);
			this.headingActions = this.actionsDomNode;
			element.append(this.actionsDomNode);
			this.domNode.append(element);
			// Catalog details expand below the row. A record's status and progress belong with its label.
			this.fieldsDomNode = catalog ? h(document, 'div', { className: 'ash-settings-catalog-fields' }) : copy;
			if (catalog) this.domNode.append(this.fieldsDomNode);
		} else if (model.groupId === null || hasRecords) {
			this.domNode.classList.add('ash-settings-card-section');
			this.titleDomNode = h(document, 'h4');
			this.titleDomNode.className = 'ash-settings-card-title';
			this.titleDomNode.id = `settingsSectionTitle-${generateUuid()}`;
			if (!disclosure && !hasRecords && (hideInnerTitle || model.hideInnerTitle)) this.titleDomNode.hidden = true;
			if (!disclosure) this.domNode.setAttribute('role', hasRecords ? 'region' : 'group');
			this.domNode.setAttribute('aria-labelledby', this.titleDomNode.id);
			const card = h(document, 'div', { className: catalog ? 'ash-settings-catalog-fields' : 'ash-settings-card ash-settings-item-list' });
			this.fieldsDomNode = this.projectSettings || this.projectFields ? h(document, 'div', { className: 'ash-settings-item-list' }) : card;
			if (this.projectSettings || this.projectFields) card.append(this.fieldsDomNode);
			if (model.showDescription) {
				this.descriptionDomNode = h(document, 'p', { className: 'ash-settings-section-description' });
				this.descriptionDomNode.id = `settingsSectionDescription-${generateUuid()}`;
				this.domNode.setAttribute('aria-describedby', this.descriptionDomNode.id);
				card.prepend(this.descriptionDomNode);
			}
			if (nested) {
				const items = this.nestedItems = h(document, 'div', {
					className: 'ash-settings-section-children',
					attributes: { id: `settingsSectionItems-${generateUuid()}` },
				});
				this.headingActions = h(document, 'div', { className: 'ash-settings-section-actions' });
				const header = h(document, 'div', { className: 'ash-settings-section-branch-header' });
				if (model.disclosure) {
					this.disclosureButton = this._register(new Button(header, {
						...defaultButtonStyles, label: model.disclosure.label, presentation: 'quiet', icon: Lxicon.chevronRight,
						onClick: () => { const state = model.disclosure; if (state) state.setExpanded(!state.expanded); },
					}));
					this.disclosureButton.element.setAttribute('aria-controls', items.id);
					if (model.presentation === 'catalog-group') {
						// An empty group is an action row, with no disclosure or zero badge.
						header.append(this.titleDomNode);
					} else {
						this.domNode.classList.add('ash-settings-section-branch');
						this.disclosureCountContainer = h(document, 'span', {
							className: 'ash-settings-section-branch-count', attributes: { 'aria-hidden': 'true' },
						});
						this.disclosureButton.element.append(this.disclosureCountContainer);
						this.disclosureCount = this._register(new CountBadge(this.disclosureCountContainer, { size: 'small' }, defaultCountBadgeStyles));
					}
					if (this.descriptionDomNode) {
						this.disclosureButton.element.setAttribute('aria-describedby', this.descriptionDomNode.id);
						header.append(this.descriptionDomNode);
					}
					this.domNode.removeAttribute('aria-labelledby');
					this.domNode.removeAttribute('role');
				} else {
					header.append(this.titleDomNode);
					if (!editorToolbar && this.titleDomNode.hidden && this.descriptionDomNode) header.append(this.descriptionDomNode);
				}
				if (editorToolbar) {
					this.editorToolbar = h(document, 'div', { className: 'ash-settings-section-editor-toolbar' }, this.headingActions);
				} else {
					header.append(this.headingActions);
				}
				items.append(card);
				this.domNode.append(editorToolbar && !model.disclosure ? this.titleDomNode : header, items);
			} else if (disclosure) {
				this.disclosureSummary = h(document, 'summary', { className: 'ash-settings-section-summary' }, this.titleDomNode);
				disclosure.append(this.disclosureSummary, card);
				this._register(addDisposableListener(this.disclosureSummary, 'click', event => {
					event.preventDefault();
					const state = model.disclosure;
					if (state) state.setExpanded(!state.expanded);
				}));
				this._register(addDisposableListener(disclosure, 'toggle', () => {
					const state = model.disclosure;
					if (state && disclosure.open !== state.expanded) state.setExpanded(disclosure.open);
				}));
			} else if (hasRecords) {
				this.onDidRequestReveal = this.revealRecord.event;
				this.recordItems = h(document, 'div', { className: 'ash-settings-records ash-settings-item-list' });
				this.recordStatus = h(document, 'p', { className: 'ash-settings-section-status', attributes: { role: 'status' } });
				card.append(this.recordStatus);
				this.domNode.append(this.titleDomNode, this.recordItems);
			} else if (editorToolbar || model.fields.some(field => field.kind === 'headingMenu' || field.kind === 'action' && field.presentation === 'heading' || field.kind === 'text' && field.headingSearch)) {
				this.headingActions = h(document, 'div', { className: 'ash-settings-section-actions' });
				const heading = h(document, 'div', { className: 'ash-settings-section-heading' }, this.titleDomNode);
				if (model.presentation === 'catalog-entry' && this.descriptionDomNode) heading.append(this.descriptionDomNode);
				if (editorToolbar) {
					this.editorToolbar = h(document, 'div', { className: 'ash-settings-section-editor-toolbar' }, this.headingActions);
					if (!this.toolbarTabPanel && model.fields.some(field => field.kind === 'tabs')) {
						card.id = `settingsSectionPanel-${generateUuid()}`;
						this.toolbarTabPanel = card;
					}
				} else {
					heading.append(this.headingActions);
				}
				this.domNode.append(heading, card);
			} else {
				this.domNode.append(this.titleDomNode, card);
			}
		} else {
			if (!hideInnerTitle && !model.hideInnerTitle) {
				this.titleDomNode = h(document, 'h5');
				this.domNode.append(this.titleDomNode);
			}
			this.descriptionDomNode = h(document, 'p');
			this.domNode.append(this.descriptionDomNode);
			if (model.fields.some(field => field.kind === 'action' && field.presentation === 'setting')) {
				this.fieldsDomNode = h(document, 'div');
				this.fieldsDomNode.className = 'ash-settings-item-list';
				this.domNode.append(this.fieldsDomNode);
			} else {
				this.fieldsDomNode = this.domNode;
			}
		}
		if (model.sectionQuery) {
			const query = model.sectionQuery;
			this.sectionSearch = { search: query.apply, focus: () => this.focusField(query.fieldId) };
		}
		if (model.onDidRequestFieldFocus) this._register(model.onDidRequestFieldFocus(id => this.focusField(id)));
		if (model.helpButtonLabel) {
			this.helpButton = this._register(new Button(this.actionsDomNode, {
				...defaultButtonStyles, label: model.helpButtonLabel, presentation: 'secondary',
				onClick: () => { accessibleView.show(AccessibleViewType.Help); },
			}));
		}
		const changes = model.onDidChange?.(() => {
			const focused = document.activeElement;
			if (this.recordStatus) this.recordStatus.textContent = '';
			if (isHTMLElement(focused) && (this.domNode.contains(focused) || this.editorToolbar?.contains(focused))) this.pendingFocus = focused;
			this.render();
			this.changed.fire();
			// Saving disables controls; rebuilding the settings tree can detach them.
			// Return focus once usable, without taking it from another control.
			if (document.activeElement === document.body && this.pendingFocus?.isConnected && !this.pendingFocus.matches(':disabled')) {
				this.pendingFocus.focus();
			}
			if (document.activeElement !== document.body && (document.activeElement !== this.pendingFocus || !this.pendingFocus?.matches(':disabled'))) {
				this.pendingFocus = undefined;
			}
			this.revealPendingRecord();
		});
		// Unsubscribe before hiding the model, which can synchronously publish a final change.
		this._register(toDisposable(() => { this.model.setVisible?.(false); this.editorToolbar?.remove(); this.domNode.remove(); }));
		if (changes) this._register(changes);
		this._register(registerSectionAccessibility(this.domNode, providerId, verbosity, configuration, contextKeys, accessibleView,
			() => this.isVisible, () => model.help, () => this.accessibleContent(), this.editorToolbar));
	}

	public override setEditorToolbarHost(host: HTMLElement | undefined): void {
		const toolbar = this.editorToolbar;
		if (!toolbar || toolbar.parentElement === (host ?? null)) return;
		if (host) host.append(toolbar);
		else {
			for (const field of this.fields.values()) {
				const control = this.controls.get(field.id);
				if (field.kind === 'headingMenu' && control instanceof DropdownMenuActionViewItem) control.hide();
			}
			toolbar.remove();
		}
		this.render();
	}

	/** Mount independently searchable children inside the form's shared frame. */
	public get nestedFrame(): { readonly outer: HTMLElement; readonly items: HTMLElement; } | undefined {
		return this.nestedItems && { outer: this.domNode, items: this.nestedItems };
	}

	public renderSection(): HTMLElement {
		this.render();
		return this.domNode;
	}

	protected override buildNodes(query: SettingsSearchQuery): readonly SettingsTreeNode<SettingsSectionReference>[] {
		this.searching = !query.isEmpty;
		const id = this.model.itemId ?? `${this.model.categoryId}.section`;
		const fields = this.model.fields;
		const metadata = {
			id,
			title: this.model.title,
			description: this.model.description,
			keywords: [this.model.categoryId, ...this.model.keywords ?? [], ...fields.flatMap(field => field.kind === 'status' || !field.label ? [] : [field.label])],
		};
		const element = this.renderSection();
		if (this.recordItems) {
			const groupId = `${id}.records`;
			return [{
				element: {
					kind: 'group', id: groupId, title: this.model.title, description: '', frame: {
						outer: this.retainElement(groupId, element), items: this.retainElement(`${groupId}.items`, this.recordItems),
					}
				},
				children: [this.retainSection(metadata, this.fieldsDomNode), ...this.orderedRecords.map(({ record, element }) => this.retainSection({
					id: record.id, title: record.title, description: record.description,
					keywords: [...metadata.keywords, ...record.keywords ?? []],
				}, element))],
			}];
		}
		if (this.projectSettings || this.projectFields) {
			const groupId = `${id}.settings`;
			return [{
				element: {
					kind: 'group', id: groupId, title: this.model.title, description: '', frame: {
						outer: this.retainElement(groupId, element),
						items: this.retainElement(`${groupId}.items`, this.fieldsDomNode),
					}
				},
				children: fields.flatMap(field => {
					if (field.parent || !('label' in field) || field.label === undefined) return [];
					const keywords = [this.model.title, this.model.categoryId, ...this.model.keywords ?? [],
					...fields.flatMap(child => child.parent === field.id && 'label' in child && child.label
						? [child.label, child.description ?? ''] : []),
					];
					if (this.projectFields && field.kind === 'list' && field.projectRows) {
						const list = this.controls.get(field.id) as SettingsSectionList;
						const nodes: SettingsTreeNode<SettingsSectionReference>[] = [];
						const groups = new Map<string, SettingsTreeNode<SettingsSectionReference>[]>();
						for (const { data, element } of list.getRows()) {
							if (!data.nodeId) continue;
							const group = data.group;
							const rowKeywords = [...keywords, ...data.keywords ?? []];
							if (group) rowKeywords.push(group.label);
							if (data.shortcut?.modifiedLabel) rowKeywords.push(data.shortcut.modifiedLabel);
							if (data.shortcut?.unassignedLabel) rowKeywords.push(data.shortcut.unassignedLabel);
							for (const binding of data.shortcut?.bindings ?? []) {
								rowKeywords.push(getKeybindingLabel(binding), getKeybindingLabel(binding, KeybindingLabelStyle.Aria), getKeybindingLabel(binding, KeybindingLabelStyle.UserSettings));
							}
							const row = this.retainItem({ id: data.nodeId, title: data.label, description: data.description ?? '', keywords: rowKeywords }, element);
							if (!group) {
								nodes.push(row);
								continue;
							}
							let children = groups.get(group.id);
							if (!children) {
								groups.set(group.id, children = []);
								nodes.push({ element: { kind: 'group', id: group.id, title: group.label, description: '' }, children });
							}
							children.push(row);
						}
						return nodes;
					}
					const nodeId = this.projectFields ? field.nodeId : field.settingId;
					if (!nodeId) return [];
					const row = this.settingRows.get(field.id);
					if (!row) throw new Error(`Missing Settings row for '${nodeId}'`);
					return [this.retainItem({ id: nodeId, title: field.label, description: field.description ?? '', keywords }, row)];
				}),
			}];
		}
		if (this.model.groupId === null) return [this.retainSection(metadata, this.nestedItems ? this.fieldsDomNode : element)];
		return [{
			element: { kind: 'group', id: this.model.groupId ?? `${this.model.categoryId}.services`, title: this.model.groupTitle ?? this.model.title, description: '' },
			children: [this.retainItem(metadata, element)],
		}];
	}

	public setVisible(visible: boolean): void {
		this.isVisible = visible && this.domNode.isConnected;
		if (!visible) this.pendingReveal = undefined;
		// Some sections load to populate search results before they are mounted.
		this.model.setVisible?.(this.loadOnMount && !this.loadForSearch ? this.isVisible : visible);
		if (!this.isVisible) {
			this.pendingFocus = undefined;
			for (const control of this.controls.values()) {
				if (control instanceof SelectBox || control instanceof DropdownMenuActionViewItem) control.hide();
			}
		}
	}

	public override requestItemReveal(request: SettingsItemRevealRequest): boolean {
		if (!this.recordItems || request.sectionId !== this.model.itemId) return false;
		this.pendingReveal = request;
		this.revealPendingRecord();
		return true;
	}

	private revealPendingRecord(): void {
		const request = this.pendingReveal;
		if (!request || this.model.ariaBusy) return;
		this.pendingReveal = undefined;
		const found = this.records.has(request.itemId);
		this.recordStatus!.textContent = found ? '' : request.unavailableMessage;
		this.revealRecord.fire(found ? request.itemId : request.sectionId);
	}

	private accessibleContent(): string {
		if (this.model.accessibleContent !== undefined) return this.model.accessibleContent;
		const hiddenGroups = new Set<string>();
		const content = this.model.fields.map(field => {
			const hidden = field.parent !== undefined && hiddenGroups.has(field.parent);
			if (field.kind === 'group' && (hidden || field.hidden)) hiddenGroups.add(field.id);
			if (hidden) return '';
			switch (field.kind) {
				case 'status': return field.text;
				case 'group': return field.hidden ? '' : field.label;
				case 'secret': return field.label;
				case 'table': return field.rows.flatMap(row => row.cells.flatMap(cell => {
					switch (cell.kind) {
						case 'text': return [cell.text, cell.detail];
						case 'status': return [cell.text];
						case 'toggle': return [cell.value
							? localize({ bundle: 'ash.settings', key: 'section.on' }, 'On')
							: localize({ bundle: 'ash.settings', key: 'section.off' }, 'Off')];
						case 'actions': return [];
					}
				})).filter(Boolean).join(', ');
				case 'progress': return field.hidden ? '' : field.label;
				case 'report': return [field.label, ...reportText(field.blocks)].filter(Boolean).join('\n');
				case 'list': return [field.label, ...field.rows.map(row => [
					row.group?.label, row.label, row.description, row.shortcut?.modifiedLabel, row.shortcut?.unassignedLabel,
					...row.shortcut?.bindings.map(binding => getKeybindingLabel(binding, KeybindingLabelStyle.Aria)) ?? [],
				].filter(Boolean).join(' · '))].join('\n');
				case 'checkboxList': return field.options.length ? [field.label, ...field.options.map(option =>
					option.checked
						? localize({ bundle: 'ash.settings', key: 'section.checkboxSelected' }, '{0} · Selected', option.label)
						: localize({ bundle: 'ash.settings', key: 'section.checkboxUnselected' }, '{0} · Unselected', option.label)
				)].join('\n') : '';
				case 'details': return [field.label, ...field.lines].join('\n');
				case 'breakdown': return [field.label, field.total, ...field.entries.map(entry => this.breakdownValue(entry))].filter(Boolean).join('\n');
				case 'action': return field.hidden ? '' : [field.label, field.description, field.valueLabel, field.actionLabel].filter(Boolean).join(': ');
				case 'text': return [`${field.label}: ${field.value}`, field.help?.content, field.validationMessage].filter(Boolean).join('\n');
				case 'select': return `${field.label}: ${field.options.find(option => option.value === field.value)?.label ?? ''}`;
				case 'tabs': return `${field.label}: ${field.options.find(option => option.id === field.value)?.label ?? ''}`;
				case 'headingMenu': return field.hidden ? '' : [field.label, ...field.actions.map(action => action.label)].join('\n');
				case 'menu': return this.menuValueLabel(field);
				case 'boolean': return `${field.label}: ${field.value
					? localize({ bundle: 'ash.settings', key: 'section.on' }, 'On')
					: localize({ bundle: 'ash.settings', key: 'section.off' }, 'Off')}`;
			}
		});
		const records = this.orderedRecords.map(({ record }) => [record.title, record.description, ...reportText(record.blocks)].filter(Boolean).join('\n'));
		return [this.model.title, this.model.description, ...content, this.recordStatus?.textContent ?? '', ...records].join('\n');
	}

	private focusField(id: string): void {
		if (!this.domNode.isConnected) return;
		const control = this.controls.get(id);
		if (control instanceof SettingsSecretInput) { control.focus(); return; }
		if (control instanceof InputBox || control instanceof SelectBox || control instanceof Button) {
			let disclosure = (control instanceof InputBox ? control.inputElement : control.element).closest('details');
			while (disclosure) {
				disclosure.open = true;
				disclosure = disclosure.parentElement?.closest('details') ?? null;
			}
			control.focus();
		}
	}

	private async runAction(field: Extract<ManagementFormField, { kind: 'action'; }>): Promise<void> {
		if (!field.confirm && !field.commitFields?.length) {
			await field.run();
			return;
		}
		const commitFields = field.commitFields ?? [];
		// Actions that share a credential cannot race while its write or confirmation is pending.
		if (this.activeActions.has(field.id) || [...this.activeActions.values()].some(active => commitFields.some(id => active.includes(id)))) return;
		this.activeActions.set(field.id, commitFields);
		try {
			if (field.confirm && !await field.confirm()) return;
			if (this.isDisposed) return;
			try {
				for (const id of commitFields) {
					const control = this.controls.get(id);
					if (control instanceof SettingsSecretInput) await control.commit();
				}
			} catch {
				// The credential field already exposes the error and retains its draft for retry.
				return;
			}
			if (!this.isDisposed) await field.run();
		} finally { this.activeActions.delete(field.id); }
	}

	private actionContainer(parent: string | undefined, container: HTMLElement): HTMLElement {
		if (!parent) {
			if (!this.actionsDomNode.parentElement) container.append(this.actionsDomNode);
			return this.actionsDomNode;
		}
		let actions = this.groupActions.get(parent);
		if (!actions) {
			actions = h(container.ownerDocument, 'div', { className: 'ash-settings-section-actions' });
			this.groupActions.set(parent, actions);
			container.append(actions);
		}
		return actions;
	}

	private render(): void {
		if (this.recordItems) this.renderRecords();
		if (this.titleDomNode) {
			const title = this.model.disclosure?.label ?? this.model.title;
			if (this.titleDomNode.textContent !== title) this.titleDomNode.textContent = title;
		}
		if (this.disclosureButton && this.model.disclosure) {
			const { expanded, label, ariaLabel, count } = this.model.disclosure;
			if (this.model.presentation === 'catalog-group') {
				this.disclosureButton.element.hidden = !count;
				this.titleDomNode!.hidden = !!count;
				this.domNode.classList.toggle('has-entries', !!count);
			}
			if (this.disclosureButton.label !== label) this.disclosureButton.label = label;
			this.disclosureButton.element.setAttribute('aria-label', ariaLabel ?? label);
			if (this.disclosureCount && this.disclosureCountContainer) {
				this.disclosureCountContainer.hidden = count === undefined;
				this.disclosureCount.setCount(count ?? 0);
			}
			this.disclosureButton.icon = expanded ? Lxicon.chevronDown : Lxicon.chevronRight;
			this.disclosureButton.element.setAttribute('aria-expanded', String(expanded));
			this.nestedItems!.hidden = !expanded;
		}
		if (this.disclosureSummary && this.model.disclosure) {
			(this.domNode as HTMLDetailsElement).open = this.model.disclosure.expanded;
		}
		if (this.descriptionDomNode) {
			if (this.descriptionDomNode.textContent !== this.model.description) this.descriptionDomNode.textContent = this.model.description;
			if (this.model.showDescription) this.descriptionDomNode.hidden = !this.model.description;
		}
		if (this.model.ariaBusy !== undefined) this.domNode.setAttribute('aria-busy', String(this.model.ariaBusy));
		for (const field of this.model.fields) {
			const previous = this.fields.get(field.id);
			this.fields.set(field.id, field);
			let control = this.controls.get(field.id);
			if (!control) {
				const separateLabel = this.model.groupId === null || this.generalRows;
				const projectsField = this.projectFields && !!field.nodeId && !field.parent;
				const settingAction = field.kind === 'action' && field.presentation === 'setting';
				const generalRow = settingAction || this.generalRows;
				const headingToggle = field.kind === 'boolean' && field.presentation === 'heading' && this.headingActions;
				const headingSearch = field.kind === 'text' && field.headingSearch && this.headingActions;
				const parent = headingSearch || headingToggle || (field.parent && this.fieldContainers.get(field.parent)) || this.fieldsDomNode;
				let container = parent;
				let copy = container;
				if (settingAction || field.kind === 'secret' && !field.draft || separateLabel && (field.kind === 'boolean' && !headingToggle || field.kind === 'text' && !headingSearch || field.kind === 'select' || field.kind === 'menu')) {
					({ element: container, copy } = createSettingRow(parent.ownerDocument, {
						presentation: generalRow ? 'general' : 'field', toggle: field.kind === 'boolean',
					}));
					if (!generalRow && field.description) container.setAttribute('role', 'group');
					if (settingAction) container.classList.add('ash-settings-action-row');
					parent.append(container);
					if (this.projectSettings && field.settingId || projectsField) this.settingRows.set(field.id, container);
					if (field.description || settingAction) {
						const description = h(this.domNode.ownerDocument, generalRow ? 'span' : 'p');
						description.className = generalRow ? 'ash-configuration-setting-description' : 'ash-settings-field-description';
						description.textContent = field.description ?? '';
						description.hidden = !field.description;
						description.id = `settingsFieldDescription-${generateUuid()}`;
						copy.append(description);
						this.descriptions.set(field.id, description);
						container.setAttribute('aria-describedby', description.id);
					}
				}
				if (field.kind === 'status') {
					control = h(this.domNode.ownerDocument, 'p');
					control.className = 'ash-settings-section-status';
					control.setAttribute('role', 'status');
					control.setAttribute('aria-live', 'polite');
					control.setAttribute('aria-atomic', 'true');
					const statusContainer = (this.projectSettings || this.projectFields) && !field.parent ? this.fieldsDomNode.parentElement! : parent;
					statusContainer.append(control);
				} else if (field.kind === 'group') {
					const content = h(parent.ownerDocument, 'div', { className: 'ash-settings-field-group' });
					if (field.disclosure) {
						const disclosure = h(parent.ownerDocument, 'details', { className: 'ash-settings-field-disclosure' }, h(parent.ownerDocument, 'summary', {}, field.label), content);
						disclosure.open = field.initiallyExpanded ?? false;
						control = disclosure;
					} else {
						control = content;
					}
					this.fieldContainers.set(field.id, content);
					if (projectsField) this.settingRows.set(field.id, control);
					parent.append(control);
				} else if (field.kind === 'table') {
					control = this._register(new SettingsSectionTable(parent, field));
				} else if (field.kind === 'checkboxList') {
					control = this._register(new SettingsCheckboxList(parent, field));
				} else if (field.kind === 'secret') {
					if (generalRow && !field.draft) container.classList.add('ash-settings-secret-row');
					const label = h(copy.ownerDocument, field.draft ? 'label' : 'span', {}, field.label);
					if (field.draft) copy.append(label);
					else copy.prepend(label);
					control = this._register(new SettingsSecretInput(container, field, label));
					if (!field.draft) this.fieldContainers.set(field.id, container);
				} else if (field.kind === 'progress') {
					control = this._register(new ProgressBar(parent, defaultProgressBarStyles));
					control.element.classList.add('ash-settings-section-progress');
				} else if (field.kind === 'report') {
					control = h(this.domNode.ownerDocument, 'div', { className: 'ash-settings-section-report' });
					parent.append(control);
				} else if (field.kind === 'list') {
					control = this._register(new SettingsSectionList(parent, () => {
						const fallback = this.fieldsDomNode.querySelector<HTMLElement>('input:not(:disabled), button[role="combobox"]:not(:disabled)')
							?? this.headingActions?.querySelector<HTMLElement>('input[type="search"]')
							?? this.domNode.querySelector<HTMLElement>('.ash-settings-content-tabs [role="tab"][aria-selected="true"]')
							?? this.editorToolbar?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
						fallback?.focus();
					}, this.projectFields && !field.parent && !!field.projectRows, field.showTitle ?? false, this.generalRows, this.contextMenu));
				} else if (field.kind === 'details') {
					control = h(this.domNode.ownerDocument, 'details', { className: 'ash-settings-section-details' },
						h(this.domNode.ownerDocument, 'summary', {}, field.label), h(this.domNode.ownerDocument, 'div'));
					this._register(addDisposableListener(control, 'toggle', () => {
						const current = this.fields.get(field.id);
						if (current?.kind === 'details' && control instanceof this.domNode.ownerDocument.defaultView!.HTMLDetailsElement) {
							control.querySelector('summary')!.textContent = control.open ? current.expandedLabel ?? current.label : current.label;
						}
					}));
					if (projectsField) this.settingRows.set(field.id, control);
					parent.append(control);
				} else if (field.kind === 'breakdown') {
					const document = parent.ownerDocument;
					const header = h(document, 'div', { className: 'ash-settings-section-heading ash-settings-breakdown-header' },
						h(document, 'p', { className: 'ash-settings-breakdown-total' }));
					control = h(document, 'div', { className: 'ash-settings-section-breakdown', attributes: { role: 'group', 'aria-label': field.label } },
						header,
						h(document, 'div', { className: 'ash-settings-breakdown-chart', attributes: { 'aria-hidden': 'true' } }),
						h(document, 'ul', { className: 'ash-settings-breakdown-legend', attributes: { role: 'list' } }));
					this.fieldContainers.set(field.id, header);
					parent.append(control);
				} else if (field.kind === 'text') {
					const label = h(this.domNode.ownerDocument, 'label');
					label.textContent = field.label;
					const search = field.inputType === 'search' && (headingSearch || this.model.presentation === 'catalog');
					if (headingSearch) headingSearch.classList.add('ash-settings-heading-search');
					else if (search) copy.hidden = true;
					if (headingSearch) label.hidden = true;
					if (copy === container) {
						copy.append(label);
					} else {
						copy.prepend(label);
					}
					const descriptions = [container.getAttribute('aria-describedby')];
					if (field.help) {
						if (copy !== container) copy.classList.add('ash-settings-field-with-help');
						const help = this._register(new HelpIcon(copy, field.help.label, field.help.content));
						descriptions.push(help.descriptionId);
					}
					if (field.multiline) container.classList.add('ash-settings-multiline-field');
					const input = this._register(new InputBox<boolean>(container, {
						flexibleHeight: field.multiline,
						type: field.inputType,
						flexibleMaxHeight: 176,
						inputBoxStyles: defaultInputBoxStyles,
						ariaLabel: field.label,
						placeholder: field.placeholder,
						...(search ? searchBoxOptions(container.ownerDocument) : { presentation: 'field' as const }),
					}));
					if (headingSearch) {
						const currentSearch = () => {
							const current = this.fields.get(field.id);
							return current?.kind === 'text' ? current.headingSearch : undefined;
						};
						const token = h(container.ownerDocument, 'button', { className: 'ash-settings-search-token', attributes: { type: 'button' } });
						input.element.prepend(token);
						this._register(addDisposableListener(token, 'click', () => {
							currentSearch()?.token?.remove();
							input.focus();
						}));
						this._register(input.onKeyDown(event => {
							if (event.isComposing || event.keyCode === 229) return;
							const current = currentSearch();
							if (!current) return;
							if (event.key === 'Escape' && (input.value || current.token)) {
								event.preventDefault();
								event.stopPropagation();
								current.clear();
							} else if (event.key === 'Backspace' && current.token && input.inputElement.selectionEnd === 0) {
								event.preventDefault();
								event.stopPropagation();
								current.token.remove();
							}
						}));
					}
					input.inputElement.id = `settingsField-${generateUuid()}`;
					label.htmlFor = input.inputElement.id;
					const descriptionIds = descriptions.filter(Boolean).join(' ');
					if (descriptionIds) input.inputElement.setAttribute('aria-describedby', descriptionIds);
					const acceptValue = (value: string): void => {
						const current = this.fields.get(field.id);
						if (current?.kind === 'text' && current.enabled && (current.value !== value || current.validationMessage || current.commitOnChange && current.onEdit)) {
							current.setValue(value);
						}
					};
					let edited = false;
					if (field.onEdit) this._register(addDisposableListener(input.inputElement, 'input', () => {
						edited = true;
						const current = this.fields.get(field.id);
						if (current?.kind === 'text') current.onEdit?.(input.value);
					}));
					if (field.commitOnChange) {
						if (!field.onEdit) this._register(addDisposableListener(input.inputElement, 'change', () => acceptValue(input.value)));
						let retryValue: string | undefined;
						this._register(input.onDidFocus(() => {
							const current = this.fields.get(field.id);
							retryValue = current?.kind === 'text' && current.validationMessage ? input.value : undefined;
						}));
						// A rejected write can be retried without editing the draft again.
						this._register(input.onDidBlur(() => {
							if (edited || retryValue === input.value) acceptValue(input.value);
							edited = false;
						}));
						if (!field.multiline) {
							this._register(input.onKeyDown(event => {
								if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
									event.preventDefault();
									acceptValue(input.value);
									edited = false;
								}
							}));
						}
					} else {
						this._register(input.onDidChange(acceptValue));
						if (field.headingSearch?.atMenuId) this.registerSearchMenu(input, field.headingSearch.atMenuId);
					}
					control = input;
				} else if (field.kind === 'tabs') {
					const tabs = this._register(new TabList<string>(parent, {
						ariaLabel: field.label, presentation: 'navigation',
						onActivate: value => {
							const current = this.fields.get(field.id);
							if (current?.kind === 'tabs') current.setValue(value);
						},
					}));
					if (field.placement === 'content') {
						tabs.element.classList.add('ash-settings-content-tabs');
						this.fieldsDomNode.before(tabs.element);
						this.fieldsDomNode.id ||= `settingsSectionPanel-${generateUuid()}`;
					} else if (this.headingActions) {
						this.headingActions.before(tabs.element);
					}
					control = tabs;
				} else if (field.kind === 'headingMenu') {
					const action = this._register(new Action(field.id, field.label));
					action.icon = field.icon;
					action.tooltip = field.label;
					const menu = new DropdownMenuActionViewItem(action, () => {
						const current = this.fields.get(field.id);
						return current?.kind === 'headingMenu' ? current.actions : [];
					}, field.textOnly ? textMenuProvider(this.contextMenu) : this.contextMenu, { buttonStyles: defaultButtonStyles, iconOnly: !!field.icon, buttonPresentation: field.icon ? 'quiet' : 'secondary' }, () => ({ anchorAlignment: AnchorAlignment.Right }));
					const toolbar = this._register(new WorkbenchToolBar(this.headingActions ?? parent, this.contextMenu, {
						actionViewItemProvider: () => menu,
					}));
					toolbar.setActions([action]);
					this.fieldContainers.set(field.id, toolbar.element);
					control = menu;
				} else if (field.kind === 'boolean') {
					const toggle = this._register(new Switch(container, {
						...defaultToggleStyles,
						label: separateLabel ? undefined : field.label,
						ariaLabel: field.label,
					}));
					if (separateLabel && !headingToggle) {
						const label = h(this.domNode.ownerDocument, 'label');
						label.textContent = field.label;
						toggle.input.id = `settingsField-${generateUuid()}`;
						label.htmlFor = toggle.input.id;
						copy.prepend(label);
					}
					const descriptionId = container.getAttribute('aria-describedby');
					if (descriptionId) {
						toggle.input.setAttribute('aria-describedby', descriptionId);
					}
					this._register(toggle.onDidChange(value => {
						const current = this.fields.get(field.id);
						if (current?.kind !== 'boolean') return;
						if (current.busy !== undefined && toggle.input.ownerDocument.activeElement === toggle.input) this.pendingFocus = toggle.input;
						current.setValue(value);
					}));
					control = toggle;
				} else if (field.kind === 'select' || field.kind === 'menu') {
					const label = h(this.domNode.ownerDocument, generalRow ? 'span' : 'p');
					label.textContent = field.label;
					if (copy === container) {
						copy.append(label);
					} else {
						copy.prepend(label);
					}
					if (field.kind === 'menu') {
						control = this.createMenu(container, field.id);
					} else {
						const select = this._register(new SelectBox(container, {
							options: field.options, ariaLabel: field.label, contextViewProvider: this.contextView,
							presentation: 'field', compactIndicator: this.compactSelectIndicator,
						}, defaultSelectBoxStyles));
						if (generalRow) select.element.classList.add('ash-general-setting-control');
						this._register(select.onDidSelect(({ value }) => { const current = this.fields.get(field.id); if (current?.kind === 'select') { current.setValue(value); } })); control = select;
					}
				} else {
					const inline = field.presentation === 'inline' || projectsField && !settingAction;
					if (settingAction) {
						const label = h(this.domNode.ownerDocument, 'span'); label.textContent = field.label; copy.prepend(label);
					} else if (inline) {
						container = h(this.domNode.ownerDocument, 'div', { className: 'ash-settings-section-actions' });
						parent.append(container);
					}
					if (projectsField) this.settingRows.set(field.id, container);
					let target = (field.presentation === 'heading' ? this.headingActions : undefined)
						?? (settingAction || inline ? container : this.actionContainer(field.parent, parent));
					if (settingAction && field.valueLabel !== undefined) {
						const actions = h(target.ownerDocument, 'div', { className: 'ash-settings-action-value' });
						actions.append(h(target.ownerDocument, 'bdi'));
						target.append(actions);
						target = actions;
					}
					const button = this._register(new Button(target, {
						...defaultButtonStyles,
						label: field.actionLabel ?? field.label,
						ariaLabel: field.ariaLabel,
						icon: field.icon, iconOnly: field.iconOnly,
						presentation: field.tone ?? 'secondary',
					}));
					if (field.hasPopup) button.element.setAttribute('aria-haspopup', field.hasPopup);
					if (settingAction) {
						const descriptionId = container.getAttribute('aria-describedby');
						if (descriptionId) button.element.setAttribute('aria-describedby', descriptionId);
					}
					this._register(button.onDidClick(() => { const current = this.fields.get(field.id); if (current?.kind === 'action' && current.enabled) { void this.runAction(current); } })); control = button;
				}
				if (copy !== parent && copy.firstElementChild) {
					if (generalRow) setSettingRowTitle(container, copy.firstElementChild);
					else {
						copy.firstElementChild.id = `settingsFieldLabel-${generateUuid()}`;
						container.setAttribute('aria-labelledby', copy.firstElementChild.id);
					}
				}
				this.controls.set(field.id, control);
			}
			if (field.kind === 'status' && isHTMLElement(control)) {
				if (control.textContent !== field.text) control.textContent = field.text;
				control.classList.toggle('is-error', field.error ?? false);
			}
			else if (field.kind === 'group' && isHTMLElement(control)) control.hidden = field.hidden ?? false;
			else if (field.kind === 'secret' && control instanceof SettingsSecretInput) control.update(field);
			else if (field.kind === 'table' && control instanceof SettingsSectionTable) control.update(field);
			else if (field.kind === 'checkboxList' && control instanceof SettingsCheckboxList) control.update(field);
			else if (field.kind === 'progress' && control instanceof ProgressBar && !structuralEquals(field, previous)) {
				control.element.setAttribute('aria-label', field.label);
				control.element.hidden = field.hidden ?? false;
				control.value = field.value;
			}
			else if (field.kind === 'report' && isHTMLElement(control) && !structuralEquals(previous, field)) {
				control.replaceChildren(...field.blocks.map(block => renderReportBlock(control.ownerDocument, block)));
			}
			else if (field.kind === 'list' && control instanceof SettingsSectionList) {
				const rows = this.searching && field.searchRows ? field.searchRows : field.rows;
				control.update(field.label, rows, field.actionsEnabled ?? true, field.searchRows);
			}
			else if (field.kind === 'details' && isHTMLElement(control)) {
				control.hidden = !field.lines.length;
				control.querySelector('summary')!.textContent = control.hasAttribute('open') ? field.expandedLabel ?? field.label : field.label;
				if (previous?.kind !== 'details' || !structuralEquals(previous.lines, field.lines)) {
					const document = control.ownerDocument;
					control.lastElementChild!.replaceChildren(...field.lines.map(line => h(document, 'p', {}, line)));
				}
			}
			else if (field.kind === 'breakdown' && isHTMLElement(control) && !structuralEquals(previous, field)) {
				this.renderBreakdown(control, field);
			}
			else if (field.kind === 'text' && control instanceof InputBox) {
				if (field.headingSearch && this.headingActions) {
					this.headingActions.hidden = this.searching;
					const token = field.headingSearch.token;
					const button = control.element.querySelector<HTMLButtonElement>('.ash-settings-search-token')!;
					button.hidden = !token;
					if (token) {
						button.textContent = token.label;
						button.setAttribute('aria-label', token.removeLabel);
						control.inputElement.setAttribute('aria-description', token.label);
					} else {
						control.inputElement.removeAttribute('aria-description');
					}
				}
				control.placeholder = field.placeholder;
				// Status and unrelated setting updates should leave uncommitted text alone.
				if (!field.commitOnChange || !field.enabled || previous?.kind !== 'text' || previous.value !== field.value) {
					control.value = field.value;
				}
				control.enabled = field.enabled;
				const previousMessage = previous?.kind === 'text' ? previous.validationMessage : undefined;
				if (field.validationMessage !== previousMessage) control.showValidation(field.validationMessage ?? '');
			}
			else if (field.kind === 'boolean' && control instanceof Switch) {
				control.checked = field.value;
				control.enabled = field.enabled;
				control.busy = field.busy ?? false;
				(this.settingRows.get(field.id) ?? control.element.closest<HTMLElement>('.ash-settings-field-row, .ash-configuration-setting') ?? control.element).hidden = field.hidden ?? false;
				if (!this.descriptions.has(field.id)) {
					if (field.description) control.input.setAttribute('aria-description', field.description);
					else control.input.removeAttribute('aria-description');
				}
				if (field.presentation === 'heading') control.element.title = field.description ?? '';
			}
			else if (field.kind === 'tabs' && control instanceof TabList) {
				const inContent = field.placement === 'content';
				const panel = inContent ? this.fieldsDomNode : this.toolbarTabPanel ?? this.nestedItems;
				const prefix = panel?.id ?? this.titleDomNode?.id ?? field.id;
				control.setTabs(field.options.map(option => ({
					...option, value: option.id, tabId: `${prefix}-${option.id}`, panelId: panel?.id,
				})), field.value);
				if (panel) {
					if (inContent || !this.editorToolbar || this.editorToolbar.parentElement) {
						panel.setAttribute('role', 'tabpanel');
						panel.setAttribute('aria-labelledby', `${prefix}-${field.value}`);
					} else {
						panel.removeAttribute('role');
						panel.removeAttribute('aria-labelledby');
					}
				}
			}
			else if (field.kind === 'headingMenu' && control instanceof DropdownMenuActionViewItem && control.action instanceof Action) {
				control.action.label = field.label;
				control.action.tooltip = field.label;
				control.action.enabled = field.actions.length > 0;
				control.action.checked = field.checked;
				this.fieldContainers.get(field.id)!.hidden = field.hidden ?? false;
			}
			else if (field.kind === 'select' && control instanceof SelectBox) { if (JSON.stringify(control.options) !== JSON.stringify(field.options)) { control.setOptions(field.options); } control.value = field.value; control.enabled = field.enabled; }
			else if (field.kind === 'menu' && control instanceof DropdownMenuActionViewItem && control.action instanceof Action) {
				control.setLabel(field.valueLabel, this.menuValueLabel(field), field.valueDescription);
				control.action.enabled = field.enabled;
			}
			else if (field.kind === 'action' && control instanceof Button) {
				const label = field.actionLabel ?? field.label;
				if (field.valueLabel !== undefined) {
					const value = control.element.parentElement?.querySelector('bdi');
					if (value && value.textContent !== field.valueLabel) {
						value.textContent = field.valueLabel;
						value.title = field.valueLabel;
					}
				}
				if (control.icon !== field.icon) control.icon = field.icon;
				if (control.label !== label) control.label = label;
				if (field.tone !== (previous?.kind === 'action' ? previous.tone : undefined)) control.presentation = field.tone ?? 'secondary';
				if (field.collapseToIcon) {
					control.toggleClassName('ash-settings-compact-action', true);
					const name = field.ariaLabel ?? label;
					if (control.element.getAttribute('aria-label') !== name) {
						control.element.setAttribute('aria-label', name);
						control.setTitle(name);
					}
				} else if (previous?.kind === 'action' && field.ariaLabel !== previous.ariaLabel) {
					if (field.ariaLabel) control.element.setAttribute('aria-label', field.ariaLabel);
					else if (!field.iconOnly) control.element.removeAttribute('aria-label');
				}
				if (field.ariaDescription !== (previous?.kind === 'action' ? previous.ariaDescription : undefined)) {
					if (field.ariaDescription) control.element.setAttribute('aria-description', field.ariaDescription);
					else control.element.removeAttribute('aria-description');
				}
				const row = control.element.closest<HTMLElement>('.ash-settings-action-row');
				if (this.model.ariaBusy !== undefined && control.hasFocus() && (!field.enabled || field.hidden)) this.pendingFocus = control.element;
				control.enabled = field.enabled;
				const container = this.settingRows.get(field.id) ?? row;
				if (container) container.hidden = field.hidden ?? false;
				else control.hidden = field.hidden ?? false;
			}
			const description = this.descriptions.get(field.id);
			if (description) {
				if (field.kind === 'action' && field.presentation === 'setting') description.hidden = !field.description;
				if (description.textContent !== (field.description ?? '')) description.textContent = field.description ?? '';
			}
		}
		if (this.helpButton) {
			this.helpButton.label = this.model.helpButtonLabel!;
			if (!this.actionsDomNode.parentElement) this.fieldsDomNode.append(this.actionsDomNode);
			if (this.actionsDomNode.lastElementChild !== this.helpButton.element) this.actionsDomNode.append(this.helpButton.element);
		}
		const focused = this.domNode.ownerDocument.activeElement;
		if (this.pendingFocus !== focused && this.pendingFocus?.isConnected && !this.pendingFocus.matches(':disabled') && this.pendingFocus.getClientRects().length) {
			if (focused === this.domNode.ownerDocument.body) this.pendingFocus.focus();
			this.pendingFocus = undefined;
		} else if (focused !== this.domNode.ownerDocument.body && focused !== this.pendingFocus) {
			this.pendingFocus = undefined;
		} else if (this.pendingFocus?.isConnected && !this.model.ariaBusy && this.pendingFocus.closest('[hidden]')) {
			// A completed action can be replaced by a different action on the same row.
			const next = [...this.domNode.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].find(button => !button.closest('[hidden]'));
			if (focused === this.domNode.ownerDocument.body) (next ?? this.domNode).focus();
			this.pendingFocus = undefined;
		}
	}

	private renderRecords(): void {
		const generation = ++this.recordGeneration;
		this.orderedRecords = (this.model.records ?? []).map(record => {
			const control = this.records.get(record.id) ?? this.records.set(record.id, new ManagementRecord(this.domNode.ownerDocument, async action => {
				try {
					await this.openResource?.(action.resource);
				} catch (error) {
					if (!this.isDisposed) this.recordStatus!.textContent = action.formatError(error);
				}
			}));
			control.generation = generation;
			control.update(record);
			return control;
		});
		for (const id of this.records.keys()) {
			if (this.records.get(id)!.generation !== generation) this.records.deleteAndDispose(id);
		}
	}

	private renderBreakdown(container: HTMLElement, field: Extract<ManagementFormField, { kind: 'breakdown'; }>): void {
		const document = container.ownerDocument;
		const [header, chart, legend] = container.children;
		const total = header.querySelector('.ash-settings-breakdown-total')!;
		total.textContent = field.total ?? '';
		total.toggleAttribute('hidden', field.total === undefined);
		chart.replaceChildren();
		legend.replaceChildren();
		for (const [index, entry] of field.entries.entries()) {
			const color = String(index % 5);
			if (entry.weight > 0) {
				const bar = h(document, 'span', { attributes: { 'data-series': color } });
				bar.style.flexGrow = String(entry.weight);
				chart.append(bar);
			}
			const marker = h(document, 'span', { attributes: { 'data-series': color, 'aria-hidden': 'true' } });
			legend.append(h(document, 'li', {}, marker, this.breakdownValue(entry)));
		}
		chart.toggleAttribute('hidden', !chart.childElementCount);
	}

	private breakdownValue(entry: { readonly label: string; readonly value: string; }): string {
		return localize({ bundle: 'ash.settings', key: 'section.breakdownValue' }, '{0} · {1}', entry.label, entry.value);
	}

	private registerSearchMenu(input: InputBox<boolean>, menuId: string): void {
		const element = input.inputElement;
		let popup: Menu | undefined;
		const hide = () => { if (popup) this.contextView.hide(); };
		this._register(toDisposable(hide));
		this._register(addDisposableListener(element, 'input', event => {
			hide();
			const value = input.value;
			const end = element.selectionStart ?? value.length;
			if (event.isComposing || !/(?:^|\s)@$/.test(value.slice(0, end)) || /\S/.test(value.charAt(end))) return;
			const field = this.fields.get(menuId);
			if (field?.kind !== 'headingMenu' || field.hidden || !field.actions.length) return;

			// Leave focus in the search field until the user navigates into the menu.
			const menu = popup = new Menu(h(element.ownerDocument, 'div'), field.actions, {
				ariaLabel: field.label, iconPlacement: field.textOnly ? 'none' : undefined,
				buttonStyles: defaultButtonStyles, onDidSelect: hide,
			}, defaultMenuStyles);
			const content = menu.getContainer();
			content.id = generateUuid();
			element.setAttribute('aria-controls', content.id);
			const blur = menu.onDidBlur(hide);
			this.contextView.show({
				anchor: element, content, presentation: 'menu', focusRestore: ContextViewFocusRestore.Previous,
				// This is an autocomplete suggestion for the active search input.
				blockOutsidePointer: false,
				onHide: () => {
					popup = undefined;
					blur.dispose();
					menu.dispose();
					element.removeAttribute('aria-controls');
					if (input.value === value) input.value = (value.slice(0, end - 1) + value.slice(end)).trim();
				},
			});
		}));
		this._register(input.onKeyDown(event => {
			if (!popup || event.isComposing) return;
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				stopEvent(event);
				popup.focus(event.key === 'ArrowDown' ? 0 : popup.length() - 1);
			} else if (event.key === 'Tab') {
				hide();
			}
		}));
	}

	private createMenu(container: HTMLElement, fieldId: string): DropdownMenuActionViewItem {
		const host = h(container.ownerDocument, 'div', { className: 'ash-settings-menu-field' });
		container.append(host);
		const action = this._register(new Action(fieldId));
		const menu = this._register(new DropdownMenuActionViewItem(action, () => {
			const field = this.fields.get(fieldId);
			if (field?.kind !== 'menu') return [];
			return settingsMenuActions(field.options, field.value, value => {
				const current = this.fields.get(fieldId);
				if (current?.kind === 'menu' && current.enabled) current.setValue(value);
			});
		}, {
			showContextMenu: delegate => this.contextMenu.showContextMenu({
				...delegate, anchorAlignment: AnchorAlignment.Right, gap: 2, iconPlacement: 'trailing',
				getCheckedActionsRepresentation: () => 'radio',
			}),
		}));
		menu.render(host);
		return menu;
	}

	private menuValueLabel(field: Extract<ManagementFormField, { kind: 'menu'; }>): string {
		const value = field.valueDescription ? `${field.valueLabel} ${field.valueDescription}` : field.valueLabel;
		return localize({ bundle: 'ash.settings', key: 'section.menuValue' }, '{0}: {1}', field.label, value);
	}
}

class ManagementRecord extends Disposable {
	generation = 0;
	readonly element: HTMLDetailsElement;
	private readonly title: HTMLElement;
	private readonly description: HTMLElement;
	private readonly report: HTMLElement;
	private readonly actions: HTMLElement;
	private readonly action = this._register(new MutableDisposable<Button>());
	record!: ManagementFormRecord;

	constructor(document: Document, private readonly openResource: (action: NonNullable<ManagementFormRecord['action']>) => Promise<void>) {
		super();
		this.element = h(document, 'details', { className: 'ash-settings-record' });
		this.title = h(document, 'span', { className: 'ash-settings-record-title' });
		this.description = h(document, 'span', { className: 'ash-settings-record-description' });
		this.report = h(document, 'div', { className: 'ash-settings-record-report' });
		this.actions = h(document, 'div', { className: 'ash-settings-section-actions' });
		this.element.append(h(document, 'summary', {}, this.title, this.description),
			h(document, 'div', { className: 'ash-settings-record-content' }, this.actions, this.report));
		this._register(toDisposable(() => this.element.remove()));
	}

	update(record: ManagementFormRecord): void {
		if (!structuralEquals(this.record?.blocks, record.blocks)) {
			this.report.replaceChildren(...record.blocks.map(block => renderReportBlock(this.element.ownerDocument, block)));
		}
		this.record = record;
		if (this.title.textContent !== record.title) this.title.textContent = record.title;
		if (this.description.textContent !== record.description) this.description.textContent = record.description;
		this.description.hidden = !record.description;
		if (!record.action) this.action.clear();
		else if (!this.action.value) this.action.value = new Button(this.actions, {
			...defaultButtonStyles, label: record.action.label, presentation: 'secondary',
			onClick: () => { if (this.record.action) void this.openResource(this.record.action); },
		});
		else if (this.action.value.label !== record.action.label) this.action.value.label = record.action.label;
	}
}

function renderReportBlock(document: Document, block: ManagementReportBlock): HTMLElement {
	switch (block.kind) {
		case 'paragraph': return h(document, 'p', {}, block.text);
		case 'heading': return h(document, 'h4', {}, block.text);
		case 'preformatted': return h(document, 'pre', { attributes: { tabindex: '0', 'aria-label': block.label } }, block.text);
		case 'list': return h(document, 'ul', {}, ...block.rows.map(row => row.title
			? h(document, 'li', {}, h(document, 'h5', {}, row.title), h(document, 'p', {}, row.text))
			: h(document, 'li', {}, row.text)));
	}
}

function reportText(blocks: readonly ManagementReportBlock[]): readonly string[] {
	return blocks.flatMap(block => {
		if (block.kind === 'list') return block.rows.flatMap(row => row.title ? [row.title, row.text] : [row.text]);
		return block.kind === 'preformatted' ? [block.label, block.text] : [block.text];
	});
}

type SecretField = Extract<ManagementFormField, { kind: 'secret'; }>;

/** Buffers a write-only credential locally. A configured value is represented only by a mask. */
class SettingsSecretInput extends Disposable {
	private static readonly mask = '••••••••';
	private readonly input: InputBox;
	private dirty = false;
	private saving: Promise<void> | undefined;
	private configured: boolean;

	constructor(container: HTMLElement, private field: SecretField, private readonly label: HTMLElement) {
		super();
		this.configured = !field.draft && field.configured;
		this.input = this._register(new InputBox(container, {
			inputBoxStyles: defaultInputBoxStyles,
			type: 'password', presentation: 'field', placeholder: field.placeholder, ariaLabel: field.ariaLabel,
		}));
		if (field.draft) {
			this.input.inputElement.id = `settingsField-${generateUuid()}`;
			label.setAttribute('for', this.input.inputElement.id);
		}
		this.input.value = this.configured ? SettingsSecretInput.mask : '';
		this._register(addDisposableListener(this.input.inputElement, 'input', () => {
			if (this.field.draft) {
				this.field.onEdit(this.input.value);
				return;
			}
			this.dirty = true;
			this.field.onEdit?.();
		}));
		this._register(this.input.onDidBlur(() => {
			// Disabling the field after a failed connection check can itself cause a blur.
			if (this.field.enabled) { void this.commit().catch(() => { }); }
		}));
		this._register(this.input.onKeyDown(event => {
			if (this.field.draft || event.key !== 'Enter' || event.isComposing) return;
			event.preventDefault();
			this.input.inputElement.blur();
		}));
	}

	public focus(): void { this.input.focus(); }

	public update(field: SecretField): void {
		const previous = this.field;
		if (!field.draft && !previous.draft && field.configured !== previous.configured && !this.dirty && !this.saving) this.configured = field.configured;
		if (field.label !== this.field.label) this.label.textContent = field.label;
		if (field.ariaLabel !== this.field.ariaLabel) this.input.inputElement.setAttribute('aria-label', field.ariaLabel);
		this.field = field;
		if (!field.draft && !this.dirty && !this.saving && !this.input.hasFocus()) this.input.value = this.configured ? SettingsSecretInput.mask : '';
		this.input.enabled = field.enabled && !this.saving;
	}

	public commit(): Promise<void> {
		if (this.saving) return this.saving;
		const field = this.field;
		if (field.draft || !this.dirty) return Promise.resolve();
		const key = this.input.value.trim();
		const operation = Promise.resolve().then(async () => {
			this.input.enabled = false;
			let committed = false;
			try {
				await field.save(key);
				committed = true;
				this.dirty = false;
				this.configured = !!key;
				if (!this.isDisposed) {
					this.input.value = this.configured ? SettingsSecretInput.mask : '';
					this.input.showValidation('');
				}
				await field.afterSave?.();
			} catch (error) {
				if (!this.isDisposed) this.input.showValidation(field.reportError(error, committed));
				throw error;
			} finally {
				this.saving = undefined;
				if (!this.isDisposed) this.input.enabled = this.field.enabled;
			}
		});
		this.saving = operation;
		return operation;
	}
}

type CheckboxListField = Extract<ManagementFormField, { kind: 'checkboxList'; }>;

class SettingsCheckboxList extends Disposable {
	private readonly element: HTMLFieldSetElement;
	private readonly legend: HTMLLegendElement;
	private readonly options: HTMLElement;
	private readonly checkboxes = this._register(new DisposableMap<string, Checkbox & { readonly label: HTMLElement; }>());

	constructor(container: HTMLElement, private field: CheckboxListField) {
		super();
		const document = container.ownerDocument;
		this.legend = h(document, 'legend', {}, field.label);
		this.options = h(document, 'div', { className: 'ash-settings-checkbox-list-options' });
		this.element = h(document, 'fieldset', { className: 'ash-settings-checkbox-list' }, this.legend, this.options);
		container.append(this.element);
		this._register(toDisposable(() => this.element.remove()));
	}

	public update(field: CheckboxListField): void {
		this.field = field;
		this.element.hidden = field.options.length === 0;
		if (this.legend.textContent !== field.label) this.legend.textContent = field.label;
		const ids = new Set(field.options.map(option => option.id));
		for (const id of this.checkboxes.keys()) if (!ids.has(id)) this.checkboxes.deleteAndDispose(id);
		const options = field.options.map(option => {
			let checkbox = this.checkboxes.get(option.id);
			if (!checkbox) {
				const label = h(this.options.ownerDocument, 'span', {}, option.label);
				checkbox = Object.assign(new Checkbox(this.options, {
					...defaultCheckboxStyles, content: label, onChange: checked => this.field.setChecked(option.id, checked),
				}), { label });
				this.checkboxes.set(option.id, checkbox);
			}
			if (checkbox.label.textContent !== option.label) checkbox.label.textContent = option.label;
			checkbox.checked = option.checked;
			checkbox.enabled = field.enabled;
			return checkbox.element;
		});
		reconcileSettingsChildren(this.options, options);
	}
}

type TableField = Extract<ManagementFormField, { kind: 'table'; }>;
type TableRow = TableField['rows'][number];

class SettingsSectionTable extends Disposable {
	private readonly body: HTMLTableSectionElement;
	private readonly rows = this._register(new DisposableMap<string, IDisposable & { readonly element: HTMLElement; readonly shape: string; update(row: TableRow, enabled: boolean): void; }>());

	constructor(container: HTMLElement, field: TableField) {
		super();
		const document = container.ownerDocument;
		const head = h(document, 'thead', {}, h(document, 'tr', {}, ...field.columns.map(column => h(document, 'th', { attributes: { scope: 'col' } }, column))));
		this.body = h(document, 'tbody');
		container.append(h(document, 'table', { className: 'ash-settings-section-table', attributes: { 'aria-label': field.label } }, head, this.body));
	}

	public update(field: TableField): void {
		const ids = new Set(field.rows.map(row => row.id));
		for (const id of this.rows.keys()) if (!ids.has(id)) this.rows.deleteAndDispose(id);
		const elements = field.rows.map(row => {
			const shape = JSON.stringify(row.cells.map(cell => cell.kind === 'actions' ? [cell.kind, cell.actions.map(action => action.label)] : cell.kind));
			let retained = this.rows.get(row.id);
			if (retained?.shape !== shape) {
				retained = this.createRow(row, shape);
				this.rows.set(row.id, retained);
			}
			retained.update(row, field.enabled);
			return retained.element;
		});
		reconcileSettingsChildren(this.body, elements);
	}

	private createRow(row: TableRow, shape: string) {
		let current = row;
		const document = this.body.ownerDocument;
		const resources = new DisposableStore();
		const element = h(document, 'tr');
		element.dataset.rowId = row.id;
		resources.add(toDisposable(() => element.remove()));
		const update = row.cells.map((cell, index) => {
			const td = h(document, 'td');
			element.append(td);
			switch (cell.kind) {
				case 'text': {
					const title = h(document, 'span');
					const detail = h(document, 'small');
					td.append(title, detail);
					return (next: ManagementTableCell) => {
						if (next.kind !== 'text') return;
						if (title.textContent !== next.text) title.textContent = next.text;
						if (detail.textContent !== (next.detail ?? '')) detail.textContent = next.detail ?? '';
					};
				}
				case 'status':
					td.className = 'ash-settings-table-status';
					return (next: ManagementTableCell) => {
						if (next.kind !== 'status') return;
						td.classList.toggle('is-success', next.success);
						if (td.textContent !== next.text) td.textContent = next.text;
					};
				case 'actions': {
					const buttons = cell.actions.map((action, actionIndex) => resources.add(new Button(td, {
						...defaultButtonStyles, label: action.label, icon: action.icon, iconOnly: true, presentation: 'quiet',
						onClick: () => {
							const cell = current.cells[index];
							if (cell.kind === 'actions') cell.actions[actionIndex]?.run();
						},
					})));
					return (_next: ManagementTableCell, enabled: boolean) => { for (const button of buttons) button.enabled = enabled; };
				}
				case 'toggle': {
					const toggle = resources.add(new Switch(td, { ...defaultToggleStyles, checked: cell.value, ariaLabel: cell.label }));
					resources.add(toggle.onDidChange(value => {
						const cell = current.cells[index];
						if (cell.kind === 'toggle') cell.setValue(value);
					}));
					return (next: ManagementTableCell, enabled: boolean) => {
						if (next.kind !== 'toggle') return;
						toggle.checked = next.value;
						toggle.enabled = enabled;
					};
				}
			}
		});
		return Object.assign(resources, {
			element, shape,
			update(next: TableRow, enabled: boolean) {
				current = next;
				for (const [index, render] of update.entries()) render(next.cells[index], enabled);
			},
		});
	}
}

class SettingsSectionList extends Disposable {
	private readonly element: HTMLElement;
	private readonly heading: HTMLElement | undefined;
	private readonly rows = this._register(new DisposableMap<string, SettingsSectionListRow>());
	private orderedRows: readonly SettingsSectionListRow[] = [];
	private disabledFocus: Element | null = null;

	constructor(private readonly container: HTMLElement, private readonly restoreFocus: () => void, private readonly projectRows: boolean, showTitle: boolean, private readonly generalRows: boolean, private readonly contextMenu: IContextMenuService) {
		super();
		this.element = h(container.ownerDocument, 'ul', { className: 'ash-settings-section-list', attributes: { role: 'list' } });
		if (generalRows) this.element.classList.add('ash-settings-item-list');
		if (!projectRows) {
			if (showTitle) {
				this.heading = h(container.ownerDocument, 'h5', { className: 'ash-settings-section-list-title' });
				container.append(this.heading);
			}
			container.append(this.element);
		}
	}

	getRows(): readonly SettingsSectionListRow[] { return this.orderedRows; }

	update(label: string, rows: readonly ManagementFormListRow[], actionsEnabled: boolean, searchRows?: readonly ManagementFormListRow[]): void {
		this.element.setAttribute('aria-label', label);
		if (this.heading) {
			if (this.heading.textContent !== label) this.heading.textContent = label;
			this.heading.hidden = rows.length === 0;
			this.element.hidden = rows.length === 0;
		}
		const document = this.container.ownerDocument;
		const active = document.activeElement;
		const focusedRow = this.orderedRows.find(row => row.element.contains(active) || row.element.contains(this.disabledFocus));
		if (!actionsEnabled && focusedRow && active !== document.body) this.disabledFocus = active;
		// The full searchable list owns the lifetime of projected rows, even
		// while a local filter temporarily excludes them from the tree.
		const keys = new Set<string>();
		if (searchRows) {
			for (const row of searchRows) if (row.nodeId) keys.add(row.nodeId);
		}
		this.orderedRows = rows.map((data, index) => {
			const id = data.nodeId ?? data.id ?? String(index);
			keys.add(id);
			let row = this.rows.get(id);
			if (!row || !!row.data.open !== !!data.open) {
				row = new SettingsSectionListRow(document, data, this.projectRows, this.generalRows, this.contextMenu);
				this.rows.set(id, row);
			}
			row.update(data, actionsEnabled);
			return row;
		});
		for (const id of this.rows.keys()) if (!keys.has(id)) this.rows.deleteAndDispose(id);
		if (!this.projectRows) reconcileSettingsChildren(this.element, this.orderedRows.map(row => row.element));
		if (document.activeElement === document.body && focusedRow) {
			if (focusedRow.isDisposed) this.restoreFocus();
			else if (actionsEnabled) {
				const focused = this.disabledFocus ?? active;
				if (isHTMLElement(focused) && focused.isConnected) focused.focus();
				else if (!focusedRow.focusAction()) this.restoreFocus();
			}
		}
		if (actionsEnabled) this.disabledFocus = null;
	}
}

class SettingsSectionListRow extends Disposable {
	readonly element: HTMLElement;
	private readonly openButton: Button | undefined;
	private readonly title: HTMLElement;
	private readonly description: HTMLElement;
	private readonly controls = this._register(new DisposableStore());
	private readonly actions: HTMLElement;
	private buttons: Button[] = [];
	private readonly labels = this._register(new DisposableStore());

	private toolbar: WorkbenchToolBar | undefined;
	private more: DropdownMenuActionViewItem | undefined;
	private enabled: boolean | undefined;

	constructor(document: Document, public data: ManagementFormListRow, projected: boolean, general: boolean, private readonly contextMenu: IContextMenuService) {
		super();
		const { element, copy } = createSettingRow(document, { presentation: general ? 'general' : 'field', listItem: !projected });
		this.element = element;
		this.title = h(document, 'span');
		this.description = h(document, 'span', { className: general ? 'ash-configuration-setting-description' : 'ash-settings-field-description' });
		if (general) {
			element.classList.add('ash-settings-list-row');
			setSettingRowTitle(element, this.title);
		}
		if (data.open) {
			this.openButton = this._register(new Button(copy, {
				...defaultButtonStyles, presentation: 'quiet', label: '',
				onClick: () => { void this.data.open?.run(); },
			}));
			this.openButton.element.classList.add('ash-settings-list-open');
		}
		(this.openButton?.element ?? copy).append(this.title, this.description);
		this.actions = h(document, 'div', { className: 'ash-settings-section-actions' });
		this.element.append(this.actions);
		this._register(toDisposable(() => this.element.remove()));
	}

	private createToolbar(): WorkbenchToolBar {
		const toolbar = this.controls.add(new WorkbenchToolBar(this.actions, this.contextMenu, {
			actionViewItemProvider: (action, options) => {
				if (action.class) return new ButtonActionViewItem(action, { ...options, buttonClassName: action.class });
				if (action.id !== 'settings.row.more') return undefined;
				return this.more = new DropdownMenuActionViewItem(action, () => this.data.toolbar?.menu ?? [],
					this.contextMenu, options, () => ({ anchorAlignment: AnchorAlignment.Right }));
			},
		}));
		toolbar.element.setAttribute('aria-keyshortcuts', 'Shift+F10');
		this.controls.add(addDisposableListener(this.element, 'contextmenu', (event: MouseEvent) => {
			const menu = this.data.toolbar?.menu;
			if (event.defaultPrevented || !this.enabled || !menu) return;
			stopEvent(event);
			if (!event.clientX && !event.clientY) return this.more?.show(true);
			const anchor = { x: event.clientX, y: event.clientY, targetWindow: getWindow(this.element) };
			this.contextMenu.showContextMenu({ getAnchor: () => anchor, getActions: () => menu });
		}));
		this.controls.add(addDisposableListener(this.element, 'keydown', (event: KeyboardEvent) => {
			if (!this.enabled || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
			if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
			stopEvent(event);
			if (!event.repeat) this.more?.show(true);
		}));
		return toolbar;
	}

	focusAction(): boolean {
		if (this.openButton?.enabled) {
			this.openButton.focus();
			return true;
		}
		if (this.toolbar && this.enabled) {
			this.toolbar.focus(0);
			return true;
		}
		const button = this.buttons.find(button => button.enabled);
		button?.focus();
		return !!button;
	}

	update(data: ManagementFormListRow, enabled: boolean): void {
		if (this.data === data && this.enabled === enabled) return;
		const rebuild = this.buttons.length !== data.actions.length || !!this.toolbar !== !!data.toolbar;
		const toolbarChanged = rebuild || this.data.toolbar !== data.toolbar || this.enabled !== enabled;
		this.data = data;
		this.enabled = enabled;
		if (this.openButton && data.open) {
			this.openButton.enabled = enabled;
			this.openButton.element.setAttribute('aria-label', data.open.ariaLabel);
		}
		if (this.title.textContent !== data.label) this.title.textContent = data.label;
		if (this.description.textContent !== (data.description ?? '')) this.description.textContent = data.description ?? '';
		this.description.hidden = !data.description;
		if (rebuild) {
			this.controls.clear();
			this.actions.replaceChildren();
			this.buttons = data.actions.map((action, index) => this.controls.add(new Button(this.actions, {
				...defaultButtonStyles, label: action.label, ariaLabel: action.ariaLabel, presentation: action.tone ?? 'secondary',
				onClick: () => { void this.data.actions[index]?.run(); },
			})));
			this.more = undefined;
			this.toolbar = data.toolbar ? this.createToolbar() : undefined;
		}
		if (this.toolbar && data.toolbar && toolbarChanged) {
			const { primary, moreLabel } = data.toolbar;
			this.toolbar.setAriaLabel(data.label);
			this.toolbar.setActions([
				...(enabled ? primary : primary.map(action => ({ ...action, enabled: false }))),
				{ id: 'settings.row.more', label: moreLabel, tooltip: moreLabel, icon: getWindowIcon(this.element.ownerDocument, Lxicon.ellipsis, Lxicon.ellipsisLarge), enabled, run: () => this.more?.show() },
			]);
		}
		this.labels.clear();
		this.element.classList.toggle('ash-settings-shortcut-row', !!data.shortcut);
		if (data.shortcut) {
			const { bindings, modifiedLabel, unassignedLabel } = data.shortcut;
			const keys = h(this.element.ownerDocument, 'div', { className: 'ash-settings-shortcut-keys' });
			this.actions.before(keys);
			this.labels.add(toDisposable(() => keys.remove()));
			if (modifiedLabel && !data.toolbar) {
				const marker = h(this.element.ownerDocument, 'span', {
					className: 'ash-settings-shortcut-modified', attributes: { role: 'img', 'aria-label': modifiedLabel },
				});
				this.title.after(marker);
				this.labels.add(toDisposable(() => marker.remove()));
			}
			if (unassignedLabel) keys.textContent = unassignedLabel;
			for (const keybinding of bindings) {
				const label = this.labels.add(new KeybindingLabel(keys, { keybinding, presentation: 'keycap', useArrowSymbols: true }));
				label.element.setAttribute('role', 'img');
			}
		}
		for (const [index, { label, ariaLabel, tone }] of data.actions.entries()) {
			const button = this.buttons[index];
			if (button.label !== label) button.label = label;
			button.element.setAttribute('aria-label', ariaLabel);
			button.presentation = tone ?? 'secondary';
			button.enabled = enabled;
		}
	}
}

function settingsMenuActions(options: readonly ManagementMenuOption[], value: string, select: (value: string) => void): IAction[] {
	return options.map(option => {
		if ('separator' in option) return new Separator();
		if ('options' in option) {
			const children = settingsMenuActions(option.options, option.selectedValue ?? value, select);
			return Object.assign(new SubmenuAction(`settings.menu.submenu.${option.id}`, option.label, children), { labelDescription: option.labelDescription });
		}
		return { id: `settings.menu.option.${option.value}`, label: option.label, labelDescription: option.labelDescription, tooltip: '', enabled: true, checked: option.value === value, run: () => select(option.value) };
	});
}
