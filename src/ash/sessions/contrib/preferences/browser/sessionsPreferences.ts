import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import { Separator } from '../../../../base/common/actions.js';
import { ScreenshotGlobalShortcutSetting } from '../../../../workbench/contrib/screenshotTool/common/constants.js';
import { encodeHex, VSBuffer } from '../../../../base/common/buffer.js';
import { canceled, isCancellationError } from '../../../../base/common/errors.js';
import { agentHostConnectionAddress, IAgentHostConnectionsService, type IAgentHostConnectionInfo } from '../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IRemoteAgentHostService, isSSHAgentHost, tunnelEndpoint } from '../../../../platform/agentHost/common/remoteAgentHostService.js';
import { canonicalRemoteConnectionDefinition, IRemoteConnectionService, type RemoteConnectionDefinition } from '../../../../platform/remote/common/remoteConnectionService.js';
import { forgetTunnelEndpoint, listSavedTunnelEndpoints, onDidChangeSavedTunnelEndpoints, tunnelEnvironmentLabel } from '../../../../workbench/contrib/sessions/browser/tunnelAgentHostStorage.js';
import { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';
import type { Team, TeamMessage, TeamRole, TeamRun } from '../../../../workbench/services/teams/common/team.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { AgentDefinitionsSettingsId, agentRoleSettingsItemId } from '../../../../workbench/contrib/preferences/common/preferences.js';
import { IAgentSessionService } from '../../../../platform/agentHost/common/agentService.js';
import { formatSubscriptionQuota, quotaProviders } from '../../../../workbench/contrib/chat/browser/chatStatus/subscriptionQuota.js';
import { getAccountProviderLabel, getAccountProviderPresentations, IAccountService, type Account, type AccountLoginCompletion, type AccountState, type AccountStatus, type ProviderSubscriptionRenewal } from '../../../../platform/accounts/common/accountService.js';
import { accountLoginMethod, disconnectAccount, isSubscriptionConnection } from '../../accounts/browser/accountConnections.js';
import { LanguageServerEnablementSettingsModel } from '../../../../workbench/contrib/language/browser/languageServerSettingsModel.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { codeConversationDefaultsSetting, codeConversationWorkspaceKey, type CodeConversationDefaults, type CodeConversationModel } from '../../../../workbench/contrib/sessions/common/codeConversationDefaults.js';
import { agentHostSessionWorkspaceKey } from '../../../../workbench/contrib/sessions/common/agentHostSessionWorkspace.js';
import { glmProviderLabel, modelRefIdentity, type ModelCatalogEntry } from '../../../../workbench/services/chat/common/modelCatalog.js';
import { ILanguageModelsService } from '../../../../workbench/contrib/chat/common/languageModels.js';
import { ISecretStorageStatusService, secretStorageStateMessage } from '../../../../platform/secrets/common/secrets.js';
import { LanguageModelSettings, ModelProviderForm, ProviderSettingsModel, providerSecretField } from '../../../../workbench/contrib/chat/browser/chatManagement/chatManagement.contribution.js';
import { getModelSettingsProviderId, getModelSettingsProviderName } from '../../../../workbench/contrib/chat/browser/chatManagement/chatModelsViewModel.js';
import { modelMenu } from '../../../../workbench/contrib/chat/browser/taskModelMenu.js';
import { modelPickerEffortLabel } from '../../../../workbench/contrib/chat/browser/widget/input/modelPicker/modelPickerModelConfig.js';
import { getModelProviderIcon } from '../../../../workbench/contrib/chat/browser/widget/input/modelPicker/modelProviderIcons.js';
import { type CustomModelProvider, IAgentModelsService } from '../../../../platform/models/common/agentModels.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { ISessionProviderScopeService, type ISessionProviderScope } from '../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { approvalModeDefinition, approvalModeDefinitions } from '../../../../platform/agentHost/common/approvalModes.js';
import { type ExecutionSettings, type ExecutionSettingsSnapshot } from '../../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { workspaceTrustPermissionNames, type WorkspaceTrustSnapshot } from '../../../../platform/workspace/common/workspaceTrust.js';
import { ILocalizationService } from '../../../../workbench/services/localization/common/localizationService.js';
import type { WorkspaceTrustPermission } from '../../../../platform/workspace/common/workspaceTrust.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { BrowserDownloadDirectorySetting, BrowserDownloadAskSetting } from '../../../../platform/browserView/common/browserDownloads.js';
import { BrowserChatToolsSettingId, BrowserOpenLinksSettingId, BrowserOpenLocalhostLinksSettingId } from '../../../../platform/browserView/common/browserView.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { gitHubPullRequestDraft, gitHubPullRequestMergeMethod } from '../../../../workbench/services/github/common/githubConfiguration.js';
import { createContributedSettingsSections, SettingsRenderer, type SettingsCompositionItem, type SettingsCompositionModel, type SettingsItemRevealRequest, type SettingsSectionContext } from '../../../../workbench/contrib/preferences/browser/settingsTree.js';
import { MEMORY_SETTINGS_CATEGORY, memorySettingsTitle } from '../../../../workbench/contrib/memories/browser/memorySettings.js';
import { ChatConfiguration, ChatEditorConfiguration, ChatInputConfiguration, MODELS_SETTINGS_SECTION } from '../../../../workbench/contrib/chat/common/constants.js';
import { ChatToolsSettingsModel } from '../../../../workbench/contrib/chat/browser/chatToolsSettingsModel.js';
import { COMPARE_AGENTS_TOOLS_ENABLED_SETTING } from '../../../../workbench/contrib/sessions/common/sessionComparison.js';
import { PROMPT_TIMELINE_DISPLAY_SETTING } from '../../../../workbench/contrib/chat/common/promptTimeline.js';
import { createProfileSettings } from './profileSettings.js';
import './media/sessionsPreferences.css';
import '../../../../workbench/services/extensions/browser/resourceEditorAccessibility.js';
import '../../../../workbench/browser/media/settingsCard.css';
import { createSettingRow, setSettingRowTitle } from '../../../../workbench/browser/settingRow.js';
import { addDisposableListener, h, type IDimension } from '../../../../base/browser/dom.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { BrowserContextMenuService } from '../../../../platform/contextview/browser/contextMenuService.js';
import { ContextView, type ContextViewOptions, type ContextViewHideReason } from '../../../../base/browser/ui/contextview/contextview.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { environment, isMacintosh, isNative, isWindows } from '../../../../base/common/platform.js';
import { computerUseAccess } from '../../../../workbench/services/chat/common/computerUse.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { autorun } from '../../../../base/common/observable.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { onDidChangeLanguage, localize, localize2 } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILanguagePackService } from '../../../../platform/languagePacks/common/languagePacks.js';
import { LocalizationConfiguration } from '../../../../workbench/services/localization/common/locale.js';
import { RUN_ON_STARTUP_SETTING, STARTUP_WINDOW_SETTING } from '../../../../platform/window/common/window.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry, Extensions } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING } from '../../../../workbench/contrib/comments/common/commentsConfiguration.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ThemeConfigurationSettings } from '../../../../workbench/services/themes/common/themeConfiguration.js';
import { SystemColorThemePreference } from '../../../../workbench/common/theme.js';
import { darkColorTheme, lightColorTheme } from '../../../../platform/theme/common/colorTheme.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { URI } from '../../../../base/common/uri.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPane, EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { ViewPane, type IViewPaneOptions } from '../../../../workbench/browser/parts/views/viewPane.js';
import { EditorInputCapabilities, type IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import type { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import '../../../../workbench/contrib/preferences/common/settingsEditorColorRegistry.js';
import { DefaultSettings } from '../../../../workbench/services/preferences/common/preferencesModels.js';
import type { ManagementFormField, ManagementFormModel, ManagementFormListRow } from '../../../../workbench/services/management/common/managementForms.js';
import { groupSettingsRows, SettingsLayout, settingsLayoutItem } from '../../../../workbench/contrib/preferences/browser/settingsLayout.js';
import { IAiSettingsSearchService } from '../../../../workbench/services/aiSettingsSearch/common/aiSettingsSearch.js';
import { registerSettingsSection, SettingsTreeModel, type SettingsSectionContribution, type SettingsSectionReference, type SettingsTreeNode, SettingsSearchQuery } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import type { SettingWidgetOptions } from '../../../../workbench/contrib/preferences/browser/settingsWidgets.js';
import { IPreferencesService, validateSettingsEditorOptions, type IOpenSettingsOptions, type ISetting, type ISelectSetting, type ISettingsGroup } from '../../../../workbench/services/preferences/common/preferences.js';
import { chatContentWidthHelp, chatContentWidthTitle } from '../../../../workbench/contrib/sessions/browser/chat/chatPresentation.js';
import { SESSIONS_GENERAL_SETTINGS_TAG, SessionsConfiguration, parseGitInstructions, sessionsPullRequestInstructions } from '../../../../workbench/services/sessions/common/configuration.js';
import { WorkbenchConfiguration } from '../../../../workbench/common/configuration.js';
import { AgentWindowModeContext, getAgentWindowMode, SessionsSettingsVisibleContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import '../../symphony/browser/symphonySettingsModel.js';
import './agentToolsSettingsModel.js';
import { DocumentControlSettings } from './documentControlSettings.js';
import { IDocumentControlService } from '../../documentControl/browser/documentControlService.js';
import { keyboardShortcutsCategory, keyboardShortcutsSettingsTitle } from './keyboardShortcutsSettingsModel.js';
import { archivedChatsSettingsTitle } from './archivedChatsSettingsModel.js';
import { chatDebugSettingsId, chatDebugTitle } from '../../../../workbench/contrib/chat/common/chatDebug.js';
import './chatDebugSessionsSettingsModel.js';
import { HooksSettings } from '../../../../workbench/contrib/chat/browser/aiCustomization/hooksManagementWidget.js';
import { projectFolders, IProjectService } from '../../../../platform/projects/common/projectService.js';
import { Event, Emitter } from '../../../../base/common/event.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { CanvasConfiguration } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.SessionsSettings,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError('Sessions Settings accessibility verbosity must be boolean');
		return value;
	},
	setting: {
		included: false,
		valueType: 'boolean',
		get title() { return localize('sessions.settings.verbosityTitle', 'Settings accessibility help'); },
		get description() { return localize('sessions.settings.verbosityDescription', 'Announce how to open accessibility help when this page has focus.'); }
	},
});

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.ExecutionSettings, defaultValue: true,
	parse(value: unknown): boolean { if (typeof value !== 'boolean') throw new TypeError('Execution Settings accessibility verbosity must be boolean'); return value; },
	setting: {
		included: false,
		valueType: 'boolean',
		get title() { return localize({ bundle: 'ash.settings', key: 'execution.verbosityTitle' }, 'Execution and permissions accessibility help'); },
		get description() { return localize({ bundle: 'ash.settings', key: 'execution.verbosityDescription' }, 'Announce how to open accessibility help for execution and permissions controls.'); }
	},
});


interface SettingsCategory {
	readonly id: string;
	readonly title: string;
	readonly icon?: Icon;
	/** A subpage is opened from the row with its ID on the parent page. */
	readonly parentId?: string;
	readonly settings: readonly ISetting[];
	readonly settingGroups?: readonly ISettingsGroup[];
	readonly hidePageTitle?: true;
}

interface SettingsSection {
	readonly title?: string;
	readonly categories: readonly SettingsCategory[];
}


const settingsViewId = 'settings';
const settingsNavigationContainer = 'sessions.settings.navigation';
const settingsEditorId = 'sessions.editor.settings';
const settingsResource = URI.from({ scheme: 'ash-sessions-settings', path: '/page' });
const desktopAppSubpages = [
	{ id: keyboardShortcutsCategory, title: keyboardShortcutsSettingsTitle, manageLabel: localize2('sessions.shortcuts.manage', 'Manage keyboard shortcuts') },
	...isNative ? [{
		id: 'storage',
		title: localize2({ bundle: 'ash.sessions', key: 'sessions.storage.deviceTitle' }, 'Storage'),
		manageLabel: localize2('sessions.settings.manageStorage', 'Manage storage'),
	}] : [],
];
const settingsTitle = () => localize('sessions.settings.title', 'Settings');
const settingsCategories = () => localize('sessions.settings.categories', 'Settings categories');
const apiKeysTitle = localize2('sessions.settings.apiKeys', 'API Keys');
const modelsTitle = () => localize({ bundle: 'ash.settings', key: 'categories.models.label' }, 'Models');
const toolCatalogTitle = localize2({ bundle: 'ash.settings', key: 'toolCatalog.category' }, 'Tool catalog');
const codeTitle = localize2({ bundle: 'ash', key: 'windowMode.code' }, 'Code');
const computerUseTitle = localize2('sessions.settings.computerUse', 'Computer Use');
const supportsComputerUse = isWindows && environment.arch === 'x64';
export const ISessionsPreferences = createServiceIdentifier<SessionsPreferences>('sessionsPreferences');

interface SettingsPage extends IDisposable {
	readonly element: HTMLElement;
	readonly navigation: HTMLElement;
	readonly inlineNavigation: HTMLElement;
	setMounted(toolbar: HTMLElement | undefined): void;
	focus(): void;
	focusSearch(): void;
	navigate(categoryId: string): void;
	applyQuery(query: string, focus: boolean): void;
	canClose(): boolean | Promise<boolean>;
	hasUnsavedChanges(): boolean;
	hidePopups(): void;
}

class SessionsSettingsEditor extends EditorPane {
	public readonly id = settingsEditorId;
	public readonly showEditorTab = false;
	public readonly editorTitlePresentation = 'toolbar';
	private readonly mount = this._register(new MutableDisposable());
	private toolbar!: HTMLElement;

	constructor(
		@ISessionsPreferences private readonly preferences: SessionsPreferences,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) {
		super(settingsEditorId, theme, storage);
	}

	override create(parent: HTMLElement): void {
		super.create(parent);
		this.toolbar = h(parent.ownerDocument, 'div', { className: 'ash-editor-pane-toolbar ash-sessions-settings-toolbar' });
		this.createEditorToolbar(this.toolbar, parent);
	}

	async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		if (signal.aborted) return;
		this.mount.clear();
		this.mount.value = this.preferences.mountEditor(this.getContainer()!, this.toolbar);
	}

	clearInput(): void { this.mount.clear(); }

	layout(_dimension: IDimension): void { }

	override focus(): void { this.preferences.focus(); }
}

class SessionsSettingsNavigationView extends ViewPane {
	constructor(parent: HTMLElement, options: IViewPaneOptions, @ISessionsPreferences preferences: SessionsPreferences) {
		super(parent, options);
		this._register(preferences.mountNavigation(this.contentElement));
	}
}

SessionsViewRegistry.registerViewContainer({
	id: settingsNavigationContainer, get title() { return settingsCategories(); }, location: ViewContainerLocation.Sidebar, order: 9, hideIfEmpty: true,
});
SessionsViewRegistry.registerViews(settingsNavigationContainer, [{
	id: settingsNavigationContainer + '.view', get title() { return settingsCategories(); },
	ctorDescriptor: new SyncDescriptor(SessionsSettingsNavigationView), canToggleVisibility: false,
	when: SessionsSettingsVisibleContext.isEqualTo(true),
}]);
registerEditorPane({
	id: settingsEditorId, get name() { return settingsTitle(); },
	canOpen: input => input.resource.toString() === settingsResource.toString() ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(SessionsSettingsEditor),
});

const sessionSettingsActions = [
	['api-keys', apiKeysTitle],
	...desktopAppSubpages.map(({ id, title }) => [id, title] as const),
	['archived-chats', archivedChatsSettingsTitle],
	['dictation', localize2('sessions.settings.voice', 'Voice')],
	['agents', localize2('sessions.settings.agents', 'Agents')],
	['symphony', localize2('symphony.openSettings', 'Symphony settings')],
	['chat-tools', toolCatalogTitle],
	['code', codeTitle],
	[MEMORY_SETTINGS_CATEGORY, memorySettingsTitle],
	[chatDebugSettingsId, chatDebugTitle],
	['github', localize2('sessions.settings.codexCloudReview', 'Codex PR cloud review')],
	['hooks', localize2('sessions.settings.hooks', 'Hooks')],
	['code-review', localize2('sessions.settings.codeReview', 'Code Review')],
	['git', 'Git'],
	['environment', localize2('sessions.settings.environment', 'Environment')],
	...isNative ? [
		['computer-use', computerUseTitle],
		['worktrees', localize2('sessions.settings.worktrees', 'Worktrees')],
		['browser', localize2('sessions.settings.browser', 'Browser')],
	] as const : [],
] as const;

for (const [section, title] of sessionSettingsActions) {
	registerAction2(class OpenSessionSettingsSection extends Action2 {
		constructor() {
			super({
				id: 'sessions.manage.' + section, title, f1: true,
				precondition: section === 'computer-use' ? ChatContextKeys.enabled.isEqualTo(true) : undefined,
			});
		}
		override run(accessor: ServicesAccessor): Promise<void> {
			return accessor.get(ISessionsPreferences).open({ section });
		}
	});
}

/** Routes Agent Window preferences and owns the settings page's contents. */
export class SessionsPreferences extends Disposable {
	private readonly page = this._register(new MutableDisposable<SettingsPage>());
	private readonly gitInstructions = this._register(new MutableDisposable<GitInstructionsSettings>());
	private navigationHost: HTMLElement | undefined;

	private get visible(): boolean {
		return this.customViews.activeCustomView.get()?.id === settingsViewId;
	}

	constructor(
		private readonly container: HTMLElement,
		private readonly showEditor: () => void | Promise<void>,
		private readonly whenPresentationReady: () => Promise<void>,
		private readonly adjustChatContentWidth: () => void,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IAccessibleViewService private readonly accessibleView: IAccessibleViewService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILanguagePackService private readonly languagePackService: ILanguagePackService,
		@ICustomViewService private readonly customViews: ICustomViewService,
		@ISessionsService private readonly sessions: ISessionsService,
		@ILayoutService private readonly layout: IAgentWorkbenchLayoutService,
	) {
		super();
		this._register(this.customViews.registerCustomView({
			id: settingsViewId,
			editorInput: { resource: settingsResource, get label() { return settingsTitle(); }, showBreadcrumbs: false, readOnly: true, capabilities: EditorInputCapabilities.CannotClose },
			sidebarContainerId: settingsNavigationContainer,
			hideWindowModeControl: true,
			preserveCoveredWorkspace: true,
			confirmLeave: () => this.page.value?.canClose() ?? true,
		}, { restore: false }));

		const settingsVisible = SessionsSettingsVisibleContext.bindTo(contextKeys);
		this._register(autorun(reader => {
			settingsVisible.set(this.customViews.activeCustomView.read(reader)?.id === settingsViewId);
		}));
		this._register(toDisposable(() => settingsVisible.reset()));
		this._register(layout.onDidChangePartVisibility(event => {
			if (event.partId === 'sidebar') this.updateNavigationHost();
		}));
		this._register(AccessibleViewRegistry.register({
			type: AccessibleViewType.Help,
			priority: 100,
			name: 'sessionsSettingsHelp',
			when: ContextKeyExpr.has('sessionsSettingsFocused'),
			getProvider: () => {
				const focused = this.container.ownerDocument.activeElement as HTMLElement;
				return new AccessibleContentProvider(
					AccessibleViewProviderId.SessionsSettings,
					{ type: AccessibleViewType.Help },
					() => localize('sessions.settings.help', 'Search or browse categories to find settings and actions. Use Tab to move through controls. In a setting, Shift+F10 opens its action menu. Use Return to App or Escape to return to your workspace.') + ' ' + localize({ bundle: 'ash.settings', key: 'search.modifiedHelp' }, 'Type @modified or choose Modified in Filter Settings to show settings saved in local user settings, including explicit default values. Combine it with text or @id: filters. Language-only overrides and service status are excluded. Reset removes a saved override; failed saves keep the previous results. Clear Filters keeps your search text.') + ' ' + localize({ bundle: 'ash.settings', key: 'search.maturityHelp' }, 'Settings can be marked Experimental or Preview; these labels describe maturity and do not change enablement. Use @tag:experimental or @tag:preview to filter them, or @stable to exclude both. Combine these filters with text, @id: and @modified.') + ' ' + localize({ bundle: 'ash.settings', key: 'search.openQueryHelp' }, 'Search accepts setting IDs or words. Opening Settings with a query focuses the search field and updates the existing page. An empty query clears the filter. Press Escape in a non-empty search field to clear it.') + ' ' + localize({ bundle: 'ash.settings', key: 'search.languageHelp' }, 'Language queries such as @lang:plaintext open language-specific settings in the shared Workbench editor. Workspace and folder settings use that editor too.') + ' ' + localize({ bundle: 'ash.settings', key: 'number.automaticHelp' }, 'Enter a number, or clear the field to use Automatic.') + ' ' + localize({ bundle: 'ash.settings', key: 'number.modeHelp' }, 'Enter a number directly, or use the value mode list for other choices.') + ' ' + localize({ bundle: 'ash.settings', key: 'editor.switchHelp' }, 'Switch between Settings UI and JSON without changing the default settings editor. Unsaved JSON edits remain in the editor.')
						+ (isNative ? ' ' + localize('sessions.settings.desktopSettingsHelp', 'In Desktop app, Startup window chooses the window that opens when Ash starts. Choose Manage next to Storage to set the folder for project file copies.') : '')
						+ '\n\n' + localize('sessions.settings.modelsNavigationHelp', 'Choose {0} in the sidebar to manage models. Choose {1} to manage providers and keys. Choose {2} to sign in and view usage. Models lists models from all connected providers. Use Settings search to find a model.', modelsTitle(), apiKeysTitle.value, subscriptionsTitle()) + '\n\n'
						+ localize('sessions.profile.avatarMenuHelp', 'In Profile, press Enter on Change avatar to upload a photo, choose an avatar or restore the default.') + ' '
						+ localize('sessions.settings.theme.help', 'In Appearance, Theme switches between System, Light, and Dark.') + ' '
						+ chatContentWidthHelp() + ' '
						+ localize('sessions.backgroundColor.help', 'In Appearance, Background color switches the light session and editor area between Warm and Cool. Cool uses pure white.') + ' '
						+ localize('sessions.settings.notificationsHelp', 'In Notifications, choose whether to receive alerts when scheduled tasks succeed or fail. On desktop, choose when to receive session alerts and whether to show an application icon badge.'),
					() => focused.focus(),
					AccessibilityVerbositySettingId.SessionsSettings,
				);
			},
		}));
	}

