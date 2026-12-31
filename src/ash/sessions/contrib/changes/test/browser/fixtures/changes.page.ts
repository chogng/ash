import { copySession, SessionModel } from '../../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { testSessionLookup } from '../../../../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { testSessionPanes } from '../../../../../test/browser/testSessionPanes.js';
import { submitTestTurn } from '../../../../../test/browser/testSessionRequests.js';
import { SymbolKind } from '../../../../../../editor/common/languages.js';
import { ChangesActionModel, ChangesActionsBar } from '../../../../../../workbench/contrib/sessionChanges/browser/changesActionBar.js';
import type { IChangesPickerState } from '../../../../../../workbench/contrib/sessions/common/changesViewService.js';
import { ChangesPullRequestService } from '../../../../github/browser/changesPullRequestService.js';
import { languagePackCatalog as chineseCatalog } from '../../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { ILanguageFeaturesService } from '../../../../../../editor/common/services/languageFeatures.js';
import { setIconResolver } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import { ILanguageService } from '../../../../../../editor/common/languages/language.js';
import { LanguageService } from '../../../../../../editor/common/services/languageService.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { IHostColorSchemeService } from '../../../../../../workbench/services/themes/common/hostColorSchemeService.js';
import { BrowserHostColorSchemeService } from '../../../../../../workbench/services/themes/browser/browserHostColorSchemeService.js';
import { WorkbenchThemeService } from '../../../../../../workbench/services/themes/browser/workbenchThemeService.js';
import { registerTestSetiTheme } from '../../../../../../../../test/fixtures/browser/setiTheme.js';
import { IResourceIconRenderer } from '../../../../../../workbench/browser/labels.js';
import { getIconDefinition } from '../../../../../../platform/theme/common/iconRegistry.js';
import '../../../../../../editor/browser/widget/diffEditor/registrations.contribution.js';
import '../../../../../../editor/contrib/diffEditorBreadcrumbs/browser/contribution.js';
import '../../../../../../workbench/contrib/comments/browser/comments.contribution.js';
import { COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING, type CommentThreadStyle } from '../../../../../../workbench/contrib/comments/common/commentsConfiguration.js';
import '../../../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditor.contribution.js';
import '../../../../../../workbench/contrib/sessionChanges/browser/changesEditorActions.js';
import { setMultiDiffEditorFileListViewMode, toggleMultiDiffEditorFileList } from '../../../../../../workbench/contrib/multiDiffEditor/common/multiDiffEditor.js';
import { ChangesHasWorkspaceContext, SessionChangesEditor } from '../../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditor.js';
import type { ReviewComparisonEditor } from '../../../../codeReview/browser/reviewComparisonEditor.js';
import { reviewComparisonScheme } from '../../../../codeReview/browser/reviewComparisonInput.js';
import { CodeReviewService, ICodeReviewService } from '../../../../codeReview/browser/codeReviewService.js';
import { EditorPanes } from '../../../../../../workbench/browser/editor.js';
import { IDiffService } from '../../../../../../workbench/services/diff/common/diffService.js';
import { DiffService } from '../../../../../../workbench/services/diff/browser/diffService.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { TestQuickInputService } from '../../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import { createTestEditorServices } from '../../../../../../workbench/test/common/testEditorServices.js';
import { ChatResponseActionContext } from '../../../../../../workbench/contrib/chat/browser/chat.js';
import { chatTranscriptListItems } from '../../../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import type { StartReviewOptions, StartTurnOptions, ThreadTranscriptEntry, Turn } from '../../../../../../workbench/services/chat/common/chatService.js';
import { IAgentThreadService } from '../../../../../../platform/agentHost/common/agentService.js';
import { ICodeEditorService } from '../../../../../../editor/browser/services/codeEditorService.js';
import { registerCodeEditorServices } from '../../../../../../editor/test/browser/testCodeEditor.js';
import { BrowserContextMenuService } from '../../../../../../platform/contextview/browser/contextMenuService.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { IMenuService } from '../../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../../platform/actions/common/menuService.js';
import { IChangesViewService } from '../../../../../../workbench/contrib/sessions/common/changesViewService.js';
import { ILogService, NullLoggerService } from '../../../../../../platform/log/common/log.js';
import { ChangesViewService } from '../../../../../../workbench/contrib/sessionChanges/browser/changesViewService.js';
import { ISessionChangesService } from '../../../../../../workbench/services/sessions/common/sessionChangesService.js';
import { SessionChangesService } from '../../../../../../workbench/contrib/sessionChanges/browser/sessionChangesService.js';
import { ISessionsManagementService } from '../../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IEditorGroupsService } from '../../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorPart } from '../../../../../../workbench/browser/parts/editor/editorPart.js';
import { ActiveEditorContext, SessionsCodeEditorContext } from '../../../../../../workbench/common/contextkeys.js';
import { Menus } from '../../../../../../workbench/contrib/sessions/browser/menus.js';
import type { IResourceEditorInput } from '../../../../../../workbench/common/editor.js';
import { SessionChangesEditorInput } from '../../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { IDecorationsService } from '../../../../../../workbench/services/decorations/common/decorations.js';
import { DecorationsService } from '../../../../../../workbench/services/decorations/browser/decorationsService.js';
import { Event, Emitter } from '../../../../../../base/common/event.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService as WorkbenchConfigurationService } from '../../../../../../workbench/services/configuration/test/common/testServices.js';
import { gitHubPullRequestDraft } from '../../../../../../workbench/services/github/common/githubConfiguration.js';
import { ContextKeyService, IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { createThreadChangeFileResource, IChatService, type ThreadUpdateEnvelope } from '../../../../../../workbench/services/chat/common/chatService.js';
import type { ThreadChangesSummary, TurnChangeDetails, TurnChangesUpdate } from '../../../../../../platform/agentHost/common/agentTurnChanges.js';
import { IEditorService } from '../../../../../../workbench/services/editor/common/editorService.js';
import { emptyEditorServiceState } from '../../../../../../workbench/test/common/testEditorService.js';
import { registerTestComponentServices } from '../../../../../../workbench/test/common/testEditorServices.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IAccessibleViewService } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { ISessionsService } from '../../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../../../../workbench/services/storage/browser/storageService.js';
import { setNlsMessages } from '../../../../../../nls.js';
import { computePullRequestIcon } from '../../../../../../workbench/common/chatPullRequest.js';
import { testSessionsGitHubService } from '../../../../../test/browser/testSessionsGitHubService.js';
import { IGitHubService as ISessionGitHubService } from '../../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { IGitHubService as IGitHubApi } from '../../../../../../platform/github/common/githubService.js';
import { IAccountService, type AccountState } from '../../../../../../platform/accounts/common/accountService.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ICommandService, CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { IContextViewService, IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { BrowserContextViewService } from '../../../../../../platform/contextview/browser/contextViewService.js';
import { bindTestColorTheme } from '../../../../../../../../test/fixtures/browser/themeFixture.js';
import { darkColorTheme, lightColorTheme, highContrastDarkColorTheme } from '../../../../../../platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import '../../../../../../base/browser/ui/styles.css';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { AccessibilityService } from '../../../../../../platform/accessibility/browser/accessibilityService.js';
import { AnimatedCounterWidget, type IAnimatedCounterWidgetOptions } from '../../../../../../workbench/browser/animatedCounterWidget.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { IChecksOperationService, ChecksOperationService } from '../../../../../../workbench/contrib/sessions/common/github/checksOperationService.js';
import { createDisconnectedRendererApi } from '../../../../../../workbench/browser/rendererApi.js';
import type { IWorkbenchHost } from '../../../../../../workbench/browser/rendererApi.js';
import { ISessionProviderScopeService, type ISessionProviderScope, type ISessionProviderServices } from '../../../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { CustomViewService } from '../../../../../services/customView/browser/customViewService.js';
import { ICustomViewService } from '../../../../../../workbench/contrib/sessions/browser/customView.js';
import { SessionInfoRail } from '../../../../../../workbench/contrib/sessions/browser/parts/sessionInfoRail.js';
import type { ChatWidgetModel } from '../../../../../../workbench/contrib/sessions/browser/chat/chatWidgetModel.js';
import { SessionEnvironmentActions } from '../../../../../../workbench/contrib/sessions/browser/chat/sessionEnvironmentActions.js';
import { ISessionGitActionsService, SessionGitActionsService } from '../../../../../../workbench/contrib/sessions/browser/sessionGitActionsService.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { TestWorkspaceService } from '../../../../../../workbench/services/configuration/test/common/testServices.js';
import { ISCMService } from '../../../../../../workbench/contrib/scm/common/scm.js';

const fixtureParams = new URL(location.href).searchParams;
if (fixtureParams.get('locale') === 'zh-CN') { setNlsMessages('zh-CN', chineseCatalog.bundles); }
await import('../../../../codeReview/browser/codeReview.contribution.js');

const resources = new DisposableStore();
const services = resources.add(new InstantiationService());
services.registerInstance(IStorageService, resources.add(new BrowserStorageService({ ownerWindow: window, workspaceId: 'changes-integration', flushInterval: 0 })));
registerTestComponentServices(services);
services.registerInstance(ILogService, new NullLoggerService());
services.registerSingleton(ICustomViewService, () => services.createInstance(CustomViewService, undefined));
services.registerSingleton(IDecorationsService, () => services.createInstance(DecorationsService, document));
services.registerSingleton(IChangesViewService, () => resources.add(services.createInstance(ChangesViewService)));
services.registerSingleton(ISessionChangesService, () => services.createInstance(SessionChangesService));
services.registerSingleton(ICodeReviewService, () => services.createInstance(CodeReviewService));
services.registerSingleton(IChecksOperationService, () => services.createInstance(ChecksOperationService));
services.registerSingleton(ISessionGitActionsService, () => services.createInstance(SessionGitActionsService));
services.registerInstance(ISessionsManagementService, {
	...testSessionLookup,
	get sendRequest() { return submitTestTurn(services.get(IChatService)); },
	get onDidChange() { return changed.event; },
	get active() {
		const selection = services.get(ISessionsService).codeHost.selection.get();
		return selection?.kind === 'session' ? selection.active : undefined;
	},
	get sessions() {
		const selection = services.get(ISessionsService).codeHost.selection.get();
		return selection?.kind === 'session' ? [selection.active.session] : [];
	},
} as unknown as ISessionsManagementService);
services.registerInstance(IEditorGroupsService, { groups: [] } as unknown as IEditorGroupsService);
const changed = resources.add(new Emitter<void>());
const configuration = resources.add(new WorkbenchConfigurationService());
if (fixtureParams.has('readyForReview')) { await configuration.updateValue(gitHubPullRequestDraft, false); }
services.registerInstance(IConfigurationService, configuration);
const commitPreview = new URL(location.href).searchParams.has('commitPreview');
const contextKeys = resources.add(new ContextKeyService());
contextKeys.setContext('isSessionsWindow', true);
contextKeys.setContext('sessions.agentWindowMode', 'code');
services.registerInstance(IContextKeyService, contextKeys);
services.registerSingleton(IAccessibilityService, accessor => new AccessibilityService({
	root: document.body,
	configurationService: accessor.get(IConfigurationService),
	contextKeyService: accessor.get(IContextKeyService),
}));
const accountChanged = resources.add(new Emitter<AccountState>());
services.registerInstance(IAccountService, { onDidChangeAccounts: accountChanged.event } as unknown as IAccountService);
services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(document.body)));
let setColorTheme: TestThemeService['setColorTheme'];
if (fixtureParams.has('fileList')) {
	const languages = resources.add(new LanguageService());
	resources.add(languages.registerLanguage({ id: 'typescript', extensions: ['.ts'] }));
	resources.add(languages.registerLanguage({ id: 'rust', extensions: ['.rs'] }));
	services.registerInstance(ILanguageService, languages);
	services.registerInstance(IHostColorSchemeService, resources.add(new BrowserHostColorSchemeService(window)));
	services.registerInstance(ITelemetryService, NullTelemetryService);
	const themes = resources.add(services.createInstance(WorkbenchThemeService, document.body));
	themes.initialize();
	services.registerInstance(IResourceIconRenderer, themes);
	resources.add(await registerTestSetiTheme());
	const preview = resources.add(themes.previewColorTheme(darkColorTheme));
	setColorTheme = theme => preview.update(theme);
} else {
	const themes = resources.add(new TestThemeService(darkColorTheme));
	resources.add(bindTestColorTheme(themes, document.body));
	setColorTheme = theme => themes.setColorTheme(theme);
}
const created: unknown[] = [];
const attached: unknown[] = [];
const autoMergeCalls: unknown[] = [];
const notifications: string[] = [];
const agentRequests: unknown[] = [];
let activeTurn = false;
let publishedHead = 'commit';
services.registerInstance(ISessionGitHubService, {
	...testSessionsGitHubService,
	getSessionPullRequests: () => [{
		uri: URI.parse('https://github.com/team/repo/pull/7'), owner: 'team', repo: 'repo', number: 7,
		title: 'Feature', state: 'open', status: {}, icon: computePullRequestIcon('open'),
	}],
});
services.registerInstance(IGitHubApi, {
	listAccounts: async () => [{ id: 'account', host: 'github.com', status: 'ready', credentialRevision: 1n }],
	readRepository: async () => ({ defaultBranch: 'main', allowAutoMerge: true, allowMergeCommit: true, allowSquashMerge: true, allowRebaseMerge: false }),
	createPullRequest: async (repository: unknown, request: unknown) => { created.push({ repository, request }); return { number: 8, headCommit: publishedHead, url: 'https://github.com/team/repo/pull/8' }; },
	attachSessionPullRequest: async (sessionId: string, reference: unknown) => { attached.push({ sessionId, reference }); },
	enableAutoMerge: async (repository: unknown, number: number, merge: unknown) => { autoMergeCalls.push({ repository, number, merge }); },
	readPullRequest: async () => ({ headCommit: 'commit' }),
	readChecks: async (_repository: unknown, _commit: string, page: number) => ({ checks: [{ id: page, name: page === 1 ? 'Build' : 'Tests', status: 'completed', conclusion: page === 1 ? 'success' : 'failure', detailsUrl: 'https://github.com/team/repo/actions/runs/1' }], statuses: [], nextPage: page === 1 ? 2 : null }),
} as unknown as IGitHubApi);
services.registerInstance(IOpenerService, { open: async () => true } as unknown as IOpenerService);
const gitCalls: string[] = [];
let branch = 'feature';
for (const command of ['git.getRepositoryContexts', 'git.pull', 'git.push', 'git.publish', 'git.openChangesSource']) {
	resources.add(CommandsRegistry.register(command, () => undefined));
}
services.registerInstance(ICommandService, {
	executeCommand: async (command: string, ...args: unknown[]) => {
		if (command === 'sessions.codeReview.run' || command === 'changeset.review' || command === 'workbench.agentSessions.changes.openFile' || command.startsWith('sessions.changes.file.')) return CommandsRegistry.getCommand(command)!(services, ...args);
		if (command === 'git.getRepositoryContexts') { return [{ id: 'repository', label: 'Session repository', path: '/workspace', root: URI.file('/workspace').toString(), head: { type: 'branch', name: branch, objectId: 'commit', upstream: { name: 'origin/feature', ahead: 2, behind: 1 } }, uncommittedChanges: 3, remotes: [{ name: 'origin', identity: { provider: 'github', host: 'github.com', owner: 'team', repository: 'repo' } }] }]; }
		gitCalls.push(`${command}:${String(args[0])}`);
		return undefined;
	}
} as unknown as ICommandService);
const details: TurnChangeDetails = {
	summary: { changeSetId: 'change', sessionId: 'session', threadId: 'thread', turnId: 'turn', repositoryId: 'repository', statistics: { files: 1, additions: 3, deletions: 2 }, captureState: 'sealed', messageState: 'unconfigured', commitState: 'idle', committedPaths: [], dependencies: [], externalDependencyPaths: [], warnings: [], conflictPaths: [], revision: 1 },
	files: [{ path: 'src/a-long-directory-name/main.ts', kind: 'modified', binary: false, additions: 3, deletions: 2 }],
};
let ledger: readonly TurnChangeDetails[] = [details];
function multipleTurns(): readonly TurnChangeDetails[] {
	return [details, { ...details, summary: { ...details.summary, changeSetId: 'second', turnId: 'second-turn' }, files: [{ ...details.files[0]!, path: 'tests/main.test.ts' }] }];
}
if (fixtureParams.has('multiple')) { ledger = multipleTurns(); }
const threadUpdates = resources.add(new Emitter<ThreadUpdateEnvelope>());
const changesUpdates = resources.add(new Emitter<TurnChangesUpdate>());
let checkpoint: ThreadChangesSummary | undefined;
const changesReads: string[] = [];
const sessionId = 'session';
const threadId = 'thread';
const session = new SessionModel({
	sessionId, nextApprovalMode: 'manual', status: 'active', title: 'Test changes',
	chats: [{ threadId, status: 'active', origin: { type: 'root' } }],
	workspace: { authorityId: 'local', root: '/workspace' },
});
const reviewForks: Parameters<IAgentThreadService['fork']>[0][] = [];
const codeReviewRequests: StartReviewOptions[] = [];
let openedReviewThread: { sessionId: string; threadId: string; } | undefined;
const reviewThreadId = 'review-thread';
let loseReviewAcknowledgement = false;
let acceptedReview: StartTurnOptions | undefined;
services.registerInstance(IAgentThreadService, {
	fork: async (request: Parameters<IAgentThreadService['fork']>[0]) => {
		reviewForks.push(request);
		session.update(copySession(session, {
			chats: [...session.chats.get(), {
				threadId: reviewThreadId, status: 'active',
				origin: { type: 'fork', parentThreadId: request.threadId, parentSequence: 7 },
			}],
		}));
		return { sessionId: request.sessionId, threadId: reviewThreadId };
	},
} as IAgentThreadService);
services.registerInstance(ISessionsService, {
	onDidChange: changed.event,
	navigationRevision: 0,
	openThread: async (sessionId: string, threadId: string) => { openedReviewThread = { sessionId, threadId }; },
	...testSessionPanes({ code: () => ({ kind: 'session', active: { session, threadId } }) }),
} as unknown as ISessionsService);
services.registerInstance(IChatService, {
	readThread: async (_sessionId: string, id: string) => {
		const accepted = acceptedReview?.threadId === id ? acceptedReview : undefined;
		const turns = activeTurn ? [{ status: 'running' }] : codeReviewMode ? [{
			turnId: details.summary.turnId, status: 'completed',
			items: accepted ? [{ type: 'userMessage', clientId: accepted.commandId }] : [],
		}] : [];
		return { thread: { sessionId, threadId: id, status: 'active', sequence: accepted ? 8 : 7, turns } };
	},
	startTurn: async (request: StartTurnOptions) => {
		agentRequests.push({ action: 'start', request });
		if (loseReviewAcknowledgement) {
			loseReviewAcknowledgement = false;
			acceptedReview = request;
			throw new Error('Review acknowledgement lost');
		}
	},
	startReview: async (request: StartReviewOptions) => { codeReviewRequests.push(request); },
	queueTurn: async (request: unknown) => { agentRequests.push({ action: 'queue', request }); },
	onDidUpdateThread: threadUpdates.event, onDidBecomeReady: Event.None, onDidUpdateTurnChanges: changesUpdates.event,
	listTurnChanges: async (sessionId: string, threadId: string) => {
		changesReads.push('list');
		return ledger.map(entry => ({ ...entry.summary, sessionId, threadId }));
	},
	readThreadChanges: async () => {
		changesReads.push('summary');
		if (checkpoint) { return checkpoint; }
		if (reviewRepositories) {
			return { sequence: 7, revision: 'multi-repository', statistics: { files: 2, additions: 6, deletions: 4 },
				repositories: reviewRepositories.map(entry => ({ repositoryId: entry.summary.repositoryId, files: entry.files })), warnings: [] };
		}
		return { sequence: 7, revision: String(ledger[0]?.summary.revision ?? 0),
			statistics: { files: ledger.length, additions: ledger.length * 3, deletions: ledger.length * 2 },
			repositories: [{ repositoryId: 'repository', files: ledger.flatMap(entry => entry.files) }], warnings: [] };
	},
	readThreadChangeFile: async (sessionId: string, threadId: string, revision: string, repositoryId: string, path: string) => {
		if (codeReviewMode) return { path, binary: false, truncated: false, before: reviewOriginal, after: reviewCode };
		return { path: details.files[0]!.path, binary: false, truncated: false, before: 'Before', after: 'After' };
	},
	readTurnChange: async (sessionId: string, threadId: string, id: string) => {
		changesReads.push(id);
		const entry = ledger.find(entry => entry.summary.changeSetId === id)!;
		return { ...entry, summary: { ...entry.summary, sessionId, threadId } };
	},
	readTurnChangeFile: async () => {
		if (reviewRepositories) return { path: details.files[0]!.path, binary: false, truncated: false, before: 'Original\nBefore\nThird', after: reviewCode };
		return { path: details.files[0]!.path, binary: false, truncated: false, before: 'Before', after: 'After' };
	},
} as unknown as IChatService);
let codeReviewMode = false;
let reviewOriginal = 'Original\nBefore\nThird';
let reviewCode = 'Original\nReviewed\nThird';
let reviewRepositories: readonly TurnChangeDetails[] | undefined;
const reviewPane = resources.add(new MutableDisposable<ReviewComparisonEditor>());
let reviewHost: HTMLElement | undefined;
let reviewServices: InstantiationService | undefined;

