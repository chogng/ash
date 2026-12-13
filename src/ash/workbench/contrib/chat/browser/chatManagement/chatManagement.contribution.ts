import type { SettingsCompositionItem, SettingsCompositionModel, SettingsSectionContext } from '../../../preferences/browser/settingsTree.js';
import { registerSettingsSection, type SettingsHost, type SettingsSectionContribution, SettingsSearchQuery } from '../../../preferences/browser/settingsTreeModels.js';
import { ILanguageModelsService } from '../../common/languageModels.js';
import { MANAGE_CHAT_COMMAND_ID, MODELS_SETTINGS_SECTION } from '../../common/constants.js';
import { addDisposableListener, getWindow, h } from '../../../../../base/browser/dom.js';
import { createUuid } from '../../../../../base/common/uuid.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW, type CustomModelProvider, type ModelProviderApiFormat, type ModelProviderConnectionTestResult } from '../../../../../platform/models/common/agentModels.js';
import type { ManagementFormField, ManagementFormModel, ManagementTableCell } from '../../../../services/management/common/managementForms.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { Disposable, DisposableStore, DisposableMap, toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { localize, localize2 } from '../../../../../nls.js';
import { type ModelProviderCredentialStatus } from '../../../../services/chat/common/chatService.js';
import { ChatModelsWidget, customProvidersTab } from './chatModelsWidget.js';
import type { ModelCatalogEntry } from '../../../../services/chat/common/modelCatalog.js';
import { ISecretStorageStatusService, SecretStorageError, secretStorageStateMessage, type SecretStorageState, type SecretStorageMode } from '../../../../../platform/secrets/common/secrets.js';

import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { Keybinding, logicalKey } from '../../../../../base/common/keybindings.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';

// The catalog handles these shortcuts on its rows.
for (const keybinding of [Keybinding.single(logicalKey('a', { primaryKey: true })), Keybinding.single(logicalKey('F10', { shiftKey: true }))]) {
	KeybindingsRegistry.registerKeybindingPassThrough({ keybinding, when: ContextKeyExpr.has('ashChatModelsRowFocus'), priority: KeybindingWeight.WorkbenchContrib + 100 });
}

registerAction2(class ManageLanguageModels extends Action2 {
	constructor() {
		super({ id: MANAGE_CHAT_COMMAND_ID, title: localize2('openAiManagement', 'Manage Models'), f1: true });
	}

	public override async run(accessor: ServicesAccessor, searchQuery?: unknown): Promise<void> {
		if (searchQuery !== undefined && typeof searchQuery !== 'string') { throw new TypeError('Model search must be a string'); }
		await accessor.get(IPreferencesService).openSettings({
			section: MODELS_SETTINGS_SECTION,
			sectionQuery: searchQuery ?? '',
			focusSearch: true,
			jsonEditor: false,
		});
	}
});

/** Model and credential rows shared by Workbench and Sessions; the host owns navigation and search. */
export class LanguageModelSettings extends Disposable implements SettingsCompositionModel {
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private readonly reveal = this._register(new Emitter<void>());
	public readonly onDidRequestReveal = this.reveal.event;
	private readonly document: Document;
	private readonly providerPanel: HTMLElement | undefined;
	private connectionError = '';
	private storageMessage = '';
	private storageMode: SecretStorageMode | undefined;
	private storageAvailable = false;
	private storageCanAuthorize = false;
	private authorizingStorage = false;
	private readonly providerFocus = this._register(new Emitter<string>());
	private readonly storageFocus = this._register(new Emitter<string>());
	private readonly apiProviders = this._register(new DisposableMap<string, ApiProviderSettingsModel>());
	private apiElements: readonly ApiProviderSettingsModel[] = [];
	private subscriptionStatus = '';
	private subscriptions: readonly { readonly id: string; readonly title: string; readonly description: string; }[] = [];
	private readonly modelsWidget: ChatModelsWidget;
	private readonly catalogHeading: Extract<SettingsCompositionItem, { kind: 'form'; }>['model'];
	private projecting = false;
	private catalogQuery = new SettingsSearchQuery('');
	private readonly customProviderSubscriptions = this._register(new DisposableMap<string, IDisposable>());
	private readonly customProviders = this._register(new DisposableMap<string, ProviderSettingsModel>());
	private visible = false;
	private apiLoadVersion = 0;
	/** Render key for the last applied connection and credential observation. */
	private connectionState: string | undefined;
	public readonly loadForSearch = true;
	public readonly sectionSearch = {
		search: (query: string): void => this.modelsWidget.search(query, { focus: false }),
		focus: (): void => this.modelsWidget.focusSearch(),
	};

	constructor({ container, host }: Pick<SettingsSectionContext, 'container' | 'host'>, @ILanguageModelsService private readonly languageModels: ILanguageModelsService, @ISecretStorageStatusService private readonly secretStorage: ISecretStorageStatusService, @IInstantiationService private readonly instantiation: IInstantiationService, @INotificationService private readonly notifications: INotificationService, @ICommandService private readonly commands: ICommandService) {
		super();
		this.document = container.ownerDocument;
		if (host === 'sessions') {
			this.providerPanel = h(this.document, 'div', {
				className: 'ash-models-settings-provider-panel',
				attributes: { id: `models-provider-panel-${createUuid()}` },
			});
		}
		this.modelsWidget = this._register(instantiation.createInstance(ChatModelsWidget, this.document, {
			useProviderTabs: host === 'sessions',
			matches: (entry: ModelCatalogEntry, id: string, keywords: readonly string[]) => this.catalogQuery.matches({ id, title: entry.displayName, description: '', keywords }),
			isSearching: () => !this.catalogQuery.isEmpty,
			onStorageError: this.providerPanel ? undefined : (error: SecretStorageError) => {
				this.connectionState = undefined;
				this.updateStorageStatus({ status: error.status, mode: this.storageMode });
			},
			onConfigure: (connection: string, model?: string) => this.configure(connection, model),
		}));
		const widget = this.modelsWidget;
		const settings = this;
		this.catalogHeading = {
			categoryId: MODELS_SETTINGS_SECTION, itemId: 'models.catalog.actions', groupId: null, description: '',
			get title() { return localize('models.catalog.listTitle', 'Model list'); },
			get help() { return widget.getHelp(); },
			get accessibleContent() {
				return settings.providerPanel
					? [widget.getAccessibleContent(), settings.connectionAccessibleContent()].filter(Boolean).join('\n\n')
					: widget.getAccessibleContent();
			},
			get ariaBusy() { return widget.isLoading; },
			get fields(): readonly ManagementFormField[] {
				const providers = widget.providerTabs;
				return [...(providers ? [providers] : []), {
					id: 'refresh', kind: 'action', presentation: 'heading', label: localize('models.catalog.refresh', 'Refresh model list'),
					icon: Lxicon.refresh, iconOnly: true, tone: 'quiet', enabled: !widget.isLoading, run: () => settings.refresh(),
				}];
			},
			onDidChange: Event.any(widget.onDidChangeLoading, widget.onDidChangeProviderTabs),
		};
		this.modelsWidget.setVisible(false);
		this._register(this.modelsWidget.onDidChangeRows(() => {
			// Updating the query during tree projection already returns the new rows.
			if (!this.projecting) this.changed.fire();
		}));
		this.subscriptionStatus = localize('models.connections.loading', 'Loading subscription accounts…');
		this._register(this.languageModels.onDidChangeModels(() => {
			if (!this.visible) { return; }
			void this.loadApiConnections(++this.apiLoadVersion);
		}));
		this._register(addDisposableListener(getWindow(container), 'focus', () => {
			if (!this.visible || !this.storageMessage || this.authorizingStorage) { return; }
			void this.loadApiConnections(++this.apiLoadVersion);
			this.modelsWidget.render();
		}));
		this._register(toDisposable(() => { this.apiLoadVersion++; }));
	}

