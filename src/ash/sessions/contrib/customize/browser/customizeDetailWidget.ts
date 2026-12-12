import { alert, status as announceStatus } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import {
	AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService,
} from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ExtensionUiTarget } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { extensionUiTargetsLabel } from '../../../../platform/extensionManagement/common/extensionNls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IMarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { defaultButtonStyles, defaultToggleStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { appendResourceIcon } from '../../../../workbench/contrib/extensions/browser/customizationListWidget.js';
import { setRegistryIcon } from '../../../../workbench/contrib/extensions/browser/registryIcon.js';
import {
	customizeDetailRegistry, type ExtensionDetailAction, type ExtensionDetailContext, type ExtensionDetailDocument,
	type ExtensionDetailEnablement, type ExtensionDetailFacts, type ExtensionDetailIcon, type ExtensionDetailInput,
	type ExtensionDetailResource, type ExtensionDetails, type ExtensionDetailSection, type ExtensionDetailTab,
} from './customizeDetails.js';
import './customizeDetailWidget.css';

const overviewTab = 'overview';

interface CustomizeDetailNavigation {
	readonly sessionId: string | undefined;
	readonly fallbackIcon?: Icon;
	open(input: ExtensionDetailInput): Promise<void>;
	openInstalledVersions(query: string): void;
}

interface RenderedTab {
	readonly definition: ExtensionDetailTab;
	readonly panel: HTMLElement;
	visible: boolean;
	mounted?: IDisposable & { refresh?(): Promise<boolean>; };
	documentRequested?: boolean;
}

/** Renders the Customize detail contract. Providers own resource state and operations. */
export class CustomizeDetailWidget extends Disposable {
	private readonly document: Document;
	private readonly root: HTMLElement;
	private readonly scrollable: ScrollableElement;
	private readonly title: HTMLElement;
	private readonly description: HTMLElement;
	private readonly icon: HTMLElement;
	private readonly iconGlyph: HTMLElement;
	private readonly iconImage: HTMLImageElement;
	private readonly actions: HTMLElement;
	private readonly switchControl: Switch;
	private readonly status: HTMLElement;
	private readonly tabs: TabList<string>;
	private readonly content: HTMLElement;
	private readonly overview: HTMLElement;
	private readonly overviewText: HTMLElement;
	private readonly overviewSlot: HTMLElement;
	private readonly info: HTMLElement;
	private readonly facts: HTMLElement;
	private readonly links: HTMLElement;
	private readonly tabPrefix = generateUuid();
	private readonly renderedTabs = new Map<string, RenderedTab>();
	private readonly inputResources = this._register(new DisposableStore());
	private readonly actionResources = this._register(new DisposableStore());
	private readonly tabResources = this._register(new DisposableStore());
	private readonly linkResources = this._register(new DisposableStore());
	private readonly overviewWidget = this._register(new MutableDisposable());
	private readonly replacementInput = this._register(new MutableDisposable<ExtensionDetailInput>());
	private details: ExtensionDetails | undefined;
	private selectedTab = overviewTab;
	private input: ExtensionDetailInput | undefined;
	private navigationSignal: AbortSignal | undefined;
	private generation = 0;
	private working = false;
	private visible = true;
	private refreshWhenVisible: (() => void) | undefined;

