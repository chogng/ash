import { AbstractDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import type { IAction } from '../../../base/common/actions.js';
import type { Event } from '../../../base/common/event.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export const enum AccessibleViewProviderId {
	QuickInput = 'quickInput',
	Hover = 'hover',
	TreeView = 'treeView',
	ChatScreenshot = 'chatScreenshot',
	ProcessExplorer = 'processExplorer',
	Disassembly = 'disassembly',
	RunAndDebug = 'runAndDebug',
	DebugException = 'debugException',
	Repl = 'repl',
	GitHub = 'github',
	GitHubEditor = 'githubEditor',
	Editor = 'editor',
	InlayHints = 'inlayHints',
	Document = 'document',
	ResourceEditor = 'resourceEditor',
	WebviewEditor = 'webviewEditor',
	ColorPicker = 'colorPicker',
	ThemeEditor = 'themeEditor',
	BulkEditPreview = 'bulkEditPreview',
	ActionWidget = 'actionWidget',
	InspectEditorTokens = 'inspectEditorTokens',
	Explorer = 'explorer',
	EmptyFileEditor = 'emptyFileEditor',
	SearchHelp = 'searchHelp',
	SearchEditorHelp = 'searchEditorHelp',
	GettingStarted = 'gettingStarted',
	OpenEditors = 'openEditors',
	Outline = 'outline',
	Timeline = 'timeline',
	SessionsActivityBar = 'sessionsActivityBar',
	SessionsAgents = 'sessionsAgents',
	SessionsSearch = 'sessionsSearch',
	DesignCanvas = 'designCanvas',
	SessionDesktop = 'sessionDesktop',
	SessionCanvas = 'sessionCanvas',
	Projects = 'projects',
	Meetings = 'meetings',
	Bots = 'bots',
	Customize = 'customize',
	Symphony = 'symphony',
	Automations = 'automations',
	Library = 'library',
	Artifacts = 'artifacts',
	ImagePreview = 'imagePreview',
	MediaPreview = 'mediaPreview',
	AgentSessions = 'agentSessions',
	ChatModelConfiguration = 'chatModelConfiguration',
	ChatUsage = 'chatUsage',
	ChatTools = 'chatTools',
	AgentRolesSettings = 'agentRolesSettings',
	ChatEditing = 'chatEditing',
	Comments = 'comments',
	AgentEditorComments = 'agentEditorComments',
	AppWindowScreenshotSetup = 'appWindowScreenshotSetup',
	ScreenCaptureSetup = 'screenCaptureSetup',
	PanelChat = 'panelChat',
	SessionsChat = 'sessionsChat',
	ChatInlineFollowUp = 'chatInlineFollowUp',
	QuickChat = 'quickChat',
	SessionsSettings = 'sessionsSettings',
	SessionsKeyboardShortcuts = 'sessionsKeyboardShortcuts',
	HooksSettings = 'hooksSettings',
	NetworkSettings = 'networkSettings',
	GitHubSettings = 'githubSettings',
	ContentSearchSettings = 'contentSearchSettings',
	SettingsArray = 'settingsArray',
	LanguageServers = 'languageServers',
	LanguageServerStatus = 'languageServerStatus',
	Dictation = 'dictation',
	DictationModels = 'dictationModels',
	SessionsChanges = 'sessionsChanges',
	Notifications = 'notifications',
	Banner = 'banner',
	WorkspaceTrust = 'workspaceTrust',
	ScmMerge = 'scmMerge',
	ScmHistoryDetails = 'scmHistoryDetails',
	ScmRepositories = 'scmRepositories',
	ScmInput = 'scmInput',
	Scm = 'scm',
	DiffEditor = 'diffEditor',
	Testing = 'testing',
	Browser = 'browser',
	Extensions = 'extensionManagement',
	Skills = 'skills',
	Calls = 'calls',
	Collaboration = 'collaboration',
	AgentsVoice = 'agentsVoice',
	Memories = 'memories',
	Trace = 'trace',
	ChatDebug = 'agentTrace',
	ChatDebugSettings = 'traceSettings',
	ExecutionSettings = 'executionSettings',
	SandboxSettings = 'sandboxSettings',
	IssueReporter = 'issueReporter',
	Output = 'output',
	TerminalFindHelp = 'terminalFindHelp',
	ChatFindHelp = 'chatFindHelp',
	Terminal = 'terminal',
	TerminalHelp = 'terminal-help',
	ChatTerminalOutput = 'chatTerminalOutput',
	ChatBackgroundShellOutput = 'chatBackgroundShellOutput',
	ChatPetJumpGame = 'chatPetJumpGame',
}

