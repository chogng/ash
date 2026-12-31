import { chatDebugSettingsId, chatDebugTitle } from '../../chat/common/chatDebug.js';
import '../../../services/language/common/languageServerLifecycleService.js';
import { escapeRegExpCharacters } from '../../../../base/common/strings.js';
import { CloudPrivateChatSettingId, CloudServerSettingId } from '../../../../platform/cloud/common/cloud.js';
import { CloudSandboxPortForwardingEnabledSettingId } from '../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { SESSION_DESKTOP_ENABLED_SETTING } from '../../../services/sessions/common/sessionPorts.js';
import { SCHEDULED_TASK_NOTIFICATIONS_SETTING } from '../../sessions/common/sessionConfig.js';
import { BrowserOpenLinksSettingId, BrowserOpenLocalhostLinksSettingId } from '../../../../platform/browserView/common/browserView.js';
import { BrowserDownloadAskSetting, BrowserDownloadDirectorySetting } from '../../../../platform/browserView/common/browserDownloads.js';
import { BrowserNewTabPlacementSettingId } from '../../browserView/common/browserView.js';
import { commentSettings } from '../../comments/common/commentsConfiguration.js';
import type { IConfiguredSetting, ISetting, ISettingsGroup, SettingsPresentation } from '../../../services/preferences/common/preferences.js';
import { localize } from '../../../../nls.js';
import { getSettingsGroups, type SettingsTreeGroup, type SettingsTreeNode } from './settingsTreeModels.js';
import { MEMORY_SETTINGS_CATEGORY, memorySettingsTitle } from '../../memories/browser/memorySettings.js';

export interface SettingsGroupDescriptor {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	/** An explicit extension owner allows its settings to appear in the relevant product surface. */
	readonly source?: string;
	readonly settings: readonly string[];
}

export interface SettingsCategoryDescriptor {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly keywords?: readonly string[];
	readonly presentation: SettingsPresentation;
	readonly groups: readonly SettingsGroupDescriptor[];
}

export interface SettingsCategoryGroupDescriptor {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly categories: readonly SettingsCategoryDescriptor[];
}

export type SettingsNavigationDescriptor = SettingsCategoryDescriptor | SettingsCategoryGroupDescriptor;

export interface SettingsLayoutCategory {
	readonly descriptor: SettingsCategoryDescriptor;
	readonly id: string;
	readonly groups: readonly ISettingsGroup[];
}

/**
 * The one product-owned Settings layout.
 *
 * Configuration owners declare editable metadata in the Configuration
 * Registry. Preferences owns only where those registered settings appear.
 */
