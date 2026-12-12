import { BuiltInPluginPanels } from './agentPluginEditor/agentPluginEditor.js';
import { builtInSkillOwner, localSkillOwner, PluginSkills, registrySkillOwner, type PluginSkillOwner } from './agentPluginEditor/pluginSkills.js';
import { findInstalledPlugin, getBuiltInAgentPlugin, getRegistryPluginIcon } from './agentPluginEditor/agentPluginItems.js';
import { AgentPluginEditorInput } from '../common/agentPluginEditorInput.js';
import { describePluginPermission, reviewLocalExtensionPermissions, uninstallAgentPlugin } from './agentPluginActions.js';
import { extensionUiTargetsLabel } from '../../../../platform/extensionManagement/common/extensionNls.js';
import { defaultButtonStyles, defaultToggleStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { addDisposableListener, h, type IDimension } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { IMarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { createObjectUrl } from '../../../../base/browser/fileAccess.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import { appendLabelIcon } from '../../../../base/browser/ui/iconlabel/iconLabels.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ExtensionUiTarget, IExtensionManagementService, type ExtensionsInstalledPackage, type ExtensionsPackageDetails } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import { ExtensionsInput, ExtensionsInputSource, ExtensionsCapabilityInput } from '../common/extensionsInput.js';
import { getExtensionAttribution } from '../common/extensionAttribution.js';
import { IGlobalExtensionEnablementService } from '../../../../platform/extensionManagement/common/extensionManagement.js';
import { IPluginManagementService } from '../../../../platform/extensionManagement/common/pluginManagementService.js';
import { IExtensionApi, type ExtensionDescriptor } from '../../../../platform/extensions/common/extensionApi.js';
import { toExtensionResourceURI } from '../../../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { URI } from '../../../../base/common/uri.js';
import { changeExtensionEnablement, configureMcpServer, describeConnectorPackageIssue, describeConnectorState, describeMcpServerState, getMarketplaceConnectorId, getMarketplaceMcpServerId, getSkillSummary, promptConnectorApiToken, reviewExtensionExecution } from './extensionsActions.js';
import type { ParsedPromptFile } from '../../chat/common/promptSyntax/promptFileParser.js';
import { IPromptsService } from '../../chat/common/promptSyntax/service/promptsService.js';
import { ILanguageModelToolsService } from '../../chat/common/tools/languageModelToolsService.js';
import { IConnectorService } from '../../../../platform/connectors/common/connectorService.js';
import { IMcpServerStatusService } from '../../../../platform/mcp/common/mcpServerStatusService.js';
import { IMcpServerManagementService, McpOAuthClientRequiredError } from '../../../../platform/mcp/common/mcpServerManagementService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { MainThreadLocalization } from '../../../api/browser/mainThreadLocalization.js';
import { alert, status as announceStatus } from '../../../../base/browser/ui/aria/aria.js';
import { setRegistryIcon } from './registryIcon.js';
import './media/extensionEditor.css';

enum DetailTab { Details = 'details', Features = 'features', Skills = 'skills', Permissions = 'permissions', Instructions = 'instructions' }

interface DetailInfoRow {
	readonly label: string;
	readonly value: string | readonly string[];
	readonly editorOnly?: boolean;
	readonly verified?: boolean;
}

interface DetailInfoSection {
	readonly label?: string;
	readonly rows: readonly DetailInfoRow[];
}

interface ExtensionEditorOptions {
	readonly presentation?: 'editor' | 'page';
	readonly sessionId?: string;
	readonly accessibilityHelp?: string;
	/** Embedded capability pages can reuse the host's resource icon in place of the initials. */
	readonly renderCapabilityIcon?: (container: HTMLElement) => void;
	/** Keeps resource links in the embedding host's navigation, while document links use the editor. */
	readonly openDetails?: (input: ExtensionsInput | ExtensionsCapabilityInput) => Promise<void>;
	readonly openInstalledVersions?: (query: string) => void;
}

/** Package review and mutations share the same exact-version confirmation in rows and editor. */
export async function changeExtensionPackage(service: IExtensionManagementService, dialogs: IDialogService, notifications: INotificationService, operation: 'install' | 'update' | 'uninstall', details: ExtensionsPackageDetails | undefined, installation?: ExtensionsInstalledPackage): Promise<ExtensionsInstalledPackage | null | undefined> {
	if (operation === 'uninstall' && installation) {
		const review = await dialogs.confirm({
			title: localize({ bundle: 'ash.extensions', key: 'uninstallTitle' }, 'Uninstall extension'),
			message: localize({ bundle: 'ash.extensions', key: 'uninstallMessage' }, 'Uninstall {0} {1}?', installation.package.id, installation.package.version),
			detail: localize({ bundle: 'ash.extensions', key: 'uninstallReview' }, 'This removes all capabilities in this package:\n{0}\nActive consumers may delay removal.', installation.capabilities.map(capability => `${capability.kind}: ${capability.id}`).join('\n')),
			primaryButton: localize({ bundle: 'ash.extensions', key: 'uninstall' }, 'Uninstall'),
		});
		if (!review.confirmed) { return undefined; }
		await service.uninstall(installation.installationId);
		return null;
	}
	if (operation === 'update' && installation) { details = await service.get(installation.package.id, undefined, { forceRefresh: true }); }
	if (!details) { return undefined; }
	const label = operation === 'install' ? localize({ bundle: 'ash.extensions', key: 'install' }, 'Install') : localize({ bundle: 'ash.extensions', key: 'update' }, 'Update');
	const review = await dialogs.confirm({
		title: label,
		message: localize({ bundle: 'ash.extensions', key: 'installMessage' }, '{0} {1} {2}?', label, details.displayName, details.package.version),
		detail: localize({ bundle: 'ash.extensions', key: 'installReview' }, '{0}\nSource: {1}\n{2}\nAll capabilities in this package are installed together.', details.package.id, details.source === 'official' ? localize({ bundle: 'ash.extensions', key: 'official' }, 'Official package') : localize({ bundle: 'ash.extensions', key: 'thirdParty' }, 'Third-party package'), describeExtensionCapabilities(details)),
		primaryButton: label,
	});
	if (!review.confirmed) { return undefined; }
	const result = await (operation === 'update' && installation ? service.update(installation.installationId, details.package.version) : service.install(details.package.id, details.package.version));
	if (operation === 'install' && result.state === 'installed' && result.capabilities.some(capability => capability.kind === 'skill')) {
		notifications.info(localize({ bundle: 'ash.extensions', key: 'skillInstalled' }, '{0} is installed and ready to use.', details.displayName));
	}
	return result;
}

function describeExtensionCapabilities(details: ExtensionsPackageDetails): string {
	const notice = details.packageType === 'editorExtension' ? localize({ bundle: 'ash.extensions', key: 'declarativeOnly' }, 'Installation loads supported themes, syntax and snippets without running scripts. Enable or disable the whole extension in its details. JavaScript execution requires separate authorization.') : '';
	return [notice, ...details.capabilities.map(capability => `${capability.kind}: ${capability.id}${capability.permissions.length ? '\n' + localize({ bundle: 'ash.extensions', key: 'localExtensionPermissions' }, 'Requested permissions: {0}', capability.permissions.join(', ')) : ''}`)].filter(Boolean).join('\n');
}

/** Shared detail header; domain services supply identity, actions, status and switch behavior. */
class ExtensionDetailHeader extends Disposable {
	public readonly element = h(mainWindow.document, 'header');
	public readonly title = h(mainWindow.document, 'h1');
	public readonly attribution = h(mainWindow.document, 'p');
	public readonly metadata = h(mainWindow.document, 'p');
	public readonly description = h(mainWindow.document, 'p');
	public readonly actions = h(mainWindow.document, 'div');
	public readonly status = h(mainWindow.document, 'p');
	public readonly icon = h(mainWindow.document, 'div');
	public readonly iconImage = h(mainWindow.document, 'img');
	public readonly iconText = h(mainWindow.document, 'span');
	public readonly enablement: Switch;

	constructor(presentation: ExtensionEditorOptions['presentation']) {
		super();
		this.element.className = 'extension-detail-header';
		this.icon.className = 'extension-detail-icon'; this.icon.setAttribute('aria-hidden', 'true');
		this.iconImage.alt = ''; this.iconImage.hidden = true;
		this.icon.append(this.iconText, this.iconImage);
		this._register(addDisposableListener(this.iconImage, 'load', () => { this.iconImage.hidden = false; this.iconText.hidden = true; }));
		this._register(addDisposableListener(this.iconImage, 'error', () => { this.iconImage.hidden = true; this.iconText.hidden = false; }));
		const heading = h(mainWindow.document, 'div'); heading.className = 'extension-detail-heading';
		const identityRow = h(mainWindow.document, 'div'); identityRow.className = 'extension-detail-identity-row';
		const identity = h(mainWindow.document, 'div'); identity.className = 'extension-detail-identity';
		this.attribution.className = 'extension-detail-attribution'; this.attribution.hidden = true;
		this.metadata.className = 'extension-metadata';
		identity.append(this.title, this.attribution, this.metadata);
		identityRow.append(identity);
		const descriptionRow = h(mainWindow.document, 'div'); descriptionRow.className = 'extension-detail-description';
		descriptionRow.append(this.description);
		this.enablement = this._register(new Switch(identityRow, defaultToggleStyles));
		this.enablement.element.classList.add('extension-detail-enablement');
		this.enablement.element.hidden = true;
		this.actions.className = 'extension-actions';
		this.status.setAttribute('role', 'status');
		if (presentation === 'page') {
			identityRow.insertBefore(this.actions, this.enablement.element);
			heading.append(identityRow, this.status);
		} else {
			heading.append(identityRow, descriptionRow, this.actions, this.status);
		}
		this.element.append(this.icon, heading);
	}
}

/** A retained editor presents package metadata while the backend owns installed state and authority. */
export class ExtensionEditor extends EditorPane {
	public readonly id = 'ash.extensions.editor';
	private domNode!: HTMLElement;
	private scrollable!: ScrollableElement;
	private header!: ExtensionDetailHeader;
	private capabilities!: HTMLElement;
	private contentHeading!: HTMLElement;
	private tabs!: TabList<DetailTab>;
	private readonly tabPrefix = generateUuid();
	private pluginPanels: BuiltInPluginPanels | undefined;
	private hasPluginSkills = false;
	private selectedTab = DetailTab.Details;
	private featuresLabel = '';
	private readonly panels = new Map<DetailTab, HTMLElement>();
	private overviewHeading!: HTMLElement;
	private overview!: HTMLElement;
	private readme!: HTMLElement;
	private instructions!: HTMLElement;
	private info!: HTMLElement;
	private links!: HTMLElement;
	private instructionsLoader: (() => Promise<void>) | undefined;
	private instructionsPending: Promise<void> | undefined;
	private readonly documentResources = this._register(new DisposableStore());
	private readonly actionResources = this._register(new DisposableStore());
	private loadVersion = 0;
	private working = false;
	private currentInput: ExtensionsInput | ExtensionsCapabilityInput | undefined;
	private currentSignal: AbortSignal | undefined;
	private readonly localization: MainThreadLocalization;

	constructor(private readonly options: ExtensionEditorOptions,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@ICommandService private readonly commands: ICommandService,
		@IGlobalExtensionEnablementService private readonly enablement: IGlobalExtensionEnablementService,
		@IPluginManagementService private readonly plugins: IPluginManagementService,
		@IPromptsService private readonly prompts: IPromptsService,
		@ILanguageModelToolsService private readonly languageModelTools: ILanguageModelToolsService,
		@IMcpServerStatusService private readonly mcpStatus: IMcpServerStatusService,
		@IMcpServerManagementService private readonly mcpManagement: IMcpServerManagementService,
		@IConnectorService private readonly connectors: IConnectorService,
		@IEditorService private readonly editors: IEditorService,
		@IExtensionApi private readonly editorExtensions: IExtensionApi,
		@IOpenerService private readonly opener: IOpenerService,
		@IMarkdownRendererService private readonly markdownRenderer: IMarkdownRendererService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IThemeService theme: IThemeService, @IStorageService storage: IStorageService) {
		super('ash.extensions.editor', theme, storage);
		this.localization = instantiation.createInstance(MainThreadLocalization);
		const refresh = async () => {
			if (this.working || !this.currentInput || !this.currentSignal || this.currentSignal.aborted) { return; }
			const version = this.loadVersion;
			try {
				if (this.selectedTab === DetailTab.Permissions && await this.pluginPanels?.permissions?.refresh()) { return; }
				if (!this.isDisposed && version === this.loadVersion) {
					await this.setInput(this.currentInput, this.currentSignal);
				}
			} catch (error) {
				if (!this.isDisposed) { this.header.status.textContent = error instanceof Error ? error.message : String(error); }
			}
		};
		this._register(extensions.onDidChangeInstalled(refresh));
		this._register(enablement.onDidChangeEnablement(refresh));
		this._register(plugins.onDidChange(refresh));
		this._register(prompts.onDidChangeSkills(() => {
			if (this.currentInput instanceof ExtensionsCapabilityInput && this.currentInput.target.kind === 'skill') { void refresh(); }
		}));
		this._register(mcpManagement.onDidChange(refresh));
		this._register(connectors.onDidChange(refresh));
	}

	public override create(container: HTMLElement): void {
		this.scrollable = this._register(new ScrollableElement(container, { direction: 'vertical', tabIndex: -1 }));
		this.scrollable.element.classList.add('ash-extension-editor-scrollable');
		this.domNode = h(mainWindow.document, 'section');
		this.domNode.className = 'ash-extension-editor';
		this.domNode.classList.toggle('page', this.options.presentation === 'page');
		this.scrollable.setContent(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		super.create(this.scrollable.element);
		this.header = this._register(new ExtensionDetailHeader(this.options.presentation));
		const header = this.header.element;
		this.contentHeading = h(mainWindow.document, 'h2');
		this.capabilities = h(mainWindow.document, 'div'); this.capabilities.className = 'extension-capabilities';
		const tabHost = h(mainWindow.document, 'div'); tabHost.className = 'extension-detail-tabs';
		this.tabs = this._register(new TabList<DetailTab>(tabHost, {
			ariaLabel: localize({ bundle: 'ash.extensions', key: 'detailTabs' }, 'Extension details'),
			presentation: this.options.presentation === 'page' ? 'underline' : 'flush',
			onActivate: tab => this.selectTab(tab),
		}));
		const body = h(mainWindow.document, 'div'); body.className = 'extension-detail-body';
		const article = h(mainWindow.document, 'div'); article.className = 'extension-detail-content';
		for (const tab of [DetailTab.Details, DetailTab.Features, DetailTab.Permissions, DetailTab.Skills, DetailTab.Instructions]) {
			const panel = h(mainWindow.document, 'section'); panel.id = `${this.tabPrefix}-${tab}-panel`; panel.tabIndex = 0;
			panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', `${this.tabPrefix}-${tab}-tab`);
			this.panels.set(tab, panel); article.append(panel);
		}
		this.overviewHeading = h(mainWindow.document, 'h2'); this.overview = h(mainWindow.document, 'p');
		this.readme = h(mainWindow.document, 'div'); this.readme.className = 'extension-detail-document';
		this.panels.get(DetailTab.Details)!.append(this.overviewHeading, this.overview, this.readme);
		this.panels.get(DetailTab.Features)!.append(this.contentHeading, this.capabilities);
		this.instructions = this.panels.get(DetailTab.Instructions)!;
		this.info = h(mainWindow.document, 'aside'); this.info.className = 'extension-detail-info'; this.info.setAttribute('aria-label', localize({ bundle: 'ash.extensions', key: 'detailInformation' }, 'Additional information'));
		this.links = h(mainWindow.document, 'div'); this.links.className = 'extension-detail-links';
		body.append(article, this.info);
		this.domNode.append(header, tabHost, body);
		// The host owns the viewport allocation; document height follows its rendered content.
		this._register(observeElementSize(container, dimension => this.layout(dimension)));
		this.header.title.tabIndex = -1;
		const scope = this._register(this.contextKeys.createScoped(this.domNode)); scope.createKey('extensionsDetailsFocused', true);
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 100, name: `extensions-details-${type}-${generateUuid()}`, when: ContextKeyExpr.has('extensionsDetailsFocused'),
				getProvider: () => {
					const focused = mainWindow.document.activeElement;
					if (!this.currentInput || !(focused instanceof HTMLElement) || !this.domNode.contains(focused)) { return undefined; }
					return new AccessibleContentProvider(AccessibleViewProviderId.Extensions, { type }, () => type === AccessibleViewType.View ? this.domNode.innerText : localize({ bundle: 'ash.extensions', key: 'detailsHelp' }, 'These are the selected plugin, skill, service account or MCP server details. The header contains identity, publisher and actions. Use Tab to reach the tabs, then Left and Right to move and Enter to select. The first tab shows a summary or README. Other tabs show features, permissions, tools or skill instructions and diagnostics. In Permissions, use the arrow button on a tool row to show or hide its name, inputs and raw schema. In the Skills tab, press Enter on a skill to open its details and manage it separately. Additional information moves below the content in a narrow editor. Open package opens the owning package for installation and permissions. The switch at the right of the header identity enables or disables the selected resource. Press Space to toggle it. For a service account, the switch connects or disconnects while preserving authorization and credentials. Service account details offer sign-in, API token connection, disconnect or sign-out according to the service. Associated MCP status appears in the account details; Open MCP server details shows its tools and diagnostics. Disconnect keeps the package installed. MCP server details show runtime status and diagnostics, with Edit, Connect, Disconnect and Remove for independent servers; the header switch controls saved enablement. Enablement is saved; connection actions control the running instance. Operations refresh the owning service state. Escape cancels a dialog.') + (this.options.accessibilityHelp ? `\n\n${this.options.accessibilityHelp}` : ''), () => focused.focus(), AccessibilityVerbositySettingId.Extensions);
				},
			}));
		}
	}

	public async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		if (!(input instanceof ExtensionsInput) && !(input instanceof ExtensionsCapabilityInput)) { throw new TypeError('Extensions editor requires an Extensions input'); }
		if (!this.currentInput?.matches(input)) { this.pluginPanels = undefined; this.hasPluginSkills = false; this.selectedTab = DetailTab.Details; this.scrollable.scrollTo(0, 0); }
		this.currentInput = input; this.currentSignal = signal;
		this.domNode.classList.toggle('package-page', this.isPackagePage);
		const version = ++this.loadVersion;
		this.actionResources.clear();
		this.header.enablement.element.hidden = true;
		this.documentResources.clear(); this.readme.replaceChildren(); this.instructions.replaceChildren(); this.instructionsLoader = undefined; this.instructionsPending = undefined;
		this.header.iconImage.classList.remove('ash-dark-ink-icon');
		this.header.iconImage.removeAttribute('src'); this.header.iconImage.hidden = true; this.header.iconText.hidden = false;
		this.header.title.textContent = input.getName();
		this.header.iconText.replaceChildren();
		const renderIcon = input instanceof ExtensionsCapabilityInput ? this.options.renderCapabilityIcon : undefined;
		if (input instanceof ExtensionsInput) {
			const glyph = this.isPackagePage && input.source === ExtensionsInputSource.Registry
				? getRegistryPluginIcon(input.summary.id) : Lxicon.extensions;
			appendLabelIcon(this.header.iconText, glyph);
			const icon = input.getIcon();
			if (icon instanceof URI) { this.header.iconImage.src = icon.toString(); }
			if (input.source === ExtensionsInputSource.Registry) {
				void this.extensions.getPackageIcon(input.summary.id, input.summary.version).then(src => {
					if (src && !signal.aborted && !this.isDisposed && version === this.loadVersion) {
						setRegistryIcon(this.header.iconImage, src);
					}
				});
			}
		} else if (renderIcon) {
			renderIcon(this.header.iconText);
		} else {
			this.header.iconText.textContent = [...input.getName()].slice(0, 2).join('').toUpperCase();
		}
		this.header.attribution.textContent = ''; this.header.attribution.hidden = true;
		this.header.metadata.classList.remove('extension-summary');
		this.header.metadata.textContent = input instanceof ExtensionsInput ? `${input.summary.id} · ${input.summary.version}` : '';
		this.header.description.textContent = input instanceof ExtensionsInput ? input.summary.description : '';
		this.renderOverview();
		this.featuresLabel = input instanceof ExtensionsCapabilityInput ? input.target.kind === 'connector' ? localize({ bundle: 'ash.extensions', key: 'connectionAccount' }, 'Service account') : input.target.kind === 'skill' ? localize({ bundle: 'ash.extensions', key: 'detailDiagnostics' }, 'Diagnostics') : localize({ bundle: 'ash.extensions', key: 'mcpToolsHeading' }, 'Tools') : input.source === ExtensionsInputSource.Local ? localize({ bundle: 'ash.extensions', key: 'pluginPermissionsHeading' }, 'Permissions') : localize({ bundle: 'ash.extensions', key: 'detailFeatures' }, 'Features');
		this.renderTabs();
		this.renderInfo([input instanceof ExtensionsInput
			? this.packageInfo(input.summary.id, input.summary.version, input.summary.uiTargets, [
				{ editorOnly: true, label: localize({ bundle: 'ash.extensions', key: 'detailSource' }, 'Source'), value: input.source === ExtensionsInputSource.BuiltIn ? localize({ bundle: 'ash.extensions', key: 'builtInFilter' }, 'Built-in') : input.source === ExtensionsInputSource.Local ? localize({ bundle: 'ash.extensions', key: 'localPlugin' }, 'Local plugin') : localize({ bundle: 'ash.extensions', key: 'detailRegistry' }, 'Extensions registry') },
			]) : {
				label: localize({ bundle: 'ash.extensions', key: 'detailInstallation' }, 'Installation'),
				rows: [{ label: localize({ bundle: 'ash.extensions', key: 'detailIdentifier' }, 'Identifier'), value: input.getName() }],
			}]);
		this.capabilities.textContent = '';
		this.contentHeading.textContent = localize({ bundle: 'ash.extensions', key: 'capabilities' }, 'Capabilities');
		this.header.status.textContent = localize({ bundle: 'ash.extensions', key: 'loading' }, 'Loading Extensions…');
		const button = (label: string, action: () => Promise<void>, enabled = true, presentation: 'primary' | 'secondary' = 'secondary', allowWhileWorking = false) => {
			const control = this.actionResources.add(new Button(this.header.actions, {
				...defaultButtonStyles,
				label,
				presentation,
				enabled,
			}));
			this.actionResources.add(control.onDidClick(() => {
				if (this.working) { if (allowWhileWorking) { void action(); } return; }
				this.working = true; this.header.enablement.busy = true;
				this.domNode.setAttribute('aria-busy', 'true');
				void action().catch(error => { if (!this.isDisposed && version === this.loadVersion) { this.header.status.textContent = error instanceof Error ? error.message : String(error); } }).finally(() => { this.working = false; if (!this.isDisposed) { this.header.enablement.busy = false; this.domNode.setAttribute('aria-busy', 'false'); } });
			}));
			return control;
		};
		if (input instanceof ExtensionsCapabilityInput) {
			const target = input.target;
			if (target.kind === 'connector') {
				const catalog = await this.connectors.list();
				if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
				const connector = catalog.connectors.find(entry => entry.id === target.connectorId);
				if (!connector) { this.header.status.textContent = localize({ bundle: 'ash.extensions', key: 'connectorMissing' }, 'This connection is no longer available. Refresh Connections.'); return; }
				const serverId = connector.mcpServerId ?? connector.mcpDeclarationId;
				const account = connector.state.status === 'connected' || connector.state.status === 'reauthorizationRequired' ? connector.state.account : undefined;
				const state = describeConnectorState(connector.state, connector.enabled);
				const info: DetailInfoSection[] = [{
					label: localize({ bundle: 'ash.extensions', key: 'connectionAccount' }, 'Service account'), rows: [
						{ label: localize({ bundle: 'ash.extensions', key: 'connectorAccountId' }, 'Account ID'), value: account?.id ?? '' },
						{ label: localize({ bundle: 'ash.extensions', key: 'connectorAccountName' }, 'Account name'), value: account?.displayName ?? '' },
						{ label: localize({ bundle: 'ash.extensions', key: 'mcpState' }, 'Status'), value: state },
					]
				}];
				const content = [
					localize({ bundle: 'ash.extensions', key: 'connectorLifecycle' }, 'Connecting or disconnecting this service keeps its package installed. Skills are managed separately.'),
					connector.state.status === 'unavailable' ? connector.state.reason : '',
				];
				if (serverId) {
					const [result] = await Promise.allSettled([this.mcpStatus.isAvailable ? this.mcpStatus.read() : Promise.resolve(undefined)]);
					if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
					const snapshot = result.status === 'fulfilled' ? result.value : undefined;
					const server = snapshot?.servers.find(entry => entry.id === connector.mcpServerId);
					const mcpState = server ? describeMcpServerState(server.state) : snapshot
						? localize({ bundle: 'ash.extensions', key: 'mcpStatusNotReported' }, 'No runtime status reported')
						: localize({ bundle: 'ash.extensions', key: 'mcpStatusUnavailable' }, 'MCP server status is unavailable.');
					const diagnostic = result.status === 'rejected'
						? localize({ bundle: 'ash.extensions', key: 'mcpStatusReadFailed' }, 'Could not load MCP server status: {0}', String(result.reason))
						: server?.state.status === 'unavailable' ? server.state.reason : '';
					this.featuresLabel = localize({ bundle: 'ash.extensions', key: 'connectionMcpServer' }, 'MCP server');
					this.renderTabs();
					content.push(serverId, mcpState, diagnostic);
					info.push({
						label: this.featuresLabel, rows: [
							{ label: localize({ bundle: 'ash.extensions', key: 'detailIdentifier' }, 'Identifier'), value: serverId },
							{ label: localize({ bundle: 'ash.extensions', key: 'mcpState' }, 'Status'), value: mcpState },
							{ label: localize({ bundle: 'ash.extensions', key: 'mcpDiagnostic' }, 'Diagnostic'), value: diagnostic },
							...(server ? [{ label: localize({ bundle: 'ash.extensions', key: 'mcpToolsHeading' }, 'Tools'), value: String(server.toolCount) }] : []),
						]
					});
				}
				this.header.title.textContent = connector.displayName;
				this.header.metadata.textContent = connector.id;
				this.header.description.textContent = serverId
					? [connector.description, localize({ bundle: 'ash.extensions', key: 'connectionAccountDescription' }, 'This connection uses a service account. Account authorization and the associated MCP server have separate statuses.')].filter(Boolean).join('\n\n')
					: connector.description;
				this.header.status.textContent = state;
				this.renderOverview();
				this.contentHeading.textContent = this.featuresLabel;
				this.capabilities.textContent = content.filter(Boolean).join('\n\n');
				this.renderInfo(info);
				const apply = async (operation: () => Promise<void | false>): Promise<void> => {
					let failure: unknown;
					try { if (await operation() === false) { return; } } catch (error) { failure = error; }
					if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
					const refresh = this.setInput(input, signal);
					const refreshVersion = this.loadVersion;
					await refresh;
					if (signal.aborted || this.isDisposed || refreshVersion !== this.loadVersion) { return; }
					if (failure !== undefined) {
						const message = failure instanceof Error ? failure.message : String(failure);
						this.header.status.textContent = `${this.header.status.textContent} · ${message}`;
						alert(message);
					} else { announceStatus(this.header.status.textContent ?? ''); }
					this.focus();
				};
				if (connector.canConnectOAuth) {
					button(localize({ bundle: 'ash.extensions', key: 'mcpSignIn' }, 'Sign in'), () => apply(() => this.connectors.connectOAuth(connector, catalog.generation)));
				}
				if (connector.canConnectApiToken) {
					button(localize({ bundle: 'ash.extensions', key: 'connectorConnectToken' }, 'Connect with API token'), () => apply(async () => {
						const token = await promptConnectorApiToken(this.dialogs, connector.displayName);
						if (!token || signal.aborted || this.isDisposed || version !== this.loadVersion) { return false; }
						await this.connectors.connectApiToken(connector, catalog.generation, token);
					}));
				}
				this.renderEnablement({
					label: localize({ bundle: 'ash.extensions', key: 'connectService' }, 'Connect service'),
					checked: connector.enabled && (connector.state.status === 'connected' || connector.state.status === 'connecting'),
					enabled: connector.state.status === 'connected' || connector.canConnectOAuth || connector.canConnectApiToken,
					change: async checked => {
						if (connector.state.status === 'connected') { await this.connectors.setEnabled(connector, catalog.generation, checked); return; }
						if (connector.canConnectOAuth) { await this.connectors.connectOAuth(connector, catalog.generation); return; }
						const token = await promptConnectorApiToken(this.dialogs, connector.displayName);
						if (!token || signal.aborted || this.isDisposed || version !== this.loadVersion) { return false; }
						await this.connectors.connectApiToken(connector, catalog.generation, token);
					},
				});
				if (connector.canRefreshOAuth) { button(localize({ bundle: 'ash.extensions', key: 'refresh' }, 'Refresh'), () => apply(() => this.connectors.refreshOAuth(connector))); }
				if (connector.canRevokeOAuth) { button(localize({ bundle: 'ash.extensions', key: 'mcpSignOut' }, 'Sign out'), () => apply(() => this.connectors.revokeOAuth(connector, catalog.generation))); }
				const mcpServerId = connector.mcpServerId;
				if (mcpServerId) {
					button(localize({ bundle: 'ash.extensions', key: 'connectionMcpDetails' }, 'Open MCP server details'), async () => {
						await this.openDetails(new ExtensionsCapabilityInput({ kind: 'mcp', serverId: mcpServerId }));
					});
				}
				return;
			}
			if (target.kind === 'skill') {
				this.contentHeading.textContent = localize({ bundle: 'ash.extensions', key: 'detailDiagnostics' }, 'Diagnostics');
				const snapshot = await this.prompts.readSkillManagement(target.sessionId);
				if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
				const skill = snapshot.catalog.skills.find(skill => skill.id.source === target.source && skill.id.name === target.name);
				if (!skill) { this.header.status.textContent = localize({ bundle: 'ash.extensions', key: 'skillMissing' }, 'This skill is no longer available. Refresh Skills.'); return; }
				this.header.description.textContent = skill.description;
				this.renderOverview();
				this.header.description.textContent = getSkillSummary(skill);
				this.renderMetadata(skill.metadata?.author, skill.metadata?.version, skill.metadata?.['updated-at']);
				this.renderInfo([{
					label: localize({ bundle: 'ash.extensions', key: 'skillDetails' }, 'Skill details'), rows: [
						{ label: localize({ bundle: 'ash.extensions', key: 'detailIdentifier' }, 'Identifier'), value: skill.id.name },
						{ label: localize({ bundle: 'ash.extensions', key: 'detailSource' }, 'Source'), value: skill.id.source },
						{ label: localize({ bundle: 'ash.extensions', key: 'detailCompatibility' }, 'Compatibility'), value: skill.compatible ? localize({ bundle: 'ash.extensions', key: 'skillCompatible' }, 'Compatible') : localize({ bundle: 'ash.extensions', key: 'skillCompatibilityUnknown' }, 'Compatibility unknown') },
					]
				}]);
				this.header.status.textContent = '';
				this.addResourceLink('SKILL.md', async () => {
					await this.editors.openEditor({ resource: skill.uri, label: `${skill.id.name}/SKILL.md`, languageId: 'markdown', readOnly: true }, { pinned: true });
				});
				this.capabilities.textContent = [
					skill.compatible ? localize({ bundle: 'ash.extensions', key: 'skillCompatible' }, 'Compatible') : localize({ bundle: 'ash.extensions', key: 'skillCompatibilityUnknown' }, 'Compatibility unknown'),
					localize({ bundle: 'ash.extensions', key: 'skillInvoke' }, 'Invoke enabled skills with ${0} in chat.', skill.id.name),
					...(snapshot.diagnostics.length ? snapshot.diagnostics.map(entry => `${entry.source}${entry.subject ? ` / ${entry.subject}` : ''}: ${entry.message}`) : [localize({ bundle: 'ash.extensions', key: 'skillNoDiagnostics' }, 'No skill diagnostics.')]),
				].join('\n\n');
				this.instructionsLoader = async () => {
					this.instructions.textContent = localize({ bundle: 'ash.extensions', key: 'detailInstructionsLoading' }, 'Loading skill instructions…');
					const cancellation = new CancellationTokenSource();
					const cancel = (): void => cancellation.cancel();
					signal.addEventListener('abort', cancel, { once: true });
					this.actionResources.add(toDisposable(() => { signal.removeEventListener('abort', cancel); cancellation.dispose(true); }));
					const parsed = await this.prompts.parseNew(skill.uri, cancellation.token);
					if (!signal.aborted && !this.isDisposed && version === this.loadVersion) { this.renderDocument(this.instructions, parsed.body?.getContent() ?? '', { prompt: parsed }); }
				};
				if (this.selectedTab === DetailTab.Instructions) { this.selectTab(DetailTab.Instructions); }
				this.renderEnablement({
					label: localize({ bundle: 'ash.extensions', key: 'enableSkill' }, 'Enable skill'), checked: skill.enabled,
					change: checked => this.prompts.setSkillEnablement(skill.id, checked, snapshot.revision, target.sessionId)
				});
				return;
			}
			this.contentHeading.textContent = localize({ bundle: 'ash.extensions', key: 'mcpToolsHeading' }, 'Tools');
			const [installedResult, statusResult, catalogResult, configurationResult] = await Promise.allSettled([
				this.extensions.listInstalled(),
				this.mcpStatus.isAvailable ? this.mcpStatus.read() : Promise.resolve(undefined),
				this.languageModelTools.isAvailable ? this.languageModelTools.refresh().then(() => [...this.languageModelTools.getAllToolsIncludingDisabled()]) : Promise.resolve(undefined),
				this.mcpManagement.isAvailable ? this.mcpManagement.readConfiguration() : Promise.resolve(undefined),
			]);
			if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
			const installed = installedResult.status === 'fulfilled' ? installedResult.value : [];
			const installation = installed.find(entry => entry.installationId === target.installationId);
			const capability = installation?.capabilities.find(entry => entry.kind === 'mcp' && entry.reference.id === target.capabilityId);
			const snapshot = statusResult.status === 'fulfilled' ? statusResult.value : undefined;
			const server = snapshot?.servers.find(server => server.id === target.serverId);
			const configuration = configurationResult.status === 'fulfilled' ? configurationResult.value : undefined;
			const configuredServer = configuration?.servers.find(server => server.id === target.serverId);
			const statusLabel = server ? describeMcpServerState(server.state) : snapshot
				? localize({ bundle: 'ash.extensions', key: 'mcpStatusNotReported' }, 'No runtime status reported')
				: localize({ bundle: 'ash.extensions', key: 'mcpStatusUnavailable' }, 'MCP server status is unavailable.');
			const diagnostic = statusResult.status === 'rejected'
				? localize({ bundle: 'ash.extensions', key: 'mcpStatusReadFailed' }, 'Could not load MCP server status: {0}', String(statusResult.reason))
				: server?.state.status === 'unavailable' ? server.state.reason : '';
			const catalog = catalogResult.status === 'fulfilled' ? catalogResult.value : undefined;
			const tools = catalog?.filter(tool => tool.source === 'mcp' && tool.sourceDetails.includes(target.serverId)) ?? [];
			this.header.title.textContent = configuredServer?.displayName || server?.displayName || capability?.id || target.serverId;
			this.header.metadata.textContent = installation ? `${installation.package.id} · ${installation.package.version}` : target.serverId;
			this.header.description.textContent = [localize({ bundle: 'ash.extensions', key: 'detailMcpDescription' }, 'Tools provided by {0}.', this.header.title.textContent), localize({ bundle: 'ash.extensions', key: 'connectionServerDescription' }, 'This connection uses an MCP server. Its status and tools are shown here; an account is optional.')].join('\n\n');
			this.renderOverview();
			this.renderInfo([{
				label: localize({ bundle: 'ash.extensions', key: 'detailServer' }, 'Server'), rows: [
					{ label: localize({ bundle: 'ash.extensions', key: 'detailIdentifier' }, 'Identifier'), value: target.serverId },
					{ label: localize({ bundle: 'ash.extensions', key: 'mcpState' }, 'Status'), value: statusLabel },
					...(configuredServer?.enablement === 'disabled' ? [{
						label: localize({ bundle: 'ash.extensions', key: 'mcpSavedEnablement' }, 'Saved enablement'),
						value: localize({ bundle: 'ash.extensions', key: 'disabledState' }, 'Disabled'),
					}] : []),
					{ label: localize({ bundle: 'ash.extensions', key: 'mcpDiagnostic' }, 'Diagnostic'), value: diagnostic },
					{ label: localize({ bundle: 'ash.extensions', key: 'mcpOrigin' }, 'HTTP origin'), value: server?.httpOrigin ?? '' },
					{ label: localize({ bundle: 'ash.extensions', key: 'detailPackage' }, 'Package'), value: installation?.package.id ?? '' },
					{ label: localize({ bundle: 'ash.extensions', key: 'detailVersion' }, 'Version'), value: installation?.package.version ?? '' },
					{ label: localize({ bundle: 'ash.extensions', key: 'detailContract' }, 'Contract version'), value: capability?.contractVersion ?? '' },
					{ label: localize({ bundle: 'ash.extensions', key: 'mcpToolsHeading' }, 'Tools'), value: server ? String(server.toolCount) : '' },
				]
			}]);
			this.header.status.textContent = [statusLabel, diagnostic,
				installedResult.status === 'rejected' ? localize({ bundle: 'ash.extensions', key: 'mcpPackagesReadFailed' }, 'Could not load installed packages: {0}', String(installedResult.reason)) : '',
				configurationResult.status === 'rejected' ? localize({ bundle: 'ash.extensions', key: 'mcpConfigurationReadFailed' }, 'Could not load MCP configuration: {0}', String(configurationResult.reason)) : '',
			].filter(Boolean).join(' · ');
			this.capabilities.textContent = [
				...(capability ? [localize({ bundle: 'ash.extensions', key: 'mcpContract' }, 'Contract version: {0}', capability.contractVersion), localize({ bundle: 'ash.extensions', key: 'localExtensionPermissions' }, 'Requested permissions: {0}', capability.permissions.join(', '))] : []),
				catalogResult.status === 'rejected' ? localize({ bundle: 'ash.extensions', key: 'mcpToolsReadFailed' }, 'Could not load tool descriptions: {0}', String(catalogResult.reason)) : '',
				server?.toolCount === 0 ? localize({ bundle: 'ash.extensions', key: 'mcpNoTools' }, 'No tools are currently registered for this server.') : '',
				...tools.map(tool => `${tool.displayName}\n${tool.modelDescription}`),
			].filter(Boolean).join('\n\n');
			if (configuredServer && configuration) {
				const operationLifetime = new AbortController();
				this.actionResources.add(toDisposable(() => operationLifetime.abort()));
				const operationSignal = AbortSignal.any([signal, operationLifetime.signal]);
				// Acknowledged lifecycle intent is not connection success. Render only a fresh backend snapshot.
				const apply = async (operation: () => Promise<unknown>): Promise<void> => {
					let failure: unknown;
					let result: unknown;
					try { result = await operation(); } catch (error) { failure = error; }
					// Cancelling a dialog keeps its originating control alive for the dialog's focus restoration.
					if (result === false) { return; }
					if (!signal.aborted && !this.isDisposed && version === this.loadVersion) {
						const refresh = this.setInput(input, signal);
						const refreshVersion = this.loadVersion;
						await refresh;
						if (signal.aborted || this.isDisposed || refreshVersion !== this.loadVersion) { return; }
						if (failure !== undefined) {
							const message = failure instanceof Error ? failure.message : String(failure);
							this.header.status.textContent = `${this.header.status.textContent} · ${message}`;
							alert(message);
						} else { announceStatus(this.header.status.textContent ?? ''); }
						this.focus();
					}
				};
				if (configuredServer.transport.type === 'streamableHttp' && this.mcpManagement.isOAuthAvailable) {
					let loginCancellation: AbortController | undefined;
					const cancel = button(localize({ bundle: 'ash.extensions', key: 'mcpCancelSignIn' }, 'Cancel sign-in'), async () => { loginCancellation?.abort(); }, false, 'secondary', true);
					button(localize({ bundle: 'ash.extensions', key: 'mcpSignIn' }, 'Sign in'), () => apply(async () => {
						loginCancellation = new AbortController(); cancel.enabled = true;
						this.header.status.textContent = localize({ bundle: 'ash.extensions', key: 'mcpWaitingSignIn' }, 'Complete sign-in in your browser.');
						announceStatus(this.header.status.textContent);
						try {
							const loginSignal = AbortSignal.any([operationSignal, loginCancellation.signal]);
							try { await this.mcpManagement.login(configuredServer.id, {}, loginSignal); }
							catch (error) {
								if (!(error instanceof McpOAuthClientRequiredError) || loginSignal.aborted) { throw error; }
								const details = await this.dialogs.input({
									title: localize({ bundle: 'ash.extensions', key: 'mcpSignIn' }, 'Sign in'), message: error.message,
									inputs: [
										{ placeholder: localize({ bundle: 'ash.extensions', key: 'mcpOAuthClientId' }, 'Registered OAuth client ID'), value: '' },
										{ placeholder: localize({ bundle: 'ash.extensions', key: 'mcpOAuthMetadataUrl' }, 'Client metadata URL (optional)'), value: '' },
									], primaryButton: localize({ bundle: 'ash.extensions', key: 'mcpSignIn' }, 'Sign in'),
								});
								if (!details.confirmed || loginSignal.aborted) { return false; }
								await this.mcpManagement.login(configuredServer.id, { clientId: details.values?.[0]?.trim() || undefined, clientMetadataUrl: details.values?.[1]?.trim() || undefined }, loginSignal);
							}
						} finally { cancel.enabled = false; loginCancellation = undefined; }
					}));
					button(localize({ bundle: 'ash.extensions', key: 'mcpSignOut' }, 'Sign out'), () => apply(() => this.mcpManagement.logout(configuredServer.id)));
				}
				button(localize({ bundle: 'ash.extensions', key: 'mcpEditServer' }, 'Edit MCP server'), () => apply(async () => {
					const id = await configureMcpServer(this.mcpManagement, this.dialogs, configuration, configuredServer, operationSignal);
					return id !== undefined;
				}));
				this.renderEnablement({
					label: localize({ bundle: 'ash.extensions', key: 'enableMcpServer' }, 'Enable MCP server'), checked: configuredServer.enablement === 'enabled',
					change: checked => this.mcpManagement.setEnablement(configuredServer.id, checked, configuration.revision)
				});
				button(localize({ bundle: 'ash.extensions', key: 'mcpConnect' }, 'Connect'), () => apply(() => this.mcpManagement.connect(configuredServer.id)), configuredServer.enablement === 'enabled');
				button(localize({ bundle: 'ash.extensions', key: 'mcpDisconnect' }, 'Disconnect'), () => apply(() => this.mcpManagement.disconnect(configuredServer.id)), configuredServer.enablement === 'enabled');
				button(localize({ bundle: 'ash.extensions', key: 'mcpRemoveServer' }, 'Remove MCP server'), () => apply(async () => {
					const review = await this.dialogs.confirm({
						title: localize({ bundle: 'ash.extensions', key: 'mcpRemoveServer' }, 'Remove MCP server'),
						message: localize({ bundle: 'ash.extensions', key: 'mcpRemoveConfirmation' }, 'Remove {0} ({1}) from your configuration?', configuredServer.displayName, configuredServer.id),
						primaryButton: localize({ bundle: 'ash.extensions', key: 'mcpRemove' }, 'Remove'),
					});
					if (!review.confirmed || signal.aborted || this.isDisposed || version !== this.loadVersion) { return false; }
					await this.mcpManagement.remove(configuredServer.id, configuration.revision);
					return true;
				}));
			}
			if (!configuredServer) { this.renderEnablement({ label: localize({ bundle: 'ash.extensions', key: 'enableMcpServer' }, 'Enable MCP server'), checked: !!server && server.state.status !== 'disabled', enabled: false }); }
			if (installation && capability) {
				button(localize({ bundle: 'ash.extensions', key: 'openPackage' }, 'Open package'), async () => {
					await this.openDetails(new ExtensionsInput({ id: installation.package.id, version: installation.package.version, displayName: installation.package.id, description: '', packageType: 'plugin' }, installation.installationId));
				});
			}
			button(localize({ bundle: 'ash.extensions', key: 'refresh' }, 'Refresh'), async () => {
				await this.setInput(input, signal);
				if (!signal.aborted && !this.isDisposed && this.currentInput === input) { this.focus(); }
			});
			return;
		}

		const setEnabled = (checked: boolean) => changeExtensionEnablement(input, this.enablement, this.extensions, this.plugins, this.editorExtensions, { enabled: checked });
		if (input.source === ExtensionsInputSource.BuiltIn) {
			const catalog = await this.editorExtensions.list('cached', { includeDisabled: true });
			if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
			const extension = catalog.extensions.find(value => value.sourceKind === 'builtIn' && value.id === input.summary.id);
			if (!extension) { throw new Error(localize({ bundle: 'ash.extensions', key: 'extensionMissing' }, 'This extension is no longer installed. Refresh Extensions.')); }
			const rawManifest = JSON.parse(extension.manifestJson);
			const manifest = JSON.parse(this.isPackagePage || rawManifest.ashAgentPlugin
				? await this.localization.localizeManifest(extension.id, extension.manifestJson, catalog.generation)
				: extension.manifestJson);
			if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
			const contributions = getBuiltInAgentPlugin(manifest, this.header.icon.ownerDocument, this.isPackagePage ? ExtensionUiTarget.Agents : ExtensionUiTarget.IDE);
			const plugin = this.isPackagePage ? contributions : undefined;
			this.renderPluginSkills(builtInSkillOwner(contributions));
			if (plugin) {
				this.header.iconImage.removeAttribute('src');
				this.header.iconImage.hidden = true;
				this.header.iconText.hidden = false;
				this.header.iconText.replaceChildren();
				appendLabelIcon(this.header.iconText, plugin.icon);
			}
			const developer = plugin ? getExtensionAttribution(manifest) : '';
			this.renderInfo([this.packageInfo(extension.id, extension.version, manifest.ashUiTargets, [
				{ label: localize({ bundle: 'ash.extensions', key: 'detailUpdateDate' }, 'Last updated'), value: plugin?.updatedAt ?? '' },
				{ editorOnly: true, label: localize({ bundle: 'ash.extensions', key: 'detailSource' }, 'Source'), value: localize({ bundle: 'ash.extensions', key: 'builtInFilter' }, 'Built-in') },
			], developer ? {
				label: localize({ bundle: 'ash.extensions', key: 'detailDeveloperHeading' }, 'Developer'),
				value: developer,
				verified: developer === 'Ash' && extension.id.startsWith('ash.'),
			} : undefined)]);
			this.header.status.textContent = '';
			void this.loadPackageDocument(input, signal, version, this.isPackagePage ? { descriptor: extension, generation: catalog.generation, manifest } : undefined);
			if ((manifest.ashRuntime?.kind === 'rust' && !manifest.browser) || !!manifest.ashLanguageServers) {
				const catalog = await this.extensions.listBuiltInProviders();
				if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
				const provider = catalog.providers.find(value => value.id === extension.id);
				this.pluginPanels = plugin && provider ? this.documentResources.add(this.instantiation.createInstance(
					BuiltInPluginPanels, { overview: this.panels.get(DetailTab.Details)!, permissions: this.panels.get(DetailTab.Permissions)! },
					plugin, provider, catalog,
				)) : undefined;
				this.renderTabs();
				if (!provider) { this.header.status.textContent = localize({ bundle: 'ash.extensions', key: 'backendUnavailable' }, 'This provider is unavailable on the connected backend.'); return; }
				this.capabilities.textContent = (manifest.ashRuntime?.capabilities ?? manifest.ashLanguageServers?.servers?.map((server: { id: string; }) => server.id) ?? []).join('\n');
				if (!catalog.canChangeEnablement) {
					this.header.status.textContent = localize({ bundle: 'ash.extensions', key: 'providerEnablementReadOnly' }, 'This connection cannot enable or disable backend providers. Use an authorized desktop or remote host to manage this provider.');
				}
				this.renderEnablement({ label: localize({ bundle: 'ash.extensions', key: 'enableExtension' }, 'Enable extension'), checked: provider.enabled, enabled: catalog.canChangeEnablement === true, change: setEnabled });
				return;
			}
			const enabled = !this.enablement.getDisabledExtensions().some(value => value.id === extension.id.toLowerCase());
			const features = Object.keys(manifest.contributes ?? {});
			if (!this.isPackagePage && enabled && contributions?.tools.size && this.languageModelTools.isAvailable) {
				await this.languageModelTools.refresh();
				if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
				for (const tool of this.languageModelTools.getAllToolsIncludingDisabled()) {
					const info = contributions.tools.get(tool.id);
					if (info && tool.source === 'host' && tool.exposure !== 'hidden') {
						features.push(`${info.label} · ${tool.id}\n${info.description}`);
					}
				}
			}
			this.capabilities.textContent = features.join('\n');
			if (manifest.contributes?.localizations?.length) {
				this.header.status.textContent = localize({ bundle: 'ash.extensions', key: 'languagePackEnablement' }, 'Language packs are managed through the display language setting and cannot be disabled.');
			}
			this.renderEnablement({ label: localize({ bundle: 'ash.extensions', key: 'enableExtension' }, 'Enable extension'), checked: enabled, enabled: !manifest.contributes?.localizations?.length, change: setEnabled });
			return;
		}
		if (input.source === ExtensionsInputSource.Local) {
			const catalog = await this.plugins.list();
			if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
			const plugin = findInstalledPlugin(catalog.packages, input);
			if (!plugin) { throw new Error(localize({ bundle: 'ash.extensions', key: 'extensionMissing' }, 'This extension is no longer installed. Refresh Extensions.')); }
			this.header.status.textContent = '';
			this.contentHeading.textContent = localize({ bundle: 'ash.extensions', key: 'pluginPermissionsHeading' }, 'Permissions');
			this.renderPluginSkills(localSkillOwner(plugin));
			this.renderInfo([this.packageInfo(plugin.id, plugin.version, plugin.uiTargets, [
				{ editorOnly: true, label: localize({ bundle: 'ash.extensions', key: 'detailSource' }, 'Source'), value: localize({ bundle: 'ash.extensions', key: 'localPlugin' }, 'Local plugin') },
				{ label: localize({ bundle: 'ash.extensions', key: 'detailDigest' }, 'Package digest'), value: plugin.digest },
			])]);
			this.capabilities.textContent = [localize({ bundle: 'ash.extensions', key: 'localExtensionDigest' }, 'Package digest: {0}', plugin.digest), ...plugin.permissions.map(describePluginPermission)].join('\n\n');
			this.renderEnablement({
				label: localize({ bundle: 'ash.extensions', key: 'enableExtension' }, 'Enable extension'),
				checked: plugin.enabled,
				enabled: plugin.enabled || !plugin.revoked,
				change: async checked => {
					using target = new AgentPluginEditorInput(input.summary, plugin.digest);
					await changeExtensionEnablement(target, this.enablement, this.extensions, this.plugins, this.editorExtensions, { enabled: checked });
				},
			});
			button(plugin.granted ? localize({ bundle: 'ash.extensions', key: 'revokeLocalExtension' }, 'Revoke permissions') : localize({ bundle: 'ash.extensions', key: 'grantLocalExtension' }, 'Grant permissions'), async () => { await reviewLocalExtensionPermissions(plugin, this.plugins, this.dialogs); if (!signal.aborted && !this.isDisposed && version === this.loadVersion) { await this.setInput(input, signal); } }, plugin.granted || !plugin.revoked);
			button(localize({ bundle: 'ash.extensions', key: 'uninstall' }, 'Uninstall'), async () => {
				if (!await uninstallAgentPlugin(plugin, this.plugins, this.dialogs)) { return; }
				if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
				this.clearInput(); this.header.actions.replaceChildren();
				this.header.status.textContent = localize({ bundle: 'ash.extensions', key: 'uninstalled' }, 'Uninstalled');
			}, !plugin.enabled && !plugin.granted);
			return;
		}
		const installed = await this.extensions.listInstalled();
		if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
		const installation = installed.find(entry => input.installationId ? entry.installationId === input.installationId : entry.package.id === input.summary.id && entry.package.version === input.summary.version);
		// Installed operations remain available even if every registry is offline.
		const details = await this.extensions.get(input.summary.id, input.summary.version).catch(error => {
			if (!installation) { throw error; }
			return undefined;
		});
		if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
		this.header.title.textContent = details?.displayName ?? input.summary.displayName;
		this.header.description.textContent = details?.description ?? input.summary.description;
		this.header.metadata.textContent = [input.summary.id, input.summary.version, details?.license].filter(Boolean).join(' · ');
		this.renderOverview();
		const info = this.packageInfo(input.summary.id, input.summary.version, details ? details.uiTargets : input.summary.uiTargets, [
			{ label: localize({ bundle: 'ash.extensions', key: 'detailLicense' }, 'License'), value: details?.license ?? '' },
			{ editorOnly: true, label: localize({ bundle: 'ash.extensions', key: 'detailSource' }, 'Source'), value: details ? details.source === 'official' ? localize({ bundle: 'ash.extensions', key: 'official' }, 'Official package') : localize({ bundle: 'ash.extensions', key: 'thirdParty' }, 'Third-party package') : '' },
			{ label: localize({ bundle: 'ash.extensions', key: 'detailDigest' }, 'Package digest'), value: installation?.package.digest ?? '' },
		]);
		this.renderInfo([info]);
		this.renderPluginSkills((details?.packageType ?? input.summary.packageType) === 'skill' ? undefined : registrySkillOwner(installation));
		const packageConnections = this.options.presentation === 'page' && installation ? this.readPackageConnections(installation) : undefined;
		if (input.summary.packageType === 'editorExtension' || input.summary.packageType === 'editor') { void this.loadPackageDocument(input, signal, version); }
		this.capabilities.textContent = details ? describeExtensionCapabilities(details) : installation?.capabilities.map(capability => `${capability.kind}: ${capability.id}`).join('\n') ?? '';
		const hasInstalled = installed.some(entry => entry.package.id === input.summary.id);
		this.header.status.textContent = installation?.state === 'pendingRemoval' ? localize({ bundle: 'ash.extensions', key: 'removalPending' }, 'Removal pending') : hasInstalled ? localize({ bundle: 'ash.extensions', key: 'installed' }, 'Installed · activation is separate') : '';

		const mutate = async (operation: 'install' | 'update' | 'uninstall') => {
			const result = await changeExtensionPackage(this.extensions, this.dialogs, this.notifications, operation, details, installation);
			if (result !== undefined && !this.isDisposed && version === this.loadVersion) {
				const nextInput = result ? new ExtensionsInput({ ...input.summary, version: result.package.version }, result.installationId) : input;
				try { await this.setInput(nextInput, signal); } finally { if (nextInput !== input) { nextInput.dispose(); } }
			}
		};
		if (installation) {
			button(localize({ bundle: 'ash.extensions', key: 'update' }, 'Update'), () => mutate('update'), installation.state === 'installed', 'primary');
			button(localize({ bundle: 'ash.extensions', key: 'uninstall' }, 'Uninstall'), () => mutate('uninstall'), installation.state === 'installed');
		} else if (!hasInstalled) { button(localize({ bundle: 'ash.extensions', key: 'install' }, 'Install'), () => mutate('install'), !!details, 'primary'); }
		if (installation && installation.state === 'installed') {
			const catalog = await this.extensions.listEditorExtensions();
			if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
			const policy = catalog.extensions.find(value => value.installationId === installation.installationId);
			if (policy) {
				this.header.status.textContent = '';
				this.renderEnablement({
					label: localize({ bundle: 'ash.extensions', key: 'enableExtension' }, 'Enable extension'), checked: policy.enabled,
					change: async checked => { using target = new ExtensionsInput(input.summary, installation.installationId); await changeExtensionEnablement(target, this.enablement, this.extensions, this.plugins, this.editorExtensions, { enabled: checked }); }
				});
				if (policy.entrypoint !== null || policy.granted) {
					button(policy.granted ? localize({ bundle: 'ash.extensions', key: 'revokeExtensionsExecution' }, 'Revoke execution authorization') : localize({ bundle: 'ash.extensions', key: 'grantExtensionsExecution' }, 'Authorize execution'), async () => { await reviewExtensionExecution(policy, this.extensions, this.dialogs); if (!signal.aborted && !this.isDisposed && version === this.loadVersion) { await this.setInput(input, signal); } });
				}
			}
		}
		if (hasInstalled) {
			button(localize({ bundle: 'ash.extensions', key: 'showInstalled' }, 'Show installed versions'), async () => {
				if (this.options.openInstalledVersions) return this.options.openInstalledVersions(input.summary.id);
				return this.commands.executeCommand('ash.extensions.installed', { query: input.summary.id });
			});
		}
		if (packageConnections) {
			const connections = await packageConnections;
			if (connections && !signal.aborted && !this.isDisposed && version === this.loadVersion) {
				this.renderInfo([connections, info]);
			}
		}
	}

	private async readPackageConnections(installation: ExtensionsInstalledPackage): Promise<DetailInfoSection | undefined> {
		const capabilities = installation.capabilities.filter(capability => capability.kind === 'mcp');
		const accountIds = new Set(installation.capabilities.filter(capability => capability.kind === 'connector')
			.map(capability => getMarketplaceConnectorId(installation.package.id, capability.id)));
		if (!capabilities.length && !accountIds.size) return undefined;
		const [accounts, runtime] = await Promise.allSettled([
			this.connectors.list(),
			capabilities.length && this.mcpStatus.isAvailable ? this.mcpStatus.read() : Promise.resolve(undefined),
		]);
		const label = localize({ bundle: 'ash.extensions', key: 'packageConnections' }, 'Plugin connections');
		const catalog = accounts.status === 'fulfilled' ? accounts.value : undefined;
		const issue = catalog?.packageIssues.get(installation.package.id);
		if (issue) {
			return { label, rows: [{ label: localize({ bundle: 'ash.extensions', key: 'mcpDiagnostic' }, 'Diagnostic'), value: describeConnectorPackageIssue(issue) }] };
		}
		const connectors = catalog?.connectors ?? [];
		const servers = runtime.status === 'fulfilled' ? runtime.value?.servers ?? [] : [];
		const missingStatus = runtime.status === 'fulfilled' && runtime.value
			? localize({ bundle: 'ash.extensions', key: 'mcpStatusNotReported' }, 'No runtime status reported')
			: localize({ bundle: 'ash.extensions', key: 'mcpStatusUnavailable' }, 'MCP server status is unavailable.');
		const rows = connectors.filter(entry => !entry.mcpDeclarationId && accountIds.has(entry.id))
			.map(entry => ({ label: entry.displayName, value: describeConnectorState(entry.state, entry.enabled) }));
		rows.push(...capabilities.map(capability => {
			const id = getMarketplaceMcpServerId(installation.package.id, capability.id);
			const connector = connectors.find(entry => entry.mcpDeclarationId === id || entry.mcpServerId === id);
			if (connector) {
				return { label: connector.displayName, value: describeConnectorState(connector.state, connector.enabled) };
			}
			const server = servers.find(entry => entry.id === id);
			return {
				label: server?.displayName || capability.id,
				value: server ? describeMcpServerState(server.state) : missingStatus,
			};
		}));
		return rows.length ? { label, rows } : undefined;
	}

	private renderEnablement(options: { readonly label: string; readonly checked: boolean; readonly enabled?: boolean; readonly change?: (checked: boolean) => Promise<unknown>; }): void {
		const input = this.currentInput!;
		const signal = this.currentSignal!;
		const version = this.loadVersion;
		const control = this.header.enablement;
		control.setAriaLabel(options.label);
		control.checked = options.checked;
		control.enabled = options.enabled !== false && options.change !== undefined;
		control.element.hidden = false;
		const change = options.change;
		if (!change) { return; }
		this.actionResources.add(control.onDidChange(checked => {
			if (this.working) { control.checked = options.checked; return; }
			this.working = true; control.busy = true;
			this.domNode.setAttribute('aria-busy', 'true');
			void (async () => {
				let failure: unknown;
				try {
					let result: unknown;
					try { result = await change(checked); } catch (error) { failure = error; }
					if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
					if (result === false && failure === undefined) { control.checked = options.checked; return; }
					const refresh = this.setInput(input, signal);
					const refreshVersion = this.loadVersion;
					await refresh;
					if (signal.aborted || this.isDisposed || refreshVersion !== this.loadVersion) { return; }
					if (failure !== undefined) {
						const message = failure instanceof Error ? failure.message : String(failure);
						this.header.status.textContent = [this.header.status.textContent, message].filter(Boolean).join(' · ');
						alert(message);
					} else {
						announceStatus(this.header.status.textContent || (control.checked ? localize({ bundle: 'ash.extensions', key: 'enabledState' }, 'Enabled') : localize({ bundle: 'ash.extensions', key: 'disabledState' }, 'Disabled')));
					}
				} catch (error) {
					if (!signal.aborted && !this.isDisposed && this.currentInput === input) {
						this.header.status.textContent = error instanceof Error ? error.message : String(error);
					}
				} finally {
					this.working = false;
					if (!this.isDisposed) {
						control.busy = false; this.domNode.setAttribute('aria-busy', 'false');
						const focused = mainWindow.document.activeElement;
						if (!signal.aborted && this.currentInput === input && !control.element.hidden
							&& (focused === mainWindow.document.body || (focused && this.domNode.contains(focused)))) {
							control.focus();
						}
					}
				}
			})();
		}));
	}

	private async openDetails(input: ExtensionsInput | ExtensionsCapabilityInput): Promise<void> {
		if (this.options.openDetails) {
			await this.options.openDetails(input);
		} else {
			await this.editors.openEditor(input);
		}
	}

	private renderMetadata(author: string | undefined, version: string | undefined, updated?: string): void {
		this.header.metadata.textContent = [
			author ? localize({ bundle: 'ash.extensions', key: 'detailDeveloper' }, 'Developer: {0}', author) : '',
			version ? localize({ bundle: 'ash.extensions', key: 'detailVersionValue' }, 'Version: {0}', version) : '',
			updated ? localize({ bundle: 'ash.extensions', key: 'detailUpdated' }, 'Updated: {0}', updated) : '',
		].filter(Boolean).join(' · ');
	}

	private get isPackagePage(): boolean {
		return this.options.presentation === 'page' && this.currentInput instanceof ExtensionsInput;
	}

	private renderOverview(overview?: string): void {
		this.overviewHeading.hidden = this.isPackagePage;
		this.overview.hidden = false;
		this.overviewHeading.textContent = localize({ bundle: 'ash.extensions', key: 'detailAbout' }, 'About');
		this.overview.textContent = overview ?? this.header.description.textContent;
	}

	private renderPluginSkills(owner: PluginSkillOwner | undefined): void {
		if (!this.isPackagePage && owner?.source !== ExtensionsInputSource.BuiltIn) { return; }
		const visibilityChanged = (visible: boolean) => {
			if (this.hasPluginSkills === visible) { return; }
			this.hasPluginSkills = visible;
			this.renderTabs();
		};
		if (!owner) { visibilityChanged(false); return; }
		const skills = this.documentResources.add(this.instantiation.createInstance(
			PluginSkills, this.panels.get(DetailTab.Skills)!, owner, this.options.sessionId,
			(input: ExtensionsCapabilityInput) => this.openDetails(input), visibilityChanged,
		));
		void skills.refresh();
	}

	private renderTabs(): void {
		const label = this.isPackagePage
			? localize({ bundle: 'ash.extensions', key: 'detailOverview' }, 'Overview')
			: localize({ bundle: 'ash.extensions', key: 'detailDetails' }, 'Details');
		const tabs = [{ id: DetailTab.Details, label }];
		if (this.currentInput instanceof ExtensionsCapabilityInput && this.currentInput.target.kind === 'skill') {
			tabs.push({ id: DetailTab.Instructions, label: localize({ bundle: 'ash.extensions', key: 'detailInstructions' }, 'Instructions') });
		}
		tabs.push({ id: DetailTab.Features, label: this.featuresLabel });
		if (this.pluginPanels?.permissions) {
			tabs.push({ id: DetailTab.Permissions, label: localize({ bundle: 'ash.extensions', key: 'pluginPermissionsHeading' }, 'Permissions') });
		}
		if (this.hasPluginSkills) {
			tabs.push({ id: DetailTab.Skills, label: localize({ bundle: 'ash.extensions', key: 'filterSkills' }, 'Skills') });
		}
		if (!tabs.some(tab => tab.id === this.selectedTab)) { this.selectedTab = DetailTab.Details; }
		this.info.hidden = this.selectedTab === DetailTab.Permissions || this.selectedTab === DetailTab.Skills;
		this.domNode.classList.toggle('showing-plugin-list', this.info.hidden);
		this.tabs.setTabs(tabs.map(tab => ({ ...tab, value: tab.id, tabId: `${this.tabPrefix}-${tab.id}-tab`, panelId: `${this.tabPrefix}-${tab.id}-panel`, ariaDescription: this.configuration.getValue<boolean>(AccessibilityVerbositySettingId.Extensions) ? localize({ bundle: 'ash.extensions', key: 'focusHint' }, 'Extensions. Use Tab to navigate and Alt+F1 for help.') : undefined })), this.selectedTab);
		for (const [tab, panel] of this.panels) { panel.hidden = tab !== this.selectedTab; }
	}

	private selectTab(tab: DetailTab): void {
		this.selectedTab = tab; this.renderTabs();
		if (tab === DetailTab.Instructions && this.instructionsLoader && !this.instructionsPending && !this.instructions.querySelector('.ash-markdown')) {
			const version = this.loadVersion;
			this.instructionsPending = this.instructionsLoader().catch(error => { if (!this.isDisposed && version === this.loadVersion) { this.instructions.textContent = error instanceof Error ? error.message : String(error); } }).finally(() => { if (version === this.loadVersion) { this.instructionsPending = undefined; } });
		}
	}

	private packageInfo(id: string, version: string, targets: readonly ExtensionUiTarget[] | undefined, rows: readonly DetailInfoRow[], developer?: DetailInfoRow): DetailInfoSection {
		const windows = this.isPackagePage ? [
			...(targets?.includes(ExtensionUiTarget.IDE) ? [localize({ bundle: 'ash.extensions', key: 'uiTargetsIdeTag' }, 'IDE')] : []),
			...(targets?.includes(ExtensionUiTarget.Agents) ? [extensionUiTargetsLabel([ExtensionUiTarget.Agents])] : []),
		] : extensionUiTargetsLabel(targets);
		return {
			label: this.isPackagePage ? undefined : localize({ bundle: 'ash.extensions', key: 'detailInstallation' }, 'Installation'),
			rows: [
				...(developer ? [developer] : []),
				{ label: localize({ bundle: 'ash.extensions', key: 'detailIdentifier' }, 'Identifier'), value: id },
				{ label: localize({ bundle: 'ash.extensions', key: 'detailVersion' }, 'Version'), value: version },
				{ label: localize({ bundle: 'ash.extensions', key: 'uiTargetsHeading' }, 'Applicable windows'), value: windows },
				...rows,
			],
		};
	}

	private renderInfo(sections: readonly DetailInfoSection[]): void {
		this.info.replaceChildren(); this.links.replaceChildren();
		const doc = this.info.ownerDocument;
		for (const section of sections) {
			const container = h(doc, 'section', { className: 'extension-info-section' });
			if (section.label) { container.append(h(doc, 'h2', section.label)); }
			const list = h(doc, 'dl');
			for (const row of section.rows) {
				if (!row.value.length || (row.editorOnly && this.isPackagePage)) continue;
				const term = h(doc, 'dt', row.label);
				const value = h(doc, 'dd');
				if (typeof row.value !== 'string') {
					value.classList.add('extension-info-tags');
					value.append(...row.value.map(tag => h(doc, 'span', tag)));
				} else if (row.verified) {
					const badge = h(doc, 'span', { className: 'extension-info-verified' });
					appendIcon(Lxicon.verified, badge);
					badge.append(h(doc, 'span', localize({ bundle: 'ash.extensions', key: 'detailDeveloperVerified' }, 'Verified')));
					value.classList.add('extension-info-developer');
					value.append(h(doc, 'span', row.value), ' ', badge);
				} else {
					value.textContent = row.value;
				}
				list.append(term, value);
			}
			container.append(list); this.info.append(container);
		}
		this.links.hidden = true; this.info.append(this.links);
	}

	private addResourceLink(label: string, action: () => Promise<void>): void {
		if (this.links.hidden && !this.isPackagePage) {
			const heading = h(mainWindow.document, 'h2'); heading.textContent = localize({ bundle: 'ash.extensions', key: 'detailResources' }, 'Resources'); this.links.append(heading);
		}
		this.links.hidden = false;
		const link = h(mainWindow.document, 'a'); link.href = '#'; link.textContent = label; this.links.append(link);
		this.documentResources.add(addDisposableListener(link, 'click', event => {
			event.preventDefault();
			const version = this.loadVersion;
			void action().catch(error => { if (!this.isDisposed && version === this.loadVersion) { this.header.status.textContent = error instanceof Error ? error.message : String(error); } });
		}));
	}

	private renderDocument(container: HTMLElement, markdown: string, source?: { readonly resource: URI; readonly api: IExtensionApi; } | { readonly prompt: ParsedPromptFile; }): void {
		const version = this.loadVersion;
		const document = this.documentResources.add(this.markdownRenderer.render({ value: markdown, isTrusted: false, supportHtml: true }, {
			ownerDocument: mainWindow.document,
			asyncRenderCallback: () => this.scrollable.layout(),
			sanitizerConfig: { allowedLinkSchemes: { augment: ['ash-extension-resource', ...(source && 'prompt' in source ? ['private'] : [])] }, remoteImageIsAllowed: () => false },
			transformUri: source ? href => 'prompt' in source ? source.prompt.body?.resolveFilePath(href)?.toString() ?? href : /^[a-z][a-z\d+.-]*:/iu.test(href) ? href : URI.joinPath(source.resource, '..', href).toString() : undefined,
			imageResourceLoader: source && 'api' in source ? async resource => new Blob([new Uint8Array(await source.api.resources.readExtensionResourceBytes(resource))]) : undefined,
			actionHandler: href => { void this.opener.open(href, { allowCommands: false, fromUserGesture: true, allowContributedOpeners: true }).catch(error => { if (!this.isDisposed && version === this.loadVersion) { this.header.status.textContent = String(error); } }); },
		}));
		container.replaceChildren(document.element);
	}

	private async loadPackageDocument(input: ExtensionsInput, signal: AbortSignal, version: number, loaded?: {
		descriptor: ExtensionDescriptor; generation: number; manifest: Record<string, unknown>;
	}): Promise<void> {
		const api = this.editorExtensions;
		if (!loaded) {
			try {
				const catalog = await api.list('cached', { includeDisabled: input.source === ExtensionsInputSource.BuiltIn });
				const id = input.summary.id.replace(/@[^@]+$/u, '');
				const descriptor = catalog.extensions.find(extension => extension.id === id && extension.version === input.summary.version);
				if (!descriptor) { return; }
				const manifest = JSON.parse(await this.localization.localizeManifest(descriptor.id, descriptor.manifestJson, catalog.generation));
				if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) { return; }
				loaded = { descriptor, generation: catalog.generation, manifest };
			} catch { return; }
		}
		const { descriptor, generation, manifest } = loaded;
		const resourceFor = async (path: string) => toExtensionResourceURI({ generation, extensionId: descriptor.id, path });
		if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
		if (typeof manifest.displayName === 'string' && !manifest.displayName.startsWith('%')) { this.header.title.textContent = manifest.displayName; }
		if (typeof manifest.description === 'string' && !manifest.description.startsWith('%')) {
			this.header.description.textContent = manifest.description;
		}
		const plugin = this.isPackagePage && descriptor.sourceKind === 'builtIn' ? getBuiltInAgentPlugin(manifest, this.header.icon.ownerDocument) : undefined;
		if (plugin?.overview) {
			this.header.metadata.classList.add('extension-summary');
			this.header.metadata.textContent = this.header.description.textContent;
		} else if (this.isPackagePage) {
			this.renderMetadata(getExtensionAttribution(manifest), input.summary.version);
		} else {
			const attribution = getExtensionAttribution(manifest);
			this.header.attribution.textContent = attribution;
			this.header.attribution.hidden = !attribution;
		}
		this.renderOverview(plugin?.overview);
		if (Array.isArray(manifest.categories) && manifest.categories.length && manifest.categories.every(category => typeof category === 'string')) {
			const section = h(mainWindow.document, 'section'); section.className = 'extension-info-section';
			const heading = h(mainWindow.document, 'h2'); heading.textContent = localize({ bundle: 'ash.extensions', key: 'detailCategories' }, 'Categories');
			const categories = h(mainWindow.document, 'div'); categories.className = 'extension-info-categories';
			for (const category of manifest.categories) { const label = h(mainWindow.document, 'span'); label.textContent = category; categories.append(label); }
			section.append(heading, categories); this.info.insertBefore(section, this.links);
		}
		if (typeof manifest.homepage === 'string' && /^https?:\/\//iu.test(manifest.homepage)) {
			const homepage = manifest.homepage;
			this.addResourceLink(localize({ bundle: 'ash.extensions', key: 'detailHomepage' }, 'Homepage'), async () => { await this.opener.open(homepage, { openExternal: true, allowCommands: false, fromUserGesture: true }); });
		}
		const readme = async (): Promise<void> => {
			if (this.isPackagePage) { return; }
			for (const path of ['README.md', 'readme.md']) {
				try {
					const resource = await resourceFor(path);
					if (!resource || signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
					const markdown = await api.resources.readExtensionResource(resource);
					if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
					this.renderDocument(this.readme, markdown, { resource, api });
					this.overviewHeading.hidden = true;
					this.overview.hidden = true;
					this.addResourceLink('README.md', () => this.editors.openEditor({ resource, initialText: markdown, languageId: 'markdown', label: `${input.summary.displayName}/README.md`, readOnly: true, showBreadcrumbs: false }, { pinned: true }));
					return;
				} catch { /* A package without a README uses its catalog description. */ }
			}
		};
		const icon = async (): Promise<void> => {
			if (typeof manifest.icon !== 'string' || !/\.(?:png|jpe?g|gif|webp|svg)$/iu.test(manifest.icon)) { return; }
			try {
				const resource = await resourceFor(manifest.icon);
				if (!resource || signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
				const bytes = await api.resources.readExtensionResourceBytes(resource);
				if (signal.aborted || this.isDisposed || input.isDisposed || version !== this.loadVersion) { return; }
				const mime = manifest.icon.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : `image/${manifest.icon.split('.').at(-1)!.toLowerCase().replace('jpg', 'jpeg')}`;
				const object = createObjectUrl(mainWindow, new Blob([new Uint8Array(bytes)], { type: mime }));
				this.documentResources.add(object.registration);
				input.setIcon(URI.parse(object.url.toString()));
				this.documentResources.add(toDisposable(() => input.setIcon(undefined)));
				this.documentResources.add(addDisposableListener(this.header.iconImage, 'error', () => {
					input.setIcon(undefined);
					const fallback = input.getIcon();
					if (fallback instanceof URI) { this.header.iconImage.src = fallback.toString(); }
				}));
				this.header.iconImage.src = object.url.toString(); this.header.iconImage.hidden = false; this.header.iconText.hidden = true;
			} catch { /* Keep the same fallback as the package list and tab. */ }
		};
		const notices = async (): Promise<void> => {
			try {
				const resource = await resourceFor('NOTICE.md');
				if (!resource) { return; }
				const markdown = await api.resources.readExtensionResource(resource);
				if (signal.aborted || this.isDisposed || version !== this.loadVersion) { return; }
				this.addResourceLink('NOTICE.md', () => this.editors.openEditor({ resource, initialText: markdown, languageId: 'markdown', label: `${input.summary.displayName}/NOTICE.md`, readOnly: true, showBreadcrumbs: false }, { pinned: true }));
			} catch { /* Packages can omit third-party notices when no attribution is required. */ }
		};
		await Promise.allSettled([readme(), icon(), notices()]);
	}

	public clearInput(): void { this.hasPluginSkills = false; this.pluginPanels = undefined; this.currentInput = undefined; this.currentSignal = undefined; this.header.enablement.element.hidden = true; ++this.loadVersion; this.actionResources.clear(); this.documentResources.clear(); this.instructionsLoader = undefined; this.instructionsPending = undefined; }
	public layout(dimension: IDimension): void { this.domNode.classList.toggle('compact', dimension.width < 720); this.scrollable.layout(); }
	public focus(): void {
		const target = !this.header.enablement.element.hidden && this.header.enablement.enabled ? this.header.enablement.input : this.header.actions.querySelector<HTMLButtonElement>('button:not([disabled])') ?? this.header.title;
		if (this.configuration.getValue<boolean>(AccessibilityVerbositySettingId.Extensions)) { target.setAttribute('aria-description', localize({ bundle: 'ash.extensions', key: 'focusHint' }, 'Extensions. Use Tab to navigate and Alt+F1 for help.')); } else { target.removeAttribute('aria-description'); }
		target.focus();
	}
}