	public async open(options: IOpenSettingsOptions = {}): Promise<void> {
		const validated = validateSettingsEditorOptions(options);
		if (validated.sectionQuery !== undefined && validated.section !== MODELS_SETTINGS_SECTION) {
			throw new RangeError(localize({ bundle: 'ash.settings', key: 'open.unsupportedSectionSearch' }, 'This Settings section does not provide its own search.'));
		}
		if (validated.openToSide || validated.groupId !== undefined || validated.folderUri || validated.target === ConfigurationTarget.WORKSPACE || validated.target === ConfigurationTarget.WORKSPACE_FOLDER || new SettingsSearchQuery(validated.query ?? '').languageFilter) {
			// Sessions owns product preferences; resource and language editing belongs to the shared Workbench pane.
			const preferences = this.instantiationService.invokeFunction(accessor => accessor.get(IPreferencesService));
			const jsonEditor = validated.jsonEditor ?? false;
			if (!await this.close()) { return; }
			const inGroup = validated.openToSide || validated.groupId !== undefined;
			// Revealing Code selects its document group. Settle that layout before opening and focusing the requested pane.
			if (inGroup) await this.showEditor();
			await preferences.openUserSettings({ ...validated, jsonEditor });
			if (jsonEditor && !inGroup) await this.showEditor();
			return;
		}
		// Agent settings always open the UI unless JSON is explicitly requested.
		if (validated.jsonEditor) {
			if (!await this.close()) { return; }
			const preferences = this.instantiationService.invokeFunction(accessor => accessor.get(IPreferencesService));
			await preferences.openUserSettings({ ...validated, jsonEditor: true });
			await this.showEditor();
			return;
		}
		const categoryId = validated.section;
		const query = validated.query ?? (validated.revealSetting ? `@id:${validated.revealSetting.key}` : undefined);
		const focusSearch = !validated.preserveFocus && (validated.focusSearch ?? query !== undefined);
		if (this.customViews.activeCustomView.get()?.id !== settingsViewId) {
			this.customViews.showCustomView(settingsViewId);
		}
		await this.whenPresentationReady();
		const page = this.page.value;
		if (this.customViews.activeCustomView.get()?.id !== settingsViewId || !page) return;
		if (categoryId) page.navigate(categoryId);
		if (validated.sectionQuery !== undefined) {
			const focus = !validated.preserveFocus && validated.focusSearch !== false;
			if (validated.sectionQuery.trim()) page.applyQuery(validated.sectionQuery, focus);
			else if (focus) page.focus();
			return;
		}
		if (query !== undefined) page.applyQuery(query, focusSearch);
		else if (focusSearch) page.focusSearch();
		if (!validated.preserveFocus && !focusSearch && validated.focusSearch !== false) page.focus();
	}

	mountEditor(container: HTMLElement, toolbar: HTMLElement): IDisposable {
		const page = this.page.value ?? this.createPage(container.ownerDocument);
		this.page.value = page;
		const resources = new DisposableStore();
		resources.add(this.contextKeys.createScoped(toolbar)).createKey('sessionsSettingsFocused', true);
		resources.add(addDisposableListener(toolbar, 'keydown', event => this.closeOnEscape(event)));
		container.append(page.element);
		page.setMounted(toolbar);
		this.updateNavigationHost();
		return toDisposable(() => {
			resources.dispose();
			if (page.element.parentElement !== container) return;
			page.hidePopups();
			page.element.remove();
			page.navigation.remove();
			// Navigation may temporarily hide Settings while a section still owns a draft.
			if (this.page.value !== page) return;
			page.setMounted(undefined);
			if (!page.hasUnsavedChanges()) this.page.clear();
		});
	}

