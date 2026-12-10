import { projectMaterialFilesLocation } from '../../../../platform/projects/common/projectMaterialFiles.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { BrowserDownloadDirectorySetting, BrowserDownloadAskSetting } from '../../../../platform/browserView/common/browserDownloads.js';
import { BrowserOpenLinksSettingId, BrowserOpenLocalhostLinksSettingId } from '../../../../platform/browserView/common/browserView.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ExecutionSettingsModel } from './executionSettingsModel.js';
import { LspSettingsModel } from './lspSettingsModel.js';
import { GitInstructionsSettings } from './gitInstructionsSettings.js';
import { gitHubPullRequestDraft, gitHubPullRequestMergeMethod } from '../../../../workbench/services/github/common/githubConfiguration.js';
import { GitHubSettingsModel } from '../../../../workbench/contrib/github/browser/githubSettingsModel.js';
import { TraceSettingsModel } from '../../../../workbench/contrib/trace/browser/traceSettingsModel.js';
import { createContributedManagementSections, ManagementFormRenderer } from '../../../../workbench/contrib/preferences/browser/managementFormRenderer.js';
import { MEMORY_SETTINGS_CATEGORY, memorySettingsTitle } from '../../../../workbench/contrib/memories/browser/memorySettings.js';
import { MemorySettingsRenderer } from '../../../../workbench/contrib/preferences/browser/memorySettingsRenderer.js';
import { CodeConversationDefaultsEntry } from './codeConversationDefaultsEntry.js';
import { ChatConfiguration, ChatEditorConfiguration, ChatInputConfiguration, MANAGE_CHAT_COMMAND_ID } from '../../../../workbench/contrib/chat/common/constants.js';
import { PROMPT_TIMELINE_DISPLAY_SETTING } from '../../../../workbench/contrib/chat/common/promptTimeline.js';
import './media/sessionsPreferences.css';
import '../../../../workbench/services/extensions/browser/resourceEditorAccessibility.js';
import '../../../../workbench/contrib/preferences/browser/media/settingsCard.css';
import { addDisposableListener, h, type IDimension } from '../../../../base/browser/dom.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { BrowserContextMenuService } from '../../../../platform/contextview/browser/contextMenuService.js';
import { ContextView, type ContextViewOptions, type ContextViewHideReason } from '../../../../base/browser/ui/contextview/contextview.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { isNative } from '../../../../base/common/platform.js';
import { autorun } from '../../../../base/common/observable.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILanguagePackService } from '../../../../platform/languagePacks/common/languagePacks.js';
import { ILocaleService, LocalizationConfiguration } from '../../../../workbench/services/localization/common/locale.js';
import { ILocalizationService } from '../../../../workbench/services/localization/common/localizationService.js';
import { displayLanguageSetting } from '../../../../workbench/contrib/preferences/browser/displayLanguageSetting.js';
import { STARTUP_WINDOW_SETTING } from '../../../../platform/window/common/window.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING } from '../../../../workbench/contrib/comments/common/commentsConfiguration.js';
import { TerminalSettingId } from '../../../../platform/terminal/common/terminal.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ICustomViewService } from '../../../services/customView/browser/customViewService.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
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
import { SettingsRenderer, type SettingsPageRenderer } from '../../../../workbench/contrib/preferences/browser/settingsRenderers.js';
import type { ManagementFormField } from '../../../../workbench/services/management/common/managementForms.js';
import { DictationSettingsRenderer } from '../../../../workbench/contrib/preferences/browser/dictationSettingsRenderer.js';
import { groupSettingsRows, SettingsLayout, settingsLayoutItem } from '../../../../workbench/contrib/preferences/browser/settingsLayout.js';
import { SettingsTreeModel, type SettingsSectionReference, type SettingsTreeNode } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { SettingsSearchQuery } from '../../../../workbench/contrib/preferences/browser/settingsSearch.js';
import type { SettingWidgetOptions } from '../../../../workbench/contrib/preferences/browser/settingsWidgets.js';
import { IPreferencesService, validateSettingsEditorOptions, type IOpenSettingsOptions, type ISetting, type ISelectSetting, type ISettingsGroup } from '../../../../workbench/services/preferences/common/preferences.js';
import { SESSIONS_DIFF_VIEW_MODE, SESSIONS_DIFF_WORD_WRAP, SESSIONS_EDITOR_WORD_WRAP } from '../../../services/configuration/common/editorConfiguration.js';
import { SESSIONS_GENERAL_SETTINGS_TAG, SessionsConfiguration, sessionsCodeReviewDelivery } from '../../../common/configuration.js';
import { SESSIONS_LAYOUT_SCOPE_SETTING } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetConfiguration.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { BROWSER_FOLLOWS_SESSION_SETTING } from '../../browserView/common/sessionBrowserConfiguration.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { AccountSettings } from './accountSettings.js';
import { AgentsSettingsWidget } from './agentsSettingsWidget.js';
import { archivedChatsSettingsTitle } from './archivedChatsSettingsModel.js';
import { storageSettingsTitle } from './deviceStorageSettingsModel.js';
import { HooksSettingsWidget } from './hooksSettingsWidget.js';
import { ISessionsService } from '../../../services/sessions/browser/sessionsService.js';
import type { TeamRun } from '../../../../workbench/services/teams/common/team.js';
import { ArtifactCanvasConfiguration } from '../../artifact/common/config/artifactCanvasEditorConfiguration.js';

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
	readonly icon: Icon;
	readonly settings: readonly ISetting[];
	readonly settingGroups?: readonly ISettingsGroup[];
	readonly content?: SettingsPageRenderer<ISetting | SettingsSectionReference>;
}

interface SettingsSection {
	readonly title: string;
	readonly categories: readonly SettingsCategory[];
}

const desktopAppSettingsTitle = () => localize('sessions.settings.desktopApp', 'Desktop App');

