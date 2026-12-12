import { addDisposableListener, h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { IconLabel } from '../../../../../base/browser/ui/iconlabel/iconlabel.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { Switch } from '../../../../../base/browser/ui/toggle/toggle.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { createUuid } from '../../../../../base/common/uuid.js';
import { equals } from '../../../../../base/common/objects.js';
import { localize } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { SecretStorageError } from '../../../../../platform/secrets/common/secrets.js';
import { defaultButtonStyles, defaultInputBoxStyles, defaultToggleStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import type { SettingsCompositionItem } from '../../../preferences/browser/settingsTree.js';
import type { ManagementFormField } from '../../../../services/management/common/managementForms.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { renderMarkdown, type IRenderedMarkdown } from '../../../../../base/browser/markdownRenderer.js';
import { getHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { getModelConfigValueLabel } from '../widget/input/modelPicker/modelPickerModelConfig.js';
import {
	ChatModelsViewModel, getManageModelsProviderLabel, getModelSettingsProviderId, isStatusEntry, SEARCH_SUGGESTIONS,
	type ILanguageModel, type ILanguageModelEntry, type IStatusEntry,
} from './chatModelsViewModel.js';
import './media/chatModelsWidget.css';

interface ModelRow {
	entry: ILanguageModelEntry;
	readonly element: HTMLElement;
	readonly name: HTMLElement;
	readonly toggle: Switch;
	readonly nameLabel: IconLabel;
	readonly content: HTMLElement;
	readonly contextButton: MutableDisposable<Button>;
	readonly details: HTMLElement;
	readonly commands: DisposableMap<string, Button>;
}

type ProviderTabs = Extract<ManagementFormField, { kind: 'tabs'; }>;
type ModelSettingItem = Extract<SettingsCompositionItem, { kind: 'control'; }>;
export const customProvidersTab = 'custom';

const providerTabId = (provider: string): string => `provider:${encodeURIComponent(provider)}`;

function modelSearchKeywords(model: ILanguageModel): readonly string[] {
	const { provider, model: id } = model.model;
	const { group, vendor } = model.provider;
	const settingsProvider = getModelSettingsProviderId(provider);
	return [
		`${provider}/${id}`, `@provider:${group.name}`, vendor.connection ?? '',
		...(settingsProvider !== provider ? [`@provider:${settingsProvider}`] : []),
		...(model.inputModalities?.includes('image') ? ['@capability:vision'] : []),
		...(model.capabilities?.toolCalling === 'supported' ? ['@capability:tools', 'toolcalling'] : []),
		...(model.capabilities?.agentMode === 'supported' ? ['@capability:agent'] : []),
	];
}

/** Formats only facts supplied by the selected catalog entry. */
export function getModelHoverContent(model: ILanguageModel): MarkdownString {
	const content = new MarkdownString();
	content.appendText(model.displayName);
	content.appendText(`\n${model.model.provider}/${model.model.model}\n${getManageModelsProviderLabel(model)}`);
	if (model.description) { content.appendText(`\n\n${model.description}`); }
	content.appendText(`\n\n${modelMetadata(model).join('\n')}`);
	return content;
}

/** Presentation of supplied facts only; prices retain their tier, interval and rate-card evidence. */
function modelMetadata(model: ILanguageModel): string[] {
	const support = (value: 'supported' | 'unsupported' | 'unknown' | undefined): string => value === 'supported'
		? localize('models.metadata.supported', 'Supported') : value === 'unsupported'
			? localize('models.metadata.unsupported', 'Not supported') : localize('models.metadata.unknown', 'Unknown');
	const lines = [localize('models.metadata.capabilities', 'Tools: {0}; Multi-step Agent workflows: {1}', support(model.capabilities?.toolCalling), support(model.capabilities?.agentMode))];
	const maximumContext = model.maximumContextWindow ?? model.contextWindow;
	if (maximumContext) {
		lines.push(localize('models.metadata.maximumContext', 'Max context: {0} tokens', maximumContext.toLocaleString()));
	}
	if (model.usableContextWindow != null) {
		lines.push(localize('models.metadata.availableInput', 'Usable context: {0} input tokens', model.usableContextWindow.toLocaleString()));
	}
	if (model.inputModalities?.includes('image')) {
		lines.push(localize('models.metadata.vision', 'Image input'));
	}
	if (model.source) {
		const labels = {
			providerLive: localize('models.metadata.providerLive', 'Live provider catalog'),
			userConfigured: localize('models.metadata.userConfigured', 'User configuration'),
			builtinCurated: localize('models.metadata.builtinCurated', 'Bundled model catalog'),
			providerSeed: localize('models.metadata.providerSeed', 'Provider declaration'),
			persistedObservation: localize('models.metadata.persistedObservation', 'Saved provider observation'),
			unknown: localize('models.metadata.unknown', 'Unknown'),
		};
		lines.push(localize('models.metadata.source', 'Source: {0}; provider: {1}; connection: {2}', labels[model.source.metadata], model.source.providerId, model.source.connectionId));
	}
	if (!model.pricing?.length) { lines.push(localize('models.metadata.noPricing', 'Pricing unavailable for this connection.')); }
	for (const price of model.pricing ?? []) {
		const rates = [
			price.input != null ? localize('models.metadata.input', 'Input {0}', price.input) : undefined,
			price.output != null ? localize('models.metadata.output', 'Output {0}', price.output) : undefined,
			price.cacheRead != null ? localize('models.metadata.cacheRead', 'Cache read {0}', price.cacheRead) : undefined,
			price.cacheWrite != null ? localize('models.metadata.cacheWrite', 'Cache write {0}', price.cacheWrite) : undefined,
		].filter((value): value is string => value !== undefined).join('; ');
		const interval = price.maxInputTokens == null
			? localize('models.metadata.inputMinimum', 'Input tokens ≥ {0}', price.minInputTokens.toLocaleString())
			: localize('models.metadata.inputRange', '{0} ≤ input tokens < {1}', price.minInputTokens.toLocaleString(), price.maxInputTokens.toLocaleString());
		lines.push(localize('models.metadata.referencePricing', 'Reference prices ({0} per 1M tokens): {1}. Tier: {2}; region: {3}; {4}. Reviewed {5}; revision {6}.', price.currency, rates, price.serviceTier, price.region, interval, price.reviewedAt, price.revision));
	}
	lines.push(...new Set((model.pricing ?? []).flatMap(price => price.sourceUrls)));
	return lines;
}

/** A catalog projection for Models settings; visibility stays with the model service. */
export class ChatModelsWidget extends Disposable {
	public readonly element: HTMLElement;
	private readonly changed = this._register(new Emitter<number>());
	public readonly onDidChangeItemCount = this.changed.event;
	private readonly searchInput: InputBox | undefined;
	public readonly list: HTMLElement;
	private readonly rowsChanged = this._register(new Emitter<void>());
	public readonly onDidChangeRows = this.rowsChanged.event;
	private shownItems: readonly ModelSettingItem[] = [];
	private shownElements: readonly HTMLElement[] = [];
	private shownTitles: readonly string[] = [];
	private readonly anchor: HTMLElement;
	private readonly expansionButton: Button;
	private isExpanded = false;
	private readonly message: HTMLElement;
	private readonly status: HTMLElement;
	private readonly viewModel: ChatModelsViewModel;
	private readonly resources = this._register(new DisposableMap<string, DisposableStore>());
	private rows: readonly ModelRow[] = [];
	private loading = false;
	private readonly loadingChanged = this._register(new Emitter<void>());
	public readonly onDidChangeLoading = this.loadingChanged.event;
	private readonly providersChanged = this._register(new Emitter<void>());
	public readonly onDidChangeProviderTabs = this.providersChanged.event;
	private providerOptions: ProviderTabs['options'] = [];
	private selectedProvider: string | undefined;
	private loaded = false;
	private count = 0;
	private reportedCount = -1;
	private readonly pendingOperations = new Set<Button>();
	private readonly completions: HTMLElement | undefined;
	private completionValues: string[] = [];
	private completionIndex = -1;

	constructor(
		document: Document,
		private readonly host: {
			readonly matches?: (entry: ILanguageModel, id: string, keywords: readonly string[]) => boolean;
			readonly isSearching?: () => boolean;
			readonly useProviderTabs?: boolean;
			readonly onStorageError?: (error: SecretStorageError) => void;
			readonly onConfigure?: (connection: string, model?: string) => Promise<void>;
		},
		@IInstantiationService instantiation: IInstantiationService,
		@INotificationService private readonly notifications: INotificationService,
		@IAccessibleViewService accessibleView: IAccessibleViewService,
		@IConfigurationService configuration: IConfigurationService,
		@ILanguageModelsService private readonly models: ILanguageModelsService,
		@IContextKeyService contextKeys: IContextKeyService,
	) {
		super();
		this.viewModel = this._register(instantiation.createInstance(ChatModelsViewModel));
		this.element = h(document, 'section');
		this.element.className = 'ash-chat-models-catalog';
		const card = host.useProviderTabs ? h(document, 'div') : this.element;
		card.classList.add('ash-settings-card');
		if (card !== this.element) this.element.append(card);
		const scopedKeys = this._register(contextKeys.createScoped(this.element));
		const rowFocus = scopedKeys.createKey<boolean>('ashChatModelsRowFocus', false);
		this._register(addDisposableListener(this.element, 'focusin', event => { rowFocus.set(isHTMLElement(event.target) && !!event.target.closest('.ash-models-settings-model-row')); }));
		this._register(addDisposableListener(this.element, 'focusout', event => { if (!this.element.contains(event.relatedTarget as Node | null)) { rowFocus.set(false); } }));
		this.element.setAttribute('aria-label', localize('sessions.settings.chatModels', 'Chat models'));
		if (host.useProviderTabs) {
			this.element.tabIndex = -1;
		} else {
			const { input, completions } = this.createSearch(document);
			this.searchInput = input;
			this.completions = completions;
		}
		this.list = h(document, 'div');
		this.list.className = 'ash-chat-models-list ash-settings-item-list';
		this.list.id = `model-list-${createUuid()}`;
		this.anchor = h(document, 'div');
		this.anchor.hidden = true;
		this.expansionButton = this._register(new Button(h(document, 'div'), {
			...defaultButtonStyles,
			label: localize('models.catalog.viewAll', 'View all'),
			presentation: host.useProviderTabs ? 'secondary' : 'quiet',
		}));
		this.expansionButton.element.classList.add('ash-models-settings-expand');
		this.expansionButton.element.setAttribute('aria-controls', this.list.id);
		this.expansionButton.element.setAttribute('aria-expanded', 'false');
		this._register(this.expansionButton.onDidClick(() => {
			this.isExpanded = !this.isExpanded;
			this.updateRows();
		}));
		this.message = h(document, 'p');
		this.message.className = 'ash-models-settings-empty';
		this.message.setAttribute('role', 'status');
		this.message.textContent = localize('sessions.settings.modelsLoading', 'Loading models…');
		this.status = h(document, 'p');
		this.status.className = 'ash-models-settings-status';
		this.status.setAttribute('role', 'alert');
		this.status.hidden = true;
		card.append(this.status, this.list, this.message);
		this._register(this.viewModel.onDidChange(() => {
			if (this.element.hidden) { return; }
			this.updateRows();
			this.fireItemCount();
		}));
		const updateHint = (): void => {
			const hint = accessibleView.getOpenAriaHint(AccessibilityVerbositySettingId.ChatModelConfiguration);
			const target = this.searchInput?.inputElement ?? this.element;
			if (hint) { target.setAttribute('aria-description', hint); }
			else { target.removeAttribute('aria-description'); }
		};
		updateHint();
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AccessibilityVerbositySettingId.ChatModelConfiguration)) { updateHint(); }
		}));
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 110, name: `chat-models-${type}-${createUuid()}`,
				getProvider: () => {
					const focused = document.activeElement;
					if (this.element.hidden || !this.element.isConnected || !isHTMLElement(focused) || !this.element.contains(focused)) { return undefined; }
					return new AccessibleContentProvider(AccessibleViewProviderId.ChatModelConfiguration, { type },
						() => type === AccessibleViewType.Help ? this.getHelp() : this.getAccessibleContent(),
						() => { if (focused.isConnected) { focused.focus(); } else { this.focusSearch(); } },
						AccessibilityVerbositySettingId.ChatModelConfiguration);
				},
			}));
		}
		this._register(toDisposable(() => { this.element.remove(); }));
	}

	private createSearch(document: Document): { input: InputBox; completions: HTMLElement; } {
		const searchRow = h(document, 'div');
		searchRow.className = 'ash-models-settings-search-row';
		this.element.append(searchRow);
		const input = this._register(new InputBox(searchRow, {
			inputBoxStyles: defaultInputBoxStyles,
			type: 'search', presentation: 'field',
			ariaLabel: localize('models.catalog.search', 'Search models'),
			placeholder: localize('models.catalog.searchPlaceholder', 'Search model name or ID'),
		}));
		input.inputElement.setAttribute('role', 'combobox');
		input.inputElement.setAttribute('aria-autocomplete', 'list');
		const completions = h(document, 'div');
		completions.className = 'ash-model-search-completions';
		completions.id = `model-search-${createUuid()}`;
		completions.setAttribute('role', 'listbox');
		completions.setAttribute('aria-label', localize('models.catalog.suggestions', 'Model search suggestions'));
		completions.hidden = true;
		searchRow.append(completions);
		this._register(addDisposableListener(completions, 'mousedown', event => event.preventDefault()));
		this._register(addDisposableListener(completions, 'click', event => {
			const option = (event.target as HTMLElement).closest('[role="option"]');
			if (option) { this.acceptCompletion([...completions.children].indexOf(option)); }
		}));
		input.inputElement.setAttribute('aria-controls', completions.id);
		input.inputElement.setAttribute('aria-expanded', 'false');
		this._register(addDisposableListener(input.inputElement, 'blur', () => this.hideCompletions()));
		this._register(addDisposableListener(input.inputElement, 'keydown', event => {
			if (!completions.hidden && this.completionValues.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
				event.preventDefault(); event.stopPropagation();
				this.completionIndex = this.completionIndex < 0
					? event.key === 'ArrowDown' ? 0 : this.completionValues.length - 1
					: (this.completionIndex + (event.key === 'ArrowDown' ? 1 : -1) + this.completionValues.length) % this.completionValues.length;
				this.updateCompletionFocus();
				return;
			}
			if (!completions.hidden && event.key === 'Enter' && this.completionIndex >= 0) {
				event.preventDefault(); event.stopPropagation(); this.acceptCompletion(this.completionIndex); return;
			}
			if (!completions.hidden && event.key === 'Escape') {
				event.preventDefault(); event.stopPropagation(); this.hideCompletions(); return;
			}
			if (event.key === 'Escape' && input.value) {
				event.preventDefault();
				event.stopPropagation();
				this.clearSearch();
			}
		}));
		this._register(input.onDidChange(value => {
			this.viewModel.filter(value);
			this.updateCompletions();
		}));
		return { input, completions };
	}

	public get itemCount(): number { return this.count; }
	/** Provider status rows also count as results for the surrounding Settings search. */
	public get hasResults(): boolean { return this.shownElements.length > 0; }
	public get catalogItems(): readonly ModelSettingItem[] {
		return this.shownItems.length ? this.shownItems : [{
			kind: 'control', id: 'models.catalog.widget', title: localize('sessions.settings.chatModels', 'Chat models'),
			description: '', element: this.anchor,
		}];
	}
	public get activeProviderId(): string | undefined {
		return this.host.isSearching?.() ? undefined : this.providerSelection;
	}

	private get providerSelection(): string | undefined { return this.selectedProvider ?? this.providerOptions[0]?.id; }

	public get providerTabs(): ProviderTabs | undefined {
		const provider = this.providerSelection;
		if (provider === undefined) return undefined;
		return {
			kind: 'tabs', id: 'providers', label: localize('models.catalog.providers', 'Model providers'), value: providerTabId(provider),
			options: this.providerOptions.map(({ id, label }) => ({ id: providerTabId(id), label })),
			setValue: tab => {
				const provider = this.providerOptions.find(({ id }) => providerTabId(id) === tab)?.id;
				if (provider !== undefined) this.selectProvider(provider);
			},
		};
	}

	public selectProvider(provider: string): void {
		if (provider === this.selectedProvider || !this.providerOptions.some(option => option.id === provider)) return;
		this.selectedProvider = provider;
		this.updateRows(true);
		this.fireItemCount();
		this.providersChanged.fire();
	}

	public focusSearch(): void {
		if (this.searchInput) this.searchInput.focus();
		else this.element.focus({ preventScroll: true });
	}
	public search(filter: string, options: { readonly focus?: boolean; } = {}): void {
		if (!this.searchInput) return;
		if (options.focus !== false) this.focusSearch();
		this.searchInput.value = filter;
	}
	public clearSearch(): void { this.search(''); }
	public setVisible(visible: boolean): void {
		if (this.element.hidden === !visible) { return; }
		this.element.hidden = !visible;
		if (visible) { this.viewModel.resetModelOrder(); }
	}

	private fireItemCount(): void {
		if (this.reportedCount === this.count) { return; }
		this.reportedCount = this.count;
		this.changed.fire(this.count);
	}

	public render(): void {
		if (this.viewModel.shouldRefilter()) { this.viewModel.filter(this.searchInput?.value ?? ''); }
		this.updateRows();
		if (!this.loaded && !this.loading) { void this.load(); }
	}

	public getHelp(): string {
		if (this.host.useProviderTabs) {
			return localize('models.catalog.providerTabsHelp', 'Use Left and Right Arrow to move between provider tabs, then Enter or Space to show that provider’s models, API keys, and subscriptions. Use New provider beside Refresh model list to add a provider. Manage those providers on the Custom tab. The list initially shows up to five models. Use View all or View less below the list to expand or collapse it. Model switches control which models appear in the model picker. Focus a switch and use <keybinding:workbench.action.showHover> to read model details. Use Settings search in the sidebar to find models by name or ID. Refresh model list keeps the selected provider and list expansion.');
		}
		return localize('models.catalog.managementHelp', 'The Model list card initially shows the first five models. Use View all to expand the list and View less to collapse it. Search always shows all matching models. When you enter Models settings, enabled models appear first, with catalog order preserved within each group. The order stays fixed while you change switches, search, expand or collapse the list. Re-enter Models settings to sort by the current enabled state. Search matches names and IDs, including word prefixes and camel-case initials. Use @provider: followed by a connection ID or quoted provider name to filter providers, and @capability:vision, @capability:tools or @capability:agent to require explicitly supported capabilities. Type @ for suggestions; use Up and Down then Enter to insert a filter. Escape dismisses suggestions before clearing the search. Model switches control individual picker visibility; Space toggles the focused switch. Models that support context switching show a capacity text button beside their name. It shows the usable input capacity after output and safety reservations, independently of the compaction threshold. Context size saves automatically for this model. Use Enter or Space to switch between default and extended context; the value updates after saving. Use Tab to reach the controls. Configure model reveals the custom model editor. Use account management for subscription sign-in and sign-out. Hover a model switch or focus it and use <keybinding:workbench.action.showHover> for its full description, capabilities, source and reference prices; Accessible View also includes this information. Tool calling and Multi-step Agent workflows are independent; unknown is not unsupported. Reference prices retain currency, tier, region, input interval and review date; they do not describe subscription bills. Use Tab and Shift+Tab to move between controls. The API keys section manages provider credentials, endpoints, and custom models.')
			+ '\n' + localize('models.catalog.refreshHelp', 'Use Refresh model list to reload the catalog. The model search and list expansion are preserved.');
	}

	public getAccessibleContent(): string {
		return this.shownElements.map(element => {
			const row = this.rows.find(row => row.element === element);
			if (!row) {
				return element.textContent ?? '';
			}
			const model = row.entry.model;
			return `${model.displayName}, ${model.model.provider}/${model.model.model}, ${model.hidden ? localize('models.provider.disabled', 'Disabled') : localize('models.provider.enabled', 'Enabled')}, ${modelMetadata(model).join(', ')}`;
		}).join('\n') || this.message.textContent || '';
	}


	public get isLoading(): boolean { return this.loading; }

	public async refresh(): Promise<void> {
		await this.load(true);
	}

	private async load(reloadCatalog = false): Promise<void> {
		if (this.loading) { return; }
		this.loading = true;
		this.loadingChanged.fire();
		try {
			await this.viewModel.refresh(reloadCatalog);
			this.loaded = true;
			if (reloadCatalog && !this.isDisposed && !this.element.hidden) {
				status(localize('models.catalog.refreshed', 'Model list refreshed.'));
			}
		} catch (error) {
			if (this.isDisposed || this.element.hidden) { return; }
			if (error instanceof SecretStorageError && this.host.onStorageError) { this.host.onStorageError(error); }
			else { this.notifications.error(localize('sessions.settings.modelsLoadFailed', 'Could not load models.')); }
		} finally {
			this.loading = false;
			this.loadingChanged.fire();
			if (!this.isDisposed && !this.element.hidden) { this.updateRows(); this.fireItemCount(); }
		}
	}

	private updateRows(providerChanged = false): void {
		if (this.host.useProviderTabs) {
			const options = [...this.viewModel.getCatalogProviders(this.providerOptions).filter(({ id }) => !id.startsWith('custom-')),
			{ id: customProvidersTab, label: localize('models.catalog.customProviders', 'Custom') }];
			if (!equals(this.providerOptions, options)) {
				const previousProvider = this.providerSelection;
				this.providerOptions = options;
				if (this.selectedProvider !== undefined && !options.some(option => option.id === this.selectedProvider)) {
					this.selectedProvider = undefined;
				}
				if (options[0].id !== customProvidersTab) this.selectedProvider ??= options[0].id;
				providerChanged ||= previousProvider !== this.providerSelection;
				this.providersChanged.fire();
			}
		}
		const entries = this.viewModel.viewModelEntries;
		const previous = new Map(this.rows.map(row => [row.entry.id, row]));
		const modelEntries = entries.filter((entry): entry is ILanguageModelEntry => entry.type === 'model');
		const ids = new Set(entries.map(entry => entry.id));
		for (const [id] of this.resources) {
			if (!ids.has(id)) { this.resources.deleteAndDispose(id); }
		}
		this.rows = modelEntries.map(entry => {
			const existing = previous.get(entry.id);
			if (existing && equals(existing.entry, entry)) {
				existing.toggle.checked = !entry.model.hidden;
				return existing;
			}
			const row = existing ?? this.createRow(entry, entry.id);
			if (!existing || existing.entry.model.displayName !== entry.model.displayName || !equals(existing.entry.modelNameMatches, entry.modelNameMatches)) {
				row.nameLabel.setLabel(entry.model.displayName, undefined, { matches: entry.modelNameMatches });
			}
			row.entry = entry;
			const actions = this.modelActions(entry.model);
			const restoreFocus = actions.length === 0 && row.details.contains(row.element.ownerDocument.activeElement);
			if (row.details.hidden !== (actions.length === 0)) { row.details.hidden = actions.length === 0; }
			this.updateModelOptions(row, actions);
			if (restoreFocus) { row.toggle.focus(); }
			if (row.element.title !== entry.model.displayName) { row.element.title = entry.model.displayName; }
			const label = localize('sessions.settings.modelVisibility', 'Show {0} in model picker', entry.model.displayName);
			if (row.toggle.input.getAttribute('aria-label') !== label) { row.toggle.setAriaLabel(label); }
			row.toggle.checked = !entry.model.hidden;
			return row;
		});
		const settingsSearch = this.host.isSearching?.() === true;
		const provider = this.activeProviderId;
		const shown = this.rows
			.filter(row => {
				const id = row.entry.model.model.provider;
				return provider === undefined || (provider === customProvidersTab ? id.startsWith('custom-') : getModelSettingsProviderId(id) === provider);
			})
			.sort((a, b) => a.entry.order - b.entry.order)
			.flatMap(({ entry, element }): ModelSettingItem[] => {
				const { model } = entry;
				const id = `models.catalog.${encodeURIComponent(model.model.provider)}/${encodeURIComponent(model.model.model)}`;
				const keywords = modelSearchKeywords(model);
				return this.host.matches?.(model, id, keywords) === false ? [] : [{ kind: 'control', id, title: model.displayName, description: '', keywords, element }];
			});
		const isSearching = !!this.searchInput?.value.trim() || settingsSearch;
		const canExpand = !isSearching && shown.length > 5;
		const inlineExpansion = canExpand && !this.host.useProviderTabs;
		const visible = canExpand && !this.isExpanded ? shown.slice(0, 5) : shown;
		const desired = visible.map(row => row.element);
		const focused = this.element.ownerDocument.activeElement;
		const hadModelFocus = this.list.contains(focused);
		if (canExpand) {
			const label = this.isExpanded ? localize('models.catalog.viewLess', 'View less') : localize('models.catalog.viewAll', 'View all');
			if (this.expansionButton.label !== label) { this.expansionButton.label = label; }
			this.expansionButton.element.setAttribute('aria-expanded', String(this.isExpanded));
			if (inlineExpansion) desired.push(this.expansionButton.element);
		}
		if (this.host.useProviderTabs) {
			const button = this.expansionButton.element;
			if (canExpand && button.parentElement !== this.element) this.element.append(button);
			if (!canExpand && button.parentElement === this.element) {
				button.remove();
				if (focused === button) this.focusSearch();
			}
		}
		const titles = visible.map(row => row.title);
		if (inlineExpansion) titles.push(this.expansionButton.label);
		const rowsChanged = desired.length !== this.shownElements.length
			|| desired.some((element, index) => element !== this.shownElements[index] || titles[index] !== this.shownTitles[index]);
		this.shownTitles = titles;
		this.shownElements = desired;
		this.shownItems = visible;
		if (inlineExpansion) this.shownItems = [...this.shownItems, {
			kind: 'control', id: 'models.catalog.expand', title: this.expansionButton.label,
			description: '', element: this.expansionButton.element,
		}];

		this.count = shown.length;
		if (this.list.hidden !== (shown.length === 0)) { this.list.hidden = shown.length === 0; }
		const failure = entries.find((entry): entry is IStatusEntry => isStatusEntry(entry) && !entry.provider);
		const hidden = !failure && shown.length > 0;
		if (this.message.hidden !== hidden) { this.message.hidden = hidden; }
		const role = failure ? 'alert' : 'status';
		if (this.message.getAttribute('role') !== role) { this.message.setAttribute('role', role); }
		const message = failure?.message ?? (this.loaded
			? this.viewModel.getConfiguredVendors().length ? localize('models.catalog.noMatches', 'No models found.') : localize('sessions.settings.noModels', 'No models available.')
			: localize('sessions.settings.modelsLoading', 'Loading models…'));
		if (this.message.textContent !== message) { this.message.textContent = message; }
		if (rowsChanged || providerChanged) {
			this.rowsChanged.fire();
			if (hadModelFocus && !this.list.contains(focused)) {
				if (canExpand) this.expansionButton.focus();
				else this.focusSearch();
			}
		}
	}

	private async runOperation(button: Button, operation: () => Promise<void>, failureMessage = localize('models.catalog.savePreferencesFailed', 'Could not save model preferences.')): Promise<void> {
		if (this.pendingOperations.has(button)) { return; }
		// Keep focus and the rest of the catalog usable while this control saves.
		this.pendingOperations.add(button);
		button.element.setAttribute('aria-busy', 'true');
		if (!this.status.hidden) { this.status.hidden = true; }
		try { await operation(); }
		catch { if (!this.isDisposed) { this.reportWriteError(failureMessage); } }
		finally {
			this.pendingOperations.delete(button);
			button.element.removeAttribute('aria-busy');
		}
	}

	private hideCompletions(): void {
		if (!this.completions || !this.searchInput) return;
		this.completions.hidden = true;
		this.searchInput.inputElement.setAttribute('aria-expanded', 'false');
		this.searchInput.inputElement.removeAttribute('aria-activedescendant');
		this.completionIndex = -1;
	}

	private updateCompletions(): void {
		if (!this.completions || !this.searchInput) return;
		const token = /(?:^|\s)(@[^\s]*)$/u.exec(this.searchInput.value)?.[1];
		if (!token || this.element.ownerDocument.activeElement !== this.searchInput.inputElement) { this.hideCompletions(); return; }
		const normalizedToken = token.replaceAll('"', '').toLowerCase();
		this.completionValues = [...SEARCH_SUGGESTIONS.CAPABILITIES, ...this.viewModel.getVendors().map(vendor => `@provider:"${vendor.vendor}"`)].filter(value => {
			const normalized = value.replaceAll('"', '').toLowerCase();
			return normalized.startsWith(normalizedToken) && normalized !== normalizedToken;
		});
		this.searchInput.inputElement.removeAttribute('aria-activedescendant');
		this.completions.replaceChildren();
		for (const [index, value] of this.completionValues.entries()) {
			const option = h(this.element.ownerDocument, 'div');
			option.id = `${this.completions.id}-${index}`;
			option.setAttribute('role', 'option');
			option.textContent = value;
			this.completions.append(option);
		}
		this.completionIndex = -1;
		this.completions.hidden = this.completionValues.length === 0;
		this.searchInput.inputElement.setAttribute('aria-expanded', String(!this.completions.hidden));
	}

	private updateCompletionFocus(): void {
		if (!this.completions || !this.searchInput) return;
		for (const [index, option] of [...this.completions.children].entries()) {
			option.classList.toggle('active', index === this.completionIndex);
			option.setAttribute('aria-selected', String(index === this.completionIndex));
		}
		this.searchInput.inputElement.setAttribute('aria-activedescendant', `${this.completions.id}-${this.completionIndex}`);
		const active = this.completions.children[this.completionIndex] as HTMLElement;
		const top = active.offsetTop - this.completions.offsetTop;
		this.completions.scrollTop = Math.max(top + active.offsetHeight - this.completions.clientHeight, Math.min(top, this.completions.scrollTop));
	}

	private acceptCompletion(index: number): void {
		const value = this.completionValues[index];
		if (value && this.searchInput) { this.search(this.searchInput.value.replace(/@[^\s]*$/u, () => value)); }
		this.hideCompletions();
	}

	private reportWriteError(message = localize('sessions.settings.modelSaveFailed', 'Could not save model visibility.')): void {
		if (this.isDisposed || this.element.hidden) { return; }
		this.status.textContent = message;
		this.status.hidden = false;
		this.notifications.error(this.status.textContent);
	}

	private menuAction(id: string, label: string, run: () => unknown): IAction {
		return { id, label, tooltip: '', enabled: true, run };
	}

	private modelActions(model: ILanguageModel): IAction[] {
		const actions: IAction[] = [];
		const connection = model.source?.connectionId ?? model.provider.vendor.connection ?? model.model.provider;
		if (this.host.onConfigure && connection.startsWith('custom-')) {
			actions.push(this.menuAction('configureModel', localize('models.catalog.configureModel', 'Configure model'), () => this.host.onConfigure!(connection, model.model.model)));
		}
		return actions;
	}

	private updateContextButton(row: ModelRow): void {
		const model = row.entry.model;
		const available = model.usableContextWindow;
		if (model.longContext === null || available == null) {
			const restoreFocus = row.contextButton.value?.hasFocus();
			row.contextButton.clear();
			if (restoreFocus) { row.toggle.focus(); }
			return;
		}
		let button = row.contextButton.value;
		if (!button) {
			button = new Button(row.content, {
				...defaultButtonStyles, label: '', presentation: 'quiet', size: 'small',
				onClick: () => {
					void this.runOperation(button!, () => this.models.setModelPreferences(row.entry.model.model, { longContext: !row.entry.model.longContext }));
				},
			});
			button.element.classList.add('ash-model-context-button');
			const values = h(row.element.ownerDocument, 'span');
			values.className = 'ash-model-context-values';
			values.setAttribute('aria-hidden', 'true');
			for (const mode of ['default', 'extended']) {
				const value = h(row.element.ownerDocument, 'span');
				value.className = `ash-model-context-${mode}`;
				values.append(value);
			}
			button.element.append(values);
			row.contextButton.value = button;
		}
		// Both faces reserve the same space; only confirmed catalog values enter the flip.
		const value = button.element.querySelector(model.longContext ? '.ash-model-context-extended' : '.ash-model-context-default')!;
		const valueLabel = getModelConfigValueLabel(available);
		if (value.textContent !== valueLabel) { value.textContent = valueLabel; }
		if (button.element.getAttribute('aria-pressed') !== String(model.longContext)) { button.checked = model.longContext; }
		const label = localize('models.catalog.contextButtonFor', 'Context size for {0}', model.displayName);
		if (button.element.getAttribute('aria-label') !== label) { button.element.setAttribute('aria-label', label); }
		const description = model.longContext
			? localize('models.catalog.contextButtonDefault', '{0} input tokens available under the current budget. Switch to default context.', available.toLocaleString())
			: localize('models.catalog.contextButtonExtended', '{0} input tokens available under the current budget. Switch to extended context.', available.toLocaleString());
		if (button.element.getAttribute('aria-description') !== description) {
			button.element.setAttribute('aria-description', description);
			button.setTitle(description);
		}
	}

	private updateModelOptions(row: ModelRow, actions: readonly IAction[]): void {
		this.updateContextButton(row);
		const ids = new Set(actions.map(action => action.id));
		for (const [id] of row.commands) { if (!ids.has(id)) { row.commands.deleteAndDispose(id); } }
		for (const action of actions) {
			let button = row.commands.get(action.id);
			if (!button) {
				button = new Button(row.details, {
					...defaultButtonStyles, label: action.label, presentation: 'secondary', onClick: () => {
						void this.runOperation(button!, async () => { await this.modelActions(row.entry.model).find(current => current.id === action.id)?.run(); });
					}
				});
				row.commands.set(action.id, button);
			}
		}
	}

	private createRow(entry: ILanguageModelEntry, id: string): ModelRow {
		const resources = new DisposableStore();
		this.resources.set(id, resources);
		const document = this.element.ownerDocument;
		const element = h(document, 'div');
		element.className = 'ash-models-settings-model-row ash-model-context-inline';
		element.title = entry.model.displayName;
		const copy = h(document, 'span');
		copy.className = 'ash-models-settings-model-copy';
		const name = h(document, 'span');
		const nameLabel = resources.add(new IconLabel(name, { label: entry.model.displayName }));
		copy.append(name);
		const content = h(document, 'div');
		content.className = 'ash-models-settings-model-content';
		content.append(copy);
		element.append(content);
		const toggle = resources.add(new Switch(element, {
			...defaultToggleStyles,
			ariaLabel: localize('sessions.settings.modelVisibility', 'Show {0} in model picker', entry.model.displayName),
			checked: !entry.model.hidden,
		}));
		const details = h(document, 'div');
		details.className = 'ash-model-details';
		details.id = `model-settings-${createUuid()}`;
		details.hidden = true;
		element.append(details);
		const row: ModelRow = {
			entry, element, name, nameLabel, toggle, content, details,
			contextButton: resources.add(new MutableDisposable<Button>()),
			commands: resources.add(new DisposableMap<string, Button>()),
		};
		const hoverContent = resources.add(new MutableDisposable<IRenderedMarkdown>());
		// Native switches own Space; the hover's focus listeners already expose the description.
		resources.add(getHoverDelegate().setupDelayedHover(toggle.input, () => {
			const rendered = renderMarkdown(getModelHoverContent(row.entry.model), { ownerDocument: document });
			hoverContent.value = rendered;
			return { content: rendered.element };
		}));
		resources.add(addDisposableListener(toggle.input, 'focus', () => { this.viewModel.selectedEntry = row.entry; }));
		resources.add(toggle.onDidChange(() => {
			const focused = element.contains(document.activeElement);
			toggle.busy = true;
			this.status.hidden = true;
			void this.viewModel.toggleModelHidden(row.entry).catch(() => {
				if (this.isDisposed || resources.isDisposed) { return; }
				this.reportWriteError();
			}).finally(() => {
				if (this.isDisposed || resources.isDisposed) { return; }
				toggle.busy = false;
				this.updateRows();
				if (focused && !this.element.hidden && element.isConnected && document.activeElement === document.body) { toggle.focus(); }
			});
		}));
		return row;
	}
}