	constructor(
		container: HTMLElement,
		private readonly navigation: CustomizeDetailNavigation,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IMarkdownRendererService private readonly markdownRenderer: IMarkdownRendererService,
		@IOpenerService private readonly opener: IOpenerService,
		@IAccessibleViewService private readonly accessible: IAccessibleViewService,
		@IContextKeyService contexts: IContextKeyService,
	) {
		super();
		const document = this.document = container.ownerDocument;
		this.scrollable = this._register(new ScrollableElement(container, { direction: 'vertical', tabIndex: -1 }));
		this.scrollable.element.classList.add('ash-customize-resource-scrollable');
		this._register(toDisposable(() => this.scrollable.element.remove()));
		this.root = h(document, 'section', { className: 'ash-customize-resource-details' });
		this.scrollable.setContent(this.root);

		const header = h(document, 'header', { className: 'extension-detail-header' });
		this.icon = h(document, 'div', { className: 'extension-detail-icon', attributes: { 'aria-hidden': 'true' } });
		this.iconGlyph = h(document, 'span');
		this.iconImage = h(document, 'img', { attributes: { alt: '' } });
		this.iconImage.hidden = true;
		this.icon.append(this.iconGlyph, this.iconImage);
		this._register(addDisposableListener(this.iconImage, 'load', () => { this.iconImage.hidden = false; this.iconGlyph.hidden = true; }));
		this._register(addDisposableListener(this.iconImage, 'error', () => { this.iconImage.hidden = true; this.iconGlyph.hidden = false; }));
		const heading = h(document, 'div', { className: 'extension-detail-heading' });
		const identityRow = h(document, 'div', { className: 'extension-detail-identity-row' });
		const identity = h(document, 'div', { className: 'extension-detail-identity' });
		this.title = h(document, 'h1', { attributes: { tabindex: '-1' } });
		this.description = h(document, 'p', { className: 'extension-summary' });
		identity.append(this.title, this.description);
		this.actions = h(document, 'div', { className: 'extension-actions' });
		identityRow.append(identity, this.actions);
		this.switchControl = this._register(new Switch(identityRow, defaultToggleStyles));
		this.switchControl.element.classList.add('extension-detail-enablement');
		this.switchControl.element.hidden = true;
		this.status = h(document, 'p', { className: 'extension-detail-status', attributes: { role: 'status' } });
		heading.append(identityRow, this.status);
		header.append(this.icon, heading);
		const tabHost = h(document, 'div', { className: 'extension-detail-tabs' });
		this.tabs = this._register(new TabList(tabHost, {
			ariaLabel: localize('customize.detailTabs', 'Resource details'),
			presentation: 'underline', onActivate: tab => this.selectTab(tab),
		}));
		const body = h(document, 'div', { className: 'extension-detail-body' });
		this.content = h(document, 'div', { className: 'extension-detail-content' });
		this.overview = this.createPanel(overviewTab);
		this.overviewText = h(document, 'p');
		this.overviewSlot = h(document, 'div');
		this.overview.append(this.overviewText, this.overviewSlot);
		this.content.append(this.overview);
		this.info = h(document, 'aside', {
			className: 'extension-detail-info', attributes: {
				'aria-label': localize({ bundle: 'ash.extensions', key: 'detailInformation' }, 'Additional information'),
			}
		});
		this.facts = h(document, 'div');
		this.links = h(document, 'div', { className: 'extension-detail-links' });
		this.info.append(this.facts, this.links);
		body.append(this.content, this.info);
		this.root.append(header, tabHost, body);
		this._register(observeElementSize(container, size => {
			this.root.classList.toggle('compact', size.width < 720);
			this.scrollable.layout();
		}));
		this._register(contexts.createScoped(this.root)).createKey('sessionsCustomizeDetailFocused', true);
		this.registerAccessibility();
	}

	public setVisible(visible: boolean): void {
		this.visible = visible;
		if (visible) {
			const refresh = this.refreshWhenVisible;
			this.refreshWhenVisible = undefined;
			refresh?.();
			this.scrollable.layout();
		}
	}

	public async setInput(input: ExtensionDetailInput, signal: AbortSignal): Promise<void> {
		await this.load(input, signal);
	}

