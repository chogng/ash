import { h, type IDimension } from '../../../../base/browser/dom.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { IdGenerator } from '../../../../base/common/idGenerator.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { createCatalogPage } from '../../../browser/parts/catalogPage.js';
import { getLibraryPages, type ILibraryPage, type LibraryLayout, type LibraryPageDescriptor, type LibraryPageHost } from './library.js';
import './media/library.css';

const editors = new WeakMap<Element, LibraryEditor>();
const panelIds = new IdGenerator('ash-library-panel-');

interface MountedPage {
	readonly host: LibraryPageHost;
	readonly page: ILibraryPage;
}

/** One retained editor owns navigation and the slots for each contributed page. */
export class LibraryEditor extends EditorPane {
	public static readonly ID = 'sessions.editor.artifactsHome';
	public readonly id = LibraryEditor.ID;
	public domNode!: HTMLElement;
	private readonly mounted = new Map<string, MountedPage>();
	private active?: MountedPage;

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
		const panel = h(doc, 'div', { className: 'ash-library-panel', attributes: { id: panelId, role: 'tabpanel' } });
		column.append(panel);
		const searches = h(doc, 'div', { className: 'ash-library-search' });
		header.insertBefore(searches, toolbar);
		const tabs = getLibraryPages().map(page => ({
			id: page.id, label: page.title, value: page, tabId: panelId + '-' + page.id, panelId,
		}));
		const navigation = this._register(new TabList<LibraryPageDescriptor>(toolbar, {
			ariaLabel: title, presentation: 'underline', onActivate: page => select(page),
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
		const select = (descriptor: LibraryPageDescriptor) => {
			let next = this.mounted.get(descriptor.id);
			if (!next) {
				const host = { getShared, scope, layout, viewport: scroll.scrollableElement, panelId, search: h(doc, 'div'), actions: h(doc, 'div'), content: h(doc, 'div') };
				searches.append(host.search);
				actions.append(host.actions);
				panel.append(host.content);
				next = { host, page: this._register(descriptor.mount(this.instantiation, host)) };
				this.mounted.set(descriptor.id, next);
			}
			if (next === this.active) return;
			if (this.active) {
				const { page, host } = this.active;
				page.setVisible(false);
				host.search.hidden = host.actions.hidden = host.content.hidden = true;
			}
			this.active = next;
			navigation.setTabs(tabs, descriptor.id);
			panel.setAttribute('aria-labelledby', panelId + '-' + descriptor.id);
			next.host.search.hidden = next.host.actions.hidden = next.host.content.hidden = false;
			next.page.setVisible(this.isVisible());
		};
		const initial = tabs.find(tab => tab.value.isDefault) ?? tabs[0];
		if (initial) select(initial.value);
	}

	public getPage(id: string): ILibraryPage | undefined { return this.mounted.get(id)?.page; }

	public static getFocused(element: HTMLElement): LibraryEditor | undefined {
		const root = element.closest('.ash-library');
		return root ? editors.get(root) : undefined;
	}

	public override async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> { signal.throwIfAborted(); }
	public override clearInput(): void { }

	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.active?.page.setVisible(visible);
		if (!visible) {
			for (const { page } of this.mounted.values()) page.onDidLeave?.();
		}
	}

	public override layout(dimension: IDimension): void {
		this.domNode.classList.toggle('narrow', dimension.width < 600);
		this.domNode.classList.toggle('compact', dimension.width < 420);
	}

	public override focus(): void {
		if (this.active?.page.focus) this.active.page.focus();
		else this.domNode.focus();
	}

	public getAccessibilityHelp(): string {
		return [localize('sessions.library.title', 'Your library'), localize('sessions.library.help', 'Use Left and Right to move between tabs. Press Enter or Space to open a tab.'), this.active?.page.getAccessibilityHelp()].join('\n');
	}

	public getAccessibleContent(): string { return this.active?.page.getAccessibleContent() ?? ''; }

	protected override disposeCore(): void {
		editors.delete(this.domNode);
		super.disposeCore();
		this.domNode?.remove();
	}
}