	private closeOnEscape(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || event.defaultPrevented) return;
		event.preventDefault();
		event.stopPropagation();
		void this.close();
	}

	mountNavigation(container: HTMLElement): IDisposable {
		this.navigationHost = container;
		this.updateNavigationHost();
		return toDisposable(() => {
			if (this.navigationHost !== container) return;
			this.navigationHost = undefined;
			this.updateNavigationHost();
		});
	}

	private updateNavigationHost(): void {
		const page = this.page.value;
		if (!page || !page.element.isConnected || !this.visible) return;
		const host = (this.layout.isPartVisible('sidebar') ? this.navigationHost : undefined) ?? page.inlineNavigation;
		if (page.navigation.parentElement === host) return;
		const active = page.navigation.ownerDocument.activeElement;
		const focused = active instanceof HTMLElement && page.navigation.contains(active) ? active : undefined;
		host.append(page.navigation);
		focused?.focus({ preventScroll: true });
	}

	focus(): void {
		this.page.value?.focus();
	}

	confirmClose(): boolean | Promise<boolean> {
		const page = this.page.value;
		return page?.hasUnsavedChanges() ? page.canClose() : true;
	}

	private async back(): Promise<void> {
		if (!this.visible) return;
		if (this.sessions.canNavigateBack) {
			await this.sessions.openPreviousSession();
		} else {
			const page = this.page.value;
			const canClose = page?.canClose() ?? true;
			if ((typeof canClose === 'boolean' ? canClose : await canClose) && this.visible && page === this.page.value) {
				this.customViews.hideCustomView();
			}
		}
		await this.whenPresentationReady();
	}

	public async close(): Promise<boolean> {
		while (this.visible) {
			const opening = this.customViews.activeCustomViewOpen.get();
			await this.back();
			const current = this.customViews.activeCustomViewOpen.get();
			if (this.visible && (current === opening || current?.source !== 'history')) return false;
		}
		return true;
	}

	private createPage(ownerDocument: Document): SettingsPage {
		const content = h(ownerDocument, 'section', { attributes: { 'aria-label': settingsTitle(), tabindex: '-1' } });
		content.className = 'ash-sessions-settings';
		const inlineNavigation = h(ownerDocument, 'div', { className: 'ash-sessions-settings-inline-navigation' });
		const resources = new DisposableStore();
		const sidebar = h(ownerDocument, 'aside');
		sidebar.className = 'ash-sessions-settings-sidebar';
		const search = h(ownerDocument, 'div');
		search.className = 'ash-sessions-settings-search';
		search.setAttribute('role', 'search');
		const navigation = h(ownerDocument, 'nav');
		navigation.className = 'ash-sessions-settings-navigation';
		navigation.setAttribute('aria-label', settingsCategories());
		const navigationContent = h(ownerDocument, 'div');
		navigationContent.className = 'ash-sessions-settings-navigation-content';
		const back = resources.add(new Button(sidebar, {
			...defaultButtonStyles,
			label: localize('sessions.settings.returnToApp', 'Return to App'),
			icon: Lxicon.arrowLeft,
			presentation: 'secondary',
			onClick: () => { void this.close(); },
		}));
		back.element.classList.add('ash-sessions-settings-back', 'ash-sessions-settings-navigation-item');
		sidebar.append(search, navigation);
		const page = h(ownerDocument, 'section');
		page.id = 'ash-sessions-settings-content';
		page.className = 'ash-sessions-settings-page ash-sessions-page';
		const pageContent = h(ownerDocument, 'div');
		pageContent.className = 'ash-sessions-settings-page-content';
		const heading = h(ownerDocument, 'h1', { attributes: { tabindex: '-1' } });
		heading.className = 'ash-sessions-settings-page-title';
		heading.id = 'ash-sessions-settings-page-title';
		page.setAttribute('aria-labelledby', heading.id);
		const breadcrumb = h(ownerDocument, 'div', { className: 'ash-sessions-settings-breadcrumb' });
		const parentButton = resources.add(new Button(breadcrumb, {
			...defaultButtonStyles,
			label: '',
			icon: Lxicon.arrowLeft,
			onClick: () => {
				const { id, parentId } = categories[activeCategory];
				if (!parentId) return;
				navigate(parentId);
				tree.revealItem(id);
			},
		}));
		breadcrumb.append(h(ownerDocument, 'span', { attributes: { 'aria-hidden': 'true' } }, '/'));
		const list = h(ownerDocument, 'div');
		list.className = 'ash-sessions-settings-list';
		const empty = h(ownerDocument, 'p');
		empty.className = 'ash-sessions-settings-empty';
		empty.setAttribute('role', 'status');
		empty.textContent = localize('sessions.settings.noResults', 'No settings found.');
		const status = h(ownerDocument, 'p');
		status.className = 'ash-sessions-settings-status';
		status.setAttribute('role', 'status');
		status.hidden = true;
		pageContent.append(heading, list, empty, status);
		content.append(inlineNavigation, page);
		const navigationScrollable = resources.add(new ScrollableElement(navigation, {
			direction: 'vertical',
			vertical: 'auto',
			tabIndex: -1,
			wheel: { consume: 'when-scrolling' },
		}));
		navigationScrollable.element.classList.add('ash-sessions-settings-navigation-scrollable');
		navigationScrollable.append(navigationContent);
		const scrolledTitle = h(ownerDocument, 'div', {
			className: 'ash-sessions-settings-scrolled-title',
			attributes: { 'aria-hidden': 'true' },
		});
		const scrolledTitleText = h(ownerDocument, 'span', {
			className: 'ash-sessions-settings-scrolled-title-text',
		});
		scrolledTitle.append(scrolledTitleText);
		let pageScrollTop = 0;
		const pageScrollable = resources.add(new ScrollableElement(page, {
			direction: 'vertical',
			vertical: 'auto',
			tabIndex: -1,
			wheel: { consume: 'when-scrolling' },
			onScroll: ({ top }) => {
				if (pageScrollTop === top) return;
				pageScrollTop = top;
				updateScrolledHeader();
			},
		}));
		pageScrollable.element.classList.add('ash-sessions-settings-page-scrollable');
		pageScrollable.append(pageContent);
		const searchInput = resources.add(new SessionsSearchBox(search, localize('sessions.settings.search', 'Search settings'), {
			placeholder: localize('sessions.settings.searchPlaceholder', 'Search'),
			ariaControls: page.id,
		}));
		const closeSettings = () => this.close();
		const contextView = resources.add(new ContextView(content));
		const contentServices = resources.add(this.instantiationService.createChild(new ServiceCollection([IContextViewService, {
			container: content,
			show: (options: ContextViewOptions) => contextView.show(options),
			hide: (reason?: ContextViewHideReason) => contextView.hide(reason),
			layout: () => contextView.layout(),
		}])));
		const contextMenus = resources.add(contentServices.createInstance(BrowserContextMenuService));
		contentServices.registerInstance(IContextMenuService, contextMenus);
		// Resolve window services before a handoff releases the settings page's scope.
		const notifications = this.instantiationService.invokeFunction(accessor => accessor.get(INotificationService));
		const handoff = async (operation: () => void | Promise<void>, showEditor = true): Promise<void> => {
			if (!await closeSettings()) { return; }
			try {
				await operation();
				if (showEditor && !this.isDisposed) await this.showEditor();
			} catch (error) {
				if (!this.isDisposed) notifications.error(localize('sessions.settings.openFailed', 'Could not open preferences: {0}', String(error)));
			}
		};
		const openUserSettings = (key?: string): Promise<void> => {
			const preferences = this.instantiationService.invokeFunction(accessor => accessor.get(IPreferencesService));
			return handoff(() => preferences.openUserSettings({ jsonEditor: true, ...(key ? { revealSetting: { key, edit: true } } : {}) }));
		};

		const settingOptions: SettingWidgetOptions = {
			actionsOnContextMenuOnly: true,
			compactSelectIndicator: true,
			onOpenSettings: key => openUserSettings(key),
			onStatus: (message, isError) => {
				status.textContent = message;
				status.classList.toggle('is-error', isError);
				status.setAttribute('role', isError ? 'alert' : 'status');
				status.hidden = !message;
			},
		};
		const renderer = resources.add(contentServices.createInstance(SettingsRenderer, list, settingOptions));
		// Failed drafts belong to the window so users can reopen Settings to correct them.
		const gitInstructions = this.gitInstructions.value ??= this.instantiationService.createInstance(GitInstructionsSettings);
		contentServices.registerInstance(IGitInstructionsSettings, gitInstructions);
		contentServices.registerInstance(ISettingsAccounts, resources.add(contentServices.createInstance(AccountSettings)));
		const openSettingsResource = (resource: URI): Promise<void> => {
			const editors = this.instantiationService.invokeFunction(accessor => accessor.get(IEditorService));
			return handoff(async () => {
				await this.showEditor();
				await editors.openEditor({ resource });
			}, false);
		};
		const contributed = createContributedSettingsSections(contentServices, resources, list, 'sessions', section => {
			const categoryId = section.id === 'chat.codeReview' ? 'code-review'
				: section.categoryId === 'editor-suggestions' ? 'code'
					: section.categoryId === 'voice-input' ? 'dictation' : section.categoryId;
			return {
				categoryId,
				compactSelectIndicator: settingOptions.compactSelectIndicator,
				openResource: openSettingsResource,
				closeSettings, overlayContainer: content,
				mode: () => this.contextKeys.getValue(AgentWindowModeContext.key) === 'chat' ? 'chat' : 'code',
				showEditor: this.showEditor, runAfterClose: handoff,
				requestItemReveal: request => {
					if (!configurationRegistry.getConfiguration(request.itemId)) {
						renderer.requestItemReveal(request);
						return;
					}
					navigate(request.sectionId);
					if (!tree.revealItem(request.itemId)) notifications.warn(request.unavailableMessage);
				},
			};
		});
		const categoryContents = (category: SettingsCategory) => contributed.filter(section => section.categoryId === category.id);
		const openWidthEditor = () => { void handoff(this.adjustChatContentWidth, false); };
		const readSections = () => this.sections(openWidthEditor).map(section => ({
			...section,
			categories: section.categories.filter(category => category.settings.length || category.settingGroups?.length || categoryContents(category).length),
		})).filter(section => section.categories.length);
		const sections = readSections();
		const categories = sections.flatMap(section => section.categories);
		resources.add(renderer.registerPages(categories.flatMap(categoryContents)));
		const categoryIndex = (id: string | undefined): number => {
			const target = id === 'chat-appearance' ? 'appearance'
				: id === 'code-intelligence' ? 'code'
					: id === 'account' ? connectionCategory
						: id === 'execution-permissions' || id === 'agent-tools' ? 'environment' : id;
			const index = categories.findIndex(category => category.id === target);
			return index >= 0 ? index : categories.findIndex(category => category.id === 'general');
		};
		let activeCategory = categoryIndex('general');
		let editorToolbar: HTMLElement | undefined;
		const updateScrolledHeader = (): void => {
			if (!editorToolbar) return;
			const hasToolbarControls = [...editorToolbar.children].some(child => child !== scrolledTitle && !(child as HTMLElement).hidden);
			const hasStickySearch = Boolean(pageContent.querySelector('.is-navigation-target .ash-settings-heading-search:not([hidden])'));
			const show = pageScrollTop > 24 && !hasToolbarControls && !hasStickySearch && Boolean(scrolledTitleText.textContent);
			if (show && scrolledTitle.parentElement !== editorToolbar) editorToolbar.prepend(scrolledTitle);
			else if (!show && scrolledTitle.parentElement === editorToolbar) scrolledTitle.remove();
			editorToolbar.classList.toggle('is-scrolled', show || breadcrumb.parentElement === editorToolbar);
		};
		const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		const treeModel = resources.add(new SettingsTreeModel<ISetting | SettingsSectionReference>(id => {
			// Keep service-only sections out of the local-user filter.
			if (!configurationRegistry.getConfiguration(id)) return false;
			if (id === ThemeConfigurationSettings.colorCustomizations) {
				return this.configurationService.inspect<Record<string, unknown>>(id).userLocalValue?.foreground !== undefined;
			}
			return this.configurationService.inspect(id).userLocalValue !== undefined;
		}, this.instantiationService.getOptional(IAiSettingsSearchService)));
		const tree = resources.add(renderer.createTree(list, {
			model: treeModel,
			rootClassName: 'ash-sessions-settings-content-tree',
			groupClassName: 'ash-sessions-settings-content-group',
			groupDescriptionClassName: 'ash-sessions-settings-group-description',
			itemsClassName: 'ash-configuration-settings-list ash-sessions-settings-list',
		}));
		const groupTitles = new Map<string, HTMLElement>();
		const buttons = new Map<string, Button>();
		for (const section of sections) {
			const group = h(ownerDocument, 'div');
			group.className = 'ash-sessions-settings-navigation-group';
			if (section.title) {
				group.setAttribute('role', 'group');
				group.setAttribute('aria-label', section.title);
				const title = h(ownerDocument, 'div', { className: 'ash-sessions-settings-navigation-group-title' }, section.title);
				title.setAttribute('aria-hidden', 'true');
				groupTitles.set(section.categories[0].id, title);
				group.append(title);
			}
			navigationContent.append(group);
			for (const category of section.categories) {
				if (category.parentId) continue;
				const button = resources.add(new Button(group, {
					...defaultButtonStyles,
					label: category.title,
					icon: category.icon,
					presentation: 'secondary',
					onClick: () => navigate(category.id),
				}));
				button.element.classList.add('ash-sessions-settings-navigation-item');
				button.element.dataset.settingsCategoryId = category.id;
				button.element.setAttribute('aria-controls', page.id);
				buttons.set(category.id, button);
			}
		}
		const review = buttons.get('code-review');
		if (review) {
			const updateIcon = () => review.icon = getAgentWindowMode(this.contextKeys) === 'code' ? Lxicon.codeReview : Lxicon.commentSession;
			updateIcon();
			resources.add(this.contextKeys.onDidChangeContext(event => {
				if (event.keys.has(AgentWindowModeContext.key)) updateIcon();
			}));
		}
		const categoryChildren = (category: SettingsCategory, query: SettingsSearchQuery): readonly SettingsTreeNode<ISetting | SettingsSectionReference>[] => {
			const id = `sessions.category.${category.id}`;
			const contents = categoryContents(category);
			const controlled = new Set(contents.flatMap(page => page.settingIds ?? []));
			const categoryNodes = contents.flatMap(content => content.getNodes(query));
			return groupSettingsRows<ISetting | SettingsSectionReference>({ id, title: category.title }, [
				...category.settings.filter(setting => !controlled.has(setting.id)).map(settingsLayoutItem),
				...categoryNodes.flatMap(node => {
					const group = node.element;
					// The category heading already labels these rows, including in search results.
					return group.kind === 'group' && group.title === category.title && !group.header && !group.frame && !group.description
						? node.children ?? []
						: [node];
				}),
				...category.settingGroups ? new SettingsLayout(id, category.settingGroups).nodes : [],
			]);
		};
		const updateResults = (): string => {
			const hasItems = treeModel.visibleItems.length > 0;
			const searching = treeModel.isSearching;
			const title = searching ? localize('sessions.settings.results', 'Search results') : categories[activeCategory].title;
			heading.hidden = !hasItems || (!searching && categories[activeCategory].hidePageTitle === true);
			empty.hidden = hasItems || !searching;
			scrolledTitleText.textContent = hasItems ? title : '';
			return title;
		};
		resources.add(treeModel.onDidChange(event => {
			if (event.kind !== 'filter' || !treeModel.isSearching) return;
			updateResults();
			updateScrolledHeader();
		}));
		const render = (changedIndex?: number): void => {
			const query = new SettingsSearchQuery(searchInput.value);
			const target = query.isEmpty ? `sessions.category.${categories[activeCategory].id}` : undefined;
			// A local change (such as typing in the shortcuts list) leaves the
			// other categories and the navigation target intact.
			const local = changedIndex === activeCategory && target !== undefined && treeModel.navigationTarget === target;
			if (local) {
				treeModel.setNodeChildren(target, categoryChildren(categories[activeCategory], query));
			} else {
				treeModel.setChildren(categories.map(category => ({
					element: { kind: 'group', id: `sessions.category.${category.id}`, title: category.title, description: '' },
					children: categoryChildren(category, query),
				})));
				tree.setNavigationTarget(target);
				treeModel.setQuery(query);
			}
			const activePages = categoryContents(categories[activeCategory]);
			renderer.updatePageVisibility(treeModel, content.isConnected, page => !query.isEmpty || activePages.includes(page));
			for (const page of contributed) {
				page.setEditorToolbarHost(query.isEmpty && activePages.includes(page) ? editorToolbar : undefined);
			}
			const pageTitle = updateResults();
			// The scrollable observes content size changes. Local input needs neither
			// a navigation update nor a synchronous layout read.
			if (local) {
				updateScrolledHeader();
				return;
			}
			heading.textContent = pageTitle;
			const category = categories[activeCategory];
			const parentId = query.isEmpty ? category.parentId : undefined;
			if (parentId) {
				const parentTitle = buttons.get(parentId)!.label;
				parentButton.label = parentTitle;
				parentButton.element.setAttribute('aria-label', localize('sessions.settings.backTo', 'Back to {0}', parentTitle));
				if (heading.parentElement !== breadcrumb) breadcrumb.append(heading);
				if (editorToolbar && breadcrumb.parentElement !== editorToolbar) editorToolbar.prepend(breadcrumb);
			} else if (heading.parentElement !== pageContent) {
				breadcrumb.remove();
				pageContent.prepend(heading);
			}
			updateScrolledHeader();
			for (const [id, button] of buttons) {
				const isCurrent = query.isEmpty && id === (parentId ?? category.id);
				button.toggleClassName('is-current', isCurrent);
				if (isCurrent) {
					if (!button.element.hasAttribute('aria-current')) navigationScrollable.reveal(button.element);
					button.element.setAttribute('aria-current', 'page');
				} else button.element.removeAttribute('aria-current');
			}
			pageScrollable.layout();
		};
		for (const [index, category] of categories.entries()) {
			for (const content of categoryContents(category)) {
				resources.add(content.onDidChange(() => render(index)));
				if (content.onDidRequestReveal) resources.add(content.onDidRequestReveal(id => {
					activeCategory = index;
					searchInput.value = '';
					render();
					if (id !== undefined) tree.revealItem(id);
				}));
			}
		}
		resources.add(onDidChangeLanguage(() => {
			content.setAttribute('aria-label', settingsTitle());
			navigation.setAttribute('aria-label', settingsCategories());
			back.label = localize('sessions.settings.returnToApp', 'Return to App');
			searchInput.placeholder = localize('sessions.settings.searchPlaceholder', 'Search');
			searchInput.inputElement.setAttribute('aria-label', localize('sessions.settings.search', 'Search settings'));
			empty.textContent = localize('sessions.settings.noResults', 'No settings found.');
			// Keep the mounted pages, draft bindings, navigation and focused control.
			for (const section of readSections()) {
				const heading = groupTitles.get(section.categories[0].id);
				if (heading && section.title) {
					heading.textContent = section.title;
					heading.parentElement!.setAttribute('aria-label', section.title);
				}
				for (const category of section.categories) {
					const index = categories.findIndex(current => current.id === category.id);
					if (index < 0) continue;
					categories[index] = category;
					const button = buttons.get(category.id);
					if (button) button.label = category.title;
				}
			}
			render();
			navigationScrollable.layout();
		}));
		resources.add(this.languagePackService.onDidChange(() => render()));
		resources.add(this.configurationService.onDidChangeConfiguration(() => {
			if (new SettingsSearchQuery(searchInput.value).hasModifiedFilter) render();
		}));
		const navigate = (categoryId: string): void => {
			activeCategory = categoryIndex(categoryId);
			if (searchInput.value) searchInput.value = '';
			else render();
			pageScrollable.scrollTo(0, 0);
			pageScrollTop = 0;
			updateScrolledHeader();
		};
		const navigationButtons = [...buttons.values()];
		resources.add(addDisposableListener(navigation, 'keydown', event => {
			const current = navigationButtons.findIndex(button => button.element === ownerDocument.activeElement);
			if (current < 0) return;
			const next = event.key === 'Home' ? 0 : event.key === 'End' ? navigationButtons.length - 1
				: event.key === 'ArrowDown' ? (current + 1) % navigationButtons.length
					: event.key === 'ArrowUp' ? (current + navigationButtons.length - 1) % navigationButtons.length : undefined;
			if (next === undefined) return;
			event.preventDefault();
			event.stopPropagation();
			navigationButtons[next].focus();
			navigationButtons[next].element.click();
		}));
		resources.add(searchInput.onKeyDown(event => {
			if (event.key === 'Escape' && searchInput.value) {
				event.preventDefault();
				event.stopPropagation();
				searchInput.value = '';
			} else if (event.key === 'ArrowDown') {
				const target = [...pageContent.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex="0"]')]
					.find(element => element.tabIndex >= 0 && !element.hasAttribute('disabled') && element.getClientRects().length > 0);
				if (!target) return;
				event.preventDefault();
				event.stopPropagation();
				target.focus();
			}
		}));
		resources.add(addDisposableListener(content, 'keydown', event => this.closeOnEscape(event)));
		resources.add(addDisposableListener(sidebar, 'keydown', event => this.closeOnEscape(event)));
		resources.add(searchInput.onDidChange(() => {
			if (new SettingsSearchQuery(searchInput.value).languageFilter) {
				const preferences = this.instantiationService.invokeFunction(accessor => accessor.get(IPreferencesService));
				void handoff(() => preferences.openUserSettings({ query: searchInput.value, jsonEditor: false }), false);
				return;
			}
			render();
			pageScrollable.scrollTo(0, 0);
		}));
		const applyQuery = (query: string, focus: boolean): void => {
			searchInput.value = query;
			if (focus) searchInput.focus();
		};
		render();
		const hint = this.accessibleView.getOpenAriaHint(AccessibilityVerbositySettingId.SessionsSettings);
		if (hint) {
			heading.setAttribute('aria-description', hint);
			searchInput.inputElement.setAttribute('aria-description', hint);
		}
		resources.add(AccessibleViewRegistry.register({
			type: AccessibleViewType.View, priority: 100, name: 'sessionsSettingsView',
			when: ContextKeyExpr.has('sessionsSettingsFocused'),
			getProvider: () => {
				const focused = ownerDocument.activeElement as HTMLElement;
				return new AccessibleContentProvider(AccessibleViewProviderId.SessionsSettings, { type: AccessibleViewType.View },
					() => pageContent.innerText, () => focused.focus(), AccessibilityVerbositySettingId.SessionsSettings);
			},
		}));

		for (const element of [content, sidebar]) resources.add(this.contextKeys.createScoped(element)).createKey('sessionsSettingsFocused', true);
		return Object.assign(toDisposable(() => resources.dispose()), {
			element: content,
			navigation: sidebar,
			inlineNavigation,
			setMounted: (toolbar: HTMLElement | undefined) => {
				// A window-wide :has() would recheck the entire workspace on every Chat/Code switch.
				this.container.classList.toggle('settings-mounted', !!toolbar);
				if (editorToolbar && editorToolbar !== toolbar) {
					breadcrumb.remove();
					scrolledTitle.remove();
					editorToolbar.classList.remove('is-scrolled');
				}
				editorToolbar = toolbar;
				if (toolbar) {
					render();
				} else {
					for (const page of contributed) page.setEditorToolbarHost(undefined);
					renderer.updatePageVisibility(treeModel, false);
				}
			},
			focus: () => {
				(heading.hidden ? content : heading).focus({ preventScroll: true });
			},
			focusSearch: () => searchInput.focus(),
			navigate,
			applyQuery,
			canClose: () => renderer.confirmClose(),
			hasUnsavedChanges: () => renderer.hasUnsavedChanges,
			hidePopups: () => contextView.hide(),
		});
	}

	private sections(openWidthEditor: () => void): readonly SettingsSection[] {
		const defaults = new DefaultSettings();
		const colors = defaults.get(ThemeConfigurationSettings.colorCustomizations);
		if (colors.valueType !== 'stringMap') throw new TypeError('Color customizations must be a string map');
		const colorTheme = defaults.get(ThemeConfigurationSettings.colorTheme);
		if (colorTheme.valueType !== 'select') throw new TypeError('Color theme must be a select setting');
		const systemThemeLabel = localize('sessions.settings.theme.system', 'System');
		const lightThemeLabel = localize('sessions.settings.theme.light', 'Light');
		const darkThemeLabel = localize('sessions.settings.theme.dark', 'Dark');
		const themeSetting: ISelectSetting = {
			...colorTheme,
			control: 'segmentedIcons',
			title: localize('sessions.settings.theme', 'Theme'),
			keywords: [...colorTheme.keywords ?? [], colorTheme.title, systemThemeLabel, lightThemeLabel, darkThemeLabel],
			options: [
				{ value: SystemColorThemePreference, label: systemThemeLabel, icon: Lxicon.desktop },
				{ value: lightColorTheme.id, label: lightThemeLabel, icon: Lxicon.sun },
				{ value: darkColorTheme.id, label: darkThemeLabel, icon: Lxicon.moon },
			],
		};
		const chatTitle = localize('sessions.settings.chat', 'Chat');
		const generalGroups: readonly ISettingsGroup[] = [{
			id: 'chat',
			title: chatTitle,
			description: '',
			settings: [
				defaults.get(ChatConfiguration.RequestQueueingDefaultAction),
				defaults.get(ChatConfiguration.TipsEnabled),
				defaults.get(PROMPT_TIMELINE_DISPLAY_SETTING),
			],
		}];
		const layoutTitle = localize({ bundle: 'ash.settings', key: 'categories.layout.label' }, 'Layout');
		const positionKey = SessionsConfiguration.sessionActivityBarFixedColumn;
		const activityBarPosition: ISelectSetting = {
			id: positionKey,
			configuration: Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfiguration(positionKey) as ISelectSetting['configuration'],
			valueType: 'select',
			control: 'segmented',
			title: localize('sessions.sessionActivityBar.positionTitle', 'Activity bar position'),
			description: localize('sessions.sessionActivityBar.positionDescription', 'Float beside the chat or dock at the right edge of the window.'),
			options: [
				{ value: false, label: localize('sessions.sessionActivityBar.floating', 'Floating') },
				{ value: true, label: localize('sessions.sessionActivityBar.docked', 'Docked') },
			],
		};
		const codeGroups: readonly ISettingsGroup[] = [{
			id: 'layout',
			title: layoutTitle,
			description: '',
			settings: [defaults.get(SessionsConfiguration.showSessionActivityBar), activityBarPosition],
		}];
		const appearanceGroups: readonly ISettingsGroup[] = [...environment.runtime === 'electron' ? [{
			id: 'layout',
			title: layoutTitle,
			description: '',
			settings: [
				defaults.get(WorkbenchConfiguration.modernUIFrostedGlass),
				defaults.get(WorkbenchConfiguration.modernUIFrostedGlassOpacity),
			],
		}] : [], {
			id: 'colors',
			title: localize('sessions.settings.colors', 'Colors'),
			description: '',
			settings: [
				themeSetting,
				defaults.get(SessionsConfiguration.backgroundColor),
				...((isWindows || isMacintosh) && environment.runtime === 'electron' ? [defaults.get(SessionsConfiguration.sidebarMica)] : []),
				{
					...colors,
					themeColorId: 'foreground',
					title: localize('sessions.settings.foreground', 'Foreground color'),
					description: localize('sessions.settings.foreground.description', 'Set the color of primary text and icons across themes in the Agent Window and IDE.'),
				},
			],
		}, {
			id: 'font',
			title: localize({ bundle: 'ash.settings', key: 'categories.editor-fonts.label' }, 'Font'),
			description: '',
			settings: [
				defaults.get(SessionsConfiguration.interfaceFontFamily),
				defaults.get(SessionsConfiguration.pageTitleFontFamily),
				...isMacintosh || (isWindows && isNative) ? [defaults.get(WorkbenchConfiguration.fontAliasing)] : [],
				{
					...defaults.get(ChatConfiguration.FontFamily),
					title: localize('sessions.settings.messageFontFamily', 'Message body font'),
				},
				{
					...defaults.get(ChatEditorConfiguration.fontFamily),
					title: localize('sessions.settings.codeBlockFontFamily', 'Code block font'),
				},
				{
					...defaults.get(ChatInputConfiguration.fontSize),
					title: localize('sessions.settings.messageInputFontSize', 'User message font size'),
					description: localize('sessions.settings.messageInputFontSize.description', 'Set the font size in pixels for the message input, sent user messages, and inline editing. The IDE shares this user setting for its message input.'),
				},
			],
		}, {
			id: 'chat',
			title: chatTitle,
			description: '',
			settings: [{
				id: ChatConfiguration.MaxContentWidth,
				configuration: Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfiguration(ChatConfiguration.MaxContentWidth)!,
				valueType: 'complex',
				title: chatContentWidthTitle(),
				description: localize('sessions.chatContentWidth.description', 'Adjust the maximum width of messages and the input box in Chat, Code, and the IDE. Split chats use the full available width.'),
				editor: {
					label: localize('sessions.settings.manage', 'Manage'),
					ariaLabel: localize('sessions.chatContentWidth.manage', 'Manage chat content width'),
					open: openWidthEditor,
				},
			}, defaults.get(SessionsConfiguration.chatInputLayout)],
		}, {
			id: 'accessibility',
			title: localize({ bundle: 'ash.settings', key: 'categories.accessibility.label' }, 'Accessibility'),
			description: '',
			settings: [defaults.get(SessionsConfiguration.reduceMotion)],
		}];
		const startupWindow = isNative ? defaults.all.find(setting => setting.id === STARTUP_WINDOW_SETTING) : undefined;
		const generalSettings: readonly ISetting[] = [
			...isNative && (isWindows || isMacintosh) ? [{ ...defaults.get(RUN_ON_STARTUP_SETTING), hideDescription: true }] : [],
			...startupWindow?.valueType === 'select' ? [{
				...startupWindow,
				control: 'segmentedIcons' as const,
				options: startupWindow.options.map(option => ({ ...option, icon: option.value === 'ide' ? Lxicon.ideWindow : Lxicon.agentWindow })),
				hideDescription: true,
			}] : [],
			...defaults.all.filter(setting => setting.tags?.includes(SESSIONS_GENERAL_SETTINGS_TAG)),
			...isNative ? [{ ...defaults.get(ScreenshotGlobalShortcutSetting), hideDescription: true }] : [],
			{ ...defaults.get(LocalizationConfiguration.locale), hideDescription: true },
		];
		const notificationGroups: readonly ISettingsGroup[] = [{
			id: 'scheduledTasks',
			title: localize('sessions.settings.scheduledTasks', 'Scheduled tasks'),
			description: '',
			settings: [defaults.get('sessions.automations.notifyOnSuccess'), defaults.get('sessions.automations.notifyOnFailure')],
		}];
		const notificationSettingIds = [
			ChatConfiguration.NotifyWindowOnConfirmation,
			ChatConfiguration.NotifyWindowOnResponseReceived,
			'sessions.showApplicationBadge',
		];
		const registeredSettings = defaults.all;
		const notificationSettings = notificationSettingIds.flatMap(id => registeredSettings.filter(setting => setting.id === id));
		const designSettings: readonly ISetting[] = [
			CanvasConfiguration.usePointerCursor,
			AccessibilityVerbositySettingId.DesignCanvas
		].map(id => defaults.get(id));
		const localLinks = defaults.all.find(setting => setting.id === BrowserOpenLocalhostLinksSettingId);
		if (localLinks && localLinks.valueType !== 'boolean') throw new TypeError('Local link configuration must be boolean');
		// Keep the existing routing preference; only the Agent Window presents it as a destination selector.
		const localDestination: ISelectSetting | undefined = localLinks && {
			id: localLinks.id,
			configuration: localLinks.configuration as ISelectSetting['configuration'],
			valueType: 'select',
			title: localize({ bundle: 'ash', key: 'sessions.browser.localDestination' }, 'Local URL opening location'),
			description: localize({ bundle: 'ash', key: 'sessions.browser.localDestination.description' }, 'Choose where local development sites open, including localhost, loopback addresses and all-interfaces addresses.'),
			options: [
				{ value: true, label: 'Ash' },
				{ value: false, label: localize({ bundle: 'ash', key: 'sessions.browser.systemDestination' }, 'Default browser') },
			],
		};

		return [{
			categories: [
				{ id: 'profile', title: localize({ bundle: 'ash.settings', key: 'categories.profile.label' }, 'Profile'), icon: Lxicon.account, settings: [] },
			],
		}, {
			title: localize('sessions.settings.section.basics', 'Basics'),
			categories: [
				{ id: 'appearance', title: localize('sessions.settings.appearance', 'Appearance'), icon: Lxicon.appearance, settings: [], settingGroups: appearanceGroups },
				{ id: 'notifications', title: localize('sessions.settings.notifications', 'Notifications'), icon: Lxicon.bell, settings: notificationSettings, settingGroups: notificationGroups },
				{ id: 'dictation', title: localize('sessions.settings.voice', 'Voice'), icon: Lxicon.voiceMode, settings: defaults.all.filter(setting => setting.id.startsWith('dictation.') || setting.id.startsWith('agents.voice.')) },
			],
		}, {
			title: localize('sessions.settings.section.assistant', 'Assistant'),
			categories: [
				{ id: MODELS_SETTINGS_SECTION, title: modelsTitle(), icon: Lxicon.sparkle, settings: [], hidePageTitle: true },
				{ id: 'api-keys', title: apiKeysTitle.value, icon: Lxicon.key, settings: [] },
				{ id: 'chat-usage', title: subscriptionsTitle(), icon: Lxicon.chart, settings: [] },
				{ id: 'agents', title: localize('sessions.settings.agents', 'Agents'), icon: Lxicon.bot, settings: [] },
				{ id: 'symphony', title: localize('symphony.title', 'Symphony'), icon: Lxicon.kanban, settings: [] },
				{ id: MEMORY_SETTINGS_CATEGORY, title: memorySettingsTitle.value, icon: Lxicon.personalization, settings: [] },
				{ id: chatDebugSettingsId, title: chatDebugTitle.value, icon: Lxicon.history, settings: [] },
			],
		}, {
			title: localize('sessions.settings.section.tools', 'Tools'),
			categories: [
				{
					id: 'chat-tools', title: toolCatalogTitle.value, icon: Lxicon.listUnordered,
					settings: registeredSettings.filter(setting => setting.id.startsWith('chat.tools.') || setting.id.startsWith('chat.extensionTools.')
						|| setting.id === COMPARE_AGENTS_TOOLS_ENABLED_SETTING || isNative && setting.id === BrowserChatToolsSettingId),
				},
				...isNative && !this.configurationService.getValue<boolean>(ChatAIDisabledSettingId) ? [{
					id: 'computer-use', title: computerUseTitle.value, icon: Lxicon.desktop,
					settings: supportsComputerUse ? [defaults.get(computerUseAccess)] : [],
				}] : [],
				{ id: 'design', title: localize('sessions.settings.design', 'Design'), icon: Lxicon.symbolColor, settings: designSettings },
				{
					id: 'browser', title: localize('sessions.settings.browser', 'Browser'), icon: Lxicon.global,
					settings: [
						...defaults.all.filter(setting => setting.id === BrowserOpenLinksSettingId || setting.id === BrowserDownloadAskSetting || !isNative && setting.id === BrowserDownloadDirectorySetting),
						...localDestination ? [localDestination] : [],
						...defaults.all.filter(setting => setting.id === 'workbench.browser.autoReloadOnFileChange'
							|| setting.id === 'workbench.browser.autoReloadLocalhostOnFileChange')],
				},
				{ id: 'code', title: codeTitle.value, icon: Lxicon.code, settings: [], settingGroups: codeGroups },
			],
		}, {
			title: localize('sessions.settings.section.coding', 'Coding'),
			categories: [
				{
					id: 'code-review', title: localize('sessions.settings.codeReview', 'Code Review'),
					settings: defaults.all.filter(setting => setting.id === COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING),
				},
				{
					id: 'github', title: localize('sessions.settings.codexCloudReview', 'Codex PR cloud review'), icon: Lxicon.global,
					settings: [],
				},
				{
					id: 'git', title: 'Git', icon: Lxicon.sourceControl,
					settings: [
						...defaults.all.filter(setting => setting.id === 'git.branchPrefix'),
						defaults.get(gitHubPullRequestMergeMethod),
						...defaults.all.filter(setting => setting.id === 'git.alwaysPushWithLease'),
						defaults.get(gitHubPullRequestDraft),
					],
				},
				...isNative ? [{
					id: 'worktrees', title: localize('sessions.settings.worktrees', 'Worktrees'), icon: Lxicon.worktree,
					settings: [defaults.get(SessionsConfiguration.storageCleanupSuggestion)],
				}] : [],
				{ id: 'hooks', title: localize('sessions.settings.hooks', 'Hooks'), icon: Lxicon.hook, settings: [] },
				{ id: connectionCategory, title: localize('sessions.settings.connections', 'Connections'), icon: Lxicon.remote, settings: [] },
				{ id: 'environment', title: localize('sessions.settings.environment', 'Environment'), icon: Lxicon.terminal, settings: [] },
			],
		}, {
			title: localize('sessions.settings.section.data', 'Data'),
			categories: [
				{ id: 'archived-chats', title: archivedChatsSettingsTitle.value, icon: Lxicon.archive, settings: [] },
			],
		}, {
			categories: [
				{ id: 'general', title: localize('sessions.settings.desktopApp', 'Desktop app'), icon: Lxicon.desktop, settings: generalSettings, settingGroups: generalGroups },
				...desktopAppSubpages.map(({ id, title }) => ({ id, parentId: 'general', title: title.value, settings: [] })),
			],
		}];
	}
}


registerSettingsSection({
	id: 'sessions.hooks', categoryId: 'hooks', host: 'sessions',
	accessibleViewProviderId: AccessibleViewProviderId.HooksSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.HooksSettings,
	createModel: (instantiation, context) => {
		const projects = instantiation.invokeFunction(accessor => accessor.get(IProjectService));
		const sessions = instantiation.invokeFunction(accessor => accessor.get(ISessionsService));
		return instantiation.createInstance(HooksSettings, {
			context,
			session: {
				onDidChange: sessions.onDidChange,
				getId: () => {
					// Settings covers the chat surface while retaining its selected Code session.
					const selected = sessions.codeHost.selection.get();
					return selected?.kind === 'session'
						? selected.active.session.sessionId : undefined;
				},
			},
			projects: {
				onDidChange: projects.onDidChange,
				list: async () => {
					const summaries = await projects.list('code');
					const resolved = await Promise.all(summaries.filter(project => !project.archived).map(project =>
						project.folders ? project : projects.read(project.id, 'code')));
					return resolved.filter(project => !project.archived).map(project => ({
						id: project.id, name: project.name, folders: projectFolders(project),
					}));
				},
			},
		});
	},
});