	private async load(input: ExtensionDetailInput, signal: AbortSignal): Promise<void> {
		if (signal.aborted || this.isDisposed) { return; }
		if (!this.input?.matches(input)) {
			this.selectedTab = overviewTab;
			this.scrollable.scrollTo(0, 0);
		}
		this.input = input;
		this.navigationSignal = signal;
		const generation = ++this.generation;
		this.inputResources.clear();
		this.refreshWhenVisible = undefined;
		this.details = undefined;
		const load = new AbortController();
		this.inputResources.add(toDisposable(() => load.abort()));
		const loadSignal = AbortSignal.any([signal, load.signal]);
		const isCurrent = () => !this.isDisposed && !loadSignal.aborted && this.generation === generation;
		const provider = customizeDetailRegistry.create(input, this.instantiation);
		const preview = provider.preview();
		this.update({
			status: localize('customize.loading', 'Loading resources…'), ...preview,
			sections: [], categories: [], resources: [], tabs: [], actions: [], overviewWidget: undefined, enablement: undefined
		}, loadSignal);
		const context: ExtensionDetailContext = {
			document: this.document, sessionId: this.navigation.sessionId, signal: loadSignal,
			isCurrent,
			update: details => { if (isCurrent()) { this.update(details, loadSignal); } },
			own: resource => { if (isCurrent()) { this.inputResources.add(resource); } else { resource.dispose(); } },
			refresh: async next => {
				if (!isCurrent()) { next?.dispose(); return; }
				if (next) { this.replacementInput.value = next; }
				await this.load(next ?? input, signal);
			},
			refreshAfter: operation => this.refreshAfter(isCurrent, operation),
			open: next => {
				if (isCurrent()) { return this.navigation.open(next); }
				next.dispose();
				return Promise.resolve();
			},
			openInstalledVersions: async query => { if (isCurrent()) { this.navigation.openInstalledVersions(query); } },
			showStatus: message => {
				if (!isCurrent()) { return; }
				this.status.textContent = message;
				announceStatus(message);
			},
			dismiss: message => {
				if (!isCurrent()) { return; }
				this.generation++;
				this.inputResources.clear();
				this.update({ actions: [], enablement: undefined, status: message }, loadSignal);
			},
		};
		const refresh = () => {
			if (this.working || !isCurrent()) { return; }
			if (!this.visible) {
				this.refreshWhenVisible = refresh;
				return;
			}
			void this.handleProviderChange(isCurrent).catch(error => {
				if (!this.isDisposed && this.input === input) { this.status.textContent = errorMessage(error); }
			});
		};
		let resolving = true;
		let changed = false;
		this.inputResources.add(provider.onDidChange(() => {
			if (resolving) { changed = true; }
			else { refresh(); }
		}));
		await provider.resolve(context);
		resolving = false;
		if (!isCurrent()) { return; }
		if (this.selectedTab !== overviewTab && !this.renderedTabs.has(this.selectedTab)) {
			this.selectedTab = overviewTab;
			this.renderTabs();
		}
		if (changed) { refresh(); }
	}

	private async handleProviderChange(isCurrent: () => boolean): Promise<void> {
		if (await this.renderedTabs.get(this.selectedTab)?.mounted?.refresh?.()) { return; }
		if (!this.working && isCurrent() && this.input && this.navigationSignal) {
			await this.load(this.input, this.navigationSignal);
		}
	}

	private update(patch: Partial<ExtensionDetails>, signal: AbortSignal): void {
		const previous = this.details;
		const next = this.details = { title: '', ...previous, ...patch };
		if (!previous || next.title !== previous.title) { this.title.textContent = next.title; }
		if (!previous || next.description !== previous.description || next.overview !== previous.overview) {
			this.description.textContent = next.description ?? '';
			const overview = next.overview?.trim();
			this.overviewText.textContent = overview && overview !== next.description?.trim() ? overview : '';
			this.overviewText.hidden = !this.overviewText.textContent;
		}
		if (!previous || next.icon !== previous.icon) { this.renderIcon(next.icon, signal); }
		if (!previous || next.facts !== previous.facts || next.sections !== previous.sections || next.categories !== previous.categories) {
			this.renderInfo(next.facts, next.sections ?? [], next.categories ?? []);
		}
		if (!previous || next.resources !== previous.resources) { this.renderLinks(next.resources ?? []); }
		if (!previous || next.overviewWidget !== previous.overviewWidget) {
			this.overviewWidget.clear();
			this.overviewSlot.replaceChildren();
			if (next.overviewWidget) { this.overviewWidget.value = next.overviewWidget.mount(this.overviewSlot, () => { }); }
		}
		if (!previous || next.tabs !== previous.tabs) { this.setTabs(next.tabs ?? []); }
		this.updateOverviewLayout();
		if (!previous || next.status !== previous.status) { this.status.textContent = next.status ?? ''; }
		if (!previous || next.actions !== previous.actions || next.enablement !== previous.enablement) {
			this.renderActions(next.actions ?? [], next.enablement);
		}
		this.scrollable.layout();
	}