const settingsViewId = 'settings';
const managementViewId = 'management';
const managementResource = URI.from({ scheme: 'ash-sessions-management', path: '/page' });
const managementEditorId = 'sessions.editor.management';
const managementTitle = () => localize({ bundle: 'ash.settings', key: 'management.title' }, 'Management');
const settingsNavigationContainer = 'sessions.settings.navigation';
const settingsEditorId = 'sessions.editor.settings';
const settingsResource = URI.from({ scheme: 'ash-sessions-settings', path: '/page' });
const settingsVisibleContext = 'sessionsSettingsVisible';
const settingsTitle = () => localize('sessions.settings.title', 'Settings');
const settingsCategories = () => localize('sessions.settings.categories', 'Settings categories');
const languageModelsTitle = () => localize('sessions.settings.languageModels', 'Language Models');
export const ISessionsPreferences = createServiceIdentifier<SessionsPreferences>('sessionsPreferences');

interface SettingsPage extends IDisposable {
	readonly element: HTMLElement;
	readonly navigation: HTMLElement;
	readonly inlineNavigation: HTMLElement;
	readonly hooksHeader: HTMLElement;
	setMounted(mounted: boolean): void;
	focus(): void;
	focusSearch(): void;
	navigate(categoryId: string): void;
	applyQuery(query: string, focus: boolean): void;
	canClose(): boolean | Promise<boolean>;
	hasUnsavedChanges(): boolean;
	hidePopups(): void;
}

class SessionsSettingsEditor extends EditorPane {
	public readonly id: string;
	public readonly showEditorTab = false;
	public readonly editorTitlePresentation = 'toolbar';
	private readonly mount = this._register(new MutableDisposable());
	private toolbar!: HTMLElement;

	constructor(
		private readonly management: boolean,
		@ISessionsPreferences private readonly preferences: SessionsPreferences,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) {
		super(management ? managementEditorId : settingsEditorId, theme, storage);
		this.id = management ? managementEditorId : settingsEditorId;
	}

	override create(parent: HTMLElement): void {
		super.create(parent);
		this.toolbar = h(parent.ownerDocument, 'div', { className: 'ash-editor-pane-toolbar ash-sessions-settings-toolbar' });
		this.createEditorToolbar(this.toolbar, parent);
	}

	async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		if (signal.aborted) return;
		this.mount.clear();
		this.mount.value = this.preferences.mountEditor(this.getContainer()!, this.toolbar, this.management);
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
	id: settingsNavigationContainer, title: settingsCategories(), location: ViewContainerLocation.Sidebar, order: 9, hideIfEmpty: true,
});
SessionsViewRegistry.registerViews(settingsNavigationContainer, [{
	id: settingsNavigationContainer + '.view', title: settingsCategories(),
	ctorDescriptor: new SyncDescriptor(SessionsSettingsNavigationView), canToggleVisibility: false,
	when: ContextKeyExpr.has(settingsVisibleContext),
}]);
registerEditorPane({
	id: settingsEditorId, name: settingsTitle(),
	canOpen: input => input.resource.toString() === settingsResource.toString() ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(SessionsSettingsEditor, false),
});

registerEditorPane({
	id: managementEditorId, name: managementTitle(),
	canOpen: input => input.resource.toString() === managementResource.toString() ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(SessionsSettingsEditor, true),
});

CommandsRegistry.register('sessions.action.openManagement', (accessor, section) => {
	if (typeof section !== 'string') throw new TypeError('Management section must be a string');
	return accessor.get(ISessionsPreferences).openManagement(section);
});

const sessionManagementActions = [
	['account', () => localize('sessions.settings.account', 'Account')],
	['archived-chats', archivedChatsSettingsTitle],
	['dictation', () => localize('sessions.settings.voice', 'Voice')],
	['agents', () => localize('sessions.settings.agents', 'Agents')],
	[MEMORY_SETTINGS_CATEGORY, memorySettingsTitle],
	['execution-trace', () => localize('sessions.settings.executionTrace', 'Execution trace')],
	['github', () => localize('sessions.settings.codexCloudReview', 'Codex PR cloud review')],
	['hooks', () => localize('sessions.settings.hooks', 'Hooks')],
	['code-review', () => localize('sessions.settings.codeReview', 'Code Review')],
	['git', () => 'Git'],
	['code-intelligence', () => localize('sessions.settings.codeIntelligence', 'Code Intelligence')],
	['environment', () => localize('sessions.settings.environment', 'Environment')],
	...isNative ? [
		['desktop-app', desktopAppSettingsTitle],
		['storage', storageSettingsTitle],
		['worktrees', () => localize('sessions.settings.worktrees', 'Worktrees')],
		['browser', () => localize('sessions.settings.browser', 'Browser')],
	] as const : [],
] as const;

for (const [section, title] of sessionManagementActions) {
	registerAction2(class OpenSessionManagement extends Action2 {
		constructor() { super({ id: 'sessions.manage.' + section, title: title(), f1: true }); }
		override run(accessor: ServicesAccessor): Promise<void> {
			return accessor.get(ISessionsPreferences).openManagement(section);
		}
	});
}

/** Routes Agent Window preferences and owns the settings page's contents. */
export class SessionsPreferences extends Disposable {
	private readonly page = this._register(new MutableDisposable<SettingsPage>());
	private readonly gitInstructions = this._register(new MutableDisposable<GitInstructionsSettings>());
	private navigationHost: HTMLElement | undefined;

	private get visible(): boolean {
		const id = this.customViews.activeCustomView.get()?.id;
		return id === settingsViewId || id === managementViewId;
	}

