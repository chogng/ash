import { h, type IDimension } from '../../../../base/browser/dom.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { IdGenerator } from '../../../../base/common/idGenerator.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { createCatalogPage } from '../../../browser/parts/catalogPage.js';
import { librarySectionRegistry, type ILibrarySectionContribution, type ILibrarySectionHost, type ILibrarySectionWidget, type LibraryLayout } from './library.js';
import './media/library.css';

const editors = new WeakMap<Element, LibraryEditor>();
const panelIds = new IdGenerator('ash-library-panel-');

interface MountedSection {
	readonly host: ILibrarySectionHost;
	readonly widget: ILibrarySectionWidget;
}

/** One retained editor owns navigation and the slots for each contributed section. */
export class LibraryEditor extends EditorPane {
	public readonly showEditorTab = false;
	public static readonly ID = 'sessions.editor.artifactsHome';
	public readonly id = LibraryEditor.ID;
	public domNode!: HTMLElement;
	private readonly mounted = new Map<string, MountedSection>();
	private active?: MountedSection;
	private selectSection?: (id: string) => void;

	constructor(
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IAccessibleViewService private readonly accessibleViews: IAccessibleViewService,
	) {
		super(LibraryEditor.ID, themeService, storageService);
	}

	public override create(parent: HTMLElement): void {
		super.create(parent);
		const { ownerDocument: doc } = parent;
		const title = localize('sessions.library.title', 'Your library');
		const scope = this.domNode = h(doc, 'section', { className: 'ash-library', attributes: { role: 'region', tabindex: '-1', 'aria-label': title } });
		parent.append(scope);
		editors.set(scope, this);
		this._register(this.contextKeys.createScoped(scope)).createKey('sessionsLibraryFocused', true);
		const hint = this.accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.Library);
		if (hint) scope.setAttribute('aria-description', hint);

		const { column, header, toolbar, scroll } = createCatalogPage(scope, title);
		this._register(scroll).element.classList.add('ash-library-home');
		const panelId = panelIds.nextId();
		const layout = observableValue<LibraryLayout>(this, 'grid');
		const createItems = (fixedLayout?: LibraryLayout) => {
			const items = h(doc, 'div', { className: 'ash-library-items' });
			if (fixedLayout) {
				items.classList.toggle('list-view', fixedLayout === 'list');
			} else {
				this._register(autorun(reader => items.classList.toggle('list-view', layout.read(reader) === 'list')));
			}
			return items;
		};
		const panel = h(doc, 'div', { className: 'ash-library-panel', attributes: { id: panelId, role: 'tabpanel' } });
		column.append(panel);
		const searches = h(doc, 'div', { className: 'ash-library-search' });
		header.insertBefore(searches, toolbar);
		const tabs = librarySectionRegistry.all.filter(section => section.isAvailable?.(this.instantiation) ?? true).map(section => ({
			id: section.id, label: section.title, value: section, tabId: panelId + '-' + section.id, panelId,
		}));
		const navigation = this._register(new TabList<ILibrarySectionContribution>(toolbar, {
			ariaLabel: title, presentation: 'underline', onActivate: section => select(section),
		}));
		navigation.element.classList.add('ash-catalog-tabs');
		const actions = h(doc, 'div', { className: 'ash-library-actions' });
		toolbar.append(actions);

		const shared = new Map<(services: IInstantiationService) => IDisposable, IDisposable>();
		const getShared = <T extends IDisposable>(create: (services: IInstantiationService) => T): T => {
			let resource = shared.get(create);
			if (!resource) {
				resource = this._register(create(this.instantiation));
				shared.set(create, resource);
			}
			return resource as T;
		};
		const select = (contribution: ILibrarySectionContribution) => {
			let next = this.mounted.get(contribution.id);
			if (!next) {
				const host = { getShared, createItems, scope, layout, viewport: scroll.scrollableElement, panelId, search: h(doc, 'div'), actions: h(doc, 'div'), content: h(doc, 'div') };
				searches.append(host.search);
				actions.append(host.actions);
				panel.append(host.content);
				next = { host, widget: this._register(contribution.create(this.instantiation, host)) };
				this.mounted.set(contribution.id, next);
			}
			if (next === this.active) return;
			if (this.active) {
				const { widget, host } = this.active;
				widget.setVisible(false);
				host.search.hidden = host.actions.hidden = host.content.hidden = true;
			}
			this.active = next;
			navigation.setTabs(tabs, contribution.id);
			panel.setAttribute('aria-labelledby', panelId + '-' + contribution.id);
			next.host.search.hidden = next.host.actions.hidden = next.host.content.hidden = false;
			next.widget.setVisible(this.isVisible());
		};
		this.selectSection = id => {
			const tab = tabs.find(t => t.id === id);
			if (tab) select(tab.value);
		};
		const initial = tabs.find(tab => tab.value.isDefault) ?? tabs[0];
		if (initial) select(initial.value);
	}

	public openSection(id: string): ILibrarySectionWidget | undefined {
		this.selectSection?.(id);
		return this.getSection(id);
	}

	public getSection(id: string): ILibrarySectionWidget | undefined { return this.mounted.get(id)?.widget; }

	public static getFocused(element: HTMLElement): LibraryEditor | undefined {
		const root = element.closest('.ash-library');
		return root ? editors.get(root) : undefined;
	}

	public override async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> { signal.throwIfAborted(); }
	public override clearInput(): void { }

	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.active?.widget.setVisible(visible);
		if (!visible) {
			for (const { widget } of this.mounted.values()) widget.onDidLeave?.();
		}
	}

	public override layout(dimension: IDimension): void {
		this.domNode.classList.toggle('narrow', dimension.width < 600);
		this.domNode.classList.toggle('compact', dimension.width < 420);
	}

	public override focus(): void {
		if (this.active?.widget.focus) this.active.widget.focus();
		else this.domNode.focus();
	}

	public getAccessibilityHelp(): string {
		return [localize('sessions.library.title', 'Your library'), localize('sessions.library.help', 'Use Left and Right to move between tabs. Press Enter or Space to open a tab.'), this.active?.widget.getAccessibilityHelp()].join('\n');
	}

	public getAccessibleContent(): string { return this.active?.widget.getAccessibleContent() ?? ''; }

	protected override disposeCore(): void {
		editors.delete(this.domNode);
		super.disposeCore();
		this.domNode?.remove();
	}
}