export const SettingsNavigation = [
	{
		id: 'workbench',
		label: localize({ bundle: 'ash.settings', key: 'groups.workbench.label' }, 'Workbench'),
		description: localize({ bundle: 'ash.settings', key: 'groups.workbench.description' }, 'Configure the Workbench appearance, layout, and startup.'),
		categories: [
			{
				id: 'appearance',
				label: localize({ bundle: 'ash.settings', key: 'categories.appearance.label' }, 'Appearance'),
				description: localize({ bundle: 'ash.settings', key: 'categories.appearance.description' }, 'Customize the visual appearance of Ash.'),
				presentation: 'general',
				groups: [
					{
						id: 'style',
						label: localize('settings.workbench.style.label', 'Workbench Style'),
						description: localize('settings.workbench.style.description', 'Choose the appearance of Workbench regions, borders, spacing, and lists.'),
						settings: [
							'workbench.experimental.modernUI', 'window.density.layout', 'workbench.experimental.modernUIUppercaseViewHeaders',
							'workbench.modernUIFrostedGlass', 'workbench.modernUIFrostedGlassOpacity', 'workbench.fontAliasing',
						],
					},
					{
						id: 'theme',
						label: 'Color theme',
						description: 'Choose the colors used by the Workbench.',
						settings: [
							'workbench.colorTheme',
							'workbench.colorCustomizations',
							'editor.tokenColorCustomizations',
							'editor.semanticTokenColorCustomizations',
							'window.autoDetectColorScheme',
							'window.autoDetectHighContrast',
							'workbench.preferredDarkColorTheme',
							'workbench.preferredLightColorTheme',
							'workbench.preferredHighContrastColorTheme',
							'workbench.preferredHighContrastLightColorTheme',
							'workbench.iconTheme',
							'workbench.productIconTheme',
						],
					},
					{
						id: 'editor-tips',
						label: localize('settings.workbench.editorTips.label', 'Editor tips'),
						description: localize('workbench.tips.enabled.description', 'Show command shortcuts when no editor is open.'),
						settings: ['workbench.tips.enabled'],
					},
				],
			},
			{
				id: 'profile',
				label: localize({ bundle: 'ash.settings', key: 'categories.profile.label' }, 'Profile'),
				description: localize({ bundle: 'ash.settings', key: 'categories.profile.description' }, 'Review token usage and activity across chats and sessions.'),
				keywords: ['usage', 'tokens', 'activity'],
				presentation: 'general',
				groups: [],
			},
			{
				id: 'layout',
				label: localize({ bundle: 'ash.settings', key: 'categories.layout.label' }, 'Layout'),
				description: localize({ bundle: 'ash.settings', key: 'categories.layout.description' }, 'Choose the arrangement of Workbench areas and window zoom.'),
				presentation: 'general',
				groups: [
					{
						id: 'layout',
						label: localize('settings.workbench.layout.group.label', 'Workbench layout'),
						description: localize('settings.workbench.layout.description', 'Configure the Workbench layout and window zoom.'),
						settings: [
							'workbench.activityBar.location',
							'workbench.activityBar.autoHide',
							'workbench.activityBar.badges',
							'workbench.activityBar.compact',
							'sessions.showApplicationBadge',
							'workbench.sideBar.location',
							'security.workspace.trust.banner',
							'workbench.panel.defaultLocation',
							'workbench.statusBar.visible',
							'workbench.notifications.position',
							'workbench.notifications.showInTitleBar',
							'workbench.view.alwaysShowHeaderActions',
							'chat.viewSessions.presentation',
							'chat.viewSessions.orientation',
							'chat.experimental.sessionArchiveActionWording',
							'window.title',
							'window.titleSeparator',
							'window.titleBarStyle',
							'window.menuStyle',
							'window.zoomLevel',
							'window.zoomPerWindow',
							'window.confirmBeforeClose',
							'workbench.tree.*',
							'workbench.list.smoothScrolling',
						],
					},
					{
						id: 'session-list',
						label: localize('settings.sessionList.label', 'Session list'),
						description: '',
						settings: ['sessions.drafts.enabled', 'sessions.list.*', 'sessions.swipeToNavigate'],
					},
				],
			},
			{
				id: 'screenshot',
				label: localize('screenshot.settings.label', 'Snapshot'),
				description: localize('screenshot.settings.description', 'Capture, annotate and export screen and code images.'),
				presentation: 'general',
				groups: [{
					id: 'capture',
					label: localize({ bundle: 'ash.settings', key: 'snapshot.screen' }, 'Screen snapshot'),
					description: localize({ bundle: 'ash.settings', key: 'snapshot.screenDescription' }, 'Select and annotate screen content, then copy, save, or add it to chat.'),
					settings: ['screenshot.globalShortcut', 'accessibility.verbosity.chatScreenshot'],
				}, {
					id: 'code',
					label: localize({ bundle: 'ash.settings', key: 'snapshot.code' }, 'Code images'),
					description: localize({ bundle: 'ash.settings', key: 'snapshot.codeDescription' }, 'Create an image from selected code. Screen recording permission is not needed.'),
					settings: ['snapshot.code.*'],
				}],
			},
			{
				id: 'debugging',
				label: localize('settings.debugging.label', 'Debugging'),
				description: localize('settings.debugging.description', 'Configure breakpoints, inline values and confirmation when closing a debug session.'),
				presentation: 'general',
				groups: [
					{
						id: 'debugging',
						label: localize('settings.debugging.label', 'Debugging'),
						description: localize('settings.debugging.description', 'Configure breakpoints, inline values and confirmation when closing a debug session.'),
						settings: ['debug.allowBreakpointsEverywhere', 'debug.confirmOnExit', 'debug.inlineValues'],
					},
				],
			},
			{
				id: 'settings-editor',
				label: localize({ bundle: 'ash.settings', key: 'categories.settings-editor.label' }, 'Settings Editor'),
				description: localize({ bundle: 'ash.settings', key: 'categories.settings-editor.description' }, 'Configure how Ash opens and edits settings.'),
				presentation: 'general',
				groups: [
					{
						id: 'settings-editor',
						label: localize({ bundle: 'ash.settings', key: 'categories.settings-editor.label' }, 'Settings Editor'),
						description: '',
						settings: ['workbench.settings.*'],
					},
				],
			},
			{
				id: 'startup',
				label: localize({ bundle: 'ash.settings', key: 'categories.startup.label' }, 'Startup'),
				description: localize({ bundle: 'ash.settings', key: 'categories.startup.description' }, 'Choose what Ash shows when a window opens.'),
				presentation: 'general',
				groups: [
					{
						id: 'startup-windows',
						label: localize('settings.workbench.startup.windows.label', 'Startup windows'),
						description: localize('settings.workbench.startup.windows.description', 'Choose which windows Ash reopens.'),
						settings: ['window.runOnStartup', 'window.startupWindow', 'window.reuseAgentWindow', 'window.restoreWindows', 'window.newWindowDimensions', 'window.restoreFullscreen'],
					},
					{
						id: 'startup-editor',
						label: localize('settings.workbench.startup.group.label', 'Startup editor'),
						description: localize('settings.workbench.startup.group.description', 'Choose what appears when no editor is restored.'),
						settings: [
							'workbench.startupEditor',
							'chat.welcomePage.agentsWindowGraphic',
							'workbench.editor.restoreEditors',
							'workbench.secondarySideBar.defaultVisibility',
							'workbench.secondarySideBar.forceMaximized',
							'workbench.panel.opensMaximized',
						],
					},
				],
			},
			{
				id: 'browser',
				label: localize({ bundle: 'ash.settings', key: 'categories.browser.label' }, 'Browser'),
				description: localize({ bundle: 'ash.settings', key: 'categories.browser.description' }, 'Configure website links and integrated browser pages.'),
				presentation: 'general',
				groups: [
					{
						id: 'url-opening',
						label: localize('externalUriOpener.settings.group', 'Links'),
						description: localize('externalUriOpener.settings.groupDescription', 'Choose where website links open.'),
						settings: [BrowserOpenLinksSettingId, BrowserOpenLocalhostLinksSettingId, BrowserNewTabPlacementSettingId, 'workbench.externalUriOpeners'],
					},
					{
						id: 'browser-controls',
						label: localize({ bundle: 'ash.settings', key: 'categories.browser.label' }, 'Browser'),
						description: localize({ bundle: 'ash.settings', key: 'browser.controls.description' }, 'Control page zoom, address bar search and reload on local file changes.'),
						settings: [
							'workbench.browser.searchEngine',
							'workbench.browser.pageZoom',
							'workbench.browser.autoReloadOnFileChange',
							'workbench.browser.autoReloadLocalhostOnFileChange',
							'workbench.browser.dataStorage',
							'workbench.browser.savePasswords',
							'workbench.browser.autofillPasswords',
						],
					},
					{
						id: 'downloads',
						label: localize('downloads.title', 'Downloads'),
						description: '',
						settings: [BrowserDownloadDirectorySetting, BrowserDownloadAskSetting],
					},
					{
						id: 'browser-agent',
						label: localize({ bundle: 'ash.settings', key: 'browser.agent.label' }, 'Agent control'),
						description: localize({ bundle: 'ash.settings', key: 'browser.agent.description' }, 'Control browser automation and advanced debugging access.'),
						settings: ['workbench.browser.enableChatTools', 'workbench.browser.enableCDP'],
					},
				],
			},
		],
	},
	{
		id: 'editor',
		label: localize({ bundle: 'ash.settings', key: 'groups.editor.label' }, 'Editor'),
		description: localize({ bundle: 'ash.settings', key: 'groups.editor.description' }, 'Configure text editing, fonts, search, and diff behavior.'),
		categories: [
			{
				id: 'editor-fonts',
				label: localize({ bundle: 'ash.settings', key: 'categories.editor-fonts.label' }, 'Font'),
				description: localize({ bundle: 'ash.settings', key: 'categories.editor-fonts.description' }, 'Configure the font, text size, ligatures, and line spacing.'),
				presentation: 'editor',
				groups: [
					{
						id: 'typography',
						label: localize('settings.editor.typography.label', 'Font'),
						description: localize('settings.editor.typography.description', 'Configure editor fonts and line spacing.'),
						settings: ['editor.fontFamily', 'editor.fontSize', 'editor.fontLigatures', 'editor.lineHeight'],
					},
				],
			},
			{
				id: 'editor-display',
				label: localize({ bundle: 'ash.settings', key: 'categories.editor-display.label' }, 'Display'),
				description: localize({ bundle: 'ash.settings', key: 'categories.editor-display.description' }, 'Configure text display, the cursor, navigation aids, and rendering.'),
				presentation: 'editor',
				groups: [
					{
						id: 'display',
						label: localize('settings.editor.display.label', 'Text display'),
						description: localize('settings.editor.display.description', 'Configure line wrapping, guides, highlighting, and navigation aids.'),
						settings: [
							'breadcrumbs.*',
							'editor.wordWrap',
							'editor.wordWrapColumn',
							'editor.wrappingIndent',
							'editor.renderWhitespace',
							'editor.renderControlCharacters',
							'editor.lineNumbers',
							'editor.cursorStyle',
							'editor.cursorBlinking',
							'editor.cursorSmoothCaretAnimation',
							'editor.cursorWidth',
							'editor.cursorHeight',
							'editor.guides.*',
							'editor.matchBrackets',
							'editor.bracketPairColorization.*',
							'editor.stickyScroll.*',
							'editor.renderLineHighlight',
							'editor.renderLineHighlightOnlyWhenFocus',
							'editor.unicodeHighlights',
						],
					},
					{
						id: 'minimap',
						label: localize('settings.editor.minimap.label', 'Minimap'),
						description: localize('settings.editor.minimap.description', 'Configure the editor document overview.'),
						settings: ['editor.minimap.*'],
					},
					{
						id: 'performance',
						label: localize('settings.editor.performance.label', 'Rendering'),
						description: localize('settings.editor.performance.description', 'Configure editor rendering performance.'),
						settings: ['editor.experimentalGpuAcceleration', 'editor.foldingMaximumRegions'],
					},
				],
			},
			{
				id: 'editor-editing',
				label: localize({ bundle: 'ash.settings', key: 'categories.editor-editing.label' }, 'Editing'),
				description: localize({ bundle: 'ash.settings', key: 'categories.editor-editing.description' }, 'Configure indentation and formatting.'),
				presentation: 'editor',
				groups: [
					{
						id: 'editing',
						label: localize('settings.editor.editing.label', 'Indentation and formatting'),
						description: localize('settings.editor.editing.description', 'Configure indentation and save-time formatting.'),
						settings: ['editor.indentation', 'editor.tabSize', 'editor.formatOnSave', 'editor.formatOnType', 'editor.selectionClipboard'],
					},
				],
			},
			{
				id: 'editor-suggestions',
				label: localize({ bundle: 'ash.settings', key: 'categories.editor-suggestions.label' }, 'Code assistance'),
				description: localize({ bundle: 'ash.settings', key: 'categories.editor-suggestions.description' }, 'Configure code completions, inline suggestions, and hints.'),
				presentation: 'editor',
				groups: [
					{
						id: 'code-intelligence',
						label: localize('settings.editor.code-intelligence.label', 'Code assistance'),
						description: localize('settings.editor.code-intelligence.description', 'Configure completions, hints, and provider annotations.'),
						settings: [
							'editor.suggest.*',
							'editor.inlineSuggest.*',
							'editor.parameterHints.*',
							'editor.inlayHints.*',
							'editor.codeLens',
							'editor.colorDecorators',
							'editor.colorDecoratorsActivatedOn',
							'editor.colorDecoratorsLimit',
							'editor.defaultColorDecorators',
						],
					},
				],
			},
			{
				id: 'editor-language',
				label: localize({ bundle: 'ash.settings', key: 'categories.editor-language.label' }, 'Language servers'),
				description: localize({ bundle: 'ash.settings', key: 'categories.editor-language.description' }, 'Configure language servers and inspect their logs.'),
				presentation: 'editor',
				groups: [
					{
						id: 'language-server-lifecycle',
						label: localize({ bundle: 'ash.settings', key: 'lsp.idle.groupTitle' }, 'Analysis cache and memory'),
						description: localize(
							{ bundle: 'ash.settings', key: 'lsp.idle.groupDescription' },
							'Started servers stay running by default to reuse their in-memory analysis. Rust computes analysis on demand by default. Its analysis cache is lost when the server stops; Cargo build artifacts on disk do not restore this cache.',
						),
						settings: ['languageServers.autoSuspend', 'languageServers.idleTimeoutMinutes'],
					},
				],
			},
			{
				id: 'editor-search',
				label: localize({ bundle: 'ash.settings', key: 'categories.editor-search.label' }, 'Find and replace'),
				description: localize({ bundle: 'ash.settings', key: 'categories.editor-search.description' }, 'Configure search and replace in the current file.'),
				presentation: 'editor',
				groups: [
					{
						id: 'find',
						label: localize('settings.editor.find.label', 'Current file'),
						description: localize('settings.editor.find.description', 'Set defaults for searches inside the active editor.'),
						settings: ['editor.find.*'],
					},
				],
			},
			{
				id: 'editor-diff',
				label: localize({ bundle: 'ash.settings', key: 'categories.editor-diff.label' }, 'Diff'),
				description: localize({ bundle: 'ash.settings', key: 'categories.editor-diff.description' }, 'Configure how differences are displayed and navigated.'),
				presentation: 'editor',
				groups: [
					{
						id: 'diff',
						label: localize('settings.editor.diff.label', 'Diff display'),
						description: localize('settings.editor.diff.description', 'Configure how differences are displayed and navigated.'),
						settings: ['diffEditor.*'],
					},
				],
			},
			{
				// Claim file-opening choices before the broader workbench.editor.* tab settings.
				id: 'editor-files',
				label: localize({ bundle: 'ash.settings', key: 'categories.editor-files.label' }, 'Files'),
				description: localize({ bundle: 'ash.settings', key: 'categories.editor-files.description' }, 'Configure file visibility, opening, encoding, saving, and local history.'),
				presentation: 'editor',
				groups: [
					{
						id: 'file-opening',
						label: localize('settings.editor.fileOpening.label', 'File opening'),
						description: localize('settings.editor.fileOpening.description', 'Choose how files open and how opening failures are reported.'),
						settings: ['workbench.editor.openErrorDialog', 'workbench.editor.defaultBinaryEditor', 'workbench.editorLargeFileConfirmation'],
					},
					{
						id: 'files',
						label: localize('settings.editor.files.label', 'Files and saving'),
						description: localize('settings.editor.files.description', 'Configure file editing and save behavior.'),
						settings: ['files.*', 'workbench.localHistory.*', 'debug.saveBeforeStart'],
					},
				],
			},
			{
				id: 'editor-opening',
				label: localize({ bundle: 'ash.settings', key: 'categories.editor-opening.label' }, 'Tabs and groups'),
				description: localize({ bundle: 'ash.settings', key: 'categories.editor-opening.description' }, 'Configure editor tabs, previews, and editor groups.'),
				presentation: 'editor',
				groups: [
					{
						id: 'selection',
						label: localize('settings.editor.selection.label', 'Tabs and groups'),
						description: localize('settings.editor.selection.description', 'Choose tab appearance and how documents open.'),
						settings: ['workbench.editor.*', 'workbench.experimental.modernUIEditorTabStyle'],
					},
				],
			},
		],
	},
	{
		id: 'features',
		label: localize({ bundle: 'ash.settings', key: 'groups.features.label' }, 'Features'),
		description: localize({ bundle: 'ash.settings', key: 'groups.features.description' }, 'Configure individual Workbench features.'),
		categories: [
			{
				id: 'accessibilitySignals',
				label: localize({ bundle: 'ash.settings', key: 'categories.accessibilitySignals.label' }, 'Accessibility Signals'),
				description: localize({ bundle: 'ash.settings', key: 'categories.accessibilitySignals.description' }, 'Configure sounds and announcements for Workbench events.'),
				presentation: 'general',
				groups: [
					{
						id: 'accessibilitySignals',
						label: localize({ bundle: 'ash.settings', key: 'categories.accessibilitySignals.label' }, 'Accessibility Signals'),
						description: localize({ bundle: 'ash.settings', key: 'categories.accessibilitySignals.description' }, 'Configure sounds and announcements for Workbench events.'),
						// Claim signals and signalOptions before the broader accessibility category.
						settings: ['accessibility.signal*'],
					},
				],
			},
			{
				id: 'accessibility',
				label: localize({ bundle: 'ash.settings', key: 'categories.accessibility.label' }, 'Accessibility'),
				description: localize(
					{ bundle: 'ash.settings', key: 'categories.accessibility.description' },
					'Configure screen-reader support, accessibility help, motion, transparency, and link visibility.',
				),
				presentation: 'general',
				groups: [
					{
						id: 'accessibility',
						label: localize({ bundle: 'ash.settings', key: 'categories.accessibility.label' }, 'Accessibility'),
						description: localize(
							{ bundle: 'ash.settings', key: 'categories.accessibility.description' },
							'Configure screen-reader support, accessibility help, motion, transparency, and link visibility.',
						),
						settings: ['accessibility.*', 'editor.accessibilitySupport', 'workbench.reduceMotion', 'workbench.reduceTransparency'],
					},
				],
			},
			{
				id: 'media-preview',
				label: localize({ bundle: 'ash.settings', key: 'categories.media-preview.label' }, 'Media Preview'),
				description: localize({ bundle: 'ash.settings', key: 'categories.media-preview.description' }, 'Configure image zoom and media playback.'),
				presentation: 'general',
				groups: [
					{
						id: 'media-preview',
						label: localize({ bundle: 'ash.settings', key: 'categories.media-preview.label' }, 'Media Preview'),
						description: localize({ bundle: 'ash.settings', key: 'categories.media-preview.description' }, 'Configure image zoom and media playback.'),
						settings: ['mediaPreview.*'],
					},
				],
			},
			{
				id: 'explorer',
				label: localize({ bundle: 'ash.settings', key: 'categories.explorer.label' }, 'Explorer'),
				description: localize({ bundle: 'ash.settings', key: 'categories.explorer.description' }, 'Configure file nesting and automatic file reveal.'),
				presentation: 'general',
				groups: [
					{
						id: 'explorer',
						label: localize({ bundle: 'ash.settings', key: 'categories.explorer.label' }, 'Explorer'),
						description: localize({ bundle: 'ash.settings', key: 'categories.explorer.description' }, 'Configure file nesting and automatic file reveal.'),
						settings: ['explorer.*'],
					},
				],
			},
			{
				id: 'search',
				label: localize({ bundle: 'ash.settings', key: 'categories.search.label' }, 'Search'),
				description: localize({ bundle: 'ash.settings', key: 'categories.search.description' }, 'Configure workspace searches and the content search engine.'),
				presentation: 'general',
				groups: [
					{
						id: 'content-search',
						label: localize('settings.editor.content-search.label', 'Workspace search'),
						description: localize('settings.editor.content-search.description', 'Set defaults for searches across workspace files.'),
						settings: ['search.*'],
					},
				],
			},
			{
				id: 'source-control',
				label: localize({ bundle: 'ash.settings', key: 'categories.source-control.label' }, 'Source Control'),
				description: localize({ bundle: 'ash.settings', key: 'categories.source-control.description' }, 'Configure source control providers and diff decorations.'),
				presentation: 'general',
				groups: [
					{
						id: 'source-control',
						label: localize('scm.settings.group', 'Source Control'),
						description: localize('scm.settings.groupDescription', 'Configure source control providers and diff decorations.'),
						settings: [
							'scm.diffDecorationsIgnoreTrimWhitespace',
							'scm.graph.pageSize',
							'scm.graph.pageOnScroll',
							'scm.graph.badges',
							'scm.graph.showIncomingChanges',
							'scm.graph.showOutgoingChanges',
						],
					},
					{
						id: 'git-changes',
						label: localize({ bundle: 'ash.settings', key: 'sourceControl.gitChanges.label' }, 'Git changes'),
						description: localize({ bundle: 'ash.settings', key: 'sourceControl.gitChanges.description' }, 'Configure Git file status, change groups, counts, and progress.'),
						source: 'ash.git',
						settings: ['git.decorations.enabled', 'git.untrackedChanges', 'git.countBadge', 'git.alwaysShowStagedChangesResourceGroup', 'git.showProgress', 'git.optimisticUpdate'],
					},
					{
						id: 'git-controls',
						label: localize({ bundle: 'ash.settings', key: 'sourceControl.gitControls.label' }, 'Git controls'),
						description: localize({ bundle: 'ash.settings', key: 'sourceControl.gitControls.description' }, 'Choose Git actions, commit input, and what opens when selecting a changed file.'),
						source: 'ash.git',
						settings: ['git.openDiffOnClick', 'git.showInlineOpenFileAction', 'git.enableStatusBarSync', 'git.showCommitInput', 'git.showActionButton'],
					},
					{
						id: 'git-history',
						label: localize({ bundle: 'ash.settings', key: 'sourceControl.gitHistory.label' }, 'Git history and authorship'),
						description: localize({ bundle: 'ash.settings', key: 'sourceControl.gitHistory.description' }, 'Configure Git history, file timelines, and line authorship in the editor and status bar.'),
						source: 'ash.git',
						settings: ['git.commitShortHashLength', 'git.blame.*', 'git.timeline.*'],
					},
				],
			},
			{
				id: 'extensions',
				label: localize({ bundle: 'ash.settings', key: 'categories.extensions.label' }, 'Extensions'),
				description: localize({ bundle: 'ash.settings', key: 'categories.extensions.description' }, 'Configure extension management and recommendations.'),
				presentation: 'general',
				groups: [
					{
						id: 'extensions',
						label: localize({ bundle: 'ash.settings', key: 'categories.extensions.label' }, 'Extensions'),
						description: localize({ bundle: 'ash.settings', key: 'categories.extensions.description' }, 'Configure extension management and recommendations.'),
						settings: ['extensions.*'],
					},
					{
						id: 'customization-discovery',
						label: localize({ bundle: 'ash.extensions', key: 'marketplaceEnabledTitle' }, 'Discover skills and connections'),
						description: localize(
							{ bundle: 'ash.extensions', key: 'marketplaceEnabledDescription' },
							'Show catalog results in Skills and Connections within Extensions. Installed resources remain available.',
						),
						settings: ['chat.customizations.marketplace.enabled'],
					},
				],
			},
			{
				id: 'terminal',
				label: localize({ bundle: 'ash.settings', key: 'categories.terminal.label' }, 'Terminal'),
				description: localize({ bundle: 'ash.settings', key: 'categories.terminal.description' }, 'Configure terminal fonts, cursor appearance, contrast, and scrollback.'),
				presentation: 'general',
				groups: [
					{
						id: 'terminal',
						label: localize({ bundle: 'ash.settings', key: 'categories.terminal.label' }, 'Terminal'),
						description: localize({ bundle: 'ash.settings', key: 'categories.terminal.description' }, 'Configure terminal fonts, cursor appearance, contrast, and scrollback.'),
						settings: ['terminal.integrated.*'],
					},
				],
			},
			{
				id: 'voice-input',
				label: localize({ bundle: 'ash.settings', key: 'categories.voice-input.label' }, 'Voice input'),
				description: localize({ bundle: 'ash.settings', key: 'categories.voice-input.description' }, 'Configure voice input and transcription preferences.'),
				keywords: ['dictation', 'speech', 'transcription'],
				presentation: 'general',
				groups: [
					{
						id: 'dictation',
						label: localize('settings.dictation.group', 'Voice input'),
						description: localize('settings.dictation.groupDescription', 'Choose how voice input is transcribed.'),
						settings: ['dictation.*', 'agents.voice.*'],
					},
				],
			},
		],
	},
	{
		id: 'application',
		label: localize({ bundle: 'ash.settings', key: 'groups.application.label' }, 'Application'),
		description: localize({ bundle: 'ash.settings', key: 'groups.application.description' }, 'Configure core application behavior.'),
		categories: [
			{
				id: 'display-language',
				label: localize({ bundle: 'ash.settings', key: 'categories.display-language.label' }, 'Display Language'),
				description: localize({ bundle: 'ash.settings', key: 'categories.display-language.description' }, 'Choose the language used by the Ash interface.'),
				presentation: 'general',
				groups: [
					{
						id: 'display-language',
						label: localize({ bundle: 'ash.settings', key: 'displayLanguage.title' }, 'Display Language'),
						description: localize({ bundle: 'ash.settings', key: 'displayLanguage.description' }, 'Choose the language used by the Ash interface.'),
						settings: ['workbench.locale'],
					},
				],
			},
			{
				id: 'updates',
				label: localize({ bundle: 'ash.settings', key: 'categories.updates.label' }, 'Updates'),
				description: localize({ bundle: 'ash.settings', key: 'categories.updates.description' }, 'Choose how Ash checks for updates and synchronizes language packs.'),
				presentation: 'general',
				groups: [
					{
						id: 'updates',
						label: localize('update.settingsGroup', 'Updates'),
						description: localize('update.settingsGroupDescription', 'Choose how Ash checks for updates and synchronizes language packs.'),
						settings: ['update.policy', 'network.meteredConnection'],
					},
				],
			},
			{
				id: 'network',
				label: localize({ bundle: 'ash.settings', key: 'categories.network.label' }, 'Network'),
				description: localize({ bundle: 'ash.settings', key: 'categories.network.description' }, 'Configure application HTTP compatibility and check service connectivity.'),
				keywords: ['proxy', 'VPN', 'HTTP', 'domains', 'connectivity'],
				presentation: 'general',
				groups: [],
			},
			{
				id: 'interaction',
				label: localize({ bundle: 'ash.settings', key: 'categories.interaction.label' }, 'Interaction'),
				description: localize({ bundle: 'ash.settings', key: 'categories.interaction.description' }, 'Tune hover feedback and resize handles.'),
				presentation: 'general',
				groups: [
					{
						id: 'interaction',
						label: localize({ bundle: 'ash.settings', key: 'categories.interaction.label' }, 'Interaction'),
						description: localize({ bundle: 'ash.settings', key: 'categories.interaction.description' }, 'Tune hover feedback and resize handles.'),
						settings: [
							'workbench.hover.*',
							'workbench.sash.*',
							'workbench.commandPalette.history',
							'onboarding.enabled',
							'output.smartScroll.enabled',
							'chat.disableAIFeatures',
							'chat.requestQueuing.defaultAction',
							'chat.notifyWindowOnConfirmation',
							'chat.notifyWindowOnResponseReceived',
							SCHEDULED_TASK_NOTIFICATIONS_SETTING,
							'task.allowAutomaticTasks',
						],
					},
				],
			},
		],
	},
	{
		id: 'agents',
		label: localize({ bundle: 'ash.settings', key: 'groups.agents.label' }, 'Chat'),
		description: localize({ bundle: 'ash.settings', key: 'groups.agents.description' }, 'Configure chats, agents, models, and shared capabilities.'),
		categories: [
			{
				id: 'chat-usage',
				label: localize('chat.usage.title', 'Usage'),
				description: localize('chat.usage.description', 'Inspect the current chat’s context estimate and accumulated token usage.'),
				keywords: ['context', 'tokens', 'usage', 'budget'],
				presentation: 'general',
				groups: [],
			},
			{
				id: 'chat-appearance',
				label: localize({ bundle: 'ash.settings', key: 'categories.chat-appearance.label' }, 'Appearance'),
				description: localize({ bundle: 'ash.settings', key: 'categories.chat-appearance.description' }, 'Customize chat messages, the message input, and code blocks.'),
				keywords: ['chat input', 'prompt', 'chat code', 'font', 'typography', 'word wrap'],
				presentation: 'general',
				groups: [
					{
						id: 'chat-message-typography',
						label: localize('settings.chatMessages.label', 'Messages'),
						description: localize('settings.chatMessages.description', 'Choose the font, base text size, and helpful-response animation for messages.'),
						settings: ['chat.fontFamily', 'chat.fontSize', 'chat.upvoteAnimation'],
					},
					{
						id: 'chat-input-typography',
						label: localize('settings.chatInput.label', 'Message input'),
						description: localize('settings.chatInput.description', 'Choose a font, text size, and line spacing for the message input.'),
						settings: ['chat.input.fontFamily', 'chat.input.fontSize', 'chat.input.lineHeight'],
					},
					{
						id: 'chat-code-blocks',
						label: localize('settings.chatCodeBlocks.label', 'Code blocks'),
						description: localize('settings.chatCodeBlocks.description', 'Choose how code blocks in replies are displayed.'),
						settings: ['chat.editor.fontFamily', 'chat.editor.fontSize', 'chat.editor.lineHeight', 'chat.editor.wordWrap'],
					},
					{
						id: 'chat-conversation-display',
						label: localize('settings.chatConversationDisplay.label', 'Chat'),
						description: localize('settings.chatConversationDisplay.description', 'Choose how Chat displays messages.'),
						settings: ['chat.maxContentWidth', 'chat.showVersionPicker', 'chat.stickyScroll.enabled', 'sessions.chatTimeline.display', 'chat.tips.enabled'],
					},
				],
			},
			{
				id: 'chat-inline',
				label: localize('settings.chatInline.label', 'Inline Chat'),
				description: '',
				presentation: 'general',
				groups: [
					{
						id: 'inline-chat',
						label: localize('settings.chatInline.label', 'Inline Chat'),
						description: '',
						settings: ['inlineChat.*'],
					},
				],
			},
			{
				id: 'chat-sharing',
				label: 'Ash Cloud',
				description: '',
				presentation: 'general',
				groups: [
					{
						id: 'chat-share-services',
						label: 'Ash Cloud',
						description: '',
						settings: [CloudServerSettingId, CloudPrivateChatSettingId],
					},
				],
			},
			{
				id: 'agents',
				label: localize({ bundle: 'ash.settings', key: 'categories.agents.label' }, 'Agents'),
				description: localize({ bundle: 'ash.settings', key: 'categories.agents.description' }, 'Manage custom Agents and choose models for Agent tasks.'),
				keywords: ['agent profiles', 'custom agents', 'subagents', 'delegation', 'advisor', 'second opinion', 'commit', 'commit message'],
				presentation: 'general',
				groups: [],
			},
			{
				id: 'chat-tools',
				label: localize({ bundle: 'ash.settings', key: 'categories.chat-tools.label' }, 'Tools'),
				description: '',
				keywords: ['agent tools', 'tool catalog', 'MCP'],
				presentation: 'general',
				groups: [
					{
						id: 'tool-settings',
						label: localize({ bundle: 'ash.settings', key: 'toolCatalog.behavior' }, 'Tool calls'),
						description: '',
						settings: ['chat.tools.*', 'chat.extensionTools.*', 'sessions.chat.compareAgents.tools.enabled'],
					},
				],
			},
			{
				id: 'teams',
				label: localize({ bundle: 'ash.settings', key: 'categories.teams.label' }, 'Teams'),
				description: localize({ bundle: 'ash.settings', key: 'categories.teams.description' }, 'Compose reusable multi-agent teams with explicit members, roles, and coordination.'),
				keywords: ['multi-agent', 'team mode', 'members', 'roles', 'coordination'],
				presentation: 'general',
				groups: [],
			},
			{
				id: MEMORY_SETTINGS_CATEGORY,
				label: memorySettingsTitle.value,
				description: '',
				presentation: 'general',
				groups: [],
			},
			{
				id: 'agent-defaults',
				label: localize({ bundle: 'ash.settings', key: 'categories.agent-defaults.label' }, 'Defaults'),
				description: localize({ bundle: 'ash.settings', key: 'categories.agent-defaults.description' }, 'Choose the default agent and shared execution behavior.'),
				keywords: ['default agent', 'default team', 'execution'],
				presentation: 'general',
				groups: [
					{
						id: 'chat-editing',
						label: localize('settings.chatEditing.label', 'Editing'),
						description: localize('settings.chatEditing.description', 'Choose how Agent edits are reviewed.'),
						settings: ['chat.editing.autoAcceptDelay', 'chat.canvases.enabled'],
					},

				],
			},
			{
				id: 'models',
				label: localize({ bundle: 'ash.settings', key: 'categories.models.label' }, 'Models'),
				description: localize({ bundle: 'ash.settings', key: 'categories.models.description' }, 'Choose models and configure model-specific behavior.'),
				keywords: ['model providers', 'inference'],
				presentation: 'general',
				groups: [
					{
						id: 'chat-default',
						label: localize('settings.models.chatDefault.label', 'Chat'),
						description: localize('settings.models.chatDefault.description', 'Choose the model used for new chats.'),
						settings: ['sessions.chat.defaultModel'],
					},
				],
			},
			{
				id: 'rules',
				label: localize({ bundle: 'ash.settings', key: 'categories.rules.label' }, 'Rules'),
				description: localize({ bundle: 'ash.settings', key: 'categories.rules.description' }, 'Configure the instructions and rules agents follow.'),
				keywords: ['instructions', 'agent rules'],
				presentation: 'general',
				groups: [],
			},
			{
				id: 'sandbox',
				label: localize({ bundle: 'ash.settings', key: 'categories.sandbox.label' }, 'Sandbox'),
				description: localize({ bundle: 'ash.settings', key: 'categories.sandbox.description' }, 'Configure Agent command access and inspect effective isolation and directory grants.'),
				keywords: ['isolation', 'directory grants', 'permissions'],
				presentation: 'general',
				groups: [
					{
						id: 'sandbox-sessions',
						label: localize({ bundle: 'ash.settings', key: 'categories.sandbox.label' }, 'Sandbox'),
						description: '',
						settings: [SESSION_DESKTOP_ENABLED_SETTING, CloudSandboxPortForwardingEnabledSettingId],
					},
				],
			},
			{
				id: chatDebugSettingsId,
				label: chatDebugTitle.value,
				description: localize({ bundle: 'ash.settings', key: 'categories.chatDebug.description' }, 'Manage detailed recording and inspect the running backend configuration.'),
				keywords: ['trace', 'execution trace', 'requests', 'responses', 'recording', 'diagnostics'],
				presentation: 'general',
				groups: [],
			},
			{
				id: 'hooks',
				label: localize({ bundle: 'ash.settings', key: 'categories.hooks.label' }, 'Hooks'),
				description: localize({ bundle: 'ash.settings', key: 'categories.hooks.description' }, 'Configure automated actions around agent workflow events.'),
				keywords: ['automation', 'workflow hooks'],
				presentation: 'general',
				groups: [],
			},
		],
	},
	{
		id: 'extensions',
		label: localize({ bundle: 'ash.settings', key: 'groups.extensions.label' }, 'Extensions'),
		description: localize({ bundle: 'ash.settings', key: 'groups.extensions.description' }, 'Configure installed extensions.'),
		categories: [
			{
				id: 'github',
				label: localize({ bundle: 'ash.settings', key: 'categories.github.label' }, 'GitHub'),
				description: localize({ bundle: 'ash.settings', key: 'categories.github.description' }, 'Connect GitHub accounts and manage Codex PR cloud reviews.'),
				keywords: ['Codex', 'PR', 'review', 'Connector'],
				presentation: 'general',
				groups: [
					{
						id: 'repository',
						label: localize({ bundle: 'ash.settings', key: 'github.repository.label' }, 'Repositories'),
						description: localize({ bundle: 'ash.settings', key: 'github.repository.description' }, 'Choose the Git protocol and protected branch behavior.'),
						settings: ['github.gitProtocol', 'github.branchProtection'],
					},
					{
						id: 'review-comments',
						label: localize({ bundle: 'ash.settings', key: 'github.reviewComments.label' }, 'Review comments'),
						description: '',
						settings: ['chat.experimental.agentsWindowEditorComments', ...commentSettings],
					},
				],
			},
		],
	},
] as const satisfies readonly SettingsNavigationDescriptor[];