async function openCodeReviewInput(input: IResourceEditorInput): Promise<void> {
	if (!reviewServices || !reviewHost) return;
	reviewPane.clear();
	const { ReviewComparisonEditor } = await import('../../../../codeReview/browser/reviewComparisonEditor.js');
	const pane = await EditorPanes.getEditorPane(input)!.create({ instantiationService: reviewServices });
	if (!(pane instanceof ReviewComparisonEditor)) throw new Error('Expected the review comparison editor');
	reviewPane.value = pane;
	pane.create(reviewHost);
	pane.setVisible(false);
	await pane.setInput(input, new AbortController().signal);
	pane.layout({ width: 830, height: 550 });
	pane.setVisible(true);
}
services.registerInstance(IEditorService, {
	...emptyEditorServiceState, openEditor: async (input: IResourceEditorInput) => {
		if (codeReviewMode && input.resource.scheme === reviewComparisonScheme) await openCodeReviewInput(input);
	}
} as unknown as IEditorService);
services.registerInstance(INotificationService, { info: (message: string) => { notifications.push(message); }, error: (error: unknown) => { notifications.push(String(error)); } } as unknown as INotificationService);
services.registerInstance(IKeybindingService, {
	_serviceBrand: undefined,
	inChordMode: false, onDidUpdateKeybindings: Event.None,
	getKeybindings: () => [], enableKeybindingHoldMode: () => undefined, registerSchemaContribution: () => Disposable.None,
	resolveKeybinding() { throw new Error('No keybinding in this fixture'); },
	resolveUserBinding: () => undefined, lookupKeybindings: () => [], lookupKeybinding: () => undefined,
});
services.registerInstance(IMenuService, services.createInstance(MenuService));
services.registerInstance(IContextMenuService, resources.add(services.createInstance(BrowserContextMenuService)));