export const enum AccessibleViewType {
	Help = 'help',
	View = 'view',
}

export const enum AccessibilityVerbositySettingId {
	QuickInput = 'accessibility.verbosity.quickInput',
	Hover = 'accessibility.verbosity.hover',
	TreeView = 'accessibility.verbosity.treeView',
	ChatScreenshot = 'accessibility.verbosity.chatScreenshot',
	ThemeEditor = 'accessibility.verbosity.themeEditor',
	ProcessExplorer = 'accessibility.verbosity.processExplorer',
	Disassembly = 'accessibility.verbosity.disassembly',
	DebugConsole = 'accessibility.verbosity.debugConsole',
	Debug = 'accessibility.verbosity.debug',
	DebugException = 'accessibility.verbosity.debugException',
	GitHub = 'accessibility.verbosity.github',
	GitHubEditor = 'accessibility.verbosity.githubEditor',
	Editor = 'accessibility.verbosity.editor',
	InlayHints = 'accessibility.verbosity.inlayHints',
	Document = 'accessibility.verbosity.document',
	ResourceEditor = 'accessibility.verbosity.resourceEditor',
	WebviewEditor = 'accessibility.verbosity.webviewEditor',
	ColorPicker = 'accessibility.verbosity.colorPicker',
	BulkEditPreview = 'accessibility.verbosity.bulkEditPreview',
	ActionWidget = 'accessibility.verbosity.actionWidget',
	InspectEditorTokens = 'accessibility.verbosity.inspectEditorTokens',
	Explorer = 'accessibility.verbosity.explorer',
	Find = 'accessibility.verbosity.find',
	GettingStarted = 'accessibility.verbosity.gettingStarted',
	OpenEditors = 'accessibility.verbosity.openEditors',
	Outline = 'accessibility.verbosity.outline',
	Timeline = 'accessibility.verbosity.timeline',
	SessionsActivityBar = 'accessibility.verbosity.sessionsActivityBar',
	SessionsAgents = 'accessibility.verbosity.sessionsAgents',
	SessionsSearch = 'accessibility.verbosity.sessionsSearch',
	DesignCanvas = 'accessibility.verbosity.designCanvas',
	SessionDesktop = 'accessibility.verbosity.sessionDesktop',
	SessionCanvas = 'accessibility.verbosity.sessionCanvas',
	Projects = 'accessibility.verbosity.projects',
	Meetings = 'accessibility.verbosity.meetings',
	Bots = 'accessibility.verbosity.bots',
	Customize = 'accessibility.verbosity.customize',
	Symphony = 'accessibility.verbosity.symphony',
	Automations = 'accessibility.verbosity.automations',
	Library = 'accessibility.verbosity.library',
	Artifacts = 'accessibility.verbosity.creator',
	ImagePreview = 'accessibility.verbosity.imagePreview',
	MediaPreview = 'accessibility.verbosity.mediaPreview',
	AgentSessions = 'accessibility.verbosity.agentSessions',
	ChatModelConfiguration = 'accessibility.verbosity.chatModelConfiguration',
	ChatUsage = 'accessibility.verbosity.chatUsage',
	ChatTools = 'accessibility.verbosity.chatTools',
	AgentRolesSettings = 'accessibility.verbosity.agentRolesSettings',
	ChatEditing = 'accessibility.verbosity.chatEditing',
	Comments = 'accessibility.verbosity.comments',
	AgentEditorComments = 'accessibility.verbosity.agentEditorComments',
	AppWindowScreenshotSetup = 'accessibility.verbosity.appWindowScreenshotSetup',
	Chat = 'accessibility.verbosity.chat',
	QuickChat = 'accessibility.verbosity.quickChat',
	SessionsSettings = 'accessibility.verbosity.sessionsSettings',
	SessionsKeyboardShortcuts = 'accessibility.verbosity.sessionsKeyboardShortcuts',
	HooksSettings = 'accessibility.verbosity.hooksSettings',
	NetworkSettings = 'accessibility.verbosity.networkSettings',
	GitHubSettings = 'accessibility.verbosity.githubSettings',
	ContentSearchSettings = 'accessibility.verbosity.contentSearchSettings',
	TrustedDomainsSettings = 'accessibility.verbosity.trustedDomainsSettings',
	LanguageServers = 'accessibility.verbosity.languageServers',
	Dictation = 'accessibility.verbosity.dictation',
	DictationModels = 'accessibility.verbosity.dictationModels',
	SessionsChanges = 'accessibility.verbosity.sessionsChanges',
	Notifications = 'accessibility.verbosity.notifications',
	Banner = 'accessibility.verbosity.banner',
	WorkspaceTrust = 'accessibility.verbosity.workspaceTrust',
	ScmMerge = 'accessibility.verbosity.scmMerge',
	ScmHistoryDetails = 'accessibility.verbosity.scmHistoryDetails',
	ScmRepositories = 'accessibility.verbosity.scmRepositories',
	ScmInput = 'accessibility.verbosity.scmInput',
	Scm = 'accessibility.verbosity.scm',
	DiffEditor = 'accessibility.verbosity.diffEditor',
	Testing = 'accessibility.verbosity.testing',
	Browser = 'accessibility.verbosity.browser',
	Extensions = 'accessibility.verbosity.extensions',
	Skills = 'accessibility.verbosity.skills',
	Calls = 'accessibility.verbosity.calls',
	Collaboration = 'accessibility.verbosity.collaboration',
	AgentsVoice = 'accessibility.verbosity.agentsVoice',
	Memories = 'accessibility.verbosity.memories',
	Trace = 'accessibility.verbosity.trace',
	ChatDebug = 'accessibility.verbosity.agentTrace',
	ChatDebugSettings = 'accessibility.verbosity.traceSettings',
	ExecutionSettings = 'accessibility.verbosity.executionSettings',
	SandboxSettings = 'accessibility.verbosity.sandboxSettings',
	IssueReporter = 'accessibility.verbosity.issueReporter',
	Output = 'accessibility.verbosity.output',
	Terminal = 'accessibility.verbosity.terminal',
	TerminalChatOutput = 'accessibility.verbosity.terminalChatOutput',
	ChatPetJumpGame = 'accessibility.verbosity.chatPetJumpGame',
}

