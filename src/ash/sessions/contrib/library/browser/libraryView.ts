import { h } from '../../../../base/browser/dom.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { IdGenerator } from '../../../../base/common/idGenerator.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, constObservable, observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { AbstractCustomView, type ICustomViewElements, ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { libraryViewId } from '../common/library.js';
import { librarySectionRegistry, type ILibrarySectionContribution, type ILibrarySectionHost, type ILibrarySectionWidget, type LibraryLayout } from './library.js';
import './media/library.css';

const views = new WeakMap<Element, LibraryView>();
const panelIds = new IdGenerator('ash-library-panel-');

interface MountedSection {
	readonly host: ILibrarySectionHost;
	readonly widget: ILibrarySectionWidget;
}

/** Owns section selection and lazily mounts each section's controls and content. */
export class LibraryView extends AbstractCustomView {
	readonly title = constObservable(localize('sessions.library.title', 'Your library'));
	private visible = true;
	public domNode!: HTMLElement;
	private readonly mounted = new Map<string, MountedSection>();
	private active?: MountedSection;

	constructor(
		private readonly state: { section?: string; layout?: LibraryLayout; sections?: Map<string, object>; },
		@ICustomViewService private readonly customViews: ICustomViewService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IAccessibleViewService private readonly accessibleViews: IAccessibleViewService,
	) {
		super();
	}

	render(column: HTMLElement, { root, toolbar, scroll, viewport }: ICustomViewElements): void {
		const doc = column.ownerDocument;
		const title = this.title.get();
		const scope = this.domNode = root;
		scope.classList.add('ash-library');
		scope.tabIndex = -1;
		views.set(scope, this);
		this._register(this.contextKeys.createScoped(scope)).createKey('sessionsLibraryFocused', true);
		const hint = this.accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.Library);
		if (hint) scope.setAttribute('aria-description', hint);

		scroll.classList.add('ash-library-home');
		const panelId = panelIds.nextId();
		const layout = observableValue<LibraryLayout>(this, this.state.layout ?? 'grid');
		this._register(autorun(reader => { this.state.layout = layout.read(reader); }));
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
		const tabs = librarySectionRegistry.all.filter(section => section.isAvailable?.(this.instantiation) ?? true).map(section => ({
			id: section.id, label: section.title, value: section, tabId: panelId + '-' + section.id, panelId,
		}));
		const navigation = this._register(new TabList<ILibrarySectionContribution>(toolbar, {
			ariaLabel: title, presentation: 'underline', onActivate: section => select(section),
		}));
		navigation.element.classList.add('ash-catalog-tabs');
		const actions = h(doc, 'div', { className: 'ash-library-actions' });
		toolbar.before(searches);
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
		const states = this.state.sections ??= new Map<string, object>();
		const select = (contribution: ILibrarySectionContribution) => {
			let next = this.mounted.get(contribution.id);
			if (!next) {
				const getViewState = <T extends object>(initial: T): T => {
					const saved = states.get(contribution.id);
					if (saved) return saved as T;
					states.set(contribution.id, initial);
					return initial;
				};
				const host = { getViewState, getShared, createItems, scope, layout, viewport, panelId, search: h(doc, 'div'), actions: h(doc, 'div'), content: h(doc, 'div') };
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
			this.state.section = contribution.id;
			navigation.setTabs(tabs, contribution.id);
			panel.setAttribute('aria-labelledby', panelId + '-' + contribution.id);
			next.host.search.hidden = next.host.actions.hidden = next.host.content.hidden = false;
			next.widget.setVisible(this.visible);
		};
		this._register(autorun(reader => {
			const opening = this.customViews.activeCustomViewOpen.read(reader);
			const target = opening?.descriptor.id === libraryViewId ? opening.state : undefined;
			if (target) {
				const split = target.indexOf(':');
				const tab = split > 0 && tabs.find(tab => tab.id === target.slice(0, split));
				if (tab) {
					select(tab.value);
					this.active?.widget.openTarget?.(target.slice(split + 1));
				}
			}
			if (!this.active) {
				const initial = tabs.find(tab => tab.id === this.state.section) ?? tabs.find(tab => tab.value.isDefault) ?? tabs[0];
				if (initial) select(initial.value);
			}
		}));
	}

	public static getFocused(element: HTMLElement): LibraryView | undefined {
		const root = element.closest('.ash-library');
		return root ? views.get(root) : undefined;
	}

	public setVisible(visible: boolean): void {
		this.visible = visible;
		this.active?.widget.setVisible(visible);
	}

	layout(width: number, _height: number): void {
		this.domNode.classList.toggle('narrow', width < 600);
		this.domNode.classList.toggle('compact', width < 420);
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
		this.setVisible(false);
		views.delete(this.domNode);
		super.disposeCore();
	}
}