export const SettingsCategories: readonly SettingsCategoryDescriptor[] = SettingsNavigation.flatMap<SettingsCategoryDescriptor>(entry => ('categories' in entry ? entry.categories : [entry]));

/** Projects registered configuration settings through the canonical layout. */
export function createSettingsLayout(settings: readonly ISetting[]): readonly SettingsLayoutCategory[] {
	const remaining = new Map(settings.map(setting => [setting.id, setting]));
	const categories: SettingsLayoutCategory[] = SettingsCategories.map(category => ({
		descriptor: category,
		id: category.id,
		groups: [...category.groups, ...getSettingsGroups(category.id)]
			.map(group => {
				// Each group applies the same rules to every remaining setting.
				const patterns = group.settings.map(settingIdPattern);
				const matches = [...remaining.values()].filter(setting => setting.configuration?.source?.id === group.source && patterns.some(pattern => pattern.test(setting.id)));
				for (const setting of matches) remaining.delete(setting.id);
				return {
					id: group.id,
					title: group.label,
					description: group.description,
					settings: matches.map(setting => ({ ...setting, presentation: category.presentation })),
				};
			})
			.filter(group => group.settings.length > 0),
	}));

	const unplaced = [...remaining.values()].filter(setting => !setting.configuration?.source);
	if (unplaced.length > 0) {
		const ids = unplaced.map(setting => setting.id).sort().join(', ');
		throw new Error(`Registered settings are missing from settingsLayout.ts: ${ids}`);
	}
	const extensions = new Map<string, IConfiguredSetting[]>();
	for (const setting of remaining.values()) {
		if (!setting.configuration) continue;
		const source = setting.configuration.source;
		if (!source) continue;
		const entries = extensions.get(source.id) ?? [];
		entries.push(setting);
		extensions.set(source.id, entries);
	}
	for (const [id, entries] of extensions) {
		const source = entries[0].configuration.source!;
		const label = source.displayName ?? id;
		const sections = new Map<IConfiguredSetting['configuration']['section'], IConfiguredSetting[]>();
		for (const setting of entries) {
			const section = setting.configuration.section;
			const matches = sections.get(section) ?? [];
			matches.push(setting);
			sections.set(section, matches);
		}
		const groups: ISettingsGroup[] = [...sections].map(([section, settings]) => ({
			id: section?.id ?? (section?.title ? settings[0].id : 'settings'),
			title: section?.title ?? label,
			description: '',
			settings: settings.map(setting => ({ ...setting, presentation: 'general' })),
		}));
		const descriptor: SettingsCategoryDescriptor = {
			id: `extension.${id}`,
			label,
			description: '',
			keywords: [id],
			presentation: 'general',
			groups: groups.map(group => ({ id: group.id, label: group.title, description: group.description, settings: group.settings.map(setting => setting.id) })),
		};
		categories.push({
			id: descriptor.id,
			descriptor,
			groups,
		});
	}
	return categories;
}