	public getItems(query: SettingsSearchQuery): readonly SettingsCompositionItem[] {

		if (query.key !== this.catalogQuery.key) {
			this.catalogQuery = query;
			this.projecting = true;
			try { this.modelsWidget.render(); }
			finally { this.projecting = false; }
		}
		const providerId = this.modelsWidget.activeProviderId;
		const providerNode = (model: ApiProviderSettingsModel | ProviderSettingsModel, id: string) => ({
			kind: 'form' as const, model, transient: true, visible: providerId === undefined || providerId === id,
		});
		const customNodes = [...this.customProviders].reverse().map(([, provider]) => providerNode(provider, customProvidersTab));
		const providerNodes = this.apiElements.map(provider => providerNode(provider, provider.providerId));
		const showStorage = !!this.storageMessage;
		const showStatus = !!this.connectionError || (!this.providerPanel && !this.apiElements.length && !showStorage);
		const apiTitle = () => this.providerPanel ? localize('models.providers.customTitle', 'Custom providers') : localize('models.connections.api', 'API keys');
		const apiForms: readonly SettingsCompositionItem[] = [
			...(showStorage ? [this.connectionForm('models.credentials.storage', () => localize('models.keys.title', 'API key'), () => [
				{ id: 'status', kind: 'status', text: this.storageMessage },
				{
					id: 'authorize', kind: 'action', label: localize('credentials.storage.authorize', 'Authorize system keyring'),
					enabled: this.storageCanAuthorize && !this.authorizingStorage, hidden: !this.storageCanAuthorize,
					run: () => this.authorizeStorage()
				},
			], { hideTitle: true, focus: this.storageFocus.event, description: () => this.storageMessage })] : []),
			...customNodes,
			...providerNodes,
			...(providerId === customProvidersTab && !customNodes.length && !showStorage && !showStatus ? [this.connectionForm('models.providers.custom.status', apiTitle,
				() => [{ id: 'status', kind: 'status', text: localize('models.providers.noCustom', 'No custom providers.') }], { hideTitle: true })] : []),
			...(showStatus ? [this.connectionForm('models.providers.status',
				apiTitle, () => [{ id: 'status', kind: 'status', text: this.providersStatus, error: !!this.connectionError }],
				{ hideTitle: true })] : []),
		];
		const apiHeading = this.connectionForm('models.providers.actions', apiTitle, () => this.providerPanel ? [] : [{
			id: 'add', kind: 'action', presentation: 'heading', label: localize('models.provider.new', 'New provider'), enabled: true,
			run: async () => this.addProvider(),
		}], {
			focus: this.providerFocus.event,
			accessibleContent: () => this.connectionAccessibleContent(),
			children: this.providerPanel ? apiForms : undefined,
		});
		const children: readonly SettingsCompositionItem[] = [
			{
				kind: 'group',
				group: { kind: 'group', id: 'models.catalog', title: this.catalogHeading.title, description: '', hideHeading: true },
				children: [{
					kind: 'form', model: this.catalogHeading, editorToolbar: this.providerPanel && { tabPanel: this.providerPanel },
				}, {
					kind: 'group',
					group: { kind: 'group', id: 'models.catalog.rows', title: this.catalogHeading.title, description: '' },
					frame: { outer: this.modelsWidget.element, items: this.modelsWidget.list },
					children: this.modelsWidget.catalogItems,
				}],
			},
			...this.providerPanel ? [] : [this.subscriptionItems()],
			{
				kind: 'group',
				visible: !this.providerPanel || providerId === customProvidersTab || showStatus || customNodes.some(node => node.visible),
				group: { kind: 'group', id: 'models.providers', hideHeading: true, title: apiTitle(), description: '' },
				children: this.providerPanel ? [apiHeading] : [apiHeading, ...apiForms],
			},
		];
		const panel = this.providerPanel;
		if (!panel) return children;
		return [{
			kind: 'group',
			group: { kind: 'group', id: 'models.providerPanel', title: localize({ bundle: 'ash.settings', key: 'categories.models.label' }, 'Models'), description: '' },
			frame: { outer: panel, items: panel },
			children,
		}];
	}

	private connectionForm(id: string, title: () => string, fields: () => readonly ManagementFormField[], options?: {
		hideTitle?: boolean;
		description?: () => string;
		focus?: Event<string>;
		accessibleContent?: () => string;
		children?: readonly SettingsCompositionItem[];
	}): SettingsCompositionItem {
		const showConnectionStatus = !this.providerPanel;
		return {
			kind: 'form', transient: true, children: options?.children, model: {
				categoryId: MODELS_SETTINGS_SECTION, itemId: id, groupId: null, hideInnerTitle: options?.hideTitle,
				get title() { return title(); },
				get description() { return options?.description?.() ?? ''; },
				get help() { return showConnectionStatus ? languageModelConnectionHelp(true) : sessionsProviderHelp(); },
				get fields() { return fields(); },
				get accessibleContent() { return options?.accessibleContent?.(); },
				onDidRequestFieldFocus: options?.focus,
			},
		};
	}

	private subscriptionItems(): SettingsCompositionItem {
		const title = () => localize('models.connections.subscriptions', 'Subscriptions');
		const group = { kind: 'group' as const, id: 'models.subscriptions', title: title(), description: '' };
		return {
			kind: 'group', group: { ...group, hideHeading: true },
			children: [
				this.connectionForm('models.subscriptions.actions', title, () => [{
					id: 'manage', kind: 'action', presentation: 'heading', label: localize('models.connections.manageAccounts', 'Manage accounts'),
					enabled: true, run: () => this.manageAccounts(),
				}], { accessibleContent: () => this.connectionAccessibleContent() }),
				...(this.subscriptions.length
					? this.subscriptions.map(({ id }) => {
						const entry = () => this.subscriptions.find(row => row.id === id);
						return this.connectionForm(id, () => entry()?.title ?? '', () => [
							{ id: 'state', kind: 'report', label: '', blocks: [{ kind: 'paragraph', text: entry()?.description ?? '' }] },
						], { description: () => entry()?.description ?? '' });
					})
					: [this.connectionForm('models.subscriptions.status', title,
						() => [{ id: 'status', kind: 'status', text: this.subscriptionStatus }], { hideTitle: true })]),
			],
		};
	}

	private addProvider(): void {
		const id = `custom-${createUuid()}`;
		const card = this.instantiation.createInstance(ProviderSettingsModel, { id, name: '', baseUrl: '', apiFormat: 'responses', order: Date.now(), models: [] }, false, true);
		this.trackProvider(id, card);
		card.setCredentialStorageAvailable(this.storageAvailable);
		void card.initialize();
		this.changed.fire();
		card.focus();
	}