services.registerInstance(IQuickInputService, commitPreview
	? resources.add(new TestQuickInputService({ container: document.body, instantiationService: services }))
	: { input: async () => undefined } as unknown as IQuickInputService);
services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => 'Press Alt+F1 for accessibility help.' } as unknown as IAccessibleViewService);
const baseHost = createDisconnectedRendererApi();
const host: IWorkbenchHost = {
	...baseHost,
	github: services.get(IGitHubApi),
	localGit: {
		...baseHost.localGit,
		readRepositoryContexts: async () => [{
			id: 'repository', label: 'Session repository', path: '/workspace', rootPath: '/workspace',
			head: { type: 'branch', name: branch, objectId: 'commit', upstream: { name: 'origin/feature', ahead: 2, behind: 1 } },
			remotes: [{ name: 'origin', identity: { provider: 'github', host: 'github.com', owner: 'team', repository: 'repo' } }],
		}],
	},
	events: { _serviceBrand: undefined, subscribe: listener => accountChanged.event(() => listener({ method: 'account/updated', params: { account: { revision: '2', accounts: [] } } })) },
};
const scope: ISessionProviderScope = {
	providerId: 'fixture', services: { host } as unknown as ISessionProviderServices, thread: host.thread,
	identity: value => value, backendIdentity: value => value, assertCurrent() { },
};
services.registerInstance(ISessionProviderScopeService, {
	_serviceBrand: undefined,
	onDidChange: changed.event, onDidChangeScopes: Event.None, getScopes: () => [scope],
	getScope: () => scope, getProviderScope: () => scope, createScope: () => services.createChild(),
});
window.addEventListener('pagehide', () => { resources.dispose(); }, { once: true });
const counterOwner = resources.add(new MutableDisposable<AnimatedCounterWidget>());
const counterValue = observableValue<number | undefined>('counter', undefined);
const counterHost = document.createElement('div');
counterHost.id = 'counter';
document.body.append(counterHost);