	constructor(
		private readonly container: HTMLElement,
		private readonly showEditor: () => void | Promise<void>,
		private readonly whenPresentationReady: () => Promise<void>,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IAccessibleViewService private readonly accessibleView: IAccessibleViewService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILocaleService private readonly localeService: ILocaleService,
		@ILanguagePackService private readonly languagePackService: ILanguagePackService,
		@ILocalizationService private readonly localizationService: ILocalizationService,
		@ICustomViewService private readonly customViews: ICustomViewService,
		@ISessionsService private readonly sessions: ISessionsService,
		@ILayoutService private readonly layout: IAgentWorkbenchLayoutService,
	) {
		super();
		for (const [id, resource, label] of [[settingsViewId, settingsResource, settingsTitle()], [managementViewId, managementResource, managementTitle()]] as const) {
			this._register(this.customViews.registerCustomView({
				id, editorInput: { resource, label, showBreadcrumbs: false, readOnly: true, capabilities: EditorInputCapabilities.CannotClose },
				sidebarContainerId: settingsNavigationContainer,
				hideActivityBarRail: true,
				hideWindowModeControl: true,
				preserveCoveredWorkspace: true,
				confirmLeave: () => this.page.value?.canClose() ?? true,
			}, { restore: false }));
		}

		const settingsVisible = contextKeys.createKey<boolean>(settingsVisibleContext, false);
		this._register(autorun(reader => {
			const id = this.customViews.activeCustomView.read(reader)?.id;
			settingsVisible.set(id === settingsViewId || id === managementViewId);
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
				if (this.customViews.activeCustomView.get()?.id === managementViewId) {
					return new AccessibleContentProvider(
						AccessibleViewProviderId.SessionsSettings, { type: AccessibleViewType.Help },
						() => localize({ bundle: 'ash.settings', key: 'management.help' }, 'Search or browse management categories. Use Tab to reach controls and actions. Use Return to App or Escape to go back to your workspace.') + ' '
							+ localize('sessions.settings.settingsNavigationHelp', 'Choose {0} in the sidebar to return to configuration.', settingsTitle()),
						() => focused.focus(), AccessibilityVerbositySettingId.SessionsSettings,
					);
				}
				return new AccessibleContentProvider(
					AccessibleViewProviderId.SessionsSettings,
					{ type: AccessibleViewType.Help },
					() => localize('sessions.settings.help', 'Search or browse categories to find configuration. Use Tab to move through controls. In a setting, Shift+F10 opens its action menu. Use Return to App or Escape to return to your workspace.') + ' ' + localize({ bundle: 'ash.settings', key: 'search.modifiedHelp' }, 'Type @modified or choose Modified in Filter Settings to show settings saved in local user settings, including explicit default values. Combine it with text or @id: filters. Language-only overrides and service status are excluded. Reset removes a saved override; failed saves keep the previous results. Clear Filters keeps your search text.') + ' ' + localize({ bundle: 'ash.settings', key: 'search.maturityHelp' }, 'Settings can be marked Experimental or Preview; these labels describe maturity and do not change enablement. Use @tag:experimental or @tag:preview to filter them, or @stable to exclude both. Combine these filters with text, @id: and @modified.') + ' ' + localize({ bundle: 'ash.settings', key: 'search.openQueryHelp' }, 'Search accepts setting IDs or words. Opening Settings with a query focuses the search field and updates the existing page. An empty query clears the filter. Press Escape in a non-empty search field to clear it.') + ' ' + localize({ bundle: 'ash.settings', key: 'search.languageHelp' }, 'Language queries such as @lang:plaintext open language-specific settings in the shared Workbench editor. Workspace and folder settings use that editor too.') + ' ' + localize({ bundle: 'ash.settings', key: 'number.automaticHelp' }, 'Enter a number, or clear the field to use Automatic.') + ' ' + localize({ bundle: 'ash.settings', key: 'number.modeHelp' }, 'Enter a number directly, or use the value mode list for other choices.') + ' ' + localize({ bundle: 'ash.settings', key: 'editor.switchHelp' }, 'Switch between Settings UI and JSON without changing the default settings editor. Unsaved JSON edits remain in the editor.') + ' ' + localize('sessions.settings.chatGPTBackendHelp', 'In the desktop General category, Default ChatGPT entry selects which entry opens when you start a new chat.') + (isNative ? ' ' + localize('sessions.settings.desktopAppHelp', 'In Desktop App, Open on startup chooses the initial window. Project files sets the local folder for saved project files.') : '') + ' ' + localize('sessions.settings.layoutScopeHelp', 'Appearance has Layout scope. Session keeps documents per session. Chat with shared visibility keeps documents per chat and shares Editor and Details visibility. Chat keeps documents and visibility per chat.') + '\n\n'
						+ localize('sessions.settings.managementNavigationHelp', 'Choose {0} in the sidebar to find Hooks, Git instructions, archived chats and other management tools. Choose {1} to open the model catalog and connections.', managementTitle(), languageModelsTitle()) + '\n\n'
						+ localize('sessions.backgroundColor.help', 'In Appearance, Background color switches the light conversation and editor area between Warm and Cool. Cool uses pure white.'),
					() => focused.focus(),
					AccessibilityVerbositySettingId.SessionsSettings,
				);
			},
		}));
	}

	public async open(options: IOpenSettingsOptions = {}): Promise<void> {
		const validated = validateSettingsEditorOptions(options);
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
		const categoryId = validated.section === 'chat-appearance' ? 'appearance' : validated.section;
		const query = validated.query ?? (validated.revealSetting ? `@id:${validated.revealSetting.key}` : undefined);
		const focusSearch = !validated.preserveFocus && (validated.focusSearch ?? query !== undefined);
		if (this.customViews.activeCustomView.get()?.id !== settingsViewId) {
			if (this.visible && !await this.close()) return;
			this.customViews.showCustomView(settingsViewId);
		}
		await this.whenPresentationReady();
		const page = this.page.value;
		if (this.customViews.activeCustomView.get()?.id !== settingsViewId || !page) return;
		if (categoryId) page.navigate(categoryId);
		if (query !== undefined) page.applyQuery(query, focusSearch);
		else if (focusSearch) page.focusSearch();
		if (!validated.preserveFocus && !focusSearch && validated.focusSearch !== false) page.focus();
	}

	public async openManagement(section: string): Promise<void> {
		if (this.customViews.activeCustomView.get()?.id !== managementViewId) {
			if (this.visible && !await this.close()) return;
			this.customViews.showCustomView(managementViewId);
		}
		await this.whenPresentationReady();
		if (this.customViews.activeCustomView.get()?.id !== managementViewId) return;
		this.page.value?.navigate(section);
		this.page.value?.focus();
	}

	mountEditor(container: HTMLElement, toolbar: HTMLElement, management: boolean): IDisposable {
		const retained = this.page.value;
		const page = retained ?? this.createPage(container.ownerDocument, management);
		this.page.value = page;
		toolbar.append(page.hooksHeader);
		container.append(page.element);
		page.setMounted(true);
		this.updateNavigationHost();
		return toDisposable(() => {
			if (page.element.parentElement !== container || page.hooksHeader.parentElement !== toolbar) return;
			page.hidePopups();
			page.element.remove();
			page.navigation.remove();
			page.hooksHeader.remove();
			// Navigation may leave a memory edit in progress. Keep the owning form until it is saved or discarded.
			if (this.page.value !== page) return;
			if (page.hasUnsavedChanges()) page.setMounted(false);
			else this.page.clear();
		});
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

	private createPage(ownerDocument: Document, managed: boolean): SettingsPage {
		const content = h(ownerDocument, 'section', { attributes: { 'aria-label': managed ? managementTitle() : settingsTitle(), tabindex: '-1' } });
		content.className = 'ash-sessions-settings';
		const hooksHeader = h(ownerDocument, 'div', { className: 'ash-sessions-settings-hooks-header' });
		const inlineNavigation = h(ownerDocument, 'div', { className: 'ash-sessions-settings-inline-navigation' });
		const resources = new DisposableStore();
		const sidebar = h(ownerDocument, 'aside');
		sidebar.className = 'ash-sessions-settings-sidebar';
		const search = h(ownerDocument, 'div');
		search.className = 'ash-sessions-settings-search';
		search.setAttribute('role', 'search');
		const navigation = h(ownerDocument, 'nav');
		navigation.className = 'ash-sessions-settings-navigation';
		navigation.setAttribute('aria-label', managed ? managementTitle() : settingsCategories());
		const navigationContent = h(ownerDocument, 'div');
		navigationContent.className = 'ash-sessions-settings-navigation-content';
		const back = resources.add(new Button(sidebar, {
			...defaultButtonStyles,
			label: localize('sessions.settings.returnToApp', 'Return to App'),
			icon: Lxicon.arrowLeft,
			presentation: 'quiet',
			onClick: () => { void this.close(); },
		}));
		back.element.classList.add('ash-sessions-settings-back', 'ash-sessions-settings-navigation-item');
		sidebar.append(search, navigation);
		const page = h(ownerDocument, 'section');
		page.id = 'ash-sessions-settings-content';
		page.className = 'ash-sessions-settings-page';
		const pageContent = h(ownerDocument, 'div');
		pageContent.className = 'ash-sessions-settings-page-content';
		const heading = h(ownerDocument, 'h1', { attributes: { tabindex: '-1' } });
		heading.className = 'ash-sessions-settings-page-title';
		heading.id = 'ash-sessions-settings-page-title';
		page.setAttribute('aria-labelledby', heading.id);
		const list = h(ownerDocument, 'div');
		list.className = 'ash-sessions-settings-list';
		const empty = h(ownerDocument, 'p');
		empty.className = 'ash-sessions-settings-empty';
		empty.setAttribute('role', 'status');
		empty.textContent = managed
			? localize({ bundle: 'ash.settings', key: 'management.noResults' }, 'No matching management items.')
			: localize('sessions.settings.noResults', 'No settings found.');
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
		const pageScrollable = resources.add(new ScrollableElement(page, {
			direction: 'vertical',
			vertical: 'auto',
			tabIndex: -1,
			wheel: { consume: 'when-scrolling' },
		}));
		pageScrollable.element.classList.add('ash-sessions-settings-page-scrollable');
		pageScrollable.append(pageContent);
		const searchInput = resources.add(new InputBox(search, {
			inputBoxStyles: defaultInputBoxStyles,
			type: 'search',
			leadingIcon: Lxicon.search,
			presentation: 'search',
			placeholder: localize('sessions.settings.searchPlaceholder', 'Search'),
			ariaLabel: managed ? localize({ bundle: 'ash.settings', key: 'management.search' }, 'Search management') : localize('sessions.settings.search', 'Search settings'),
			ariaControls: page.id,
		}));
		let memoryContent: MemorySettingsRenderer | undefined;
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
		const handoff = async (operation: () => Promise<void>, showEditor = true): Promise<void> => {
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
		const runCommand = (id: string) => this.instantiationService.invokeFunction(accessor => accessor.get(ICommandService).executeCommand<void>(id));
		const managementContent = (id: string, title: string, description: string, fields: readonly ManagementFormField[], help = description): SettingsPageRenderer =>
			resources.add(contentServices.createInstance(ManagementFormRenderer, list, {
				categoryId: id, title, description, help, fields, hideInnerTitle: true,
			}, AccessibleViewProviderId.SessionsSettings, AccessibilityVerbositySettingId.SessionsSettings));
		const settingOptions: SettingWidgetOptions = {
			actionsOnContextMenuOnly: true,
			onOpenSettings: key => openUserSettings(key),
			onStatus: (message, isError) => {
				status.textContent = message;
				status.classList.toggle('is-error', isError);
				status.setAttribute('role', isError ? 'alert' : 'status');
				status.hidden = !message;
			},
		};
		const renderer = resources.add(contentServices.createInstance(SettingsRenderer, list, settingOptions));
		const management = new Map<string, SettingsPageRenderer>();
		let contributed: readonly SettingsPageRenderer[] = [];
		let dictationContent: SettingsPageRenderer | undefined;
		let githubContent: SettingsPageRenderer | undefined;
		let traceContent: SettingsPageRenderer | undefined;
		let executionContent: SettingsPageRenderer | undefined;
		let codeDefaults: SettingsPageRenderer | undefined;
		let hooks: HooksSettingsWidget | undefined;
		if (managed) {
			dictationContent = resources.add(contentServices.createInstance(DictationSettingsRenderer, list, { showGroupHeader: false }));
			const githubSettings = resources.add(contentServices.createInstance(GitHubSettingsModel, closeSettings));
			githubContent = resources.add(contentServices.createInstance(ManagementFormRenderer, list, githubSettings, AccessibleViewProviderId.GitHubSettings, AccessibilityVerbositySettingId.GitHubSettings));
			const traceSettings = resources.add(contentServices.createInstance(TraceSettingsModel));
			traceContent = resources.add(contentServices.createInstance(ManagementFormRenderer, { container: list, hideInnerTitle: true }, traceSettings, AccessibleViewProviderId.TraceSettings, AccessibilityVerbositySettingId.TraceSettings));
			const executionSettings = resources.add(contentServices.createInstance(ExecutionSettingsModel));
			executionContent = resources.add(contentServices.createInstance(ManagementFormRenderer, list, executionSettings, AccessibleViewProviderId.ExecutionSettings, AccessibilityVerbositySettingId.ExecutionSettings));
			// Failed drafts belong to the window so users can reopen Settings to correct them.
			const gitInstructions = this.gitInstructions.value ??= this.instantiationService.createInstance(GitInstructionsSettings);
			management.set('git', resources.add(contentServices.createInstance(ManagementFormRenderer, list,
				gitInstructions,
				AccessibleViewProviderId.SessionsSettings, AccessibilityVerbositySettingId.SessionsSettings)));
			if (isNative) {
				const title = localize('sessions.settings.connections', 'Connections');
				const description = localize('sessions.settings.connections.description', 'Manage the remote hosts available to Code.');
				management.set('connections', managementContent('connections', title, '', [{
					id: 'manage', kind: 'action', presentation: 'setting', label: title, description, enabled: true,
					actionLabel: localize('sessions.settings.manage', 'Manage'),
					run: () => handoff(async () => { await runCommand('sessions.action.manageAgentHosts'); }, false),
				}]));
			}
			management.set('code-intelligence', resources.add(contentServices.createInstance(ManagementFormRenderer,
				{ container: list, rowPresentation: 'general' }, resources.add(contentServices.createInstance(LspSettingsModel)),
				AccessibleViewProviderId.LanguageServers, AccessibilityVerbositySettingId.LanguageServers)));
			contributed = createContributedManagementSections(contentServices, resources, list, 'sessions', section => {
				const categoryId = section.id === 'chat.codeReview' ? 'code-review'
					: section.categoryId === 'editor-suggestions' ? 'code-intelligence' : section.categoryId;
				return {
					categoryId,
					rowPresentation: categoryId === 'agents' || categoryId === 'code-intelligence' || categoryId === 'worktrees' || categoryId === 'archived-chats' ? 'general' : undefined,
				};
			});
			if (isNative) {
				const clearData = localize({ bundle: 'ash', key: 'sessions.browser.clearData' }, 'Clear data');
				const description = localize({ bundle: 'ash', key: 'sessions.browser.clearData.description' }, 'Clear history, passwords, cookies and other data in the built-in browser.');
				const manage = localize({ bundle: 'ash', key: 'sessions.browser.manage' }, 'Manage');
				const configuration = this.configurationService;
				management.set('downloads', resources.add(contentServices.createInstance(ManagementFormRenderer,
					{ container: list, rowPresentation: 'general' }, {
					categoryId: 'browser-downloads', groupId: null,
					title: localize({ bundle: 'ash', key: 'downloads.title' }, 'Downloads'), description: '',
					help: localize({ bundle: 'ash', key: 'downloads.settingsHelp' }, 'Use Change to choose the download folder. The switch asks where to save each file. Manage opens searchable download history. Escape closes the list and returns focus to Manage.'),
					onDidChange: (listener: () => void) => configuration.onDidChangeConfiguration(event => {
						if (event.affectsConfiguration(BrowserDownloadDirectorySetting) || event.affectsConfiguration(BrowserDownloadAskSetting)) listener();
					}),
					get fields(): readonly ManagementFormField[] {
						return [{
							id: 'download-folder', kind: 'action', presentation: 'setting', enabled: true,
							label: localize({ bundle: 'ash', key: 'downloads.location' }, 'Download location'),
							description: configuration.getValue<string>(BrowserDownloadDirectorySetting) || localize({ bundle: 'ash', key: 'downloads.defaultLocation' }, 'System Downloads folder'),
							actionLabel: localize({ bundle: 'ash', key: 'sessions.browser.change' }, 'Change'),
							run: async () => { await runCommand('workbench.action.browser.chooseDownloadDirectory'); },
						}, {
							id: 'download-ask', kind: 'boolean', enabled: true,
							label: localize({ bundle: 'ash', key: 'downloads.ask' }, 'Ask where to save each file before downloading'),
							description: localize({ bundle: 'ash', key: 'downloads.ask.description' }, 'Choose a save location for each download.'),
							value: configuration.getValue<boolean>(BrowserDownloadAskSetting),
							setValue: value => { void configuration.updateValue(BrowserDownloadAskSetting, value, ConfigurationTarget.USER).catch(error => notifications.error(error)); },
						}, {
							id: 'download-history', kind: 'action', presentation: 'setting', enabled: true,
							label: localize({ bundle: 'ash', key: 'downloads.history' }, 'Download history'), actionLabel: manage,
							run: async () => { await runCommand('workbench.action.browser.showDownloads'); },
						}];
					},
				}, AccessibleViewProviderId.SessionsSettings, AccessibilityVerbositySettingId.SessionsSettings)));
				management.set('browser', managementContent('browser-data', localize('sessions.settings.browser', 'Browser'), '', [{
					id: 'browsing-history', kind: 'action', label: localize({ bundle: 'ash', key: 'sessions.browser.history' }, 'Browsing history'),
					actionLabel: manage, enabled: true, presentation: 'setting',
					run: () => handoff(async () => { await runCommand('workbench.action.browser.manageHistory'); }, false),
				}, {
					id: 'clear-browser-data', kind: 'action', label: clearData, description, enabled: true, presentation: 'setting',
					run: async () => { await runCommand('workbench.action.browser.clearAllData'); },
				}], localize({ bundle: 'ash', key: 'sessions.browser.historyHelp' }, 'Use Manage beside Browsing history to search and clear visits in the current browser storage session. Clear data asks for confirmation before removing built-in browser data. Download history is managed separately in Downloads.')));
			}
			memoryContent = resources.add(contentServices.createInstance(MemorySettingsRenderer, list,
				() => this.contextKeys.getValue(AgentWindowModeContext.key) === 'chat' ? 'chat' : 'code', closeSettings, this.showEditor));
			management.set(MEMORY_SETTINGS_CATEGORY, memoryContent);
			codeDefaults = resources.add(contentServices.createInstance(CodeConversationDefaultsEntry, content));
			const sessions = this.instantiationService.invokeFunction(accessor => accessor.get(ISessionsService));
			const account = resources.add(contentServices.createInstance(AccountSettings, list));
			management.set(account.categoryId, account);
			const agents = resources.add(contentServices.createInstance(AgentsSettingsWidget, list,
				async () => { if (await closeSettings()) await this.showEditor(); },
				(run: TeamRun) => handoff(async () => {
					await sessions.openThread(run.sessionId, run.coordinatorThreadId, { reveal: 'code' });
				}, false),
				(error: unknown) => notifications.error(localize({ bundle: 'ash.settings', key: 'roles.openFailed' }, 'Could not open Agent definition: {0}', String(error))),
			));
			management.set(agents.categoryId, agents);
			hooks = resources.add(contentServices.createInstance(HooksSettingsWidget, ownerDocument));
			management.set(hooks.categoryId, hooks);
		}
		const categoryContents = (category: SettingsCategory): readonly SettingsPageRenderer[] => {
			const pages = contributed.filter(section => section.categoryId === category.id);
			const downloadActions = category.id === 'browser' ? management.get('downloads') : undefined;
			const content = [...category.content ? [category.content] : [], ...downloadActions ? [downloadActions] : []];
			return [
				...category.id === 'environment' && executionContent ? [executionContent] : [],
				...category.id === 'agents' || category.id === 'code-intelligence' ? [...pages, ...content] : [...content, ...pages],
				...category.id === MEMORY_SETTINGS_CATEGORY && codeDefaults ? [codeDefaults] : [],
			];
		};
		const sections = this.sections(dictationContent, githubContent, traceContent, management).map(section => ({
			...section,
			categories: section.categories.filter(category => managed ? !!categoryContents(category).length : !!(category.settings.length || category.settingGroups?.length)),
		}));
		const categories = sections.flatMap(section => section.categories);
		resources.add(renderer.registerPages(categories.flatMap(categoryContents)));
		const categoryIndex = (id: string | undefined): number => {
			const target = id === 'chat-usage' ? 'account' : id === 'execution-permissions' ? 'environment' : id;
			const index = categories.findIndex(category => category.id === target);
			return index >= 0 ? index : 0;
		};
		let activeCategory = 0;
		const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		const treeModel = resources.add(new SettingsTreeModel<ISetting | SettingsSectionReference>(id =>
			// Keep service-only sections out of the local-user filter without creating configuration copies.
			configurationRegistry.getConfiguration(id) !== undefined && this.configurationService.inspect(id).userLocalValue !== undefined,
		));
		const tree = resources.add(renderer.createTree(list, {
			model: treeModel,
			rootClassName: 'ash-sessions-settings-content-tree',
			groupClassName: 'ash-sessions-settings-content-group',
			groupDescriptionClassName: 'ash-sessions-settings-group-description',
			itemsClassName: 'ash-configuration-settings-list ash-sessions-settings-list',
			presentation: 'outlined',
		}));
		const destinations = h(ownerDocument, 'div', { className: 'ash-sessions-settings-navigation-group' });
		navigationContent.append(destinations);
		const viewButton = resources.add(new Button(destinations, {
			...defaultButtonStyles,
			label: managed ? settingsTitle() : managementTitle(),
			icon: managed ? Lxicon.gear : Lxicon.listUnordered,
			presentation: 'quiet',
			onClick: () => {
				const section = categories[activeCategory].id;
				if (managed) void this.open({ section });
				else void this.openManagement(section);
			},
		}));
		viewButton.element.classList.add('ash-sessions-settings-navigation-item');
		if (!managed) {
			const modelsButton = resources.add(new Button(destinations, {
				...defaultButtonStyles,
				label: languageModelsTitle(),
				icon: Lxicon.sparkle,
				presentation: 'quiet',
				onClick: () => { void handoff(() => runCommand(MANAGE_CHAT_COMMAND_ID), false); },
			}));
			modelsButton.element.classList.add('ash-sessions-settings-navigation-item');
		}
		const buttons: Button[] = [];
		for (const section of sections) {
			const group = h(ownerDocument, 'div');
			group.className = 'ash-sessions-settings-navigation-group';
			group.setAttribute('role', 'group');
			group.setAttribute('aria-label', section.title);
			const title = h(ownerDocument, 'div', { className: 'ash-sessions-settings-navigation-group-title' }, section.title);
			title.setAttribute('aria-hidden', 'true');
			group.append(title);
			navigationContent.append(group);
			for (const category of section.categories) {
				const index = buttons.length;
				const button = resources.add(new Button(group, {
					...defaultButtonStyles,
					label: category.title,
					title: category.title,
					icon: category.icon,
					presentation: 'quiet',
					onClick: () => {
						activeCategory = index;
						if (searchInput.value) searchInput.value = '';
						else render();
						pageScrollable.scrollTo(0, 0);
					},
				}));
				button.element.classList.add('ash-sessions-settings-navigation-item');
				button.element.dataset.settingsCategoryId = category.id;
				button.element.setAttribute('aria-controls', page.id);
				buttons.push(button);
			}
		}
		const render = (): void => {
			const query = new SettingsSearchQuery(searchInput.value);
			const nodes: readonly SettingsTreeNode<ISetting | SettingsSectionReference>[] = categories.map(category => {
				const id = `sessions.category.${category.id}`;
				const categoryNodes = categoryContents(category).flatMap(content => content.getNodes(query));
				const children = groupSettingsRows<ISetting | SettingsSectionReference>({ id, title: category.title }, [
					...managed ? [] : category.settings.map(settingsLayoutItem),
					...categoryNodes.flatMap(node => {
						const group = node.element;
						// The category heading already labels these rows, including in search results.
						return group.kind === 'group' && group.title === category.title && !group.header && !group.description
							? node.children ?? []
							: [node];
					}),
					...!managed && category.settingGroups ? new SettingsLayout(id, category.settingGroups).nodes : [],
				]);
				return { element: { kind: 'group', id, title: category.title, description: '' }, children };
			});
			treeModel.setChildren(nodes);
			tree.setNavigationTarget(query.isEmpty ? `sessions.category.${categories[activeCategory].id}` : undefined);
			treeModel.setQuery(query);
			for (const [index, category] of categories.entries()) {
				for (const content of categoryContents(category)) content.setVisible(!query.isEmpty || index === activeCategory);
			}
			const showHooksHeader = query.isEmpty && categories[activeCategory].id === 'hooks';
			hooks?.setControlsContainer(showHooksHeader ? hooksHeader : undefined);
			heading.textContent = query.isEmpty ? categories[activeCategory].title : localize('sessions.settings.results', 'Search results');
			heading.hidden = showHooksHeader || treeModel.visibleItems.length === 0;
			empty.hidden = treeModel.visibleItems.length !== 0 || query.isEmpty;
			for (const [index, button] of buttons.entries()) {
				const isCurrent = query.isEmpty && index === activeCategory;
				button.toggleClassName('is-current', isCurrent);
				if (isCurrent) button.element.setAttribute('aria-current', 'page');
				else button.element.removeAttribute('aria-current');
			}
			pageScrollable.layout();
		};
		for (const [index, category] of categories.entries()) {
			for (const content of categoryContents(category)) {
				resources.add(content.onDidChange(render));
				if (content.onDidRequestReveal) resources.add(content.onDidRequestReveal(() => {
					activeCategory = index;
					searchInput.value = '';
					render();
				}));
			}
		}
		resources.add(this.languagePackService.onDidChange(render));
		resources.add(this.configurationService.onDidChangeConfiguration(() => {
			if (new SettingsSearchQuery(searchInput.value).hasModifiedFilter) render();
		}));
		const navigate = (categoryId: string): void => {
			activeCategory = categoryIndex(categoryId);
			searchInput.value = '';
			render();
			pageScrollable.scrollTo(0, 0);
		};
		resources.add(addDisposableListener(navigation, 'keydown', event => {
			const current = buttons.findIndex(button => button.element === ownerDocument.activeElement);
			if (current < 0) return;
			const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
				: event.key === 'ArrowDown' ? (current + 1) % buttons.length
					: event.key === 'ArrowUp' ? (current + buttons.length - 1) % buttons.length : undefined;
			if (next === undefined) return;
			event.preventDefault();
			event.stopPropagation();
			buttons[next].focus();
			buttons[next].element.click();
		}));
		resources.add(searchInput.onKeyDown(event => {
			if (event.key === 'Escape' && searchInput.value) {
				event.preventDefault();
				event.stopPropagation();
				searchInput.value = '';
			} else if (event.key === 'ArrowDown') {
				const target = [...hooksHeader.querySelectorAll<HTMLElement>('button'), ...pageContent.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex="0"]')]
					.find(element => element.tabIndex >= 0 && !element.hasAttribute('disabled') && element.getClientRects().length > 0);
				if (!target) return;
				event.preventDefault();
				event.stopPropagation();
				target.focus();
			}
		}));
		const closeOnEscape = (event: KeyboardEvent): void => {
			if (event.key !== 'Escape' || event.defaultPrevented) return;
			event.preventDefault();
			event.stopPropagation();
			void this.close();
		};
		resources.add(addDisposableListener(content, 'keydown', closeOnEscape));
		resources.add(addDisposableListener(sidebar, 'keydown', closeOnEscape));
		resources.add(addDisposableListener(hooksHeader, 'keydown', closeOnEscape));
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

		for (const element of [content, sidebar, hooksHeader]) resources.add(this.contextKeys.createScoped(element)).createKey('sessionsSettingsFocused', true);
		return Object.assign(toDisposable(() => resources.dispose()), {
			element: content,
			navigation: sidebar,
			inlineNavigation,
			hooksHeader,
			setMounted: (mounted: boolean) => {
				if (mounted) render();
				else {
					for (const category of categories) {
						for (const content of categoryContents(category)) content.setVisible(false);
					}
				}
			},
			focus: () => {
				if (hooksHeader.childElementCount) { hooks?.focus(); }
				else { (heading.hidden ? content : heading).focus({ preventScroll: true }); }
			},
			focusSearch: () => searchInput.focus(),
			navigate,
			applyQuery,
			canClose: () => !memoryContent?.hasUnsavedChanges || memoryContent.canClose(),
			hasUnsavedChanges: () => memoryContent?.hasUnsavedChanges ?? false,
			hidePopups: () => contextView.hide(),
		});
	}

	private sections(dictationContent: SettingsPageRenderer | undefined, githubContent: SettingsPageRenderer | undefined, traceContent: SettingsPageRenderer | undefined, management: ReadonlyMap<string, SettingsPageRenderer<ISetting | SettingsSectionReference>>): readonly SettingsSection[] {
		const defaults = new DefaultSettings();
		const appearanceGroups: readonly ISettingsGroup[] = [{
			id: 'layout',
			title: localize({ bundle: 'ash.settings', key: 'categories.layout.label' }, 'Layout'),
			description: '',
			settings: [
				SESSIONS_LAYOUT_SCOPE_SETTING, SessionsConfiguration.layoutStyle,
				SessionsConfiguration.activityBarLocation, SessionsConfiguration.showSessionActivityBar,
				SessionsConfiguration.backgroundColor,
			].map(id => defaults.get(id)),
		}, {
			id: 'font',
			title: localize({ bundle: 'ash.settings', key: 'categories.editor-fonts.label' }, 'Font'),
			description: '',
			settings: [
				defaults.get(SessionsConfiguration.interfaceFontFamily),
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
			title: localize('sessions.settings.appearance.chat', 'Chat'),
			description: '',
			settings: [
				SessionsConfiguration.chatInputLayout, ChatConfiguration.AutoFollowReplies,
				ChatConfiguration.ShowAgentReplyTimestamps, PROMPT_TIMELINE_DISPLAY_SETTING,
			].map(id => defaults.get(id)),
		}, {
			id: 'editor',
			title: localize({ bundle: 'ash.settings', key: 'groups.editor.label' }, 'Editor'),
			description: '',
			settings: [SESSIONS_DIFF_VIEW_MODE, SESSIONS_DIFF_WORD_WRAP, SESSIONS_EDITOR_WORD_WRAP].map(id => defaults.get(id)),
		}];
		const generalSettings: readonly ISetting[] = [
			...defaults.all.filter(setting => setting.id === ChatConfiguration.TipsEnabled || setting.tags?.includes(SESSIONS_GENERAL_SETTINGS_TAG)),
			defaults.get(TerminalSettingId.DefaultLocation),
			displayLanguageSetting(defaults.get(LocalizationConfiguration.locale), this.localeService, this.languagePackService, this.localizationService, this.configurationService),
		];
		const designSettings: readonly ISetting[] = [
			ArtifactCanvasConfiguration.usePointerCursor,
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
			title: localize('sessions.settings.section.basics', 'Basics'),
			categories: [
				{ id: 'general', title: localize('sessions.settings.general', 'General'), icon: Lxicon.settings, settings: generalSettings },
				{ id: 'account', title: localize('sessions.settings.account', 'Account'), icon: Lxicon.account, settings: [], content: management.get('account') },
				{ id: 'appearance', title: localize('sessions.settings.appearance', 'Appearance'), icon: Lxicon.appearance, settings: [], settingGroups: appearanceGroups },
				{ id: 'archived-chats', title: archivedChatsSettingsTitle(), icon: Lxicon.archive, settings: [] },
				{ id: 'dictation', title: localize('sessions.settings.voice', 'Voice'), icon: Lxicon.voiceMode, settings: defaults.all.filter(setting => setting.id.startsWith('dictation.') || setting.id.startsWith('agents.voice.')), content: dictationContent },
				...isNative ? [{
					id: 'desktop-app',
					title: desktopAppSettingsTitle(),
					icon: Lxicon.layout,
					settings: defaults.all.filter(setting => setting.id === STARTUP_WINDOW_SETTING).concat(defaults.get(projectMaterialFilesLocation)),
				}, { id: 'storage', title: storageSettingsTitle(), icon: Lxicon.database, settings: [] }] : [],
			],
		}, {
			title: localize('sessions.settings.section.development', 'Development'),
			categories: [
				{ id: 'agents', title: localize('sessions.settings.agents', 'Agents'), icon: Lxicon.bot, settings: [], content: management.get('agents') },
				{ id: MEMORY_SETTINGS_CATEGORY, title: memorySettingsTitle(), icon: Lxicon.personalization, settings: [], content: management.get(MEMORY_SETTINGS_CATEGORY) },
				{ id: 'execution-trace', title: localize('sessions.settings.executionTrace', 'Execution trace'), icon: Lxicon.history, settings: [], content: traceContent },
				{ id: 'design', title: localize('sessions.settings.design', 'Design'), icon: Lxicon.symbolColor, settings: designSettings },
				{
					id: 'browser', title: localize('sessions.settings.browser', 'Browser'), icon: Lxicon.global,
					settings: [
						defaults.get(BROWSER_FOLLOWS_SESSION_SETTING),
						...defaults.all.filter(setting => setting.id === BrowserOpenLinksSettingId || setting.id === BrowserDownloadDirectorySetting || setting.id === BrowserDownloadAskSetting),
						...localDestination ? [localDestination] : [],
						...defaults.all.filter(setting => setting.id === 'workbench.browser.autoReloadOnFileChange'
							|| setting.id === 'workbench.browser.autoReloadLocalhostOnFileChange')],
					content: management.get('browser'),
				},
			],
		}, {
			title: localize('sessions.settings.section.coding', 'Coding'),
			categories: [
				{ id: 'hooks', title: localize('sessions.settings.hooks', 'Hooks'), icon: Lxicon.hook, settings: [], content: management.get('hooks') },
				...isNative ? [{ id: 'connections', title: localize('sessions.settings.connections', 'Connections'), icon: Lxicon.remote, settings: [], content: management.get('connections') }] : [],
				{
					id: 'github', title: localize('sessions.settings.codexCloudReview', 'Codex PR cloud review'), icon: Lxicon.global,
					settings: [], content: githubContent,
				},
				{
					id: 'code-review', title: localize('sessions.settings.codeReview', 'Code Review'), icon: Lxicon.codeReview,
					settings: defaults.all.filter(setting => setting.id === COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING),
				},
				{
					id: 'git', title: 'Git', icon: Lxicon.sourceControl,
					settings: [
						...defaults.all.filter(setting => setting.id === 'git.branchPrefix'),
						defaults.get(gitHubPullRequestMergeMethod),
						...defaults.all.filter(setting => setting.id === 'git.alwaysPushWithLease'),
						defaults.get(gitHubPullRequestDraft),
						defaults.get(sessionsCodeReviewDelivery),
					],
					content: management.get('git'),
				},
				...isNative ? [{
					id: 'worktrees', title: localize('sessions.settings.worktrees', 'Worktrees'), icon: Lxicon.worktree,
					settings: [defaults.get(SessionsConfiguration.storageCleanupSuggestion)],
				}] : [],
				{ id: 'code-intelligence', title: localize('sessions.settings.codeIntelligence', 'Code Intelligence'), icon: Lxicon.code, settings: [], content: management.get('code-intelligence') },
				{ id: 'environment', title: localize('sessions.settings.environment', 'Environment'), icon: Lxicon.terminal, settings: [] },
			],
		}];
	}
}