/** Projects declarative groups into a validated tree with stable Settings IDs. */
export class SettingsLayout {
	public readonly nodes: readonly SettingsTreeNode<ISetting>[];

	constructor(tocId: string, groups: readonly ISettingsGroup[]) {
		assertSettingsLayoutId('TOC ID', tocId);
		const nodeIds = new Set<string>();
		this.nodes = groups.map(group => {
			assertSettingsLayoutId('group ID', group.id);
			assertSettingsLayoutText(`group '${group.id}' title`, group.title);
			const groupId = `${tocId}.group.${group.id}`;
			addSettingsLayoutId(nodeIds, groupId, 'group');
			return {
				element: {
					kind: 'group',
					id: groupId,
					title: group.title,
					description: group.description,
				},
				children: group.settings.map(setting => {
					assertSettingsLayoutId('setting ID', setting.id);
					assertSettingsLayoutText(`setting '${setting.id}' title`, setting.title);
					addSettingsLayoutId(nodeIds, setting.id, 'setting');
					return settingsLayoutItem(setting);
				}),
			};
		});
	}
}

export function settingsLayoutItem(setting: ISetting): SettingsTreeNode<ISetting> {
	return {
		element: {
			kind: 'item',
			id: setting.id,
			extensionId: setting.configuration?.source?.id,
			registeredSetting: !!setting.configuration,
			title: setting.title,
			description: setting.description,
			keywords: [setting.id, ...(setting.keywords ?? [])],
			tags: setting.tags,
			value: setting,
		}
	};
}

