import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { DisposableMap, Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { ISetting } from '../../../services/preferences/common/preferences.js';
import { createSettingWidget, type SettingWidget, type SettingWidgetOptions } from './settingsWidgets.js';

import type { Event } from '../../../../base/common/event.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { SettingsSearchQuery } from './settingsSearch.js';
import { SettingsTree, type SettingsTreeOptions } from './settingsTree.js';
import type { SettingsSectionReference, SettingsTreeItem, SettingsTreeNode } from './settingsTreeModels.js';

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

	public createTree(container: HTMLElement, options: Omit<SettingsTreeOptions<ISetting | SettingsSectionReference>, 'renderGroupHeader' | 'renderItem' | 'updateItem' | 'disposeItem'>): SettingsTree<ISetting | SettingsSectionReference> {
		return new SettingsTree(container, {
			...options,
			renderGroupHeader: header => this.render(header),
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
		const widget = createSettingWidget(this.container, setting, this.options, this.instantiationService);
		this.widgets.set(setting.id, widget);
		return widget.domNode;
	}

	private update(setting: ISetting | SettingsSectionReference): void {
		if ('rendererId' in setting) return;
		this.widgets.get(setting.id)?.update(setting);
	}

	public focusSetting(id: string): void {
		const widget = this.widgets.get(id);
		widget?.domNode.scrollIntoView({ block: 'nearest' });
		widget?.focus();
	}
}

/**
 * Owns retained section controls within Preferences. Search and navigation carry
 * only data references; domain services never implement this renderer contract.
 */
export abstract class SettingsPageRenderer<T extends ISetting | SettingsSectionReference = ISetting | SettingsSectionReference> extends Disposable {
	public readonly rendererId = generateUuid();
	public abstract readonly categoryId: string;
	public get settingIds(): readonly string[] | undefined { return undefined; }
	public abstract readonly onDidChange: Event<void>;
	/** Requests that the host reveal this category without its global search filter. */
	public readonly onDidRequestReveal?: Event<void>;
	public readonly sectionSearch?: { readonly search: (query: string) => void; readonly focus: () => void; };
	private readonly elements = new Map<string, HTMLElement>();

	public getNodes(query = new SettingsSearchQuery('')): readonly SettingsTreeNode<T>[] {
		this.elements.clear();
		return this.buildNodes(query);
	}

	protected abstract buildNodes(query: SettingsSearchQuery): readonly SettingsTreeNode<T>[];
	public abstract setVisible(visible: boolean): void;

	protected retainElement(itemId: string, element: HTMLElement): SettingsSectionReference {
		this.elements.set(itemId, element);
		return { rendererId: this.rendererId, itemId, hidden: !!element.hidden };
	}

	protected retainSection(item: Omit<SettingsTreeItem<SettingsSectionReference>, 'kind' | 'layout' | 'value'>, element: HTMLElement): SettingsTreeNode<SettingsSectionReference> {
		return { element: { ...item, kind: 'item', layout: 'section', value: this.retainElement(item.id, element) } };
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