	public setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.modelsWidget.setVisible(visible);
		if (!visible) {
			this.apiLoadVersion++;
			return;
		}
		this.changed.fire();
		this.modelsWidget.render();
		void this.loadApiConnections(++this.apiLoadVersion);
	}

	private get providersStatus(): string {
		if (this.connectionError) { return this.connectionError; }
		return this.connectionState === undefined
			? localize('sessions.settings.apiLoading', 'Loading API keys…')
			: localize('sessions.settings.noApiConnections', 'No API key providers available.');
	}

	private async refresh(): Promise<void> {
		const version = this.apiLoadVersion;
		await this.modelsWidget.refresh();
		// An unchanged catalog does not emit a model change to retry a failed connection read.
		if (this.connectionError && this.visible && !this.isDisposed && version === this.apiLoadVersion) {
			await this.loadApiConnections(++this.apiLoadVersion);
		}
	}

	private trackProvider(id: string, card: ProviderSettingsModel): void {
		this.customProviders.set(id, card);
		const subscriptions = new DisposableStore();
		subscriptions.add(card.onDidDelete(() => this.forgetProvider(id)));
		subscriptions.add(card.onDidChangeTitle(() => this.changed.fire()));
		this.customProviderSubscriptions.set(id, subscriptions);
	}

	private async configure(connection: string, model?: string): Promise<void> {
		this.reveal.fire();
		await this.loadApiConnections(++this.apiLoadVersion);
		if (this.isDisposed || !this.visible) { return; }
		const card = this.customProviders.get(connection);
		if (card) {
			this.modelsWidget.selectProvider(customProvidersTab);
			await card.initialize();
			if (this.isDisposed || !this.visible) { return; }
			if (model) { card.focusModel(model); }
			else { card.focus(); }
			return;
		}
		const provider = this.apiProviders.get(connection);
		if (provider) { this.modelsWidget.selectProvider(provider.providerId); provider.focus(); return; }
		await this.commands.executeCommand('workbench.action.manageAccounts');
	}

	private async manageAccounts(): Promise<void> {
		try { await this.commands.executeCommand('workbench.action.manageAccounts'); }
		catch { if (!this.isDisposed) { this.notifications.error(localize('models.connections.manageFailed', 'Could not open account management.')); } }
	}

	private connectionAccessibleContent(): string {
		const providerId = this.modelsWidget.activeProviderId;
		const customProviders = providerId === undefined || providerId === customProvidersTab ? [...this.customProviders] : [];
		return [
			this.connectionError,
			this.storageMessage,
			...this.subscriptions.map(row => [row.title, row.description].filter(Boolean).join(', ')),
			...this.apiElements.filter(provider => providerId === undefined || provider.providerId === providerId).map(provider => [provider.title, provider.description].filter(Boolean).join(', ')),
			...customProviders.map(([, provider]) => [provider.title, provider.description].filter(Boolean).join(', ')),
		].filter(Boolean).join('\n\n');
	}

	private updateSubscriptions(providers: readonly ModelProviderCredentialStatus[], status: (provider: ModelProviderCredentialStatus) => string): void {
		const configured = providers.filter(provider => provider.access === 'subscription' && provider.configured);
		const reusedKimi = configured.find(provider => provider.connection === 'kimi-desktop');
		const ownedKimi = configured.find(provider => provider.connection === 'kimi-subscription');
		const kimi = reusedKimi?.ready || !ownedKimi?.ready ? reusedKimi ?? ownedKimi : ownedKimi;
		this.subscriptions = configured.flatMap(provider => {
			if (provider !== kimi && (provider === reusedKimi || provider === ownedKimi)) return [];
			return [{
				id: `models.subscriptions.${provider === kimi ? 'kimi' : provider.connection}`,
				title: provider === kimi ? 'Kimi' : provider.displayName,
				description: status(provider) || localize('models.connections.connected', 'Account connected'),
			}];
		});
		this.subscriptionStatus = localize('models.connections.none', 'No subscription accounts connected.');
	}

	private forgetProvider(id: string): void {
		const card = this.customProviders.get(id);
		const active = this.document.activeElement;
		const focused = card?.isDeleting || card && active?.closest<HTMLElement>('[data-settings-tree-item-id]')?.dataset.settingsTreeItemId === card.itemId;
		this.customProviderSubscriptions.deleteAndDispose(id);
		this.customProviders.deleteAndDispose(id);
		this.changed.fire();
		if (focused && this.visible) {
			if (this.providerPanel) this.modelsWidget.focusSearch();
			else this.providerFocus.fire('add');
		}
	}

	private createCustomProvider(provider: CustomModelProvider, keyConfigured: boolean | undefined): ProviderSettingsModel {
		const card = this.instantiation.createInstance(ProviderSettingsModel, provider, keyConfigured, false);
		this.trackProvider(provider.id, card);
		void card.initialize();
		return card;
	}

	private syncCustomProviders(custom: readonly CustomModelProvider[], connections?: ReadonlyMap<string, ModelProviderCredentialStatus>, status?: (provider: ModelProviderCredentialStatus) => string): void {
		const customIds = new Set(custom.map(provider => provider.id));
		for (const [id, card] of this.customProviders) {
			if (!customIds.has(id) && !card.isDraft) { this.forgetProvider(id); }
		}
		for (const provider of [...custom].sort((left, right) => left.order - right.order)) {
			const connection = connections?.get(provider.id);
			const configured = connections ? connection?.apiKeyConfigured ?? false : undefined;
			const description = connection && status ? status(connection) : '';
			const card = this.customProviders.get(provider.id) ?? this.createCustomProvider(provider, configured);
			if (connections) card.updateConnection(configured, description);
			else card.updateModelProvider(provider);
		}
	}

	private async loadApiConnections(version: number, authorizedState?: SecretStorageState): Promise<void> {
		const restoreStorageFocus = this.hasStorageFocus();
		let changed = false;
		try {
			// Sessions reads model declarations independently of credential storage.
			if (this.providerPanel) {
				const custom = await this.languageModels.listCustomModelProviders();
				if (version !== this.apiLoadVersion || this.isDisposed) return;
				const state = JSON.stringify(custom);
				if (state === this.connectionState) return;
				this.connectionError = '';
				this.connectionState = state;
				this.syncCustomProviders(custom);
				changed = true;
				return;
			}
			const catalog = await this.languageModels.listModelProviders();
			if (version !== this.apiLoadVersion || this.isDisposed) { return; }
			const storage = authorizedState ?? await this.secretStorage.readState();
			if (version !== this.apiLoadVersion || this.isDisposed) return;
			const available = storage.status === 'available' || storage.storageType === 'in-memory';
			const custom = available ? await this.languageModels.listCustomModelProviders() : [];
			if (version !== this.apiLoadVersion || this.isDisposed) return;
			// Discovery status belongs to the catalog; only connection fields affect these cards.
			const connections = catalog.map(({ connection, provider, access, displayName, configured, apiKeyPolicy, apiKeyConfigured, selection }) => ({
				connection, provider, access, displayName,
				configured: access === 'subscription' ? configured : undefined,
				apiKeyPolicy, apiKeyConfigured, selection,
			}));
			const state = JSON.stringify([connections, storage, custom]);
			if (state === this.connectionState) { return; }
			changed = true;
			const byConnection = new Map(catalog.map(provider => [provider.connection, provider]));
			const status = (provider: ModelProviderCredentialStatus): string => {
				switch (provider.selection?.type) {
					case 'selected': return localize('models.connections.selected', 'Profile default');
					case 'lowerPriority': {
						const connection = provider.selection.selectedConnection;
						return localize('models.connections.lowerPriority', 'Profile defaults to {0}', byConnection.get(connection)?.displayName ?? connection);
					}
					case 'credentialsNotReady': return localize('models.connections.credentialsNotReady', 'Credentials not ready');
					case 'disconnected': return localize('models.connections.disconnected', 'Signed out');
					case 'configurationRequired': return localize('models.connections.configurationRequired', 'Setup required');
					case undefined: return '';
				}
			};
			this.updateSubscriptions(catalog, status);
			this.updateStorageStatus(storage);
			if (!this.storageAvailable) {
				this.connectionState = state;
				return;
			}
			const providers = catalog.filter(provider => provider.access !== 'subscription' && provider.apiKeyPolicy !== 'unsupported' && provider.connection !== 'openai-compatible' && !provider.connection.startsWith('custom-'));
			if (version !== this.apiLoadVersion || this.isDisposed) return;
			this.syncCustomProviders(custom, byConnection, status);
			const ids = new Set(providers.map(provider => provider.connection));
			for (const [id] of this.apiProviders) {
				if (!ids.has(id)) this.apiProviders.deleteAndDispose(id);
			}
			this.apiElements = providers.map(provider => {
				const existing = this.apiProviders.get(provider.connection);
				if (existing) {
					existing.update(provider, status(provider));
					return existing;
				}
				const model = this.instantiation.createInstance(ApiProviderSettingsModel, provider, status(provider));
				this.apiProviders.set(provider.connection, model);
				return model;
			});
			this.connectionState = state;
		} catch (error) {
			if (version !== this.apiLoadVersion || this.isDisposed || isCancellationError(error)) { return; }
			changed = true;
			this.connectionState = undefined;
			if (!this.providerPanel && error instanceof SecretStorageError) {
				this.updateStorageStatus({ status: error.status, mode: this.storageMode });
				return;
			}
			// Keep mounted drafts, but don't allow credential edits against an unverified connection.
			if (!this.providerPanel) this.updateStorageStatus(undefined);
			this.connectionError = localize('models.connections.readFailed', 'Could not load model connections. Refresh the model list to try again.');
			this.subscriptionStatus = localize('models.connections.loadFailed', 'Could not load subscription accounts.');
		} finally {
			if (changed && version === this.apiLoadVersion && !this.isDisposed) {
				this.changed.fire();
				if (restoreStorageFocus && !this.storageCanAuthorize) {
					this.restoreStorageFocus();
				}
			}
		}
	}

	private updateStorageStatus(state: SecretStorageState | undefined): void {
		const available = state?.status === 'available' || state?.storageType === 'in-memory';
		this.connectionError = '';
		this.storageMode = state?.mode;
		this.storageAvailable = available;
		this.storageMessage = state ? secretStorageStateMessage(state) : '';
		this.storageCanAuthorize = state?.mode === 'encrypted' && (state.status === 'accessDenied' || state.status === 'unavailable');
		for (const provider of this.apiElements) provider.setCredentialStorageAvailable(available);
		for (const [, card] of this.customProviders) card.setCredentialStorageAvailable(available);
	}

	private async authorizeStorage(): Promise<void> {
		const restoreFocus = this.hasStorageFocus();
		if (this.authorizingStorage) return;
		this.authorizingStorage = true;
		this.changed.fire();
		try {
			// Only this action can request OS authorization. Discard checks started before it.
			this.apiLoadVersion++;
			const state = await this.secretStorage.authorizeAccess();
			if (!this.visible || this.isDisposed) { return; }
			await this.loadApiConnections(++this.apiLoadVersion, state);
			if (this.visible && !this.isDisposed) { this.modelsWidget.render(); }
		} catch (error) {
			if (!this.isDisposed) this.notifications.error(error instanceof Error ? error.message : String(error));
		} finally {
			if (!this.isDisposed) {
				this.authorizingStorage = false;
				this.changed.fire();
				if (restoreFocus && this.visible) { this.restoreStorageFocus(); }
			}
		}
	}

	private hasStorageFocus(): boolean {
		return Boolean(this.document.activeElement?.closest('[data-settings-tree-item-id="models.credentials.storage"]'));
	}

	private restoreStorageFocus(): void {
		// Never move focus away from another control the user reached during the check.
		if (this.document.activeElement !== this.document.body && !this.hasStorageFocus()) { return; }
		const providerId = this.modelsWidget.activeProviderId;
		const provider = this.apiElements.find(element => providerId === undefined || element.providerId === providerId);
		if (this.storageCanAuthorize) { this.storageFocus.fire('authorize'); }
		else if (this.storageAvailable && provider) { provider.focus(); }
		else if (providerId === undefined || providerId === customProvidersTab) { this.providerFocus.fire('add'); }
		else { this.modelsWidget.focusSearch(); }
	}

}