if (fixtureParams.has('prActions')) {
	const header = document.createElement('header');
	document.body.append(header);
	const model = resources.add(new ChangesActionModel());
	model.bindPullRequests(services.createInstance(ChangesPullRequestService), URI.parse('ash-session-changes:/session?thread=thread'),
		observableValue<IChangesPickerState>('header', { scope: 'all', label: 'Changes', repositories: [], pending: false, draft: false }));
	resources.add(new ChangesActionsBar(header, model, services.get(IContextMenuService), services.get(INotificationService))).setTabbable(true);
}

let rail: SessionInfoRail | undefined;
function openSessionRail(): void {
	if (!rail) {
		const railServices = resources.add(services.createChild());
		railServices.registerInstance(IWorkspaceContextService, resources.add(new TestWorkspaceService({ id: 'rail', folders: [] })));
		railServices.registerInstance(ISCMService, { repositories: [], onDidAddRepository: Event.None, onDidRemoveRepository: Event.None } as unknown as ISCMService);
		const model = {
			onDidChange: changed.event, inputState: {},
			get selectedSession() { return services.get(ISessionsService).codeHost.selection.get(); },
		} as unknown as ChatWidgetModel;
		const host = document.createElement('div');
		host.style.cssText = 'position:fixed; inset:0 0 0 auto; width:min(100vw, 500px); pointer-events:none;';
		document.body.append(host);
		rail = resources.add(railServices.createInstance(SessionInfoRail, host, model, () => { },
			(container: HTMLElement) => railServices.createInstance(SessionEnvironmentActions, container, model)));
		rail.element.style.pointerEvents = 'auto';
		rail.setVisible(true);
	}
	if (!rail.visible) rail.toggle();
}

