import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { testSessionPanes } from '../../../../../test/browser/testSessionPanes.js';
import { submitTestTurn, testRequestTarget } from '../../../../../test/browser/testSessionRequests.js';
import { createSession } from '../../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { ChangesActionModel, ChangesActionsBar } from '../../../../../../workbench/contrib/sessionChanges/browser/changesActionBar.js';
import type { IChangesPickerState } from '../../../../../../workbench/contrib/sessions/common/changesViewService.js';
import { ChangesPullRequestService } from '../../../browser/changesPullRequestService.js';
import { ContextMenuService } from '../../../../../../platform/contextview/browser/contextMenuService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { TestConfigurationService } from '../../../../../../workbench/services/configuration/test/common/testServices.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { TestSessionsList } from '../../../../../test/browser/testSessionsList.js';
import { ProjectsViewService } from '../../../../projects/browser/projectsViewService.js';
import { IContextViewService } from '../../../../../../platform/contextview/browser/contextView.js';
import { ISessionContext } from '../../../../../../workbench/services/sessions/browser/sessionContext.js';
import { SessionSectionOrderService } from '../../../../../../workbench/services/sessions/browser/sessionSectionOrderService.js';
import { SessionsListModelService } from '../../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ContextViewService } from '../../../../../../platform/contextview/browser/contextViewService.js';
import { AppServerAutomationService } from '../../../../../../platform/automations/browser/appServerAutomationService.js';
import type { Automation } from '../../../../../../platform/automations/common/automation.js';
import { ChecksOperationService, IChecksOperationService } from '../../../../../../workbench/contrib/sessions/common/github/checksOperationService.js';
import { setARIAContainer } from '../../../../../../base/browser/ui/aria/aria.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { ArtifactIntegrationRegistry } from '../../../../../../platform/artifactIntegrations/common/artifactIntegrationRegistry.js';
import { ArtifactIntegrationService } from '../../../../../../platform/artifactIntegrations/common/artifactIntegrationService.js';
import { ChecksWidget } from '../../../../../../workbench/contrib/sessions/browser/github/checksWidget.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IChatService, type StartTurnOptions } from '../../../../../../workbench/services/chat/common/chatService.js';
import { IGitHubService as IGitHubApi } from '../../../../../../platform/github/common/githubService.js';
import { IGitHubService as ISessionGitHubService } from '../../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { createDisconnectedRendererApi } from '../../../../../../workbench/browser/rendererApi.js';
import type { IWorkbenchHost } from '../../../../../../workbench/browser/rendererApi.js';
import { ISessionProviderScopeService, type ISessionProviderScope, type ISessionProviderServices } from '../../../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { ICustomViewService } from '../../../../../../workbench/contrib/sessions/browser/customView.js';
import type { IMenuService } from '../../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, type ICommandService } from '../../../../../../platform/commands/common/commands.js';
import type { ISCMService } from '../../../../../../workbench/contrib/scm/common/scm.js';
import { IEditorService } from '../../../../../../workbench/services/editor/common/editorService.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { setNlsMessages } from '../../../../../../nls.js';
import { productLanguagePackCatalogs } from '../../../../../../workbench/services/localization/common/localizationCatalogs.js';
import { AppServerProtocolClient } from '../../../../../../platform/agentHost/browser/appServerProtocolClient.js';
import { WEB_APP_SERVER_CONNECT_EVENT, WEB_APP_SERVER_CONNECTED_EVENT, WEB_APP_SERVER_FRAME_EVENT, WEB_APP_SERVER_PROTOCOL_VERSION, type AppServerTransport } from '../../../../../../platform/agentHost/common/appServerTransport.js';
import { createTestInitializeResult } from '../../../../../../platform/agentHost/test/common/testAppServerProtocol.js';
import { AppServerGitHubService } from '../../../../../../platform/github/browser/appServerGitHubService.js';
import { IAccountService, type AccountState } from '../../../../../../platform/accounts/common/accountService.js';
import { ConsoleLogger } from '../../../../../../platform/log/common/log.js';
import { bindTestColorTheme } from '../../../../../../../../test/fixtures/browser/themeFixture.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { darkColorTheme, highContrastDarkColorTheme, lightColorTheme } from '../../../../../../platform/theme/common/colorTheme.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { BrowserStorageService } from '../../../../../../workbench/services/storage/browser/storageService.js';
import type { ISessionGroupsService } from '../../../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import type { IProjectService } from '../../../../../../platform/projects/common/projectService.js';
import type { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';

import { ISessionsService } from '../../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionsViewSelection } from '../../../../../../workbench/services/sessions/browser/visibleSessions.js';
import { ISessionsManagementService } from '../../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISession } from '../../../../../../workbench/services/sessions/common/session.js';
import { GitHubService } from '../../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { attachSessionGitHubReference, SessionChatInputToolbar } from '../../../../../../workbench/contrib/sessions/browser/chat/sessionChatInputToolbar.js';
import { IBrowserViewWorkbenchService } from '../../../../../../workbench/contrib/browserView/common/browserView.js';
import { SessionsList } from '../../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { TestQuickInputService } from '../../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import { NullLoggerService } from '../../../../../../platform/log/common/log.js';
import type { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import type { GitHubPullRequestReference, GitHubIssueReference } from '../../../../../../platform/github/common/githubService.js';
import { chatInputStackClass, chatInputStackSlotClass, ChatInputStackSlot, refreshChatInputStack, setChatInputStackSlot } from '../../../../../../workbench/contrib/chat/browser/widget/input/chatInputStack.js';
import '../../../../../../workbench/contrib/chat/browser/widget/media/chat.css';


const listCustomViews = { showCustomView: (id: string) => { document.body.dataset.openedView = id; }, activeCustomView: observableValue('testCustomView', undefined) } as unknown as ICustomViewService;
const listMenus = { createMenu: () => ({ getActions: () => [], flushChanges: () => false, onDidChange: Event.None, ...toDisposable(() => { }) }) } as unknown as IMenuService;
const listNotifications = { error: (error: unknown) => { throw error; } } as unknown as INotificationService;
interface Request { readonly id: number; readonly method: string; readonly params: Record<string, unknown>; }
type State = 'open' | 'draft' | 'closed' | 'merged';

class Transport implements AppServerTransport {
	private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
	public readonly requests: Request[] = [];
	public readonly states = new Map<number, State>([[7, 'open'], [8, 'draft']]);
	public readonly issueStates = new Map<number, { state: string; stateReason?: string; }>([[11, { state: 'open' }], [12, { state: 'closed', stateReason: 'completed' }]]);
	private issueReferences: GitHubIssueReference[] = JSON.parse(sessionStorage.getItem('test-backend-issue-references') ?? '[]');
	public plans: Automation[] = JSON.parse(sessionStorage.getItem('test-backend-follow-ups') ?? '[]');
	public failingChecks = false;
	public unresolvedComments = false;
	public mergeable: boolean | null = null;
	private autoMerge = false;
	public signedIn = true;
	private references: GitHubPullRequestReference[] = JSON.parse(sessionStorage.getItem('test-backend-pr-references') ?? '[]');
	public on(event: string, listener: (payload: unknown) => void): void {
		let listeners = this.listeners.get(event);
		if (!listeners) { listeners = new Set(); this.listeners.set(event, listeners); }
		listeners.add(listener);
	}
	public off(event: string, listener: (payload: unknown) => void): void { this.listeners.get(event)?.delete(listener); }
	private emit(event: string, payload: unknown): void { for (const listener of this.listeners.get(event) ?? []) { listener(payload); } }
	private reply(request: Request, result: unknown): void { this.emit(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) }); }
	public send(event: string, payload?: unknown): void {
		if (event === WEB_APP_SERVER_CONNECT_EVENT) {
			this.emit(WEB_APP_SERVER_CONNECTED_EVENT, { protocolVersion: WEB_APP_SERVER_PROTOCOL_VERSION, workspaceId: 'sessions-pr-test', workspaceRoot: '/workspace' });
			return;
		}
		if (event !== WEB_APP_SERVER_FRAME_EVENT) { return; }
		const request = JSON.parse((payload as { frame: string; }).frame) as Request;
		this.requests.push(request);
		const repository = request.params.repository as { name: string; } | undefined;
		const number = repository?.name === 'two' ? 8 : 7;
		const state = this.states.get(number)!;
		const pr = { number, title: `Changes in ${repository?.name}`, body: '', url: `https://github.com/team/${repository?.name}/pull/${number}`, state: state === 'closed' || state === 'merged' ? 'closed' : 'open', draft: state === 'draft', mergedAt: state === 'merged' ? '2026-10-06' : null, mergeable: this.mergeable, headCommit: String(number).repeat(40), headBranch: 'feature', headRepository: `team/${repository?.name}`, baseBranch: 'main', autoMerge: this.autoMerge };
		switch (request.method) {
			case 'github/session/pullRequests': this.reply(request, { references: this.references }); break;
			case 'github/session/pullRequest/attach': {
				const reference = request.params.reference as GitHubPullRequestReference;
				if (!this.references.some(item => JSON.stringify(item) === JSON.stringify(reference))) { this.references.push(reference); }
				this.persistReferences(request);
				break;
			}
			case 'github/session/pullRequest/detach': {
				const reference = request.params.reference as GitHubPullRequestReference;
				this.references = this.references.filter(item =>
					item.number !== reference.number || item.repository.host !== reference.repository.host
					|| item.repository.owner !== reference.repository.owner || item.repository.name !== reference.repository.name);
				this.persistReferences(request);
				break;
			}
			case 'github/session/issues': this.reply(request, { references: this.issueReferences }); break;
			case 'github/session/issue/attach': {
				const reference = request.params.reference as GitHubIssueReference;
				if (!this.issueReferences.some(item => JSON.stringify(item) === JSON.stringify(reference))) { this.issueReferences.push(reference); }
				this.persistIssues(request);
				break;
			}
			case 'github/session/issue/detach': {
				const reference = request.params.reference as GitHubIssueReference;
				this.issueReferences = this.issueReferences.filter(item => JSON.stringify(item) !== JSON.stringify(reference));
				this.persistIssues(request);
				break;
			}
			case 'github/issue/read': {
				const number = Number(request.params.number);
				const state = this.issueStates.get(number);
				if (!state) {
					this.emit(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32070, message: 'GitHubNotFound', data: { kind: 'GitHubNotFound' } } }) });
				} else {
					this.reply(request, { issue: { number, url: `https://github.com/team/one/issues/${number}`, title: `Issue ${number} ${'long title '.repeat(12)}`, ...state, updatedAt: '2026-10-08', labels: [], assignees: [] }, body: '', comments: [] });
				}
				break;
			}
            case 'automation/list': this.reply(request, { automations: this.plans }); break;
            case 'automation/runs': {
				const plan = this.plans.find(value => value.id === request.params.id);
				const time = Date.now();
				this.reply(request, { runs: plan && new URL(location.href).searchParams.has('artifactDetails') ? [{
					id: 'fixture-run', automationId: plan.id, revision: plan.revision, definition: plan.definition,
					scheduledAt: time, createdAt: time, startedAt: time, finishedAt: time,
					status: 'completed', sessionId: 'session', threadId: 'thread', turnId: null, message: null,
				}] : [] });
				break;
			}
            case 'automation/write': {
                const p = request.params;
                const previous = this.plans.find(plan => plan.id === p.id);
                if ((previous?.revision ?? 0) !== p.expectedRevision) throw new Error('AutomationConflict');
                const plan = { id: p.id, revision: Number(p.expectedRevision) + 1, definition: p.definition,
                    status: p.status, createdAt: previous?.createdAt ?? Date.now(), updatedAt: Date.now(), nextRunAt: p.status === 'enabled' ? Date.now() + 60_000 : null } as Automation;
                this.plans = [...this.plans.filter(item => item.id !== plan.id), plan];
                sessionStorage.setItem('test-backend-follow-ups', JSON.stringify(this.plans));
                this.reply(request, plan);
                this.emit(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', method: 'automation/changed', params: {} }) });
                break;
            }
            case 'initialize': {
                const result = createTestInitializeResult();
                this.reply(request, { ...result, capabilities: { ...result.capabilities,
                    contracts: { ...result.capabilities.contracts, automationConditions: { version: 1 }, agentMerge: { version: 1 } } } });
                break;
            }
			case 'github/account/list': this.reply(request, { accounts: this.signedIn ? [{ id: 'account', host: 'github.com', login: 'User', status: 'ready', credentialRevision: '1' }] : [] }); break;
			case 'github/pullRequest/list': this.reply(request, { pullRequests: request.params.state === pr.state ? [pr] : [], nextPage: null }); break;
			case 'github/pullRequest/read': this.reply(request, pr); break;
			case 'github/repository/read':
				this.reply(request, { defaultBranch: 'main', fullName: 'team/one', allowMergeCommit: true, allowSquashMerge: true, allowRebaseMerge: false, allowAutoMerge: true });
				break;
			case 'github/pullRequest/markReady':
				this.states.set(number, 'open');
				this.reply(request, null);
				break;
			case 'github/pullRequest/disableAutoMerge':
				this.autoMerge = false;
				this.reply(request, null);
				break;
			case 'github/pullRequest/autoMerge':
				this.autoMerge = true;
				this.reply(request, null);
				break;
			case 'github/pullRequest/merge':
				this.states.set(number, 'merged');
				this.reply(request, { merged: true, commit: 'a'.repeat(40), message: 'Merged' });
				break;
			case 'github/check/details': this.reply(request, { title: 'Build failure', summary: 'Compiler error', text: '<script>untrusted output</script>', annotations: [{ path: 'src/main.rs', startLine: 3, endLine: 4, annotationLevel: 'failure', message: `Error page ${request.params.page}`, title: null }], nextPage: request.params.page === 1 ? 2 : null, actionsJob: true }); break;
			case 'github/check/log': this.reply(request, { url: 'https://productionresults.blob.core.windows.net/logs?sig=fixture' }); break;
			case 'github/check/rerun': this.reply(request, null); break;
			case 'github/checks': this.reply(request, { state: 'pending', statuses: [], checks: Number(request.params.page) === 1 ? [{ id: 1, name: 'waiting', status: 'in_progress', conclusion: null, detailsUrl: null }] : [{ id: 2, name: 'build', status: 'completed', conclusion: this.failingChecks ? 'failure' : 'success', detailsUrl: null }], nextPage: Number(request.params.page) === 1 ? 2 : null }); break;
			case 'github/pullRequest/checks': this.reply(request, { status: this.failingChecks ? 'failure' : 'pending' }); break;
			case 'github/pullRequest/threads': this.reply(request, { threads: request.params.cursor === null ? [] : [{ id: 'review-thread', path: 'file.ts', line: null, side: 'RIGHT', resolved: !this.unresolvedComments, outdated: false, canResolve: true, comments: { comments: [], nextCursor: null } }], nextCursor: request.params.cursor === null ? 'second' : null }); break;
			case 'github/cancel': this.reply(request, {}); break;
			default: throw new Error(`Unexpected session PR request: ${request.method}`);
		}
	}
	public changeIssue(number: number, state: string, stateReason?: string): void {
		if (state === 'unavailable') { this.issueStates.delete(number); }
		else { this.issueStates.set(number, { state, stateReason }); }
		this.emit(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', method: 'session/changed', params: { sessionId: 'session', agentTreeChanged: false } }) });
	}
	private persistIssues(request: Request): void {
		sessionStorage.setItem('test-backend-issue-references', JSON.stringify(this.issueReferences));
		this.reply(request, null);
		this.emit(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', method: 'session/changed', params: { sessionId: request.params.sessionId, agentTreeChanged: false } }) });
	}
	private persistReferences(request: Request): void {
		sessionStorage.setItem('test-backend-pr-references', JSON.stringify(this.references));
		this.reply(request, null);
		this.emit(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', method: 'session/changed', params: { sessionId: request.params.sessionId, agentTreeChanged: false } }) });
	}
}

const resources = new DisposableStore();
resources.add(setARIAContainer(document.body));
if (new URL(location.href).searchParams.get('locale') === 'zh-CN') {
	setNlsMessages('zh-CN', productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!.bundles);
}
const showArtifactDetails = new URL(location.href).searchParams.has('artifactDetails');
if (showArtifactDetails) {
	sessionStorage.setItem('test-backend-pr-references', JSON.stringify([{
		repository: { host: 'github.com', owner: 'team', name: 'one' },
		number: 7, isArtifact: true, artifactId: 'a'.repeat(32),
	}, {
		repository: { host: 'github.com', owner: 'team', name: 'two' },
		number: 8, isArtifact: true, artifactId: 'b'.repeat(32),
	}] satisfies GitHubPullRequestReference[]));
}
const transport = new Transport();
if (showArtifactDetails) {
	transport.mergeable = true;
	transport.states.set(8, 'open');
}
const client = new AppServerProtocolClient(transport);
resources.add(toDisposable(() => client.dispose()));
await client.connect();
const theme = resources.add(new TestThemeService(darkColorTheme));
resources.add(bindTestColorTheme(theme, document.body));
const selected = resources.add(new Emitter<void>());
const statusChanged = resources.add(new Emitter<ReturnType<typeof gitStatus>>());
const accountsChanged = resources.add(new Emitter<AccountState>());
const session: ISession = createSession({ sessionId: 'session', title: 'Implement PR integration', status: 'active', workspace: new URL(location.href).searchParams.has('noWorkspace') ? null : { authorityId: 'local', root: '/workspace' }, nextApprovalMode: 'manual', chats: [{ threadId: 'thread', origin: { type: 'root' }, status: 'active' }] });
let selection: SessionsViewSelection | undefined = { kind: 'session', active: { session, threadId: 'thread' } };
let branch = 'feature';
const gitStatus = (id: string) => ({ repositoryId: id, streamInstanceId: 'stream', historyRevision: 1, revision: 1, workspacePath: '/workspace', head: { type: 'branch' as const, name: branch, objectId: 'a'.repeat(40), upstream: undefined }, changes: [] });
const git = {
	repositories: ['one', 'two'].map(id => ({ id, label: id, path: id, root: URI.file(`/workspace/${id}`) })),
	onDidChangeRepositories: Event.None, onDidChangeRepositoryStatus: statusChanged.event,
	status: async (id: string) => gitStatus(id),
	graph: async (_query: unknown, id: string) => ({ commits: [], references: [], remotes: [{ name: 'origin', identity: { provider: 'github', host: 'github.com', owner: 'team', repository: id } }], hasMore: false, nextCursor: undefined }),
};
const management = { getSession: (id: string | URI) => id === session.sessionId ? session : undefined, sessions: [session], untitledSessions: [], state: 'ready', onDidChange: Event.None, pendingArchives: constObservable(new Set<string>()) } satisfies Pick<ISessionsManagementService, 'getSession' | 'sessions' | 'untitledSessions' | 'state' | 'onDidChange' | 'pendingArchives'> as unknown as ISessionsManagementService;
const sessions = { ...testSessionPanes({ code: () => { return selection; }, visible: () => { return selection ? [selection] : []; } }),  onDidChange: selected.event, openSession: () => { }, openNewSession: () => { } } as unknown as ISessionsService;
resources.add(CommandsRegistry.register('git.getRepositoryContexts', () => undefined));
const repositoryCommands = { executeCommand: async () => Promise.all(git.repositories.map(async repository => ({ ...repository, root: repository.root.toString(), head: (await git.status(repository.id)).head, remotes: (await git.graph({ limit: 1 }, repository.id)).remotes }))) } as unknown as ICommandService;
const scm = { onDidAddRepository: Event.None, onDidRemoveRepository: Event.None, repositories: git.repositories.map(repository => ({ provider: { id: repository.id, onDidChangeResources: (listener: () => void) => statusChanged.event(() => listener()) } })) } as unknown as ISCMService;
const baseHost = createDisconnectedRendererApi();
const hostEvents = resources.add(new Emitter<Parameters<Parameters<IWorkbenchHost['events']['subscribe']>[0]>[0]>());
resources.add(accountsChanged.event(() => hostEvents.fire({ method: 'account/updated', params: {} } as never)));
const host: IWorkbenchHost = {
	...baseHost, automation: resources.add(new AppServerAutomationService(client)), github: new AppServerGitHubService(client), events: { _serviceBrand: undefined, subscribe: hostEvents.event },
	appServer: { ...baseHost.appServer, getConnectionState: async () => 'ready', onConnectionState: listener => client.onStateChange(listener) },
	localGit: {
		...baseHost.localGit, readRepositoryContexts: async () => Promise.all(git.repositories.map(async repository => ({
			id: repository.id, label: repository.label, path: repository.path, rootPath: repository.root.fsPath,
			head: (await git.status(repository.id)).head, remotes: (await git.graph({ limit: 1 }, repository.id)).remotes,
		})))
	},
};
const scope: ISessionProviderScope = { providerId: 'primary', services: { host } as unknown as ISessionProviderServices, thread: host.thread, identity: value => value, backendIdentity: value => value, assertCurrent: () => { } };
const scopes = { getScopes: () => [scope], getScope: () => scope, onDidChangeScopes: Event.None } as unknown as ISessionProviderScopeService;
const integrations = resources.add(new ArtifactIntegrationRegistry());
const artifactIntegrations = resources.add(new ArtifactIntegrationService(integrations));
const github = resources.add(new GitHubService(sessions, management, scm, scopes, new ConsoleLogger('sessions-pr-test'), integrations, artifactIntegrations, resources.add(new TestConfigurationService())));
const main = document.createElement('main');
main.style.width = '320px';
document.body.append(main);
const opened: string[] = [];
const opener = { open: async (uri: URI) => { opened.push(uri.toString()); return true; } } as IOpenerService;
const notifications = { error: (error: unknown) => { throw error; } } as unknown as INotificationService;
const quickInput = resources.add(new TestQuickInputService({ container: document.body }));
const inputStack = new URL(location.href).searchParams.has('inputStack');
const toolbarModel = inputStack ? {
	get sessionId() { return selection?.kind === 'session' ? selection.active.session.sessionId : undefined; },
	onDidChange: selected.event,
} : { sessionId: 'session', onDidChange: Event.None };
const input = document.createElement('textarea');
input.setAttribute('aria-label', 'Fixture composer');
main.append(input);
const toolbarServices = resources.add(new InstantiationService());
toolbarServices.registerInstance(ISessionsService, sessions);
toolbarServices.registerInstance(IQuickInputService, quickInput);
toolbarServices.registerInstance(ISessionProviderScopeService, scopes);
toolbarServices.registerInstance(ICustomViewService, listCustomViews);
toolbarServices.registerInstance(ISessionGitHubService, github);
toolbarServices.registerInstance(INotificationService, notifications);
toolbarServices.registerInstance(ISessionContext, toolbarModel);
toolbarServices.registerInstance(IOpenerService, opener);
toolbarServices.registerInstance(IContextViewService, resources.add(new ContextViewService(document.body)));
toolbarServices.registerInstance(IEditorService, { openEditor: async input => { opened.push(input.resource.toString()); } } as IEditorService);
toolbarServices.registerInstance<IBrowserViewWorkbenchService | undefined>(IBrowserViewWorkbenchService, undefined);
toolbarServices.registerInstance(IKeybindingService, {
	_serviceBrand: undefined,
	inChordMode: false, onDidUpdateKeybindings: Event.None,
	getKeybindings: () => [], enableKeybindingHoldMode: () => undefined, registerSchemaContribution: () => toDisposable(() => {}),
	resolveKeybinding() { throw new Error('No keybinding in this fixture'); },
	resolveUserBinding: () => undefined, lookupKeybindings: () => [], lookupKeybinding: () => undefined,
});
const actionHost = document.createElement('header');
main.append(actionHost);
const actionModel = resources.add(new ChangesActionModel());
actionModel.bindPullRequests(toolbarServices.createInstance(ChangesPullRequestService), URI.parse('ash-session-changes:/session?thread=thread'),
	constObservable<IChangesPickerState>({ scope: 'all', label: 'Changes', repositories: [], pending: false, draft: false }));
const actionMenus = resources.add(new ContextMenuService(listMenus, resources.add(new ContextKeyService()), toolbarServices.get(IKeybindingService), toolbarServices.get(IContextViewService), notifications, NullTelemetryService));
resources.add(new ChangesActionsBar(actionHost, actionModel, actionMenus, notifications)).setTabbable(true);
const toolbar = resources.add(toolbarServices.createInstance(SessionChatInputToolbar, main, () => input.focus(), undefined));
if (inputStack) {
	// Exercise the real PR producer against the same slot contract used by NewChatWidget.
	main.classList.add('ash-chat-input-part', chatInputStackClass);
	input.classList.add('ash-chat-input-container', chatInputStackSlotClass);
	input.value = 'Retained PR draft';
	main.append(input);
	setChatInputStackSlot(input, ChatInputStackSlot.Standalone);
	refreshChatInputStack(main);
}
const listStorage = resources.add(new BrowserStorageService({ ownerWindow: window, workspaceId: 'github-list', flushInterval: 0 }));
const listProjects = { onDidChange: Event.None, list: async () => [] } as unknown as IProjectService;
const list = resources.add(new TestSessionsList(main, 'Sessions', 'code', management, sessions, github, { getGroups: () => [], onDidChange: Event.None } as unknown as ISessionGroupsService, listStorage, listProjects, {} as ICommandService, {} as IContextMenuService, listCustomViews, listMenus, listNotifications, new SessionsListModelService(listStorage), new SessionSectionOrderService(listStorage), { _serviceBrand: undefined, blockedSessions: constObservable([]), ignore: () => undefined }, { confirm: () => { throw new Error('Unexpected confirmation'); } } as unknown as IDialogService, new NullLoggerService(), resources.add(new ProjectsViewService(listProjects, listStorage, toolbarServices))));
const submissions: Record<string, unknown>[] = [];
if (new URL(location.href).searchParams.has('checks')) {
	transport.failingChecks = true;
	const services = resources.add(new InstantiationService());
	services.registerInstance(ISessionsService, sessions);
	services.registerInstance(IQuickInputService, quickInput);
	services.registerInstance(ISessionProviderScopeService, scopes);
	services.registerInstance(ICustomViewService, listCustomViews);
	services.registerInstance(ISessionGitHubService, github);
	services.registerInstance(IGitHubApi, host.github);
	services.registerInstance(IAccountService, { onDidChangeAccounts: accountsChanged.event } as IAccountService);
	services.registerInstance(IOpenerService, opener);
	services.registerInstance(INotificationService, notifications);
	services.registerInstance(IStorageService, listStorage);
	services.registerInstance(ILogService, new NullLoggerService());
	services.registerInstance(IChatService, {
		readThread: async () => ({ thread: { status: 'active', sequence: 3, turns: [] } }),
		startTurn: async (options: StartTurnOptions) => { submissions.push({ ...options }); },
		queueTurn: async (options: StartTurnOptions) => { submissions.push({ ...options, queued: true }); },
	} as unknown as IChatService);
	services.registerInstance(ISessionsManagementService, { ...management, getSessionForChatResource: testRequestTarget, sendRequest: submitTestTurn(services.get(IChatService)) } as ISessionsManagementService);
	services.registerInstance(IChecksOperationService, resources.add(new ChecksOperationService()));
	resources.add(services.createInstance(ChecksWidget, main));
}
github.initialize();

window.ashSessionGitHub = {
	opened, requests: transport.requests, submissions,
	attach: (kind: 'issue' | 'pullRequest') => {
		void attachSessionGitHubReference(kind, toolbarModel, github, quickInput, new AbortController().signal).finally(() => input.focus());
	},
	setIssueState: (number: number, state: string, reason?: string) => transport.changeIssue(number, state, reason),
	setState: (state: State) => { transport.states.set(7, state); statusChanged.fire(gitStatus('one')); },
	setAttention: (attention: 'comments' | 'checks' | 'conflicts' | 'none') => {
		transport.unresolvedComments = attention === 'comments';
		transport.failingChecks = attention === 'checks';
		transport.mergeable = attention === 'conflicts' ? false : null;
		statusChanged.fire(gitStatus('one'));
	},
	setMergeable: () => { transport.mergeable = true; statusChanged.fire(gitStatus('one')); },
	changeBranch: () => { branch = 'another'; statusChanged.fire(gitStatus('one')); },
	signOut: () => { transport.signedIn = false; accountsChanged.fire({ revision: 2n, accounts: [] }); },
	selectDraft: () => { selection = undefined; selected.fire(); },
	theme: (name: string) => theme.setColorTheme(name === 'light' ? lightColorTheme : highContrastDarkColorTheme),
	dispose: () => { resources.dispose(); list.domNode.remove(); },
};
window.addEventListener('pagehide', () => resources.dispose(), { once: true });
declare global { interface Window { ashSessionGitHub: { attach(kind: 'issue' | 'pullRequest'): void; submissions: Record<string, unknown>[]; opened: string[]; requests: Request[]; setIssueState(number: number, state: string, reason?: string): void; setState(state: State): void; setAttention(attention: 'comments' | 'checks' | 'conflicts' | 'none'): void; setMergeable(): void; changeBranch(): void; signOut(): void; selectDraft(): void; theme(name: string): void; dispose(): void; }; } }