	private renderIcon(icon: ExtensionDetailIcon | undefined, signal: AbortSignal): void {
		this.iconImage.classList.remove('ash-dark-ink-icon');
		this.iconImage.removeAttribute('src');
		this.iconImage.hidden = true;
		this.iconGlyph.hidden = false;
		this.iconGlyph.replaceChildren();
		appendResourceIcon(this.iconGlyph, this.navigation.fallbackIcon ?? icon?.glyph ?? Lxicon.extensions);
		if (icon?.uri) { this.iconImage.src = icon.uri.toString(); }
		if (icon?.loadRegistryIcon) {
			void icon.loadRegistryIcon().then(src => {
				if (src && !signal.aborted && this.details?.icon === icon) { setRegistryIcon(this.iconImage, src); }
			}).catch(() => { /* Use the same glyph as the catalog when an icon cannot be read. */ });
		}
	}

	private createPanel(id: string): HTMLElement {
		const panel = h(this.document, 'section', {
			attributes: {
				id: `${this.tabPrefix}-${id}-panel`, role: 'tabpanel', tabindex: '0', 'aria-labelledby': `${this.tabPrefix}-${id}-tab`,
			}
		});
		return panel;
	}

	private setTabs(tabs: readonly ExtensionDetailTab[]): void {
		this.tabResources.clear();
		for (const tab of this.renderedTabs.values()) { tab.panel.remove(); }
		this.renderedTabs.clear();
		for (const definition of tabs) {
			const panel = this.createPanel(definition.id);
			panel.hidden = true;
			this.content.append(panel);
			const content = definition.content;
			const tab: RenderedTab = { definition, panel, visible: content.kind !== 'widget' || !content.initiallyHidden };
			this.renderedTabs.set(definition.id, tab);
			if (content.kind === 'text') {
				if (content.heading) { panel.append(h(this.document, 'h2', content.heading)); }
				const text = h(this.document, 'div', { className: 'extension-capabilities' });
				text.textContent = content.text;
				panel.append(text);
			} else if (content.kind === 'widget') {
				tab.mounted = this.tabResources.add(content.mount(panel, visible => {
					if (this.renderedTabs.get(definition.id) !== tab || tab.visible === visible) { return; }
					tab.visible = visible;
					if (!visible && this.selectedTab === definition.id) { this.selectedTab = overviewTab; }
					this.renderTabs();
				}));
			}
		}
		this.renderTabs();
	}

	private renderTabs(): void {
		const tabs = [{ id: overviewTab, label: localize({ bundle: 'ash.extensions', key: 'detailOverview' }, 'Overview') }];
		for (const { definition, visible } of this.renderedTabs.values()) {
			if (visible) { tabs.push({ id: definition.id, label: definition.label }); }
		}
		const selected = tabs.some(tab => tab.id === this.selectedTab) ? this.selectedTab : overviewTab;
		const selectedPanel = this.renderedTabs.get(selected);
		this.updateBodyLayout(selectedPanel);
		this.tabs.setTabs(tabs.map(tab => ({
			...tab, value: tab.id, tabId: `${this.tabPrefix}-${tab.id}-tab`, panelId: `${this.tabPrefix}-${tab.id}-panel`,
		})), selected);
		this.overview.hidden = selected !== overviewTab;
		this.updateOverviewLayout();
		for (const [id, tab] of this.renderedTabs) { tab.panel.hidden = id !== selected; }
		if (selectedPanel) { this.loadTabDocument(selectedPanel); }
		this.scrollable.layout();
	}