function sessionsProviderHelp(): string {
	return localize('models.providers.sessionsHelp', 'Manage model declarations here. Open API Keys to edit or delete a custom provider.');
}

function languageModelConnectionHelp(showConnectionStatus: boolean): string {
	return [
		localize('models.settings.help', 'The Model list card contains all models and their supported settings. When you enter Models settings, enabled models appear first, with catalog order preserved within each group. The order stays fixed while you change switches, search, expand or collapse the list. Re-enter Models settings to sort by the current enabled state. Use the controls in Subscriptions to sign in or sign out. The API keys section manages keys and custom endpoints. Use Settings search to find models by name or ID. API keys save when the field loses focus; clear the field to remove a key. Ash checks credential storage in the background. If credentials are stored in memory, they are lost when Ash exits. When available, use Authorize system keyring to restore persistent storage. New provider adds a card with provider name, Base URL, API key and API format. Delete provider removes its configuration and saved API key after confirmation. Test models tests the current table, fetching the endpoint list first when empty. Refresh models fetches the list again. Use Add model for a missing ID or to declare its context window. Edit context and delete manual declarations from the row actions. Each Enabled switch controls picker availability independently of test results. Test status: orange means it has not passed and green means it passed. Use Tab and Shift+Tab to move between fields and buttons.'),
		...(showConnectionStatus ? [localize('models.connections.selectionHelp', 'Connection rows show the profile default or the credentials or setup needed to use the connection.')] : []),
	].join('\n');
}

type ProviderSecretField = Extract<ManagementFormField, { kind: 'secret'; }>;

export function providerSecretField(
	models: ILanguageModelsService,
	notifications: INotificationService,
	provider: { id: string; name: string; configured: boolean; enabled: boolean; },
	beforeSave?: () => Promise<void>,
	onEdit?: () => void,
): ProviderSecretField {
	return {
		kind: 'secret', id: 'key', label: localize('models.keys.title', 'API key'),
		ariaLabel: localize('chat.providerKeys.inputTitle', 'API key for {0}', provider.name),
		placeholder: localize('chat.providerKeys.inputPlaceholder', 'Enter an API key'),
		configured: provider.configured, enabled: provider.enabled, onEdit,
		save: async value => {
			await beforeSave?.();
			if (value) { await models.setModelProviderApiKey(provider.id, value); }
			else { await models.removeModelProviderApiKey(provider.id); }
		},
		afterSave: async () => { await models.refreshModels(); },
		reportError: (error, committed) => {
			notifications.error(localize('models.keys.saveError', 'Could not update API key: {0}', error instanceof Error ? error.message : String(error)));
			return error instanceof SecretStorageError ? error.message : committed
				? localize('chat.providerKeys.refreshFailed', 'API key saved, but models could not be refreshed')
				: localize('models.keys.saveFailed', 'Could not save API key. Change the field or leave it again to retry.');
		},
	};
}

class ApiProviderSettingsModel extends Disposable implements ManagementFormModel {
	public readonly groupId = null;
	public readonly categoryId = MODELS_SETTINGS_SECTION;
	public readonly showDescription = true;
	public readonly itemId: string;
	private readonly change = this._register(new Emitter<void>());
	public readonly onDidChange = this.change.event;
	private readonly requestFocus = this._register(new Emitter<string>());
	public readonly onDidRequestFieldFocus = this.requestFocus.event;
	private storageAvailable = true;

	constructor(private provider: ModelProviderCredentialStatus, public description: string,
		@ILanguageModelsService private readonly models: ILanguageModelsService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.itemId = `models.providers.${provider.connection}`;
	}

	public get title(): string { return this.provider.displayName; }
	public get providerId(): string { return this.provider.provider; }
	public get help(): string { return languageModelConnectionHelp(!!this.description); }
	public get keywords(): readonly string[] { return [this.provider.provider, localize('models.keys.title', 'API key')]; }
	public get fields(): readonly ManagementFormField[] {
		return [providerSecretField(this.models, this.notifications, {
			id: this.provider.connection, name: this.title, configured: this.provider.apiKeyConfigured, enabled: this.storageAvailable,
		})];
	}

	public update(provider: ModelProviderCredentialStatus, description: string): void {
		this.provider = provider;
		this.description = description;
		this.change.fire();
	}

	public setCredentialStorageAvailable(available: boolean): void {
		if (this.storageAvailable === available) return;
		this.storageAvailable = available;
		this.change.fire();
	}