const IGitInstructionsSettings = createServiceIdentifier<GitInstructionsSettings>('gitInstructionsSettings');
const sessionForm = {
	host: 'sessions',
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
} as const;
registerSettingsSection({
	...sessionForm, id: 'profile.details', categoryId: 'profile', order: -1,
	createModel: createProfileSettings,
});
registerSettingsSection({
	...sessionForm, id: 'general.subpages', categoryId: 'general',
	createModel: (instantiation, { container }) => {
		const resources = new DisposableStore();
		const rows = desktopAppSubpages.map(({ id, title, manageLabel }) => {
			const { element, copy } = createSettingRow(container.ownerDocument);
			const label = h(container.ownerDocument, 'span');
			setSettingRowTitle(element, label);
			copy.append(label);
			const manage = resources.add(new Button(element, {
				...defaultButtonStyles, label: '', presentation: 'secondary',
				onClick: () => instantiation.invokeFunction(accessor => accessor.get(ISessionsPreferences).open({ section: id })),
			}));
			return (): SettingsCompositionItem => {
				label.textContent = title.value;
				manage.label = localize('sessions.settings.manage', 'Manage');
				manage.element.setAttribute('aria-label', manageLabel.value);
				return { kind: 'control', id, title: label.textContent, description: '', element };
			};
		});
		return Object.assign(resources, {
			onDidChange: Event.None,
			getItems: () => rows.map(renderRow => renderRow()),
		});
	},
});
registerSettingsSection({
	id: 'git.instructions', categoryId: 'git',
	...sessionForm,
	createForm: instantiation => instantiation.invokeFunction(accessor => accessor.get(IGitInstructionsSettings)),
});
registerSettingsSection({
	id: 'languageServers.enabled', categoryId: 'code', host: 'sessions', order: 10, model: new SyncDescriptor(LanguageServerEnablementSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.LanguageServers,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.LanguageServers,
});

type ConnectionForm = ManagementFormModel & { readonly itemId: string; readonly records?: never; };
type ConnectionRow = {
	readonly id: string;
	readonly title: string;
	readonly address: string;
	readonly savedSSH?: RemoteConnectionDefinition;
	readonly savedTunnel?: string;
	readonly live?: IAgentHostConnectionInfo;
};

const connectionCategory = 'connections';
const connectionsNode = 'sessions.connections';
const sshConnectionNode = (name: string): string => `${connectionsNode}.ssh.${name}`;

function connectionsHelp(): string {
	return localize('sessions.settings.connections.help', 'Connections settings\nUse Add SSH Connection to save a host alias and workspace. Use Connect with Ash Tunnel to provide an authenticated URL. Use Tab to reach the actions for each connection. Edit opens the saved SSH configuration. Delete asks for confirmation before removing a saved connection. Disconnect closes a live connection. Use Refresh to read the saved catalog again.');
}

function connectionStatus(state: IAgentHostConnectionInfo['state'] | undefined): string {
	switch (state) {
		case 'ready': return localize({ bundle: 'ash.workbench', key: 'agentHosts.status.connected' }, 'Connected');
		case 'starting':
		case 'initializing': return localize({ bundle: 'ash.workbench', key: 'agentHosts.status.connecting' }, 'Connecting');
		case 'restarting': return localize({ bundle: 'ash.workbench', key: 'agentHosts.status.reconnecting' }, 'Reconnecting');
		case 'stopping': return localize({ bundle: 'ash.workbench', key: 'agentHosts.status.disconnecting' }, 'Disconnecting');
		case 'stopped':
		case 'crashed':
		case undefined: return localize('sessions.remotes.offline', 'Host offline');
	}
}

export class ConnectionsSettings extends Disposable implements SettingsCompositionModel {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly reveal = this._register(new Emitter<string>());
	readonly onDidRequestReveal = this.reveal.event;
	readonly loadForSearch = true;
	private readonly connectionAbort = new AbortController();
	private readonly forms = new Map<string, ConnectionForm>();
	private readonly rows = new Map<string, ConnectionRow>();
	private readonly toolbar: ConnectionForm;
	private readonly pending = new Set<string>();
	private saved: readonly RemoteConnectionDefinition[] = [];
	private loading = false;
	private readError: string | undefined;
	private message: string | undefined;
	private readVersion = 0;
	private visible = false;

	constructor(
		private readonly openFormDialog: SettingsSectionContext['openFormDialog'],
		@IRemoteConnectionService private readonly catalog: IRemoteConnectionService,
		@IAgentHostConnectionsService private readonly hosts: IAgentHostConnectionsService,
		@IRemoteAgentHostService private readonly remote: IRemoteAgentHostService,
		@IStorageService private readonly storage: IStorageService,
		@ICommandService private readonly commands: ICommandService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		const settings = this;
		this.toolbar = {
			itemId: connectionsNode, categoryId: connectionCategory, groupId: null, hideInnerTitle: true, focusable: true,
			get title() { return localize('sessions.settings.connections', 'Connections'); },
			description: '', get help() { return connectionsHelp(); },
			get ariaBusy() { return settings.loading; },
			get fields() { return settings.toolbarFields(); },
		};
		this._register(toDisposable(() => this.connectionAbort.abort()));
		this._register(hosts.onDidChangeConnections(() => { if (this.visible) this.changed.fire(); }));
		this._register(onDidChangeSavedTunnelEndpoints(storage)(() => { if (this.visible) this.changed.fire(); }));
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (visible) void this.refresh();
		else { this.readVersion++; this.loading = false; }
	}

	getItems(): readonly SettingsCompositionItem[] {
		this.rows.clear();
		for (const row of this.projectRows()) this.rows.set(row.id, row);
		for (const id of this.forms.keys()) if (!this.rows.has(id)) this.forms.delete(id);
		return [{ kind: 'form', model: this.toolbar }, ...[...this.rows.keys()].map(id => ({
			kind: 'form' as const, model: this.form(id), transient: true,
		}))];
	}

	private projectRows(): readonly ConnectionRow[] {
		const live = new Map(this.hosts.connections.filter(info => !info.isAmbient && info.remoteConnection)
			.map(info => [agentHostConnectionAddress(info.remoteConnection!), info]));
		const savedByName = new Map(this.saved.map(target => [target.name, target]));
		const saved: ConnectionRow[] = this.saved.map(target => {
			const address = agentHostConnectionAddress(target);
			const connected = live.get(address);
			const preferred = connected && savedByName.get(connected.name);
			const info = preferred && preferred !== target && agentHostConnectionAddress(preferred) === address ? undefined : connected;
			if (info) live.delete(address);
			return { id: sshConnectionNode(target.name), title: target.name, address: `${target.host} · ${target.workspace}`, savedSSH: target, live: info };
		});
		const tunnels: ConnectionRow[] = listSavedTunnelEndpoints(this.storage).map(endpoint => {
			const info = live.get(endpoint);
			live.delete(endpoint);
			return {
				id: `${connectionsNode}.tunnel.${tunnelEndpoint(endpoint).port}`, title: tunnelEnvironmentLabel(endpoint),
				address: endpoint, savedTunnel: endpoint, live: info,
			};
		});
		const active = [...live].map(([identity, info]) => {
			const target = info.remoteConnection!;
			const address = isSSHAgentHost(target) ? target.host : target.type === 'wsl' ? target.distro : target.endpoint;
			return { id: `${connectionsNode}.active.${encodeHex(VSBuffer.fromString(identity))}`, title: info.name, address: `${address} · ${target.workspace}`, live: info };
		});
		return [...saved, ...tunnels, ...active];
	}

	private async refresh(): Promise<void> {
		if (!this.visible || this.isDisposed) return;
		const version = ++this.readVersion;
		this.loading = true;
		this.readError = undefined;
		this.changed.fire();
		try {
			const saved = await (this.catalog.available ? this.catalog.list() : Promise.resolve([]));
			if (version === this.readVersion && !this.isDisposed) this.saved = saved;
		} catch (error) {
			if (version === this.readVersion && !this.isDisposed) {
				this.readError = localize('sessions.settings.connections.readFailed', 'Could not load saved connections: {0}', toErrorMessage(error));
			}
		} finally {
			if (version === this.readVersion && !this.isDisposed) {
				this.loading = false;
				this.changed.fire();
			}
		}
	}

	private toolbarFields(): readonly ManagementFormField[] {
		const status = this.message ?? this.readError ?? (this.loading
			? localize('sessions.remotes.loading', 'Loading saved environments…')
			: this.rows.size ? '' : localize('sessions.remotes.empty', 'No remote environments'));
		return [
			{ id: 'add', kind: 'action', label: localize('sessions.settings.connections.addSSH', 'Add SSH Connection'), presentation: 'heading', hasPopup: 'dialog', hidden: !this.catalog.available, enabled: true, run: () => this.edit() },
			{ id: 'tunnel', kind: 'action', label: localize('sessions.settings.connections.addTunnel', 'Connect with Ash Tunnel'), presentation: 'heading', enabled: !this.pending.has(connectionsNode), run: () => this.run(connectionsNode, () => this.connectTunnel()) },
			{ id: 'refresh', kind: 'action', label: localize('sessions.settings.connections.refresh', 'Refresh connections'), presentation: 'heading', iconOnly: true, icon: Lxicon.refresh, enabled: !this.loading, run: () => this.refresh() },
			{ id: 'status', kind: 'status', text: status, error: !!(this.message || this.readError) },
		];
	}

	private form(id: string): ConnectionForm {
		let form = this.forms.get(id);
		if (!form) {
			const settings = this;
			form = {
				itemId: id, categoryId: connectionCategory, focusable: true, presentation: 'row',
				get title() { return settings.rows.get(id)!.title; },
				get description() { return settings.rows.get(id)!.address; },
				get help() { return connectionsHelp(); },
				get ariaBusy() { return settings.pending.has(id); },
				get fields() { return settings.fields(settings.rows.get(id)!); },
			};
			this.forms.set(id, form);
		}
		return form;
	}

	private fields(row: ConnectionRow): readonly ManagementFormField[] {
		const { id, live, savedSSH, savedTunnel } = row;
		const enabled = !this.pending.has(id);
		const reconnectable = live?.connection && (live.state === 'stopped' || live.state === 'crashed');
		const action = (actionId: string, label: string, execute: () => Promise<unknown> | void, options: {
			readonly hidden?: boolean; readonly ariaDescription?: string; readonly tone?: 'danger'; readonly hasPopup?: 'dialog';
		}): ManagementFormField => ({
			id: actionId, kind: 'action', label, enabled, ...options,
			ariaLabel: localize('sessions.remotes.rowAction', '{0}: {1}', label, row.title),
			run: () => this.run(id, execute),
		});
		return [
			{ id: 'status', kind: 'status', text: connectionStatus(live?.state) },
			action('reconnect', localize('sessions.remotes.reconnect', 'Reconnect'), () => live && this.remote.reconnect(live.id),
				{ hidden: !reconnectable, ariaDescription: localize('sessions.remotes.reconnectHelp', 'Try to reconnect to this host.') }),
			action('disconnect', localize('sessions.remotes.disconnect', 'Disconnect'), () => { if (live) this.remote.disconnect(live.id); },
				{ hidden: !live, ariaDescription: localize('sessions.remotes.disconnectHelp', 'Close the connection to this host.') }),
			action('connect', localize('sessions.remotes.connect', 'Connect'), () => savedSSH
				? this.remote.connect(savedSSH, this.connectionAbort.signal) : this.connectTunnel(savedTunnel),
				{ hidden: !!live || !(savedSSH || savedTunnel), ariaDescription: localize('sessions.remotes.connectHelp', 'Connect to this saved host.') }),
			{
				id: 'edit', kind: 'action', label: localize('sessions.settings.connections.edit', 'Edit'),
				ariaLabel: localize('sessions.settings.connections.editNamed', 'Edit connection {0}', row.title),
				enabled, hidden: !savedSSH, hasPopup: 'dialog', run: () => this.edit(savedSSH),
			},
			action('delete', localize('sessions.settings.connections.delete', 'Delete'), () => this.remove(row),
				{ hidden: !(savedSSH || savedTunnel), tone: 'danger', hasPopup: 'dialog' }),
		];
	}

	private async edit(original?: RemoteConnectionDefinition): Promise<void> {
		let saved: RemoteConnectionDefinition | undefined;
		await this.openFormDialog({
			createModel: () => new SSHConnectionForm(original, async value => {
				if (original) await this.assertCurrent(original);
				saved = original ? await this.catalog.update(original.name, value) : await this.catalog.save(value);
				if (this.isDisposed) return;
				this.saved = [...this.saved.filter(target => target.name !== original?.name && target.name !== saved?.name), saved];
				this.message = undefined;
				this.changed.fire();
			}),
			saveLabel: localize('sessions.environment.save', 'Save'),
			cancelLabel: localize('sessions.environment.cancel', 'Cancel'),
		});
		if (saved && !this.isDisposed) {
			await this.refresh();
			if (this.visible) this.reveal.fire(sshConnectionNode(saved.name));
		}
	}

	private async assertCurrent(original: RemoteConnectionDefinition): Promise<void> {
		const current = (await this.catalog.list()).find(target => target.name === original.name);
		if (this.isDisposed) throw canceled();
		if (current?.host !== original.host || current.workspace !== original.workspace) {
			await this.refresh();
			throw new Error(localize({ bundle: 'ash.workbench', key: 'agentHosts.targetChanged' }, 'Saved Remote connection changed; select the target again'));
		}
	}

	private async remove(row: ConnectionRow): Promise<void> {
		const confirmation = await this.dialogs.confirm({
			custom: true, destructive: true,
			message: localize('sessions.settings.connections.deleteConfirmation', 'Delete saved connection {0}?', row.title),
			detail: row.address,
			primaryButton: localize('sessions.settings.connections.delete', 'Delete'),
		});
		if (!confirmation.confirmed || this.isDisposed || !this.visible) return;
		if (row.savedSSH) {
			await this.assertCurrent(row.savedSSH);
			await this.catalog.remove(row.savedSSH.name);
			this.saved = this.saved.filter(target => target.name !== row.savedSSH?.name);
		} else if (row.savedTunnel) await forgetTunnelEndpoint(this.storage, row.savedTunnel);
		await this.refresh();
		if (!this.isDisposed && this.visible && !this.rows.has(row.id)) this.reveal.fire(connectionsNode);
	}

	private async connectTunnel(endpoint?: string): Promise<void> {
		await this.commands.executeCommand<string>('sessions.action.connectTunnelAgentHost', endpoint);
	}

	private async run(id: string, execute: () => Promise<unknown> | void): Promise<void> {
		if (this.pending.has(id) || this.isDisposed || !this.visible) return;
		this.pending.add(id);
		this.message = undefined;
		this.changed.fire();
		try { await execute(); }
		catch (error) {
			if (!isCancellationError(error)) this.message = localize('sessions.settings.connections.actionFailed', 'Could not manage the connection: {0}', toErrorMessage(error));
		} finally {
			this.pending.delete(id);
			if (!this.isDisposed) this.changed.fire();
		}
	}
}

class SSHConnectionForm extends Disposable implements ManagementFormModel {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	readonly categoryId = connectionCategory;
	readonly hideInnerTitle = true;
	readonly description = '';
	private draft: RemoteConnectionDefinition;
	private error = '';
	isSaving = false;

	constructor(private readonly original: RemoteConnectionDefinition | undefined, private readonly write: (value: RemoteConnectionDefinition) => Promise<void>) {
		super();
		this.draft = original ?? { name: '', host: '', workspace: '' };
	}
	get title(): string {
		return this.original
			? localize('sessions.settings.connections.editSSH', 'Edit SSH Connection')
			: localize('sessions.environment.newSSH', 'New SSH Connection');
	}
	get help(): string {
		return localize('sessions.settings.connections.formHelp', 'Enter a connection name, an OpenSSH host alias, and an absolute workspace path. Use Tab to reach Save and Cancel. Escape cancels editing.');
	}
	get hasChanges(): boolean {
		return this.draft.name !== (this.original?.name ?? '') || this.draft.host !== (this.original?.host ?? '') || this.draft.workspace !== (this.original?.workspace ?? '');
	}
	get fields(): readonly ManagementFormField[] {
		const text = (id: keyof RemoteConnectionDefinition, label: string, placeholder = ''): ManagementFormField => ({
			id, kind: 'text', label, value: this.draft[id], placeholder, enabled: !this.isSaving,
			setValue: value => { this.draft = { ...this.draft, [id]: value }; this.error = ''; this.changed.fire(); },
		});
		return [
			text('name', localize('sessions.environment.connectionName', 'Connection name')),
			text('host', localize('sessions.environment.sshHost', 'OpenSSH host alias')),
			text('workspace', localize('sessions.environment.workspacePath', 'Absolute workspace path'), '/srv/project'),
			{ id: 'status', kind: 'status', text: this.error, error: !!this.error },
		];
	}
	async save(): Promise<boolean> {
		this.isSaving = true;
		this.error = '';
		this.changed.fire();
		try {
			await this.write(canonicalRemoteConnectionDefinition(this.draft));
			this.draft = this.original ?? { name: '', host: '', workspace: '' };
			return true;
		} catch (error) {
			this.error = localize('sessions.settings.connections.saveFailed', 'Could not save the SSH connection: {0}', toErrorMessage(error));
			return false;
		} finally {
			this.isSaving = false;
			if (!this.isDisposed) this.changed.fire();
		}
	}
}

registerSettingsSection({
	...sessionForm, id: connectionCategory, categoryId: connectionCategory,
	isAvailable: services => services.getOptional(IRemoteAgentHostService)?.isAvailable === true,
	createModel: (instantiation, { openFormDialog }) => instantiation.createInstance(ConnectionsSettings, openFormDialog),
});

if (isNative && isWindows) {
	registerSettingsSection({
		...sessionForm, id: 'computer-use.documents', categoryId: 'computer-use',
		isAvailable: services => !!services.getOptional(IDocumentControlService),
		createModel: instantiation => instantiation.createInstance(DocumentControlSettings),
	});
}

if (isNative) {
	const manage = () => localize({ bundle: 'ash', key: 'sessions.browser.manage' }, 'Manage');
	const actionSections: readonly SettingsSectionContribution[] = [{
		...sessionForm, id: 'computer-use.snapshots', categoryId: 'computer-use',
		createForm: (_instantiation, { requestItemReveal }) => {
			const description = supportsComputerUse
				? localize('sessions.computerUse.share', 'Attach a still image to a chat without giving the agent access to the window.')
				: localize('sessions.computerUse.unsupported', 'Computer Use requires Windows x64. Use Snapshot to share a window image.');
			return {
				categoryId: 'computer-use', itemId: 'computer-use.snapshots', hideInnerTitle: true,
				title: computerUseTitle.value, description: '', help: description,
				fields: [{
					id: 'snapshots', kind: 'action', presentation: 'setting', enabled: true,
					label: supportsComputerUse
						? localize('sessions.computerUse.shareTitle', 'Share a window image')
						: localize('sessions.computerUse.unavailable', 'Unavailable on this device'),
					description, actionLabel: localize('sessions.computerUse.openScreenshot', 'Open Snapshot Settings'),
					run: async () => requestItemReveal?.({
						sectionId: 'general', itemId: ScreenshotGlobalShortcutSetting,
						unavailableMessage: localize('sessions.computerUse.snapshotUnavailable', 'The snapshot setting is unavailable.'),
					}),
				}],
			};
		},
	}, {
		...sessionForm, id: 'browser.downloads', categoryId: 'browser',
		createForm: instantiation => {
			const { commands, configuration } = instantiation.invokeFunction(accessor => ({
				commands: accessor.get(ICommandService), configuration: accessor.get(IConfigurationService),
			}));
			return {
				categoryId: 'browser-downloads', groupId: null, itemId: BrowserDownloadDirectorySetting,
				title: localize({ bundle: 'ash', key: 'downloads.title' }, 'Downloads'), description: '',
				help: localize({ bundle: 'ash', key: 'downloads.settingsHelp' }, 'Use Change to choose the download folder. The switch asks where to save each file. Manage opens searchable download history. Escape closes the list and returns focus to Manage.'),
				onDidChange: listener => configuration.onDidChangeConfiguration(event => {
					if (event.affectsConfiguration(BrowserDownloadDirectorySetting)) listener();
				}),
				get fields(): readonly ManagementFormField[] {
					return [{
						id: 'download-folder', kind: 'action', presentation: 'setting', enabled: true,
						label: localize({ bundle: 'ash', key: 'downloads.location' }, 'Download location'),
						description: configuration.getValue<string>(BrowserDownloadDirectorySetting) || localize({ bundle: 'ash', key: 'downloads.defaultLocation' }, 'System Downloads folder'),
						actionLabel: localize({ bundle: 'ash', key: 'sessions.browser.change' }, 'Change'),
						run: () => commands.executeCommand<void>('workbench.action.browser.chooseDownloadDirectory'),
					}, {
						id: 'download-history', kind: 'action', presentation: 'setting', enabled: true,
						label: localize({ bundle: 'ash', key: 'downloads.history' }, 'Download history'), actionLabel: manage(),
						run: () => commands.executeCommand<void>('workbench.action.browser.showDownloads'),
					}];
				},
			};
		},
	}, {
		...sessionForm, id: 'browser-data', categoryId: 'browser', order: 10,
		createForm: (instantiation, { runAfterClose }) => {
			const commands = instantiation.invokeFunction(accessor => accessor.get(ICommandService));
			return {
				categoryId: 'browser-data', title: localize('sessions.settings.browser', 'Browser'), hideInnerTitle: true, description: '',
				help: localize({ bundle: 'ash', key: 'sessions.browser.historyHelp' }, 'Use Manage beside Browsing history to search and clear visits in the current browser storage session. Clear data asks for confirmation before removing built-in browser data. Download history is managed separately in Downloads.'),
				fields: [{
					id: 'browsing-history', kind: 'action', label: localize({ bundle: 'ash', key: 'sessions.browser.history' }, 'Browsing history'),
					actionLabel: manage(), enabled: true, presentation: 'setting',
					run: async () => { await runAfterClose?.(() => commands.executeCommand<void>('workbench.action.browser.manageHistory'), false); },
				}, {
					id: 'clear-browser-data', kind: 'action', label: localize({ bundle: 'ash', key: 'sessions.browser.clearData' }, 'Clear data'),
					description: localize({ bundle: 'ash', key: 'sessions.browser.clearData.description' }, 'Clear history, passwords, cookies and other data in the built-in browser.'),
					enabled: true, presentation: 'setting', run: () => commands.executeCommand<void>('workbench.action.browser.clearAllData'),
				}],
			};
		},
	}];
	for (const section of actionSections) registerSettingsSection(section);
}


const readPermissions: readonly WorkspaceTrustPermission[] = ['readFiles', 'watchFiles', 'browseFiles', 'searchFiles', 'inspectRepository'];
const writePermissions: readonly WorkspaceTrustPermission[] = [...readPermissions, 'writeFiles', 'mutateRepository'];
const commandPermissions: readonly WorkspaceTrustPermission[] = [...writePermissions, 'executeCommands'];

/** Only UI drafts live here. Defaults and directory grants retain their existing backend owners and revisions. */
export class ExecutionSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'execution-permissions';
	readonly groupId = null;
	readonly showDescription = true;
	readonly hideInnerTitle = true;
	get title(): string { return localize({ bundle: 'ash.settings', key: 'execution.title' }, 'Execution and permissions'); }
	get description(): string { return localize({ bundle: 'ash.settings', key: 'execution.description' }, 'Defaults for chats, sessions, and Symphony. Directory grants control which host directories tools can access.'); }
	get help(): string { return localize({ bundle: 'ash.settings', key: 'execution.help' }, 'Execution and permissions settings\nUse Tab to choose the default approval mode, command file access and command network access, then Save execution defaults. New chats, sessions, and workflows without an explicit approval mode inherit this default. Session choices and workflow approval settings override it. Command defaults apply after backend reload to newly prepared commands; running commands are not stopped. Approval or configured execution rules may permit broader command access. Directory grants remain required. Managed network rules still apply. On a trusted desktop host, enter an absolute directory path, choose its file and command permissions and Save directory permissions. Other directory capabilities are preserved. Select a saved directory to review or revoke its grant. Revocation blocks subsequent operations after backend reload; it does not stop already running commands. Web connections can show execution defaults but cannot grant host directory access. Refresh or switching session hosts discards drafts. Changes elsewhere require refreshing before saving. Closing settings releases listeners and ignores late results. Escape closes this help and returns focus.'); }
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private snapshot: ExecutionSettingsSnapshot | undefined;
	private directories: WorkspaceTrustSnapshot | undefined;
	private draft: ExecutionSettings = { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' };
	private path = '';
	private access = 'read';
	private visible = false;
	private busy = false;
	private refreshRequested = false;
	private dirty = false;
	private directoryDirty = false;
	private stale = false;
	private generation = 0;
	private savedText = '';
	private message = '';
	private scope: ISessionProviderScope | undefined;
	private connected = false;
	private readonly hostListeners = this._register(new DisposableStore());

	constructor(
		@ISessionProviderScopeService private readonly scopes: ISessionProviderScopeService,
		@IDialogService private readonly dialogs: IDialogService,
		@ILocalizationService private readonly localization: ILocalizationService,
	) {
		super();
		this._register(scopes.onDidChange(() => this.bindHost()));
		this._register(scopes.onDidChangeScopes(() => this.bindHost()));
		this.bindHost();
	}

	private resetHostState(): void {
		this.generation++; this.snapshot = undefined; this.directories = undefined; this.dirty = false; this.directoryDirty = false;
		this.stale = false; this.busy = false; this.refreshRequested = false; this.message = ''; this.savedText = ''; this.path = '';
		this.draft = { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' };
	}

	private bindHost(): void {
		let scope: ISessionProviderScope | undefined;
		try { scope = this.scopes.getScope(); scope.assertCurrent(); } catch { }
		if (scope === this.scope) return;
		this.hostListeners.clear();
		this.scope = scope;
		this.connected = false;
		this.resetHostState();
		this.changed.fire();
		if (!scope) return;
		const host = scope.services.host;
		const changed = (): void => {
			if (!this.visible) return;
			if (this.busy) { this.refreshRequested = true; return; }
			if (this.dirty || this.directoryDirty) {
				this.stale = true;
				this.message = localize({ bundle: 'ash.settings', key: 'execution.changed' }, 'Backend settings changed. Refresh before saving; refresh discards drafts.');
				this.changed.fire();
			} else { void this.refresh(); }
		};
		this.hostListeners.add(host.executionSettings.onDidChange(changed));
		this.hostListeners.add(host.workspaceTrust.onDidChangeTrust(changed));
		let revision = 0;
		const connectionChanged = (ready: boolean): void => {
			this.connected = ready;
			this.resetHostState();
			if (this.visible && ready) void this.refresh();
			else this.changed.fire();
		};
		const connection = host.appServer.onConnectionState(state => { revision++; connectionChanged(state === 'ready'); });
		this.hostListeners.add(toDisposable(() => connection.dispose()));
		const initial = revision;
		void host.appServer.getConnectionState().then(state => {
			if (!this.isDisposed && this.scope === scope && revision === initial) connectionChanged(state === 'ready');
		}, () => { if (!this.isDisposed && this.scope === scope && revision === initial) connectionChanged(false); });
	}

	get fields(): readonly ManagementFormField[] {
		const editable = !!this.snapshot && !this.busy && this.connected;
		const directoryEditable = editable && !!this.directories;
		const defaults = 'defaults';
		const grants = 'grants';
		return [
			{ id: defaults, kind: 'group', nodeId: 'execution.defaults', label: localize({ bundle: 'ash.settings', key: 'execution.save' }, 'Save execution defaults') },
			{ id: 'approval', parent: defaults, kind: 'select', label: localize({ bundle: 'ash.settings', key: 'execution.approval' }, 'Default approval mode'), value: this.draft.approvalMode, options: approvalModeDefinitions.map(mode => ({ value: mode.id, label: localize(mode.label.key, mode.label.text) })), enabled: editable, setValue: value => { const mode = approvalModeDefinitions.find(mode => mode.id === value); if (mode) this.edit({ ...this.draft, approvalMode: mode.id }); } },
			{ id: 'approval-description', parent: defaults, kind: 'status', text: localize(approvalModeDefinition(this.draft.approvalMode).description.key, approvalModeDefinition(this.draft.approvalMode).description.text) },
			{ id: 'files', parent: defaults, kind: 'select', label: localize({ bundle: 'ash.settings', key: 'execution.files' }, 'Command file access'), value: this.draft.commandFileAccess, options: [{ value: 'readOnly', label: localize({ bundle: 'ash.settings', key: 'execution.readOnly' }, 'Read only') }, { value: 'directoryWrite', label: localize({ bundle: 'ash.settings', key: 'execution.directoryWrite' }, 'Write in authorized directories') }], enabled: editable, setValue: value => { if (value === 'readOnly' || value === 'directoryWrite') this.edit({ ...this.draft, commandFileAccess: value }); } },
			{ id: 'network', parent: defaults, kind: 'select', label: localize({ bundle: 'ash.settings', key: 'execution.network' }, 'Command network access'), value: this.draft.commandNetworkAccess, options: [{ value: 'denied', label: localize({ bundle: 'ash.settings', key: 'execution.denied' }, 'Blocked') }, { value: 'allowed', label: localize({ bundle: 'ash.settings', key: 'execution.allowed' }, 'Allowed') }], enabled: editable, setValue: value => { if (value === 'denied' || value === 'allowed') this.edit({ ...this.draft, commandNetworkAccess: value }); } },
			{ id: 'saved', parent: defaults, kind: 'status', text: this.savedText },
			{ id: 'application', parent: defaults, kind: 'status', text: localize({ bundle: 'ash.settings', key: 'execution.application' }, 'New chats, sessions, and workflows inherit approval unless overridden. Command defaults apply to newly prepared commands after backend reload. Running commands continue. Approval and execution rules may permit broader command access; directory grants and managed network rules still apply.') },
			{ id: 'save', parent: defaults, kind: 'action', label: localize({ bundle: 'ash.settings', key: 'execution.save' }, 'Save execution defaults'), enabled: editable && this.dirty && !this.stale, run: () => this.saveDefaults() },
			{ id: grants, kind: 'group', nodeId: 'execution.directoryGrants', label: localize({ bundle: 'ash.settings', key: 'execution.directories' }, 'Saved directory grants') },
			{ id: 'directories', parent: grants, kind: 'select', label: localize({ bundle: 'ash.settings', key: 'execution.directories' }, 'Saved directory grants'), value: this.directories?.entries.find(entry => entry.path === this.path)?.dir, options: this.directories?.entries.map(entry => ({ value: entry.dir, label: entry.path ?? entry.dir })) ?? [], enabled: directoryEditable, setValue: value => { const entry = this.directories?.entries.find(entry => entry.dir === value); if (entry?.path) this.selectDirectory(entry.path); } },
			{ id: 'directory', parent: grants, kind: 'text', label: localize({ bundle: 'ash.settings', key: 'execution.directory' }, 'Directory path on the App Server host'), value: this.path, placeholder: localize({ bundle: 'ash.settings', key: 'execution.pathPlaceholder' }, 'Absolute directory path'), enabled: directoryEditable, setValue: value => { this.path = value; this.directoryDirty = true; this.changed.fire(); } },
			{ id: 'directory-access', parent: grants, kind: 'select', label: localize({ bundle: 'ash.settings', key: 'execution.directoryAccess' }, 'Directory file and command permissions'), value: this.access, options: [{ value: 'read', label: localize({ bundle: 'ash.settings', key: 'execution.readOnly' }, 'Read only') }, { value: 'write', label: localize({ bundle: 'ash.settings', key: 'execution.readWrite' }, 'Read and write') }, { value: 'commands', label: localize({ bundle: 'ash.settings', key: 'execution.readWriteCommands' }, 'Read, write and run commands') }, { value: 'custom', label: localize({ bundle: 'ash.settings', key: 'execution.custom' }, 'Custom saved permissions') }], enabled: directoryEditable, setValue: value => { this.access = value; this.directoryDirty = true; this.changed.fire(); } },
			{ id: 'directory-current', parent: grants, kind: 'status', text: this.directoryText() },
			{ id: 'save-directory', parent: grants, kind: 'action', label: localize({ bundle: 'ash.settings', key: 'execution.saveDirectory' }, 'Save directory permissions'), enabled: directoryEditable && this.directoryDirty && !!this.path.trim() && this.access !== 'custom' && !this.stale, run: () => this.saveDirectory(false) },
			{ id: 'revoke-directory', parent: grants, kind: 'action', label: localize({ bundle: 'ash.settings', key: 'execution.revokeDirectory' }, 'Revoke directory grant'), enabled: directoryEditable && !!this.directories?.entries.some(entry => entry.path === this.path) && !this.stale, run: () => this.saveDirectory(true) },
			{ id: 'directory-scope', parent: grants, kind: 'status', text: localize({ bundle: 'ash.settings', key: 'execution.directoryScope' }, 'Directory changes preserve instruction, configuration, skill, plugin and other discovery permissions. Revocation blocks subsequent operations after backend reload; running commands continue. Directory grants can only be edited through a trusted desktop host.') },
			{ id: 'refresh', nodeId: 'execution.refresh', kind: 'action', label: localize({ bundle: 'ash.settings', key: 'execution.refresh' }, 'Refresh'), enabled: !this.busy, run: () => this.refresh() },
			{ id: 'status', kind: 'status', text: this.busy ? localize({ bundle: 'ash.settings', key: 'execution.busy' }, 'Reading or saving execution settings…') : this.message },
		];
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (visible) void this.refresh();
		else { this.generation++; this.busy = false; }
	}

	private edit(draft: ExecutionSettings): void { this.draft = draft; this.dirty = true; this.changed.fire(); }
	private current(generation: number): boolean {
		if (this.isDisposed || !this.visible || generation !== this.generation || !this.scope) return false;
		try { this.scope.assertCurrent(); return true; } catch { return false; }
	}
	private selectDirectory(path: string): void {
		this.path = path;
		const permissions = this.directories?.entries.find(entry => entry.path === path)?.permissions ?? [];
		this.access = 'custom';
		for (const [access, preset] of [['read', readPermissions], ['write', writePermissions], ['commands', commandPermissions]] as const) {
			if (commandPermissions.every(permission => permissions.includes(permission) === preset.includes(permission))) this.access = access;
		}
		this.directoryDirty = false;
		this.changed.fire();
	}
	private directoryText(): string {
		if (!this.directories) return localize({ bundle: 'ash.settings', key: 'execution.directoryUnavailable' }, 'Directory grants require a connected trusted desktop host.');
		const entry = this.directories.entries.find(entry => entry.path === this.path);
		return entry ? localize({ bundle: 'ash.settings', key: 'execution.directoryCurrent' }, 'Saved capabilities: {0}', entry.permissions.map(permission => this.localization.translate('ash.settings', `capabilities.permission.${permission}`, workspaceTrustPermissionNames[permission])).join(', ')) : localize({ bundle: 'ash.settings', key: 'execution.directoryNew' }, 'No saved grant selected. Enter a directory to grant file and command access.');
	}
	private async refresh(preserveDrafts = false): Promise<void> {
		if (!this.visible || !this.connected || !this.scope) { this.changed.fire(); return; }
		const host = this.scope.services.host;
		const generation = ++this.generation;
		this.busy = true; this.message = ''; this.changed.fire();
		try {
			// A notification may follow an already captured config snapshot; publish only after rereading it.
			while (this.current(generation)) {
				this.refreshRequested = false;
				const [snapshot, catalog] = await Promise.all([host.executionSettings.read(), host.agentCapabilities.read()]);
				if (!this.current(generation)) return;
				const directories = catalog.directoryGrantsReadable ? await host.workspaceTrust.listDirectories() : undefined;
				if (!this.current(generation)) return;
				if (this.refreshRequested) continue;
				const draft = this.draft; const dirty = this.dirty; const directoryDirty = this.directoryDirty;
				this.snapshot = snapshot; this.draft = snapshot.settings; this.directories = directories;
				this.savedText = localize({ bundle: 'ash.settings', key: 'execution.saved' }, 'Saved defaults: approval {0}; command files {1}; command network {2}.', localize(approvalModeDefinition(snapshot.settings.approvalMode).label.key, approvalModeDefinition(snapshot.settings.approvalMode).label.text), snapshot.settings.commandFileAccess === 'readOnly' ? localize({ bundle: 'ash.settings', key: 'execution.readOnly' }, 'Read only') : localize({ bundle: 'ash.settings', key: 'execution.directoryWrite' }, 'Write in authorized directories'), snapshot.settings.commandNetworkAccess === 'denied' ? localize({ bundle: 'ash.settings', key: 'execution.denied' }, 'Blocked') : localize({ bundle: 'ash.settings', key: 'execution.allowed' }, 'Allowed'));
				this.dirty = false; this.directoryDirty = false; this.stale = false;
				if (!preserveDrafts) { this.path = ''; this.access = 'read'; }
				else if (!directoryDirty && directories?.entries.some(entry => entry.path === this.path)) this.selectDirectory(this.path);
				if (preserveDrafts) { if (dirty) { this.draft = draft; this.dirty = true; } this.directoryDirty = directoryDirty; }
				break;
			}
		} catch (error) {
			if (!this.current(generation)) return;
			this.snapshot = undefined; this.directories = undefined;
			this.message = localize({ bundle: 'ash.settings', key: 'execution.readFailed' }, 'Could not read execution settings: {0}', String(error));
		} finally { if (this.current(generation)) { this.busy = false; this.changed.fire(); } }
	}
	private async saveDefaults(): Promise<void> {
		if (!this.snapshot || this.busy || this.stale || !this.dirty || !this.scope || !this.connected) return;
		const scope = this.scope;
		const generation = ++this.generation;
		const snapshot = this.snapshot; const draft = this.draft;
		this.busy = true; this.changed.fire();
		try {
			if (draft.approvalMode !== snapshot.settings.approvalMode && approvalModeDefinition(draft.approvalMode).requiresConfirmation) {
				const result = await this.dialogs.confirm({ message: localize({ bundle: 'ash.settings', key: 'execution.confirmBypass' }, 'Skip most approvals by default?'), detail: localize({ bundle: 'ash.settings', key: 'execution.confirmBypassDetail' }, 'New chats, sessions, and workflows may change files and perform external actions without asking. Directory and network access limits still apply.'), primaryButton: localize({ bundle: 'ash.settings', key: 'execution.save' }, 'Save execution defaults') });
				if (!this.current(generation) || !result.confirmed) return;
			}
			if (!this.current(generation)) return;
			scope.assertCurrent();
			await scope.services.host.executionSettings.configure(draft, snapshot.revision);
			if (this.current(generation)) { this.dirty = false; await this.refresh(true); }
		} catch (error) { if (this.current(generation)) this.saveFailed(error); }
		finally { if (this.current(generation)) { this.busy = false; this.changed.fire(); } }
	}
	private async saveDirectory(revoke: boolean): Promise<void> {
		if (!this.directories || this.busy || this.stale || !this.scope || !this.connected) return;
		const scope = this.scope;
		const workspaceTrust = scope.services.host.workspaceTrust;
		const generation = ++this.generation;
		const directories = this.directories; const path = this.path.trim();
		this.busy = true; this.changed.fire();
		try {
			const resolved = await workspaceTrust.readDirectory(path);
			if (!this.current(generation)) return;
			scope.assertCurrent();
			const entry = directories.entries.find(entry => entry.dir === resolved.dir);
			if (revoke) { if (entry) await workspaceTrust.forgetDirectory(entry.dir, directories.revision); }
			else {
				const preset = this.access === 'commands' ? commandPermissions : this.access === 'write' ? writePermissions : readPermissions;
				const retained = entry?.permissions.filter(permission => !commandPermissions.includes(permission)) ?? [];
				await workspaceTrust.setDirectoryPermissions(path, [...preset, ...retained], directories.revision);
			}
			if (this.current(generation)) {
				this.directoryDirty = false;
				const refreshedGeneration = this.generation + 1;
				await this.refresh(true);
				if (!this.current(refreshedGeneration)) return;
				const canonical = this.directories?.entries.find(entry => entry.dir === resolved.dir)?.path;
				if (!this.isDisposed && this.visible && canonical) this.selectDirectory(canonical);
			}
		} catch (error) { if (this.current(generation)) this.saveFailed(error); }
		finally { if (this.current(generation)) { this.busy = false; this.changed.fire(); } }
	}
	private saveFailed(error: unknown): void { this.stale = true; this.message = localize({ bundle: 'ash.settings', key: 'execution.saveFailed' }, 'Could not save settings. Refresh before trying again: {0}', String(error)); }
}

registerSettingsSection({
	id: 'execution-permissions', categoryId: 'environment', host: 'sessions', model: new SyncDescriptor(ExecutionSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.ExecutionSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.ExecutionSettings,
});

class SessionsChatToolsSettingsModel extends ChatToolsSettingsModel {
	constructor(
		document: Document,
		@IConfigurationService configuration: IConfigurationService,
		@ISessionProviderScopeService private readonly scopes: ISessionProviderScopeService,
	) {
		super(document, configuration, 'sessions');
		this._register(scopes.onDidChange(() => this.bind()));
		this._register(scopes.onDidChangeScopes(() => this.bind()));
	}

	protected currentService() {
		try {
			const scope = this.scopes.getScope();
			scope.assertCurrent();
			return scope.services.tools;
		} catch {
			return undefined;
		}
	}
}

registerSettingsSection({
	id: 'sessions.tools.catalog', categoryId: 'chat-tools', host: 'sessions',
	createModel: (instantiation, context) => instantiation.createInstance(SessionsChatToolsSettingsModel, context.container.ownerDocument),
	accessibleViewProviderId: AccessibleViewProviderId.ChatTools,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.ChatTools,
});

type InstructionKind = 'commit' | 'pullRequest';

class GitInstructionsSettings extends Disposable implements ManagementFormModel {
	readonly categoryId = 'git';
	readonly groupId = null;
	get title(): string { return localize('sessions.git.instructions', 'Commit message'); }
	get description(): string { return ''; }
	get help(): string {
		return localize('sessions.git.instructions.help', 'Use Tab to reach Commit instructions and Pull request instructions. Enter inserts a new line. Changes save when focus leaves the field. If saving fails, the field keeps the draft and shows an error. Focus the field and leave it again to retry. Commit instructions apply to generated commit messages. Pull request instructions apply when Ash generates a title or description through Send to agent.');
	}

	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly drafts: Partial<Record<InstructionKind, { readonly value: string; readonly error?: string; }>> = {};
	private commitInstructions: string | undefined;
	private status = '';
	private generation = 0;
	private visible = false;

	constructor(
		@IAgentModelsService private readonly models: IAgentModelsService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(sessionsPullRequestInstructions)) this.changed.fire();
		}));
		this._register(models.onDidChangeModels(event => {
			if (event.reason === 'configuration' && this.visible && !this.isSaving('commit')) void this.refresh();
		}));
	}

	get fields(): readonly ManagementFormField[] {
		const { commit, pullRequest } = this.drafts;
		return [{
			kind: 'text', id: 'commit-instructions', nodeId: 'git.commitInstructions',
			label: localize('sessions.git.commitInstructions', 'Commit instructions'),
			description: localize('sessions.git.commitInstructions.description', 'Guide the format and content of generated commit messages.'),
			multiline: true, commitOnChange: true, placeholder: '',
			enabled: (this.commitInstructions !== undefined || commit !== undefined) && !this.isSaving('commit'),
			value: commit?.value ?? this.commitInstructions ?? '',
			validationMessage: commit?.error,
			setValue: value => { void this.saveInstructions('commit', value); },
		}, {
			kind: 'text', id: 'pull-request-instructions', nodeId: sessionsPullRequestInstructions,
			label: localize('sessions.git.pullRequestInstructions', 'Pull request instructions'),
			description: localize('sessions.git.pullRequestInstructions.description', 'Guide the title and description generated when sending a pull request to the agent.'),
			multiline: true, commitOnChange: true, placeholder: '',
			enabled: !this.isSaving('pullRequest'),
			value: pullRequest?.value ?? this.configuration.getValue<string>(sessionsPullRequestInstructions),
			validationMessage: pullRequest?.error,
			setValue: value => { void this.saveInstructions('pullRequest', value); },
		}, { kind: 'status', id: 'commit-instructions-status', text: this.status }];
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (!visible) this.generation++;
		else if (!this.isSaving('commit')) void this.refresh();
	}

	private async refresh(): Promise<void> {
		const generation = ++this.generation;
		try {
			const defaults = await this.models.readDefaults();
			if (this.isDisposed || generation !== this.generation) return;
			this.commitInstructions = defaults.commitMessageInstructions ?? '';
			this.status = '';
		} catch {
			if (this.isDisposed || generation !== this.generation) return;
			this.commitInstructions = undefined;
			this.status = localize('sessions.git.commitInstructions.loadFailed', 'Could not load commit instructions.');
		}
		this.changed.fire();
	}

	private isSaving(kind: InstructionKind): boolean {
		const draft = this.drafts[kind];
		return draft !== undefined && draft.error === undefined;
	}

	private async saveInstructions(kind: InstructionKind, value: string): Promise<void> {
		if (this.isDisposed || this.isSaving(kind)) return;
		try {
			parseGitInstructions(value);
		} catch (error) {
			this.drafts[kind] = { value, error: toErrorMessage(error) };
			this.changed.fire();
			return;
		}
		const savedValue = kind === 'commit' ? this.commitInstructions : this.configuration.getValue<string>(sessionsPullRequestInstructions);
		if (value === savedValue) {
			delete this.drafts[kind];
			this.changed.fire();
			return;
		}
		if (kind === 'commit') this.generation++;
		this.drafts[kind] = { value };
		this.changed.fire();
		try {
			if (kind === 'commit') {
				const { revision } = await this.models.readDefaults();
				await this.models.configureDefaults({ commitMessageInstructions: value }, revision);
				this.commitInstructions = value;
			} else {
				await this.configuration.updateValue(sessionsPullRequestInstructions, value, ConfigurationTarget.USER);
			}
			delete this.drafts[kind];
		} catch (error) {
			this.drafts[kind] = { value, error: localize('sessions.git.instructions.saveFailed', 'Could not save instructions. {0}', toErrorMessage(error)) };
		}
		if (this.isDisposed) return;
		this.changed.fire();
		if (kind === 'commit' && this.visible && !this.isSaving('commit')) void this.refresh();
	}
}