declare global {
	interface Window {
		ashChangesIntegration: {
			openSessionRail(): void;
			closeSessionRail(): void;
			seedLegacyChecksCollapseState(): void;
			counter(value: number | undefined, direction?: IAnimatedCounterWidgetOptions['direction'], duration?: number): void;
			updateCounter(value: number | undefined): void;
			disposeCounter(): void;
			reduceMotion(value: 'on' | 'off' | 'auto'): Promise<void>;
			changesReads(): readonly string[];
			checkpoint(value: ThreadChangesSummary): void;
			updateSessionDirectory(): void;
			agentRequests(): readonly unknown[];
			runCodeReview(mode: 'code' | 'chat'): Promise<{ label: string | undefined; requests: readonly StartReviewOptions[]; opened: typeof openedReviewThread; comparisonRegistered: boolean; }>;
			openCodeReview(options?: { multipleRepositories?: boolean; symbols?: boolean; }): Promise<void>;
			setCommentStyle(style: CommentThreadStyle): Promise<void>;
			reviewForks(): readonly unknown[];
			loseReviewAcknowledgement(): void;
			focusReviewLine(line: number, endLine?: number): void;
			openReviewReply(): Promise<void>;
			replaceReviewCode(): Promise<void>;
			activeTurn(value: boolean): void;
			previewCommit(): Promise<void>;
			gitCalls(): readonly string[];
			created(): readonly unknown[];
			attached(): readonly unknown[];
			theme(name: string): void;
			branch(name: string): void;
			accountChanged(): void;
			publishedHead(head: string): void;
			autoMergeCalls(): readonly unknown[];
			notifications(): readonly string[];
		};
	}
}
window.ashChangesIntegration = {
	openSessionRail,
	closeSessionRail: () => { if (rail?.visible) rail.toggle(); },
	seedLegacyChecksCollapseState: () => {
		const storage = services.get(IStorageService);
		const key = 'changesView.sessionViewState';
		const current = JSON.parse(storage.get(key, StorageScope.WORKSPACE) ?? '{"version":1,"reviewed":[]}');
		const sections = [['ash-session-changes:/session?thread=thread', { checks: true }]];
		storage.store(key, JSON.stringify({ ...current, sections }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	},
	counter: (value, direction, duration) => {
		counterOwner.clear();
		counterValue.set(value);
		counterOwner.value = services.createInstance(AnimatedCounterWidget, counterHost, { count: counterValue, prefix: '+', direction, duration });
	},
	updateCounter: value => counterValue.set(value),
	disposeCounter: () => counterOwner.clear(),
	reduceMotion: value => configuration.updateValue('workbench.reduceMotion', value),
	setCommentStyle: style => configuration.updateValue(COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING, style),
	agentRequests: () => agentRequests,
	runCodeReview: async mode => {
		const id = 'sessions.codeReview.run';
		const resource = URI.parse(`ash-session-changes:/${sessionId}?thread=${threadId}`);
		if (mode === 'code') {
			services.registerInstance(IEditorPart, { groups: [{ id: 1, activeInput: { resource } }] } as unknown as IEditorPart);
		}
		contextKeys.setContext('sessions.agentWindowMode', mode);
		contextKeys.setContext(SessionsCodeEditorContext.key, true);
		contextKeys.setContext(ActiveEditorContext.key, SessionChangesEditor.ID);
		contextKeys.setContext(ChangesHasWorkspaceContext.key, true);
		const action = services.get(IMenuService).getMenuActions(Menus.SessionsEditorHeaderPrimary, { arg: { groupId: 1 } }, contextKeys)
			.flatMap(([, actions]) => actions).find(action => action.id === id);
		if (action) {
			await action.run();
		} else {
			await services.get(ICommandService).executeCommand(id, resource);
		}
		return {
			label: action?.label, requests: codeReviewRequests, opened: openedReviewThread,
			comparisonRegistered: CommandsRegistry.getCommand('sessions.openCodeReview') !== undefined,
		};
	},
	reviewForks: () => reviewForks,
	loseReviewAcknowledgement: () => { loseReviewAcknowledgement = true; },
	openCodeReview: async options => {
		await import('../../../../codeReview/browser/reviewComparison.contribution.js');
		codeReviewMode = true;
		setIconResolver(document, getIconDefinition);
		const panes = document.createElement('div');
		panes.style.display = 'flex';
		const changesHost = document.createElement('div');
		changesHost.id = 'existing-changes-editor';
		changesHost.style.cssText = 'width:390px;height:550px';
		reviewHost = document.createElement('div');
		reviewHost.id = 'code-review';
		reviewHost.style.cssText = 'width:830px;height:550px';
		panes.append(changesHost, reviewHost);
		document.body.append(panes);
		reviewServices = resources.add(createTestEditorServices(configuration, services));
		registerCodeEditorServices(reviewServices);
		if (options?.symbols) {
			reviewOriginal = 'function previous() {}\nfunction kept() {}';
			reviewCode = 'function kept() {}\nfunction added() {}';
			resources.add(reviewServices.get(ILanguageFeaturesService).documentSymbolProvider.register('*', {
				provideDocumentSymbols: (document, token) => document.createVersionedSnapshot().getText().split('\n').flatMap((line, index) => {
					const name = /^function (\w+)/u.exec(line)?.[1];
					if (!name) return [];
					return [{ name, kind: SymbolKind.Function, range: new Range(index + 1, 1, index + 1, line.length + 1), selectionRange: new Range(index + 1, 10, index + 1, 10 + name.length) }];
				}),
			}));
		}
		reviewServices.registerSingleton(IDiffService, () => reviewServices!.createInstance(DiffService));
		reviewServices.registerInstance(IDialogService, { error: async (message: string) => { throw new Error(message); } } as unknown as IDialogService);
		reviewServices.registerInstance(IQuickInputService, resources.add(new TestQuickInputService({ container: document.body, instantiationService: reviewServices })));
		const changes = resources.add(reviewServices.createInstance(SessionChangesEditor, {}));
		changes.create(changesHost);
		changes.setVisible(true);
		changes.layout({ width: 390, height: 550 });
		await changes.setInput(new SessionChangesEditorInput(URI.parse(`ash-session:/${sessionId}?thread=${threadId}`)), new AbortController().signal);
		if (options?.multipleRepositories) {
			reviewRepositories = [details, { ...details, summary: { ...details.summary, changeSetId: 'nested-change', repositoryId: 'nested-repository' } }];
			ledger = reviewRepositories;
		}
		await CommandsRegistry.getCommand('sessions.openCodeReview')!(reviewServices);
	},
	focusReviewLine: (line, endLine) => {
		const editor = reviewServices!.get(ICodeEditorService).listCodeEditors().find(editor => editor.getContainerDomNode().closest('#code-review') && editor.getModel()?.getValue() === reviewCode)!;
		if (endLine) editor.setSelection(new Range(line, 1, endLine, 2));
		else editor.setPosition({ lineNumber: line, column: 1 });
		editor.focus();
	},
	replaceReviewCode: async () => {
		reviewCode = 'Current content';
		ledger = ledger.map(entry => ({ ...entry, summary: { ...entry.summary, revision: entry.summary.revision + 1 } }));
		await CommandsRegistry.getCommand('sessions.openCodeReview')!(reviewServices!);
	},
	openReviewReply: async () => {
		const { request } = agentRequests.at(-1)! as { request: StartTurnOptions };
		const items = [
			{ type: 'userMessage', itemId: 'prompt', turnId: 'review-turn', text: request.text, clientId: request.commandId },
			{ type: 'agentMessage', itemId: 'reply', turnId: 'review-turn', text: 'I addressed the comments.' },
		] as const;
		const entries = items.map(item => ({ type: 'item', entryId: item.itemId, turnId: item.turnId, transient: false, item })) as readonly ThreadTranscriptEntry[];
		const reply = chatTranscriptListItems(entries, 'review-turn', [{ turnId: 'review-turn', status: 'completed', items } as unknown as Turn],
			{ sessionId, threadId: request.threadId }).find(item => item.type === 'agentMessage');
		using context = new ChatResponseActionContext(reply!, reviewHost!, () => true, () => { }, 'code');
		await CommandsRegistry.getCommand('sessions.openResponseCodeReview')!(reviewServices!, context);
	},
	activeTurn: value => { activeTurn = value; },
	checkpoint: value => { checkpoint = value; threadUpdates.fire({ sessionId, threadId, durableSequence: value.sequence, update: { type: 'committed', event: { type: 'threadHistoryMoved' } } }); },
	changesReads: () => changesReads,
	updateSessionDirectory: () => { changed.fire(); },
	previewCommit: async () => {
		const selected = services.get(ISessionsService).codeHost.selection.get();
		if (selected?.kind !== 'session') return;
		const { session, threadId } = selected.active;
		const chat = services.get(IChatService);
		const changes = services.get(ISessionChangesService);
		const sessionResource = new SessionChangesEditorInput(selected).sessionResource;
		const checkpoint = await chat.readThreadChanges(session.sessionId, threadId);
		const files = checkpoint.repositories.flatMap(repository => repository.files.map(file => {
			const resource = createThreadChangeFileResource(session.sessionId, threadId, checkpoint.revision, repository.repositoryId, file.path);
			return resource.with({ query: `${resource.query}&side=after` });
		}));
		const candidates = await changes.resolveCommitCandidates(sessionResource, files);
		void changes.previewCommit(sessionResource, candidates, CancellationToken.None);
	},
	gitCalls: () => gitCalls,
	created: () => created,
	attached: () => attached,
	theme: name => setColorTheme(name === 'light' ? lightColorTheme : name === 'contrast' ? highContrastDarkColorTheme : darkColorTheme),
	branch: name => { branch = name; },
	accountChanged: () => accountChanged.fire({ revision: 2n, accounts: [] }),
	publishedHead: head => { publishedHead = head; },
	autoMergeCalls: () => autoMergeCalls,
	notifications: () => notifications,
};
if (fixtureParams.has('fileList')) {
	await import('../../../../../browser/media/style.css');
	document.body.classList.add('ash-sessions-window');
	ledger = [{ ...details, files: [
		details.files[0]!,
		{ path: 'new.rs', kind: 'added', binary: false, additions: 17, deletions: 0 },
		{ path: 'old.test.ts', kind: 'deleted', binary: false, additions: 0, deletions: 124 },
	] }];
	const editorServices = resources.add(createTestEditorServices(configuration, services));
	registerCodeEditorServices(editorServices);
	editorServices.registerSingleton(IDiffService, () => editorServices.createInstance(DiffService));
	editorServices.registerInstance(IDialogService, { error: async (message: string) => { throw new Error(message); } } as unknown as IDialogService);
	const storage = editorServices.get(IStorageService);
	toggleMultiDiffEditorFileList(storage);
	const grouped = fixtureParams.has('tree');
	if (grouped) setMultiDiffEditorFileListViewMode(storage, 'tree');
	const changes = resources.add(editorServices.createInstance(SessionChangesEditor, { showFileList: true }));
	const host = document.createElement('div');
	const height = grouped ? 100 : 550;
	host.style.cssText = `width:480px;height:${height}px`;
	document.body.append(host);
	changes.create(host);
	changes.setVisible(true);
	changes.layout({ width: 480, height });
	await changes.setInput(new SessionChangesEditorInput(URI.parse(`ash-session:/${sessionId}?thread=${threadId}`)), new AbortController().signal);
}
document.body.dataset.ready = 'true';