	public focus(): void { this.requestFocus.fire('key'); }
}

function modelProviderApiFormats(): readonly { readonly value: ModelProviderApiFormat; readonly label: string; }[] {
	return [
		{ value: 'responses', label: localize('models.provider.apiFormat.responses', 'responses') },
		{ value: 'chatCompletions', label: localize('models.provider.apiFormat.chatCompletions', 'chat completion') },
		{ value: 'anthropicMessages', label: localize('models.provider.apiFormat.messages', 'messages') },
	];
}

function validateModelProvider(provider: Pick<CustomModelProvider, 'name' | 'baseUrl'>): void {
	if (!provider.name || provider.name.length > 80 || /\p{Cc}/u.test(provider.name)) {
		throw new Error(localize('models.provider.nameRequired', 'Enter a provider name of 1–80 characters.'));
	}
	validateModelProviderUrl(provider.baseUrl);
}

function validateModelProviderUrl(baseUrl: string): void {
	let url: URL;
	try { url = new URL(baseUrl); } catch { throw new Error(localize('models.provider.urlInvalid', 'Enter a valid HTTP or HTTPS base URL.')); }
	if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) {
		throw new Error(localize('models.provider.urlInvalid', 'Enter a valid HTTP or HTTPS base URL.'));
	}
}

export class ModelProviderForm extends Disposable implements ManagementFormModel {
	public readonly categoryId = 'api-keys';
	public get title(): string { return this.original ? localize('models.provider.edit', 'Edit provider') : localize('models.provider.new', 'New provider'); }
	public readonly hideInnerTitle = true;
	public readonly description = '';
	public get help(): string {
		return this.original ? localize('models.provider.editHelp', 'Edit the provider name, base URL or API format. The saved key and model declarations are retained.') : localize('models.provider.newHelp', 'Enter the provider name and base URL, then choose the API format. Enter an API key if the provider requires one. Use Test connection to read the model list. Press Tab to reach the list and Space to select models. Save adds the provider and selected models. Manage its models on the Custom tab in Models.');
	}
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private readonly providerId = `custom-${createUuid()}`;
	private readonly order = Date.now();
	private name = '';
	private baseUrl = '';
	private apiFormat: ModelProviderApiFormat = 'responses';
	private apiKey = '';
	private saving = false;
	private saved = false;
	private error = '';
	private testing = false;
	private connectionRevision = 0;
	private testResult: { readonly text: string; readonly error: boolean; } | undefined;
	private modelSelections = new Map<string, boolean>();

	constructor(private readonly languageModels: ILanguageModelsService, private readonly original?: CustomModelProvider) {
		super();
		if (original) {
			this.name = original.name;
			this.baseUrl = original.baseUrl;
			this.apiFormat = original.apiFormat;
		}
	}

	private async saveNewProvider(provider: CustomModelProvider, apiKey: string): Promise<void> {
		await this.languageModels.saveCustomModelProvider(provider);
		if (!apiKey) return;
		try {
			await this.languageModels.setModelProviderApiKey(provider.id, apiKey);
		} catch (error) {
			try {
				// Removal also clears a key if the credential write completed before its request failed.
				await this.languageModels.removeCustomModelProvider(provider.id);
			} catch {
				throw new Error(localize('models.provider.newKeyCleanupFailed', 'The API key could not be saved. The provider may already appear in Custom. Retry this form to finish setup.'));
			}
			if (error instanceof SecretStorageError) throw error;
			throw new Error(localize('models.provider.newKeySaveFailed', 'Could not save the API key. Check credential storage and try again.'));
		}
	}

	public get hasChanges(): boolean {
		return !this.saved && (this.original
			? this.name !== this.original.name || this.baseUrl !== this.original.baseUrl || this.apiFormat !== this.original.apiFormat
			: !!this.name || !!this.baseUrl || this.apiFormat !== 'responses' || !!this.apiKey);
	}
	public get isSaving(): boolean { return this.saving; }
	public get ariaBusy(): boolean { return this.saving || this.testing; }

	public get fields(): readonly ManagementFormField[] {
		const enabled = !this.saving;
		const options = modelProviderApiFormats();
		const connection: ManagementFormField[] = [{
			id: 'name', kind: 'text', label: localize('models.provider.name', 'Provider name'), placeholder: '', value: this.name, enabled,
			setValue: value => { this.name = value; this.changed.fire(); },
		}, {
			id: 'baseUrl', kind: 'text', label: localize('models.provider.baseUrl', 'Base URL'), placeholder: '', value: this.baseUrl, enabled,
			setValue: value => { this.baseUrl = value; this.connectionChanged(); },
		}, {
			id: 'api-format', kind: 'select', label: localize('models.provider.apiFormat', 'API format'), value: this.apiFormat, enabled, options,
			setValue: value => {
				const format = options.find(option => option.value === value);
				if (format) { this.apiFormat = format.value; this.connectionChanged(); }
			},
		}];
		const status: ManagementFormField = { id: 'status', kind: 'status', text: this.error, error: !!this.error };
		if (this.original) return [...connection, status];
		const keyLabel = localize('models.provider.newKey', 'API key (optional)');
		return [...connection, {
			id: 'key', kind: 'secret', draft: true, label: keyLabel, ariaLabel: keyLabel, enabled,
			placeholder: localize('chat.providerKeys.inputPlaceholder', 'Enter an API key'),
			onEdit: value => { this.apiKey = value; this.connectionChanged(); },
		}, {
			id: 'test', kind: 'action', presentation: 'inline', label: localize('models.provider.testConnection', 'Test connection'),
			enabled: enabled && !this.testing && !!this.baseUrl.trim(), run: () => this.testConnection(),
		}, {
			id: 'test-result', kind: 'status',
			text: this.testing ? localize('models.provider.testingConnection', 'Testing connection…') : this.testResult?.text ?? '',
			error: this.testResult?.error ?? false,
		}, {
			id: 'model-selection', kind: 'checkboxList', label: localize('models.provider.modelsToAdd', 'Models to add'),
			enabled: enabled && !this.testing,
			options: [...this.modelSelections].map(([id, checked]) => ({ id, label: id, checked })),
			setChecked: (id, checked) => {
				if (!this.modelSelections.has(id)) return;
				this.modelSelections.set(id, checked);
				this.changed.fire();
			},
		}, status];
	}

	private connectionChanged(): void {
		this.connectionRevision++;
		this.testResult = undefined;
		this.modelSelections.clear();
		this.changed.fire();
	}

	private async testConnection(): Promise<void> {
		if (this.testing || this.saving) return;
		const draft = { baseUrl: this.baseUrl.trim(), apiFormat: this.apiFormat, apiKey: this.apiKey.trim() };
		try { validateModelProviderUrl(draft.baseUrl); } catch (error) {
			this.testResult = { text: toErrorMessage(error), error: true };
			this.changed.fire();
			return;
		}
		const revision = this.connectionRevision;
		this.testResult = undefined;
		this.testing = true;
		this.changed.fire();
		let result: ModelProviderConnectionTestResult;
		try {
			result = await this.languageModels.testProviderConnection(draft);
		} catch {
			result = { type: 'failed', message: localize('models.provider.connectionUnavailable', 'Check the Base URL and try again.') };
		}
		if (this.isDisposed) return;
		this.testing = false;
		if (revision === this.connectionRevision) {
			if (result.type === 'passed') {
				this.modelSelections = new Map(result.modelIds.map(id => [id, this.modelSelections.get(id) ?? false]));
				this.testResult = {
					text: this.modelSelections.size
						? localize('models.provider.connectionPassed', 'Connection successful. Model list received.')
						: localize('models.provider.connectionNoModels', 'Connection successful. The endpoint returned no models.'),
					error: false,
				};
			} else {
				this.modelSelections.clear();
				this.testResult = { text: localize('models.provider.connectionFailed', 'Connection test failed. {0}', result.message), error: true };
			}
		}
		this.changed.fire();
	}