const codeConversationDefaultsTitle = () => localize('sessions.code.defaults.title', 'Code session defaults');

function sameSelection(left: CodeConversationModel | undefined, right: CodeConversationModel | undefined): boolean {
	return left?.effort === right?.effort
		&& left?.model?.provider === right?.model?.provider
		&& left?.model?.model === right?.model?.model;
}

export class CodeConversationDefaultsSettings extends Disposable implements ManagementFormModel {
	readonly categoryId = MEMORY_SETTINGS_CATEGORY;
	readonly hideInnerTitle = true;
	get title(): string { return codeConversationDefaultsTitle(); }
	get description(): string {
		const { key, path } = this.workspace;
		return key && path
			? localize('sessions.code.defaults.workspacePath', 'Workspace defaults apply to new Code sessions in {0}.', path)
			: localize('sessions.code.defaults.workspaceMissing', 'Select a workspace in Code to set its defaults.');
	}
	get help(): string { return localize('sessions.code.defaults.help', 'Use Tab to reach each model or effort selector. Choose Inherit last selection to reuse your last choices. Choose Use personal defaults to clear the workspace override. Select Save to apply the changes to new Code sessions, or Cancel to close without saving.'); }
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly workspace: { readonly key?: string; readonly path?: string; };
	private originalProfile: CodeConversationModel | undefined;
	private originalWorkspace: CodeConversationModel | undefined;
	private profileSelection: CodeConversationModel | undefined;
	private workspaceSelection: CodeConversationModel | undefined;
	private models: readonly ModelCatalogEntry[] = [];
	private visible = false;
	private loading = false;
	private saving = false;
	private loadRevision = 0;
	private loadFailed = false;
	private saveFailed = false;

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ILanguageModelsService private readonly languageModels: ILanguageModelsService,
		@ISessionsManagementService sessions: ISessionsManagementService,
	) {
		super();
		// Keep the target shown in the form stable until the dialog closes.
		const draft = sessions.activeUntitledSession;
		const workspace = sessions.active?.session.workspace.get();
		this.workspace = draft
			? { key: codeConversationWorkspaceKey(draft.workspace), path: 'root' in draft.workspace ? draft.workspace.root : undefined }
			: { key: agentHostSessionWorkspaceKey(workspace), path: workspace?.root };
		const defaults = this.read();
		this.profileSelection = this.originalProfile = defaults.profile;
		this.workspaceSelection = this.originalWorkspace = this.workspace.key ? defaults.workspaces[this.workspace.key] : undefined;
		this._register(languageModels.onDidChangeModels(() => { if (this.visible) void this.load(); }));
	}

	get fields(): readonly ManagementFormField[] {
		return [
			...this.fieldsFor(this.profileSelection, false),
			...(this.workspace.key ? this.fieldsFor(this.workspaceSelection, true) : []),
			{ id: 'code-conversation-defaults-status', kind: 'status', text: this.status },
		];
	}

	get hasChanges(): boolean {
		return !sameSelection(this.profileSelection, this.originalProfile) || !sameSelection(this.workspaceSelection, this.originalWorkspace);
	}

	get isSaving(): boolean { return this.saving; }

	private get status(): string {
		if (this.saveFailed) return localize('sessions.code.defaults.saveFailed', 'Could not save session defaults.');
		if (this.loading) return localize('sessions.code.defaults.loading', 'Loading models…');
		if (this.loadFailed) return localize('sessions.code.defaults.loadFailed', 'Could not load models.');
		return '';
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (visible) void this.load();
		else this.loadRevision++;
	}

	private fieldsFor(saved: CodeConversationModel | undefined, workspace: boolean): readonly ManagementFormField[] {
		const prefix = workspace ? 'workspace' : 'profile';
		const enabled = this.visible && !this.loading && !this.saving;
		const modelValue = saved?.model ? modelRefIdentity(saved.model) : '';
		const entries = this.models;
		const entry = entries.find(candidate => modelRefIdentity(candidate.model) === modelValue);
		const effortOptions = entry?.supportedReasoningEfforts ?? [];
		const automatic = { value: '', label: workspace ? localize('sessions.code.defaults.inheritProfile', 'Use personal defaults') : localize('sessions.code.defaults.inheritLast', 'Inherit last selection') };
		return [
			{
				id: `${prefix}-model`, ...modelMenu(entries, saved?.model, automatic), enabled,
				label: workspace ? localize('sessions.code.defaults.workspaceModel', 'Workspace model') : localize('sessions.code.defaults.model', 'Personal default model'),
				setValue: (value: string) => {
					if (!enabled) return;
					if (!value) { this.setSelection(workspace, undefined); return; }
					const next = entries.find(model => modelRefIdentity(model.model) === value);
					if (!next) return;
					const effort = next.supportedReasoningEfforts?.find(option => option.effort === saved?.effort)?.effort;
					this.setSelection(workspace, { model: next.model, effort });
				},
			},
			{
				id: `${prefix}-effort`, kind: 'select', value: effortOptions.find(option => option.effort === saved?.effort)?.effort ?? '', enabled: enabled && effortOptions.length > 0,
				label: workspace ? localize('sessions.code.defaults.workspaceEffort', 'Workspace effort') : localize('sessions.code.defaults.effort', 'Personal default effort'),
				options: [
					{ value: '', label: localize('sessions.code.defaults.inheritEffort', 'Use default effort') },
					...effortOptions.map(option => ({ value: option.effort, label: modelPickerEffortLabel(option.effort) })),
				],
				setValue: value => {
					if (!enabled || !entry) return;
					const effort = effortOptions.find(option => option.effort === value)?.effort;
					if (value === '' || effort) this.setSelection(workspace, { model: entry.model, effort });
				},
			},
		];
	}

	private setSelection(workspace: boolean, selection: CodeConversationModel | undefined): void {
		if (workspace) this.workspaceSelection = selection;
		else this.profileSelection = selection;
		this.saveFailed = false;
		this.changed.fire();
	}

	private read(): CodeConversationDefaults {
		return this.configuration.getValue<CodeConversationDefaults>(codeConversationDefaultsSetting) ?? { workspaces: {} };
	}

	private async load(): Promise<void> {
		const revision = ++this.loadRevision;
		this.loading = true;
		this.changed.fire();
		try {
			const models = await this.languageModels.listModels();
			if (this.visible && revision === this.loadRevision) {
				this.models = models;
				this.loadFailed = false;
			}
		} catch {
			if (this.visible && revision === this.loadRevision) this.loadFailed = true;
		} finally {
			if (this.visible && revision === this.loadRevision) { this.loading = false; this.changed.fire(); }
		}
	}

	async save(): Promise<boolean> {
		if (!this.visible || this.isDisposed || this.saving || !this.hasChanges) return false;
		this.saving = true;
		this.saveFailed = false;
		this.changed.fire();
		try {
			const current = this.read();
			const workspaces = { ...current.workspaces };
			const key = this.workspace.key;
			if (key && !sameSelection(this.workspaceSelection, this.originalWorkspace)) {
				if (this.workspaceSelection) workspaces[key] = this.workspaceSelection;
				else delete workspaces[key];
			}
			// Retain settings that another window changed while this form was open.
			const profile = sameSelection(this.profileSelection, this.originalProfile) ? current.profile : this.profileSelection;
			await this.configuration.updateValue(codeConversationDefaultsSetting, { ...(profile ? { profile } : {}), workspaces }, ConfigurationTarget.USER_LOCAL);
			this.originalProfile = this.profileSelection;
			this.originalWorkspace = this.workspaceSelection;
			return true;
		} catch {
			this.saveFailed = true;
			return false;
		} finally {
			this.saving = false;
			if (!this.isDisposed) this.changed.fire();
		}
	}
}