	private updateOverviewLayout(): void {
		const hasContent = !this.overviewText.hidden || !!this.overviewWidget.value;
		this.root.classList.toggle('facts-only', !this.overview.hidden && !hasContent);
		this.overview.tabIndex = hasContent ? 0 : -1;
	}

	private updateBodyLayout(tab = this.renderedTabs.get(this.selectedTab)): void {
		this.info.hidden = (tab?.visible === true && tab.definition.wide === true) || (!this.facts.childElementCount && this.links.hidden === true);
		this.root.classList.toggle('wide-panel', this.info.hidden);
	}

	private selectTab(id: string): void {
		this.selectedTab = id;
		this.renderTabs();
	}

	private loadTabDocument(tab: RenderedTab): void {
		const content = tab.definition.content;
		if (content.kind !== 'markdown' || tab.documentRequested) { return; }
		tab.documentRequested = true;
		const token = cancelOnDispose(this.tabResources);
		tab.panel.textContent = localize({ bundle: 'ash.extensions', key: 'detailInstructionsLoading' }, 'Loading skill instructions…');
		void content.load(token).then(document => {
			if (!token.isCancellationRequested) { this.renderDocument(tab.panel, document); }
		}).catch(error => {
			if (!token.isCancellationRequested) { tab.panel.textContent = errorMessage(error); }
		});
	}

	private renderDocument(container: HTMLElement, document: ExtensionDetailDocument): void {
		const { source } = document;
		const generation = this.generation;
		const rendered = this.tabResources.add(this.markdownRenderer.render({ value: document.markdown, isTrusted: false, supportHtml: true }, {
			ownerDocument: this.document,
			asyncRenderCallback: () => this.scrollable.layout(),
			sanitizerConfig: { allowedLinkSchemes: { augment: ['ash-extension-resource', ...('prompt' in source ? ['private'] : [])] }, remoteImageIsAllowed: () => false },
			transformUri: href => 'prompt' in source ? source.prompt.body?.resolveFilePath(href)?.toString() ?? href
				: /^[a-z][a-z\d+.-]*:/iu.test(href) ? href : URI.joinPath(source.resource, '..', href).toString(),
			imageResourceLoader: 'api' in source ? async resource => new Blob([new Uint8Array(await source.api.resources.readExtensionResourceBytes(resource))]) : undefined,
			actionHandler: href => {
				void this.opener.open(href, { allowCommands: false, fromUserGesture: true, allowContributedOpeners: true }).catch(error => {
					if (!this.isDisposed && generation === this.generation) { this.status.textContent = errorMessage(error); }
				});
			},
		}));
		container.replaceChildren(rendered.element);
	}