	public async save(): Promise<boolean> {
		if (this.saving || !this.hasChanges) return false;
		this.saving = true;
		this.error = '';
		this.connectionRevision++;
		this.changed.fire();
		try {
			const connection = { name: this.name.trim(), baseUrl: this.baseUrl.trim(), apiFormat: this.apiFormat };
			validateModelProvider(connection);
			const original = this.original;
			if (original) {
				// Model declarations may have changed while the dialog was open.
				const current = (await this.languageModels.listCustomModelProviders()).find(provider => provider.id === original.id);
				if (!current) throw new Error(localize('models.provider.removed', 'This provider no longer exists.'));
				await this.languageModels.saveCustomModelProvider({ ...current, ...connection });
			} else {
				await this.saveNewProvider({
					id: this.providerId, order: this.order, ...connection,
					models: [...this.modelSelections].flatMap(([id, checked]) => checked ? [{ id, contextWindow: DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW }] : []),
				}, this.apiKey.trim());
				this.apiKey = '';
			}
			this.saved = true;
			return true;
		} catch (error) {
			this.error = toErrorMessage(error);
			return false;
		} finally {
			this.saving = false;
			if (!this.isDisposed) this.changed.fire();
		}
	}
}

export class ProviderSettingsModel extends Disposable implements ManagementFormModel {
	public readonly groupId = null;
	public readonly categoryId = MODELS_SETTINGS_SECTION;
	public readonly showDescription = true;
	public readonly itemId: string;
	private readonly change = this._register(new Emitter<void>());
	public readonly onDidChange = this.change.event;
	private readonly titleChange = this._register(new Emitter<void>());
	public readonly onDidChangeTitle = this.titleChange.event;
	private readonly requestFocus = this._register(new Emitter<string>());
	public readonly onDidRequestFieldFocus = this.requestFocus.event;
	private readonly deleted = this._register(new Emitter<void>());
	public readonly onDidDelete = this.deleted.event;
	private readonly viewModel: ProviderModelsViewModel;
	private readonly draft: { name: string; baseUrl: string; apiFormat: ModelProviderApiFormat; };
	private declaration: { id: string; upstream: string; context: string; largeContext: boolean; editing: boolean; } | undefined;
	private savingDeclaration = false;
	private deleting = false;
	private storageAvailable = true;
	private connectionStatus = '';

	constructor(provider: CustomModelProvider, private keyConfigured: boolean | undefined, private readonly isNew: boolean,
		@ILanguageModelsService private readonly models: ILanguageModelsService,
		@INotificationService private readonly notifications: INotificationService,
		@IInstantiationService instantiation: IInstantiationService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		this.itemId = `models.providers.${provider.id}`;
		this.draft = { name: provider.name, baseUrl: provider.baseUrl, apiFormat: provider.apiFormat };
		this.viewModel = this._register(instantiation.createInstance(ProviderModelsViewModel, provider, isNew));
		this._register(this.viewModel.onDidChange(() => this.change.fire()));
	}

	public get title(): string { return this.draft.name.trim() || localize('models.provider.new', 'New provider'); }
	public get description(): string { return this.connectionStatus; }
	public get keywords(): readonly string[] {
		return [this.draft.baseUrl, ...(this.keyConfigured === undefined ? [] : [localize('models.keys.title', 'API key')]), ...this.viewModel.rows.flatMap(row => [row.id, row.name])];
	}
	public get help(): string { return this.keyConfigured === undefined ? sessionsProviderHelp() : languageModelConnectionHelp(!!this.description); }
	public get isDraft(): boolean { return !this.viewModel.isSaved; }
	public get isDeleting(): boolean { return this.deleting; }
	public get ariaBusy(): boolean { return this.viewModel.busy || this.savingDeclaration || this.deleting; }

	public get fields(): readonly ManagementFormField[] {
		const enabled = !this.ariaBusy;
		const declaration = this.declaration;
		const declarations = 'declarations';
		const editor = 'declaration-editor';
		const action = (id: string, label: string, run: () => Promise<void>, options: Partial<Extract<ManagementFormField, { kind: 'action'; }>> = {}): ManagementFormField =>
			({ id, kind: 'action', label, run, parent: declarations, enabled, ...options });
		const modelField = (id: 'id' | 'upstream' | 'context', label: string, editable: boolean): ManagementFormField => ({
			id, kind: 'text', parent: editor, label, placeholder: label, value: declaration?.[id] ?? '',
			inputType: id === 'context' ? 'number' : undefined, enabled: enabled && !!declaration && editable,
			setValue: value => { if (this.declaration) this.declaration[id] = value; },
		});
		const connection: ManagementFormField[] = this.keyConfigured === undefined ? [] : [
			this.connectionField('name', localize('models.provider.name', 'Provider name')),
			this.connectionField('baseUrl', localize('models.provider.baseUrl', 'Base URL')),
			providerSecretField(this.models, this.notifications, {
				id: this.viewModel.provider.id, name: this.title, configured: this.keyConfigured, enabled: this.storageAvailable && enabled,
			}, () => this.saveProvider(), () => this.viewModel.invalidateTests()),
			{
				id: 'api-format', kind: 'select', label: localize('models.provider.apiFormat', 'API format'),
				value: this.draft.apiFormat, enabled,
				options: modelProviderApiFormats(),
				setValue: value => {
					this.draft.apiFormat = value as ModelProviderApiFormat;
					this.viewModel.invalidateTests();
					this.saveInBackground();
				},
			},
		];
		return [
			...connection,
			{ id: declarations, kind: 'group', label: localize('models.provider.declarations', 'Custom model declarations'), disclosure: this.keyConfigured !== undefined, initiallyExpanded: this.isNew },
			...this.keyConfigured === undefined ? [] : [
				action('delete-provider', localize('models.provider.deleteProvider', 'Delete provider'), () => this.deleteProvider(), {
					enabled: enabled && !this.isDraft, tone: 'quiet', hasPopup: 'dialog', commitFields: ['key'],
					confirm: () => this.confirmDeletion(),
				}),
			],
			action('refresh', localize('models.provider.refresh', 'Refresh models'), () => this.viewModel.refresh(() => this.saveProvider()), {
				tone: 'quiet', icon: Lxicon.refresh, iconOnly: true, commitFields: ['key'],
			}),
			action('add-model', localize('models.provider.addModel', 'Add model'), async () => this.openEditor(), { tone: 'quiet' }),
			action('test', localize('models.provider.testModels', 'Test models'), () => this.viewModel.testModels(() => this.saveProvider()), { commitFields: ['key'] }),
			{
				id: 'models', kind: 'table', parent: declarations, label: localize('models.provider.models', 'Provider models'), enabled,
				columns: [localize('models.provider.modelName', 'Model name'), localize('models.provider.status', 'Status'), localize('models.provider.actions', 'Actions'), localize('models.provider.enabled', 'Enabled')],
				rows: this.viewModel.rows.map(model => this.modelRow(model)),
			},
			{ id: editor, kind: 'group', parent: declarations, hidden: !declaration },
			modelField('id', localize('models.provider.modelId', 'Model ID'), !declaration?.editing),
			modelField('upstream', localize('models.provider.upstreamModel', 'Upstream Model ID (optional)'), true),
			modelField('context', localize('models.provider.contextWindow', 'Context window (tokens)'), !declaration?.largeContext),
			{
				id: 'large-context', kind: 'boolean', parent: editor, label: localize('models.provider.context', '1M context'), enabled,
				value: declaration?.largeContext ?? false,
				setValue: value => {
					if (!declaration) return;
					declaration.largeContext = value;
					if (value) declaration.context = '1000000';
					this.change.fire();
				},
			},
			action('save-model', localize('models.provider.saveModel', 'Save model'), () => this.saveDeclaration(), { parent: editor }),
			action('cancel-model', localize('models.provider.cancel', 'Cancel'), async () => this.closeEditor(), { parent: editor, tone: 'quiet' }),
			{ id: 'feedback', kind: 'status', text: this.viewModel.message, error: this.viewModel.isError },
		];
	}