export interface IAccessibleViewOptions {
	readonly type: AccessibleViewType;
}

export interface IAccessibleViewContentProvider extends IDisposable {
	readonly id: AccessibleViewProviderId;
	readonly options: IAccessibleViewOptions;
	readonly verbositySettingKey: string;
	provideContent(): string;
	readonly actions?: readonly IAction[];
	provideNextContent?(): void;
	providePreviousContent?(): void;
	readonly onDidChangeContent?: Event<void>;
}

/** One invocation of an accessibility provider, released when its dialog closes. */
export class AccessibleContentProvider extends AbstractDisposable implements IAccessibleViewContentProvider {
	public onDidChangeContent?: Event<void>;

	constructor(
		public readonly id: AccessibleViewProviderId,
		public readonly options: IAccessibleViewOptions,
		public readonly provideContent: () => string,
		private readonly onClose: () => void,
		public readonly verbositySettingKey: string,
	) {
		super();
	}

	protected override disposeCore(): void {
		this.onClose();
	}
}

export interface IAccessibleViewService extends IDisposable {
	readonly _serviceBrand: undefined;
	/** An explicit feature target keeps auxiliary-window help in its owning document. */
	show(type: AccessibleViewType, target?: HTMLElement): boolean;
	getOpenAriaHint(verbositySettingKey: string): string | undefined;
	disableHint(): Promise<void>;
	showAccessibleViewHelp(): void;
}

export const IAccessibleViewService = createServiceIdentifier<IAccessibleViewService>('accessibleViewService');