	private renderInfo(facts: ExtensionDetailFacts | undefined, sections: readonly ExtensionDetailSection[], categories: readonly string[]): void {
		const document = this.document;
		this.facts.replaceChildren();
		const identity = h(document, 'dl');
		const row = (list: HTMLElement, label: string, value: string | HTMLElement | undefined) => {
			if (!value) { return; }
			const description = h(document, 'dd');
			description.append(value);
			list.append(h(document, 'dt', label), description);
		};
		if (facts?.developer) {
			const { name, verified } = facts.developer;
			const developer = h(document, 'span', { className: 'extension-info-developer' });
			developer.append(h(document, 'span', name));
			if (verified) {
				const badge = h(document, 'span', { className: 'extension-info-verified' });
				appendIcon(Lxicon.verified, badge);
				badge.append(h(document, 'span', localize({ bundle: 'ash.extensions', key: 'detailDeveloperVerified' }, 'Verified')));
				developer.append(badge);
			}
			row(identity, localize({ bundle: 'ash.extensions', key: 'detailDeveloperHeading' }, 'Developer'), developer);
		}
		row(identity, localize({ bundle: 'ash.extensions', key: 'detailIdentifier' }, 'Identifier'), facts?.identifier);
		row(identity, localize({ bundle: 'ash.extensions', key: 'detailVersion' }, 'Version'), facts?.version);
		if (facts?.windows?.length) {
			const labels = [];
			if (facts.windows.includes(ExtensionUiTarget.IDE)) { labels.push(localize({ bundle: 'ash.extensions', key: 'uiTargetsIdeTag' }, 'IDE')); }
			if (facts.windows.includes(ExtensionUiTarget.Agents)) { labels.push(extensionUiTargetsLabel([ExtensionUiTarget.Agents])); }
			if (labels.length) {
				const tags = h(document, 'span', { className: 'extension-info-tags' });
				tags.append(...labels.map(label => h(document, 'span', label)));
				row(identity, localize({ bundle: 'ash.extensions', key: 'uiTargetsHeading' }, 'Applicable windows'), tags);
			}
		}
		row(identity, localize({ bundle: 'ash.extensions', key: 'detailUpdateDate' }, 'Last updated'), facts?.updated);
		row(identity, localize({ bundle: 'ash.extensions', key: 'detailSource' }, 'Source'), facts?.source);
		row(identity, localize({ bundle: 'ash.extensions', key: 'detailCompatibility' }, 'Compatibility'), facts?.compatibility);
		const labeledSections: ExtensionDetailSection[] = [];
		for (const section of sections) {
			if (section.label) { labeledSections.push(section); }
			else { for (const field of section.rows) { row(identity, field.label, field.value); } }
		}
		const addSection = (list: HTMLElement, label?: string) => {
			if (!list.childElementCount) { return; }
			const section = h(document, 'section', { className: 'extension-info-section' });
			if (label) { section.append(h(document, 'h2', label)); }
			section.append(list);
			this.facts.append(section);
		};
		addSection(identity);
		for (const section of labeledSections) {
			const list = h(document, 'dl');
			for (const field of section.rows) { row(list, field.label, field.value); }
			addSection(list, section.label);
		}
		if (categories.length) {
			const list = h(document, 'div', { className: 'extension-info-tags' });
			list.append(...categories.map(category => h(document, 'span', category)));
			addSection(list, localize({ bundle: 'ash.extensions', key: 'detailCategories' }, 'Categories'));
		}
		this.updateBodyLayout();
	}

	private renderLinks(resources: readonly ExtensionDetailResource[]): void {
		this.linkResources.clear();
		this.links.replaceChildren();
		this.links.hidden = !resources.length;
		this.updateBodyLayout();
		const generation = this.generation;
		for (const resource of resources) {
			const link = h(this.document, 'a', { attributes: { href: '#' } }, resource.label);
			this.links.append(link);
			this.linkResources.add(addDisposableListener(link, 'click', event => {
				event.preventDefault();
				void resource.open().catch(error => {
					if (!this.isDisposed && generation === this.generation) { this.status.textContent = errorMessage(error); }
				});
			}));
		}
	}

	private renderActions(actions: readonly ExtensionDetailAction[], enablement: ExtensionDetailEnablement | undefined): void {
		this.actionResources.clear();
		this.actions.replaceChildren();
		for (const action of actions) {
			const control = this.actionResources.add(new Button(this.actions, {
				...defaultButtonStyles, label: typeof action.label === 'string' ? action.label : action.label.get(), presentation: action.primary ? 'primary' : 'secondary',
				enabled: typeof action.enabled === 'object' ? action.enabled.get() : action.enabled ?? true,
			}));
			const label = action.label;
			if (typeof label !== 'string') {
				this.actionResources.add(autorun(reader => { control.label = label.read(reader); }));
			}
			const enabled = action.enabled;
			if (typeof enabled === 'object') {
				this.actionResources.add(autorun(reader => { control.enabled = enabled.read(reader); }));
			}
			this.actionResources.add(control.onDidClick(() => {
				void this.runAction(action.run, action.allowWhileWorking);
			}));
		}
		const toggle = this.switchControl;
		toggle.element.hidden = !enablement;
		if (!enablement) { return; }
		toggle.setAriaLabel(enablement.label);
		toggle.checked = enablement.checked;
		toggle.enabled = enablement.enabled !== false && !!enablement.change;
		const change = enablement.change;
		if (!change) { return; }
		const input = this.input;
		this.actionResources.add(toggle.onDidChange(checked => {
			if (this.working) { toggle.checked = enablement.checked; return; }
			void this.runAction(async () => {
				const generation = this.generation;
				try {
					await this.refreshAfter(() => generation === this.generation, () => change(checked), () => { toggle.checked = enablement.checked; }, false);
				} finally {
					const focused = this.document.activeElement;
					if (!this.isDisposed && this.input === input && !toggle.element.hidden && (focused === this.document.body || this.root.contains(focused))) {
						toggle.focus();
					}
				}
			});
		}));
	}