	public async initialize(): Promise<void> {
		if (!this.isNew) await this.viewModel.initialize();
	}

	public focus(): void { this.requestFocus.fire(this.keyConfigured === undefined ? 'add-model' : 'name'); }

	public updateModelProvider(provider: CustomModelProvider): void {
		const { name, baseUrl, apiFormat } = provider;
		Object.assign(this.draft, { name, baseUrl, apiFormat });
		this.viewModel.acceptProvider(provider);
	}
	public focusModel(id: string): void {
		const model = this.viewModel.rows.find(row => row.id === id);
		if (model) this.openEditor(model);
		else this.focus();
	}

	public updateConnection(configured: boolean | undefined, status: string): void {
		if (this.keyConfigured === configured && this.connectionStatus === status) return;
		this.keyConfigured = configured;
		this.connectionStatus = status;
		this.change.fire();
	}

	public setCredentialStorageAvailable(available: boolean): void {
		if (this.storageAvailable === available) return;
		this.storageAvailable = available;
		this.change.fire();
	}

	private connectionField(id: 'name' | 'baseUrl', label: string): ManagementFormField {
		return {
			id, kind: 'text', label, placeholder: '', value: this.draft[id], enabled: !this.ariaBusy, commitOnChange: true,
			onEdit: value => {
				const title = this.title;
				this.draft[id] = value;
				this.viewModel.invalidateTests();
				if (title !== this.title) this.titleChange.fire();
			},
			setValue: value => { this.draft[id] = value; this.saveInBackground(); },
		};
	}

	private saveProvider(): Promise<void> {
		if (this.keyConfigured === undefined) return Promise.resolve();
		this.viewModel.updateProvider({ ...this.draft, name: this.draft.name.trim(), baseUrl: this.draft.baseUrl.trim() });
		return this.viewModel.save();
	}

	private saveInBackground(): void {
		if (!this.draft.name.trim() || !this.draft.baseUrl.trim()) return;
		void this.saveProvider().catch(error => this.viewModel.report(error));
	}

	private async confirmDeletion(): Promise<boolean> {
		try {
			return (await this.dialogs.confirm({ message: localize('models.provider.deleteConfirm', 'Delete provider {0} and its saved API key?', this.title) })).confirmed;
		} catch (error) {
			this.viewModel.report(error);
			return false;
		}
	}

	private async deleteProvider(): Promise<void> {
		this.deleting = true;
		this.change.fire();
		try {
			await this.viewModel.deleteProvider();
			if (!this.isDisposed) this.deleted.fire();
		} catch (error) {
			this.viewModel.report(error);
		} finally {
			this.deleting = false;
			if (!this.isDisposed) this.change.fire();
		}
	}

	private openEditor(model?: ProviderModelItem): void {
		this.declaration = {
			id: model?.id ?? '', upstream: model?.upstreamModel ?? '', context: model?.contextWindow?.toString() ?? '',
			largeContext: model?.contextWindow === 1_000_000, editing: !!model,
		};
		this.change.fire();
		this.requestFocus.fire(model && !this.declaration.largeContext ? 'context' : model ? 'upstream' : 'id');
	}

	private closeEditor(): void {
		this.declaration = undefined;
		this.change.fire();
		this.requestFocus.fire('add-model');
	}

	private async saveDeclaration(): Promise<void> {
		const declaration = this.declaration;
		if (!declaration) return;
		this.savingDeclaration = true;
		this.change.fire();
		try {
			await this.saveProvider();
			await this.viewModel.addModel(declaration.id.trim(), Number(declaration.context), declaration.upstream.trim() || undefined);
			this.declaration = undefined;
		} catch (error) {
			this.viewModel.report(error);
		} finally {
			this.savingDeclaration = false;
			if (!this.isDisposed) {
				this.change.fire();
				this.requestFocus.fire(this.declaration ? 'save-model' : 'add-model');
			}
		}
	}

	private modelRow(model: ProviderModelItem): { id: string; cells: readonly ManagementTableCell[]; } {
		const context = model.contextWindow ? localize('models.provider.contextTokens', '{0} tokens', model.contextWindow.toLocaleString()) : '';
		const detail = [model.id, context].filter(Boolean).join(' · ') + (model.upstreamModel ? ` → ${model.upstreamModel}` : '');
		const status = model.status === 'passed' ? localize('models.provider.passed', 'Model test passed')
			: model.status === 'failed' ? localize('models.provider.testFailed', 'Model test failed: {0}', model.message ?? '')
				: model.status === 'testing' ? localize('models.provider.testing', 'Testing model…') : localize('models.provider.untested', 'Not tested');
		return {
			id: model.id, cells: [
				{ kind: 'text', text: model.name, detail },
				{ kind: 'status', text: status, success: model.status === 'passed' },
				{
					kind: 'actions', actions: [
						{ label: localize('models.provider.editModel', 'Edit context for {0}', model.id), icon: Lxicon.edit, run: () => this.openEditor(model) },
						...model.manual ? [{
							label: localize('models.provider.removeModel', 'Delete model {0}', model.id), icon: Lxicon.trash,
							run: () => {
								void this.viewModel.removeModel(model.id).catch(error => this.viewModel.report(error)).finally(() => this.requestFocus.fire('add-model'));
							},
						}] : [],
					]
				},
				{ kind: 'toggle', label: localize('models.provider.enableModel', 'Enable {0}', model.id), value: this.viewModel.isEnabled(model.id), setValue: value => { void this.viewModel.setEnabled(model.id, value); } },
			]
		};
	}
}

interface ProviderModelItem {
	readonly id: string;
	readonly name: string;
	readonly contextWindow?: number;
	readonly manual: boolean;
	readonly upstreamModel?: string;
	status: 'untested' | 'testing' | 'passed' | 'failed';
	message?: string;
}

/** Provider declarations are durable; discovery and probe results belong to this open card. */
class ProviderModelsViewModel extends Disposable {
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private configuration: CustomModelProvider;
	private saved: string;
	private writes: Promise<void> = Promise.resolve();
	private discovered: readonly { id: string; name: string; contextWindow?: number; }[] = [];
	private items: ProviderModelItem[] = [];
	private generation = 0;
	private _busy = false;
	private _message = '';
	private _error = false;

	constructor(provider: CustomModelProvider, isNew: boolean,
		@ILanguageModelsService private readonly models: ILanguageModelsService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.configuration = provider;
		this.saved = isNew ? '' : JSON.stringify(provider);
		this.mergeItems();
		this._register(models.onDidChangeModels(() => this.changed.fire()));
	}

	public get provider(): CustomModelProvider { return this.configuration; }
	public get isSaved(): boolean { return this.saved !== ''; }
	public get rows(): readonly ProviderModelItem[] { return this.items; }
	public get busy(): boolean { return this._busy; }
	public get message(): string { return this._message; }
	public get isError(): boolean { return this._error; }

	public async initialize(): Promise<void> {
		const generation = this.generation;
		try {
			const catalog = await this.models.listModelCatalog();
			if (this.isDisposed || generation !== this.generation) { return; }
			this.discovered = catalog.filter(entry => entry.model.provider === this.configuration.id && entry.discovered === true)
				.map(entry => ({ id: entry.model.model, name: entry.displayName, contextWindow: entry.contextWindow ?? undefined }));
			this.mergeItems();
			this.changed.fire();
		} catch (error) {
			if (!this.isDisposed) { this.report(error); }
		}
	}