class CodeConversationDefaultsEntry extends Disposable implements ManagementFormModel {
	readonly categoryId = MEMORY_SETTINGS_CATEGORY;
	readonly itemId = codeConversationDefaultsSetting;
	readonly settingIds = [codeConversationDefaultsSetting];
	readonly hideInnerTitle = true;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private models: readonly ModelCatalogEntry[] = [];
	private visible = false;
	private catalogRevision = 0;

	constructor(
		private readonly openForm: () => Promise<void>,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ILanguageModelsService private readonly languageModels: ILanguageModelsService,
	) {
		super();
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(codeConversationDefaultsSetting)) this.changed.fire();
		}));
		this._register(languageModels.onDidChangeModels(() => { if (this.visible) void this.refreshCatalog(); }));
	}

	get title(): string { return codeConversationDefaultsTitle(); }
	get description(): string { return localize('sessions.code.defaults.description', 'Choose the model and effort for new Code sessions.'); }
	get help(): string { return this.description; }
	get keywords(): readonly string[] {
		return [codeConversationDefaultsSetting, localize('sessions.code.defaults.workspaceModel', 'Workspace model')];
	}
	get fields(): readonly ManagementFormField[] {
		return [{
			id: 'manage', kind: 'action', presentation: 'setting', label: this.title, enabled: true,
			description: this.summary(), actionLabel: localize('sessions.code.defaults.manage', 'Manage'),
			ariaLabel: localize('sessions.code.defaults.manageLabel', 'Manage Code session defaults'),
			hasPopup: 'dialog', run: this.openForm,
		}];
	}

	public setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (visible) void this.refreshCatalog();
	}

	private summary(): string {
		const profile = this.configuration.getValue<CodeConversationDefaults>(codeConversationDefaultsSetting)?.profile;
		if (!profile?.model) return localize('sessions.code.defaults.inheritLast', 'Inherit last selection');
		const identity = modelRefIdentity(profile.model);
		const name = this.models.find(entry => modelRefIdentity(entry.model) === identity)?.displayName ?? profile.model.model;
		const effort = profile.effort ? modelPickerEffortLabel(profile.effort) : localize('sessions.code.defaults.inheritEffort', 'Use default effort');
		return localize('sessions.code.defaults.summary', '{0} · {1}', name, effort);
	}

	private async refreshCatalog(): Promise<void> {
		const revision = ++this.catalogRevision;
		const models = await this.languageModels.listModelCatalog().catch(() => undefined);
		if (this.isDisposed || revision !== this.catalogRevision || !models) return;
		this.models = models;
		this.changed.fire();
	}

}

registerSettingsSection({
	id: codeConversationDefaultsSetting, categoryId: MEMORY_SETTINGS_CATEGORY, host: 'sessions', order: 100,
	createForm: (instantiation, { openFormDialog }, owner) => owner.add(instantiation.createInstance(CodeConversationDefaultsEntry, () => openFormDialog({
		createModel: services => services.createInstance(CodeConversationDefaultsSettings),
		saveLabel: localize('sessions.code.defaults.save', 'Save'),
		cancelLabel: localize('sessions.code.defaults.cancel', 'Cancel'),
	}))),
	accessibleViewProviderId: AccessibleViewProviderId.ChatModelConfiguration,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.ChatModelConfiguration,
});

interface AccountEntry {
	readonly id: string;
	readonly provider: string;
	readonly modelProvider?: string;
	readonly account?: Account;
	readonly title: string;
	readonly description: string;
	readonly status: AccountStatus | 'disconnected';
	quota: string;
	renewal?: ProviderSubscriptionRenewal;
}

interface AccountOperation {
	readonly kind: 'connect' | 'disconnect';
	loginId?: string;
	cancelling?: boolean;
}

const accountConnectionsTitle = () => localize('sessions.account.connectionsTitle', 'Service accounts');
const subscriptionsTitle = () => localize('models.connections.subscriptions', 'Subscriptions');
const accountHelp = () => localize('sessions.account.help', 'Use Tab to reach Connect or Disconnect beside an account. Connect starts sign-in in the browser. During sign-in, Cancel stops that attempt. Disconnect signs out only the selected account. External client accounts are read-only. Manage model subscriptions and view usage in Subscriptions.');
const usageKeywords = () => [localize('chat.usage.title', 'Usage'), localize('chat.status.subscriptionQuota', 'Subscription quota'), 'usage', 'quota'];

function accountAction(entry: AccountEntry, operation: AccountOperation | undefined, run: () => Promise<void>, subscription = false): Extract<ManagementFormField, { kind: 'action'; }> {
	const action = operation
		? operation.cancelling ? localize('sessions.account.cancelling', 'Cancelling…')
			: operation.loginId ? localize('sessions.account.cancel', 'Cancel')
				: operation.kind === 'disconnect' ? localize('sessions.account.disconnecting', 'Disconnecting…')
					: localize('sessions.account.connecting', 'Connecting…')
		: entry.status === 'ready'
			? subscription ? localize('sessions.account.signOut', 'Sign out') : localize('sessions.account.disconnect', 'Disconnect')
			: subscription ? localize('sessions.account.signIn', 'Sign in') : localize('sessions.account.connect', 'Connect');
	return {
		id: 'connection', kind: 'action', presentation: subscription ? 'setting' : 'heading',
		label: subscription ? entry.title : action, actionLabel: action,
		ariaLabel: localize('sessions.account.actionLabel', '{0}: {1}', action, [entry.title, entry.description].filter(Boolean).join(' · ')),
		enabled: !operation || !!operation.loginId && !operation.cancelling, run,
	};
}

class AccountSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = connectionCategory;
	readonly presentation = 'row';
	readonly groupId = null;
	readonly showDescription = true;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;

	constructor(readonly itemId: string, private entry: AccountEntry, private readonly activate: () => Promise<void>) { super(); }
	private operation: AccountOperation | undefined;

	get title(): string { return this.entry.title; }
	get description(): string { return this.entry.description; }
	get help(): string { return accountHelp(); }
	get accessibleContent(): string { return [this.title, this.description, this.entry.quota].filter(Boolean).join('\n'); }

	update(entry: AccountEntry, operation: AccountOperation | undefined): void {
		this.entry = entry;
		this.operation = operation;
		this.changed.fire();
	}

	get fields(): readonly ManagementFormField[] {
		const { entry, operation } = this;
		const fields: ManagementFormField[] = [{ id: 'usage', kind: 'status', text: entry.quota }];
		if (!accountLoginMethod(entry.provider)) return fields;
		return [accountAction(entry, operation, this.activate), ...fields];
	}
}

const ISettingsAccounts = createServiceIdentifier<AccountSettings>('sessionsSettingsAccounts');

/** Projects identity, authentication actions and quota; the account service owns authentication. */
class AccountSettings extends Disposable {
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private readonly request = this._register(new MutableDisposable());
	private readonly subscriptionPicker = this._register(new MutableDisposable<DisposableStore>());
	private readonly rows = this._register(new DisposableMap<string, AccountSettingsModel>());
	private readonly status: Extract<SettingsCompositionItem, { kind: 'form'; }>['model'];
	private readonly operations = new Map<string, AccountOperation>();
	private updatingRenewal = false;
	private readonly primaryAccounts = new Map<string, string>();
	private readonly earlyCompletions = new Map<string, AccountLoginCompletion>();
	private entries: readonly AccountEntry[] = [];
	private readonly visibleSections = new Set<'connections' | 'subscriptions'>();
	private message = '';

	constructor(
		@IAccountService private readonly accounts: IAccountService,
		@ILanguageModelsService private readonly languageModels: ILanguageModelsService,
		@INotificationService private readonly notifications: INotificationService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
	) {
		super();
		const content = this;
		this.status = {
			categoryId: connectionCategory, itemId: 'sessions.accounts', title: accountConnectionsTitle(),
			description: '', hideInnerTitle: true,
			get help() { return accountHelp(); },
			get fields(): readonly ManagementFormField[] { return [{ id: 'state', kind: 'status', text: content.message }]; },
			onDidChange: this.onDidChange,
		};
		this._register(accounts.onDidChangeAccounts(state => {
			if (this.visible) { void this.load(state); }
		}));
		this._register(languageModels.onDidChangeModels(() => {
			if (this.visible) { void this.load(); }
		}));
		this._register(accounts.onDidCompleteLogin(completion => {
			const pending = [...this.operations].find(([, operation]) => operation.loginId === completion.loginId);
			if (pending) { this.completeLogin(pending[0], completion); }
			else if ([...this.operations.values()].some(operation => operation.kind === 'connect' && !operation.loginId)) {
				// The browser handoff may delay startLogin's response past the completion event.
				this.earlyCompletions.set(completion.loginId, completion);
			}
		}));
		this._register(toDisposable(() => {
			for (const operation of this.operations.values()) {
				if (operation.loginId) { void this.accounts.cancelLogin(operation.loginId).catch(() => undefined); }
			}
			this.operations.clear();
			this.earlyCompletions.clear();
		}));
	}

	public createConnectionsSection(): SettingsCompositionModel {
		return Object.assign(toDisposable(() => this.setVisible('connections', false)), {
			onDidChange: this.onDidChange,
			getItems: () => this.getConnectionItems(),
			setVisible: (visible: boolean) => this.setVisible('connections', visible),
		});
	}

	public createSubscriptionSection(): SettingsCompositionModel {
		return Object.assign(toDisposable(() => this.setVisible('subscriptions', false)), {
			onDidChange: this.onDidChange,
			getItems: () => this.getSubscriptionItems(),
			setVisible: (visible: boolean) => this.setVisible('subscriptions', visible),
		});
	}

	private getConnectionItems(): readonly SettingsCompositionItem[] {
		const status: SettingsCompositionItem[] = this.message ? [{ kind: 'form', model: this.status }] : [];
		const rows = this.entries.filter(entry => entry.modelProvider === undefined).map((entry): SettingsCompositionItem => {
			let row = this.rows.get(entry.id);
			if (!row) {
				row = new AccountSettingsModel(entry.id, entry, () => this.activate(entry.id));
				this.rows.set(entry.id, row);
			}
			return { kind: 'form', model: row, transient: true };
		});
		return [{
			kind: 'group',
			group: { kind: 'group', id: 'sessions.account.connections', title: accountConnectionsTitle(), description: '' },
			children: [...status, ...rows],
		}];
	}