	private async refreshAfter(
		isCurrent: () => boolean, operation?: () => Promise<unknown>, onCancel?: () => void, focus = true,
	): Promise<void> {
		let failure: unknown;
		try {
			if (await operation?.() === false) {
				if (isCurrent()) { onCancel?.(); }
				return;
			}
		} catch (error) { failure = error; }
		const input = this.input;
		const signal = this.navigationSignal;
		if (!input || !signal || signal.aborted || this.isDisposed || !isCurrent()) { return; }
		const refresh = this.load(input, signal);
		const generation = this.generation;
		await refresh;
		if (this.isDisposed || signal.aborted || generation !== this.generation) { return; }
		if (failure !== undefined) {
			const message = errorMessage(failure);
			this.status.textContent = [this.status.textContent, message].filter(Boolean).join(' · ');
			alert(message);
		} else {
			announceStatus(this.status.textContent || (!focus ? this.switchControl.checked
				? localize({ bundle: 'ash.extensions', key: 'enabledState' }, 'Enabled')
				: localize({ bundle: 'ash.extensions', key: 'disabledState' }, 'Disabled') : ''));
		}
		if (focus) { this.focus(); }
	}

	private async runAction(action: () => Promise<unknown>, allowWhileWorking = false): Promise<void> {
		if (this.working && !allowWhileWorking) { return; }
		const alreadyWorking = this.working;
		const input = this.input;
		if (!alreadyWorking) { this.setWorking(true); }
		try {
			await action();
		} catch (error) {
			if (!this.isDisposed && this.input === input) { this.status.textContent = errorMessage(error); }
		} finally {
			if (!this.isDisposed && !alreadyWorking) { this.setWorking(false); }
		}
	}

	private setWorking(working: boolean): void {
		this.working = working;
		this.switchControl.busy = working;
		this.root.setAttribute('aria-busy', String(working));
	}

	private focus(): void {
		const toggle = this.switchControl;
		const target = !toggle.element.hidden && toggle.enabled ? toggle.input : this.actions.querySelector<HTMLButtonElement>('button:not([disabled])') ?? this.title;
		const hint = this.accessible.getOpenAriaHint(AccessibilityVerbositySettingId.Customize);
		if (hint) { target.setAttribute('aria-description', hint); }
		target.focus();
	}

	private registerAccessibility(): void {
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 120, name: `sessionsCustomizeDetail.${this.tabPrefix}.${type}`,
				when: ContextKeyExpr.has('sessionsCustomizeDetailFocused'),
				getProvider: () => {
					const focused = this.document.activeElement;
					if (!(focused instanceof HTMLElement) || !this.root.contains(focused)) { return undefined; }
					return new AccessibleContentProvider(AccessibleViewProviderId.Customize, { type }, () => type === AccessibleViewType.View
						? this.root.innerText
						: localize('customize.resourceDetailHelp', 'Use Tab to reach the tabs and Left or Right Arrow to move between them. Press Space on the switch to change the selected resource. Additional information moves below the content in a narrow window. Use the Back button above the details to return to the resource list and restore your focus.'),
						() => focused.focus(), AccessibilityVerbositySettingId.Customize);
				},
			}));
		}
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