	public acceptProvider(provider: CustomModelProvider): void {
		const fingerprint = JSON.stringify(provider);
		if (fingerprint === this.saved) return;
		this.saved = fingerprint;
		if (provider.baseUrl !== this.provider.baseUrl || provider.apiFormat !== this.provider.apiFormat) this.discovered = [];
		this.configuration = provider;
		this.mergeItems();
		this.invalidateTests();
	}

	public updateProvider(value: Pick<CustomModelProvider, 'name' | 'baseUrl' | 'apiFormat'>): void {
		if (JSON.stringify(value) === JSON.stringify({ name: this.provider.name, baseUrl: this.provider.baseUrl, apiFormat: this.provider.apiFormat })) { return; }
		const connectionChanged = value.baseUrl !== this.provider.baseUrl || value.apiFormat !== this.provider.apiFormat;
		this.configuration = { ...this.provider, ...value };
		if (connectionChanged) { this.discovered = []; this.mergeItems(); }
		this.invalidateTests();
	}

	public invalidateTests(): void {
		this.generation++;
		for (const row of this.items) { row.status = 'untested'; row.message = undefined; }
		this._message = '';
		this._error = false;
		this.changed.fire();
	}

	public isEnabled(id: string): boolean { return this.models.isModelVisible({ provider: this.provider.id, model: id }); }

	public async setEnabled(id: string, enabled: boolean): Promise<void> {
		try { await this.models.setModelVisible({ provider: this.provider.id, model: id }, enabled); }
		catch (error) { this.report(error); }
		finally { if (!this.isDisposed) { this.changed.fire(); } }
	}

	public async addModel(id: string, contextWindow: number, upstreamModel?: string): Promise<void> {
		if (!id.trim() || /\s|\p{Cc}/u.test(id)) { throw new Error(localize('models.provider.modelRequired', 'Enter a model ID.')); }
		if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0 || contextWindow > 0xffff_ffff) {
			throw new Error(localize('models.provider.contextInvalid', 'Enter a positive context window in tokens.'));
		}
		if (upstreamModel && /\s|\p{Cc}/u.test(upstreamModel)) { throw new Error(localize('models.provider.modelRequired', 'Enter a model ID.')); }
		const config = { ...this.provider, models: [...this.provider.models.filter(model => model.id !== id), { id, contextWindow, ...(upstreamModel ? { upstreamModel } : {}) }] };
		this._busy = true;
		this.changed.fire();
		try {
			await this.write(config);
			this.configuration = config;
			this.mergeItems();
			this.invalidateTests();
		} finally {
			this._busy = false;
			this.changed.fire();
		}
	}

	public async removeModel(id: string): Promise<void> {
		const config = { ...this.provider, models: this.provider.models.filter(model => model.id !== id) };
		this._busy = true;
		this.changed.fire();
		try {
			await this.write(config);
			this.configuration = config;
			this.mergeItems();
			// A discovered ID stays in the endpoint table after its manual metadata is removed.
			await this.models.setModelVisible({ provider: this.provider.id, model: id }, false);
		} finally {
			this._busy = false;
			this.changed.fire();
		}
	}

	public save(): Promise<void> { return this.write(this.provider); }

	public async deleteProvider(): Promise<void> {
		this._busy = true;
		this.changed.fire();
		try {
			// A provider write may have started when the focused input lost focus.
			await this.writes;
			await this.models.removeCustomModelProvider(this.provider.id);
		}
		finally { this._busy = false; if (!this.isDisposed) { this.changed.fire(); } }
	}

	private write(config: CustomModelProvider): Promise<void> {
		const fingerprint = JSON.stringify(config);
		const operation = this.writes.then(async () => {
			if (fingerprint === this.saved) { return; }
			validateModelProvider(config);
			await this.models.saveCustomModelProvider(config);
			this.saved = fingerprint;
			await this.models.refreshModels();
		});
		this.writes = operation.catch(() => { });
		return operation;
	}

	public async refresh(before: () => Promise<void>): Promise<void> {
		await this.run(before, async () => {
			await this.discover();
			this._message = this.items.length ? localize('models.provider.loaded', '{0} models loaded.', this.items.length) : localize('models.provider.empty', 'The endpoint returned no models. Add a model ID manually.');
		});
	}

	public async testModels(before: () => Promise<void>): Promise<void> {
		await this.run(before, async () => {
			if (!this.items.length) { await this.discover(); }
			if (!this.items.length) { throw new Error(localize('models.provider.empty', 'The endpoint returned no models. Add a model ID manually.')); }
			const generation = this.generation;
			const provider = this.provider;
			let passed = 0;
			const rows = [...this.items];
			for (const [index, row] of rows.entries()) {
				if (this.isDisposed || generation !== this.generation) { return; }
				row.status = 'testing';
				this._message = localize('models.provider.progress', 'Testing {0} of {1}: {2}', index + 1, rows.length, row.id);
				this.changed.fire();
				try {
					const result = await this.models.testProviderModel(provider, row.id);
					if (this.isDisposed || generation !== this.generation) { return; }
					row.status = result.type === 'passed' ? 'passed' : 'failed';
					row.message = result.type === 'failed' ? result.message : undefined;
					if (result.type === 'passed') { passed++; }
				} catch (error) {
					if (this.isDisposed || generation !== this.generation) { return; }
					row.status = 'failed';
					row.message = error instanceof Error ? error.message : String(error);
				}
				this.changed.fire();
			}
			this._message = localize('models.provider.summary', '{0}: {1} of {2} models passed.', provider.name, passed, rows.length);
			this._error = passed !== rows.length;
			if (this._error) { this.notifications.warn(this._message); }
			else { this.notifications.info(this._message); }
		});
	}

	private async discover(): Promise<void> {
		const catalog = await this.models.discoverProviderModels(this.provider.id);
		if (this.isDisposed) { return; }
		this.discovered = catalog.map(entry => ({ id: entry.model.model, name: entry.displayName, contextWindow: entry.contextWindow ?? undefined }));
		this.mergeItems();
	}

	private mergeItems(): void {
		const previous = new Map(this.items.map(row => [row.id, row]));
		const rows = new Map<string, ProviderModelItem>();
		for (const model of this.discovered) { rows.set(model.id, { ...model, manual: false, status: 'untested' }); }
		for (const model of this.provider.models) { rows.set(model.id, { id: model.id, name: rows.get(model.id)?.name ?? model.id, contextWindow: model.contextWindow, upstreamModel: model.upstreamModel, manual: true, status: 'untested' }); }
		this.items = [...rows.values()].map(row => ({ ...row, status: previous.get(row.id)?.status ?? 'untested', message: previous.get(row.id)?.message }));
	}

	private async run(before: () => Promise<void>, operation: () => Promise<void>): Promise<void> {
		if (this._busy) { return; }
		this._busy = true;
		this._error = false;
		this.changed.fire();
		try { await before(); await operation(); }
		catch (error) { if (!this.isDisposed) { this.report(error); } }
		finally { if (!this.isDisposed) { this._busy = false; this.changed.fire(); } }
	}

	public report(error: unknown): void {
		if (this.isDisposed) { return; }
		this._message = localize('models.provider.operationFailed', 'Could not update {0}: {1}', this.provider.name || localize('models.provider.new', 'New provider'), error instanceof Error ? error.message : String(error));
		this._error = true;
		this.notifications.error(this._message);
		this.changed.fire();
	}
}

export const languageModelSettings: SettingsSectionContribution = {
	id: MODELS_SETTINGS_SECTION,
	categoryId: MODELS_SETTINGS_SECTION,
	host: 'workbench',
	accessibleViewProviderId: AccessibleViewProviderId.ChatModelConfiguration,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.ChatModelConfiguration,
	createModel: (instantiation, context) => instantiation.createInstance(LanguageModelSettings, context),
};

registerSettingsSection(languageModelSettings);