	private getSubscriptionItems(): readonly SettingsCompositionItem[] {
		const providers = new Set(this.entries.flatMap(entry => entry.modelProvider ? [entry.modelProvider] : []));
		const settings = this;
		if (!providers.size || this.message) {
			return [{
				kind: 'form', transient: true, model: {
					categoryId: 'chat-usage', itemId: 'sessions.subscriptions.status', groupId: null, hideInnerTitle: true,
					title: subscriptionsTitle(), description: '', help: accountHelp(),
					get fields() { return [{ kind: 'status' as const, id: 'state', text: settings.message || localize('models.connections.none', 'No subscription accounts connected.') }]; },
				}
			}];
		}
		return [...providers].map(id => {
			const current = () => settings.reusableSubscription(id) ?? settings.subscriptionCandidates(id)[0];
			return {
				kind: 'form', transient: true,
				model: {
					itemId: `models.subscriptions.${encodeURIComponent(id)}`, categoryId: 'chat-usage', groupId: null, hideInnerTitle: true, description: '',
					get title() { return current()?.title ?? ''; },
					get keywords() {
						const sources = settings.entries.filter(entry => entry.modelProvider === id);
						return [`@provider:${id}`, ...usageKeywords(), ...sources.flatMap(entry => [entry.provider, entry.title])];
					},
					get help() {
						return localize('sessions.account.modelSubscriptionHelp', 'Use Sign in to connect the subscription. Cancel stops a sign-in attempt. Use Sign out to disconnect the selected account in Ash. Expand Subscription quota to see remaining usage and reset times.');
					},
					get ariaBusy() { return settings.operations.has(current()?.id ?? ''); },
					get accessibleContent() {
						const entry = current();
						if (!entry) return '';
						return [entry.title, entry.description, ...settings.subscriptionUsage(id)].filter(Boolean).join('\n');
					},
					get fields(): readonly ManagementFormField[] {
						const entry = current();
						if (!entry) return [];
						const action = accountAction(entry, settings.operations.get(entry.id), () => settings.activateSubscription(id), true);
						return [
							action,
							{ id: 'usage', kind: 'details', label: localize('chat.status.subscriptionQuota', 'Subscription quota'), lines: settings.subscriptionUsage(id) },
							...(id === 'kimi' ? [settings.renewalField(entry)] : []),
						];
					},
					onDidChange: this.onDidChange,
				},
			};
		});
	}

	private renewalField(entry: AccountEntry): ManagementFormField {
		return {
			id: 'membership-renewal', kind: 'boolean', hidden: !entry.renewal,
			label: localize('sessions.account.kimiRenewal', 'Keep Kimi membership signed in'),
			description: localize('sessions.account.kimiRenewalDescription', 'Ash saves the membership credentials and refreshes the sign-in when checking plan and usage. This does not renew a paid subscription. Turning this off removes the saved credentials from Ash.'),
			value: entry.renewal?.enabled ?? false,
			enabled: !!entry.renewal && !this.operations.has(entry.id) && !this.updatingRenewal, busy: this.updatingRenewal,
			setValue: enabled => { void this.updateRenewal(entry, enabled); },
		};
	}

	private async updateRenewal(entry: AccountEntry, enabled: boolean): Promise<void> {
		if (!entry.renewal || entry.renewal.enabled === enabled || this.updatingRenewal || this.operations.has(entry.id) || !this.entries.includes(entry)) return;
		this.updatingRenewal = true;
		this.publish();
		try {
			await this.languageModels.setProviderSubscriptionReuse(entry.provider, true, { scope: entry.renewal.scope, enabled });
		} catch {
			if (!this.isDisposed) this.notifications.error(localize('sessions.account.kimiRenewalFailed', 'Could not update Kimi sign-in renewal. Check the desktop sign-in and try again.'));
		} finally {
			this.updatingRenewal = false;
			if (!this.isDisposed && this.visible) await this.load();
		}
	}

	private reusableSubscription(provider: string): AccountEntry | undefined {
		return this.entries.find(entry => entry.modelProvider === provider && entry.status === 'ready' && !accountLoginMethod(entry.provider));
	}

	private subscriptionUsage(provider: string): readonly string[] {
		const external = this.reusableSubscription(provider);
		if (external) return external.quota ? external.quota.split('\n') : [];
		const entries = this.entries.filter(entry => entry.modelProvider === provider && accountLoginMethod(entry.provider) && entry.quota);
		return entries.flatMap(entry => entries.length === 1
			? entry.quota.split('\n')
			: [entry.description || entry.title, ...entry.quota.split('\n')]);
	}

	private subscriptionCandidates(provider: string): readonly AccountEntry[] {
		const entries = this.entries.filter(entry => entry.modelProvider === provider);
		const pending = entries.find(entry => this.operations.has(entry.id));
		if (pending) return [pending];
		const owned = entries.filter(entry => accountLoginMethod(entry.provider));
		const connected = owned.filter(entry => entry.status === 'ready' && entry.account);
		if (connected.length) return connected;
		const reconnect = entries.find(entry => entry.provider === 'kimi-desktop' && entry.status === 'disconnected');
		return reconnect ? [reconnect] : [...new Map(owned.map(entry => [entry.provider, entry])).values()];
	}

	private async activateSubscription(provider: string): Promise<void> {
		if (this.subscriptionPicker.value) return;
		const external = this.reusableSubscription(provider);
		if (external) {
			await this.activate(external.id);
			return;
		}
		const candidates = this.subscriptionCandidates(provider);
		if (!candidates.length) return;
		if (candidates.length === 1) {
			await this.activate(candidates[0].id);
			return;
		}
		const resources = this.subscriptionPicker.value = new DisposableStore();
		try {
			const picker = resources.add(this.quickInput.createQuickPick<IQuickPickItem & { readonly entry: AccountEntry; }>());
			picker.placeholder = candidates[0].status === 'ready'
				? localize('sessions.account.selectSignOut', 'Select an account to sign out of')
				: localize('sessions.account.selectSignIn', 'Select a subscription to sign in to');
			picker.ariaLabel = picker.placeholder;
			picker.items = candidates.map(entry => ({ label: entry.title, description: entry.description, entry }));
			const entry = await new Promise<AccountEntry | undefined>(resolve => {
				resources.add(picker.onDidAccept(() => {
					const selected = picker.selectedItems[0];
					if (selected) resolve(selected.entry);
				}));
				resources.add(picker.onDidHide(() => resolve(undefined)));
				resources.add(toDisposable(() => resolve(undefined)));
				picker.show();
			});
			this.subscriptionPicker.clear();
			if (entry && !this.isDisposed && !this.reusableSubscription(provider)) await this.activate(entry.id);
		} finally {
			if (this.subscriptionPicker.value === resources) this.subscriptionPicker.clear();
		}
	}

	private publish(): void {
		for (const entry of this.entries) this.rows.get(entry.id)?.update(entry, this.operations.get(entry.id));
		this.changed.fire();
	}

	private get visible(): boolean { return this.visibleSections.size > 0; }

	private setVisible(section: 'connections' | 'subscriptions', visible: boolean): void {
		if (this.visibleSections.has(section) === visible) return;
		if (visible) {
			const wasVisible = this.visible;
			this.visibleSections.add(section);
			if (!wasVisible || section === 'subscriptions') void this.load();
		} else {
			this.visibleSections.delete(section);
			if (!this.visible) this.request.clear();
		}
	}

	private async activate(id: string): Promise<void> {
		const entry = this.entries.find(entry => entry.id === id);
		if (!entry) { return; }
		const pending = this.operations.get(id);
		if (pending) {
			if (!pending.loginId || pending.cancelling) { return; }
			pending.cancelling = true;
			this.publish();
			try {
				await this.accounts.cancelLogin(pending.loginId);
				if (this.operations.get(id) === pending) { this.operations.delete(id); }
			} catch {
				if (this.operations.get(id) === pending) { pending.cancelling = false; }
				if (!this.isDisposed) { this.notifications.error(localize('sessions.account.cancelFailed', 'Could not cancel sign-in. Try again.')); }
			}
			if (!this.isDisposed) { this.publish(); }
			return;
		}
		const method = accountLoginMethod(entry.provider);
		const external = entry.provider === 'kimi-desktop';
		if (!external && !method) { return; }
		const disconnect = entry.status === 'ready' ? external ? 'kimi-desktop' : entry.account : undefined;
		const operation: AccountOperation = { kind: disconnect ? 'disconnect' : 'connect' };
		this.operations.set(id, operation);
		this.publish();
		try {
			if (disconnect) {
				await disconnectAccount(disconnect, this.accounts, this.languageModels);
				this.operations.delete(id);
			} else if (external) {
				await this.languageModels.setProviderSubscriptionReuse(entry.provider, true);
				this.operations.delete(id);
			} else {
				const challenge = await this.accounts.startLogin(method!);
				if (this.isDisposed) {
					if (challenge.type !== 'connected') { await this.accounts.cancelLogin(challenge.loginId); }
					return;
				}
				if (challenge.type === 'connected') { this.operations.delete(id); }
				else {
					operation.loginId = challenge.loginId;
					const completed = this.earlyCompletions.get(challenge.loginId);
					if (completed) { this.completeLogin(id, completed); }
				}
			}
			if (!this.isDisposed && this.visible) { await this.load(); }
		} catch {
			this.operations.delete(id);
			if (!this.isDisposed) {
				this.notifications.error(disconnect
					? localize('sessions.account.disconnectFailed', 'Could not disconnect {0}. Try again.', entry.title)
					: localize('sessions.account.connectFailed', 'Could not connect {0}. Try again.', entry.title));
				if (external && this.visible) { void this.load(); }
			}
		} finally {
			if (![...this.operations.values()].some(operation => operation.kind === 'connect' && !operation.loginId)) { this.earlyCompletions.clear(); }
			if (!this.isDisposed) { this.publish(); }
		}
	}

	private completeLogin(id: string, completion: AccountLoginCompletion): void {
		this.operations.delete(id);
		if (completion.status.type === 'failed' && completion.status.failure.code !== 'cancelled') {
			this.notifications.error(localize('sessions.account.connectFailed', 'Could not connect {0}. Try again.', this.entries.find(entry => entry.id === id)?.title ?? ''));
		}
		if (this.visible) { void this.load(completion.account); }
		else { this.publish(); }
	}

	private async load(state?: AccountState): Promise<void> {
		const controller = new AbortController();
		this.request.value = toDisposable(() => controller.abort());
		const active = () => !controller.signal.aborted && !this.isDisposed;
		this.message = this.entries.length ? '' : localize('sessions.account.loading', 'Loading accounts…');
		this.publish();
		try {
			const [{ accounts }, providers] = await Promise.all([
				state ?? this.accounts.read(), this.languageModels.listModelProviders().catch(() => []),
			]);
			if (!active()) { return; }
			const labels = new Map(providers.map(provider => [provider.connection, getModelSettingsProviderName(provider.provider, provider.displayName)]));
			const modelProviders = new Map(providers.filter(isSubscriptionConnection)
				.map(provider => [provider.connection, getModelSettingsProviderId(provider.provider)]));
			labels.set('github', 'GitHub');
			const managed = new Set<string>();
			this.entries = accounts.map(account => {
				if (!this.primaryAccounts.has(account.provider)) this.primaryAccounts.set(account.provider, account.accountId);
				const id = this.primaryAccounts.get(account.provider) === account.accountId
					? `sessions.account.${account.provider}` : `sessions.account.${account.provider}.${encodeURIComponent(account.accountId)}`;
				managed.add(account.provider);
				return {
					account, id, provider: account.provider, modelProvider: modelProviders.get(account.provider),
					title: labels.get(account.provider) ?? getAccountProviderLabel(account.provider) ?? account.provider,
					description: [account.displayName, account.email ?? account.accountId].filter((value, index, values) => value && values.indexOf(value) === index).join(' · '),
					status: account.status,
					quota: '',
				};
			});
			for (const id of this.primaryAccounts.keys()) if (!managed.has(id)) this.primaryAccounts.delete(id);
			const available = providers.filter(provider => provider.access === 'subscription' && (provider.configured || accountLoginMethod(provider.connection)))
				.map(provider => ({ provider: provider.connection, title: labels.get(provider.connection)!, ready: provider.ready, reconnect: provider.selection?.type === 'disconnected' }));
			available.push({ provider: 'github', title: 'GitHub', ready: false, reconnect: false });
			for (const [provider, account] of getAccountProviderPresentations()) {
				if (account.loginMethod && !available.some(entry => entry.provider === provider)) {
					available.push({ provider, title: account.label(), ready: false, reconnect: false });
				}
			}
			this.entries = [...this.entries, ...available.filter(provider => !managed.has(provider.provider)).map(provider => ({
				id: `sessions.account.${provider.provider}`, provider: provider.provider, title: provider.title, description: '', modelProvider: modelProviders.get(provider.provider),
				status: accountLoginMethod(provider.provider) || provider.reconnect ? 'disconnected' as const : provider.ready ? 'ready' as const : 'unavailable' as const,
				quota: accountLoginMethod(provider.provider) || modelProviders.has(provider.provider)
					? '' : [localize('chat.status.subscriptionQuota', 'Subscription quota'), localize('chat.status.notReported', 'Not reported')].join(' · '),
			}))];
			const ids = new Set(this.entries.map(entry => entry.id));
			for (const [id] of this.rows) { if (!ids.has(id)) { this.rows.deleteAndDispose(id); } }
			const quotaEntries = this.visibleSections.has('subscriptions') ? this.entries.filter(entry => {
				if (!entry.modelProvider || entry.status !== 'ready') return false;
				const external = this.reusableSubscription(entry.modelProvider);
				return external ? entry === external : !!entry.account && quotaProviders.has(entry.provider);
			}) : [];
			for (const entry of quotaEntries) entry.quota = localize('chat.status.quotaLoading', 'Loading subscription limits…');
			this.message = '';
			this.publish();
			await Promise.all(quotaEntries.map(async entry => {
				try {
					const quota = entry.account
						? await this.accounts.readRateLimits(entry.account.provider, entry.account.accountId, controller.signal)
						: { ...await this.languageModels.readProviderSubscriptionQuota(entry.provider, controller.signal), credits: null, xai: null };
					if (!active()) { return; }
					if ('renewal' in quota && quota.renewal) entry.renewal = quota.renewal;
					entry.quota = formatSubscriptionQuota(quota, (label, description, detail) => [label, description, detail].filter(Boolean).join(' · ')).join('\n');
				} catch {
					if (!active()) return;
					entry.quota = localize('sessions.account.quotaFailed', 'Could not load usage. Reopen Subscriptions to retry.');
				}
				this.publish();
			}));
		} catch {
			if (!active()) { return; }
			this.message = localize({ bundle: 'ash', key: 'workbench.loadAccountsFailed' }, 'Could not load accounts.');
			this.publish();
		}
	}
}

registerSettingsSection({
	id: 'sessions.account.connections', categoryId: connectionCategory, host: 'sessions', order: 100,
	createModel: instantiation => instantiation.invokeFunction(accessor => accessor.get(ISettingsAccounts).createConnectionsSection()),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});

registerSettingsSection({
	id: 'sessions.subscriptions', categoryId: 'chat-usage', ...sessionForm,
	createModel: instantiation => instantiation.invokeFunction(accessor => accessor.get(ISettingsAccounts).createSubscriptionSection()),
});

class ApiKeySettings extends Disposable implements SettingsCompositionModel {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly reveal = this._register(new Emitter<void>());
	readonly onDidRequestReveal = this.reveal.event;
	private readonly focusKey = this._register(new Emitter<string>());
	private loaded = false;
	private readonly drafts = new Set<string>();
	private readonly tests = new Map<string, { busy: boolean; text: string; error: boolean; }>();
	private readonly declarations = this._register(new DisposableMap<string, ProviderSettingsModel>());
	private visible = false;
	private version = 0;
	private fields = new Map<string, ManagementFormField>([
		['loading', { kind: 'status', id: 'loading', text: localize('sessions.settings.apiLoading', 'Loading API keys…') }],
	]);

	private isAvailable(field: ManagementFormField): boolean {
		return field.kind === 'secret' && !field.draft && !field.configured && !field.id.startsWith('key.custom-') && !this.drafts.has(field.id);
	}

	private providerMenu(): ManagementFormField {
		const providers = [...this.fields.values()].filter(field => field.kind === 'secret').filter(field => this.isAvailable(field));
		return {
			id: 'add', kind: 'headingMenu', label: localize('models.provider.new', 'New provider'),
			actions: this.loaded ? Separator.join(providers.map(({ id, label }) => ({
				id, label, tooltip: '', enabled: true,
				icon: getModelProviderIcon(this.targets.get(id)!.provider) ?? Lxicon.model,
				run: () => {
					if (!this.visible || !this.targets.has(id)) return;
					this.drafts.add(id);
					this.reveal.fire();
					this.focusKey.fire(id);
				},
			})), [{
				id: 'custom', label: localize('sessions.settings.customProvider', 'Custom'), icon: Lxicon.gear, tooltip: '', enabled: true,
				run: () => this.providerDialog(),
			}]) : [],
		};
	}

	getItems(): readonly SettingsCompositionItem[] {
		const help = () => localize('sessions.settings.apiKeysHelp', 'Keys save when the field loses focus. Clear a field to remove its key.');
		const settings = this;
		const rows = [...this.fields.values()].filter(field => !this.isAvailable(field));
		return [{
			kind: 'form',
			model: {
				categoryId: 'api-keys', itemId: 'api-keys.providers', groupId: null, title: apiKeysTitle.value,
				get description() {
					return [...settings.fields.values()].some(field => field.kind === 'secret' && !settings.isAvailable(field))
						? help() : localize('sessions.settings.addApiKey', 'Choose a provider to add an API key.');
				},
				get help() { return help(); }, hideInnerTitle: true, showDescription: true,
				get fields() { return [settings.providerMenu()]; },
			},
			children: [...rows.map(field => ({
				kind: 'form' as const, transient: true, model: {
					categoryId: 'api-keys', itemId: 'api-keys.' + field.id, groupId: null, hideInnerTitle: true,
					onDidRequestFieldFocus: settings.focusKey.event,
					title: field.kind === 'secret' ? field.label : apiKeysTitle.value, description: '', get help() { return help(); },
					get fields() { return settings.rowFields(field.id); },
				},
			})), ...[...this.declarations].map(([, model]) => ({ kind: 'form' as const, transient: true, model }))],
		}];
	}

	constructor(
		private readonly openFormDialog: SettingsSectionContext['openFormDialog'],
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IDialogService private readonly dialogs: IDialogService,
		@ILanguageModelsService private readonly models: ILanguageModelsService,
		@ISecretStorageStatusService private readonly storage: ISecretStorageStatusService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this._register(models.onDidChangeModels(() => {
			if (this.visible) void this.refresh();
		}));
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (visible) void this.refresh();
		else { this.version++; this.tests.clear(); this.drafts.clear(); }
	}

	private async providerDialog(provider?: CustomModelProvider): Promise<void> {
		await this.openFormDialog({
			createModel: () => new ModelProviderForm(this.models, provider),
			saveLabel: localize('models.provider.save', 'Save'),
			cancelLabel: localize('models.provider.cancel', 'Cancel'),
		});
		if (this.visible && !this.isDisposed) {
			if (provider) this.tests.delete('key.' + provider.id);
			await this.refresh();
		}
	}

	private async manageProvider(id: string, action: 'edit' | 'delete'): Promise<void> {
		const target = this.targets.get(id);
		if (!target || !target.connection.startsWith('custom-')) return;
		try {
			const provider = (await this.models.listCustomModelProviders()).find(item => item.id === target.connection);
			if (!this.visible || this.isDisposed) return;
			if (!provider) { await this.refresh(); return; }
			if (action === 'edit') {
				await this.providerDialog(provider);
			} else if ((await this.dialogs.confirm({
				message: localize('models.provider.deleteConfirm', 'Delete provider {0} and its saved API key?', provider.name),
				primaryButton: localize('models.provider.deleteProvider', 'Delete provider'), destructive: true,
			})).confirmed) {
				await this.models.removeCustomModelProvider(provider.id);
				if (this.visible && !this.isDisposed) await this.refresh();
			}
		} catch (error) {
			if (!isCancellationError(error)) this.notifications.error(toErrorMessage(error));
		}
	}

	private rowFields(id: string): readonly ManagementFormField[] {
		const field = this.fields.get(id);
		if (!field || field.kind !== 'secret') return field ? [field] : [];
		const test = this.tests.get(id);
		const enabled = field.enabled && !test?.busy;
		const actions: ManagementFormField[] = [];
		if (this.targets.get(id)?.connection.startsWith('custom-')) {
			for (const action of ['edit', 'delete'] as const) {
				actions.push({
					kind: 'action', id: action, parent: id, commitFields: [id],
					label: action === 'delete' ? localize('sessions.settings.deleteProvider', 'Delete provider {0}', field.label) : localize('sessions.settings.editProvider', 'Edit provider {0}', field.label),
					icon: action === 'delete' ? Lxicon.trash : Lxicon.edit, iconOnly: true, tone: 'quiet', hasPopup: 'dialog',
					enabled, run: () => this.manageProvider(id, action),
				});
			}
		}
		return [field, {
			kind: 'action', id: 'test', parent: id, commitFields: [id],
			label: localize('models.provider.testConnection', 'Test connection'),
			ariaLabel: localize('sessions.settings.testProvider', 'Test connection to {0}', field.label),
			enabled, run: () => this.testConnection(id),
		}, ...actions, { kind: 'status', id: 'result', text: test?.text ?? '', error: test?.error }];
	}

