import './media/extensionDetailActions.css';
import { alert, status as announceStatus } from '../../../../base/browser/ui/aria/aria.js';
import { createLoadingSpinner } from '../../../../base/browser/ui/loadingSpinner/loadingSpinner.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import {
	AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId,
} from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ExtensionUiTarget } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { EditorInput } from '../../../common/editor/editorInput.js';
import { extensionUiTargetsLabel } from '../../../../platform/extensionManagement/common/extensionNls.js';
import { ByteSize } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IMarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { defaultButtonStyles, defaultToggleStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { renderResourceIcon } from './resourceIcon.js';
import {
	extensionDetailRegistry, type ExtensionDetailAction, type ExtensionDetailContext, type ExtensionDetailDocument,
	type ExtensionDetailEnablement, type ExtensionDetailFacts, type ExtensionDetailIcon,
	type ExtensionDetailResource, type ExtensionDetails, type ExtensionDetailSection, type ExtensionDetailTab,
} from './extensionDetails.js';

const overviewTab = 'overview';

/** Preserve the button's size and accessible name while an extension action runs. */
export function showExtensionActionProgress(control: Button) {
	const spinner = createLoadingSpinner(control.element.ownerDocument);
	control.element.append(spinner);
	control.element.setAttribute('aria-busy', 'true');
	return toDisposable(() => {
		spinner.remove();
		control.element.removeAttribute('aria-busy');
	});
}

interface ExtensionDetailNavigation {
	readonly target: ExtensionUiTarget;
	readonly tabLabel: string;
	readonly loading: string;
	readonly help: string;
	getHint(): string | undefined;
	readonly sessionId?: string;
	readonly fallbackIcon?: Icon;
	readonly catalog?: Partial<Pick<ExtensionDetails, 'title' | 'description' | 'icon'>>;
	open(input: EditorInput): Promise<void>;
	openInstalledVersions(query: string): void | Promise<void>;
}

interface RenderedTab {
	readonly definition: ExtensionDetailTab;
	readonly panel: HTMLElement;
	visible: boolean;
	documentRequested?: boolean;
}

/** Renders the same detail contract in the editor and embedded catalog. Providers own resource state and operations. */
export class ExtensionDetailWidget extends Disposable {
	private readonly document: Document;
	private readonly root: HTMLElement;
	private readonly scrollable: ScrollableElement;
	private readonly title: HTMLElement;
	private readonly description: HTMLElement;
	private readonly attribution?: HTMLElement;
	private readonly metadata?: HTMLElement;
	private readonly overviewHeading?: HTMLElement;
	private readonly readme?: HTMLElement;
	private get standalone(): boolean { return this.navigation.target === ExtensionUiTarget.IDE; }
	public get element(): HTMLElement { return this.scrollable.element; }
	private readonly icon: HTMLElement;
	private readonly actions: HTMLElement;
	private readonly switchControl: Switch;
	private readonly more: HTMLElement;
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
	private readonly moreToolbar = this._register(new MutableDisposable<WorkbenchToolBar>());
	private readonly tabResources = this._register(new DisposableStore());
	private readonly linkResources = this._register(new DisposableStore());
	private readonly overviewWidgets = this._register(new DisposableStore());
	private readonly replacementInput = this._register(new MutableDisposable<EditorInput>());
	private details: ExtensionDetails | undefined;
	private selectedTab = overviewTab;
	private input: EditorInput | undefined;
	private navigationSignal: AbortSignal | undefined;
	private generation = 0;
	private working = false;
	private languageRefreshPending = false;
	private visible = true;
	private refreshWhenVisible: (() => void) | undefined;

	constructor(
		container: HTMLElement,
		private readonly navigation: ExtensionDetailNavigation,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IMarkdownRendererService private readonly markdownRenderer: IMarkdownRendererService,
		@IOpenerService private readonly opener: IOpenerService,
		@IContextKeyService contexts: IContextKeyService,
		@IContextMenuService private readonly menus: IContextMenuService,
	) {
		super();
		const document = this.document = container.ownerDocument;
		this.scrollable = this._register(new ScrollableElement(container, { direction: 'vertical', tabIndex: -1 }));
		this.scrollable.element.classList.add(this.standalone ? 'ash-extension-editor-scrollable' : 'ash-customize-resource-scrollable');
		this._register(toDisposable(() => this.scrollable.element.remove()));
		this.root = h(document, 'section', { className: this.standalone ? 'ash-extension-editor' : 'ash-customize-resource-details ash-catalog-content' });
		this.scrollable.setContent(this.root);

		const header = h(document, 'header', { className: 'extension-detail-header' });
		this.icon = h(document, 'div', { className: 'extension-detail-icon', attributes: { 'aria-hidden': 'true' } });
		const heading = h(document, 'div', { className: 'extension-detail-heading' });
		const identityRow = h(document, 'div', { className: 'extension-detail-identity-row' });
		const identity = h(document, 'div', { className: 'extension-detail-identity' });
		this.title = h(document, 'h1', { attributes: { tabindex: '-1' } });
		this.description = h(document, 'p', { className: 'extension-summary' });
		this.actions = h(document, 'div', { className: 'extension-actions' });
		heading.append(identityRow);
		identityRow.append(identity);
		identity.append(this.title);
		if (this.standalone) {
			this.attribution = h(document, 'p', { className: 'extension-detail-attribution' });
			this.metadata = h(document, 'p', { className: 'extension-metadata' });
			identity.append(this.attribution, this.metadata);
			heading.append(h(document, 'div', { className: 'extension-detail-description' }, this.description), this.actions);
		} else {
			identity.append(this.description);
			identityRow.append(this.actions);
		}
		this.switchControl = this._register(new Switch(identityRow, defaultToggleStyles));
		this.switchControl.element.classList.add('extension-detail-enablement');
		this.switchControl.element.hidden = true;
		this._register(this.switchControl.onDidChange(checked => this.changeEnablement(checked)));
		this.more = h(document, 'div', { className: 'extension-detail-more' });
		this.more.hidden = true;
		identityRow.append(this.more);
		this.status = h(document, 'p', { className: 'extension-detail-status', attributes: { role: 'status' } });
		heading.append(this.status);
		header.append(this.icon, heading);
		const tabHost = h(document, 'div', { className: 'extension-detail-tabs' });
		this.tabs = this._register(new TabList(tabHost, {
			ariaLabel: navigation.tabLabel,
			presentation: this.standalone ? 'flush' : 'underline', onActivate: tab => this.selectTab(tab),
		}));
		const body = h(document, 'div', { className: 'extension-detail-body' });
		this.content = h(document, 'div', { className: 'extension-detail-content' });
		this.overview = this.createPanel(overviewTab);
		this.overviewText = h(document, 'p');
		this.overviewSlot = h(document, 'div');
		if (this.standalone) {
			this.overviewHeading = h(document, 'h2');
			this.readme = h(document, 'div', { className: 'extension-detail-document' });
			this.overview.append(this.overviewHeading, this.overviewText, this.readme);
		} else {
			this.overview.append(this.overviewText);
		}
		this.overview.append(this.overviewSlot);
		this.content.append(this.overview);
		this.info = h(document, 'aside', { className: 'extension-detail-info' });
		this.facts = h(document, 'div');
		this.links = h(document, 'div', { className: 'extension-detail-links' });
		this.info.append(this.facts, this.links);
		body.append(this.content, this.info);
		this.root.append(header, tabHost, body);
		this._register(observeElementSize(container, size => this.layout(size.width)));
		const key = this.standalone ? 'extensionsDetailsFocused' : 'sessionsCustomizeDetailFocused';
		this._register(contexts.createScoped(this.root)).createKey(key, true);
		this.registerAccessibility(key);
		this.updateLabels();
		this._register(onDidChangeLanguage(() => {
			this.updateLabels();
			if (!this.input) return;
			this.languageRefreshPending = true;
			this.refreshLanguage();
		}));
	}

	private updateLabels(): void {
		this.tabs.setAriaLabel(this.navigation.tabLabel);
		this.info.setAttribute('aria-label', localize({ bundle: 'ash.extensions', key: 'detailInformation' }, 'Additional information'));
		if (this.overviewHeading) this.overviewHeading.textContent = localize({ bundle: 'ash.extensions', key: 'detailAbout' }, 'About');
		for (const target of [this.switchControl.input, this.title]) {
			if (target.hasAttribute('aria-description')) this.updateHint(target);
		}
	}

	private refreshLanguage(): void {
		if (!this.languageRefreshPending || !this.visible || this.working || !this.input || !this.navigationSignal) return;
		// A provider's incremental refresh may only update enablement. Resolve all translated
		// facts and tabs again after any in-flight operation has finished.
		this.languageRefreshPending = false;
		void this.load(this.input, this.navigationSignal).catch(error => {
			if (!this.isDisposed) this.status.textContent = errorMessage(error);
		});
	}

	public layout(width: number): void {
		this.root.classList.toggle('compact', width < 720);
		this.root.classList.toggle('narrow', width < 360);
		this.scrollable.layout();
	}

	public clearInput(): void {
		this.generation++;
		this.input = undefined;
		this.languageRefreshPending = false;
		this.navigationSignal = undefined;
		this.refreshWhenVisible = undefined;
		this.inputResources.clear();
		this.replacementInput.clear();
		this.actionResources.clear();
		this.moreToolbar.clear();
		this.tabResources.clear();
		this.linkResources.clear();
		this.overviewWidgets.clear();
		this.details = undefined;
		this.switchControl.element.hidden = true;
		this.setWorking(false);
	}

	public setVisible(visible: boolean): void {
		this.visible = visible;
		if (visible) {
			const refresh = this.refreshWhenVisible;
			this.refreshWhenVisible = undefined;
			if (this.languageRefreshPending) this.refreshLanguage();
			else refresh?.();
			this.scrollable.layout();
		}
	}

	public async setInput(input: EditorInput, signal: AbortSignal): Promise<void> {
		this.replacementInput.clear();
		await this.load(input, signal);
	}

	private async load(input: EditorInput, signal: AbortSignal): Promise<void> {
		if (signal.aborted || this.isDisposed) { return; }
		if (!this.input?.matches(input)) {
			this.selectedTab = overviewTab;
			this.scrollable.scrollTo(0, 0);
		}
		const refreshing = this.input === input && this.details !== undefined;
		this.input = input;
		this.languageRefreshPending = false;
		this.navigationSignal = signal;
		const generation = ++this.generation;
		this.inputResources.clear();
		this.refreshWhenVisible = undefined;
		const load = new AbortController();
		this.inputResources.add(toDisposable(() => load.abort()));
		const loadSignal = AbortSignal.any([signal, load.signal]);
		const isCurrent = () => !this.isDisposed && !loadSignal.aborted && this.generation === generation;
		const provider = extensionDetailRegistry.create(input, this.instantiation);
		const preview = provider.preview();
		// Only navigation needs a preview. A structural refresh can resolve several patches
		// asynchronously, so keep the mounted page until its replacement is complete.
		let pending: ExtensionDetails | undefined = refreshing ? preview : undefined;
		if (!refreshing) {
			this.details = undefined;
			this.update({ status: this.navigation.loading, ...preview }, loadSignal);
		}
		const context: ExtensionDetailContext = {
			document: this.document, target: this.navigation.target, sessionId: this.navigation.sessionId, signal: loadSignal,
			isCurrent,
			update: details => {
				if (!isCurrent()) { return; }
				if (pending) { pending = { ...pending, ...details }; }
				else { this.update(details, loadSignal); }
			},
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
			openInstalledVersions: async query => { if (isCurrent()) { await this.navigation.openInstalledVersions(query); } },
			showStatus: message => {
				if (!isCurrent()) { return; }
				if (pending) { pending = { ...pending, status: message }; }
				else { this.status.textContent = message; }
				announceStatus(message);
			},
			dismiss: message => {
				if (!isCurrent()) { return; }
				this.generation++;
				this.inputResources.clear();
				this.update({ tabs: [], overviewWidgets: [], actions: [], secondaryActions: [], enablement: undefined, status: message }, loadSignal);
			},
		};
		const refresh = () => {
			if (this.working || !isCurrent()) { return; }
			if (!this.visible) {
				this.refreshWhenVisible = refresh;
				return;
			}
			void this.refreshDetails(isCurrent).catch(error => {
				if (isCurrent()) { this.status.textContent = errorMessage(error); }
			});
		};
		let resolving = true;
		let changed = false;
		this.inputResources.add(provider.onDidChange(() => {
			if (resolving) { changed = true; }
			else { refresh(); }
		}));
		try {
			await provider.resolve(context);
		} catch (error) {
			if (!isCurrent()) { return; }
			// Retire actions tied to the old input lifetime if the resource is gone.
			if (pending) {
				this.details = undefined;
				this.update({ ...preview, status: errorMessage(error) }, loadSignal);
			}
			throw error;
		} finally {
			resolving = false;
		}
		if (!isCurrent()) { return; }
		if (pending) {
			const focused = this.document.activeElement;
			const restoreFocus = this.root.contains(focused);
			const actionIndex = this.actions.contains(focused) ? [...this.actions.querySelectorAll('button')].findIndex(button => button === focused) : -1;
			const scrollTop = this.scrollable.scrollableElement.scrollTop;
			this.details = undefined;
			this.update(pending, loadSignal);
			if (restoreFocus && this.document.activeElement === this.document.body) {
				const action = this.actions.querySelectorAll('button')[actionIndex];
				if (action && !action.disabled) {
					this.updateHint(action);
					action.focus({ preventScroll: true });
				} else {
					this.tabs.focusSelected();
				}
			}
			this.scrollable.scrollTo(0, scrollTop);
			pending = undefined;
		}
		if (this.selectedTab !== overviewTab && !this.renderedTabs.has(this.selectedTab)) {
			this.selectedTab = overviewTab;
			this.renderTabs();
		}
		if (changed) { refresh(); }
	}

	private async refreshDetails(isCurrent: () => boolean): Promise<boolean> {
		const working = this.working;
		const canApply = () => isCurrent() && !this.isDisposed && !this.navigationSignal?.aborted && this.working === working;
		const updated = await this.details?.refresh?.(canApply);
		if (!canApply() || !this.input || !this.navigationSignal) { return false; }
		if (updated) { return true; }
		const refresh = this.load(this.input, this.navigationSignal);
		const generation = this.generation;
		await refresh;
		return !this.isDisposed && generation === this.generation && !this.navigationSignal?.aborted;
	}

	private update(patch: Partial<ExtensionDetails>, signal: AbortSignal): void {
		const previous = this.details;
		const catalog = this.replacementInput.value ? undefined : this.navigation.catalog;
		const next = this.details = { title: '', ...previous, ...patch, ...catalog };
		if (!previous || next.title !== previous.title) { this.title.textContent = next.title; }
		if (this.attribution && this.metadata) {
			if (!previous || previous.facts?.developer !== next.facts?.developer) {
				const developer = next.facts?.developer;
				this.attribution.replaceChildren(...(developer ? [this.renderDeveloper(developer)] : []));
				this.attribution.hidden = !developer;
			}
			if (!previous || next.metadata !== previous.metadata) { this.metadata.textContent = next.metadata ?? ''; }
		}
		if (!previous || next.description !== previous.description || next.overview !== previous.overview || next.readme !== previous.readme) {
			this.description.textContent = next.description ?? '';
			const overview = next.overview?.trim();
			const summary = this.standalone ? overview || next.description : overview;
			this.overviewText.textContent = !this.standalone && summary === next.description?.trim() ? '' : summary ?? '';
			this.overviewText.hidden = !!next.readme || !this.overviewText.textContent;
			if (this.overviewHeading) { this.overviewHeading.hidden = this.overviewText.hidden; }
			if (this.readme) {
				this.readme.replaceChildren();
				if (next.readme) { this.renderDocument(this.readme, next.readme, this.inputResources); }
			}
		}
		if (!previous || next.icon !== previous.icon) { this.renderIcon(next.icon, signal); }
		if (!previous || next.facts !== previous.facts || next.sections !== previous.sections || next.categories !== previous.categories) {
			this.renderInfo(next.facts, next.sections ?? [], next.categories ?? []);
		}
		if (!previous || next.resources !== previous.resources) { this.renderLinks(next.resources ?? []); }
		if (!previous || next.overviewWidgets !== previous.overviewWidgets) {
			this.overviewWidgets.clear();
			this.overviewSlot.replaceChildren();
			for (const widget of next.overviewWidgets ?? []) {
				this.overviewWidgets.add(widget.mount(this.overviewSlot));
			}
		}
		if (!previous || next.tabs !== previous.tabs) { this.setTabs(next.tabs ?? []); }
		this.updateOverviewLayout();
		if (!previous || 'status' in patch) { this.status.textContent = next.status ?? ''; }
		if (!previous || next.actions !== previous.actions) { this.renderActions(next.actions ?? []); }
		if (!previous || next.enablement !== previous.enablement) { this.renderEnablement(next.enablement); }
		if (!previous || next.secondaryActions !== previous.secondaryActions) {
			this.renderSecondaryActions(next.secondaryActions);
		}
		this.scrollable.layout();
	}

	private renderIcon(icon: ExtensionDetailIcon | null | undefined, signal: AbortSignal): void {
		this.icon.replaceChildren();
		if (icon === null) return;
		let fallback = this.navigation.fallbackIcon ?? icon?.glyph ?? Lxicon.extensions;
		if (this.navigation.target === ExtensionUiTarget.Agents) {
			if (fallback.id === Lxicon.skill.id || fallback.id === Lxicon.skillLarge.id) fallback = Lxicon.skill32;
			else if (fallback.id === Lxicon.extensions.id || fallback.id === Lxicon.extensionsLarge.id) fallback = Lxicon.extensions32;
		}
		void renderResourceIcon(this.icon, {
			presentation: 'detail',
			fallback,
			source: icon?.uri ?? icon?.loadRegistryIcon,
			isCurrent: () => !signal.aborted && this.details?.icon === icon,
			onError: icon?.onError,
		});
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
			panel.hidden = definition.id !== this.selectedTab;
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
				this.tabResources.add(content.mount(panel, visible => {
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
		const tabs = [{
			id: overviewTab, label: this.standalone
				? localize({ bundle: 'ash.extensions', key: 'detailDetails' }, 'Details')
				: localize({ bundle: 'ash.extensions', key: 'detailOverview' }, 'Overview')
		}];
		for (const { definition, visible } of this.renderedTabs.values()) {
			if (visible) { tabs.push({ id: definition.id, label: definition.label }); }
		}
		const selected = tabs.some(tab => tab.id === this.selectedTab) ? this.selectedTab : overviewTab;
		const selectedPanel = this.renderedTabs.get(selected);
		this.updateBodyLayout(selectedPanel);
		this.tabs.setTabs(tabs.map(tab => ({
			...tab, value: tab.id, ariaDescription: this.standalone ? this.navigation.getHint() : undefined, tabId: `${this.tabPrefix}-${tab.id}-tab`, panelId: `${this.tabPrefix}-${tab.id}-panel`,
		})), selected);
		this.overview.hidden = selected !== overviewTab;
		this.updateOverviewLayout();
		for (const [id, tab] of this.renderedTabs) { tab.panel.hidden = id !== selected; }
		if (selectedPanel) { this.loadTabDocument(selectedPanel); }
		this.scrollable.layout();
	}

	private updateOverviewLayout(): void {
		const hasContent = !this.overviewText.hidden || !!this.overviewSlot.childElementCount || !!this.details?.readme;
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

	private renderDocument(container: HTMLElement, document: ExtensionDetailDocument, resources = this.tabResources): void {
		const { source } = document;
		const generation = this.generation;
		const rendered = resources.add(this.markdownRenderer.render({ value: document.markdown, isTrusted: false, supportHtml: true }, {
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

	private renderDeveloper(value: NonNullable<ExtensionDetailFacts['developer']>): HTMLElement {
		const document = this.document;
		const { name, verified } = value;
		const developer = h(document, 'span', { className: 'extension-info-developer' });
		developer.append(h(document, 'span', name));
		if (verified !== undefined) {
			const badge = h(document, 'span', { className: `extension-info-badge ${verified ? 'extension-info-verified' : 'extension-info-community'}` });
			appendIcon(verified ? Lxicon.verified : Lxicon.community, badge);
			const label = verified
				? localize({ bundle: 'ash.extensions', key: 'detailDeveloperVerified' }, 'Verified')
				: localize({ bundle: 'ash.extensions', key: 'detailDeveloperCommunity' }, 'Community');
			badge.append(h(document, 'span', label));
			developer.append(badge);
		}
		return developer;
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
		if (facts?.developer && !this.standalone) {
			row(identity, localize({ bundle: 'ash.extensions', key: 'detailDeveloperHeading' }, 'Developer'), this.renderDeveloper(facts.developer));
		}
		const isPackage = facts && 'windows' in facts;
		if (this.standalone || !isPackage) {
			row(identity, localize({ bundle: 'ash.extensions', key: 'detailIdentifier' }, 'Identifier'), facts?.identifier);
		}
		row(identity, localize({ bundle: 'ash.extensions', key: 'detailVersion' }, 'Version'), facts?.version);
		if (this.standalone && isPackage) {
			row(identity, localize({ bundle: 'ash.extensions', key: 'uiTargetsHeading' }, 'Applicable windows'), extensionUiTargetsLabel(facts.windows));
		} else if (facts?.windows?.length) {
			const labels = [];
			if (facts.windows.includes(ExtensionUiTarget.IDE)) { labels.push(localize({ bundle: 'ash.extensions', key: 'uiTargetsIdeTag' }, 'IDE')); }
			if (facts.windows.includes(ExtensionUiTarget.Agents)) { labels.push(extensionUiTargetsLabel([ExtensionUiTarget.Agents])); }
			if (labels.length) {
				const tags = h(document, 'span', { className: 'extension-info-tags' });
				tags.append(...labels.map(label => h(document, 'span', label)));
				row(identity, localize({ bundle: 'ash.extensions', key: 'uiTargetsHeading' }, 'Applicable windows'), tags);
			}
		}
		if (this.standalone) { row(identity, localize({ bundle: 'ash.extensions', key: 'detailLicense' }, 'License'), facts?.license); }
		row(identity, localize({ bundle: 'ash.extensions', key: 'detailUpdateDate' }, 'Last updated'), facts?.updated);
		if (facts?.size) {
			const label = facts.size.kind === 'installed' ? localize({ bundle: 'ash.extensions', key: 'detailInstalledSize' }, 'Installed size')
				: facts.size.kind === 'download' ? localize({ bundle: 'ash.extensions', key: 'detailDownloadSize' }, 'Download size')
					: localize({ bundle: 'ash.extensions', key: 'detailPackageSize' }, 'Package size');
			row(identity, label, ByteSize.formatSize(facts.size.bytes));
		}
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
		addSection(identity, this.standalone ? facts?.label : undefined);
		for (const section of labeledSections) {
			const list = h(document, 'dl');
			for (const field of section.rows) { row(list, field.label, field.value); }
			addSection(list, section.label);
		}
		if (categories.length) {
			const list = h(document, 'div', { className: this.standalone ? 'extension-info-categories' : 'extension-info-tags' });
			list.append(...categories.map(category => h(document, 'span', category)));
			addSection(list, localize({ bundle: 'ash.extensions', key: 'detailCategories' }, 'Categories'));
		}
		this.updateBodyLayout();
	}

	private renderLinks(resources: readonly ExtensionDetailResource[]): void {
		this.linkResources.clear();
		this.links.replaceChildren();
		this.links.hidden = !resources.length;
		if (this.standalone && resources.length) {
			this.links.append(h(this.document, 'h2', localize({ bundle: 'ash.extensions', key: 'detailResources' }, 'Resources')));
		}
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

	// The permission controls can resolve later. Keep the open menu and its
	// focus anchor alive when only those controls change.
	private renderSecondaryActions(secondary: ExtensionDetails['secondaryActions']): void {
		this.moreToolbar.clear();
		this.more.replaceChildren();
		this.more.hidden = !secondary?.length;
		if (secondary?.length) {
			const toolbar = this.moreToolbar.value = new WorkbenchToolBar(this.more, this.menus, {
				ariaLabel: localize({ bundle: 'ash.extensions', key: 'pluginActions' }, 'Plugin actions'),
			});
			const generation = this.generation;
			toolbar.setActions([], secondary.map(action => ({
				...action,
				run: () => {
					if (!this.isDisposed && generation === this.generation && action.enabled) {
						return this.runAction(async () => action.run());
					}
				},
			})));
		}
	}

	private renderActions(actions: readonly ExtensionDetailAction[]): void {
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
				void this.runAction(async () => {
					if (!action.showSpinner) { return action.run(); }
					const restoreFocus = !this.standalone && control.hasFocus();
					using progress = showExtensionActionProgress(control);
					control.enabled = false;
					try {
						return await action.run();
					} finally {
						control.enabled = typeof enabled === 'object' ? enabled.get() : enabled ?? true;
						if (restoreFocus && control.element.isConnected && this.document.activeElement === this.document.body) {
							control.element.focus({ preventScroll: true });
						}
					}
				}, action.allowWhileWorking);
			}));
		}
	}

	private renderEnablement(enablement: ExtensionDetailEnablement | undefined): void {
		const toggle = this.switchControl;
		toggle.element.hidden = !enablement;
		if (!enablement) { return; }
		toggle.setAriaLabel(enablement.label);
		toggle.checked = enablement.checked;
		toggle.enabled = enablement.enabled !== false && !!enablement.change;
	}

	private changeEnablement(checked: boolean): void {
		const toggle = this.switchControl;
		const enablement = this.details?.enablement;
		const change = enablement?.change;
		if (!enablement || !change) { return; }
		if (this.working) { toggle.checked = enablement.checked; return; }
		const input = this.input;
		const generation = this.generation;
		void this.runAction(() => this.refreshAfter(
			() => generation === this.generation, () => change(checked), () => { toggle.checked = enablement.checked; }, false,
		)).then(() => {
			// A disabled switch loses focus. Don't move it back if the user has moved on.
			if (!this.isDisposed && this.input === input && !toggle.element.hidden && this.document.activeElement === this.document.body) {
				toggle.focus();
			}
		});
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
		if (this.isDisposed || !isCurrent() || this.navigationSignal?.aborted) { return; }
		try {
			if (!await this.refreshDetails(isCurrent)) { return; }
		} catch (error) {
			if (this.isDisposed || !isCurrent()) { return; }
			onCancel?.();
			failure ??= error;
		}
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
		if (!working) this.refreshLanguage();
	}

	public focus(): void {
		const toggle = this.switchControl;
		const target = !toggle.element.hidden && toggle.enabled ? toggle.input : this.actions.querySelector<HTMLButtonElement>('button:not([disabled])') ?? this.title;
		this.updateHint(target);
		target.focus();
	}

	private updateHint(target: HTMLElement): void {
		const hint = this.navigation.getHint();
		if (hint) { target.setAttribute('aria-description', hint); } else { target.removeAttribute('aria-description'); }
	}

	private registerAccessibility(key: string): void {
		const providerId = this.standalone ? AccessibleViewProviderId.Extensions : AccessibleViewProviderId.Customize;
		const setting = this.standalone ? AccessibilityVerbositySettingId.Extensions : AccessibilityVerbositySettingId.Customize;
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: this.standalone ? 100 : 120, name: `${key}.${this.tabPrefix}.${type}`,
				when: ContextKeyExpr.has(key),
				getProvider: () => {
					const focused = this.document.activeElement;
					if (!(focused instanceof HTMLElement) || !this.root.contains(focused)) { return undefined; }
					return new AccessibleContentProvider(providerId, { type }, () => type === AccessibleViewType.View
						? this.root.innerText
						: this.navigation.help,
						() => focused.focus(), setting);
				},
			}));
		}
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