/** Place consecutive settings rows in one card without absorbing named groups or self-contained sections. */
export function groupSettingsRows<T>(category: Pick<SettingsTreeGroup, 'id' | 'title'>, nodes: readonly SettingsTreeNode<T>[]): readonly SettingsTreeNode<T>[] {
	const groups: SettingsTreeNode<T>[] = [];
	let rows: SettingsTreeNode<T>[] | undefined;
	for (const node of nodes) {
		if (node.element.kind === 'group' || node.element.layout === 'section') {
			groups.push(node);
			rows = undefined;
			continue;
		}
		if (!rows) {
			rows = [];
			groups.push({
				element: {
					kind: 'group',
					id: `${category.id}.rows.${node.element.id}`,
					title: category.title,
					description: '',
					hideHeading: true,
				},
				children: rows,
			});
		}
		rows.push(node);
	}
	return groups;
}

export function settingsRootNodes(categories: readonly SettingsLayoutCategory[]): readonly SettingsTreeNode<ISetting>[] {
	return categories.map(category => ({
		element: {
			kind: 'group',
			id: category.id,
			title: category.descriptor.label,
			description: category.descriptor.description,
		},
		children: new SettingsLayout(category.id, category.groups).nodes,
	}));
}

function assertSettingsLayoutText(label: string, value: string): void {
	if (!value.trim()) throw new TypeError(`Settings layout ${label} must not be empty`);
}

function settingIdPattern(pattern: string): RegExp {
	const source = pattern
		.split('*')
		.map(escapeRegExpCharacters)
		.join('.*');
	return new RegExp(`^${source}$`, 'u');
}

function assertSettingsLayoutId(label: string, value: string): void {
	assertSettingsLayoutText(label, value);
	if (/\p{Cc}/u.test(value)) throw new TypeError(`Settings layout ${label} must not contain control characters`);
}

function addSettingsLayoutId(ids: Set<string>, id: string, kind: 'group' | 'setting'): void {
	if (ids.has(id)) throw new TypeError(`Duplicate Settings ${kind} ID '${id}'`);
	ids.add(id);
}