	private async testConnection(id: string): Promise<void> {
		const target = this.targets.get(id);
		if (!target || this.tests.get(id)?.busy) return;
		const test = { busy: true, text: localize('models.provider.testingConnection', 'Testing connection…'), error: false };
		this.tests.set(id, test);
		this.changed.fire();
		try {
			const result = await this.models.testProviderConnection(target);
			test.error = result.type === 'failed';
			test.text = result.type === 'failed' ? localize('models.provider.connectionFailed', 'Connection test failed. {0}', result.message)
				: result.modelIds.length ? localize('models.provider.connectionPassed', 'Connection successful. Model list received.')
					: localize('models.provider.connectionNoModels', 'Connection successful. The endpoint returned no models.');
		} catch {
			test.error = true;
			test.text = localize('sessions.settings.testFailed', 'Could not test the connection. Try again.');
		}
		test.busy = false;
		if (!this.isDisposed && this.tests.get(id) === test) this.changed.fire();
	}

	private targets = new Map<string, { connection: string; provider: string; }>();

	private async refresh(authorize = false): Promise<void> {
		const version = ++this.version;
		const fields: ManagementFormField[] = [];
		let loaded = false;
		const targets = new Map<string, { connection: string; provider: string; }>();
		try {
			const state = await (authorize ? this.storage.authorizeAccess() : this.storage.readState());
			if (this.isDisposed || version !== this.version) return;
			const text = secretStorageStateMessage(state);
			if (text) fields.push({ kind: 'status', id: 'storage', text });
			if (state.status === 'available' || state.storageType === 'in-memory') {
				const [providers, custom] = await Promise.all([this.models.listModelProviders(), this.models.listCustomModelProviders()]);
				if (this.isDisposed || version !== this.version) return;
				for (const [id] of this.declarations) {
					if (!custom.some(provider => provider.id === id)) this.declarations.deleteAndDispose(id);
				}
				for (const provider of custom) {
					const existing = this.declarations.get(provider.id);
					if (existing) existing.updateModelProvider(provider);
					else {
						const card = this.instantiation.createInstance(ProviderSettingsModel, provider, undefined, false);
						this.declarations.set(provider.id, card);
						void card.initialize();
					}
				}
				for (const provider of providers) {
					if (provider.access === 'subscription' || provider.apiKeyPolicy === 'unsupported' || provider.connection === 'openai-compatible') continue;
					const id = 'key.' + provider.connection;
					targets.set(id, { connection: provider.connection, provider: provider.provider });
					if (provider.apiKeyConfigured) this.drafts.delete(id);
					const label = glmProviderLabel(provider.connection) ?? provider.displayName;
					const secret = providerSecretField(this.models, this.notifications, {
						id: provider.connection, name: label, configured: provider.apiKeyConfigured, enabled: true,
					});
					fields.push({
						...secret, id, label,
						afterSave: async () => {
							this.drafts.delete(id);
							try { await secret.afterSave?.(); }
							finally { if (this.visible && !this.isDisposed) await this.refresh(); }
						},
						onEdit: () => { if (this.tests.delete(id)) this.changed.fire(); },
					});
				}
				loaded = true;
			} else if (state.mode === 'encrypted' && (state.status === 'accessDenied' || state.status === 'unavailable')) {
				fields.push({ kind: 'action', id: 'authorize', label: localize('credentials.storage.authorize', 'Authorize system keyring'), enabled: true, run: () => this.refresh(true) });
			}
		} catch (error) {
			if (isCancellationError(error)) return;
			fields.push({ kind: 'status', id: 'error', error: true, text: localize('sessions.settings.apiKeysFailed', 'Could not load API key settings. Reopen this page to try again.') });
		}
		if (this.isDisposed || version !== this.version) return;
		// Retain dirty inputs through a failed read. Disabling them also suppresses saves on blur.
		if (!loaded) {
			for (const field of this.fields.values()) {
				if (field.kind === 'secret') fields.push({ ...field, enabled: false });
			}
		}
		this.loaded = loaded;
		this.targets = targets;
		for (const id of this.tests.keys()) {
			if (!targets.has(id)) this.tests.delete(id);
		}
		this.fields = new Map(fields.map(field => [field.id, field]));
		this.changed.fire();
	}
}

registerSettingsSection({
	id: 'sessions.api-keys', categoryId: 'api-keys', ...sessionForm,
	createModel: (instantiation, { openFormDialog }) => instantiation.createInstance(ApiKeySettings, openFormDialog),
});

registerSettingsSection({
	id: 'sessions.models', categoryId: MODELS_SETTINGS_SECTION, host: 'sessions',
	createModel: (instantiation, context) => instantiation.createInstance(LanguageModelSettings, context),
	accessibleViewProviderId: AccessibleViewProviderId.ChatModelConfiguration,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.ChatModelConfiguration,
});

interface TeamRoleOption {
	readonly name: string;
	readonly description: string;
	readonly role: TeamRole;
}

const teamsTitle = () => localize('sessions.teams.title', 'Teams');
const teamsHelp = () => localize('sessions.agents.help', 'Agent settings\nUse Tab to move through Custom Agents and Teams. Teams manages fixed members, their roles, the lead, tasks and discussion. View role opens the custom definition used by a member. Role changes apply to new runs; existing tasks keep their member and definition snapshots. Escape closes help and returns focus.');

type TeamSettingsRecord = Extract<SettingsCompositionItem, { kind: 'form'; }>['model'];

class TeamsSettings extends Disposable implements SettingsCompositionModel {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly cards = this._register(new DisposableMap<string, TeamSettingsModel>());
	private readonly toolbar: TeamSettingsRecord;
	private visible = false;
	private refreshing = false;
	private working = false;
	private selectedId: string | undefined;
	private details: { id: string; runs: readonly TeamRun[]; messages: readonly TeamMessage[]; } | undefined;
	private loadVersion = 0;
	private error = '';

	constructor(
		private readonly revealSettingsItem: (request: SettingsItemRevealRequest) => void,
		private readonly openTask: (run: TeamRun) => Promise<void>,
		@IAgentSessionService private readonly agents: IAgentSessionService,
		@ITeamsManagementService private readonly teams: ITeamsManagementService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
	) {
		super();
		const settings = this;
		this.toolbar = {
			categoryId: 'agents', itemId: 'agents.teams', groupId: null,
			get title() { return teamsTitle(); },
			description: '', keywords: ['teams', 'members'],
			get help() { return teamsHelp(); },
			get fields(): readonly ManagementFormField[] {
				return [
					{ id: 'new', kind: 'action', label: localize('sessions.teams.new', 'New Team'), enabled: !settings.busy, run: () => settings.perform(() => settings.createTeam()) },
					{ id: 'refresh', kind: 'action', label: localize('sessions.teams.refresh', 'Refresh'), enabled: !settings.busy, run: () => settings.refresh() },
					{ id: 'status', kind: 'status', text: settings.selectedId ? '' : settings.status, error: !!settings.error },
				];
			},
		};
		this._register(teams.teams.onDidChange(() => {
			if (this.visible) this.publish();
		}));
	}

	private get busy(): boolean { return this.refreshing || this.working; }
	get status(): string { return this.error || (this.busy ? localize('sessions.teams.working', 'Working…') : ''); }

	getItems(): readonly SettingsCompositionItem[] {
		const teamItems = this.teams.teams.get().map((team): SettingsCompositionItem => {
			let card = this.cards.get(team.teamId);
			if (!card) {
				card = new TeamSettingsModel(team, this);
				this.cards.set(team.teamId, card);
			}
			return { kind: 'form', model: card, transient: true };
		});
		return [{
			kind: 'group', group: { kind: 'group', id: 'agents.teams.group', hideHeading: true, title: teamsTitle(), description: '' },
			children: [{ kind: 'form', model: this.toolbar }, ...teamItems],
		}];
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (visible) void this.refresh();
		else this.loadVersion++;
	}

	isExpanded(id: string): boolean { return id === this.selectedId; }

	setExpanded(id: string, expanded: boolean): void {
		if (!this.visible || expanded === this.isExpanded(id)) return;
		this.selectedId = expanded ? id : undefined;
		this.details = undefined;
		this.loadVersion++;
		this.publish();
		if (expanded) void this.loadSelected().catch(error => this.report(error));
	}

	private publish(): void {
		if (this.isDisposed) return;
		const teams = new Map(this.teams.teams.get().map(team => [team.teamId, team]));
		for (const [id, card] of this.cards) {
			const team = teams.get(id);
			if (team) card.update(team);
			else this.cards.deleteAndDispose(id);
		}
		this.changed.fire();
	}

	private async refresh(): Promise<void> {
		if (this.refreshing || this.isDisposed) return;
		this.refreshing = true;
		this.error = '';
		this.publish();
		try { await this.teams.refresh(); await this.loadSelected(); }
		catch (error) { this.report(error); }
		finally {
			this.refreshing = false;
			this.publish();
		}
	}

	private async perform(operation: () => Promise<void>): Promise<void> {
		if (this.working || this.isDisposed || !this.visible) return;
		this.working = true;
		this.error = '';
		this.publish();
		try { await operation(); }
		catch (error) { this.report(error); }
		finally {
			this.working = false;
			this.publish();
		}
	}

	private report(error: unknown): void {
		if (this.isDisposed) return;
		this.error = error instanceof Error ? error.message : String(error);
		this.publish();
	}

	private async loadSelected(): Promise<void> {
		const team = this.teams.teams.get().find(team => this.isExpanded(team.teamId));
		if (!team || !this.visible || this.isDisposed) return;
		const version = ++this.loadVersion;
		const id = team.teamId;
		const isCurrent = () => !this.isDisposed && this.visible && version === this.loadVersion && this.isExpanded(id);
		try {
			const [runs, messages] = await Promise.all([this.teams.listRuns(id), this.teams.listMessages(id, team.coordinatorId)]);
			if (!isCurrent()) return;
			this.details = { id, runs, messages };
			this.publish();
		} catch (error) {
			if (isCurrent()) throw error;
		}
	}

	fields(team: Team): readonly ManagementFormField[] {
		const isActive = team.status === 'active';
		const details = this.details?.id === team.teamId ? this.details : undefined;
		const action = (id: string, label: string, operation: () => Promise<void>, hidden = false): ManagementFormField =>
			({ id, kind: 'action', parent: 'team-actions', label, enabled: !this.busy, hidden, run: () => this.perform(operation) });
		return [
			{ id: 'state', kind: 'status', text: isActive ? localize('sessions.teams.active', 'Active') : localize('sessions.teams.archived', 'Archived') },
			{ id: 'team-actions', kind: 'group' },
			action('start', localize('sessions.teams.start', 'Start task'), () => this.startTask(team), !isActive),
			action('edit', localize('sessions.teams.edit', 'Edit Team'), async () => {
				const name = await this.input(localize('sessions.teams.name', 'Team name'), team.name);
				if (!name) return;
				const description = await this.quickInput.input({ title: localize('sessions.teams.description', 'Team description'), placeHolder: team.description });
				if (description === undefined || this.isDisposed) return;
				await this.teams.updateDetails(team, name, description);
				await this.loadSelected();
			}, !isActive),
			action('add', localize('sessions.teams.add', 'Add member'), () => this.addMember(team), !isActive),
			action('archive', localize('sessions.teams.archive', 'Archive'), async () => {
				await this.teams.archive(team); await this.loadSelected();
			}, !isActive),
			action('restore', localize('sessions.teams.restore', 'Restore'), async () => {
				await this.teams.restore(team); await this.loadSelected();
			}, isActive),
			{
				id: 'members', kind: 'list', label: localize('sessions.teams.members', 'Members'), actionsEnabled: !this.busy, showTitle: true,
				rows: team.members.map(member => this.member(team, member, isActive)),
			},
			{
				id: 'tasks', kind: 'list', label: localize('sessions.teams.tasks', 'Tasks'), actionsEnabled: !this.busy, showTitle: true,
				rows: (details?.runs ?? []).map(run => ({
					id: run.runId, label: run.objective,
					actions: [{ label: localize('sessions.teams.openTask', 'Open task'), ariaLabel: run.objective, run: () => this.perform(() => this.openTask(run)) }],
				})),
			},
			{
				id: 'discussion', kind: 'report', label: localize('sessions.teams.discussion', 'Discussion'),
				blocks: [{ kind: 'heading', text: localize('sessions.teams.discussion', 'Discussion') },
				...(details?.messages ?? []).map(message => ({ kind: 'paragraph' as const, text: this.messageText(team, message) }))],
			},
			{ id: 'post', kind: 'action', presentation: 'inline', label: localize('sessions.teams.post', 'Post message'), enabled: !this.busy, run: () => this.perform(() => this.postMessage(team)) },
			{ id: 'operation-status', kind: 'status', text: this.status, error: !!this.error },
		];
	}

	private member(team: Team, member: Team['members'][number], active: boolean): ManagementFormListRow {
		const lead = member.agentId === team.coordinatorId;
		const role = member.role.type === 'exact' ? member.role.name : localize('sessions.teams.defaultRole', 'Default Agent');
		const action = (label: string, operation: () => Promise<void>) => ({
			label, ariaLabel: label, run: () => this.perform(operation),
		});
		const actions: ManagementFormListRow['actions'][number][] = [];
		if (member.role.type === 'exact' && member.role.source.type === 'directory') {
			const { name, source } = member.role;
			const itemId = agentRoleSettingsItemId(source.id, name);
			actions.push(action(localize('sessions.teams.viewRole', 'View role'), async () => {
				this.revealSettingsItem({
					sectionId: AgentDefinitionsSettingsId, itemId,
					unavailableMessage: localize({ bundle: 'ash.settings', key: 'roles.unavailable' }, 'The role is no longer available: {0}', name),
				});
			}));
		}
		if (active) {
			actions.push(
				action(localize('sessions.teams.editMember', 'Edit member'), async () => {
					const name = await this.input(localize('sessions.teams.memberName', 'Member name'), member.name);
					if (!name) return;
					const responsibility = await this.input(localize('sessions.teams.memberResponsibility', 'Member responsibility'), member.responsibility);
					if (!responsibility || this.isDisposed) return;
					await this.teams.updateMember(team, { ...member, name, responsibility });
					await this.loadSelected();
				}),
				action(localize('sessions.teams.changeRole', 'Change role'), async () => {
					const nextRole = await this.pickRole();
					if (nextRole && !this.isDisposed) { await this.teams.updateMember(team, { ...member, role: nextRole }); await this.loadSelected(); }
				}),
			);
			if (!lead) actions.push(
				action(localize('sessions.teams.makeLead', 'Make lead'), async () => {
					await this.teams.setCoordinator(team, member.agentId); await this.loadSelected();
				}),
				action(localize('sessions.teams.remove', 'Remove'), async () => {
					await this.teams.removeMember(team, member.agentId); await this.loadSelected();
				}),
			);
		}
		return {
			id: member.agentId,
			label: [member.name, member.responsibility, lead ? localize('sessions.teams.lead', 'Lead') : ''].filter(Boolean).join(' · '),
			description: role, actions,
		};
	}

	private messageText(team: Team, message: TeamMessage): string {
		return `${team.members.find(member => member.agentId === message.senderId)?.name ?? message.senderId}: ${message.text}`;
	}

	accessibleContent(team: Team): string {
		const details = this.details?.id === team.teamId ? this.details : undefined;
		return [
			team.name, team.description, this.error,
			localize('sessions.teams.members', 'Members'),
			...team.members.map(member => {
				const role = member.role.type === 'exact' ? member.role.name : localize('sessions.teams.defaultRole', 'Default Agent');
				const lead = member.agentId === team.coordinatorId ? localize('sessions.teams.lead', 'Lead') : '';
				return [`${member.name}: ${member.responsibility}`, role, lead].filter(Boolean).join(' · ');
			}),
			localize('sessions.teams.tasks', 'Tasks'), ...(details?.runs ?? []).map(run => run.objective),
			localize('sessions.teams.discussion', 'Discussion'), ...(details?.messages ?? []).map(message => this.messageText(team, message)),
		].filter(Boolean).join('\n');
	}

	private async listRoles(): Promise<readonly TeamRoleOption[]> {
		return (await this.agents.listAgents()).agents.map(({ name, description, source }) => ({
			name, description, role: { type: 'exact', name, source },
		}));
	}

	private async createTeam(): Promise<void> {
		const name = await this.input(localize('sessions.teams.name', 'Team name'));
		if (!name) return;
		const description = await this.quickInput.input({ title: localize('sessions.teams.description', 'Team description') });
		if (description === undefined) return;
		const coordinatorName = await this.input(localize('sessions.teams.coordinatorName', 'Lead name'));
		if (!coordinatorName) return;
		const responsibility = await this.input(localize('sessions.teams.coordinatorResponsibility', 'Lead responsibility'));
		if (!responsibility) return;
		const role = await this.pickRole();
		if (!role || this.isDisposed) return;
		const team = await this.teams.create(name, description, coordinatorName, responsibility, role);
		this.selectedId = team.teamId;
		this.details = undefined;
		await this.loadSelected();
	}

	private async addMember(team: Team): Promise<void> {
		const name = await this.input(localize('sessions.teams.memberName', 'Member name'));
		if (!name) return;
		const responsibility = await this.input(localize('sessions.teams.memberResponsibility', 'Member responsibility'));
		if (!responsibility) return;
		const role = await this.pickRole();
		if (!role || this.isDisposed) return;
		await this.teams.addMember(team, name, responsibility, role);
		await this.loadSelected();
	}

	private async startTask(team: Team): Promise<void> {
		const objective = await this.input(localize('sessions.teams.objective', 'Team task'));
		if (!objective || this.isDisposed) return;
		const run = await this.teams.startRun(team, objective);
		await this.loadSelected();
		await this.openTask(run);
	}

	private async postMessage(team: Team): Promise<void> {
		const text = await this.input(localize('sessions.teams.message', 'Team message'));
		if (!text || this.isDisposed) return;
		await this.teams.postMessage(team.teamId, null, team.coordinatorId, null, text);
		await this.loadSelected();
	}

	private input(title: string, current?: string): Promise<string | undefined> {
		return this.quickInput.input({ title, placeHolder: current, validateInput: async value => value.trim() ? null : localize('sessions.teams.required', 'Enter a value') });
	}

	private async pickRole(): Promise<TeamRole | undefined> {
		const options = [{ name: localize('sessions.teams.defaultRole', 'Default Agent'), description: '', role: { type: 'default' } as TeamRole }, ...await this.listRoles()];
		interface RoleItem extends IQuickPickItem { readonly role: TeamRole; }
		const picker = this.quickInput.createQuickPick<RoleItem>();
		picker.placeholder = localize('sessions.teams.chooseRole', 'Choose Agent role');
		picker.ariaLabel = picker.placeholder;
		picker.items = options.map(option => ({ label: option.name, description: option.description, role: option.role }));
		return new Promise(resolve => {
			let settled = false;
			const finish = (role: TeamRole | undefined): void => { if (settled) return; settled = true; resolve(role); picker.hide(); };
			const accepted = picker.onDidAccept(() => {
				const item = picker.selectedItems[0];
				if (!item) return;
				return finish(item.role);
			});
			const hidden = picker.onDidHide(() => { finish(undefined); accepted.dispose(); hidden.dispose(); picker.dispose(); });
			picker.show();
		});
	}

}

class TeamSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'agents';
	readonly groupId = null;
	readonly itemId: string;
	readonly showDescription = true;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;

	constructor(private team: Team, private readonly settings: TeamsSettings) {
		super();
		this.itemId = `agents.teams.${encodeURIComponent(team.teamId)}`;
	}

	get title(): string { return this.team.name; }
	get description(): string { return this.team.description; }
	get help(): string { return teamsHelp(); }
	get accessibleContent(): string { return this.settings.accessibleContent(this.team); }
	get keywords(): readonly string[] { return ['teams', ...this.team.members.map(member => member.name)]; }
	get disclosure(): NonNullable<ManagementFormModel['disclosure']> {
		const { teamId, name, members } = this.team;
		return {
			label: `${name} · ${members.length}`, expanded: this.settings.isExpanded(teamId),
			setExpanded: expanded => this.settings.setExpanded(teamId, expanded),
		};
	}
	get fields(): readonly ManagementFormField[] { return this.settings.fields(this.team); }

	update(team: Team): void {
		this.team = team;
		this.changed.fire();
	}
}

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.SessionsAgents,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('sessions.agents.verbosityInvalid', 'Agents accessibility verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('sessions.agents.verbosityTitle', 'Agents accessibility help'); },
		get description() { return localize('sessions.agents.verbosityDescription', 'Announce how to open accessibility help for Agent roles and teams.'); },
	},
});

export const teamsSettingsSection: SettingsSectionContribution = {
	id: 'agents.teams', categoryId: 'agents', host: 'sessions', order: 100,
	accessibleViewProviderId: AccessibleViewProviderId.SessionsAgents,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsAgents,
	createModel: (instantiation, { requestItemReveal, runAfterClose }) => instantiation.createInstance(TeamsSettings, requestItemReveal ?? (() => { }), async (run: TeamRun) => {
		if (!runAfterClose) return;
		const sessions = instantiation.invokeFunction(accessor => accessor.get(ISessionsService));
		await runAfterClose(async () => { await sessions.openThread(run.sessionId, run.coordinatorThreadId, { reveal: 'code' }); }, false);
	}),
};
registerSettingsSection(teamsSettingsSection);
